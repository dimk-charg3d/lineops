/**
 * ============================================================================
 * ОБЪЯСНИМОСТЬ ОТБОРА КАНДИДАТОВ
 * ----------------------------------------------------------------------------
 * Списки кандидатов в диспетчере и в `getCategoryCandidates` молча отсеивают
 * недопущенных и занятых. Этот модуль восстанавливает картину для диспетчера:
 * КОГО и ПОЧЕМУ система не предложила.
 *
 * Три группы (каждый сотрудник попадает не более чем в одну):
 *   - `rejected`      — не допущен к этой стоянке (категория / тип ВС / срок отметки);
 *                       причина берётся из `evaluateWorker`. Занятость не учитывается:
 *                       недопущенный остаётся недопущенным, даже если он занят;
 *   - `busyQualified` — допуск есть, но сотрудник занят на других вызовах;
 *   - `offDuty`       — допуск есть, не занят, но временно недоступен
 *                       (`unavailableUntilSimSec` в будущем, например отказ от вызова).
 *
 * Модуль чистый: без React и без доступа к состоянию симуляции.
 * ============================================================================
 */

import type { CategoryCode, OtoTask, Stand, Worker, CompanyAuthorization } from '../types/index';
import { evaluateWorker, type DenialCode } from '../core/qualification';

export interface RejectedCandidate {
  workerId: string;
  workerName: string;
  categoryCode: CategoryCode;
  code: DenialCode;
  reason: string;
}

export interface BusyQualifiedCandidate {
  workerId: string;
  workerName: string;
  categoryCode: CategoryCode;
  /** Вызов, на котором занят сотрудник (если найден среди активных задач) */
  taskId?: string;
  standLabel?: string;
  /**
   * Оценка момента освобождения (сим-секунды) или undefined, если оценить нечестно.
   *
   * Считается ТОЛЬКО для задачи в статусе WORKING: `simClockSec + (targetWorkSec - elapsedWorkSec)`.
   * Это время окончания работ на борту; дорога обратно на базу/патруль не включена.
   * Для DISPATCHED (бригада в пути) длительность дороги и работ заранее неизвестна,
   * для сотрудника без найденной задачи (например, возвращается на базу) — тоже.
   * В этих случаях значение не выдумывается.
   */
  busyUntilSimSec?: number;
}

export interface OffDutyCandidate {
  workerId: string;
  workerName: string;
  categoryCode: CategoryCode;
  unavailableUntilSimSec: number;
  /** Снят со смены: срока нет */
  offShift?: boolean;
}

export interface BlockedRouteCandidate {
  workerId: string;
  workerName: string;
  categoryCode: CategoryCode;
  reason: string;
}

export interface CandidateExplanation {
  rejected: RejectedCandidate[];
  busyQualified: BusyQualifiedCandidate[];
  offDuty: OffDutyCandidate[];
  blockedRoute: BlockedRouteCandidate[];
}

export interface ExplainCandidatesInput {
  /** Категория слота, для которого подбирается сотрудник */
  catCode: CategoryCode;
  /** Стоянка вызова (даёт тип ВС для проверки допуска) */
  stand: Pick<Stand, 'aircraftType'> & Partial<Pick<Stand, 'id'>>;
  workers: Worker[];
  tasks: OtoTask[];
  /** Занятые ID; если не передан, строится из активных задач */
  busyIds?: Set<string>;
  simClockSec: number;
  /** Дата вызова ISO для проверки срока отметок; по умолчанию SIM_TODAY */
  onDate?: string;
  /** Требуемый специальный допуск ФАП-285 */
  requiredAuthorization?: CompanyAuthorization;
  /** Проверка досягаемости стоянки для сотрудника с учётом перекрытий */
  isWorkerReachable?: (w: Worker) => boolean;
}

const isFreeStatus = (w: Worker) => w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING';

export function explainCandidates(input: ExplainCandidatesInput): CandidateExplanation {
  const { catCode, stand, workers, tasks, simClockSec, onDate } = input;

  // Активная задача по каждому сотруднику бригады
  const activeTaskByWorker = new Map<string, OtoTask>();
  for (const t of tasks) {
    if (t.status !== 'DISPATCHED' && t.status !== 'WORKING') continue;
    for (const m of t.crew) activeTaskByWorker.set(m.workerId, t);
  }
  const busyIds = input.busyIds ?? new Set(activeTaskByWorker.keys());

  const rejected: RejectedCandidate[] = [];
  const busyQualified: BusyQualifiedCandidate[] = [];
  const offDuty: OffDutyCandidate[] = [];
  const blockedRoute: BlockedRouteCandidate[] = [];

  for (const w of workers) {
    const verdict = evaluateWorker(w, { cat: catCode, aircraftType: stand.aircraftType, onDate, requiredAuthorization: input.requiredAuthorization });
    if (!verdict.ok) {
      rejected.push({
        workerId: w.id,
        workerName: w.name,
        categoryCode: w.categoryCode,
        code: verdict.code,
        reason: verdict.reason
      });
      continue;
    }

    if (w.offShift) {
      offDuty.push({ workerId: w.id, workerName: w.name, categoryCode: w.categoryCode, unavailableUntilSimSec: Number.MAX_SAFE_INTEGER, offShift: true });
      continue;
    }

    if (busyIds.has(w.id) || !isFreeStatus(w)) {
      const task = activeTaskByWorker.get(w.id);
      const entry: BusyQualifiedCandidate = {
        workerId: w.id,
        workerName: w.name,
        categoryCode: w.categoryCode,
        taskId: task?.id,
        standLabel: task?.standLabel
      };
      if (task && task.status === 'WORKING') {
        entry.busyUntilSimSec = simClockSec + Math.max(0, task.targetWorkSec - task.elapsedWorkSec);
      }
      busyQualified.push(entry);
      continue;
    }

    if (w.unavailableUntilSimSec !== undefined && w.unavailableUntilSimSec > simClockSec) {
      offDuty.push({
        workerId: w.id,
        workerName: w.name,
        categoryCode: w.categoryCode,
        unavailableUntilSimSec: w.unavailableUntilSimSec
      });
      continue;
    }

    if (input.isWorkerReachable && !input.isWorkerReachable(w)) {
      blockedRoute.push({
        workerId: w.id,
        workerName: w.name,
        categoryCode: w.categoryCode,
        reason: 'Проезд заблокирован: нет маршрута к стоянке из-за перекрытия дорог'
      });
      continue;
    }
  }

  // Сначала «почти подошли» (просрочка, нет допуска на тип), затем чужая категория
  const rank = (c: DenialCode) => (c === 'WRONG_CATEGORY' ? 1 : 0);
  rejected.sort((a, b) => rank(a.code) - rank(b.code) || a.workerName.localeCompare(b.workerName, 'ru'));
  busyQualified.sort((a, b) => (a.busyUntilSimSec ?? Infinity) - (b.busyUntilSimSec ?? Infinity));
  offDuty.sort((a, b) => a.unavailableUntilSimSec - b.unavailableUntilSimSec);
  blockedRoute.sort((a, b) => a.workerName.localeCompare(b.workerName, 'ru'));

  return { rejected, busyQualified, offDuty, blockedRoute };
}
