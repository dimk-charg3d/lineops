import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ShiftEngine } from '../ShiftEngine';
import { computeDispatchPlan, sortQueuedBySla } from '../../core/dispatcher';
import { DEFAULT_TUNING, setBaseTuning } from '../../core/dispatchTuning';
import { SVO_STANDS, SVO_EDGES } from '../../constants';
import { calculateWorkerToStandEta, findNaiveNearestWorkerOfCategory, resetWeatherOverrides, setSvoClosedEdges, svoEdgeKey } from '../../services/dijkstra';
import { spawnAirfieldShift } from '../../services/shiftSpawner';
import type { CategoryCode, OtoTask, Stand, Worker } from '../../types';

const standById = new Map<string, Stand>(SVO_STANDS.map(s => [s.id, s]));
const eta = (w: Worker, s: Stand) => calculateWorkerToStandEta(w, s);
const naive = (cat: CategoryCode, s: Stand, ws: Worker[], busy?: Set<string>) =>
  findNaiveNearestWorkerOfCategory(cat, s, ws, busy || new Set(), eta);

describe('Симуляционное ядро: граничные случаи (Edge Cases)', () => {
  beforeEach(() => {
    setBaseTuning({ ...DEFAULT_TUNING });
    setSvoClosedEdges([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetWeatherOverrides();
    setSvoClosedEdges([]);
    setBaseTuning({ ...DEFAULT_TUNING });
  });

  describe('1. Ноль допущенных инженеров при конкурентных AOG', () => {
    it('конкурентные AOG без допущенных сохраняют высший приоритет над ROUTINE/URGENT и сортируются по времени ожидания', () => {
      const stand = SVO_STANDS[0];
      const workerIdx = new Map<string, Worker>(); // нет сотрудников вообще

      const aogOld: OtoTask = {
        id: 'AOG-OLD', standId: stand.id, standLabel: stand.label, aircraftType: 'Boeing 777-300ER',
        categoryCode: 'B1', categoryLabel: 'B1', priority: 'AOG', status: 'QUEUED', crew: [], arrivedCount: 0,
        maxEtaMinutes: 15, slaLimitMinutes: 15, withinSla: true, createdAt: '10:00',
        elapsedQueueSec: 600, elapsedWorkSec: 0, targetWorkSec: 100
      };

      const aogNew: OtoTask = {
        id: 'AOG-NEW', standId: stand.id, standLabel: stand.label, aircraftType: 'Boeing 777-300ER',
        categoryCode: 'B1', categoryLabel: 'B1', priority: 'AOG', status: 'QUEUED', crew: [], arrivedCount: 0,
        maxEtaMinutes: 15, slaLimitMinutes: 15, withinSla: true, createdAt: '10:10',
        elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 100
      };

      // Просроченная не-AOG задача (slack отрицательный)
      const routineOverdue: OtoTask = {
        id: 'ROUTINE-OVERDUE', standId: stand.id, standLabel: stand.label, aircraftType: 'Boeing 777-300ER',
        categoryCode: 'B1', categoryLabel: 'B1', priority: 'ROUTINE', status: 'QUEUED', crew: [], arrivedCount: 0,
        maxEtaMinutes: 60, slaLimitMinutes: 15, withinSla: false, createdAt: '09:00',
        elapsedQueueSec: 1800, elapsedWorkSec: 0, targetWorkSec: 100
      };

      const sorted = sortQueuedBySla([routineOverdue, aogNew, aogOld], workerIdx, new Set(), standById, eta);

      // AOG должны идти раньше обычной задачи, а дольше ждущий AOG — раньше нового AOG
      expect(sorted.map(t => t.id)).toEqual(['AOG-OLD', 'AOG-NEW', 'ROUTINE-OVERDUE']);
    });

    it('при отсутствии в смене специалистов с допуском вызов внятно объясняет причину', () => {
      const stand = SVO_STANDS[0];
      // В смене только техник B2, а вызов требует B1 на самолёт без допусков
      const worker: Worker = {
        id: 'w-b2', name: 'Авионик', category: 'AVIONICS', categoryCode: 'B2',
        status: 'FREE_STATIONARY', x: stand.x + 10, y: stand.y + 10, baseId: 'PTO-1', vehicle: 'WALK',
        ratings: []
      };

      const task: OtoTask = {
        id: 'AOG-NO-STAFF', standId: stand.id, standLabel: stand.label, aircraftType: 'Boeing 777-300ER',
        categoryCode: 'B1', categoryLabel: 'B1', priority: 'AOG', status: 'QUEUED', crew: [], arrivedCount: 0,
        maxEtaMinutes: 15, slaLimitMinutes: 15, withinSla: true, createdAt: '10:00',
        elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 100
      };

      const plan = computeDispatchPlan({
        tasks: [task],
        workers: [worker],
        standById,
        calculateEta: eta,
        findNaiveNearest: naive
      });

      expect(plan.waitingReasons[task.id]).toContain('В смене нет сотрудников с допуском');
    });
  });

  describe('2. Полная блокировка дороги и недостижимая стоянка (noRoute)', () => {
    it('noRoute фиксируется на задаче с эскалацией диспетчеру и waitingReason', () => {
      const farStand = SVO_STANDS[SVO_STANDS.length - 1];
      const allEdges = SVO_EDGES.filter(e => e.to === farStand.id || e.from === farStand.id).map(e => svoEdgeKey(e.from, e.to));
      setSvoClosedEdges(allEdges);

      const worker = spawnAirfieldShift({ b1Count: 1, b2Count: 0, catACount: 0, vehiclesCount: 1 })[0];
      const task: OtoTask = {
        id: 'TASK-BLOCKED', standId: farStand.id, standLabel: farStand.label, aircraftType: 'Boeing 777-300ER',
        categoryCode: 'B1', categoryLabel: 'B1', priority: 'AOG', status: 'QUEUED', crew: [], arrivedCount: 0,
        maxEtaMinutes: 15, slaLimitMinutes: 15, withinSla: true, createdAt: '10:00',
        elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 100
      };

      const plan = computeDispatchPlan({
        tasks: [task],
        workers: [worker],
        standById,
        calculateEta: eta,
        findNaiveNearest: naive
      });

      expect(plan.dispatchedTasks[task.id]).toBeUndefined();
      expect(task.noRoute).toBe(true);
      expect(task.escalation?.reason).toBe('NO_ROUTE');
      expect(plan.waitingReasons[task.id]).toContain('Проезд заблокирован');
    });
  });

  describe('3. Переход через полночь (Midnight dayPart transition)', () => {
    it('день и ночь переходят через полночь и синхронизируются на каждом шаге симуляции', () => {
      // Смена стартовала в 23:55 (23 + 55/60)
      const engine = new ShiftEngine({ shiftStartHour: 23 + 55 / 60, simSpeed: 60 });
      expect(engine.getState().dayPart).toBe('NIGHT');

      // Шаг через полночь 00:00 (10 реальных секунд * 60 = 600 сим-секунд = 10 мин, на часах 00:05)
      engine.advance(10, 100);
      expect(engine.getState().dayPart).toBe('NIGHT');

      // Шаг ещё на 6 часов вперед (360 реальных секунд * 60 = 21600 сим-секунд = 6 часов, на часах 06:05 -> день)
      for (let i = 0; i < 36; i++) {
        engine.advance(10, 100);
      }
      expect(engine.getState().dayPart).toBe('DAY');
    });
  });

  describe('4. Каскадное снятие с вызова (Cascade unassign logic)', () => {
    it('при каскадном снятии lowTask очищает VIA_STORE partPlan, фиксирует removedWorkers и waitingReason', () => {
      const [lowStand, highStand] = [SVO_STANDS[0], SVO_STANDS[1]];
      const worker = spawnAirfieldShift({ b1Count: 1, b2Count: 0, catACount: 0, vehiclesCount: 1, isCustomMode: false, withRatings: false })[0];
      const busyWorker: Worker = { ...worker, x: lowStand.x, y: lowStand.y, status: 'WORKING_ON_SITE', currentTaskId: 'LOW' };

      const lowTask: OtoTask = {
        id: 'LOW', standId: lowStand.id, standLabel: lowStand.label, aircraftType: 'Sukhoi Superjet 100',
        categoryCode: 'B1', categoryLabel: 'Салон', defectLabel: 'Салон', priority: 'ROUTINE', status: 'WORKING',
        crew: [{ ...eta(busyWorker, lowStand), workerId: busyWorker.id, workerName: busyWorker.name }],
        arrivedCount: 1, maxEtaMinutes: 10, slaLimitMinutes: 60, withinSla: true, createdAt: '10:00',
        elapsedQueueSec: 0, elapsedWorkSec: 300, targetWorkSec: 3600,
        partPlan: { mode: 'VIA_STORE', storeId: 'SVO_STORE_1', carrierWorkerId: busyWorker.id, partName: 'Датчик' } as any
      };

      const highTask: OtoTask = {
        id: 'HIGH', standId: highStand.id, standLabel: highStand.label, aircraftType: 'Boeing 777-300ER',
        categoryCode: 'B1', categoryLabel: 'Двигатели', defectLabel: 'ATA 72', priority: 'AOG', status: 'QUEUED', crew: [], arrivedCount: 0,
        maxEtaMinutes: 15, slaLimitMinutes: 15, withinSla: true, createdAt: '10:05',
        elapsedQueueSec: 840, elapsedWorkSec: 0, targetWorkSec: 100,
        cascadeApprovedWorkerId: busyWorker.id
      };

      const plan = computeDispatchPlan({
        tasks: [lowTask, highTask],
        workers: [busyWorker],
        standById,
        calculateEta: eta,
        findNaiveNearest: naive
      });

      expect(plan.dispatchedTasks.HIGH?.crew[0]?.workerId).toBe(busyWorker.id);
      const lowOut = plan.dispatchedTasks.LOW;
      expect(lowOut).toBeDefined();
      expect(lowOut?.status).toBe('QUEUED');
      // VIA_STORE план очищен, чтобы новый инженер не использовал чужого носителя
      expect(lowOut?.partPlan).toBeUndefined();
      // Зафиксирована причина снятия в removedWorkers
      expect(lowOut?.removedWorkers?.length).toBeGreaterThan(0);
      expect(lowOut?.removedWorkers?.[0].workerId).toBe(busyWorker.id);
      // waitingReason установлен с понятным объяснением
      expect(plan.waitingReasons.LOW).toContain('перенаправлен');
    });
  });
});
