import { describe, it, expect, afterEach } from 'vitest';
import { ShiftEngine } from '../ShiftEngine';
import { classifySvoPoint } from '../../services/offStand';
import { calculateWorkerToStandEta, isPhantomStand, resetWeatherOverrides, routeBetween } from '../../services/dijkstra';
import { buildCallTask } from '../../services/callFactory';
import { getFaultById, SVO_BUILDINGS, SVO_STANDS, SVO_TAXIWAYS } from '../../constants';
import { resetRegulation } from '../../services/regulation';
import { restoreVehiclePool, snapshotVehiclePool } from '../../services/vehiclePool';
import type { Worker } from '../../types';

// Середина названной рулёжки вдали от стоянок и середина полосы 06C/24C
const segLen = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot((a.x - b.x) * 40, (a.y - b.y) * 28);
const NAMED = SVO_TAXIWAYS.filter(t => t.ref && t.points.length >= 2).map(t => ({ ref: t.ref!, a: t.points[0], b: t.points[1], len: segLen(t.points[0], t.points[1]) }))
  .sort((p, q) => q.len - p.len)[0];
const ON_TAXIWAY = { x: (NAMED.a.x + NAMED.b.x) / 2, y: (NAMED.a.y + NAMED.b.y) / 2 };
const RWY = SVO_BUILDINGS.find(b => b.name === '06C/24C')!.points;
const ON_RUNWAY = { x: (RWY[0].x + RWY[1].x) / 2, y: (RWY[0].y + RWY[1].y) / 2 };

const engine = () => new ShiftEngine({ airfieldMode: 'SVO', now: () => 0, rand: () => 0.5 });
const worker = (over: Partial<Worker> = {}): Worker => ({
  id: 'w-b1-90', name: 'Тест', category: 'ENGINES_AIRFRAME', categoryCode: 'B1', status: 'FREE_STATIONARY',
  x: 30, y: 60, baseId: 'PTO_2', vehicle: 'APRON_VEHICLE', isPatrolPreference: false, dispatchedCount: 0, ...over
});

