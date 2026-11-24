/**
 * Риск по норме прибытия для всех открытых вызовов: не при создании, а на каждом такте.
 * Назначенный инженер может перестать успевать (задержка, ожидание машины), и узнать
 * об этом нужно раньше, чем истечёт срок. Прибытие считается от остатка пути: если
 * инженер стоит, остаток не тает, а время идёт — и риск появляется сам.
 */
import type { OtoTask, TaskPriority, Worker } from '../types';
import { canServe } from '../core/qualification';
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

export function slaRisks(
  tasks: OtoTask[],
  workers: Worker[],
  simClockSec: number,
  warnMin: number,
  calculateEta?: (w: Worker, standId: string) => number | null,
  standById?: Map<string, { x: number; y: number }>
): SlaRisk[] {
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
    let alternativeEtaMin: number | undefined;
    let alternativeMarginMin: number | undefined;

    if (lateMin > 0 || queued) {
      const assignedIds = new Set(t.crew.map(m => m.workerId));
      const candidates = workers.filter(w =>
        !assignedIds.has(w.id) &&
        !w.offShift &&
        (w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING' || w.status === 'RETURNING_TO_BASE') &&
        canServe(w, t.categoryCode, t.aircraftType)
      );
      if (candidates.length > 0) {
        let bestCandidate: Worker | null = null;
        let bestEta = Infinity;
        let bestMargin = -Infinity;

        for (const cand of candidates) {
          let eta: number | null = null;
          if (calculateEta) {
            try {
              eta = calculateEta(cand, t.standId);
            } catch {
              eta = null;
            }
          }
          if (eta == null || !Number.isFinite(eta)) {
            // Реалистичный гео-расчет времени движения с учетом скорости (пешком 1.39 м/с = 5 км/ч, машина 5.56 м/с = 20 км/ч)
            const standPos = standById?.get(t.standId);
            if (standPos && Number.isFinite(cand.x) && Number.isFinite(cand.y)) {
              const distM = Math.hypot((cand.x - standPos.x) * 40.0, (cand.y - standPos.y) * 28.0);
              const speedMps = cand.vehicle === 'APRON_VEHICLE' ? 5.56 : 1.39;
              eta = Number((distM / speedMps / 60 + (cand.vehicle === 'APRON_VEHICLE' ? 0.3 : 0)).toFixed(1));
            } else {
              // Дефолтное время движения свободного резерва (2-3 мин)
              eta = 2.5;
            }
          }

          const margin = Number((slaLeftMin - eta).toFixed(1));
          const exactCat = cand.categoryCode === t.categoryCode;
          // Скоринг: приоритет инженерам нужной квалификации и максимальному запасу времени
          const score = (exactCat ? 50 : 0) + margin;
          if (!bestCandidate || score > (bestCandidate.categoryCode === t.categoryCode ? 50 : 0) + bestMargin) {
            bestCandidate = cand;
            bestEta = eta;
            bestMargin = margin;
          }
        }

        if (bestCandidate) {
          alternativeWorkerName = bestCandidate.name;
          alternativeWorkerId = bestCandidate.id;
          alternativeEtaMin = Number(bestEta.toFixed(1));
          alternativeMarginMin = Number(bestMargin.toFixed(1));
        }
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
      alternativeEtaMin,
      alternativeMarginMin
    });
  }
  return out.sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || a.slaLeftMin - b.slaLeftMin);
}
