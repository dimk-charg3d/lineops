import { describe, it, expect } from 'vitest';
import { ShiftEngine } from '../ShiftEngine';
import type { OtoTask } from '../../types';

// Длинная смена: история вызовов с маршрутами бригад, как в старых снимках
const bloated = (n: number): OtoTask[] => Array.from({ length: n }, (_, i) => ({
  id: `T-${i}`, standId: '101', standLabel: '101', aircraftType: 'Airbus A320-200', categoryCode: 'B1', categoryLabel: 'B1',
  priority: 'ROUTINE', status: 'COMPLETED', arrivedCount: 1, maxEtaMinutes: 5, slaLimitMinutes: 15, withinSla: true,
  createdAt: '06:00:00', elapsedWorkSec: 60, targetWorkSec: 60,
  crew: [{ workerId: 'w', workerName: 'w', categoryCode: 'B1', startLocationText: '', distanceMeters: 100, vehicle: 'WALK', vehicleLabel: '', etaMinutes: 5,
    waypoints: Array.from({ length: 200 }, (_, k) => ({ x: k, y: k })) }]
} as unknown as OtoTask));

describe('история смены не разрастается', () => {
  it('поднятая из снимка смена держит последние вызовы и без маршрутов', () => {
    const snap = new ShiftEngine({ now: () => 0, rand: () => 0.5 }).snapshot();
    snap.state.allHistoricalTasks = bloated(3000);
    snap.state.archivedTasks = bloated(3000);
    snap.state.tasks = bloated(3000);
    snap.lastSeenTasks = snap.state.tasks;
    const before = JSON.stringify(snap).length;
    const e = ShiftEngine.restore(snap, { now: () => 0, rand: () => 0.5 });
    const s = e.getState();
    expect(s.allHistoricalTasks).toHaveLength(1000);
    expect(s.allHistoricalTasks[999].id).toBe('T-2999');            // свежие остаются
    expect(s.allHistoricalTasks.every(t => t.crew.every(c => c.waypoints.length === 0))).toBe(true);
    expect(s.tasks).toHaveLength(100);                               // в работе — только последние закрытые
    expect(s.tasks.every(t => t.crew.every(c => c.waypoints.length === 0))).toBe(true);
    expect(JSON.stringify(e.snapshot()).length).toBeLessThan(before / 10);
  });

  it('идущая смена: закрытые вызовы не копятся в работе, история их хранит', () => {
    let clock = 0;
    const e = new ShiftEngine({ now: () => clock, rand: () => 0.5, simSpeed: 5 });
    const snap = e.snapshot();
    const closed = bloated(150).map((t, i) => ({ ...t, completedAtSimSec: i }));
    snap.state.tasks = closed;
    snap.state.allHistoricalTasks = closed;
    const r = ShiftEngine.restore(snap, { now: () => clock, rand: () => 0.5 });
    expect(r.getState().tasks).toHaveLength(100);
    expect(r.getState().tasks.map(t => t.id)).toContain('T-149');   // оставлены самые свежие
    expect(r.getState().tasks.map(t => t.id)).not.toContain('T-0');
    expect(r.getState().allHistoricalTasks).toHaveLength(150);       // а в истории — все
  });
});
