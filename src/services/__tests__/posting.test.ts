import { describe, it, expect } from 'vitest';
import { bruteForcePosting, optimizePosting } from '../posting';
import { calculateWorkerToStandEta } from '../dijkstra';
import { spawnAirfieldShift } from '../shiftSpawner';
import { SVO_STANDS, REAL_SVO_FACILITIES } from '../../constants/index';
import { Worker } from '../../types/index';

/** Малая смена: три свободных стационарных техника B1 и каждая шестая стоянка */
function small(count = 3, every = 6) {
  const stands = SVO_STANDS.filter((_, i) => i % every === 0);
  const workers: Worker[] = spawnAirfieldShift({ b1Count: count, b2Count: 0, catACount: 0, vehiclesCount: 0 })
    .map(w => ({ ...w, status: 'FREE_STATIONARY' as const, isPatrolPreference: false, pathWaypoints: undefined }));
  return { stands, workers, facilities: REAL_SVO_FACILITIES };
}

describe('оптимальная расстановка дежурных по постам', () => {
  it('совпадает с полным перебором на малых примерах', () => {
    for (const [count, every] of [[3, 6], [2, 4], [3, 8]] as const) {
      const p = small(count, every);
      const got = optimizePosting(p);
      const ref = bruteForcePosting(p);
      expect(got.after.share).toBeCloseTo(ref.share, 6);
      expect(got.after.meanEta).toBeCloseTo(ref.meanEta, 4);
    }
  }, 120_000);

  it('не ухудшает нынешнюю расстановку и повторный запуск ничего не меняет', () => {
    const p = small(3, 6);
    const r = optimizePosting(p);
    expect(r.after.share).toBeGreaterThanOrEqual(r.before.share);
    expect(r.after.meanEta).toBeLessThanOrEqual(r.before.meanEta + 1e-9);
    const placed = p.workers.map(w => {
      const m = r.moves.find(v => v.workerId === w.id);
      return m ? { ...w, x: m.to.x, y: m.to.y } : w;
    });
    const again = optimizePosting({ ...p, workers: placed });
    expect(again.moves).toEqual([]);
  });

  it('воспроизводима: тот же вход, тот же результат', () => {
    const p = small(3, 6);
    expect(optimizePosting(p)).toEqual(optimizePosting(p));
  });

  it('не ставит на стоянку больше сотрудников, чем разрешено', () => {
    const p = small(3, 6);
    const r = optimizePosting({ ...p, maxPerStand: 1 });
    const onStand = r.moves.filter(m => m.to.kind === 'STAND').map(m => m.to.id);
    expect(new Set(onStand).size).toBe(onStand.length);
  });

  it('не трогает патрульных и тех, кто на вызове', () => {
    const p = small(3, 6);
    const workers = p.workers.map((w, i) => i === 0 ? { ...w, isPatrolPreference: true, status: 'FREE_PATROLLING' as const }
      : i === 1 ? { ...w, status: 'BUSY' as Worker['status'], currentTaskId: 'T1' } : w);
    const r = optimizePosting({ ...p, workers });
    expect(r.moves.every(m => m.workerId === workers[2].id)).toBe(true);
  });

  it('вес стоянки тянет расстановку: к самой нагруженной стоянке успевают', () => {
    const p = small(1, 6);
    const hot = p.stands[p.stands.length - 1];
    const r = optimizePosting({ ...p, weights: { [hot.id]: 1000 } });
    const w = p.workers[0];
    const at = r.moves[0]?.to ?? { x: w.x, y: w.y };
    expect(calculateWorkerToStandEta({ ...w, x: at.x, y: at.y }, hot).etaMinutes).toBeLessThanOrEqual(15);
  });
});
