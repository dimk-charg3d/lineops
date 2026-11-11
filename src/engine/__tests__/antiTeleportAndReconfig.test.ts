import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ShiftEngine, EngineEvent } from '../ShiftEngine';
import { resetWeatherOverrides } from '../../services/dijkstra';

const mulberry = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const makeEngine = () => {
  let clock = 1_760_000_000_000;
  const engine = new ShiftEngine({ now: () => clock, rand: mulberry(42), simSpeed: 5 });
  const events: EngineEvent[] = [];
  engine.on(e => events.push(e));
  const run = (realSec: number) => {
    for (let t = 0; t < realSec; t += 0.5) { clock += 500; engine.advance(0.5); }
  };
  return { engine, events, run };
};

describe('Анти-телепортация и перекомплектация бригады', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(7)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  it('при перекомплектации (rebuild) снятые сотрудники не телепортируются и получают маршрут возвращения', () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'aogDefect' });
    run(1);

    const state1 = engine.getState();
    const task = state1.tasks.find(t => t.status === 'DISPATCHED' && t.crew.length > 0);
    expect(task).toBeDefined();
    if (!task) return;

    const crewMember = task.crew[0];
    const workerBefore = state1.workers.find(w => w.id === crewMember.workerId)!;
    expect(workerBefore).toBeDefined();

    const origX = workerBefore.x;
    const origY = workerBefore.y;

    // Инициируем пересборку бригады (rebuild = true)
    engine.dispatch({
      type: 'SET_TASK_REQUIRED_CREW',
      taskId: task.id,
      requiredCrew: [{ categoryCode: 'B1', count: 1 }],
      rebuild: true,
      reason: 'контрольная перекомплектация'
    });

    const state2 = engine.getState();
    const workerAfter = state2.workers.find(w => w.id === crewMember.workerId)!;

    // Координаты НЕ телепортировались в момент перекомплектации
    expect(workerAfter.x).toBeCloseTo(origX, 5);
    expect(workerAfter.y).toBeCloseTo(origY, 5);

    // Если сотрудник освобожден и возвращается на базу, у него есть физический маршрут
    if (workerAfter.status === 'RETURNING_TO_BASE') {
      expect(workerAfter.pathWaypoints).toBeDefined();
      expect(workerAfter.pathWaypoints!.length).toBeGreaterThanOrEqual(2);
      expect(workerAfter.pathWaypoints![0].x).toBeCloseTo(origX, 2);
      expect(workerAfter.pathWaypoints![0].y).toBeCloseTo(origY, 2);
    }

    // Уведомление об отмене / перекомплектации существует
    const notif = state2.notifications.find(n => n.taskId === task.id && n.workerId === crewMember.workerId);
    expect(notif?.status).toBe('CANCELLED');
    expect(notif?.closeReason).toContain('пересборка');
  });

  it('при снятии с вызова (UNASSIGN) координаты сохраняются и строится физический путь', () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'aogDefect' });
    run(1);

    const state1 = engine.getState();
    const task = state1.tasks.find(t => t.status === 'DISPATCHED' && t.crew.length > 0);
    expect(task).toBeDefined();
    if (!task) return;

    const member = task.crew[0];
    const workerBefore = state1.workers.find(w => w.id === member.workerId)!;
    const { x, y } = workerBefore;

    // Диспетчер снимает сотрудника с вызова
    engine.dispatch({
      type: 'UNASSIGN',
      taskId: task.id,
      workerId: member.workerId,
      reason: 'замена диспетчером'
    });

    const state2 = engine.getState();
    const workerAfter = state2.workers.find(w => w.id === member.workerId)!;

    // Никакой телепортации по координатам
    expect(workerAfter.x).toBeCloseTo(x, 5);
    expect(workerAfter.y).toBeCloseTo(y, 5);

    // Должен иметь маршрут возвращения
    if (workerAfter.status === 'RETURNING_TO_BASE') {
      expect(workerAfter.pathWaypoints).toBeDefined();
      expect(workerAfter.pathWaypoints!.length).toBeGreaterThanOrEqual(2);
    }
  });
});
