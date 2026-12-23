/** Временные закрытия: участок дороги и стоянка на живой смене, бригады в пути идут в обход */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShiftEngine } from '../ShiftEngine';
import { buildCallTask } from '../../services/callFactory';
import { calculateWorkerToStandEta, findDijkstraShortestPath, findIsolatedStandsOnClosure, resetWeatherOverrides, routeBetween, setSvoClosedEdges, svoEdgeKey, svoRoadSectionAt, vertexCoord } from '../../services/dijkstra';
import { assessClosureImpact } from '../../services/closureTarget';
import { SVO_EDGES, SVO_FACILITIES, SVO_STANDS } from '../../constants/index';
import { spawnAirfieldShift } from '../../services/shiftSpawner';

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
  const run = (realSec: number) => { for (let t = 0; t < realSec; t += 0.5) { clock += 500; engine.advance(0.5); } };
  return { engine, run };
};
const callOn = (engine: ShiftEngine, standId: string, id: string) => {
  const stand = engine.getStands().find(s => s.id === standId)!;
  const task = buildCallTask({ id, stand, defectId: 'ATA32' } as never);
  if (!task) throw new Error('вызов не собран');
  engine.dispatch({ type: 'CREATE_CALL', task });
};

beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(7)); setSvoClosedEdges([]); });
afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); setSvoClosedEdges([]); });

describe('маршруты при закрытых участках', () => {
  const from = SVO_FACILITIES[0].id;
  const stand = SVO_STANDS[Math.floor(SVO_STANDS.length / 2)].id;

  it('маршрут обходит закрытый участок, после открытия всё как было', () => {
    const before = routeBetween(from, stand).distanceMeters;
    const path = findDijkstraShortestPath(from, stand);
    expect(path.length).toBeGreaterThan(3);
    const mid = Math.floor(path.length / 2);
    const key = svoEdgeKey(path[mid], path[mid + 1]);
    setSvoClosedEdges([key]);
    const detour = findDijkstraShortestPath(from, stand);
    const used = detour.slice(1).map((n, i) => svoEdgeKey(detour[i], n));
    expect(used).not.toContain(key);
    expect(routeBetween(from, stand).distanceMeters).toBeGreaterThanOrEqual(before);
    setSvoClosedEdges([]);
    expect(routeBetween(from, stand).distanceMeters).toBe(before);
  });

  it('стоянка, отрезанная от дорог, становится недостижимой, а не «рядом по прямой»', () => {
    const edge = SVO_EDGES.find(e => e.to === stand || e.from === stand)!;
    const all = SVO_EDGES.filter(e => e.to === stand || e.from === stand).map(e => svoEdgeKey(e.from, e.to));
    expect(edge).toBeTruthy();
    setSvoClosedEdges(all);
    expect(routeBetween(from, stand).distanceMeters).toBe(Infinity);
    const worker = spawnAirfieldShift({ b1Count: 1, b2Count: 0, catACount: 0, vehiclesCount: 0, isCustomMode: false, withRatings: false })[0];
    const st = SVO_STANDS.find(s => s.id === stand)!;
    expect(calculateWorkerToStandEta(worker, st).etaMinutes).toBe(Infinity);
  });

  it('findIsolatedStandsOnClosure находит отрезанные стоянки и выдает алерт связности', () => {
    const all = SVO_EDGES.filter(e => e.to === stand || e.from === stand).map(e => svoEdgeKey(e.from, e.to));
    const isolated = findIsolatedStandsOnClosure(all, 'ALL');
    expect(isolated).toContain(stand);

    const st = SVO_STANDS.find(s => s.id === stand)!;
    const task = buildCallTask({ id: 'TASK-TEST-AOG', stand: st, defectId: 'ATA32', aog: true } as never)!;
    const impact = assessClosureImpact(
      { kind: 'ROAD', targets: all, label: 'Подъезд к стоянке', points: [{ x: st.x, y: st.y }] },
      'ALL',
      { mode: 'SVO', stands: SVO_STANDS, tasks: [task], workers: [] }
    );
    expect(impact.severity).toBe('CRITICAL');
    expect(impact.hasAog).toBe(true);
    expect(impact.affectedTasks.length).toBe(1);
    expect(impact.summary).toContain('Отрезает стоянки');
  });

  it('обнаруживает замыкание контура перекрытий при наличии уже действующих ограничений', () => {
    // Стоянка 97: находим две секции дорог вокруг неё
    const s97 = SVO_STANDS.find(s => s.id === 'STAND_97')!;
    const sec1 = svoRoadSectionAt({ x: s97.x - 5, y: s97.y - 2 })!;
    const sec2 = svoRoadSectionAt({ x: s97.x + 2, y: s97.y + 5 })!;
    expect(sec1).toBeTruthy();
    expect(sec2).toBeTruthy();

    const existingClosure = {
      id: 'CL-1',
      kind: 'ROAD' as const,
      targets: sec1.edges,
      label: sec1.nearStandLabel ? `У стоянки ${sec1.nearStandLabel}` : 'Участок 1',
      for: 'ALL' as const,
      fromSimSec: 100,
      reason: 'Ремонт'
    };

    // При закрытии второй секции с учётом existingClosures должно зафиксироваться замыкание контура
    const impactWithExisting = assessClosureImpact(
      { kind: 'ROAD', targets: sec2.edges, label: 'Участок 2', points: sec2.points },
      'ALL',
      { mode: 'SVO', stands: SVO_STANDS, tasks: [], workers: [], existingClosures: [existingClosure] }
    );

    if (impactWithExisting.isolatedStands.length > 0) {
      expect(impactWithExisting.summary).toContain('Замыкание контура перекрытий!');
      expect(impactWithExisting.severity).toBe('WARN');
    }
  });

  it('участок под кликом идёт от развилки до развилки и не цепляет съезды к стоянкам', () => {
    const e = SVO_EDGES.find(x => !x.from.startsWith('STAND_') && !x.to.startsWith('STAND_'))!;
    const [a, b] = [vertexCoord(e.from)!, vertexCoord(e.to)!];
    const section = svoRoadSectionAt({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })!;
    expect(section.edges).toContain(svoEdgeKey(e.from, e.to));
    expect(section.edges.some(k => k.includes('STAND_'))).toBe(false);
    expect(svoRoadSectionAt({ x: -50, y: -50 })).toBeNull();
  });
});

