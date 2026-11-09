/**
 * ============================================================================
 * ТАБЛИЦА РЕШЕНИЙ НАЧАЛЬНИКА СМЕНЫ
 * ----------------------------------------------------------------------------
 * Все открытые вызовы одной таблицей: кто едет, успевает ли в норматив, кто
 * поедет вместо него и почему кого-то нельзя снять с работы. Новых правил здесь
 * нет: варианты — те же, что видит ядро назначения (свободные с допуском по
 * времени прибытия), а занятые оцениваются по правилам каскада (workStage).
 * Строки идут по риску: сначала те, что не успевают, затем впритык.
 * ============================================================================
 */
import type { CascadeProposal, CategoryCode, OtoTask, TaskPriority, Worker } from '../types/index';
import type { DispatchCandidate } from '../engine/types';
import { calculateTaskTransitProgressPct } from '../utils/progress';
import { repairStarted, workProgress, workStageLabel } from '../core/workStage';

export type BoardRisk = 'LATE' | 'TIGHT' | 'OK' | 'ON_SITE' | 'PAUSED';

/** Один исполнитель в разборе вызова */
export interface BoardOption {
  workerId: string;
  name: string;
  category: CategoryCode;
  /** Через сколько минут у борта; null — неизвестно (уже у борта) */
  etaMin: number | null;
  kind: 'ASSIGNED' | 'FREE' | 'BUSY';
  /** Что с ним: «в пути», «успевает», «ремонт начат — только решением начальника» */
  note: string;
  /** Подходит ли как замена: свободный успевает или занятого правила позволяют снять */
  usable: boolean;
}

export interface BoardRow {
  taskId: string;
  standId: string;
  standLabel: string;
  aircraftType: string;
  defectLabel: string;
  priority: TaskPriority;
  /** Порядок в таблице: 1 — первым требует внимания */
  rank: number;
  /** Где вызов сейчас: «ищем бригаду», «в пути», «осмотр», «ждёт деталь» */
  stage: string;
  /** Минут до срока прибытия; null — срок не идёт (бригада у борта, пауза) */
  slaLeftMin: number | null;
  /** Через сколько минут у борта назначенные; null — никто не едет */
  etaMin: number | null;
  crew: string[];
  risk: BoardRisk;
  /** На сколько минут опоздают при нынешнем назначении */
  lateMin: number;
  /** Лучшая замена: свободный, иначе тот, кого можно снять */
  backup: BoardOption | null;
  /** Одна фраза: почему так */
  why: string;
  /** Разбор: назначенные, свободные по времени прибытия, занятые с этапом работ */
  options: BoardOption[];
  cascade?: CascadeProposal;
}

export interface DecisionBoard {
  atSimSec: number;
  rows: BoardRow[];
  late: number;
  tight: number;
  paused: number;
}

export interface DecisionBoardInput {
  tasks: OtoTask[];
  workers: Worker[];
  simClockSec: number;
  slaWarnMin: number;
  /** Доля осмотра, когда решения MCC нет (регламент) */
  inspectPct: number;
  /** После какой доли работ инженера уже не снимают (настройка каскада) */
  almostDone: number;
  /** Свободные с допуском на этот вызов по времени прибытия (то же, что видит ядро назначения) */
  freeCandidates: (task: OtoTask) => DispatchCandidate[] | undefined;
  /** Время прибытия занятого инженера к борту вызова; null — не доедет */
  etaFrom: (worker: Worker, task: OtoTask) => number | null;
  /** Допуск инженера на этот вызов (категория и тип ВС) */
  canServe: (worker: Worker, task: OtoTask) => boolean;
}

const PRIORITY_RANK: Record<TaskPriority, number> = { AOG: 0, URGENT: 1, ROUTINE: 2 };
const RISK_RANK: Record<BoardRisk, number> = { LATE: 0, TIGHT: 1, OK: 2, ON_SITE: 3, PAUSED: 4 };
const MAX_FREE = 4;
const MAX_BUSY = 3;
const r1 = (v: number) => Math.round(v * 10) / 10;

