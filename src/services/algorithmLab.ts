/**
 * Лаборатория алгоритмов: сравнение алгоритмов назначения на целых сменах.
 *
 * Каждый вариант проигрывает одни и те же смены (одинаковые seed: тот же поток
 * вызовов, те же стоянки и неисправности) настоящим ядром ShiftEngine — тем же,
 * что ведёт смену на карте. Разница с LineOps считается попарно по сменам, с 95%
 * интервалом: если интервал не накрывает ноль, разница не случайна.
 *
 * Прогон идёт в браузере по одной смене за раз (около секунды каждая), между
 * сменами интерфейс получает управление: видно прогресс, можно остановить.
 */
import type { DispatchTuning } from '../core/dispatchTuning';
import { ASSIGN_ALGORITHMS, AssignAlgorithm } from '../core/assignment';
import { LOADS, Load, ShiftResult, Config, runShift, meanOf, paired } from './tuningStudy';

/** Без надстроек LineOps: только алгоритм раздачи и общие правила квалификации */
export const PURE_TUNING: Partial<DispatchTuning> = { reassign: false, cascade: false, lookahead: false, reposition: false, fatigueTieBreak: false };

export interface LabVariant {
  id: string;
  title: string;
  algorithm: AssignAlgorithm;
  /** Надстройки LineOps включены (переброска, каскад, резерв, перестановка, ротация) */
  full: boolean;
  note: string;
}

export const LAB_VARIANTS: LabVariant[] = [
  { id: 'LINEOPS', title: 'LineOps', algorithm: 'GLOBAL', full: true,
    note: 'Венгерский алгоритм и все надстройки: переброска в пути, каскад для AOG, резерв «доделает и поедет», перестановка в простое, ротация' },
  { id: 'HUNGARIAN', title: 'Венгерский без надстроек', algorithm: 'GLOBAL', full: false,
    note: 'Тот же оптимум раздачи, но без надстроек: показывает, сколько даёт сама раздача, а сколько — надстройки' },
  ...ASSIGN_ALGORITHMS.filter(a => a.id !== 'GLOBAL').map(a => ({ id: a.id, title: a.title, algorithm: a.id, full: false, note: a.short }))
];

export const BASE_VARIANT = 'LINEOPS';

const configOf = (v: LabVariant): Config => ({
  label: v.title,
  regulation: { algorithm: v.algorithm },
  tuning: v.full ? {} : PURE_TUNING
});

export type LabMetric = 'slaPct' | 'meanArrival' | 'p95Arrival' | 'aogSlaPct' | 'loadCv';

export const LAB_METRICS: { key: LabMetric; label: string; unit: string; better: 'higher' | 'lower'; hint: string }[] = [
  { key: 'slaPct', label: 'Успели в норматив', unit: '%', better: 'higher', hint: 'Доля вызовов, к которым бригада прибыла не позже 15 минут от вызова. Ожидание в очереди входит; неприбывшие считаются опозданием.' },
  { key: 'meanArrival', label: 'Среднее прибытие', unit: 'мин', better: 'lower', hint: 'От создания вызова до прибытия последнего члена бригады, по прибывшим.' },
  { key: 'p95Arrival', label: 'Худшие 5% (P95)', unit: 'мин', better: 'lower', hint: '95-й процентиль прибытия: «хвост», который и срывает вылеты.' },
  { key: 'aogSlaPct', label: 'AOG в норматив', unit: '%', better: 'higher', hint: 'То же, что «успели в норматив», только по вызовам AOG (10% потока).' },
  { key: 'loadCv', label: 'Неравномерность нагрузки', unit: '', better: 'lower', hint: 'Коэффициент вариации числа вызовов на сотрудника: 0 — все загружены поровну.' }
];

export interface LabRow {
  variant: LabVariant;
  runs: ShiftResult[];
  mean: ShiftResult;
  /** Разница с LineOps по сменам: среднее и полуширина 95% интервала (NaN — меньше двух смен) */
  diff: Record<LabMetric, { mean: number; ci: number }>;
}

export interface LabReport {
  load: Load;
  seeds: number[];
  rows: LabRow[];
  /** Сколько шло, с */
  seconds: number;
}

export interface LabProgress { done: number; total: number; current: string }

const pause = () => new Promise<void>(r => setTimeout(r, 0));

/** Номера смен: те же для всех вариантов, поэтому разница — от алгоритма, а не от потока вызовов */
export const labSeeds = (n: number): number[] => Array.from({ length: n }, (_, i) => 1001 + i * 17);

export async function runLab(opts: {
  variantIds: string[];
  loadId: string;
  shifts: number;
  onProgress?: (p: LabProgress) => void;
  isCancelled?: () => boolean;
}): Promise<LabReport | null> {
  const load = LOADS.find(l => l.id === opts.loadId) ?? LOADS[0];
  const seeds = labSeeds(opts.shifts);
  // LineOps гоняется всегда: с ним сравниваются остальные
  const ids = [BASE_VARIANT, ...opts.variantIds.filter(id => id !== BASE_VARIANT)];
  const variants = ids.map(id => LAB_VARIANTS.find(v => v.id === id)).filter((v): v is LabVariant => !!v);
  const total = variants.length * seeds.length;
  const runs = new Map<string, ShiftResult[]>(variants.map(v => [v.id, []]));
  const started = performance.now();
  let done = 0;
  for (const seed of seeds) {
    for (const v of variants) {
      if (opts.isCancelled?.()) return null;
      opts.onProgress?.({ done, total, current: `${v.title}, смена ${seeds.indexOf(seed) + 1} из ${seeds.length}` });
      await pause();
      runs.get(v.id)!.push(runShift(load, seed, configOf(v)));
      done++;
    }
  }
  opts.onProgress?.({ done, total, current: 'готово' });
  const base = runs.get(BASE_VARIANT)!;
  return {
    load,
    seeds,
    seconds: Math.round((performance.now() - started) / 100) / 10,
    rows: variants.map(v => {
      const r = runs.get(v.id)!;
      return {
        variant: v,
        runs: r,
        mean: meanOf(r),
        diff: Object.fromEntries(LAB_METRICS.map(m => [m.key, paired(r, base, m.key)])) as LabRow['diff']
      };
    })
  };
}