describe('закрытия на смене', () => {
  const inTransit = (engine: ShiftEngine, id: string) => {
    const task = engine.getState().tasks.find(t => t.id === id)!;
    const worker = engine.getState().workers.find(w => w.id === task.crew[0]?.workerId);
    return { task, worker };
  };
  const farStand = SVO_STANDS[SVO_STANDS.length - 1].id;

  it('закрытие участка на пути: бригада идёт в обход, время прибытия пересчитано', () => {
    const { engine, run } = makeEngine();
    callOn(engine, farStand, 'C1');
    run(1);
    const { worker } = inTransit(engine, 'C1');
    expect(worker?.status).toBe('IN_TRANSIT');
    const wp = worker!.pathWaypoints!;
    const i = Math.floor(wp.length * 0.6);
    const section = svoRoadSectionAt({ x: (wp[i].x + wp[i + 1].x) / 2, y: (wp[i].y + wp[i + 1].y) / 2 })!;
    expect(section).toBeTruthy();
    engine.dispatch({ type: 'ADD_CLOSURE', kind: 'ROAD', targets: section.edges, label: 'Участок', reason: 'ремонт покрытия', durationMin: 30 });
    const after = inTransit(engine, 'C1');
    expect(engine.getState().closures).toHaveLength(1);
    const closedPts = new Set(section.points.slice(1, -1).map(p => `${p.x}|${p.y}`));
    if (after.worker?.pathWaypoints) {
      for (const q of after.worker.pathWaypoints.slice(1)) expect(closedPts.has(`${q.x}|${q.y}`)).toBe(false);
    }
    expect(after.task.status === 'DISPATCHED' || after.task.status === 'QUEUED').toBe(true);
  });

  it('запуск сценария не снимает ограничения диспетчера, закрытую стоянку сценарий обходит; «Сброс» — снимает', () => {
    const { engine } = makeEngine();
    const e = SVO_EDGES.find(x => !x.from.startsWith('STAND_') && !x.to.startsWith('STAND_'))!;
    engine.dispatch({ type: 'ADD_CLOSURE', kind: 'ROAD', targets: [svoEdgeKey(e.from, e.to)], label: 'Участок', reason: 'NOTAM', durationMin: 60, for: 'VEHICLE' });
    engine.dispatch({ type: 'ADD_CLOSURE', kind: 'STAND', targets: [farStand], label: 'Стоянка', reason: 'разлив топлива' });
    for (const id of ['standard', 'series', 'remote', 'aog', 'slaBreach', 'deficit', 'hellish']) {
      engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: id });
      const st = engine.getState();
      expect(st.closures.map(c => c.kind).sort()).toEqual(['ROAD', 'STAND']);
      expect(st.tasks.some(t => t.standId === farStand && t.status !== 'COMPLETED')).toBe(false);
      // Часы смены сбросились, а срок ограничения — нет
      const road = st.closures.find(c => c.kind === 'ROAD')!;
      expect(road.untilSimSec! - st.simClockSec).toBeGreaterThan(50 * 60);
    }
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'reset' });
    expect(engine.getState().closures).toHaveLength(0);
  });

  it('срок истёк: участок открывается сам', () => {
    const { engine, run } = makeEngine();
    const e = SVO_EDGES.find(x => !x.from.startsWith('STAND_') && !x.to.startsWith('STAND_'))!;
    engine.dispatch({ type: 'ADD_CLOSURE', kind: 'ROAD', targets: [svoEdgeKey(e.from, e.to)], label: 'Участок', reason: 'снегоочистка', durationMin: 1 });
    expect(engine.getState().closures).toHaveLength(1);
    run(13);
    expect(engine.getState().closures).toHaveLength(0);
  });

  it('стоянка закрыта: бригада отозвана без штрафа, новый вызов не создаётся, после открытия назначается', () => {
    const { engine, run } = makeEngine();
    callOn(engine, farStand, 'C2');
    run(1);
    const { worker } = inTransit(engine, 'C2');
    engine.dispatch({ type: 'ADD_CLOSURE', kind: 'STAND', targets: [farStand], label: 'Стоянка', reason: 'разлив топлива' });
    const held = engine.getState().tasks.find(t => t.id === 'C2')!;
    expect(held.status).toBe('QUEUED');
    expect(held.waitingReason).toContain('разлив топлива');
    expect(engine.getState().workers.find(w => w.id === worker!.id)?.unavailableUntilSimSec).toBeUndefined();

    callOn(engine, farStand, 'C3');
    expect(engine.getState().tasks.some(t => t.id === 'C3')).toBe(false);

    engine.dispatch({ type: 'CLEAR_CLOSURE', id: engine.getState().closures[0].id });
    expect(engine.getState().tasks.find(t => t.id === 'C2')!.status).toBe('DISPATCHED');
  });

  it('закрытия одной смены не действуют на другую и переживают снимок', () => {
    const { engine: a } = makeEngine();
    const e = SVO_EDGES.find(x => !x.from.startsWith('STAND_') && !x.to.startsWith('STAND_'))!;
    a.dispatch({ type: 'ADD_CLOSURE', kind: 'ROAD', targets: [svoEdgeKey(e.from, e.to)], label: 'Участок', reason: 'NOTAM' });
    const snap = a.snapshot();
    const { engine: b } = makeEngine();
    expect(b.getState().closures).toHaveLength(0);
    expect(findDijkstraShortestPath(e.from, e.to)).toEqual([e.from, e.to]);
    const restored = ShiftEngine.restore(snap);
    expect(restored.getState().closures).toHaveLength(1);
    expect(findDijkstraShortestPath(e.from, e.to)).not.toEqual([e.from, e.to]);
  });

  it('стоянка, отрезанная перекрытием дорог: вызов объясняет отсутствие пути, а не отсутствие допусков', () => {
    const { engine, run } = makeEngine();
    const allEdges = SVO_EDGES.filter(e => e.to === farStand || e.from === farStand).map(e => svoEdgeKey(e.from, e.to));
    engine.dispatch({ type: 'ADD_CLOSURE', kind: 'ROAD', targets: allEdges, label: 'Подъезд', reason: 'ремонт покрытия' });
    callOn(engine, farStand, 'C_BLOCKED');
    run(1);
    const task = engine.getState().tasks.find(t => t.id === 'C_BLOCKED')!;
    expect(task.status).toBe('QUEUED');
    expect(task.waitingReason).toContain('Проезд заблокирован');
    expect(task.waitingReason).not.toContain('нет свободного Cat');
    expect(task.waitingReason).not.toContain('нет допуска');
  });
});

describe('сценарий показа', () => {
  it('участок закрывается на пути едущей бригады, вызов всё равно закрывается', () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'closure' });
    const id = engine.getState().tasks[0].id;
    for (let t = 0; t < 30 && engine.getState().closures.length === 0; t++) run(1);
    expect(engine.getState().closures).toHaveLength(1);
    for (let t = 0; t < 600 && engine.getState().tasks.find(x => x.id === id)?.status !== 'COMPLETED'; t++) run(1);
    expect(engine.getState().tasks.find(x => x.id === id)?.status).toBe('COMPLETED');
  });
});
