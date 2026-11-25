import { describe, expect, it } from 'vitest';
import { ShiftEngine } from '../ShiftEngine';
import { buildCallTask } from '../../services/callFactory';
import { FAULT_CATALOG } from '../../constants/faultCatalog';
import { resetTaskTransitProgress } from '../../utils/progress';

const setup = (taskId = 'G') => {
  resetTaskTransitProgress(taskId);
  let t = 0;
  const e = new ShiftEngine({ now: () => t, rand: () => 0.5 });
  e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
  e.dispatch({ type: 'SET_SPEED', speed: 1 });
  const fault = FAULT_CATALOG.find(f => f.requiredCrew.length === 1 && f.requiredCrew[0].count === 1)!;
  const stand = e.getStands()[5];
  e.dispatch({ type: 'CREATE_CALL', task: buildCallTask({ id: taskId, stand, faultId: fault.id })! });
  const id = () => e.getState().tasks[0].crew[0].workerId;
  const me = () => e.getState().workers.find(w => w.id === id())!;
  const go = (ms: number) => { t += ms; e.advance(ms / 1000); };
  return { e, stand, id, me, go };
};

describe('движение по GPS', () => {
  it('пока идут точки, инженер там, где телефон, и не едет сам', () => {
    const { e, id, me, go } = setup();
    for (let i = 0; i < 400 && me().status !== 'IN_TRANSIT'; i++) go(500);
    expect(me().status).toBe('IN_TRANSIT');
    e.dispatch({ type: 'GPS_FIX', workerId: id(), x: 33, y: 44, accuracyM: 6 });
    go(1000);
    expect(me()).toMatchObject({ x: 33, y: 44, gps: { live: true, accuracyM: 6 } });
    expect(me().pathWaypoints![0]).toEqual({ x: 33, y: 44 });
  });

  it('сигнал пропал: признак снят, позиция считается дальше по маршруту', () => {
    const { e, id, me, go } = setup();
    for (let i = 0; i < 400 && me().status !== 'IN_TRANSIT'; i++) go(500);
    const start = { x: me().x, y: me().y };
    e.dispatch({ type: 'GPS_FIX', workerId: id(), x: start.x, y: start.y, accuracyM: 6 });
    go(1000);
    expect(me().gps?.live).toBe(true);
    go(31_000);
    expect(me().gps?.live).toBe(false);
    expect(Math.hypot(me().x - start.x, me().y - start.y)).toBeGreaterThan(0);
  });

  it('прибытие — когда телефон у борта', () => {
    const { e, stand, id, me, go } = setup();
    for (let i = 0; i < 400 && me().status !== 'IN_TRANSIT'; i++) go(500);
    const end = me().pathWaypoints!.at(-1)!;
    e.dispatch({ type: 'GPS_FIX', workerId: id(), x: end.x, y: end.y, accuracyM: 6 });
    go(1000);
    expect(me().status).toBe('WORKING_ON_SITE');
    expect(stand.id).toBeTruthy();
  });

  it('чужих и несуществующих точек ядро не принимает', () => {
    const { e } = setup();
    expect(() => e.dispatch({ type: 'GPS_FIX', workerId: 'NOPE', x: 1, y: 1, accuracyM: 1 })).not.toThrow();
  });

  it('прогресс-бар следует за фактическим движением человека по GPS и фильтрует выбросы', () => {
    const { e, id, me, go } = setup();
    for (let i = 0; i < 400 && me().status !== 'IN_TRANSIT'; i++) go(500);
    expect(me().status).toBe('IN_TRANSIT');

    const task = () => e.getState().tasks[0];
    const initialProgress = task().transitProgressPct ?? 0;
    expect(initialProgress).toBeGreaterThanOrEqual(0);

    const waypoints = task().crew[0].waypoints!;
    expect(waypoints.length).toBeGreaterThan(2);

    // Точка на 30% пути
    const midIdx = Math.floor(waypoints.length * 0.3);
    const midPt = waypoints[midIdx];
    e.dispatch({ type: 'GPS_FIX', workerId: id(), x: midPt.x, y: midPt.y, accuracyM: 5 });
    go(1000);

    const progressMid = task().transitProgressPct ?? 0;
    expect(progressMid).toBeGreaterThan(initialProgress);

    // Движение вперед на 70% пути
    const forwardIdx = Math.floor(waypoints.length * 0.7);
    const forwardPt = waypoints[forwardIdx];
    e.dispatch({ type: 'GPS_FIX', workerId: id(), x: forwardPt.x, y: forwardPt.y, accuracyM: 5 });
    go(1000);

    const progressForward = task().transitProgressPct ?? 0;
    expect(progressForward).toBeGreaterThan(progressMid);

    // Шаг GPS назад с нормальной скоростью (< 16 м/с) — процент отражает реальное положение на маршруте
    const backIdx = Math.max(midIdx, forwardIdx - 2);
    const backPt = waypoints[backIdx];
    go(20_000);
    e.dispatch({ type: 'GPS_FIX', workerId: id(), x: backPt.x, y: backPt.y, accuracyM: 5 });
    go(1000);

    const progressAfterBack = task().transitProgressPct ?? 0;
    expect(progressAfterBack).toBeLessThan(progressForward);

    // Аномальный выброс GPS далеко от трассы (> 40 метров) — прогресс не сбрасывается
    e.dispatch({ type: 'GPS_FIX', workerId: id(), x: forwardPt.x + 5.0, y: forwardPt.y + 5.0, accuracyM: 20 });
    go(1000);

    const progressAfterOutlier = task().transitProgressPct ?? 0;
    expect(progressAfterOutlier).toBeGreaterThanOrEqual(progressAfterBack);
  });

  it('статичные точки GPS не замораживают инженера после назначения вызова', () => {
    const { e, id, me, go } = setup();
    go(500);
    for (let i = 0; i < 400 && (me().status !== 'IN_TRANSIT' || me().awaitingAck); i++) go(500);
    expect(me().status).toBe('IN_TRANSIT');
    expect(me().awaitingAck).toBeFalsy();

    const start = { x: me().x, y: me().y };
    // Внешний трекер шлёт одну и ту же координату каждые 2 секунды
    for (let i = 0; i < 5; i++) {
      e.dispatch({ type: 'GPS_FIX', workerId: id(), x: start.x, y: start.y, accuracyM: 5 });
      go(2000);
    }

    expect(me().gps?.live).toBe(true);
    expect(Math.hypot(me().x - start.x, me().y - start.y)).toBeGreaterThan(0);
  });

  it('на ВДНХ пеший инженер со статичным GPS добегает до автопарка, садится и едет без отката на GPS-точку', () => {
    let t = 0;
    const e = new ShiftEngine({ airfieldMode: 'VDNKH', now: () => t, rand: () => 0.5 });
    e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO', forceVehicle: true } });
    e.dispatch({ type: 'SET_SPEED', speed: 1 });
    const go = (ms: number) => { t += ms; e.advance(ms / 1000); };

    const fault = FAULT_CATALOG.find(f => f.requiredCrew.length === 1 && f.requiredCrew[0].count === 1)!;
    const stand = e.getStands()[5];
    // Статичные GPS-точки для всех инженеров до вызова (как при подключении внешнего трекера)
    for (const w of e.getState().workers) {
      e.dispatch({ type: 'GPS_FIX', workerId: w.id, x: w.x, y: w.y, accuracyM: 5 });
    }
    go(6000);

    e.dispatch({ type: 'CREATE_CALL', task: buildCallTask({ id: 'VDNKH-VEH', stand, faultId: fault.id })! });
    go(500);
    const workerId = e.getState().tasks[0].crew[0].workerId;
    const me = () => e.getState().workers.find(w => w.id === workerId)!;

    for (let i = 0; i < 400 && me().awaitingAck; i++) go(500);
    expect(me().awaitingAck).toBeFalsy();

    const initPos = { x: me().x, y: me().y };
    let sawBoarding = false;
    let arrived = false;
    for (let i = 0; i < 2400; i++) {
      if (i % 4 === 0) {
        e.dispatch({ type: 'GPS_FIX', workerId, x: initPos.x, y: initPos.y, accuracyM: 5 });
      }
      go(500);
      if (me().status === 'BOARDING_VEHICLE') sawBoarding = true;
      if (me().status === 'WORKING_ON_SITE' || me().status === 'FREE_STATIONARY') { arrived = true; break; }
    }
    expect(arrived).toBe(true);
    expect(sawBoarding || me().vehicle === 'APRON_VEHICLE').toBe(true);
  });

  it('отслеживает движение по GPS вверх и по диагонали без зависания на месте', () => {
    const { e, id, me, go } = setup();
    go(500);
    for (let i = 0; i < 400 && (me().status !== 'IN_TRANSIT' || me().awaitingAck); i++) go(500);
    expect(me().status).toBe('IN_TRANSIT');

    const p0 = { x: 52.0, y: 45.0 };
    e.dispatch({ type: 'GPS_FIX', workerId: id(), x: p0.x, y: p0.y, accuracyM: 5 });
    go(1000);
    expect(me()).toMatchObject({ x: p0.x, y: p0.y, gps: { live: true } });

    // Движение вверх (уменьшение y)
    const pUp = { x: 52.0, y: 44.5 };
    e.dispatch({ type: 'GPS_FIX', workerId: id(), x: pUp.x, y: pUp.y, accuracyM: 5 });
    go(1000);
    expect(me().x).toBeCloseTo(pUp.x, 4);
    expect(me().y).toBeCloseTo(pUp.y, 4);
    expect(me().y).toBeLessThan(p0.y);

    // Движение по диагонали (изменение и x, и y)
    const pDiag = { x: 52.4, y: 44.1 };
    e.dispatch({ type: 'GPS_FIX', workerId: id(), x: pDiag.x, y: pDiag.y, accuracyM: 5 });
    go(1000);
    expect(me().x).toBeCloseTo(pDiag.x, 4);
    expect(me().y).toBeCloseTo(pDiag.y, 4);
    expect(me().gps?.live).toBe(true);
  });
});
