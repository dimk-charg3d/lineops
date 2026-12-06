import { describe, it, expect } from 'vitest';
import { ShiftEngine } from '../ShiftEngine';
import { SVO_STANDS, DEFECT_TYPES } from '../../constants/index';
import { partForTask } from '../../services/partsLogistics';
import type { OtoTask } from '../../types/index';

const START = 1_760_000_000_000;
const makeEngine = () => {
  let clock = START;
  const engine = new ShiftEngine({ airfieldMode: 'SVO', now: () => clock, simSpeed: 10 });
  engine.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
  const run = (realSec: number) => {
    for (let t = 0; t < realSec; t += 0.5) {
      clock += 500;
      engine.advance(0.5);
    }
  };
  return { engine, run, now: () => clock };
};

const runUntil = (run: (s: number) => void, ok: () => boolean, maxRealSec = 1500) => {
  for (let t = 0; t < maxRealSec && !ok(); t += 1) run(1);
  return ok();
};

const NO_PART = DEFECT_TYPES.find(d => !partForTask({ defectLabel: d.name, categoryLabel: '' }))!.id;

const callFor = (id: string, defectId = NO_PART, standIdx = 4, over: Partial<OtoTask> = {}): OtoTask => {
  const d = DEFECT_TYPES.find(x => x.id === defectId)!;
  const stand = SVO_STANDS[standIdx];
  return {
    id,
    standId: stand.id,
    standLabel: `Стоянка ${stand.label}`,
    aircraftType: stand.aircraftType || 'Airbus A320',
    categoryCode: d.categoryCode,
    categoryLabel: `ОТО · ${d.name}`,
    defectLabel: d.name,
    priority: 'URGENT',
    status: 'QUEUED',
    crew: [],
    requiredCrew: d.requiredCrew,
    arrivedCount: 0,
    maxEtaMinutes: 12,
    slaLimitMinutes: 15,
    withinSla: true,
    createdAt: '12:00',
    elapsedQueueSec: 0,
    elapsedWorkSec: 0,
    targetWorkSec: 30,
    ...over
  } as OtoTask;
};

describe('Статусная модель: AWAITING_CLOSE и одобрение диспетчера (Кр. 15)', () => {
  it('при завершении работ вызов переходит в AWAITING_CLOSE, бригада остаётся у борта', () => {
    const { engine, run } = makeEngine();

    engine.dispatch({ type: 'CREATE_CALL', task: callFor('TASK-CRS-1') });
    expect(runUntil(run, () => engine.getState().tasks.find(t => t.id === 'TASK-CRS-1')?.status === 'WORKING')).toBe(true);
    engine.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'SEMI', requireCloseApproval: true } });

    const workingTask = engine.getState().tasks.find(t => t.id === 'TASK-CRS-1');
    expect(workingTask?.status).toBe('WORKING');

    // Бригада докладывает об окончании работ (FINISH_WORK)
    engine.dispatch({ type: 'FINISH_WORK', taskId: 'TASK-CRS-1' });

    const awaitingTask = engine.getState().tasks.find(t => t.id === 'TASK-CRS-1');
    expect(awaitingTask?.status).toBe('AWAITING_CLOSE');
    expect(awaitingTask?.awaitingCloseAtSimSec).toBeDefined();

    // Бригада остаётся у борта в WORKING_ON_SITE
    const workerId = awaitingTask?.crew[0]?.workerId;
    expect(workerId).toBeDefined();
    const worker = engine.getState().workers.find(w => w.id === workerId);
    expect(worker?.status).toBe('WORKING_ON_SITE');

    // Диспетчер возвращает на доработку (REJECT_COMPLETION)
    engine.dispatch({ type: 'REJECT_COMPLETION', taskId: 'TASK-CRS-1', reason: 'Требуется повторный осмотр контровки' });
    const reworkedTask = engine.getState().tasks.find(t => t.id === 'TASK-CRS-1');
    expect(reworkedTask?.status).toBe('WORKING');
    expect(reworkedTask?.waitingReason).toContain('На доработке: Требуется повторный осмотр контровки');

    // Снова завершаем
    engine.dispatch({ type: 'FINISH_WORK', taskId: 'TASK-CRS-1' });
    expect(engine.getState().tasks.find(t => t.id === 'TASK-CRS-1')?.status).toBe('AWAITING_CLOSE');

    // Диспетчер одобряет закрытие (APPROVE_COMPLETION)
    engine.dispatch({ type: 'APPROVE_COMPLETION', taskId: 'TASK-CRS-1', by: 'диспетчер', note: 'CRS #1472 подписан' });
    const historical = engine.getState().allHistoricalTasks.find(t => t.id === 'TASK-CRS-1');
    expect(historical?.status).toBe('COMPLETED');
    expect(historical?.closeApproval?.by).toBe('диспетчер');
    expect(historical?.closeApproval?.note).toBe('CRS #1472 подписан');

    // Инженер освобождён
    const freedWorker = engine.getState().workers.find(w => w.id === workerId);
    expect(freedWorker?.status).not.toBe('WORKING_ON_SITE');
  });

  it('ручной UNASSIGN разрешён начальнику смены для задач в WORKING и AWAITING_CLOSE', () => {
    const { engine, run } = makeEngine();

    engine.dispatch({ type: 'CREATE_CALL', task: callFor('TASK-UNASSIGN-1', NO_PART, 4, { targetWorkSec: 100 }) });
    expect(runUntil(run, () => engine.getState().tasks.find(t => t.id === 'TASK-UNASSIGN-1')?.status === 'WORKING')).toBe(true);

    const cur = engine.getState().tasks.find(t => t.id === 'TASK-UNASSIGN-1');
    expect(cur?.status).toBe('WORKING');
    const workerId = cur!.crew[0].workerId;

    // Начальник смены снимает инженера
    engine.dispatch({ type: 'UNASSIGN', taskId: 'TASK-UNASSIGN-1', workerId, reason: 'Срочный вызов на другой борт' });

    const afterTask = engine.getState().tasks.find(t => t.id === 'TASK-UNASSIGN-1');
    // Снятый инженер больше не назначен на задачу
    expect(afterTask?.crew.some(m => m.workerId === workerId)).toBe(false);

    // Снятый инженер освобождается
    const worker = engine.getState().workers.find(w => w.id === workerId);
    expect(['FREE_STATIONARY', 'FREE_PATROLLING', 'RETURNING_TO_BASE']).toContain(worker?.status);
  });

  it('в режиме AUTO закрытие происходит сразу в COMPLETED без AWAITING_CLOSE', () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO', requireCloseApproval: true } });
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('TASK-AUTO-CRS') });
    expect(runUntil(run, () => engine.getState().tasks.find(t => t.id === 'TASK-AUTO-CRS')?.status === 'WORKING')).toBe(true);

    engine.dispatch({ type: 'FINISH_WORK', taskId: 'TASK-AUTO-CRS' });
    const done = engine.getState().allHistoricalTasks.find(t => t.id === 'TASK-AUTO-CRS');
    expect(done?.status).toBe('COMPLETED');
  });
});
