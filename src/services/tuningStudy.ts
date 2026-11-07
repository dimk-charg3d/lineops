/**
 * Подбор параметров ядра назначения на целых сменах (npm run study).
 *
 * Статический бенчмарк (controlTests) проверяет одно назначение на снимке.
 * Параметры вроде порога переброски или каскада проявляются только во времени:
 * инженеры едут, освобождаются, вызовы приходят новые. Поэтому здесь
 * настоящий ShiftEngine проигрывает смену со случайным потоком вызовов, а
 * каждая конфигурация гоняется на одних и тех же сменах (одинаковые seed) —
 * разница с выбранным значением считается попарно, с 95% интервалом.
 *
 * Время прибытия считается от создания вызова (включая ожидание в очереди):
 * именно его ограничивает регламент 15 минут.
 */
import { ShiftEngine } from '../engine/ShiftEngine';
import { buildCallTask } from './callFactory';
import { FAULT_CATALOG } from '../constants';
import { withTuning, DispatchTuning, DEFAULT_TUNING } from '../core/dispatchTuning';
import { DEFAULT_REGULATION, Regulation, withRegulation, PriorityMode } from './regulation';
import { resetWeatherOverrides } from './dijkstra';
import { optimizePosting } from './posting';

const mulberry32 = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

export interface Load {
  id: string;
  label: string;
  staff: { b1: number; b2: number; catA: number; vehicles: number };
  /** Средний интервал между вызовами, мин (поток Пуассона) */
  intervalMin: number;
  hours: number;
  aogShare: number;
}

export const LOADS: Load[] = [
  { id: 'normal', label: 'Обычная смена: 22 B1 / 12 B2 / 6 A, 20 машин, вызов в среднем раз в 4 мин', staff: { b1: 22, b2: 12, catA: 6, vehicles: 20 }, intervalMin: 4, hours: 4, aogShare: 0.1 },
  { id: 'peak', label: 'Пик при нехватке людей: 8 B1 / 5 B2 / 3 A, 6 машин, вызов раз в 4 мин', staff: { b1: 8, b2: 5, catA: 3, vehicles: 6 }, intervalMin: 4, hours: 4, aogShare: 0.1 }
];

export interface ShiftResult {
  calls: number;
  served: number;
  /** Доля вызовов, к которым бригада прибыла за 15 минут от вызова (неприбывшие — мимо) */
  slaPct: number;
  meanArrival: number;
  p95Arrival: number;
  aogSlaPct: number;
  aogMeanArrival: number;
  reassigns: number;
  cascades: number;
  repositions: number;
  /** Неравномерность нагрузки: коэффициент вариации числа вызовов на сотрудника */
  loadCv: number;
}

export interface Config {
  label: string;
  tuning?: Partial<DispatchTuning>;
  priorityMode?: PriorityMode;
  /** Расставить стационарных дежурных оптимизатором постов до начала смены */
  posting?: boolean;
  /** Прочее из регламента (алгоритм назначения и т. п.); остальное — по заданию (DEFAULT_REGULATION) */
  regulation?: Partial<Regulation>;
}

