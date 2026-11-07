/**
 * Решение по дефекту после осмотра — как в центре управления ТО (MCC).
 *
 * Процесс:
 *   1. Бригада у борта начинает с осмотра: это первая часть работ, деталь в это время
 *      может ещё ехать. Без осмотра решать нечего.
 *   2. Инженер сообщает, что нашёл: дефект подтверждён, вылет невозможен (AOG) или
 *      дефект не подтвердился. Инженер без телефона в модели подтверждает дефект сам.
 *   3. Устранить на месте инженер решает сам. Отложить по MEL — только дежурный инженер
 *      MCC (DCE); у нас это начальник смены. Система предлагает отложить, когда деталь
 *      придёт нескоро, а пункт MEL это допускает, и объясняет почему.
 *   4. Нет решения MCC за отведённое время — дефект устраняют. Система сама дефект
 *      никогда не откладывает: это решение человека.
 *
 * Здесь только правила: что предложить, что допустимо, какой срок. Состояние — в ядре.
 */
import type { MccDecision, MccFinding, MelCategory, OtoTask } from '../types';

/** Сколько ждать, что скажет о находке инженер с телефоном, реальные секунды; дальше — «подтверждён» */
export const MCC_FINDING_SEC = 60;

const DAY_MS = 86_400_000;
/** Срок устранения отложенного дефекта по категории MEL, сутки; у A срок в самом пункте MEL */
export const MEL_DUE_DAYS: Record<Exclude<MelCategory, 'A'>, number> = { B: 3, C: 10, D: 120 };

export const MCC_DECISIONS: MccDecision[] = ['RECTIFY', 'DEFER', 'AOG', 'NO_FAULT'];
export const MCC_FINDINGS: MccFinding[] = ['CONFIRMED', 'AOG', 'NOT_CONFIRMED'];

export const MCC_DECISION_LABEL: Record<MccDecision, string> = {
  RECTIFY: 'Устранить',
  DEFER: 'Отложить по MEL',
  AOG: 'AOG — борт на земле',
  NO_FAULT: 'Дефект не подтвердился'
};

export const MCC_FINDING_LABEL: Record<MccFinding, string> = {
  CONFIRMED: 'Дефект подтверждён',
  AOG: 'Вылет невозможен (AOG)',
  NOT_CONFIRMED: 'Дефект не подтвердился'
};

/** Ссылка на пункт MEL по умолчанию: глава ATA; номер пункта дописывает тот, кто решает */
export const defaultMelRef = (task: Pick<OtoTask, 'ata'>): string => (task.ata ? `ATA ${task.ata}` : 'MEL');

/** Срок устранения: от решения плюс интервал категории; для A — сколько указал решающий */
export function melDueAtMs(mel: MelCategory, nowMs: number, dueDays?: number): number | null {
  if (mel === 'A') return dueDays && Number.isInteger(dueDays) && dueDays >= 1 && dueDays <= 365 ? nowMs + dueDays * DAY_MS : null;
  return nowMs + MEL_DUE_DAYS[mel] * DAY_MS;
}

/** Через сколько минут деталь будет у борта по действующему плану доставки; 0 — не нужна или уже здесь */
export function partRemainingMin(task: Pick<OtoTask, 'partPlan'>, simClockSec: number, ready: boolean): number {
  if (ready) return 0;
  const p = task.partPlan;
  if (!p) return 0;
  return Math.max(0, (p.plannedAtSimSec + p.partEtaMin * 60 - simClockSec) / 60);
}

const melInterval = (mel: MelCategory) => (mel === 'A' ? 'срок по пункту MEL' : `${MEL_DUE_DAYS[mel]} сут`);

/**
 * Что предложить после осмотра. Отложить — только когда деталь нескоро (дольше deferPartMin)
 * и пункт MEL допускает отсрочку; AOG по определению не откладывается.
 */
export function proposeMccDecision(
  task: Pick<OtoTask, 'priority' | 'mel' | 'partPlan'>,
  finding: MccFinding,
  partMin: number,
  deferPartMin: number
): { decision: MccDecision; reason: string } {
  if (finding === 'NOT_CONFIRMED') return { decision: 'NO_FAULT', reason: 'При осмотре дефект не подтвердился: ВС в допусках' };
  if (finding === 'AOG') return { decision: 'AOG', reason: 'Инженер у борта: вылет невозможен' };
  const part = task.partPlan?.partName ? `«${task.partPlan.partName}»` : '';
  const when = `${Math.round(partMin)} мин${task.partPlan?.mode === 'ORDER' ? ', заказ — на складах нет' : ''}`;
  if (task.priority === 'AOG') {
    return { decision: 'RECTIFY', reason: partMin > 0 ? `AOG: отложить нельзя, деталь ${part} через ${when}` : 'AOG: отложить нельзя, устранить' };
  }
  if (partMin > deferPartMin && task.mel) {
    return { decision: 'DEFER', reason: `Деталь ${part} у борта через ${when}. Пункт MEL кат. ${task.mel} допускает отсрочку: ${melInterval(task.mel)}` };
  }
  if (partMin > deferPartMin) return { decision: 'RECTIFY', reason: `Деталь ${part} через ${when}, но по MEL отложить нельзя — ждём деталь` };
  return { decision: 'RECTIFY', reason: partMin > 0 ? `Деталь ${part} через ${when} — устранить на месте` : 'Устранить на месте' };
}

export interface MccDecisionInput {
  decision: MccDecision;
  melRef?: string;
  /** Срок для категории A, сутки */
  dueDays?: number;
  procedures?: { m: boolean; o: boolean };
  placard?: boolean;
  comment?: string;
}

/**
 * Допустимо ли решение MCC по вызову: код отказа или null. Одно правило для ядра, сервера
 * и интерфейса. Решать можно после осмотра: предложение «отложить» ждёт MCC, а дефект,
 * который уже устраняют, можно отложить, если деталь задерживается.
 */
export function mccDecisionError(task: OtoTask | undefined, input: MccDecisionInput): string | null {
  if (!task || task.status === 'COMPLETED' || task.cancelledAtSimSec != null) return 'unknown_task';
  if (!MCC_DECISIONS.includes(input.decision)) return 'bad_command';
  const r = task.mcc;
  if (!r || r.phase === 'INSPECTING' || r.phase === 'FINDING') return 'mcc_not_ready';
  if (r.phase === 'DECIDED') {
    const from = r.decision;
    const allowed: MccDecision[] = from === 'RECTIFY' ? ['DEFER', 'NO_FAULT', 'AOG'] : from === 'AOG' ? ['NO_FAULT'] : [];
    if (!allowed.includes(input.decision)) return 'mcc_decided';
  }
  if (input.decision === 'DEFER') {
    if (!task.mel || task.priority === 'AOG') return 'not_deferrable';
    if (task.mel === 'A' && melDueAtMs('A', 0, input.dueDays) == null) return 'mel_due_required';
  }
  return null;
}
