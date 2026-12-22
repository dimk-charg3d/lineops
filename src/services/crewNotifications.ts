/**
 * ============================================================================
 * УВЕДОМЛЕНИЯ СОТРУДНИКАМ О ВЫЗОВЕ (CREW NOTIFICATIONS)
 * ----------------------------------------------------------------------------
 * Требование задания: система «через программный интерфейс (корпоративный бот,
 * приложение) уведомляет [сотрудника] об имеющемся ВС поблизости, предлагает
 * приступить к перемещению до ВС».
 *
 * Модуль не знает про React и симуляцию: он сравнивает состав бригад до и
 * после работы ядра назначения и формирует сообщения.
 *   - сотрудник появился в бригаде задачи  → новое уведомление (SENT);
 *   - сотрудник снят с задачи (замена, перехват AOG, отмена) → его активное
 *     уведомление по этой задаче отменяется (CANCELLED).
 *
 * В прототипе канал доставки — экран «Телефон инженера» внутри приложения.
 * Формат сообщения (buildMessageText) совпадает с тем, что уйдет в
 * корпоративный мессенджер при интеграции.
 * ============================================================================
 */

import { CrewNotification, OtoTask, TaskCrewMember } from '../types';
import { getRegulation } from './regulation';

/** Сколько сим-секунд симулированный сотрудник «читает» уведомление до подтверждения (по умолчанию; действующее — в регламенте) */
export const AUTO_ACK_MIN_SEC = 4;
export const AUTO_ACK_MAX_SEC = 12;

/** На сколько сим-секунд сотрудник выбывает из подбора после отказа (по умолчанию; действующее — в регламенте) */
export const DECLINE_COOLDOWN_SEC = 300;

/** Максимум хранимых уведомлений (старые вытесняются) */
const MAX_LOG = 120;

/** Детерминированная задержка автоподтверждения: одинаковая для пары задача+сотрудник */
export function autoAckDelaySec(taskId: string, workerId: string): number {
  let h = 0;
  const key = `${taskId}:${workerId}`;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  const { autoAckMinSec: lo, autoAckMaxSec: hi } = getRegulation();
  if (typeof process !== 'undefined' && process.env?.LINEOPS_TEST_TICK === '1') return hi;
  return lo + (h % (hi - lo + 1));
}

const isLive = (t: OtoTask) => t.status === 'DISPATCHED' || t.status === 'WORKING';

/** Убирает служебные символы из подписи транспорта: в сообщении только текст */
const cleanVehicleLabel = (label: string) => label.replace(/^[^\p{L}\p{N}]+/u, '').trim();

/** Что сотруднику делать с деталью: забрать на складе по пути или ждать шаттл у борта */
export function partNoteFor(task: OtoTask, workerId: string): string | undefined {
  const p0 = task.partPlan;
  if (!p0 || p0.mode === 'NONE') return p0 ? p0.explanation : undefined;
  // Инженеру — всё, что нужно со склада: деталь и комплект оснастки
  const p = p0.toolName && p0.toolName !== p0.partName ? { ...p0, partName: `${p0.partName}» и комплект «${p0.toolName}` } : p0;
  if (p.mode === 'VIA_STORE') {
    return p.carrierWorkerId === workerId
      ? `Заберите «${p.partName}» на складе ЗИП ${p.storeLabel} по пути к борту.`
      : `«${p.partName}» несёт ${p.carrierName} со склада ЗИП ${p.storeLabel}.`;
  }
  if (p.mode === 'QUEUED') return `Идите к борту напрямую. «${p.partName}» привезёт первый освободившийся шаттл, ориентир ~${p.partEtaMin} мин. На склад не заходите.`;
  if (p.mode === 'ORDER') return `«${p.partName}» нет на складах, ждём поставку (~${p.partEtaMin} мин). Идите к борту, проведите диагностику.`;
  return `«${p.partName}» привезёт к борту ${p.courierLabel} со склада ЗИП ${p.storeLabel} — через ~${p.partEtaMin} мин. На склад не заходите.`;
}

export function makeNotification(task: OtoTask, m: TaskCrewMember, nowSimSec: number): CrewNotification {
  return {
    id: `N-${task.id}-${m.workerId}-${Math.round(nowSimSec * 10)}`,
    taskId: task.id,
    workerId: m.workerId,
    workerName: m.workerName,
    categoryCode: m.categoryCode,
    standLabel: task.standLabel.replace(/^Стоянка\s*/i, ''),
    aircraftType: task.aircraftType,
    defectLabel: task.defectLabel || task.categoryLabel,
    priority: task.priority,
    etaMinutes: m.etaMinutes,
    distanceMeters: m.distanceMeters,
    vehicleLabel: cleanVehicleLabel(m.vehicleLabel),
    startLocationText: m.startLocationText,
    waypoints: m.waypoints,
    status: 'SENT',
    sentAtSimSec: nowSimSec,
    autoAckAtSimSec: nowSimSec + autoAckDelaySec(task.id, m.workerId),
    partNote: partNoteFor(task, m.workerId)
  };
}

