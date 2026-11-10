/**
 * Двухкритериальная оптимизация: при соблюдении SLA (до 15 минут)
 * отдавать предпочтение кандидату с меньшим логистическим пробегом техники (min dist),
 * предотвращая холостые прогоны спецтранспорта через перрон.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { computeDispatchPlan } from '../../core/dispatcher';
import { DEFAULT_TUNING, setBaseTuning } from '../../core/dispatchTuning';
import { SVO_STANDS } from '../../constants/index';
import { spawnAirfieldShift } from '../shiftSpawner';
import { calculateWorkerToStandEta } from '../dijkstra';
import type { OtoTask, Stand, TaskCrewMember, Worker } from '../../types/index';

const standById = new Map<string, Stand>(SVO_STANDS.map(s => [s.id, s]));

describe('двухкритериальная оптимизация ресурса техники (minDistanceWithinSla)', () => {
  afterEach(() => setBaseTuning({ ...DEFAULT_TUNING }));

  it('при выключенной оптимизации побеждает меньший ETA даже при втрое большем пробеге', () => {
    setBaseTuning({ ...DEFAULT_TUNING, minDistanceWithinSla: false });
    const targetStand = SVO_STANDS[0];
    const workers = spawnAirfieldShift({ b1Count: 2, b2Count: 0, catACount: 0, vehiclesCount: 1, isCustomMode: false, withRatings: false });
    const wNear: Worker = { ...workers[0], id: 'W_NEAR', name: 'Пеший близкий' };
    const wFar: Worker = { ...workers[1], id: 'W_FAR', name: 'Далекий на авто' };

    const task: OtoTask = {
      id: 'T1', standId: targetStand.id, standLabel: targetStand.label, aircraftType: 'Airbus A320-200',
      categoryCode: 'B1', categoryLabel: 'Двигатели', defectLabel: 'Осмотр', priority: 'ROUTINE',
      status: 'QUEUED', requiredCrew: [{ categoryCode: 'B1', count: 1 }], crew: [], arrivedCount: 0,
      maxEtaMinutes: 0, slaLimitMinutes: 15, withinSla: true, createdAt: '10:00',
      elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 1200
    };

    const baseEta = calculateWorkerToStandEta(wNear, targetStand);
    const calcEta = (w: Worker): TaskCrewMember => ({
      ...baseEta,
      workerId: w.id,
      workerName: w.name,
      etaMinutes: w.id === 'W_NEAR' ? 4.0 : 3.2,
      distanceMeters: w.id === 'W_NEAR' ? 300 : 1500
    });

    const out = computeDispatchPlan({
      tasks: [task],
      workers: [wNear, wFar],
      standById,
      calculateEta: calcEta,
      findNaiveNearest: () => null
    });

    expect(out.dispatchedTasks.T1?.crew[0]?.workerId).toBe('W_FAR');
  });

  it('при включенной оптимизации внутри SLA побеждает минимальный пробег техники', () => {
    setBaseTuning({ ...DEFAULT_TUNING, minDistanceWithinSla: true });
    const targetStand = SVO_STANDS[0];
    const workers = spawnAirfieldShift({ b1Count: 2, b2Count: 0, catACount: 0, vehiclesCount: 1, isCustomMode: false, withRatings: false });
    const wNear: Worker = { ...workers[0], id: 'W_NEAR', name: 'Пеший близкий' };
    const wFar: Worker = { ...workers[1], id: 'W_FAR', name: 'Далекий на авто' };

    const task: OtoTask = {
      id: 'T1', standId: targetStand.id, standLabel: targetStand.label, aircraftType: 'Airbus A320-200',
      categoryCode: 'B1', categoryLabel: 'Двигатели', defectLabel: 'Осмотр', priority: 'ROUTINE',
      status: 'QUEUED', requiredCrew: [{ categoryCode: 'B1', count: 1 }], crew: [], arrivedCount: 0,
      maxEtaMinutes: 0, slaLimitMinutes: 15, withinSla: true, createdAt: '10:00',
      elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 1200
    };

    const baseEta = calculateWorkerToStandEta(wNear, targetStand);
    const calcEta = (w: Worker): TaskCrewMember => ({
      ...baseEta,
      workerId: w.id,
      workerName: w.name,
      etaMinutes: w.id === 'W_NEAR' ? 4.0 : 3.2,
      distanceMeters: w.id === 'W_NEAR' ? 300 : 1500
    });

    const out = computeDispatchPlan({
      tasks: [task],
      workers: [wNear, wFar],
      standById,
      calculateEta: calcEta,
      findNaiveNearest: () => null
    });

    // Оба успевают в норматив 15 минут, но W_NEAR дает 300 м вместо 1500 м пробега
    expect(out.dispatchedTasks.T1?.crew[0]?.workerId).toBe('W_NEAR');
  });

  it('при превышении норматива жесткий SLA превалирует над дистанцией', () => {
    setBaseTuning({ ...DEFAULT_TUNING, minDistanceWithinSla: true });
    const targetStand = SVO_STANDS[0];
    const workers = spawnAirfieldShift({ b1Count: 2, b2Count: 0, catACount: 0, vehiclesCount: 1, isCustomMode: false, withRatings: false });
    const wNearLate: Worker = { ...workers[0], id: 'W_NEAR_LATE', name: 'Близкий опоздавший' };
    const wFarSla: Worker = { ...workers[1], id: 'W_FAR_SLA', name: 'Далекий успевающий' };

    const task: OtoTask = {
      id: 'T1', standId: targetStand.id, standLabel: targetStand.label, aircraftType: 'Airbus A320-200',
      categoryCode: 'B1', categoryLabel: 'Двигатели', defectLabel: 'Осмотр', priority: 'ROUTINE',
      status: 'QUEUED', requiredCrew: [{ categoryCode: 'B1', count: 1 }], crew: [], arrivedCount: 0,
      maxEtaMinutes: 0, slaLimitMinutes: 15, withinSla: true, createdAt: '10:00',
      elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 1200
    };

    const baseEta = calculateWorkerToStandEta(wNearLate, targetStand);
    const calcEta = (w: Worker): TaskCrewMember => ({
      ...baseEta,
      workerId: w.id,
      workerName: w.name,
      etaMinutes: w.id === 'W_NEAR_LATE' ? 16.0 : 12.0,
      distanceMeters: w.id === 'W_NEAR_LATE' ? 300 : 2500
    });

    const out = computeDispatchPlan({
      tasks: [task],
      workers: [wNearLate, wFarSla],
      standById,
      calculateEta: calcEta,
      findNaiveNearest: () => null
    });

    // SLA всегда в приоритете (Tier 0 побеждает Tier 2)
    expect(out.dispatchedTasks.T1?.crew[0]?.workerId).toBe('W_FAR_SLA');
  });
});
