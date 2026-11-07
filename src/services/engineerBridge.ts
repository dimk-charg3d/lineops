/**
 * ============================================================================
 * МОСТ «ДИСПЕТЧЕРСКАЯ ↔ ПРИЛОЖЕНИЕ ИНЖЕНЕРА» (ENGINEER BRIDGE)
 * ----------------------------------------------------------------------------
 * Приложение инженера (PWA, `#/engineer`) — отдельная вкладка или окно. У
 * LineOps нет сервера, поэтому состояние живёт в диспетчерской вкладке, а
 * приложение инженера получает от неё снимок и присылает ответы.
 *
 * Транспорт — BroadcastChannel: работает между вкладками одного браузера и
 * одного адреса. Это честное ограничение прототипа: чтобы инженер получал
 * вызовы на своём телефоне, нужен сервер — тот же протокол сообщений
 * переносится на WebSocket без изменений.
 *
 * Сообщения:
 *   диспетчерская → инженеру:  snapshot  (раз в секунду и при изменении)
 *   инженер → диспетчерской:   hello / respond / withdraw / priority / bye / ping
 * ============================================================================
 */

import { CrewNotification, Emergency, EmergencyKind, EmergencyRollState, OtoTask, TaskPriority, Worker } from '../types';
import { zoneLabel } from './emergency';

export const BRIDGE_CHANNEL = 'lineops-bridge';
/** Снимок старше этого возраста считается потерянной связью */
export const BRIDGE_STALE_MS = 5000;

/** Что страница сотрудника знает о нём: профиль без маршрутов и служебных полей симуляции */
export type BridgeWorker = Pick<Worker, 'id' | 'name' | 'categoryCode' | 'status' | 'x' | 'y'> &
  Partial<Pick<Worker, 'baseId' | 'vehicle' | 'dispatchedCount' | 'ratings' | 'pathWaypoints' | 'currentSegmentIndex' | 'fullName' | 'position'>>;
export interface BridgeTask {
  id: string;
  status: OtoTask['status'];
  crew: { workerId: string }[];
  createdAtSimSec?: number;
  /** Приоритет вызова: у AOG на телефоне кнопка «Снять AOG», у остальных — «Объявить AOG» */
  priority?: TaskPriority;
  /** К чему вернётся вызов при снятии AOG */
  basePriority?: TaskPriority;
  /** Кто объявил AOG: подпись на экране инженера */
  aogBy?: 'DISPATCHER' | 'ENGINEER' | 'MCC';
}

export interface BridgeSnapshot {
  t: 'snapshot';
  sentAtMs: number;
  simClockSec: number;
  /** Час суток старта смены: телефон показывает те же часы, что диспетчерская */
  shiftStartHour?: number;
  workers: BridgeWorker[];
  notifications: CrewNotification[];
  tasks: BridgeTask[];
  /** Какой аэродром у смены: от него зависит карта под маршрутом */
  airfield?: { mode: 'SVO' | 'CUSTOM'; key: string };
  /** ЧС: у каждого из переклички своя запись (сервер присылает только свою) */
  emergencies?: EngineerEmergency[];
}

/** ЧС на телефоне инженера: что случилось, где, куда укрываться, отметился ли он */
export interface EngineerEmergency {
  workerId: string;
  id: string;
  kind: EmergencyKind;
  label: string;
  reason?: string;
  declaredSimSec: number;
  /** Где действует: «весь аэродром», «северный комплекс», «радиус 300 м» */
  zoneText: string;
  /** В зоне: идёт в укрытие (сирена и маршрут). Вне зоны — только предупреждение не входить */
  affected: boolean;
  shelterLabel: string;
  state: EmergencyRollState;
  acked: boolean;
}

/**
 * Записи ЧС для телефонов: каждому на смене. workerId — только его (сервер), без — всем
 * (мост в соседнюю вкладку). Кто вне зоны, получает предупреждение без укрытия.
 */
export function engineerEmergencies(e: Emergency | null | undefined, workers: Pick<Worker, 'id' | 'offShift'>[], workerId?: string): EngineerEmergency[] {
  if (!e) return [];
  const base = { id: e.id, kind: e.kind, label: e.label, ...(e.reason ? { reason: e.reason } : {}), declaredSimSec: e.declaredSimSec, zoneText: zoneLabel(e.zone) };
  const roll = new Map(e.roll.map(r => [r.workerId, r]));
  return workers
    .filter(w => (workerId === undefined || w.id === workerId) && (roll.has(w.id) || !w.offShift))
    .map(w => {
      const r = roll.get(w.id);
      return r
        ? { workerId: w.id, ...base, affected: true, shelterLabel: r.shelterLabel, state: r.state, acked: r.ackSimSec != null }
        : { workerId: w.id, ...base, affected: false, shelterLabel: '', state: 'EN_ROUTE' as const, acked: true };
    });
}

