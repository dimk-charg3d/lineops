/**
 * ============================================================================
 * АНОМАЛИИ СМЕНЫ ДЛЯ КАБИНЕТА НАЧАЛЬНИКА
 * ----------------------------------------------------------------------------
 * Не выдумывает метрик: собирает только то, что есть в состоянии ядра —
 * возраст вызова в очереди, неотвеченные уведомления, допуск и занятость,
 * свободную спецтехнику, остаток пути и признак GPS. Пороги приходят из
 * регламента смены, поэтому их можно менять в «Параметрах».
 * ============================================================================
 */
import type { CrewNotification, Emergency, OtoTask, Worker } from '../types';
import { EMERGENCY_ACK_SEC } from './emergency';
import type { Regulation } from './regulation';
import { explainCandidates } from './candidateExplain';
import { evaluateWorker } from '../core/qualification';
import { gseSummary } from './vehiclePool';
import { VEHICLE_KIND_LABELS } from '../constants/faultCatalog';
import { calculateTaskTransitProgressPct } from '../utils/progress';

export type AnomalyKind = 'QUEUE_LONG' | 'NO_REPLY' | 'ROUTE_STALLED' | 'NO_QUALIFIED' | 'NO_FREE_QUALIFIED' | 'NO_VEHICLE' | 'GPS_LOST' | 'EMERGENCY_NO_ACK';

export interface ShiftAnomaly {
  id: string;
  kind: AnomalyKind;
  tone: 'danger' | 'warn';
  taskId?: string;
  workerId?: string;
  title: string;
  detail: string;
  /** Что проверить или сделать; null — данных для совета нет */
  action: string | null;
}

export interface RouteWatch {
  /** Минут осталось по расчёту и с какого момента значение не уменьшается */
  [taskId: string]: { remainingMin: number; sinceSec: number };
}

export interface AnomalyInput {
  tasks: OtoTask[];
  workers: Worker[];
  notifications: CrewNotification[];
  /** Стоянки смены: нужны для проверки допуска на тип ВС */
  stands: { id: string; label: string; aircraftType: string }[];
  simClockSec: number;
  regulation: Regulation;
  routeWatch: RouteWatch;
  /** Действующая ЧС: кто из зоны не отвечает на тревогу */
  emergency?: Emergency | null;
}

export interface AnomalyResult {
  anomalies: ShiftAnomaly[];
  routeWatch: RouteWatch;
}

const fmtMin = (min: number) => `${Math.max(0, Math.round(min * 10) / 10).toString().replace('.', ',')} мин`;
const shortStand = (label: string) => label.replace(/^Стоянка\s*/i, '');

