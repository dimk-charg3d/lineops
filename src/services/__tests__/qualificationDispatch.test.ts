import { describe, it, expect } from 'vitest';
import { calculateWorkerToStandEta, findNaiveNearestWorkerOfCategory, getCategoryCandidates, findNearestFreeWorkerOfCategory } from '../dijkstra';
import { spawnAirfieldShift } from '../shiftSpawner';
import { computeDispatchPlan } from '../../core/dispatcher';
import { canServe, AIRCRAFT_TYPES_BY_GROUP } from '../../core/qualification';
import { SVO_STANDS } from '../../constants/index';
import { OtoTask, Stand, Worker } from '../../types/index';

const standMap = new Map<string, Stand>(SVO_STANDS.map(s => [s.id, s]));
const wideStands = SVO_STANDS.filter(s => AIRCRAFT_TYPES_BY_GROUP.WIDE.includes(s.aircraftType));

const taskFor = (stand: Stand, id = `T-${stand.id}`): OtoTask => ({
  id,
  standId: stand.id,
  standLabel: stand.label,
  aircraftType: stand.aircraftType,
  categoryCode: 'B1',
  categoryLabel: 'B1 — Планер и Двигатели',
  defectLabel: 'ATA 32 — Шасси и тормоза',
  priority: 'ROUTINE',
  status: 'QUEUED',
  createdAt: '10:00',
  requiredCrew: [{ categoryCode: 'B1', count: 1 }],
  crew: [],
  arrivedCount: 0,
  maxEtaMinutes: 0,
  slaLimitMinutes: 15,
  withinSla: true,
  elapsedWorkSec: 0,
  targetWorkSec: 40
});

const plan = (tasks: OtoTask[], workers: Worker[]) => computeDispatchPlan({
  tasks,
  workers,
  standById: standMap,
  calculateEta: (w: Worker, s: Stand) => calculateWorkerToStandEta(w, s),
  findNaiveNearest: (cat: any, s: Stand, wrks: Worker[], busy?: Set<string>) =>
    findNaiveNearestWorkerOfCategory(cat, s, wrks, busy || new Set())
});

describe('допуски в диспетчеризации', () => {
  it('в SVO есть широкофюзеляжные стоянки (иначе тесты бессмысленны)', () => {
    expect(wideStands.length).toBeGreaterThanOrEqual(4);
  });

  it('смена с демо-допусками: у каждого сотрудника есть ratings', () => {
    const workers = spawnAirfieldShift({ b1Count: 22, b2Count: 12, catACount: 6, vehiclesCount: 20, withRatings: true });
    expect(workers.every(w => (w.ratings?.length ?? 0) > 0)).toBe(true);
  });

  it('смена без withRatings: ограничений нет (как раньше)', () => {
    const workers = spawnAirfieldShift({ b1Count: 22, b2Count: 12, catACount: 6, vehiclesCount: 20 });
    expect(workers.every(w => w.ratings === undefined)).toBe(true);
  });

  it('на широкофюзеляжную стоянку назначается только сотрудник с действующим допуском', () => {
    const workers = spawnAirfieldShift({ b1Count: 22, b2Count: 12, catACount: 6, vehiclesCount: 20, withRatings: true });
    for (const stand of wideStands) {
      const result = plan([taskFor(stand)], workers);
      const dispatched = Object.values(result.dispatchedTasks)[0];
      expect(dispatched, `стоянка ${stand.label}`).toBeDefined();
      const chosen = workers.find(w => w.id === dispatched.crew[0].workerId)!;
      expect(canServe(chosen, 'B1', stand.aircraftType), `${chosen.name} на ${stand.label}`).toBe(true);
    }
  });

  it('если все свободные без допуска — вызов остаётся в очереди, а не назначается', () => {
    const workers = spawnAirfieldShift({ b1Count: 6, b2Count: 2, catACount: 2, vehiclesCount: 4 });
    // у всех только узкофюзеляжные
    workers.forEach(w => { w.ratings = [{ aircraftTypes: AIRCRAFT_TYPES_BY_GROUP.NARROW, validUntil: '2027-12-31' }]; });
    const stand = wideStands[0];
    const result = plan([taskFor(stand)], workers);
    expect(Object.keys(result.dispatchedTasks).length).toBe(0);
  });

  it('просроченный допуск эквивалентен отсутствию допуска', () => {
    const workers = spawnAirfieldShift({ b1Count: 6, b2Count: 2, catACount: 2, vehiclesCount: 4 });
    workers.forEach(w => {
      w.ratings = [
        { aircraftTypes: AIRCRAFT_TYPES_BY_GROUP.NARROW, validUntil: '2027-12-31' },
        { aircraftTypes: AIRCRAFT_TYPES_BY_GROUP.WIDE, validUntil: '2026-01-10' }
      ];
    });
    const result = plan([taskFor(wideStands[0])], workers);
    expect(Object.keys(result.dispatchedTasks).length).toBe(0);
  });

  it('findNearestFreeWorkerOfCategory и getCategoryCandidates не предлагают недопущенных', () => {
    const workers = spawnAirfieldShift({ b1Count: 22, b2Count: 12, catACount: 6, vehiclesCount: 20, withRatings: true });
    const stand = wideStands[0];
    const nearest = findNearestFreeWorkerOfCategory('B1', stand, workers, new Set());
    expect(nearest).not.toBeNull();
    const chosen = workers.find(w => w.id === nearest!.workerId)!;
    expect(canServe(chosen, 'B1', stand.aircraftType)).toBe(true);

    const candidates = getCategoryCandidates('B1', stand, workers);
    expect(candidates.length).toBeGreaterThan(0);
    for (const c of candidates) {
      const w = workers.find(x => x.id === c.workerId)!;
      expect(canServe(w, 'B1', stand.aircraftType)).toBe(true);
    }
  });
});
