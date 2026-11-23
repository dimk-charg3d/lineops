/**
 * Снятие инженера с плановой работы: автоматически или только с подтверждения начальника смены.
 * Положение одно и то же: критичный AOG некому взять в норматив, плановую работу рядом делает один инженер.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { computeDispatchPlan } from '../../core/dispatcher';
import { DEFAULT_TUNING, setBaseTuning } from '../../core/dispatchTuning';
import { SVO_STANDS } from '../../constants/index';
import { calculateWorkerToStandEta, findNaiveNearestWorkerOfCategory } from '../dijkstra';
import { spawnAirfieldShift } from '../shiftSpawner';
import type { CategoryCode, OtoTask, Stand, TaskPriority, Worker } from '../../types/index';

const standById = new Map<string, Stand>(SVO_STANDS.map(s => [s.id, s]));
const eta = (w: Worker, s: Stand) => calculateWorkerToStandEta(w, s);
const naive = (cat: CategoryCode, s: Stand, ws: Worker[], busy?: Set<string>) => findNaiveNearestWorkerOfCategory(cat, s, ws, busy || new Set(), eta);
const call = (id: string, stand: Stand, priority: TaskPriority, extra: Partial<OtoTask> = {}): OtoTask => ({
  id, standId: stand.id, standLabel: stand.label, aircraftType: 'Boeing 777-300ER', categoryCode: 'B1', categoryLabel: 'Двигатели', defectLabel: 'ATA 72',
  priority, status: 'QUEUED', requiredCrew: [{ categoryCode: 'B1', count: 1 }], crew: [], arrivedCount: 0, maxEtaMinutes: 0, slaLimitMinutes: 15, withinSla: true,
  createdAt: '00:00', elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 3600, ...extra
});

function situation() {
  const [lowStand, highStand] = [SVO_STANDS[0], SVO_STANDS[1]];
  const worker = spawnAirfieldShift({ b1Count: 1, b2Count: 0, catACount: 0, vehiclesCount: 1, isCustomMode: false, withRatings: false })[0];
  const busy: Worker = { ...worker, x: lowStand.x, y: lowStand.y, status: 'WORKING_ON_SITE', currentTaskId: 'LOW' };
  const low = call('LOW', lowStand, 'ROUTINE', {
    status: 'WORKING', aircraftType: 'Sukhoi Superjet 100', defectLabel: 'Салон', categoryLabel: 'Салон', slaLimitMinutes: 60,
    crew: [{ ...eta(busy, lowStand), workerId: busy.id, workerName: busy.name }], arrivedCount: 1, elapsedWorkSec: 600
  });
  return { low, high: call('HIGH', highStand, 'AOG', { elapsedQueueSec: 840 }), busy };
}
const plan = (tasks: OtoTask[], workers: Worker[]) => computeDispatchPlan({ tasks, workers, standById, calculateEta: eta, findNaiveNearest: naive });

afterEach(() => setBaseTuning({ ...DEFAULT_TUNING }));

describe('снятие с плановой работы', () => {
  it('по умолчанию при работах на месте только предлагает (требует подтверждения старшего по ТЗ)', () => {
    const { low, high, busy } = situation();
    const out = plan([low, high], [busy]);
    expect(out.cascadeProposals.HIGH).toMatchObject({ workerId: busy.id, lowTaskId: 'LOW' });
    expect(out.dispatchedTasks.LOW).toBeUndefined();
    expect(out.dispatchedWorkers[busy.id]).toBeUndefined();
  });

  it('с подтверждением только предлагает: работа и инженер не меняются', () => {
    setBaseTuning({ ...DEFAULT_TUNING, cascadeConfirm: true });
    const { low, high, busy } = situation();
    const out = plan([low, high], [busy]);
    expect(out.cascadeProposals.HIGH).toMatchObject({ workerId: busy.id, lowTaskId: 'LOW', progressPct: 17 });
    expect(out.dispatchedTasks.LOW).toBeUndefined();
    expect(out.dispatchedTasks.HIGH?.crew?.length ?? 0).toBe(0);
    expect(out.dispatchedWorkers[busy.id]).toBeUndefined();
  });

  it('подтверждённого снимает, плановый вызов возвращается в очередь', () => {
    setBaseTuning({ ...DEFAULT_TUNING, cascadeConfirm: true });
    const { low, high, busy } = situation();
    const out = plan([low, { ...high, cascadeApprovedWorkerId: busy.id }], [busy]);
    expect(out.dispatchedTasks.HIGH?.crew[0]?.workerId).toBe(busy.id);
    expect(out.dispatchedTasks.LOW?.status).toBe('QUEUED');
    expect(out.cascadeProposals).toEqual({});
  });

  it('отклонённого больше не предлагает', () => {
    setBaseTuning({ ...DEFAULT_TUNING, cascadeConfirm: true });
    const { low, high, busy } = situation();
    const out = plan([low, { ...high, cascadeDeclinedWorkerIds: [busy.id] }], [busy]);
    expect(out.cascadeProposals).toEqual({});
    expect(out.dispatchedTasks.LOW).toBeUndefined();
  });

  describe('ремонт уже начат (осмотр позади)', () => {
    it('сам не снимает даже без подтверждения: только предложение с пометкой', () => {
      const { low, high, busy } = situation();
      const out = plan([{ ...low, elapsedWorkSec: 1200 }, high], [busy]);
      expect(out.cascadeProposals.HIGH).toMatchObject({ workerId: busy.id, lowTaskId: 'LOW', repairStarted: true });
      expect(out.dispatchedTasks.LOW).toBeUndefined();
      expect(out.dispatchedWorkers[busy.id]).toBeUndefined();
    });

    it('снятый по решению начальника: работа не обнуляется, следующий инженер продолжает', () => {
      const { low, high, busy } = situation();
      const out = plan([{ ...low, elapsedWorkSec: 1200 }, { ...high, cascadeApprovedWorkerId: busy.id }], [busy]);
      expect(out.dispatchedTasks.HIGH?.crew[0]?.workerId).toBe(busy.id);
      expect(out.dispatchedTasks.LOW).toMatchObject({ status: 'QUEUED', elapsedWorkSec: 1200 });
    });

    it('на осмотре или в ожидании детали ремонт не начат: формирует предложение без repairStarted', () => {
      const { low, high, busy } = situation();
      const waiting = { ...low, elapsedWorkSec: 720, mcc: { phase: 'DECIDED' as const, decision: 'RECTIFY' as const, inspectSec: 720, waitSec: 0 } };
      const out = plan([waiting, high], [busy]);
      expect(out.cascadeProposals.HIGH).toMatchObject({ workerId: busy.id, lowTaskId: 'LOW' });
      expect(out.cascadeProposals.HIGH?.repairStarted).toBeUndefined();
    });
  });

  describe('разворот инженера в пути (DISPATCHED)', () => {
    function dispatchedSituation() {
      const [lowStand, highStand] = [SVO_STANDS[0], SVO_STANDS[1]];
      const worker = spawnAirfieldShift({ b1Count: 1, b2Count: 0, catACount: 0, vehiclesCount: 1, isCustomMode: false, withRatings: false })[0];
      const enRoute: Worker = { ...worker, x: lowStand.x, y: lowStand.y, status: 'IN_TRANSIT', currentTaskId: 'LOW' };
      const low = call('LOW', lowStand, 'ROUTINE', {
        status: 'DISPATCHED', aircraftType: 'Sukhoi Superjet 100', defectLabel: 'Салон', categoryLabel: 'Салон', slaLimitMinutes: 60,
        crew: [{ ...eta(enRoute, lowStand), workerId: enRoute.id, workerName: enRoute.name }], arrivedCount: 0, elapsedTransitSec: 60
      });
      return { low, high: call('HIGH', highStand, 'AOG', { elapsedQueueSec: 840 }), enRoute };
    }

    it('при включенном cascadeDispatched перенаправляет едущего инженера на AOG', () => {
      setBaseTuning({ ...DEFAULT_TUNING, cascadeDispatched: true });
      const { low, high, enRoute } = dispatchedSituation();
      const out = plan([low, high], [enRoute]);
      expect(out.dispatchedTasks.HIGH?.crew[0]?.workerId).toBe(enRoute.id);
      expect(out.dispatchedTasks.LOW?.status).toBe('QUEUED');
      expect(out.cascadeProposals).toEqual({});
    });

    it('при выключенном cascadeDispatched инженера в пути не трогает', () => {
      setBaseTuning({ ...DEFAULT_TUNING, cascadeDispatched: false });
      const { low, high, enRoute } = dispatchedSituation();
      const out = plan([low, high], [enRoute]);
      expect(out.dispatchedTasks.HIGH).toBeUndefined();
      expect(out.dispatchedTasks.LOW).toBeUndefined();
    });
  });
});
