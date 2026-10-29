/**
 * ============================================================================
 * ТЕПЛОВАЯ КАРТА СТОЯНОК
 * ----------------------------------------------------------------------------
 * Когда аэропорт собран (по OSM, из конструктора или встроенный), для каждой
 * стоянки считается «жар» 0..1: насколько вероятен вызов именно здесь и насколько
 * дорого опоздать. Данных о движении бортов у нас нет, поэтому жар — модель из
 * того, что есть на карте, а не измерение:
 *   - размер борта: широкофюзеляжный тянет больше систем и обслуживается дольше;
 *   - плотность: стоянки в густом ряду у пирса работают чаще и мешают друг другу,
 *     одиночная удалённая стоянка — реже (ядро Гаусса по соседям с учётом размера);
 *   - близость к полосе: короткая рулёжка — больше оборотов за смену.
 *
 * Когда в смене есть настоящие вызовы, жар строится по ним: сколько вызовов было на
 * стоянке и рядом (AOG весит вдвое), сглаженно тем же ядром. Модель остаётся
 * начальным приближением и уступает данным по мере того, как вызовов становится больше:
 * при 10 вызовах — поровну, при 50 — данные весят больше 80 %.
 *
 * По жару расставляются люди: базы получают сотрудников пропорционально жару
 * зоны, а не числу стоянок, посты дежурства смещаются к горячим стоянкам,
 * генератор потока вызовов чаще выбирает горячие стоянки, а расстановка по
 * постам взвешивает покрытие жаром. Слой «Тепловая карта» рисует поле на карте.
 * Модуль не зависит от React и покрыт unit-тестами.
 * ============================================================================
 */

import type { Stand } from '../types';

/** Метров в одной единице процента карты по осям: кадр 4000 × 2800 м (как у импорта OSM и Шереметьево) */
export const MPU_X = 40;
export const MPU_Y = 28;

export interface HeatRunway { a: { x: number; y: number }; b: { x: number; y: number } }

export interface StandHeat {
  /** Сколько настоящих вызовов учтено (0 — только модель) и их доля в жаре */
  observedCalls: number;
  observedWeight: number;
  /** Жар стоянки, 0..1; у самой «горячей» — 1 */
  byStand: Record<string, number>;
  /** Поле жара для карты: ячейки cols × rows по кадру 0..100 %, значения 0..1 */
  field: { cols: number; rows: number; cells: Float32Array };
  /** Радиус сглаживания, м */
  bandwidthM: number;
}

const WIDE = /777|a330|a350|767|787|a380|747|ил-?96|il-?96/i;
const SMALL = /superjet|ssj|ssj-?100|crj|e170|e190|atr|an-?(?:24|26|148)|ан-?(?:24|26|148)|dash|q400|cessna/i;

/** Размерный коэффициент борта на стоянке */
export const sizeFactor = (aircraftType: string | undefined): number =>
  WIDE.test(aircraftType ?? '') ? 1.45 : SMALL.test(aircraftType ?? '') ? 0.85 : 1;

const metres = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot((a.x - b.x) * MPU_X, (a.y - b.y) * MPU_Y);

function distToRunway(p: { x: number; y: number }, r: HeatRunway): number {
  const ax = r.a.x * MPU_X, ay = r.a.y * MPU_Y, bx = r.b.x * MPU_X, by = r.b.y * MPU_Y;
  const px = p.x * MPU_X, py = p.y * MPU_Y;
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

/** Радиус сглаживания: полтора расстояния до ближайшего соседа (медиана), не меньше 120 м и не больше 600 м */
function bandwidth(stands: Stand[]): number {
  if (stands.length < 2) return 200;
  const nn = stands.map(s => {
    let best = Infinity;
    for (const o of stands) if (o !== s) best = Math.min(best, metres(s, o));
    return best;
  }).sort((a, b) => a - b);
  return Math.max(120, Math.min(600, nn[Math.floor(nn.length / 2)] * 3));
}

/** Вызовы по стоянкам для жара: AOG весит вдвое; отменённые как ложные не считаются */
export function callCounts(tasks: Array<{ standId: string; priority?: string; cancelReason?: string }>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of tasks) {
    if (t.cancelReason && /ложн|ошибк/i.test(t.cancelReason)) continue;
    out[t.standId] = (out[t.standId] ?? 0) + (t.priority === 'AOG' ? 2 : 1);
  }
  return out;
}

/** Сколько вызовов нужно, чтобы данные весили столько же, сколько модель */
const OBSERVED_HALF = 10;

