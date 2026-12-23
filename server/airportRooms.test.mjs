/**
 * У каждого аэропорта своя смена со своим кодом, возврат — в тот же код;
 * вход не слетает: JWT и одноразовый токен продления.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { hashPassword, verifyToken } from './auth.mjs';
import { openStore } from './store.mjs';
import { createApp } from './app.mjs';
import { ShiftEngine } from '../src/engine/ShiftEngine';
import { airportKeyOf } from '../src/engine/airports';
import { resetWeatherOverrides } from '../src/services/dijkstra';
import { DEFAULT_CUSTOM_CONNECTIONS, DEFAULT_CUSTOM_ELEMENTS } from '../src/constants';

const VKO = { els: DEFAULT_CUSTOM_ELEMENTS, conns: DEFAULT_CUSTOM_CONNECTIONS };
const LED = { els: DEFAULT_CUSTOM_ELEMENTS.map((e, i) => (i === 0 ? { ...e, x: e.x + 4 } : e)), conns: DEFAULT_CUSTOM_CONNECTIONS };
const keyOf = a => airportKeyOf('CUSTOM', a.els, a.conns);

describe('смены по аэропортам и продление входа', () => {
  let app;
  let store;
  let clock = 1_800_000_000_000;
  afterEach(async () => { await app?.close(); app = null; resetWeatherOverrides(); clock = 1_800_000_000_000; });

  const start = async () => {
    store = openStore();
    // Начальник смены: смену создаёт он (диспетчер только подключается по коду и PIN)
    store.putUser('ivanov', hashPassword('password1'), 'SHIFT_LEAD');
    app = createApp({
      store, engineerPin: '4321', secret: 's', openStand: false, now: () => clock, maxRooms: 10,
      // Первый аэропорт в сценарии — Шереметьево: с него начинается переключение между аэропортами.
      createEngine: () => new ShiftEngine({ airfieldMode: 'SVO' }), restoreEngine: s => ShiftEngine.restore(s), airportKeyOf
    });
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    return `http://127.0.0.1:${port}`;
  };
  const post = (base, path, body, token) => fetch(base + path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
  const json = async res => { expect(res.status).toBe(200); return res.json(); };

  /** Клиент перешёл: схема своего аэропорта уходит командой, прежняя смена паркуется после отключения */
  const goTo = async (base, s, airport) => {
    const next = await json(await post(base, '/api/rooms/airport', { key: airport ? keyOf(airport) : 'SVO' }, s.token));
    if (airport && next.airport.how === 'created') {
      app.rooms.get(next.room).host.execute({ role: 'DISPATCHER', login: s.login }, { type: 'SET_AIRFIELD', mode: 'CUSTOM', customElements: airport.els, customConnections: airport.conns });
    }
    app.rooms.sweep();
    return next;
  };

  it('Шереметьево → Внуково → Шереметьево → Пулково → Внуково: у каждого аэропорта свой код, возврат — в тот же', async () => {
    const base = await start();
    const svo = await json(await post(base, '/api/login', { login: 'ivanov', password: 'password1' }));
    const vko = await goTo(base, svo, VKO);
    expect(vko.room).not.toBe(svo.room);
    expect(vko.airport.how).toBe('created');
    // Шереметьево припарковано, пока туда не вернулись
    expect(app.rooms.get(svo.room)).toBeNull();
    expect(store.getRoom(svo.room).closeReason).toBe('parked');

    const back = await goTo(base, vko, null);
    expect(back.room).toBe(svo.room);
    expect(back.airport.how).toBe('reopened');
    const led = await goTo(base, back, LED);
    expect(new Set([svo.room, vko.room, led.room]).size).toBe(3);
    const vko2 = await goTo(base, led, VKO);
    expect(vko2.room).toBe(vko.room);
    expect(airportKeyOf(app.rooms.get(vko2.room).host.engine.getState().airfieldMode, app.rooms.get(vko2.room).host.engine.getState().customElements, [])).toMatch(/^CUSTOM:/);
  });

  it('тот же аэропорт — та же смена; завершённая кнопкой не поднимается', async () => {
    const base = await start();
    const s = await json(await post(base, '/api/login', { login: 'ivanov', password: 'password1' }));
    expect((await goTo(base, s, null)).airport.how).toBe('same');
    const vko = await goTo(base, s, VKO);
    expect((await post(base, '/api/rooms/close', {}, vko.token)).status).toBe(200);
    const again = await json(await post(base, '/api/rooms/airport', { key: keyOf(VKO), hint: vko.room }, s.token));
    expect(again.room).not.toBe(vko.room);
    expect(again.airport.how).toBe('created');
    expect((await post(base, '/api/rooms/airport', { key: 'nope' }, s.token)).status).toBe(400);
  });

  it('JWT: заголовок HS256, токен продления одноразовый и не годится для работы', async () => {
    const base = await start();
    const s = await json(await post(base, '/api/login', { login: 'ivanov', password: 'password1' }));
    expect(JSON.parse(Buffer.from(s.token.split('.')[0], 'base64url').toString())).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(verifyToken(s.refreshToken, 's')).toMatchObject({ typ: 'refresh', sub: 'ivanov', room: s.room });
    // токеном продления нельзя работать
    expect((await fetch(base + '/api/timeline', { headers: { authorization: `Bearer ${s.refreshToken}` } })).status).toBe(401);
    const r = await json(await post(base, '/api/refresh', { refreshToken: s.refreshToken }));
    expect(r).toMatchObject({ role: 'SHIFT_LEAD', login: 'ivanov', room: s.room });
    expect(r.token).not.toBe(s.token);
    // повтор того же токена продления — отказ
    expect((await post(base, '/api/refresh', { refreshToken: s.refreshToken })).status).toBe(401);
  });

  it('смена закрылась сама, пока диспетчер отсутствовал, — продление поднимает её под тем же кодом', async () => {
    const base = await start();
    const s = await json(await post(base, '/api/login', { login: 'ivanov', password: 'password1' }));
    app.rooms.close(s.room, 'idle');
    clock += 3_600_000;
    const r = await json(await post(base, '/api/refresh', { refreshToken: s.refreshToken }));
    expect(r.room).toBe(s.room);
    expect(app.rooms.get(s.room)).not.toBeNull();
    // завершённую кнопкой продление не поднимает
    app.rooms.close(s.room, 'closed_by_desk');
    expect((await post(base, '/api/refresh', { refreshToken: r.refreshToken })).status).toBe(410);
  });

  it('выход отзывает и рабочий токен, и токен продления', async () => {
    const base = await start();
    const s = await json(await post(base, '/api/login', { login: 'ivanov', password: 'password1' }));
    expect((await post(base, '/api/logout', { refreshToken: s.refreshToken }, s.token)).status).toBe(200);
    expect((await post(base, '/api/refresh', { refreshToken: s.refreshToken })).status).toBe(401);
  });
});
