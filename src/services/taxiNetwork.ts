/**
 * Сеть рулёжек из полилиний карты: потоку рейсов нужен граф, по которому борта рулят
 * так же, как на настоящем аэродроме, — по осевым рулёжек, а не по служебным дорогам.
 *
 * Полилинии из OpenStreetMap не делят общих вершин: рулёжки пересекаются посреди
 * отрезков, а концы примыкают к соседней линии «почти». Поэтому:
 *   - в каждом пересечении отрезков обе линии разрезаются в общей точке;
 *   - конец линии, лежащий у чужого отрезка ближе snap, пристыковывается к нему;
 *   - линии заруливания стоянок (spurs) пристыковываются началом к ближайшей рулёжке.
 * На выходе — отрезки с общими точками в местах соединений: buildGraph склеит их в узлы.
 */
type Pt = { x: number; y: number };

interface Seg { a: Pt; b: Pt; line: number; cuts: Array<{ t: number; p: Pt }> }

function project(p: Pt, a: Pt, b: Pt) {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  const q = { x: a.x + dx * t, y: a.y + dy * t };
  return { t, q, d: Math.hypot(p.x - q.x, p.y - q.y) };
}

/** Точка пересечения двух отрезков (внутренняя для обоих) или null */
function cross(s: Seg, o: Seg): { t: number; u: number; p: Pt } | null {
  const rx = s.b.x - s.a.x, ry = s.b.y - s.a.y, qx = o.b.x - o.a.x, qy = o.b.y - o.a.y;
  const den = rx * qy - ry * qx;
  if (Math.abs(den) < 1e-9) return null;
  const wx = o.a.x - s.a.x, wy = o.a.y - s.a.y;
  const t = (wx * qy - wy * qx) / den, u = (wx * ry - wy * rx) / den;
  if (t <= 1e-6 || t >= 1 - 1e-6 || u <= 1e-6 || u >= 1 - 1e-6) return null;
  return { t, u, p: { x: s.a.x + rx * t, y: s.a.y + ry * t } };
}

function segmentsOf(lines: Pt[][], from: number): Seg[] {
  const out: Seg[] = [];
  lines.forEach((pts, i) => {
    for (let k = 1; k < pts.length; k++) {
      if (pts[k - 1].x === pts[k].x && pts[k - 1].y === pts[k].y) continue;
      out.push({ a: pts[k - 1], b: pts[k], line: from + i, cuts: [] });
    }
  });
  return out;
}

/** Ближайший отрезок к точке среди segs (кроме линии skip) не дальше max */
function nearestSeg(p: Pt, segs: Seg[], skip: number, max: number) {
  let best: { seg: Seg; t: number; q: Pt; d: number } | null = null;
  for (const s of segs) {
    if (s.line === skip) continue;
    const pr = project(p, s.a, s.b);
    if (pr.d <= max && (!best || pr.d < best.d)) best = { seg: s, ...pr };
  }
  return best;
}

/** Отрезок режется в точке: на концах резать нечего — точка и так вершина */
function cut(s: Seg, t: number, p: Pt) {
  if (t > 1e-6 && t < 1 - 1e-6) s.cuts.push({ t, p });
}

export function taxiNetwork(lines: Pt[][], snap: number, spurs: Pt[][] = [], spurSnap = snap * 3): Array<{ a: Pt; b: Pt }> {
  const segs = segmentsOf(lines, 0);
  const links: Array<{ a: Pt; b: Pt }> = [];

  // пересечения рулёжек: сетка по ячейкам, чтобы не сравнивать все отрезки со всеми
  const CELL = 40;
  const grid = new Map<string, Seg[]>();
  for (const s of segs) {
    const x0 = Math.floor(Math.min(s.a.x, s.b.x) / CELL), x1 = Math.floor(Math.max(s.a.x, s.b.x) / CELL);
    const y0 = Math.floor(Math.min(s.a.y, s.b.y) / CELL), y1 = Math.floor(Math.max(s.a.y, s.b.y) / CELL);
    for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) {
      const key = `${gx},${gy}`;
      const cell = grid.get(key);
      if (cell) cell.push(s); else grid.set(key, [s]);
    }
  }
  const tested = new Set<string>();
  const idOf = new Map(segs.map((s, i) => [s, i]));
  for (const cell of grid.values()) {
    for (let i = 0; i < cell.length; i++) for (let j = i + 1; j < cell.length; j++) {
      const s = cell[i], o = cell[j];
      const a = idOf.get(s)!, b = idOf.get(o)!;
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (tested.has(key)) continue;
      tested.add(key);
      const c = cross(s, o);
      if (c) { cut(s, c.t, c.p); cut(o, c.u, c.p); }
    }
  }

  // концы рулёжек, не дотянутые до соседней линии
  lines.forEach((pts, i) => {
    if (pts.length < 2) return;
    for (const end of [pts[0], pts[pts.length - 1]]) {
      const n = nearestSeg(end, segs, i, snap);
      if (!n || n.d < 1e-6) continue;
      cut(n.seg, n.t, n.q);
      links.push({ a: end, b: n.q });
    }
  });

  // линии заруливания: начало — к ближайшей рулёжке
  for (const sp of spurs) {
    if (sp.length < 2) continue;
    const n = nearestSeg(sp[0], segs, -1, spurSnap);
    if (!n) continue;
    cut(n.seg, n.t, n.q);
    if (n.d > 1e-6) links.push({ a: n.q, b: sp[0] });
    for (let k = 1; k < sp.length; k++) links.push({ a: sp[k - 1], b: sp[k] });
  }

  const out: Array<{ a: Pt; b: Pt }> = [];
  for (const s of segs) {
    const pts = [s.a, ...s.cuts.sort((x, y) => x.t - y.t).map(c => c.p), s.b];
    for (let k = 1; k < pts.length; k++) out.push({ a: pts[k - 1], b: pts[k] });
  }
  return [...out, ...links];
}
