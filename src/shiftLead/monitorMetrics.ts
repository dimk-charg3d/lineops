/**
 * Показатели мониторинга смены. Всё считается из вызовов смены, без выдуманных
 * значений: если оценивать нечего, возвращается null, а не «100%».
 */
import type { OtoTask } from '../types';

export type SlaVerdict = 'ok' | 'late' | 'pending';

/**
 * Уложился ли вызов в норматив. Считается по факту прибытия бригады и норме
 * самого вызова. Бригада, не прибывшая сверх нормы, — уже просрочка; пока норма
 * не вышла и никто не прибыл, вердикта нет (pending).
 */
export const slaVerdict = (t: OtoTask, nowSec: number): SlaVerdict => {
  const created = t.createdAtSimSec ?? 0;
  const limitSec = t.slaLimitMinutes * 60;
  if (t.arrivedAtSimSec != null) return t.arrivedAtSimSec - created <= limitSec ? 'ok' : 'late';
  return nowSec - created > limitSec ? 'late' : 'pending';
};

export interface SlaSummary {
  /** Вызовов с вердиктом (в норме или просрочено) */
  judged: number;
  ok: number;
  /** Доля в норме, %; null — оценивать пока нечего */
  pct: number | null;
}

export const slaSummary = (tasks: OtoTask[], nowSec: number): SlaSummary => {
  const verdicts = tasks.map(t => slaVerdict(t, nowSec)).filter(v => v !== 'pending');
  const ok = verdicts.filter(v => v === 'ok').length;
  return { judged: verdicts.length, ok, pct: verdicts.length > 0 ? Math.round((ok / verdicts.length) * 100) : null };
};

export interface HourSlice extends SlaSummary {
  /** Номер часа смены, с нуля */
  index: number;
  /** Вызовов, созданных в этот час */
  count: number;
}

/** Число часовых столбцов: минимум шесть, максимум двенадцать, на час вперёд от текущего. */
export const shiftHours = (nowSec: number): number => {
  const currentHour = Math.max(1, Math.ceil(nowSec / 3600));
  return Math.max(6, Math.min(12, currentHour + 1));
};

export const hourlySlices = (tasks: OtoTask[], nowSec: number): HourSlice[] =>
  Array.from({ length: shiftHours(nowSec) }, (_, index) => {
    const from = index * 3600;
    const inSlice = tasks.filter(t => (t.createdAtSimSec ?? 0) >= from && (t.createdAtSimSec ?? 0) < from + 3600);
    return { index, count: inSlice.length, ...slaSummary(inSlice, nowSec) };
  });

export interface EtaBucket {
  id: 'express' | 'normal' | 'limit' | 'late';
  label: string;
  count: number;
}

export interface EtaStats {
  buckets: EtaBucket[];
  /** Вызовов с назначенной бригадой */
  total: number;
  /** Среднее плановое время прибытия последнего члена бригады, мин; null — некого считать */
  avgMin: number | null;
}

/** Распределение планового прибытия: только вызовы, на которые уже назначена бригада. */
export const etaStats = (tasks: OtoTask[]): EtaStats => {
  const assigned = tasks.filter(t => t.crew.length > 0);
  const eta = (t: OtoTask) => t.maxEtaMinutes ?? 0;
  const buckets: EtaBucket[] = [
    { id: 'express', label: 'Экспресс, до 5 мин', count: assigned.filter(t => eta(t) < 5).length },
    { id: 'normal', label: 'Штатно, 5–10 мин', count: assigned.filter(t => eta(t) >= 5 && eta(t) < 10).length },
    { id: 'limit', label: 'На пределе, 10–15 мин', count: assigned.filter(t => eta(t) >= 10 && eta(t) <= 15).length },
    { id: 'late', label: 'Сверх нормы, больше 15 мин', count: assigned.filter(t => eta(t) > 15).length },
  ];
  const avgMin = assigned.length > 0 ? assigned.reduce((n, t) => n + eta(t), 0) / assigned.length : null;
  return { buckets, total: assigned.length, avgMin };
};
