import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  getSvoPatrolWaypoints, pickNearbyPatrolTargetId, pickPatrolTargetId,
  findDijkstraShortestPath, getWaypointsForNodePath
} from '../dijkstra';
import { SVO_NODES, SVO_EDGES, SVO_FACILITIES, SVO_STAND_GROUPS, SVO_RUNWAY_MID_Y } from '../../constants/index';
import { laneOffsetPct } from '../../hooks/useCanvasEngine';

// вершины графа: узлы перрона и объекты (базы, автопарки), как в дорожном графе ядра
const node = (id: string) => (SVO_NODES.find(n => n.id === id) ?? SVO_FACILITIES.find(f => f.id === id))!;
const metres = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot((a.x - b.x) * 40, (a.y - b.y) * 28);
const pathLen = (pts: { x: number; y: number }[]) => pts.slice(1).reduce((s, p, i) => s + metres(pts[i], p), 0);

/** Расстояние от точки до ближайшего ребра графа SVO, метры */
function distToGraph(p: { x: number; y: number }): number {
  let best = Infinity;
  for (const e of SVO_EDGES) {
    const a = node(e.from), b = node(e.to);
    if (!a || !b) continue;
    const dx = (b.x - a.x) * 40, dy = (b.y - a.y) * 28;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq === 0 ? 0 : Math.max(0, Math.min(1, (((p.x - a.x) * 40) * dx + ((p.y - a.y) * 28) * dy) / lenSq));
    const px = a.x * 40 + dx * t, py = a.y * 28 + dy * t;
    best = Math.min(best, Math.hypot(p.x * 40 - px, p.y * 28 - py));
  }
  return best;
}

const mulberry = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

describe('обход перрона вдоль графа', () => {
  afterEach(() => vi.restoreAllMocks());

  it('все точки маршрута обхода лежат на рёбрах дорожного графа', () => {
    vi.spyOn(Math, 'random').mockImplementation(mulberry(7));
    for (const baseId of ['PTO_1', 'PTO_2', 'AK_4', 'AK_1', 'PARKING_1', 'PARKING_2']) {
      for (let i = 0; i < 25; i++) {
        const north = ['PTO_1', 'AK_4', 'AK_1', 'PARKING_1'].includes(baseId);
        const start = node(north ? SVO_STAND_GROUPS.B[0] : SVO_STAND_GROUPS.D[1]);
        const wp = getSvoPatrolWaypoints({ x: start.x, y: start.y }, baseId);
        expect(wp.length).toBeGreaterThanOrEqual(2);
        for (const p of wp) expect(distToGraph(p)).toBeLessThan(1); // метр
      }
    }
  });

  it('следующая цель — одна из трёх ближайших точек обхода', () => {
    const from = SVO_STAND_GROUPS.B[0];
    // точки обхода севера — стоянки севернее ВПП, без самой стоянки, с которой идём
    const pool = SVO_NODES.filter(n => n.type === 'STAND' && n.y < SVO_RUNWAY_MID_Y && n.id !== from).map(n => n.id);
    const nearest = pool.map(id => ({ id, d: metres(node(id), node(from)) })).sort((a, b) => a.d - b.d).slice(0, 3).map(x => x.id);
    const rand = mulberry(3);
    for (let i = 0; i < 50; i++) expect(nearest).toContain(pickNearbyPatrolTargetId('PTO_1', from, rand));
  });

  it('обход заметно короче прежнего случайного по сектору', () => {
    const rand = mulberry(11);
    const startId = SVO_STAND_GROUPS.B[0];
    const start = node(startId);
    let near = 0, old = 0;
    const N = 300;
    for (let i = 0; i < N; i++) {
      const a = pickNearbyPatrolTargetId('PTO_1', startId, rand);
      vi.spyOn(Math, 'random').mockReturnValue(rand());
      const b = pickPatrolTargetId('PTO_1');
      vi.restoreAllMocks();
      near += pathLen(getWaypointsForNodePath(start, findDijkstraShortestPath(startId, a)));
      old += pathLen(getWaypointsForNodePath(start, findDijkstraShortestPath(startId, b)));
    }
    expect(near / N).toBeLessThan((old / N) * 0.7);
  });
});

describe('положение маркера на обходе', () => {
  it('держится справа по ходу и на постоянном расстоянии от оси дороги', () => {
    const east = laneOffsetPct({ pathWaypoints: [{ x: 10, y: 10 }, { x: 20, y: 10 }], currentSegmentIndex: 0 });
    expect(east.x).toBeCloseTo(0, 6);
    expect(east.y).toBeGreaterThan(0); // вправо по ходу на экране при движении на восток = вниз
    const west = laneOffsetPct({ pathWaypoints: [{ x: 20, y: 10 }, { x: 10, y: 10 }], currentSegmentIndex: 0 });
    expect(west.y).toBeCloseTo(-east.y, 6); // встречные расходятся по разным сторонам
    const diag = laneOffsetPct({ pathWaypoints: [{ x: 0, y: 0 }, { x: 10, y: 10 }], currentSegmentIndex: 0 });
    expect(Math.hypot(diag.x * 40, diag.y * 28)).toBeCloseTo(Math.hypot(east.x * 40, east.y * 28), 6);
    expect(Math.hypot(east.x * 40, east.y * 28)).toBeLessThan(40); // заметно меньше прежних ~120 м
  });

  it('без маршрута сдвига нет', () => {
    expect(laneOffsetPct({ pathWaypoints: undefined, currentSegmentIndex: undefined })).toEqual({ x: 0, y: 0 });
  });
});
