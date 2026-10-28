/**
 * ============================================================================
 * НАВИГАЦИЯ ИНЖЕНЕРА ПО МАРШРУТУ (NAVIGATION)
 * ----------------------------------------------------------------------------
 * Чистая геометрия для экрана-навигатора, без React: маршрут из путевых точек
 * ядра (проценты поля 100 × 100, 1 % по x = 40 м, по y = 28 м) переводится в
 * метры, на нём считаются пройденный путь, остаток, курс и ближайший поворот.
 *
 * Положение сотрудника не рисуется «как пришло»: оно проецируется на маршрут и
 * дальше живёт одним числом — пройденным расстоянием s. Такое число растёт
 * только вперёд и плавно догоняется экраном, поэтому метка не дёргается ни от
 * редких снимков с сервера, ни от шума в координатах.
 *
 * Курс — угол по часовой стрелке от направления «вверх» экрана (север схемы):
 * 0 — вверх, π/2 — вправо. Положительный поворот — направо.
 * ============================================================================
 */

export interface Pt { x: number; y: number }

/** Метров в одном проценте поля: поле 4000 × 2800 м */
export const M_PER_PCT_X = 40;
export const M_PER_PCT_Y = 28;

const toM = (p: Pt): Pt => ({ x: p.x * M_PER_PCT_X, y: p.y * M_PER_PCT_Y });

export interface NavRoute {
  /** Точки маршрута в метрах */
  pts: Pt[];
  /** Расстояние от начала до каждой точки, м */
  cum: number[];
  /** Полная длина, м */
  total: number;
}

/** Маршрут в метрах; подряд идущие совпадающие точки выбрасываются */
export function buildRoute(waypoints: readonly Pt[]): NavRoute {
  const pts: Pt[] = [];
  for (const w of waypoints) {
    const p = toM(w);
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 0.01) pts.push(p);
  }
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  return { pts, cum, total: cum[cum.length - 1] ?? 0 };
}

/** Одинаков ли маршрут: пересчитывать его надо, только когда ядро отдало другой путь */
export const routeKey = (waypoints: readonly Pt[]): string =>
  waypoints.length === 0 ? '' : `${waypoints.length}:${waypoints.map(p => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).join(';')}`;

/** Курс отрезка a→b, рад по часовой от «вверх» */
export const headingOf = (a: Pt, b: Pt): number => Math.atan2(b.x - a.x, -(b.y - a.y));

/** Угол в (−π, π] */
export const normAngle = (a: number): number => {
  let r = (a + Math.PI) % (2 * Math.PI);
  if (r <= 0) r += 2 * Math.PI;
  return r - Math.PI;
};

/** Точка маршрута на расстоянии s от начала (за краями — крайние точки), м */
export function pointAt(route: NavRoute, s: number): Pt {
  const { pts, cum, total } = route;
  if (pts.length === 0) return { x: 0, y: 0 };
  if (pts.length === 1 || s <= 0) return pts[0];
  if (s >= total) return pts[pts.length - 1];
  let i = 1;
  while (i < cum.length - 1 && cum[i] < s) i++;
  const seg = cum[i] - cum[i - 1];
  const t = seg > 0 ? (s - cum[i - 1]) / seg : 0;
  return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t };
}

/**
 * Куда смотрит сотрудник на расстоянии s: направление на точку впереди. Взгляд на
 * 18 м вперёд сглаживает острые углы маршрута и заранее разворачивает схему в поворот.
 */
export function headingAt(route: NavRoute, s: number, lookahead = 18): number {
  const a = pointAt(route, Math.min(s, route.total));
  let b = pointAt(route, Math.min(route.total, s + lookahead));
  if (Math.hypot(b.x - a.x, b.y - a.y) < 0.5) {
    // у самого конца: курс последнего отрезка
    b = a;
    const prev = pointAt(route, Math.max(0, s - lookahead));
    return Math.hypot(a.x - prev.x, a.y - prev.y) < 0.5 ? 0 : headingOf(prev, a);
  }
  return headingOf(a, b);
}

export interface Projection {
  /** Пройдено по маршруту, м */
  s: number;
  /** Насколько точка отстоит от маршрута, м */
  offset: number;
}

/**
 * Ближайшая к точке (в процентах поля) точка маршрута. Поиск не уходит назад дальше
 * minS: сотрудник не возвращается по маршруту, а путь, который он делает вдоль
 * параллельной ветки, не приводит к скачку на встречный участок.
 */
export function projectOnRoute(route: NavRoute, p: Pt, minS = 0): Projection {
  const q = toM(p);
  const { pts, cum } = route;
  if (pts.length === 0) return { s: 0, offset: 0 };
  if (pts.length === 1) return { s: 0, offset: Math.hypot(q.x - pts[0].x, q.y - pts[0].y) };
  let best: Projection | null = null;
  for (let i = 1; i < pts.length; i++) {
    if (cum[i] < minS) continue;
    const a = pts[i - 1], b = pts[i];
    const dx = b.x - a.x, dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((q.x - a.x) * dx + (q.y - a.y) * dy) / len2)) : 0;
    const s = Math.max(minS, cum[i - 1] + t * (cum[i] - cum[i - 1]));
    const offset = Math.hypot(q.x - (a.x + dx * t), q.y - (a.y + dy * t));
    if (!best || offset < best.offset - 1e-6) best = { s, offset };
  }
  return best ?? { s: route.total, offset: 0 };
}