/** Одна смена: поток вызовов по seed, настоящий движок, итоги по прибытию */
export function runShift(load: Load, seed: number, config: Config = { label: 'default' }): ShiftResult {
  const realRandom = Math.random;
  Math.random = mulberry32(seed * 7919 + 1);
  // Регламент прогона — по заданию плюс изменения конфигурации; сохранённый выбор пользователя не трогается
  // Исследование меряет назначение: решение MCC (осмотр, отсрочки) в нём не участвует
  const regulation: Regulation = { ...DEFAULT_REGULATION, mcc: false, ...config.regulation, ...(config.priorityMode ? { priorityMode: config.priorityMode } : {}) };
  try {
    return withRegulation(regulation, () => withTuning(config.tuning ?? {}, () => {
      let clock = 1_800_000_000_000;
      const rand = mulberry32(seed);
      const e = new ShiftEngine({ now: () => clock, rand: mulberry32(seed + 101), simSpeed: 10, shiftCounts: load.staff });
      const stands = (e as unknown as { activeStands: { id: string; label: string; aircraftType: string }[] }).activeStands;
      if (config.posting) {
        const eng = e as unknown as { activeFacilities: Parameters<typeof optimizePosting>[0]['facilities'] };
        const plan = optimizePosting({ stands: stands as never, workers: e.getState().workers, facilities: eng.activeFacilities });
        for (const m of plan.moves) {
          e.dispatch({ type: 'UPDATE_WORKER', workerId: m.workerId, updates: {
            x: m.to.x, y: m.to.y, status: 'FREE_STATIONARY', pathWaypoints: undefined, currentSegmentIndex: undefined,
            dutyStandId: m.to.kind === 'STAND' ? m.to.id : null, ...(m.to.kind === 'BASE' ? { baseId: m.to.id } : {})
          } });
        }
      }
      const faults = FAULT_CATALOG.filter(f => f.id !== 'fault_other');
      const calls = new Map<string, { created: number; arrived?: number; aog: boolean }>();
      let reassigns = 0, cascades = 0, repositions = 0;
      e.on((ev: { type: string; message?: string }) => {
        if (ev.type !== 'toast' || !ev.message) return;
        if (ev.message.includes('перекинута на')) reassigns++;
        else if (ev.message.startsWith('КАСКАДНОЕ')) cascades++;
        else if (ev.message.startsWith('Предиктивная расстановка')) repositions++;
      });
      const endSec = load.hours * 3600;
      // Вызовы последних 30 минут не учитываются: их бригады не успели бы доехать до конца прогона
      const countUntil = endSec - 30 * 60;
      let next = 0, n = 0;
      while (e.getState().simClockSec < endSec) {
        const sim = e.getState().simClockSec;
        if (sim >= next && sim < countUntil) {
          const stand = stands[Math.floor(rand() * stands.length)];
          const fault = faults[Math.floor(rand() * faults.length)];
          const aog = rand() < load.aogShare;
          const task = buildCallTask({ id: `S${seed}-${n++}`, stand, faultId: fault.id, aog });
          if (task) {
            e.dispatch({ type: 'CREATE_CALL', task });
            calls.set(task.id, { created: e.getState().simClockSec, aog });
          }
          next = sim + -Math.log(1 - rand()) * load.intervalMin * 60;
        }
        clock += 500;
        e.advance(0.5);
        for (const t of e.getState().tasks) {
          const c = calls.get(t.id);
          if (c && c.arrived === undefined && t.arrivedAtSimSec != null) c.arrived = t.arrivedAtSimSec;
        }
      }
      const all = [...calls.values()];
      const arrivals = all.filter(c => c.arrived !== undefined).map(c => (c.arrived! - c.created) / 60);
      const aogs = all.filter(c => c.aog);
      const aogArr = aogs.filter(c => c.arrived !== undefined).map(c => (c.arrived! - c.created) / 60);
      const within = (list: typeof all) => list.filter(c => c.arrived !== undefined && (c.arrived - c.created) / 60 <= 15).length;
      const sorted = [...arrivals].sort((a, b) => a - b);
      const counts = e.getState().workers.map(w => w.dispatchedCount || 0);
      const mean = counts.reduce((a, b) => a + b, 0) / Math.max(1, counts.length);
      const sd = Math.sqrt(counts.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, counts.length));
      const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
      return {
        calls: all.length,
        served: arrivals.length,
        slaPct: (within(all) / Math.max(1, all.length)) * 100,
        meanArrival: avg(arrivals),
        p95Arrival: sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] : NaN,
        aogSlaPct: aogs.length ? (within(aogs) / aogs.length) * 100 : NaN,
        aogMeanArrival: avg(aogArr),
        reassigns, cascades, repositions,
        loadCv: mean > 0 ? sd / mean : 0
      };
    }));
  } finally {
    Math.random = realRandom;
    resetWeatherOverrides();
  }
}

export interface Comparison {
  config: Config;
  load: Load;
  runs: ShiftResult[];
  /** Средние по сменам */
  mean: ShiftResult;
  /** Попарная разница с базовой конфигурацией (эта − базовая): среднее и полуширина 95% интервала */
  diff: Record<'slaPct' | 'meanArrival' | 'p95Arrival' | 'aogSlaPct' | 'loadCv', { mean: number; ci: number }>;
}

const KEYS = ['calls', 'served', 'slaPct', 'meanArrival', 'p95Arrival', 'aogSlaPct', 'aogMeanArrival', 'reassigns', 'cascades', 'repositions', 'loadCv'] as const;

export function meanOf(runs: ShiftResult[]): ShiftResult {
  const out = {} as ShiftResult;
  for (const k of KEYS) {
    const xs = runs.map(r => r[k]).filter(v => Number.isFinite(v));
    out[k] = xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
  }
  return out;
}

export function paired(a: ShiftResult[], b: ShiftResult[], k: keyof ShiftResult) {
  const d = a.map((r, i) => r[k] - b[i][k]).filter(v => Number.isFinite(v));
  if (d.length < 2) return { mean: NaN, ci: NaN };
  const m = d.reduce((x, y) => x + y, 0) / d.length;
  const sd = Math.sqrt(d.reduce((x, y) => x + (y - m) ** 2, 0) / (d.length - 1));
  return { mean: m, ci: 1.96 * sd / Math.sqrt(d.length) };
}

