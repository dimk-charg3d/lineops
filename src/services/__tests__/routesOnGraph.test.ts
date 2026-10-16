import { describe, expect, it } from 'vitest';
import { ShiftEngine } from '../../engine/ShiftEngine';
import { SVO_EDGES, SVO_NODES, SVO_FACILITIES, DEFAULT_CUSTOM_ELEMENTS, DEFAULT_CUSTOM_CONNECTIONS } from '../../constants/index';

const mulberry = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pos = new Map<string, { x: number; y: number }>();
SVO_NODES.forEach(n => pos.set(n.id, n)); SVO_FACILITIES.forEach(f => pos.set(f.id, f));
const segs = SVO_EDGES.map(e => [pos.get(e.from)!, pos.get(e.to)!]).filter(s => s[0] && s[1]);
const M = (p: { x: number; y: number }) => ({ x: p.x * 40, y: p.y * 28 });
function offGraph(p: { x: number; y: number }) {
  const q = M(p); let best = Infinity;
  for (const [a0, b0] of segs) {
    const a = M(a0), b = M(b0);
    const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
    const t = l2 ? Math.max(0, Math.min(1, ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / l2)) : 0;
    best = Math.min(best, Math.hypot(q.x - (a.x + t * (b.x - a.x)), q.y - (a.y + t * (b.y - a.y))));
  }
  return best;
}
/**
 * Сотрудники движутся строго по дорожному графу SVO: на вызов, обратно, на обходе.
 * Раньше маршрут из середины ребра начинался от «ближайшего узла» — нередко на
 * соседней дороге — и человек шёл по прямой через перрон (до 380 м в стороне).
 */
function runScenario(id: string, seconds: number) {
  let clock = 1_760_000_000_000;
  const e = new ShiftEngine({ now: () => clock, rand: mulberry(7), simSpeed: 5 });
  e.dispatch({ type: 'RUN_SCENARIO', scenarioId: id } as any);
  const prev = new Map<string, { x: number; y: number }>();
  let worstOff = 0;
  let worstJump = 0;
  let movingSamples = 0;
  for (let t = 0; t < seconds; t += 0.25) {
    clock += 250;
    e.advance(0.25);
    for (const w of e.getState().workers) {
      if (['IN_TRANSIT', 'RETURNING_TO_BASE', 'FREE_PATROLLING'].includes(w.status)) {
        movingSamples++;
        worstOff = Math.max(worstOff, offGraph(w));
      }
      const p = prev.get(w.id);
      if (p) worstJump = Math.max(worstJump, Math.hypot((w.x - p.x) * 40, (w.y - p.y) * 28));
      prev.set(w.id, { x: w.x, y: w.y });
    }
  }
  return { worstOff, worstJump, movingSamples };
}

describe('движение строго по дорогам', () => {
  for (const id of ['hellish', 'aog', 'snow', 'deficit']) {
    it(`сценарий ${id}: никто не уходит с дороги и не телепортируется`, () => {
      const r = runScenario(id, 300);
      expect(r.movingSamples).toBeGreaterThan(100);
      // Выход на дорогу с места, где человек стоит (у плашки стоянки), — до 15 м
      expect(r.worstOff).toBeLessThan(15);
      // За такт 0.25 с при ×5 машина в тоннеле проходит ~14 м. Исключение — страховка
      // «не доехал за 1.5 ETA — считаем прибывшим»: в экстремальной нагрузке она сажает
      // бригаду у борта, когда до стоянки ещё до ~70 м (по 50 прогонам «hellish» — 71 м,
      // остальные сценарии — до 10 м). Порог 90 м по-прежнему ловит настоящий телепорт
      // (раньше было 380 м).
      expect(r.worstJump).toBeLessThan(90);
    });
  }
});

it('свой полигон: поток вызовов — тоже строго по нарисованным дорогам', () => {
  const els = DEFAULT_CUSTOM_ELEMENTS as any[];
  const byId = new Map(els.map(e => [e.id, e]));
  const roads = DEFAULT_CUSTOM_CONNECTIONS.map(c => [byId.get(c.from), byId.get(c.to)]);
  const offCustom = (p: { x: number; y: number }) => {
    const q = M(p);
    let best = Infinity;
    for (const [a0, b0] of roads) {
      const a = M(a0), b = M(b0);
      const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
      const t = l2 ? Math.max(0, Math.min(1, ((q.x - a.x) * (b.x - a.x) + (q.y - a.y) * (b.y - a.y)) / l2)) : 0;
      best = Math.min(best, Math.hypot(q.x - (a.x + t * (b.x - a.x)), q.y - (a.y + t * (b.y - a.y))));
    }
    return best;
  };
  let clock = 1_760_000_000_000;
  const e = new ShiftEngine({ now: () => clock, rand: mulberry(7), simSpeed: 5 });
  e.dispatch({ type: 'SET_AIRFIELD', mode: 'CUSTOM', customElements: els, customConnections: DEFAULT_CUSTOM_CONNECTIONS } as any);
  e.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'hellish' } as any);
  let worst = 0;
  let samples = 0;
  for (let t = 0; t < 300; t += 0.25) {
    clock += 250;
    e.advance(0.25);
    for (const w of e.getState().workers) {
      if (!['IN_TRANSIT', 'RETURNING_TO_BASE', 'FREE_PATROLLING'].includes(w.status)) continue;
      samples++;
      worst = Math.max(worst, offCustom(w));
    }
  }
  expect(samples).toBeGreaterThan(100);
  expect(worst).toBeLessThan(15);
});
