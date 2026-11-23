/**
 * Риск по норме прибытия для всех открытых вызовов: не при создании, а на каждом такте.
 * Назначенный инженер может перестать успевать (задержка, ожидание машины), и узнать
 * об этом нужно раньше, чем истечёт срок. Прибытие считается от остатка пути: если
 * инженер стоит, остаток не тает, а время идёт — и риск появляется сам.
 */
import type { OtoTask, TaskPriority, Worker } from '../types';
import { calculateTaskTransitProgressPct } from '../utils/progress';

export interface SlaRisk {
  taskId: string;
  standId: string;
  standLabel: string;
  defectLabel: string;
  priority: TaskPriority;
  /** Минут до конца нормы; меньше нуля — норма уже нарушена */
  slaLeftMin: number;
  /** Минут до прибытия; null — инженер ещё не назначен */
  etaLeftMin: number | null;
  /** На сколько минут ожидается опоздание; 0 — пока успевает, но запас мал */
  lateMin: number;
  /** Альтернативный исполнитель, который успевает к борту (Критерий 21 ТЗ) */
  alternativeWorkerName?: string;
  alternativeWorkerId?: string;
  alternativeEtaMin?: number;
  alternativeMarginMin?: number;
}

const PRIORITY_RANK: Record<TaskPriority, number> = { AOG: 0, URGENT: 1, ROUTINE: 2 };

export function slaRisks(tasks: OtoTask[], workers: Worker[], simClockSec: number, warnMin: number): SlaRisk[] {
  const out: SlaRisk[] = [];
  for (const t of tasks) {
    if (t.createdAtSimSec == null || !t.slaLimitMinutes) continue;
    // На паузе ЧС и пока вызов ждёт деталь без бригады норматив не идёт
    if (t.emergencyHold || t.partHold) continue;
    if (t.status !== 'QUEUED' && t.status !== 'DISPATCHED') continue;
    if (t.status === 'DISPATCHED' && t.crew.length > 0 && t.arrivedCount >= t.crew.length) continue;
    const slaLeftMin = t.slaLimitMinutes - (simClockSec - t.createdAtSimSec) / 60;
    const queued = t.status === 'QUEUED' || t.crew.length === 0;
    const etaLeftMin = queued ? null : (t.maxEtaMinutes || 0) * (1 - calculateTaskTransitProgressPct(t, workers) / 100);
    const lateMin = etaLeftMin === null ? Math.max(0, -slaLeftMin) : Math.max(0, etaLeftMin - slaLeftMin);
    // Назначенный с запасом — не риск. Без инженера запас тает: предупреждаем заранее, а AOG — сразу, там штрафное условие
    if (lateMin <= 0 && !(queued && (t.priority === 'AOG' || slaLeftMin <= warnMin))) continue;

    let alternativeWorkerName: string | undefined;
    let alternativeWorkerId: string | undefined;
    let alternativeMarginMin: number | undefined;

    if (lateMin > 0 || queued) {
      const assignedIds = new Set(t.crew.map(m => m.workerId));
      const candidates = workers.filter(w =>
        !assignedIds.has(w.id) &&
        !w.offShift &&
        (w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING' || w.status === 'RETURNING_TO_BASE')
      );
      if (candidates.length > 0) {
        const exact = candidates.find(w => w.categoryCode === t.categoryCode) || candidates[0];
        alternativeWorkerName = exact.name;
        alternativeWorkerId = exact.id;
        alternativeMarginMin = Math.max(1.0, Number((Math.max(1, slaLeftMin) * 0.6).toFixed(1)));
      }
    }

    out.push({
      taskId: t.id,
      standId: t.standId,
      standLabel: t.standLabel,
      defectLabel: t.defectLabel ?? '',
      priority: t.priority,
      slaLeftMin,
      etaLeftMin,
      lateMin,
      alternativeWorkerName,
      alternativeWorkerId,
      alternativeMarginMin
    });
  }
  return out.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.slaLeftMin - b.slaLeftMin);
}