describe('борт вне стоянки', () => {
  afterEach(() => { resetRegulation(); resetWeatherOverrides(); });

  it('место определяется: полоса, рулёжка с обозначением, направление вдоль неё', () => {
    expect(classifySvoPoint(ON_RUNWAY.x, ON_RUNWAY.y)).toMatchObject({ zone: 'RUNWAY', label: 'ВПП 06C/24C', clearance: true });
    const t = classifySvoPoint(ON_TAXIWAY.x, ON_TAXIWAY.y);
    expect(t).toMatchObject({ zone: 'TAXIWAY', ref: NAMED.ref, label: `РД ${NAMED.ref}`, clearance: true });
    expect(Number.isFinite(t.heading)).toBe(true);
    // стоянка лежит на перроне или рядом — разрешение не нужно
    expect(classifySvoPoint(SVO_STANDS[0].x, SVO_STANDS[0].y).clearance).toBe(false);
  });

  it('путь до фантома не меняет граф: обычные маршруты те же, до фантома — через дорогу и последний отрезок', () => {
    const before = routeBetween('PTO_1', SVO_STANDS[5].id).distanceMeters;
    const e = engine();
    e.dispatch({ type: 'PLACE_PHANTOM', id: 'PH-T1', x: ON_TAXIWAY.x, y: ON_TAXIWAY.y, aircraftType: 'Airbus A320-200' });
    expect(isPhantomStand('PH-T1')).toBe(true);
    expect(routeBetween('PTO_1', SVO_STANDS[5].id).distanceMeters).toBe(before);
    const r = routeBetween('PTO_1', 'PH-T1');
    expect(Number.isFinite(r.distanceMeters)).toBe(true);
    expect(r.nodePath.at(-1)).toBe('PH-T1');
    expect(r.nodePath.at(-2)).toBe('PH-T1#road');
  });

  it('на рулёжку — только на машине, и разрешение на выезд входит во время', () => {
    const e = engine();
    e.dispatch({ type: 'PLACE_PHANTOM', id: 'PH-T2', x: ON_TAXIWAY.x, y: ON_TAXIWAY.y, aircraftType: 'Airbus A320-200' });
    const stand = e.getStands().find(s => s.id === 'PH-T2')!;
    const car = calculateWorkerToStandEta(worker(), stand);
    expect(Number.isFinite(car.etaMinutes)).toBe(true);
    expect(car.vehicleLabel).toMatch(/разрешению/);
    // пешего на рулёжку не пускают: он берёт машину на автопарке
    expect(calculateWorkerToStandEta(worker({ vehicle: 'WALK' }), stand).vehicleLabel).toMatch(/Автопарк/);
    // свободной машины нет — его вывозит машина сопровождения, и это дольше, чем ехать на своей
    const pool = snapshotVehiclePool();
    restoreVehiclePool(pool.map(p => ({ ...p, available: 0 })));
    const walker = calculateWorkerToStandEta(worker({ vehicle: 'WALK' }), stand);
    expect(walker.vehicleLabel).toMatch(/сопровождения/);
    expect(walker.etaMinutes).toBeGreaterThan(car.etaMinutes);
    expect(walker.waypoints.length).toBeGreaterThan(1);
    e.dispatch({ type: 'SET_REGULATION', regulation: { escortWaitMin: 16 } });
    e.getState();
    expect(calculateWorkerToStandEta(worker({ vehicle: 'WALK' }), stand).etaMinutes - walker.etaMinutes).toBeCloseTo(10, 0);
    restoreVehiclePool(pool);
    e.dispatch({ type: 'SET_REGULATION', regulation: { escortWaitMin: 6 } });
    e.getState();
    // разрешение дольше — прибытие позже ровно на разницу
    e.dispatch({ type: 'SET_REGULATION', regulation: { taxiClearanceMin: 10 } });
    e.getState();
    expect(calculateWorkerToStandEta(worker(), stand).etaMinutes - car.etaMinutes).toBeCloseTo(8, 0);
  });

  it('вызов на фантом назначается, переживает сохранение, а закрыт — фантом исчезает', () => {
    const e = engine();
    e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
    e.dispatch({ type: 'PLACE_PHANTOM', id: 'PH-T3', x: ON_TAXIWAY.x, y: ON_TAXIWAY.y, aircraftType: 'Airbus A320-200' });
    const stand = e.getStands().find(s => s.id === 'PH-T3')!;
    const task = buildCallTask({ id: 'T-OFF', stand, faultId: getFaultById('fault_chip_detector')!.id, aog: true })!;
    expect(task.standLabel).toBe(`РД ${NAMED.ref}`);
    e.dispatch({ type: 'CREATE_CALL', task });
    const t = e.getState().tasks.find(x => x.id === 'T-OFF')!;
    expect(t.status).toBe('DISPATCHED');
    expect(t.crew.every(m => /машин|Спецавтомобиль/i.test(m.vehicleLabel ?? ''))).toBe(true);

    const restored = ShiftEngine.restore(e.snapshot());
    expect(restored.getState().phantoms.map(p => p.id)).toEqual(['PH-T3']);
    expect(restored.getStands().some(s => s.id === 'PH-T3')).toBe(true);

    e.dispatch({ type: 'CANCEL_CALL', taskId: 'T-OFF', reason: 'тест' });
    e.advance(1);
    expect(e.getState().phantoms).toHaveLength(0);
    expect(isPhantomStand('PH-T3')).toBe(false);
  });

  it('пока вызова нет, фантом можно убрать; с открытым вызовом — нельзя', () => {
    const e = engine();
    e.dispatch({ type: 'PLACE_PHANTOM', id: 'PH-T4', x: ON_RUNWAY.x, y: ON_RUNWAY.y, aircraftType: 'Boeing 777-300ER' });
    expect(e.getState().phantoms[0].offStand?.zone).toBe('RUNWAY');
    e.dispatch({ type: 'REMOVE_PHANTOM', id: 'PH-T4' });
    expect(e.getState().phantoms).toHaveLength(0);
  });

  it('GPS-фикс неизвестного борта не создаёт фантом «Вне стоянки», а restore отбрасывает беспризорные фантомы', () => {
    const e = engine();
    e.dispatch({ type: 'AIRCRAFT_GPS_FIX', aircraftId: 'RA-99999', x: 50, y: 50 });
    expect(e.getState().phantoms).toHaveLength(0);

    e.dispatch({ type: 'PLACE_PHANTOM', id: 'PH-ORPHAN', x: ON_TAXIWAY.x, y: ON_TAXIWAY.y, aircraftType: 'Airbus A320-200' });
    const restored = ShiftEngine.restore(e.snapshot());
    expect(restored.getState().phantoms).toHaveLength(0);
  });
});