function callStage(t: OtoTask, arrived: boolean, inspectPct: number, waitingAck: boolean): string {
  if (t.emergencyHold) return 'пауза ЧС';
  if (t.partHold) return 'ждёт деталь, бригада отпущена';
  if (t.awaitingApproval) return 'ждёт одобрения бригады';
  if (t.status === 'QUEUED') return 'ищем бригаду';
  if (t.status === 'DISPATCHED' && !arrived) return waitingAck ? 'ждём ответа инженера' : 'в пути';
  if (t.status === 'DISPATCHED') return 'у борта, ждут деталь';
  return workStageLabel(t, inspectPct);
}

export function buildDecisionBoard(input: DecisionBoardInput): DecisionBoard {
  const { tasks, workers, simClockSec, slaWarnMin, inspectPct, almostDone } = input;
  const workerById = new Map(workers.map(w => [w.id, w]));
  const taskById = new Map(tasks.map(t => [t.id, t]));
  const rows: Omit<BoardRow, 'rank'>[] = [];

  for (const t of tasks) {
    if (t.status === 'COMPLETED' || t.closure) continue;
    const paused = !!t.emergencyHold || !!t.partHold;
    const arrived = t.status === 'WORKING' || (t.crew.length > 0 && t.arrivedCount >= t.crew.length);
    const queued = t.status === 'QUEUED' || t.crew.length === 0;
    const waitingAck = t.crew.some(m => workerById.get(m.workerId)?.awaitingAck);
    const crewIds = new Set(t.crew.map(m => m.workerId));

    const slaLeftMin = !arrived && !paused && t.createdAtSimSec != null && t.slaLimitMinutes
      ? t.slaLimitMinutes - (simClockSec - t.createdAtSimSec) / 60 : null;
    const etaMin = !arrived && !queued ? (t.maxEtaMinutes || 0) * (1 - calculateTaskTransitProgressPct(t, workers) / 100) : null;

    let risk: BoardRisk;
    let lateMin = 0;
    if (paused) risk = 'PAUSED';
    else if (arrived) risk = 'ON_SITE';
    else if (slaLeftMin == null) risk = 'OK';
    else if (etaMin == null) {
      lateMin = Math.max(0, -slaLeftMin);
      risk = slaLeftMin <= 0 ? 'LATE' : t.priority === 'AOG' || slaLeftMin <= slaWarnMin ? 'TIGHT' : 'OK';
    } else {
      lateMin = Math.max(0, etaMin - slaLeftMin);
      risk = lateMin > 0 ? 'LATE' : slaLeftMin - etaMin < slaWarnMin ? 'TIGHT' : 'OK';
    }

    // Назначенные
    const options: BoardOption[] = t.crew.map(m => {
      const w = workerById.get(m.workerId);
      return {
        workerId: m.workerId, name: m.workerName, category: m.categoryCode,
        etaMin: etaMin != null ? r1(etaMin) : null, kind: 'ASSIGNED' as const, usable: true,
        note: arrived ? workStageLabel(t, inspectPct) : w?.awaitingAck ? 'ждём ответа' : 'в пути'
      };
    });

    // Варианты нужны, пока бригада не у борта и вызов не на паузе
    let backup: BoardOption | null = null;
    if (!arrived && !paused) {
      const free = (input.freeCandidates(t) ?? []).filter(c => !crewIds.has(c.workerId)).slice(0, MAX_FREE);
      for (const c of free) {
        const fits = slaLeftMin == null || c.etaMinutes <= slaLeftMin;
        options.push({
          workerId: c.workerId, name: c.workerName, category: c.categoryCode, etaMin: r1(c.etaMinutes), kind: 'FREE', usable: true,
          note: fits ? 'свободен, успевает' : `свободен, не успеет на ${r1(c.etaMinutes - (slaLeftMin ?? 0))} мин`
        });
      }
      const freeFits = free.some(c => slaLeftMin == null || c.etaMinutes <= slaLeftMin);
      // Занятых смотрим, как каскад: только для критичных и только если свободные не успевают
      if (!freeFits && t.priority !== 'ROUTINE') {
        const busy: BoardOption[] = [];
        for (const w of workers) {
          if (w.offShift || crewIds.has(w.id) || w.status !== 'WORKING_ON_SITE' || !w.currentTaskId) continue;
          const low = taskById.get(w.currentTaskId);
          if (!low || low.status !== 'WORKING' || !input.canServe(w, t)) continue;
          const eta = input.etaFrom(w, t);
          if (eta == null) continue;
          const stage = workStageLabel(low, inspectPct);
          let note: string;
          let usable = false;
          if (low.priority === 'AOG') note = `на AOG ${low.id} — не снимают`;
          else if (low.crew.length !== 1) note = `в бригаде на ${low.id} — бригады не разбивают`;
          else if (workProgress(low) > almostDone) note = `${stage} на ${low.id} — почти закончил, не снимают`;
          else if (repairStarted(low, inspectPct)) { note = `${stage} на ${low.id} — снять только решением начальника`; usable = true; }
          else { note = `${stage} на ${low.id} — можно снять`; usable = true; }
          busy.push({ workerId: w.id, name: w.name, category: w.categoryCode, etaMin: r1(eta), kind: 'BUSY', note, usable });
        }
        busy.sort((a, b) => Number(b.usable) - Number(a.usable) || (a.etaMin ?? Infinity) - (b.etaMin ?? Infinity));
        options.push(...busy.slice(0, MAX_BUSY));
      }
      backup = options.find(o => o.kind !== 'ASSIGNED' && o.usable && (o.kind === 'BUSY' || slaLeftMin == null || (o.etaMin ?? Infinity) <= slaLeftMin))
        ?? options.find(o => o.kind === 'FREE') ?? null;
    }

    let why: string;
    if (t.cascadeProposal) why = `Предложено снять ${t.cascadeProposal.workerName} с ${t.cascadeProposal.lowTaskId}: нужно решение`;
    else if (paused || t.awaitingApproval) why = t.waitingReason ?? callStage(t, arrived, inspectPct, waitingAck);
    else if (arrived) why = 'Бригада у борта: норматив прибытия выполнен';
    else if (queued) why = t.waitingReason ?? (backup ? `Ближайший с допуском ${t.categoryCode}: ${backup.name}, ${backup.etaMin} мин` : `Нет свободных с допуском ${t.categoryCode}`);
    else if (risk === 'LATE' && backup && backup.etaMin != null && etaMin != null && backup.etaMin < etaMin) why = `Не успевает; ${backup.name} был бы у борта раньше — ${backup.etaMin} мин`;
    else if (risk === 'LATE') why = 'Не успевает, и быстрее никто не доедет: предупредите MCC';
    else why = `Едет ближайший с допуском ${t.categoryCode}`;

    rows.push({
      taskId: t.id, standId: t.standId, standLabel: t.standLabel, aircraftType: t.aircraftType, defectLabel: t.defectLabel || t.categoryLabel,
      priority: t.priority, stage: callStage(t, arrived, inspectPct, waitingAck),
      slaLeftMin: slaLeftMin != null ? r1(slaLeftMin) : null, etaMin: etaMin != null ? r1(etaMin) : null,
      crew: t.crew.map(m => m.workerName), risk, lateMin: r1(lateMin), backup, why, options,
      ...(t.cascadeProposal ? { cascade: t.cascadeProposal } : {})
    });
  }

  rows.sort((a, b) => RISK_RANK[a.risk] - RISK_RANK[b.risk] || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
    || (a.slaLeftMin ?? Infinity) - (b.slaLeftMin ?? Infinity) || a.taskId.localeCompare(b.taskId));
  return {
    atSimSec: simClockSec,
    rows: rows.map((r, i) => ({ ...r, rank: i + 1 })),
    late: rows.filter(r => r.risk === 'LATE').length,
    tight: rows.filter(r => r.risk === 'TIGHT').length,
    paused: rows.filter(r => r.risk === 'PAUSED').length
  };
}
