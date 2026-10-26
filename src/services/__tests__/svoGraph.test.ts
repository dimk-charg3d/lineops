/**
 * Приёмка модели Шереметьево (src/constants/svo/uuee.ts, собирается scripts/svo/build.ts).
 * Те же правила проверяет сам сборщик; здесь они закреплены на готовом файле, чтобы
 * правка данных или сборщика не прошла мимо: сеть связна, дороги не идут через ВПП
 * и сквозь здания, тупиков нет, длины рёбер не короче прямой.
 */
import { describe, expect, it } from 'vitest';
import { SVO_BUILDINGS, SVO_EDGES, SVO_FACILITIES, SVO_NODES, SVO_STAND_GEOMS, SVO_STANDS } from '../../constants';
import { routeBetween } from '../dijkstra';

type P = { x: number; y: number };
// Единицы карты → метры: 1 ед. по X = 40 м, по Y = 28 м
const m = (p: P): P => ({ x: p.x * 40, y: p.y * 28 });
const pos = new Map<string, P>([...SVO_NODES.map(n => [n.id, m(n)] as [string, P]), ...SVO_FACILITIES.map(f => [f.id, m(f)] as [string, P])]);

const cross = (o: P, a: P, b: P) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
const segsCross = (a: P, b: P, c: P, d: P) => {
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
  return d1 * d2 < -1e-6 && d3 * d4 < -1e-6;
};
const distToSeg = (p: P, a: P, b: P) => {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
};
const segDist = (a: P, b: P, c: P, d: P) => (segsCross(a, b, c, d) ? 0 : Math.min(distToSeg(a, c, d), distToSeg(b, c, d), distToSeg(c, a, b), distToSeg(d, a, b)));
const inPoly = (p: P, poly: P[]) => {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    if ((poly[i].y > p.y) !== (poly[j].y > p.y) && p.x < ((poly[j].x - poly[i].x) * (p.y - poly[i].y)) / (poly[j].y - poly[i].y) + poly[i].x) c = !c;
  }
  return c;
};
const nearPoly = (p: P, poly: P[], d: number) => inPoly(p, poly) || poly.some((q, i) => distToSeg(p, q, poly[(i + 1) % poly.length]) < d);

const runways = SVO_BUILDINGS.filter(b => b.id.startsWith('RWY')).map(b => b.points.map(m));
const solids = SVO_BUILDINGS.filter(b => !b.id.startsWith('RWY')).map(b => b.points.map(m));
const roads = SVO_EDGES.filter(e => e.type === 'ROAD');

describe('модель Шереметьево: приёмка сети', () => {
  it('полная модель: стоянки терминалов B–F с разметкой', () => {
    expect(SVO_STANDS.length).toBeGreaterThanOrEqual(100);
    for (const s of SVO_STANDS) expect(SVO_STAND_GEOMS[s.id], s.id).toBeDefined();
  });

  it('каждая стоянка достижима с каждой базы (север и юг связаны тоннелем)', () => {
    for (const f of SVO_FACILITIES) for (const s of SVO_STANDS) {
      expect(Number.isFinite(routeBetween(f.id, s.id).distanceMeters), `${f.id} → ${s.id}`).toBe(true);
    }
  });

  it('ни одна дорога не идёт через ВПП: до края полосы не меньше 30 м', () => {
    for (const e of roads) for (const rw of runways) {
      expect(segDist(pos.get(e.from)!, pos.get(e.to)!, rw[0], rw[1]), `${e.from}–${e.to}`).toBeGreaterThan(30 + 30);
    }
  });

  it('дороги не проходят сквозь здания (база в ангаре и портал под краем терминала выходят из своего здания)', () => {
    for (const e of roads) {
      const a = pos.get(e.from)!, b = pos.get(e.to)!;
      const own = (id: string, p: P) => (id.startsWith('WP_') ? [] : solids.filter(s => nearPoly(p, s, 25)));
      const mine = [...own(e.from, a), ...own(e.to, b)];
      for (const s of solids) {
        if (mine.includes(s)) continue;
        const through = inPoly({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, s) || s.some((q, i) => segsCross(a, b, q, s[(i + 1) % s.length]));
        expect(through, `${e.from}–${e.to}`).toBe(false);
      }
    }
  });

  it('тупиков нет: каждая промежуточная вершина ведёт дальше', () => {
    const degree = new Map<string, number>();
    for (const e of SVO_EDGES) for (const v of [e.from, e.to]) degree.set(v, (degree.get(v) ?? 0) + 1);
    const dead = [...degree].filter(([id, d]) => id.startsWith('WP_') && d < 2).map(([id]) => id);
    expect(dead).toEqual([]);
  });

  it('длина ребра — по дороге: не короче прямой между концами', () => {
    for (const e of SVO_EDGES) {
      const straight = Math.hypot(pos.get(e.from)!.x - pos.get(e.to)!.x, pos.get(e.from)!.y - pos.get(e.to)!.y);
      expect(e.distance, `${e.from}–${e.to}`).toBeGreaterThanOrEqual(Math.floor(straight) - 1);
    }
  });
});
