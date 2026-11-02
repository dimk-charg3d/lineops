/**
 * Геометрия карты: сглаживание ломаных и перевод толщин/пунктиров в экранные пиксели.
 *
 * Координаты схемы остаются прежними: сглаживание только на отрисовке, маршрутизация
 * по-прежнему идёт по исходному графу дорог.
 */

export interface Pt {
  x: number;
  y: number;
}

/**
 * Скругление ломаной: в каждом углу — квадратичная кривая от точки на входящем ребре
 * до точки на исходящем. Концы сохраняются, кривая не выходит за исходный угол,
 * прямой участок остаётся прямым, радиус ограничен половиной соседних рёбер.
 */
export function roundPolyline(pts: readonly Pt[], radius: number, stepsPerCorner = 6): Pt[] {
  if (pts.length < 3) return pts.map(p => ({ x: p.x, y: p.y }));
  const out: Pt[] = [{ x: pts[0].x, y: pts[0].y }];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const p = pts[i];
    const next = pts[i + 1];
    const lenA = Math.hypot(p.x - prev.x, p.y - prev.y);
    const lenB = Math.hypot(next.x - p.x, next.y - p.y);
    if (lenA < 1e-9 || lenB < 1e-9) continue;
    const k = Math.max(0, Math.min(radius, lenA / 2, lenB / 2));
    if (k < 1e-9) { out.push({ x: p.x, y: p.y }); continue; }
    const t1 = { x: p.x + ((prev.x - p.x) * k) / lenA, y: p.y + ((prev.y - p.y) * k) / lenA };
    const t2 = { x: p.x + ((next.x - p.x) * k) / lenB, y: p.y + ((next.y - p.y) * k) / lenB };
    for (let s = 0; s <= stepsPerCorner; s++) {
      const t = s / stepsPerCorner;
      const a = (1 - t) * (1 - t);
      const b = 2 * (1 - t) * t;
      const c = t * t;
      out.push({ x: a * t1.x + b * p.x + c * t2.x, y: a * t1.y + b * p.y + c * t2.y });
    }
  }
  out.push({ x: pts[pts.length - 1].x, y: pts[pts.length - 1].y });
  return out;
}

export interface Segment {
  a: Pt;
  b: Pt;
}

/**
 * Сшивает отдельные сегменты дорог в непрерывные ломаные по общим концам. Нужно, чтобы
 * полотно рисовалось одной линией, а не набором отрезков: иначе на каждом стыке круглая
 * шапка штриха даёт бугор на кромке дороги.
 *
 * В узле, где сходятся три и более сегмента (перекрёсток), путь заканчивается. Координаты
 * сравниваются с точностью до тысячных — точки схемы приходят из одного справочника.
 */
export function chainSegments(segments: readonly Segment[]): Pt[][] {
  const key = (p: Pt) => `${Math.round(p.x * 1000)}:${Math.round(p.y * 1000)}`;
  const ends = new Map<string, number[]>();
  const add = (p: Pt, i: number) => {
    const k = key(p);
    const list = ends.get(k);
    if (list) list.push(i); else ends.set(k, [i]);
  };
  segments.forEach((s, i) => { add(s.a, i); add(s.b, i); });

  const used = new Set<number>();
  const other = (s: Segment, at: string) => (key(s.a) === at ? s.b : s.a);
  const next = (at: string) => {
    const list = ends.get(at);
    // Через узел степени 2 дорога проходит насквозь; в перекрёстке (3+) путь заканчиваем
    if (!list || list.length !== 2) return -1;
    const free = list.filter(i => !used.has(i));
    return free.length === 1 ? free[0] : -1;
  };

  const out: Pt[][] = [];
  for (let i = 0; i < segments.length; i++) {
    if (used.has(i)) continue;
    used.add(i);
    const path: Pt[] = [{ ...segments[i].a }, { ...segments[i].b }];
    for (;;) {
      const j = next(key(path[path.length - 1]));
      if (j < 0) break;
      used.add(j);
      path.push({ ...other(segments[j], key(path[path.length - 1])) });
    }
    for (;;) {
      const j = next(key(path[0]));
      if (j < 0) break;
      used.add(j);
      path.unshift({ ...other(segments[j], key(path[0])) });
    }
    out.push(path);
  }
  return out;
}

/** Толщина тонкой линии в единицах карты: на экране ровно один CSS-пиксель при любом зуме */export function hairline(zs: number): number {
  return 1 / zs;
}

/** Пунктир, заданный в экранных пикселях, — в единицах карты для текущего зума */
export function screenDash(pattern: readonly number[], zs: number): number[] {
  return pattern.map(v => v / zs);
}
