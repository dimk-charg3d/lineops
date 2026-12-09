/**
 * Межтерминальный переход (МТК) как в Шереметьево и ограничения отдельно для пеших и транспорта.
 * В тоннеле МТК — пассажирский поезд (2010 м, 13 м/с, интервал 4 мин), машинной дороги нет:
 * пеший переезжает поездом, машина остаётся у портала своей стороны.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShiftEngine } from '../ShiftEngine';
import { buildCallTask } from '../../services/callFactory';
import {
  calculateWorkerToStandEta, isMtkRunning, mtkTrainMinutes, mtkTunnelKeys, resetWeatherOverrides, routeBetween,
  setSvoClosedEdges, setSvoClosedEdgesByMode, svoDriverHomeWaypoints, svoEdgeKey, vertexCoord, findDijkstraShortestPath
} from '../../services/dijkstra';
import { SVO_FACILITIES, SVO_STANDS } from '../../constants/index';
import type { Stand, Worker } from '../../types/index';

const mulberry = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const pto1 = SVO_FACILITIES.find(f => f.id === 'PTO_1')!;
const pto2 = SVO_FACILITIES.find(f => f.id === 'PTO_2')!;
const N = vertexCoord('WAY_TUNNEL_N')!;
const S = vertexCoord('WAY_TUNNEL_S')!;
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) < 0.05;
// Южная стоянка, до которой с севера пешком можно только поездом МТК
const southStand: Stand = SVO_STANDS.reduce((a, s) => (Math.hypot(s.x - pto2.x, s.y - pto2.y) < Math.hypot(a.x - pto2.x, a.y - pto2.y) ? s : a));
const worker = (over: Partial<Worker> = {}): Worker => ({
  id: 'W', name: 'W', category: 'ENGINES_AIRFRAME', categoryCode: 'B1', status: 'FREE_STATIONARY',
  baseId: 'PTO_1', x: pto1.x, y: pto1.y, vehicle: 'WALK', ...over
} as Worker);

beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(7)); setSvoClosedEdges([]); });
afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); setSvoClosedEdges([]); });

describe('МТК: поезд для людей, машины на своей стороне', () => {
  it('поездка поездом — половина интервала ожидания и 2010 м на 13 м/с', () => {
    expect(mtkTrainMinutes()).toBeCloseTo(2 + 2010 / 13 / 60, 5);
    expect(isMtkRunning()).toBe(true);
  });

  it('пешком с севера на юг — поездом МТК, а не 2 км пешком по тоннелю', () => {
    const r = routeBetween('PTO_1', southStand.id, 'WALK');
    expect(r.hasTunnel).toBe(true);
    const m = calculateWorkerToStandEta(worker(), southStand);
    expect(Number.isFinite(m.etaMinutes)).toBe(true);
    // Пешком по 2 км тоннеля одна только эта часть заняла бы ~26 мин
    expect(m.etaMinutes).toBeLessThan(r.distanceMeters / 75);
    expect(m.vehicleLabel).toMatch(/МТК/);
  });

  it('на машине в тоннель не въехать: между севером и югом проезда нет', () => {
    expect(routeBetween('PTO_1', southStand.id, 'VEHICLE').distanceMeters).toBe(Infinity);
    expect(routeBetween('PTO_1', 'PTO_2', 'WALK').distanceMeters).toBeLessThan(Infinity);
  });

  it('водитель едет до портала, машина остаётся там, дальше поездом', () => {
    const m = calculateWorkerToStandEta(worker({ vehicle: 'APRON_VEHICLE' }), southStand);
    expect(Number.isFinite(m.etaMinutes)).toBe(true);
    expect(m.leavesCarAtMtk).toBe('WAY_TUNNEL_N');
    expect(m.vehicleLabel).toMatch(/до МТК/);
    // Путь проходит через оба портала: по тоннелю — поездом
    const pts = m.waypoints;
    const iN = pts.findIndex(p => near(p, N));
    const iS = pts.findIndex(p => near(p, S));
    expect(iN).toBeGreaterThan(-1);
    expect(iS).toBe(iN + 1);
  });

  it('домой к машине у портала: пешком до МТК, поездом и дальше за рулём', () => {
    const pts = svoDriverHomeWaypoints({ x: southStand.x, y: southStand.y }, 'PTO_1');
    const iS = pts.findIndex(p => near(p, S));
    const iN = pts.findIndex(p => near(p, N));
    expect(iS).toBeGreaterThan(-1);
    expect(iN).toBe(iS + 1);
    expect(near(pts[pts.length - 1], pto1)).toBe(true);
  });

  it('поезд МТК остановлен: север и юг разрезаны и для пеших', () => {
    setSvoClosedEdgesByMode(mtkTunnelKeys(), []);
    expect(isMtkRunning()).toBe(false);
    expect(routeBetween('PTO_1', southStand.id, 'WALK').distanceMeters).toBe(Infinity);
    expect(calculateWorkerToStandEta(worker(), southStand).etaMinutes).toBe(Infinity);
    expect(calculateWorkerToStandEta(worker({ vehicle: 'APRON_VEHICLE' }), southStand).etaMinutes).toBe(Infinity);
    setSvoClosedEdgesByMode([], []);
    expect(isMtkRunning()).toBe(true);
  });
});

describe('ограничения отдельно для пеших и для транспорта', () => {
  const from = 'PTO_1';
  // Самая дальняя стоянка, до которой с ПТО-1 можно доехать (на своей, северной стороне)
  const stand = SVO_STANDS
    .filter(s => Number.isFinite(routeBetween(from, s.id, 'VEHICLE').distanceMeters))
    .reduce((a, s) => (routeBetween(from, s.id, 'VEHICLE').distanceMeters > routeBetween(from, a.id, 'VEHICLE').distanceMeters ? s : a));
  const keyOnPath = () => {
    const path = findDijkstraShortestPath(from, stand.id);
    expect(path.length).toBeGreaterThan(3);
    const mid = Math.floor(path.length / 2);
    return svoEdgeKey(path[mid], path[mid + 1]);
  };

  it('закрыто только для транспорта: машины в объезд, пешие идут как шли', () => {
    const key = keyOnPath();
    const walkBefore = routeBetween(from, stand.id, 'WALK').distanceMeters;
    const driveBefore = routeBetween(from, stand.id, 'VEHICLE').distanceMeters;
    setSvoClosedEdgesByMode([], [key]);
    expect(routeBetween(from, stand.id, 'WALK').distanceMeters).toBe(walkBefore);
    expect(routeBetween(from, stand.id, 'VEHICLE').distanceMeters).toBeGreaterThan(driveBefore);
  });

  it('закрыто только для пеших: пешие в объезд, машины едут как ехали', () => {
    const key = keyOnPath();
    const walkBefore = routeBetween(from, stand.id, 'WALK').distanceMeters;
    const driveBefore = routeBetween(from, stand.id, 'VEHICLE').distanceMeters;
    setSvoClosedEdgesByMode([key], []);
    expect(routeBetween(from, stand.id, 'VEHICLE').distanceMeters).toBe(driveBefore);
    expect(routeBetween(from, stand.id, 'WALK').distanceMeters).toBeGreaterThan(walkBefore);
  });
});

describe('ограничение на живой смене не перезапускает смену', () => {
  const makeEngine = () => {
    let clock = 1_760_000_000_000;
    const engine = new ShiftEngine({ now: () => clock, rand: mulberry(42), simSpeed: 5, airfieldMode: 'SVO' });
    engine.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
    const run = (realSec: number) => { for (let t = 0; t < realSec; t += 0.5) { clock += 500; engine.advance(0.5); } };
    return { engine, run };
  };

  it('те же люди, те же вызовы, часы идут дальше; закрытие помнит, для кого оно', () => {
    const { engine, run } = makeEngine();
    const stand = engine.getStands().find(s => s.id === southStand.id)!;
    const task = buildCallTask({ id: 'T-MTK', stand, defectId: 'ATA32' } as never)!;
    engine.dispatch({ type: 'CREATE_CALL', task });
    run(5);
    const before = engine.getState();
    const ids = before.workers.map(w => w.id).join(',');
    const clock = before.simClockSec;
    const path = findDijkstraShortestPath('PTO_2', southStand.id);
    const key = svoEdgeKey(path[1], path[2]);
    engine.dispatch({ type: 'ADD_CLOSURE', kind: 'ROAD', targets: [key], label: 'Участок', reason: 'ремонт покрытия', durationMin: 30, for: 'VEHICLE' });
    const after = engine.getState();
    expect(after.airfieldMode).toBe('SVO');
    expect(after.workers.map(w => w.id).join(',')).toBe(ids);
    expect(after.tasks.some(t => t.id === 'T-MTK')).toBe(true);
    expect(after.simClockSec).toBeGreaterThanOrEqual(clock);
    expect(after.closures).toHaveLength(1);
    expect(after.closures[0].for).toBe('VEHICLE');
    // То же место для пеших — отдельное ограничение; повторно для транспорта не закрывается
    engine.dispatch({ type: 'ADD_CLOSURE', kind: 'ROAD', targets: [key], label: 'Участок', reason: 'ремонт покрытия', for: 'WALK' });
    engine.dispatch({ type: 'ADD_CLOSURE', kind: 'ROAD', targets: [key], label: 'Участок', reason: 'ремонт покрытия', for: 'VEHICLE' });
    expect(engine.getState().closures.map(c => c.for)).toEqual(['VEHICLE', 'WALK']);
  });

  it('водитель с севера на юге: машина ждёт у северного портала, вернулся на север — снова за рулём', () => {
    const { engine, run } = makeEngine();
    const stand = engine.getStands().find(s => s.id === southStand.id)!;
    const task = buildCallTask({ id: 'T-CAR', stand, defectId: 'ATA32' } as never)!;
    engine.dispatch({ type: 'CREATE_CALL', task });
    // Усилить бригаду водителем с севера
    const driver = engine.getState().workers.find(w => w.baseId === 'PTO_1' && !w.borrowedVehicleFrom && (w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING'))!;
    expect(driver).toBeTruthy();
    // У него своя служебная машина
    engine.dispatch({ type: 'UPDATE_WORKER', workerId: driver.id, updates: { vehicle: 'APRON_VEHICLE' } });
    engine.dispatch({ type: 'MANUAL_ASSIGN', taskId: 'T-CAR', workerId: driver.id } as never);
    const assigned = engine.getState().workers.find(w => w.id === driver.id)!;
    expect(assigned.currentTaskId).toBe('T-CAR');
    expect(assigned.carAtMtk).toBe('WAY_TUNNEL_N');
    // Отработал и свободен: на юге машина по-прежнему у портала, на севере — снова с ним
    for (let k = 0; k < 600; k++) {
      run(5);
      const w = engine.getState().workers.find(x => x.id === driver.id)!;
      if (w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING') {
        const north = Number.isFinite(routeBetween('PTO_1', 'PTO_1', 'VEHICLE').distanceMeters)
          && Math.hypot(w.x - pto1.x, w.y - pto1.y) < Math.hypot(w.x - pto2.x, w.y - pto2.y);
        if (north) expect(w.carAtMtk).toBeUndefined();
        else expect(w.carAtMtk).toBe('WAY_TUNNEL_N');
        return;
      }
    }
    throw new Error('водитель так и не освободился');
  }, 120_000);
});
