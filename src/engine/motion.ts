/** Движение по маршруту: сдвиг вдоль ломаной и начало нового маршрута с места, где стоит сотрудник */

/** Одинаковы ли две схемы полигона (без глубокого сравнения по полям) */
export const sameLayout = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * Сдвиг вдоль ломаной на budget (% карты): остаток хода переносится на
 * следующие отрезки, поэтому на поворотах нет ни прыжков, ни потерь скорости.
 */
export function followPath(x: number, y: number, wp: { x: number; y: number }[], idx: number, budget: number) {
  while (budget > 1e-9 && idx < wp.length - 1) {
    const t = wp[idx + 1];
    const d = Math.hypot(t.x - x, t.y - y);
    if (d <= budget) { x = t.x; y = t.y; idx++; budget -= d; }
    else { x += (t.x - x) * (budget / d); y += (t.y - y) * (budget / d); budget = 0; }
  }
  return { x, y, idx, done: idx >= wp.length - 1 };
}

/** Новый маршрут начинается с того места, где сотрудник стоит, а не с ближайшей точки ребра */
export function startFromHere(x: number, y: number, wp: { x: number; y: number }[]) {
  return wp.length > 0 && Math.hypot(wp[0].x - x, wp[0].y - y) > 0.01 ? [{ x, y }, ...wp] : wp;
}

const wpCumDistCache = new WeakMap<readonly { x: number; y: number }[], number[]>();

function getWpCumDist(wp: readonly { x: number; y: number }[]): number[] {
  let cum = wpCumDistCache.get(wp);
  if (!cum) {
    cum = new Array(wp.length);
    cum[0] = 0;
    for (let i = 0; i < wp.length - 1; i++) {
      cum[i + 1] = cum[i] + Math.hypot(wp[i + 1].x - wp[i].x, wp[i + 1].y - wp[i].y);
    }
    wpCumDistCache.set(wp, cum);
  }
  return cum;
}

/**
 * Кинематический профиль плавного разгона, крейсерского хода и торможения автомобиля (0.35..1.0).
 * Реализует S-образную кривую (Smoothstep / Hermite) разгона при старте с базы или стоянки,
 * плавное замедление перед бортом и мягкое притормаживание на крутых поворотах рулёжек.
 */
export function vehicleKinematicFactor(
  x: number,
  y: number,
  wp: { x: number; y: number }[],
  idx: number,
  accelDist = 3.2,
  decelDist = 3.2
): number {
  if (!wp || wp.length < 2 || idx >= wp.length - 1) return 1.0;

  const cum = getWpCumDist(wp);

  // Дистанция от старта маршрута
  const distFromStart = cum[idx] + Math.hypot(x - wp[idx].x, y - wp[idx].y);

  // Оставшаяся дистанция до конца маршрута
  const nextPt = wp[idx + 1];
  const distToEnd = (nextPt ? Math.hypot(nextPt.x - x, nextPt.y - y) : 0) + (cum[wp.length - 1] - cum[idx + 1]);

  const totalDist = distFromStart + distToEnd;
  if (totalDist < 1e-4) return 1.0;

  const effAccel = Math.min(accelDist, totalDist * 0.2);
  const effDecel = Math.min(decelDist, totalDist * 0.2);

  const V_MIN = 0.45;
  let factor = 1.0;

  // S-образный разгон от места старта
  if (effAccel > 0 && distFromStart < effAccel) {
    const u = Math.max(0, Math.min(1, distFromStart / effAccel));
    const smooth = u * u * (3 - 2 * u);
    factor = Math.min(factor, V_MIN + (1 - V_MIN) * smooth);
  }

  // S-образное торможение перед прибытием к цели
  if (effDecel > 0 && distToEnd < effDecel) {
    const u = Math.max(0, Math.min(1, distToEnd / effDecel));
    const smooth = u * u * (3 - 2 * u);
    factor = Math.min(factor, V_MIN + (1 - V_MIN) * smooth);
  }

  // Притормаживание перед крутым поворотом (> 45 градусов)
  if (idx < wp.length - 2) {
    const pPrev = wp[idx];
    const pTurn = wp[idx + 1];
    const pNext = wp[idx + 2];
    const distToTurn = Math.hypot(pTurn.x - x, pTurn.y - y);
    const v1x = pTurn.x - pPrev.x, v1y = pTurn.y - pPrev.y;
    const v2x = pNext.x - pTurn.x, v2y = pNext.y - pTurn.y;
    const len1 = Math.hypot(v1x, v1y), len2 = Math.hypot(v2x, v2y);
    const turnZone = Math.min(0.8, Math.max(0.2, len1 * 0.6));
    if (distToTurn < turnZone && len1 > 0.05 && len2 > 0.05) {
      const cosAngle = (v1x * v2x + v1y * v2y) / (len1 * len2);
      if (cosAngle < 0.7) {
        const severity = Math.max(0, Math.min(1, (0.7 - cosAngle) / 1.7));
        const proximity = 1 - (distToTurn / turnZone);
        const turnLimit = 1.0 - 0.25 * severity * proximity;
        factor = Math.min(factor, turnLimit);
      }
    }
  }

  return Math.max(V_MIN, Math.min(1.0, factor));
}

