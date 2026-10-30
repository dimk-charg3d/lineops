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

import { CrewNotification, OtoTask, TaskPriority, Worker } from '../types';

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
  aogBy?: 'DISPATCHER' | 'ENGINEER';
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
}

export type EngineerMessage =
  | { t: 'hello'; workerId: string }
  | { t: 'bye'; workerId: string }
  | { t: 'ping' }
  | { t: 'respond'; notificationId: string; accept: boolean }
  | { t: 'withdraw'; notificationId: string; reason?: string }
  /** Объявить или снять AOG по своему вызову */
  | { t: 'priority'; workerId: string; taskId: string; priority: TaskPriority };

export type BridgeMessage = BridgeSnapshot | EngineerMessage;

/** Только то, что нужно приложению инженера: без путевых точек всех задач и служебных полей */
export function buildSnapshot(
  workers: Worker[],
  tasks: OtoTask[],
  notifications: CrewNotification[],
  simClockSec: number,
  nowMs: number,
  airfieldMode?: 'SVO' | 'CUSTOM',
  shiftStartHour?: number
): BridgeSnapshot {
  return {
    t: 'snapshot',
    sentAtMs: nowMs,
    simClockSec,
    ...(shiftStartHour != null ? { shiftStartHour } : {}),
    ...(airfieldMode ? { airfield: { mode: airfieldMode, key: airfieldMode } } : {}),
    workers: workers.map(w => ({
      id: w.id, name: w.name, categoryCode: w.categoryCode, status: w.status, x: w.x, y: w.y,
      baseId: w.baseId, vehicle: w.vehicle, dispatchedCount: w.dispatchedCount, ratings: w.ratings,
      ...(w.fullName ? { fullName: w.fullName } : {}), ...(w.position ? { position: w.position } : {})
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
