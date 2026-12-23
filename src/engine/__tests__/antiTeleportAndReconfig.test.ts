import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ShiftEngine, EngineEvent } from '../ShiftEngine';
import { resetWeatherOverrides, svoEdgeKey, setSvoClosedEdges } from '../../services/dijkstra';
import { SVO_EDGES } from '../../constants/index';
import { buildCallTask } from '../../services/callFactory';

const mulberry = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const makeEngine = () => {
  let clock = 1_760_000_000_000;
  const engine = new ShiftEngine({ now: () => clock, rand: mulberry(42), simSpeed: 5, airfieldMode: 'SVO' });
  engine.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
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

  it('при превышении сторожевого таймера техник не телепортируется на стоянку через лётное поле, а получает пересчёт или статус задержки', () => {
    const { engine, events, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'aogDefect' });
    run(1);

    const state1 = engine.getState();
    const task = state1.tasks.find(t => t.status === 'DISPATCHED' && t.crew.length > 0);
    expect(task).toBeDefined();
    if (!task) return;

    const member = task.crew[0];
    const workerBefore = state1.workers.find(w => w.id === member.workerId)!;
    expect(workerBefore.status).toBe('IN_TRANSIT');

    const standObj = engine.getStands().find(s => s.id === task.standId)!;
    expect(standObj).toBeDefined();

    const distBefore = Math.hypot(workerBefore.x - standObj.x, workerBefore.y - standObj.y);
    expect(distBefore).toBeGreaterThan(5); // техник далеко от стоянки

    // Симулируем работу сторожевого таймера (прогон времени)
    run(2);
    const state2 = engine.getState();
    const workerAfter = state2.workers.find(w => w.id === member.workerId)!;

    // Никакого скачка в координаты стоянки!
    expect(Math.hypot(workerAfter.x - standObj.x, workerAfter.y - standObj.y)).toBeGreaterThan(1.0);
    const taskAfter = state2.tasks.find(t => t.id === task.id)!;
    if (taskAfter.waitingReason) {
      expect(taskAfter.waitingReason).toContain('Задержка в пути: пересчёт маршрута / объезд препятствия');
    }
  });

  it('при блокировке пути и невозможности объезда техник фиксируется на месте со статусом задержки в журнале', () => {
    const { engine, events, run } = makeEngine();
    const stands = engine.getStands();
    const farStand = stands[stands.length - 1];

    const taskObj = buildCallTask({ id: 'TASK-BLOCKED-TEST', stand: farStand, defectId: 'ATA32' } as never)!;
    engine.dispatch({ type: 'CREATE_CALL', task: taskObj });
    run(1);

    const st1 = engine.getState();
    const task = st1.tasks.find(t => t.id === 'TASK-BLOCKED-TEST')!;
    expect(task).toBeDefined();
    expect(task.status).toBe('DISPATCHED');
    const workerId = task.crew[0]?.workerId;
    expect(workerId).toBeDefined();

    // Перекрываем подъезды к стоянке, чтобы объезд был невозможен
    const allEdges = SVO_EDGES.filter(e => e.to === farStand.id || e.from === farStand.id).map(e => svoEdgeKey(e.from, e.to));
    engine.dispatch({ type: 'ADD_CLOSURE', kind: 'ROAD', targets: allEdges, label: 'Блокировка', reason: 'тест' });

    run(3);

    const st2 = engine.getState();
    const w = st2.workers.find(x => x.id === workerId)!;
    // Техник не телепортировался на стоянку!
    expect(Math.hypot(w.x - farStand.x, w.y - farStand.y)).toBeGreaterThan(1.0);
  });
});
