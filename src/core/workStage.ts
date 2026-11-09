/**
 * Этап работ у борта — одно правило для каскада (кого можно снять) и для таблицы решений
 * начальника смены (почему сняли или не сняли). Осмотр, ожидание решения MCC или детали —
 * ремонт ещё не начат; после осмотра идёт устранение, и борт уже вскрыт.
 */
import type { OtoTask } from '../types/index';

/** Деталь у борта или не нужна: та же логика, что у логистики ЗИП (engine/partsDesk) */
export function partAtStand(t: Pick<OtoTask, 'part' | 'tool' | 'partPlan' | 'crew'>): boolean {
  const p = t.partPlan;
  if ((t.part || t.tool) && !p) return false;
  if (!p || p.mode === 'NONE') return true;
  if (p.mode === 'VIA_STORE') return t.crew.some(m => m.workerId === p.carrierWorkerId);
  return p.delivered;
}

/** Ремонт начат: осмотр позади, идёт устранение. inspectPct — доля осмотра, когда решения MCC нет */
export function repairStarted(t: Pick<OtoTask, 'mcc' | 'elapsedWorkSec' | 'targetWorkSec'>, inspectPct: number): boolean {
  if (t.mcc && t.mcc.phase !== 'DECIDED') return false;
  const inspectSec = t.mcc ? t.mcc.inspectSec : ((t.targetWorkSec || 120) * inspectPct) / 100;
  return (t.elapsedWorkSec || 0) > inspectSec;
}

/** Доля выполненных работ, 0…1 */
export const workProgress = (t: Pick<OtoTask, 'elapsedWorkSec' | 'targetWorkSec'>): number =>
  Math.min(1, (t.elapsedWorkSec || 0) / (t.targetWorkSec || 120));

/** Коротко, чем занят инженер на этом вызове: «осмотр», «ждёт деталь», «ремонт начат, 31%» */
export function workStageLabel(t: OtoTask, inspectPct: number): string {
  if (t.status === 'QUEUED') return 'в очереди';
  if (t.status === 'DISPATCHED') return t.crew.length > 0 && t.arrivedCount >= t.crew.length ? 'у борта' : 'в пути';
  if (t.mcc?.phase === 'INSPECTING') return 'осмотр';
  if (t.mcc && t.mcc.phase !== 'DECIDED') return 'ждёт решения MCC';
  if (!partAtStand(t)) return 'ждёт деталь';
  const pct = Math.round(workProgress(t) * 100);
  return repairStarted(t, inspectPct) ? `ремонт начат, ${pct}%` : 'осмотр';
}