export function computeStandHeat(stands: Stand[], runways: HeatRunway[] = [], gridCols = 64, gridRows = 45, observed: Record<string, number> = {}): StandHeat {
  const h = bandwidth(stands);
  const k = 1 / (2 * h * h);
  const dens = stands.map(s => {
    let sum = 0;
    for (const o of stands) {
      const d = metres(s, o);
      if (d < 3 * h) sum += sizeFactor(o.aircraftType) * Math.exp(-d * d * k);
    }
    return sum;
  });
  const maxDens = Math.max(...dens, 1e-9);
  const raw = stands.map((s, i) => {
    const near = runways.length ? Math.min(...runways.map(r => distToRunway(s, r))) : 0;
    // у самой полосы коэффициент 1.2, в двух километрах и дальше — 0.85
    const runwayFactor = runways.length ? 0.85 + 0.35 * Math.max(0, 1 - near / 2000) : 1;
    return sizeFactor(s.aircraftType) * (0.45 + 0.55 * dens[i] / maxDens) * runwayFactor;
  });
  const maxRaw = Math.max(...raw, 1e-9);
  const model = raw.map(r => r / maxRaw);
  // Настоящие вызовы: сглаживаются тем же ядром (вызов на стоянке греет и соседей) и смешиваются с моделью
  const ids = new Set(stands.map(s => s.id));
  const observedCalls = Object.entries(observed).reduce((a, [id, n]) => a + (ids.has(id) ? n : 0), 0);
  const observedWeight = observedCalls / (observedCalls + OBSERVED_HALF);
  let mixed = model;
  if (observedCalls > 0) {
    const seen = stands.map(s => {
      let sum = 0;
      for (const o of stands) {
        const n = observed[o.id];
        if (!n) continue;
        const d = metres(s, o);
        if (d < 3 * h) sum += n * Math.exp(-d * d * k);
      }
      return sum;
    });
    const maxSeen = Math.max(...seen, 1e-9);
    mixed = model.map((m, i) => (1 - observedWeight) * m + observedWeight * (seen[i] / maxSeen));
  }
  const maxMixed = Math.max(...mixed, 1e-9);
  const byStand: Record<string, number> = {};
  stands.forEach((s, i) => { byStand[s.id] = mixed[i] / maxMixed; });

  // поле для карты: те же стоянки, то же ядро, значения нормируются по максимуму
  const cells = new Float32Array(Math.max(0, gridCols * gridRows));
  let top = 1e-9;
  // gridCols = 0: поле не нужно (расстановка людей), считаем только жар стоянок
  for (let gy = 0; gy < (gridCols > 0 ? gridRows : 0); gy++) {
    for (let gx = 0; gx < gridCols; gx++) {
      const p = { x: ((gx + 0.5) / gridCols) * 100, y: ((gy + 0.5) / gridRows) * 100 };
      let v = 0;
      for (let i = 0; i < stands.length; i++) {
        const d = metres(p, stands[i]);
        if (d < 3 * h) v += byStand[stands[i].id] * Math.exp(-d * d * k);
      }
      cells[gy * gridCols + gx] = v;
      if (v > top) top = v;
    }
  }
  for (let i = 0; i < cells.length; i++) cells[i] /= top;
  return { observedCalls, observedWeight, byStand, field: { cols: gridCols, rows: gridRows, cells }, bandwidthM: h };
}

/** Вес стоянки для оптимизаторов: самая холодная ≈ 0.6, самая горячая — 2 */
export const heatWeight = (heat: number): number => 0.6 + 1.4 * Math.max(0, Math.min(1, heat));

/** Веса стоянок для расстановки по постам (`optimizePosting.weights`) */
export function heatWeights(heat: StandHeat): Record<string, number> {
  const w: Record<string, number> = {};
  for (const [id, v] of Object.entries(heat.byStand)) w[id] = heatWeight(v);
  return w;
}

/** Цвет жара: жёлтый → оранжевый → красный; непрозрачность растёт с жаром, холодное почти не видно */
export function heatRgba(v: number, alpha = 1): [number, number, number, number] {
  const t = Math.max(0, Math.min(1, v));
  const stops: Array<[number, [number, number, number]]> = [[0, [250, 204, 21]], [0.5, [249, 115, 22]], [1, [220, 38, 38]]];
  const hi = stops.findIndex(([at]) => t <= at);
  const [a0, c0] = stops[Math.max(0, hi - 1)];
  const [a1, c1] = stops[Math.max(1, hi)];
  const u = a1 === a0 ? 0 : (t - a0) / (a1 - a0);
  const c = c0.map((x, i) => Math.round(x + (c1[i] - x) * u));
  return [c[0], c[1], c[2], alpha * (0.15 + 0.85 * t)];
}

export function heatColor(v: number, alpha = 1): string {
  const [r, g, b, a] = heatRgba(v, alpha);
  return `rgba(${r},${g},${b},${a.toFixed(3)})`;
}
