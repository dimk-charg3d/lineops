import { describe, it, expect } from 'vitest';
import { buildVehicleRoster, nextVehicleNo, workerCallsign } from '../vehicleRoster';
import type { VehicleParking } from '../vehiclePool';
import type { Worker } from '../../types';

const pool: VehicleParking[] = [
  { id: 'P1', label: 'Автопарк 1', x: 0, y: 0, available: 1, capacity: 2, kinds: { LIFT: 1 }, kindsCapacity: { LIFT: 2 } },
  { id: 'P2', label: 'Автопарк 2', x: 0, y: 0, available: 1, capacity: 1 }
];
const worker = (o: Partial<Worker>): Worker => ({ id: 'w-b1-7', name: 'Т', category: 'ENGINES_AIRFRAME', categoryCode: 'B1', status: 'IN_TRANSIT', x: 0, y: 0, baseId: 'B', vehicle: 'WALK', ...o } as Worker);

describe('машины поимённо', () => {
  it('у каждой машины автопарка свой позывной, занятая знает, у кого она', () => {
    const w = worker({ vehicle: 'APRON_VEHICLE', borrowedVehicleFrom: 'P1', borrowedVehicleKind: 'LIFT', borrowedVehicleNo: 2 });
    const r = buildVehicleRoster(pool, [w]);
    expect(r.map(v => v.callsign)).toEqual(['С-11', 'С-12', 'АВ-11', 'АВ-12', 'С-21']);
    expect(new Set(r.map(v => v.callsign)).size).toBe(r.length);
    expect(r.find(v => v.callsign === 'АВ-12')!.holderId).toBe(w.id);
    expect(r.find(v => v.callsign === 'АВ-11')!.holderId).toBeUndefined();
    expect(workerCallsign(w, pool)).toBe('АВ-12');
  });

  it('свободный номер — меньший из незанятых; вернувшийся освобождает свой', () => {
    const a = worker({ id: 'a', borrowedVehicleFrom: 'P1', borrowedVehicleNo: 1 });
    const b = worker({ id: 'b', borrowedVehicleFrom: 'P1', borrowedVehicleNo: 2 });
    expect(nextVehicleNo([a, b], 'P1')).toBe(3);
    expect(nextVehicleNo([b], 'P1')).toBe(1);
    expect(nextVehicleNo([a, b], 'P2')).toBe(1);
  });

  it('закреплённая машина идёт отдельной строкой, пеший машины не имеет', () => {
    const own = worker({ vehicle: 'APRON_VEHICLE' });
    expect(workerCallsign(own, pool)).toBe('М-17');
    expect(workerCallsign(worker({}), pool)).toBeNull();
    expect(buildVehicleRoster(pool, [own]).find(v => v.own)?.callsign).toBe('М-17');
  });
});