export type TurnKind = 'left' | 'right' | 'slight-left' | 'slight-right' | 'u-turn';

export interface Maneuver {
  /** Расстояние от начала маршрута до поворота, м */
  at: number;
  kind: TurnKind;
  /** Угол поворота, рад: положительный — направо */
  angle: number;
}

const STEP_M = 5;
const WINDOW_STEPS = 3;
/** Поворот меньше этого — просто изгиб дороги, не манёвр */
const MIN_TURN = (32 * Math.PI) / 180;

const kindOf = (angle: number): TurnKind => {
  const a = Math.abs(angle);
  if (a > (150 * Math.PI) / 180) return 'u-turn';
  if (a < (60 * Math.PI) / 180) return angle > 0 ? 'slight-right' : 'slight-left';
  return angle > 0 ? 'right' : 'left';
};

/**
 * Повороты маршрута. Маршрут режется на шаги по 5 м; поворот в точке — разница курсов
 * 15 м до неё и 15 м после. Подряд идущие изгибы одного манёвра (дуга на перекрёстке)
 * сливаются: берётся точка наибольшего угла.
 */
export function findManeuvers(route: NavRoute): Maneuver[] {
  if (route.total < STEP_M * (2 * WINDOW_STEPS)) return [];
  const n = Math.floor(route.total / STEP_M);
  const samples = Array.from({ length: n + 1 }, (_, i) => pointAt(route, Math.min(route.total, i * STEP_M)));
  const out: Maneuver[] = [];
  let run: { at: number; angle: number } | null = null;
  const flush = () => { if (run) out.push({ at: run.at, angle: run.angle, kind: kindOf(run.angle) }); run = null; };
  for (let i = WINDOW_STEPS; i <= n - WINDOW_STEPS; i++) {
    const inH = headingOf(samples[i - WINDOW_STEPS], samples[i]);
    const outH = headingOf(samples[i], samples[i + WINDOW_STEPS]);
    const turn = normAngle(outH - inH);
    if (Math.abs(turn) >= MIN_TURN) {
      if (run && Math.sign(run.angle) === Math.sign(turn) && i * STEP_M - run.at <= STEP_M * WINDOW_STEPS * 2) {
        // тот же манёвр: остаётся самая острая точка
        if (Math.abs(turn) > Math.abs(run.angle)) run = { at: i * STEP_M, angle: turn };
      } else {
        flush();
        run = { at: i * STEP_M, angle: turn };
      }
    } else if (run && i * STEP_M - run.at > STEP_M * WINDOW_STEPS * 2) {
      flush();
    }
  }
  flush();
  return out;
}

export interface NextStep {
  /** Что делать: повернуть или доехать до цели */
  kind: TurnKind | 'arrive';
  /** Через сколько метров, считая от текущего места */
  distance: number;
}

/** Ближайшее действие впереди. Поворот уже позади (меньше 6 м) не считается */
export function nextStep(route: NavRoute, maneuvers: readonly Maneuver[], s: number): NextStep {
  const m = maneuvers.find(x => x.at - s >= -6);
  if (m && m.at < route.total - 12) return { kind: m.kind, distance: Math.max(0, m.at - s) };
  return { kind: 'arrive', distance: Math.max(0, route.total - s) };
}

/** Округление расстояния для голоса и подписи: чем ближе, тем точнее */
export function roundDistance(m: number): number {
  if (m < 20) return Math.max(0, Math.round(m / 5) * 5);
  if (m < 100) return Math.round(m / 10) * 10;
  if (m < 1000) return Math.round(m / 50) * 50;
  return Math.round(m / 100) * 100;
}

export const formatDistance = (m: number): string =>
  m >= 1000 ? `${(m / 1000).toFixed(1).replace('.', ',')} км` : `${roundDistance(m)} м`;

const TURN_TEXT: Record<TurnKind, string> = {
  left: 'налево',
  right: 'направо',
  'slight-left': 'левее',
  'slight-right': 'правее',
  'u-turn': 'разворот'
};

/** Подсказка человеческим языком: «Через 150 м направо» или «Прямо 340 м до стоянки 184» */
export function instruction(step: NextStep, destination: string): string {
  if (step.kind === 'arrive') return step.distance < 15 ? `Вы на месте: стоянка ${destination}` : `Прямо ${formatDistance(step.distance)} до стоянки ${destination}`;
  const turn = TURN_TEXT[step.kind];
  return step.distance < 15 ? `Сейчас ${turn}` : `Через ${formatDistance(step.distance)} ${turn}`;
}

/**
 * Плавное догоняние: за dt секунд значение проходит долю 1 − e^(−dt/τ) пути к цели.
 * Не зависит от частоты кадров, не перелетает цель и не дрожит.
 */
export function approach(current: number, target: number, dtSec: number, tauSec: number): number {
  if (tauSec <= 0) return target;
  return current + (target - current) * (1 - Math.exp(-Math.max(0, dtSec) / tauSec));
}

/** То же для угла по кратчайшей дуге */
export function approachAngle(current: number, target: number, dtSec: number, tauSec: number): number {
  return normAngle(current + normAngle(target - current) * (1 - Math.exp(-Math.max(0, dtSec) / Math.max(1e-6, tauSec))));
}
