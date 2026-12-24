import { describe, it, expect, afterEach } from 'vitest';
import { openStore } from './store.mjs';
import { createApp } from './app.mjs';
import { ShiftEngine } from './build/engine.mjs';

// Точка в центре карты Шереметьево (x=50, y=50) и её край для проверки скачков
const CENTER = { lat: 55.97295331613274, lon: 37.41730404422379 };
const FAR = { lat: 55.97895086728722, lon: 37.38799300849562 };

describe('Контракт POST /api/v1/track на Шереметьево', () => {
  let app;
  afterEach(async () => {
    if (app) await app.close();
    app = null;
  });

  const start = async () => {
    const store = openStore();
    app = createApp({
      store,
      engineerPin: '4321',
      secret: 'test-secret',
      openStand: true,
      createEngine: () => new ShiftEngine({ airfieldMode: 'SVO' }),
      restoreEngine: s => ShiftEngine.restore(s)
    });
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    return { base: `http://127.0.0.1:${port}` };
  };

  it('принимает одиночную точку инженера и возвращает точный контракт', async () => {
    const { base } = await start();
    const reqBody = {
      obj: 'e-01',
      lat: CENTER.lat,
      lon: CENTER.lon,
      t: '2026-12-03T09:14:20.123Z',
      acc: 5,
      spd: 0
    };

    const res = await fetch(`${base}/api/v1/track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(reqBody)
    });

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({
      accepted: true,
      applied: true,
      obj: 'e-01',
      t: '2026-12-03T09:14:20.123Z'
    });
  });

  it('принимает пакет точек и возвращает массив результатов в том же порядке', async () => {
    const { base } = await start();
    const batch = {
      points: [
        { obj: 'e-01', lat: CENTER.lat, lon: CENTER.lon, t: '2026-12-03T09:14:20.123Z' },
        { obj: 'v-01', lat: CENTER.lat + 0.0001, lon: CENTER.lon + 0.0001, t: '2026-12-03T09:14:21.123Z' }
      ]
    };

    const res = await fetch(`${base}/api/v1/track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(batch)
    });

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(Array.isArray(data)).toBe(true);
    expect(data.length).toBe(2);
    expect(data[0].obj).toBe('e-01');
    expect(data[0].accepted).toBe(true);
    expect(data[1].obj).toBe('v-01');
    expect(data[1].accepted).toBe(true);
  });

  it('отклоняет некорректные координаты кодом 400', async () => {
    const { base } = await start();
    const badReq = { obj: 'e-01', lat: 'invalid', lon: CENTER.lon };
    const res = await fetch(`${base}/api/v1/track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(badReq)
    });
    expect(res.status).toBe(400);
  });

  it('для неизвестного объекта возвращает applied: false с кодом 200', async () => {
    const { base } = await start();
    const unknownAgent = { obj: 'alien-99', lat: CENTER.lat, lon: CENTER.lon };
    const res = await fetch(`${base}/api/v1/track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(unknownAgent)
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.accepted).toBe(true);
    expect(data.applied).toBe(false);
    expect(data.obj).toBe('alien-99');
  });

  it('отклоняет выбросы точности GPS (acc > 50 m)', async () => {
    const { base } = await start();
    const outlierReq = {
      obj: 'e-01',
      lat: CENTER.lat,
      lon: CENTER.lon,
      t: '2026-12-03T09:14:20.123Z',
      acc: 75
    };
    const res = await fetch(`${base}/api/v1/track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(outlierReq)
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.accepted).toBe(true);
    expect(data.applied).toBe(false);
  });

  it('отклоняет невозможные скачки координат инженера (speed > 25 m/s)', async () => {
    const { base } = await start();
    // Первая точка в 09:14:20
    await fetch(`${base}/api/v1/track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ obj: 'e-01', lat: CENTER.lat, lon: CENTER.lon, t: '2026-12-03T09:14:20.000Z', acc: 5 })
    });

    // Вторая точка через 1 секунду на противоположном конце поля (~500м, speed ~500 m/s >> 25 m/s)
    const res = await fetch(`${base}/api/v1/track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ obj: 'e-01', lat: FAR.lat, lon: FAR.lon, t: '2026-12-03T09:14:21.000Z', acc: 5 })
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.accepted).toBe(true);
    expect(data.applied).toBe(false);
  });

  it('корректно резолвит альтернативные алиасы объектов (engineer-1, worker-1, courier-1)', async () => {
    const { base } = await start();
    const batch = {
      points: [
        { obj: 'engineer-1', lat: CENTER.lat, lon: CENTER.lon, t: '2026-12-03T09:14:20.123Z' },
        { obj: 'worker-1', lat: CENTER.lat, lon: CENTER.lon, t: '2026-12-03T09:14:20.124Z' },
        { obj: 'courier-1', lat: CENTER.lat, lon: CENTER.lon, t: '2026-12-03T09:14:20.125Z' }
      ]
    };

    const res = await fetch(`${base}/api/v1/track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(batch)
    });

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.every(p => p.accepted && p.applied)).toBe(true);
  });

  it('движок Шереметьево детектирует попадание в зону стоянки', () => {
    const engine = new ShiftEngine({ airfieldMode: 'SVO' });
    const stand = engine.getStands()[0];
    const atStand = engine.mapToGeo(stand.x, stand.y);

    const inside = engine.isInStandZone(stand.id, atStand);
    expect(inside).toBe(true);

    const outside = engine.isInStandZone(stand.id, { lat: CENTER.lat, lon: CENTER.lon });
    expect(outside).toBe(false);
  });

  it('поддерживает CORS и OPTIONS 204 для itsim.geolaba.net', async () => {
    const { base } = await start();

    const optRes = await fetch(`${base}/api/v1/track`, {
      method: 'OPTIONS',
      headers: {
        'Origin': 'https://itsim.geolaba.net',
        'Access-Control-Request-Method': 'POST'
      }
    });
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(optRes.headers.get('access-control-allow-methods')).toContain('POST');

    const postRes = await fetch(`${base}/api/v1/track`, {
      method: 'POST',
      headers: {
        'Origin': 'https://itsim.geolaba.net',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        obj: 'w-b1-01',
        lat: CENTER.lat,
        lon: CENTER.lon,
        t: '2026-12-03T09:14:20.123Z'
      })
    });
    expect(postRes.status).toBe(200);
    expect(postRes.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('принимает точки для инженеров и спецтехники смены Шереметьево', async () => {
    const { base } = await start();
    const probe = new ShiftEngine({ airfieldMode: 'SVO' }).getState();
    const agents = [
      ...probe.workers.slice(0, 7).map(w => w.id),
      ...probe.couriers.map(c => c.id)
    ];

    for (const obj of agents) {
      const res = await fetch(`${base}/api/v1/track`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          obj,
          lat: CENTER.lat,
          lon: CENTER.lon,
          t: '2026-12-03T09:14:20.123Z'
        })
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.accepted).toBe(true);
      expect(data.applied).toBe(true);
    }
  });

  it('управляет паузой движения агента (п. 3.1 ТЗ)', () => {
    const engine = new ShiftEngine({ airfieldMode: 'SVO' });
    const worker = engine.getState().workers[0];
    expect(worker).toBeDefined();

    engine.dispatch({
      type: 'TOGGLE_WORKER_MOVEMENT_PAUSE',
      workerId: worker.id,
      paused: true
    });
    expect(engine.getState().workers.find(x => x.id === worker.id)?.movementPaused).toBe(true);

    engine.dispatch({
      type: 'TOGGLE_WORKER_MOVEMENT_PAUSE',
      workerId: worker.id,
      paused: false
    });
    expect(engine.getState().workers.find(x => x.id === worker.id)?.movementPaused).toBe(false);
  });

  it('управляет таймером заявки и досрочным завершением (п. 3.2 ТЗ)', () => {
    const engine = new ShiftEngine({ airfieldMode: 'SVO' });
    const state = engine.getState();
    const task = {
      id: 'TASK-TEST-TIMER',
      flightNumber: 'SU-100',
      aircraftReg: 'RA-73101',
      standLabel: '101',
      status: 'WORKING',
      category: 'B1',
      crew: [],
      elapsedWorkSec: 100,
      targetWorkSec: 600,
      createdAtSimSec: state.simClockSec
    };
    engine.tasks = [task, ...engine.tasks];

    engine.dispatch({ type: 'ADJUST_TASK_TIMER', taskId: 'TASK-TEST-TIMER', deltaSec: 300 });
    expect(engine.getState().tasks.find(x => x.id === 'TASK-TEST-TIMER')?.elapsedWorkSec).toBe(400);

    engine.dispatch({ type: 'ADJUST_TASK_TIMER', taskId: 'TASK-TEST-TIMER', deltaSec: -300 });
    expect(engine.getState().tasks.find(x => x.id === 'TASK-TEST-TIMER')?.elapsedWorkSec).toBe(100);

    engine.dispatch({ type: 'ADJUST_TASK_TIMER', taskId: 'TASK-TEST-TIMER', setRemainingSec: 0 });
    expect(engine.getState().tasks.find(x => x.id === 'TASK-TEST-TIMER')?.status).toBe('AWAITING_CLOSE');
  });

  it('поддерживает принудительный спецтранспорт (п. 3.3 ТЗ)', () => {
    const engine = new ShiftEngine({ airfieldMode: 'SVO' });
    const worker = engine.getState().workers[0];

    engine.dispatch({ type: 'UPDATE_WORKER', workerId: worker.id, updates: { vehicle: 'APRON_VEHICLE' } });
    expect(engine.getState().workers.find(x => x.id === worker.id)?.vehicle).toBe('APRON_VEHICLE');

    engine.dispatch({ type: 'SET_REGULATION', regulation: { forceVehicle: true } });
    expect(engine.getState().regulation.forceVehicle).toBe(true);
  });
});
