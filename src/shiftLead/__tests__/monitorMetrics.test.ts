import { describe, expect, it } from 'vitest';
import type { OtoTask } from '../../types';
import { etaStats, hourlySlices, slaSummary, slaVerdict } from '../monitorMetrics';

const task = (p: Partial<OtoTask>): OtoTask => ({ id: 'T', crew: [], maxEtaMinutes: 0, slaLimitMinutes: 15, createdAtSimSec: 0, ...p } as OtoTask);

describe('slaVerdict', () => {
  it('прибытие в норму — ok, позже нормы — late', () => {
    expect(slaVerdict(task({ arrivedAtSimSec: 14 * 60 }), 3600)).toBe('ok');
    expect(slaVerdict(task({ arrivedAtSimSec: 16 * 60 }), 3600)).toBe('late');
  });
  it('норма берётся из самого вызова, а не константой 15', () => {
    expect(slaVerdict(task({ slaLimitMinutes: 10, arrivedAtSimSec: 12 * 60 }), 3600)).toBe('late');
  });
  it('вызов в очереди не считается уложившимся: пока норма не вышла — pending, потом late', () => {
    expect(slaVerdict(task({}), 10 * 60)).toBe('pending');
    expect(slaVerdict(task({}), 16 * 60)).toBe('late');
  });
});

describe('slaSummary и hourlySlices', () => {
  it('без оценённых вызовов процента нет, а не 100%', () => {
    expect(slaSummary([], 3600).pct).toBeNull();
    expect(slaSummary([task({})], 60).pct).toBeNull();
  });
  it('процент считается по оценённым вызовам', () => {
    expect(slaSummary([task({ arrivedAtSimSec: 600 }), task({})], 600).judged).toBe(1);
    const tasks = [task({ arrivedAtSimSec: 600 }), task({ arrivedAtSimSec: 2000 }), task({})];
    expect(slaSummary(tasks, 3600)).toMatchObject({ judged: 3, ok: 1, pct: 33 });
  });
  it('вызовы раскладываются по часам создания, пустой час — без процента', () => {
    const slices = hourlySlices([task({ createdAtSimSec: 100, arrivedAtSimSec: 400 }), task({ createdAtSimSec: 7300, arrivedAtSimSec: 7400 })], 8000);
    expect(slices[0]).toMatchObject({ count: 1, pct: 100 });
    expect(slices[1]).toMatchObject({ count: 0, pct: null });
    expect(slices[2]).toMatchObject({ count: 1, pct: 100 });
    expect(slices.length).toBeGreaterThanOrEqual(6);
  });
});

describe('etaStats', () => {
  it('считает только вызовы с назначенной бригадой', () => {
    const crew = [{ workerId: 'w' }] as OtoTask['crew'];
    const s = etaStats([task({ crew, maxEtaMinutes: 3 }), task({ crew, maxEtaMinutes: 12 }), task({ crew, maxEtaMinutes: 20 }), task({ maxEtaMinutes: 0 })]);
    expect(s.total).toBe(3);
    expect(s.buckets.map(b => b.count)).toEqual([1, 0, 1, 1]);
    expect(s.avgMin).toBeCloseTo(35 / 3);
  });
  it('без бригад среднего нет', () => {
    expect(etaStats([task({})]).avgMin).toBeNull();
  });
});
