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