export type EngineerMessage =
  | { t: 'hello'; workerId: string }
  | { t: 'bye'; workerId: string }
  | { t: 'ping' }
  | { t: 'respond'; notificationId: string; accept: boolean }
  | { t: 'withdraw'; notificationId: string; reason?: string }
  /** Объявить или снять AOG по своему вызову */
  | { t: 'priority'; workerId: string; taskId: string; priority: TaskPriority }
  /** ЧС: сигнал получил; sheltered — в укрытии */
  | { t: 'emergency'; workerId: string; sheltered: boolean };

export type BridgeMessage = BridgeSnapshot | EngineerMessage;

/** Только то, что нужно приложению инженера: без путевых точек всех задач и служебных полей */
export function buildSnapshot(
  workers: Worker[],
  tasks: OtoTask[],
  notifications: CrewNotification[],
  simClockSec: number,
  nowMs: number,
  airfieldMode?: 'SVO' | 'CUSTOM',
  shiftStartHour?: number,
  emergency?: Emergency | null
): BridgeSnapshot {
  return {
    t: 'snapshot',
    ...(emergency ? { emergencies: engineerEmergencies(emergency, workers) } : {}),
    sentAtMs: nowMs,
    simClockSec,
    ...(shiftStartHour != null ? { shiftStartHour } : {}),
    ...(airfieldMode ? { airfield: { mode: airfieldMode, key: airfieldMode } } : {}),
    workers: workers.map(w => ({
      id: w.id, name: w.name, categoryCode: w.categoryCode, status: w.status, x: w.x, y: w.y,
      baseId: w.baseId, vehicle: w.vehicle, dispatchedCount: w.dispatchedCount, ratings: w.ratings,
      ...(w.fullName ? { fullName: w.fullName } : {}), ...(w.position ? { position: w.position } : {}),
      // ЧС: маршрут до укрытия нужен телефону сотрудника из зоны
      ...(emergency?.roll.some(r => r.workerId === w.id) && w.pathWaypoints ? { pathWaypoints: w.pathWaypoints, currentSegmentIndex: w.currentSegmentIndex } : {})
    })),
    notifications,
    tasks: tasks
      .filter(t => t.status !== 'COMPLETED')
      .map(t => ({
        id: t.id, status: t.status, crew: t.crew.map(m => ({ workerId: m.workerId })), createdAtSimSec: t.createdAtSimSec,
        priority: t.priority, basePriority: t.basePriority, aogBy: t.priority === 'AOG' ? t.priorityLog?.at(-1)?.by : undefined
      }))
  };
}

/** Снимок свежий: диспетчерская на связи */
export function isSnapshotFresh(snapshot: BridgeSnapshot | null, nowMs: number): boolean {
  return !!snapshot && nowMs - snapshot.sentAtMs <= BRIDGE_STALE_MS;
}

/** Разбор входящего сообщения из канала: неизвестное и некорректное отбрасывается */
export function parseBridgeMessage(data: unknown): BridgeMessage | null {
  if (!data || typeof data !== 'object') return null;
  const m = data as Record<string, unknown>;
  switch (m.t) {
    case 'snapshot':
      return Array.isArray(m.workers) && Array.isArray(m.notifications) && Array.isArray(m.tasks) && typeof m.simClockSec === 'number' && typeof m.sentAtMs === 'number'
        ? (m as unknown as BridgeSnapshot)
        : null;
    case 'hello':
    case 'bye':
      return typeof m.workerId === 'string' ? { t: m.t, workerId: m.workerId } : null;
    case 'ping':
      return { t: 'ping' };
    case 'respond':
      return typeof m.notificationId === 'string' && typeof m.accept === 'boolean'
        ? { t: 'respond', notificationId: m.notificationId, accept: m.accept }
        : null;
    case 'withdraw':
      return typeof m.notificationId === 'string'
        ? { t: 'withdraw', notificationId: m.notificationId, ...(typeof m.reason === 'string' ? { reason: m.reason } : {}) }
        : null;
    case 'priority':
      return typeof m.workerId === 'string' && typeof m.taskId === 'string' && (m.priority === 'AOG' || m.priority === 'URGENT' || m.priority === 'ROUTINE')
        ? { t: 'priority', workerId: m.workerId, taskId: m.taskId, priority: m.priority }
        : null;
    case 'emergency':
      return typeof m.workerId === 'string' && typeof m.sheltered === 'boolean' ? { t: 'emergency', workerId: m.workerId, sheltered: m.sheltered } : null;
    default:
      return null;
  }
}

/** Канал или null, если браузер не поддерживает BroadcastChannel */
export function openBridgeChannel(): BroadcastChannel | null {
  try {
    return typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(BRIDGE_CHANNEL) : null;
  } catch {
    return null;
  }
}