export function compare(load: Load, configs: Config[], seeds: number[], base: ShiftResult[]): Comparison[] {
  return configs.map(config => {
    // Выбранная конфигурация — это и есть базовая: не гоняется второй раз
    const isBase = !config.priorityMode && !config.posting && Object.keys(config.tuning ?? {}).length === 0 && Object.keys(config.regulation ?? {}).length === 0;
    const runs = isBase ? base : seeds.map(s => runShift(load, s, config));
    return {
      config, load, runs, mean: meanOf(runs),
      diff: {
        slaPct: paired(runs, base, 'slaPct'),
        meanArrival: paired(runs, base, 'meanArrival'),
        p95Arrival: paired(runs, base, 'p95Arrival'),
        aogSlaPct: paired(runs, base, 'aogSlaPct'),
        loadCv: paired(runs, base, 'loadCv')
      }
    };
  });
}

/** Исследования: что сравниваем и почему (заголовок таблицы в отчёте) */
export const STUDIES: { id: string; title: string; question: string; configs: Config[] }[] = [
  {
    id: 'reassign', title: 'Порог переброски в пути', question: 'Насколько быстрее должен приехать свободный инженер, чтобы забрать вызов у едущего?',
    configs: [
      { label: 'выключена', tuning: { reassign: false } },
      { label: '0.5 мин', tuning: { reassignGainMin: 0.5, reassignGainTightMin: 0.5 } },
      { label: '1 мин', tuning: { reassignGainMin: 1, reassignGainTightMin: 0.5 } },
      { label: '2 мин (было)', tuning: { reassignGainMin: 2, reassignGainTightMin: 1 } },
      { label: '3 мин (выбрано)', tuning: {} },
      { label: '5 мин', tuning: { reassignGainMin: 5, reassignGainTightMin: 2.5 } }
    ]
  },
  {
    id: 'exact', title: 'Сначала точная квалификация', question: 'Отправлять на вызов Cat A инженера B1/B2, если он ближе техника A?',
    configs: [
      { label: 'сначала точная (выбрано)', tuning: {} },
      { label: 'просто быстрейший допущенный', tuning: { preferExactCategory: false } }
    ]
  },
  {
    id: 'priority', title: 'Порядок приоритетов', question: 'AOG всегда первым или первым тот, кто успевает в норматив?',
    configs: [
      { label: 'AOG первым (выбрано)', tuning: {} },
      { label: 'сначала успевающие в норматив', priorityMode: 'SLA_FIRST' }
    ]
  },
  {
    id: 'lookahead', title: 'Резерв «доделает и поедет»', question: 'Ждать инженера, который заканчивает работу рядом, или сразу слать свободного издалека?',
    configs: [
      { label: 'резерв включён (выбрано)', tuning: {} },
      { label: 'только свободные', tuning: { lookahead: false } }
    ]
  },
  {
    id: 'cascade', title: 'Каскадное снятие с плановых работ', question: 'Снимать инженера с плановой работы ради AOG, который иначе не успевает?',
    configs: [
      { label: 'каскад включён, порог AOG 5 (выбрано)', tuning: {} },
      { label: 'порог AOG 3', tuning: { preemptAogScore: 3 } },
      { label: 'порог AOG 8', tuning: { preemptAogScore: 8 } },
      { label: 'каскад выключен', tuning: { cascade: false } }
    ]
  },
  {
    id: 'fatigue', title: 'Ротация при равном времени', question: 'При равном времени прибытия отдавать вызов менее загруженному?',
    configs: [
      { label: 'ротация (выбрано)', tuning: {} },
      { label: 'без ротации', tuning: { fatigueTieBreak: false } }
    ]
  },
  {
    id: 'posting', title: 'Расстановка постов на старте смены', question: 'Расставить стационарных дежурных оптимизатором постов (posting.ts) или оставить расстановку по кругу баз?',
    configs: [
      { label: 'по кругу баз (как было)', tuning: {} },
      { label: 'оптимизатор постов', posting: true }
    ]
  },
  {
    id: 'queue', title: 'Остаток норматива и штраф за опоздание', question: 'Считать «успевает ли» от остатка норматива (с учётом прождённого) и штрафовать опоздание квадратично?',
    configs: [
      { label: 'выключено (выбрано)', tuning: {} },
      { label: 'остаток норматива', tuning: { queueAwareSla: true } },
      { label: 'штраф 0.5', tuning: { overdueWeight: 0.5 } },
      { label: 'оба', tuning: { queueAwareSla: true, overdueWeight: 0.5 } }
    ]
  },
  {
    id: 'reposition', title: 'Перестановка в простое', question: 'Переставлять свободных инженеров к стоянкам без прикрытия, когда очереди нет?',
    configs: [
      { label: 'выключена', tuning: { reposition: false } },
      { label: 'порог 4 мин', tuning: { repositionGainMin: 4 } },
      { label: 'порог 6 мин (выбрано)', tuning: {} },
      { label: 'порог 8 мин', tuning: { repositionGainMin: 8 } }
    ]
  }
];

export { DEFAULT_TUNING };
