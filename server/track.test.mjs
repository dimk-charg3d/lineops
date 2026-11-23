import { describe, it, expect, afterEach } from 'vitest';
import { openStore } from './store.mjs';
import { createApp } from './app.mjs';
import { ShiftEngine } from './build/engine.mjs';
import { VDNKH_SERVICE_ZONES } from './build/engine.mjs';

describe('Контракт ИТ-2026: POST /api/v1/track и полигон ВДНХ', () => {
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
      createEngine: () => new ShiftEngine({ airfieldMode: 'VDNKH' }),
      restoreEngine: s => ShiftEngine.restore(s)
    });
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    return { base: `http://127.0.0.1:${port}` };
  };

  it('принимает одиночную точку инженера и возвращает точный контракт', async () => {
    const { base } = await start();
    const reqBody = {
      obj: 'e-01',
      lat: 55.8312,
      lon: 37.6359,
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
        { obj: 'e-01', lat: 55.8312, lon: 37.6359, t: '2026-12-03T09:14:20.123Z' },
        { obj: 'v-01', lat: 55.8314, lon: 37.6361, t: '2026-12-03T09:14:21.123Z' }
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
    const badReq = { obj: 'e-01', lat: 'invalid', lon: 37.6359 };
    const res = await fetch(`${base}/api/v1/track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(badReq)
    });
    expect(res.status).toBe(400);
  });

  it('для неизвестного объекта возвращает applied: false с кодом 200', async () => {
    const { base } = await start();
    const unknownAgent = { obj: 'alien-99', lat: 55.8312, lon: 37.6359 };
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
      lat: 55.8312,
      lon: 37.6359,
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
      body: JSON.stringify({ obj: 'e-01', lat: 55.8312, lon: 37.6359, t: '2026-12-03T09:14:20.000Z', acc: 5 })
    });

    // Вторая точка через 1 секунду на противоположном конце поля (~500м, speed ~500 m/s >> 25 m/s)
    const res = await fetch(`${base}/api/v1/track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ obj: 'e-01', lat: 55.8380, lon: 37.6450, t: '2026-12-03T09:14:21.000Z', acc: 5 })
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
        { obj: 'engineer-1', lat: 55.8312, lon: 37.6359, t: '2026-12-03T09:14:20.123Z' },
        { obj: 'worker-1', lat: 55.8312, lon: 37.6359, t: '2026-12-03T09:14:20.124Z' },
        { obj: 'courier-1', lat: 55.8314, lon: 37.6361, t: '2026-12-03T09:14:20.125Z' }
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

  it('движок ВДНХ детектирует попадание в зону стоянки МС-01', () => {
    const engine = new ShiftEngine({ airfieldMode: 'VDNKH' });
    const ms1 = VDNKH_SERVICE_ZONES[0];
    expect(ms1.code).toBe('MS-01');

    // Точка прямо внутри зоны МС-01 (из примера ТЗ: 55.8312, 37.6359)
    const inside = engine.isInStandZone('MS-01', { lat: 55.83129, lon: 37.635842 });
    expect(inside).toBe(true);

    // Точка вдали от стоянки
    const outside = engine.isInStandZone('MS-01', { lat: 55.84000, lon: 37.65000 });
    expect(outside).toBe(false);
  });
});
