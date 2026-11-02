import { describe, expect, it } from 'vitest';
import { slaRisks } from '../slaRisk';
import type { OtoTask, Worker } from '../../types';

const call = (over: Partial<OtoTask>): OtoTask => ({
  id: 'T', standId: 'S', standLabel: 'Стоянка 6', defectLabel: 'Течь', priority: 'URGENT', status: 'DISPATCHED', crew: [{ workerId: 'W' }],
  arrivedCount: 0, maxEtaMinutes: 10, slaLimitMinutes: 15, createdAtSimSec: 0, ...over
} as unknown as OtoTask);
// Инженер в начале маршрута: остаток пути не тает
const parked = [{ id: 'W', status: 'EN_ROUTE', x: 0, y: 0, pathWaypoints: [{ x: 0, y: 0 }, { x: 10, y: 0 }] }] as unknown as Worker[];

describe('риск по норме прибытия', () => {
  it('назначенный с запасом — не риск; застрял — становится риском ещё до конца нормы', () => {
    expect(slaRisks([call({})], parked, 60, 3)).toEqual([]);
    const [r] = slaRisks([call({})], parked, 8 * 60, 3);
    expect(r.slaLeftMin).toBeCloseTo(7);
    expect(r.lateMin).toBeCloseTo(3);
  });

  it('без инженера предупреждает заранее, пока срок не вышел', () => {
    const queued = call({ status: 'QUEUED', crew: [] });
    expect(slaRisks([queued], [], 60, 3)).toEqual([]);
    expect(slaRisks([queued], [], 13 * 60, 3)[0]).toMatchObject({ etaLeftMin: null, lateMin: 0 });
  });

  it('AOG без инженера — риск сразу, не дожидаясь конца запаса', () => {
    expect(slaRisks([call({ priority: 'AOG', status: 'QUEUED', crew: [] })], [], 10, 3)).toHaveLength(1);
  });

  it('несколько срочных сразу: AOG сверху, прибывшие и работающие не считаются', () => {
    const list = slaRisks([
      call({ id: 'U', status: 'QUEUED', crew: [] }),
      call({ id: 'A', priority: 'AOG', status: 'QUEUED', crew: [] }),
      call({ id: 'Here', arrivedCount: 1 }),
      call({ id: 'Work', status: 'WORKING' })
    ], parked, 14 * 60, 3);
    expect(list.map(r => r.taskId)).toEqual(['A', 'U']);
  });
});