export interface NotificationDiff {
  /** Обновленный журнал (новые — в начале) */
  notifications: CrewNotification[];
  /** Сотрудники, получившие новое уведомление в этом шаге */
  notifiedWorkerIds: string[];
  /** Сотрудники, у которых отменено неподтвержденное уведомление */
  cancelledWorkerIds: string[];
}

/**
 * Сравнивает состав бригад «до» и «после» и обновляет журнал уведомлений.
 */
export function diffCrewNotifications(
  prevTasks: OtoTask[],
  nextTasks: OtoTask[],
  log: CrewNotification[],
  nowSimSec: number
): NotificationDiff {
  const prevCrew = new Map<string, Set<string>>();
  for (const t of prevTasks) {
    if (isLive(t)) prevCrew.set(t.id, new Set(t.crew.map(m => m.workerId)));
  }

  const created: CrewNotification[] = [];
  const cancelKeys = new Set<string>();
  const nextIds = new Set<string>();

  for (const t of nextTasks) {
    nextIds.add(t.id);
    const before = prevCrew.get(t.id) || new Set<string>();
    const after = isLive(t) ? new Set(t.crew.map(m => m.workerId)) : new Set<string>();
    if (isLive(t)) {
      for (const m of t.crew) {
        if (!before.has(m.workerId)) created.push(makeNotification(t, m, nowSimSec));
      }
    }
    if (t.status !== 'COMPLETED') {
      for (const wId of before) {
        if (!after.has(wId)) cancelKeys.add(`${t.id}:${wId}`);
      }
    }
  }
  // Задача исчезла целиком (отменена диспетчером)
  for (const [taskId, crew] of prevCrew) {
    if (!nextIds.has(taskId)) crew.forEach(wId => cancelKeys.add(`${taskId}:${wId}`));
  }

  const cancelledWorkerIds: string[] = [];
  const updated = log.map(n => {
    if ((n.status === 'SENT' || n.status === 'ACCEPTED') && cancelKeys.has(`${n.taskId}:${n.workerId}`)) {
      if (n.status === 'SENT') cancelledWorkerIds.push(n.workerId);
      return { ...n, status: 'CANCELLED' as const, respondedAtSimSec: nowSimSec };
    }
    return n;
  });

  return {
    notifications: created.length > 0 || cancelKeys.size > 0 ? [...created, ...updated].slice(0, MAX_LOG) : log,
    notifiedWorkerIds: created.map(n => n.workerId),
    cancelledWorkerIds
  };
}

/**
 * Автоподтверждение: симулированные сотрудники принимают вызов через несколько
 * секунд. Сотрудники, за которых отвечает человек (один ID или набор), ждут нажатия.
 */
export function applyAutoAck(
  log: CrewNotification[],
  nowSimSec: number,
  manualWorkerIds: string | ReadonlySet<string> | null
): { notifications: CrewNotification[]; acceptedWorkerIds: string[] } {
  const acceptedWorkerIds: string[] = [];
  const isManual = (id: string) =>
    typeof manualWorkerIds === 'string' ? id === manualWorkerIds : !!manualWorkerIds && manualWorkerIds.has(id);
  let changed = false;
  const notifications = log.map(n => {
    if (n.status !== 'SENT' || isManual(n.workerId) || nowSimSec < n.autoAckAtSimSec) return n;
    changed = true;
    acceptedWorkerIds.push(n.workerId);
    return { ...n, status: 'ACCEPTED' as const, respondedAtSimSec: n.autoAckAtSimSec };
  });
  return { notifications: changed ? notifications : log, acceptedWorkerIds };
}

/** Текст сообщения в том виде, в каком он уйдет в корпоративный мессенджер */
export function buildMessageText(n: CrewNotification): string {
  const km = n.distanceMeters >= 1000 ? `${(n.distanceMeters / 1000).toFixed(1)} км` : `${Math.round(n.distanceMeters)} м`;
  return (
    `${n.priority === 'AOG' ? 'AOG. ' : ''}Вызов ОТО: стоянка ${n.standLabel}, ${(n.aircraftType || 'ВС').split(' (')[0]}. ` +
    `Неисправность: ${n.defectLabel}. ` +
    `Маршрут: ${n.etaMinutes} мин, ${km}, ${n.vehicleLabel.toLowerCase()}. ` +
    `Регламент прибытия — 15 мин. Приступить к перемещению?`
  );
}