export function buildShiftAnomalies(input: AnomalyInput): AnomalyResult {
  const { tasks, workers, notifications, stands, simClockSec, regulation, routeWatch, emergency } = input;
  const out: ShiftAnomaly[] = [];
  const nextWatch: RouteWatch = {};
  const standOf = (id: string) => stands.find(s => s.id === id);
  const vehicleFree = new Map(gseSummary().map(g => [g.kind, g.free]));
  const busyIds = new Set(tasks.filter(t => t.status === 'DISPATCHED' || t.status === 'WORKING').flatMap(t => t.crew.map(m => m.workerId)));

  // ЧС: сотрудник из зоны с телефоном не ответил на тревогу и не в укрытии — его ищут первым
  if (emergency) {
    const since = simClockSec - emergency.declaredSimSec;
    for (const r of emergency.roll) {
      if (!r.phone || r.state === 'SHELTERED' || r.ackSimSec != null || since <= EMERGENCY_ACK_SEC) continue;
      out.push({
        id: `${emergency.id}:${r.workerId}:noack`, kind: 'EMERGENCY_NO_ACK', tone: 'danger', workerId: r.workerId,
        title: `${r.workerName} не отвечает на тревогу ЧС`,
        detail: `${emergency.label}: ${Math.round(since)} с без ответа. Укрытие — ${r.shelterLabel}.`,
        action: 'Позвоните сотруднику; последняя точка — на карте.'
      });
    }
  }

  for (const task of tasks) {
    if (task.status === 'COMPLETED') continue;
    // Пауза ЧС или ждёт деталь без бригады: ожидание — решение, а не сбой подбора
    if (task.emergencyHold || task.partHold) continue;
    const stand = standOf(task.standId);
    const label = shortStand(task.standLabel);

    if (task.status === 'QUEUED' && (task.elapsedQueueSec ?? 0) > regulation.anomalyQueueMin * 60) {
      out.push({
        id: `${task.id}:queue`, kind: 'QUEUE_LONG', tone: (task.elapsedQueueSec ?? 0) > regulation.slaMinutes * 60 ? 'danger' : 'warn',
        taskId: task.id,
        title: `Вызов ${task.id} ждёт ${fmtMin((task.elapsedQueueSec ?? 0) / 60)}`,
        detail: `Стоянка ${label}: ${task.defectLabel || task.categoryLabel}. Порог очереди — ${regulation.anomalyQueueMin} мин.`,
        action: task.waitingReason ?? 'Причина ожидания в данных не указана.'
      });
    }

    if (task.status === 'QUEUED' && stand && !task.noRoute && !task.waitingReason?.includes('нет маршрута') && !task.waitingReason?.includes('Проезд заблокирован')) {
      const slots = task.requiredCrew?.length ? task.requiredCrew : [{ categoryCode: task.categoryCode, count: 1 }];
      let admitted = 0;
      let freeAdmitted = 0;
      for (const slot of slots) {
        const admittedForSlot = workers.filter(w => evaluateWorker(w, { cat: slot.categoryCode, aircraftType: task.aircraftType || stand.aircraftType }).ok);
        admitted += admittedForSlot.length;
        freeAdmitted += admittedForSlot.filter(w => !w.offShift && !busyIds.has(w.id) && (w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING')
          && !(w.unavailableUntilSimSec && w.unavailableUntilSimSec > simClockSec)).length;
      }
      if (admitted === 0) {
        out.push({
          id: `${task.id}:qualified`, kind: 'NO_QUALIFIED', tone: 'danger', taskId: task.id,
          title: `Нет допущенных на ${task.id}`,
          detail: `Стоянка ${label}: ни один сотрудник не допущен на ${task.aircraftType || stand.aircraftType} по категории ${task.categoryCode}.`,
          action: 'Проверьте допуски сотрудников или состав бригады в каталоге.'
        });
      } else if (freeAdmitted === 0) {
        const why = explainCandidates({ catCode: task.categoryCode, stand, workers, tasks, simClockSec });
        out.push({
          id: `${task.id}:busy`, kind: 'NO_FREE_QUALIFIED', tone: 'warn', taskId: task.id,
          title: `Все допущенные на ${task.id} заняты`,
          detail: `Допущены ${admitted}, свободных нет. Заняты: ${why.busyQualified.length}, недоступны: ${why.offDuty.length}.`,
          action: task.waitingReason ?? 'Можно снять исполнителя с другого вызова или усилить смену.'
        });
      }
    }

    if (task.status === 'QUEUED' && task.requiredVehicle && (vehicleFree.get(task.requiredVehicle) ?? 0) === 0) {
      out.push({
        id: `${task.id}:vehicle`, kind: 'NO_VEHICLE', tone: 'danger', taskId: task.id,
        title: `Нет спецтехники: ${VEHICLE_KIND_LABELS[task.requiredVehicle]}`,
        detail: `Вызов ${task.id} на стоянке ${label} требует ${VEHICLE_KIND_LABELS[task.requiredVehicle]}, свободных единиц в автопарках нет.`,
        action: 'Дождитесь возврата техники или измените требование в каталоге для новых вызовов.'
      });
    }

    if (task.status === 'DISPATCHED' && task.crew.length > 0) {
      const progress = calculateTaskTransitProgressPct(task, workers);
      const remaining = Math.max(0, (task.maxEtaMinutes || 0) * (1 - progress / 100));
      const prev = routeWatch[task.id];
      if (prev && remaining >= prev.remainingMin - 0.05) {
        const still = simClockSec - prev.sinceSec;
        if (still >= regulation.anomalyRouteStallSec) {
          out.push({
            id: `${task.id}:route`, kind: 'ROUTE_STALLED', tone: 'warn', taskId: task.id,
            title: `Остаток пути к ${task.id} не уменьшается ${Math.round(still)} с`,
            detail: `Стоянка ${label}: расчётный остаток ${fmtMin(remaining)} не меняется. Экипаж: ${task.crew.map(m => m.workerName).join(', ')}.`,
            action: 'Проверьте связь с инженером и маршрут на карте.'
          });
        }
        nextWatch[task.id] = prev;
      } else {
        nextWatch[task.id] = { remainingMin: remaining, sinceSec: simClockSec };
      }
    }
  }

  for (const n of notifications) {
    if (n.status !== 'SENT') continue;
    const waited = simClockSec - n.sentAtSimSec;
    if (waited > regulation.anomalyReplySec) {
      out.push({
        id: `${n.id}:reply`, kind: 'NO_REPLY', tone: n.priority === 'AOG' ? 'danger' : 'warn', taskId: n.taskId, workerId: n.workerId,
        title: `${n.workerName} не отвечает ${Math.round(waited)} с`,
        detail: `Вызов ${n.taskId}, стоянка ${shortStand(n.standLabel)}. Отправлено ${n.sentAtSimSec < 0 ? '' : `на ${Math.round(n.sentAtSimSec)} с смены`}. Порог — ${regulation.anomalyReplySec} с.`,
        action: 'Позвонить инженеру или снять его с вызова: без ответа система передаст вызов сама.'
      });
    }
  }

  for (const w of workers) {
    if (w.offShift || !w.gps) continue;
    if (!w.gps.live && (w.status === 'IN_TRANSIT' || w.status === 'WORKING_ON_SITE' || w.status === 'BOARDING_VEHICLE')) {
      out.push({
        id: `${w.id}:gps`, kind: 'GPS_LOST', tone: 'warn', workerId: w.id, taskId: w.currentTaskId,
        title: `GPS потерян: ${w.name}`,
        detail: w.currentTaskId ? `Сотрудник на вызове ${w.currentTaskId}; последняя точка телефона устарела. Порог — ${regulation.anomalyGpsLostSec} с.` : `Последняя точка телефона устарела. Порог — ${regulation.anomalyGpsLostSec} с.`,
        action: 'Позиция на карте считается по маршруту; проверьте телефон инженера.'
      });
    }
  }

  return { anomalies: out, routeWatch: nextWatch };
}
