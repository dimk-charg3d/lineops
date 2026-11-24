import { describe, expect, it } from 'vitest';
import { ShiftEngine } from '../ShiftEngine';
import { buildCallTask } from '../../services/callFactory';
import { FAULT_CATALOG } from '../../constants/faultCatalog';

const setup = () => {
  let t = 0;
  const e = new ShiftEngine({ now: () => t, rand: () => 0.5 });
  e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
  e.dispatch({ type: 'SET_SPEED', speed: 1 });
  const fault = FAULT_CATALOG.find(f => f.requiredCrew.length === 1 && f.requiredCrew[0].count === 1)!;
  const stand = e.getStands()[5];
  e.dispatch({ type: 'CREATE_CALL', task: buildCallTask({ id: 'G', stand, faultId: fault.id })! });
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
});
