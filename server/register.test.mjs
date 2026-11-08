/**
 * Регистрация: свои учётные записи диспетчера, свои смены и архив.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { hashPassword } from './auth.mjs';
import { openStore } from './store.mjs';
import { createApp } from './app.mjs';
import { ShiftEngine } from '../src/engine/ShiftEngine';
import { resetWeatherOverrides } from '../src/services/dijkstra';

describe('регистрация пользователей', () => {
  let app;
  let store;
  afterEach(async () => { await app?.close(); app = null; resetWeatherOverrides(); });

  const start = async (opts = {}) => {
    store = openStore();
    store.putUser('dispatcher', hashPassword('pw'), 'DISPATCHER');
    store.putUser('chief', hashPassword('boss'), 'SHIFT_LEAD');
    app = createApp({
      store, engineerPin: '4321', secret: 's', openStand: false, maxRooms: 10,
      createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s), ...opts
    });
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    return `http://127.0.0.1:${port}`;
  };
  const post = (base, path, body, token) => fetch(base + path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
  const get = (base, path, token) => fetch(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} });

  it('новый пользователь сразу входит в свою смену и потом входит своим паролем', async () => {
    const base = await start();
    expect((await (await get(base, '/api/health')).json()).registration).toBe(true);
    const r = await post(base, '/api/register', { login: 'Ivanov', password: 'secret-123', role: 'SHIFT_LEAD', create: true });
    expect(r.status).toBe(200);
    const s = await r.json();
    // Начальник создал смену: код и PIN смены — в ответе, их он сообщает диспетчерам
    expect(s).toMatchObject({ role: 'SHIFT_LEAD', login: 'ivanov', registered: true });
    expect(s.pin).toMatch(/^\d{6}$/);
    expect(app.rooms.get(s.room)).toBeTruthy();
    expect(store.getRoom(s.room).owner).toBe('ivanov');

    const again = await post(base, '/api/login', { login: 'ivanov', password: 'secret-123' });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ login: 'ivanov', room: s.room });
    expect((await post(base, '/api/login', { login: 'ivanov', password: 'wrong-pass' })).status).toBe(401);
  });

  it('занятый, служебный и кривой логин, слабый пароль — отказ с понятным кодом', async () => {
    const base = await start();
    const code = async body => (await (await post(base, '/api/register', body)).json()).error;
    await post(base, '/api/register', { login: 'petrov', password: 'secret-123', role: 'SHIFT_LEAD', create: true });
    expect(await code({ login: 'petrov', password: 'secret-456' })).toBe('login_taken');
    expect(await code({ login: 'dispatcher', password: 'secret-456' })).toBe('bad_login');
    expect(await code({ login: 'chief', password: 'secret-456' })).toBe('bad_login');
    expect(await code({ login: 'я', password: 'secret-456' })).toBe('bad_login');
    expect(await code({ login: 'K7Q2-B1-07', password: 'secret-456' })).toBe('bad_login');
    expect(await code({ login: 'sidorov', password: 'short' })).toBe('weak_password');
    expect(await code({ login: 'sidorov', password: 'sidorov' })).toBe('weak_password');
    // пароль встроенной учётной записи регистрация не меняет: пароль принят, дальше нужна смена
    const builtin = await post(base, '/api/login', { login: 'dispatcher', password: 'pw' });
    expect(builtin.status).toBe(409);
    expect((await builtin.json()).error).toBe('shift_required');
  });

  it('архив: пользователь видит только свои смены, начальник смены — все', async () => {
    const base = await start();
    const a = await (await post(base, '/api/register', { login: 'alpha', password: 'secret-123', role: 'SHIFT_LEAD', create: true })).json();
    const b = await (await post(base, '/api/register', { login: 'bravo', password: 'secret-123', role: 'SHIFT_LEAD', create: true })).json();
    app.rooms.close(a.room, 'closed_by_desk');
    app.rooms.close(b.room, 'closed_by_desk');
    const a2 = await (await post(base, '/api/login', { login: 'alpha', password: 'secret-123' })).json();
    const mine = await (await get(base, '/api/shifts', a2.token)).json();
    expect(mine.map(x => x.code)).toContain(a.room);
    expect(mine.map(x => x.code)).not.toContain(b.room);
    expect((await get(base, `/api/shifts?code=${b.room}`, a2.token)).status).toBe(404);
    expect((await post(base, '/api/shifts/resume', { code: b.room }, a2.token)).status).toBe(404);
    const chief = await (await post(base, '/api/login', { login: 'chief', password: 'boss' })).json();
    const all = (await (await get(base, '/api/shifts', chief.token)).json()).map(x => x.code);
    expect(all).toEqual(expect.arrayContaining([a.room, b.room]));
  });

  it('диспетчер регистрируется сразу в смену начальника по коду и PIN; неверный PIN — логин не занят', async () => {
    const base = await start();
    const a = await (await post(base, '/api/register', { login: 'alpha', password: 'secret-123', role: 'SHIFT_LEAD', create: true })).json();
    const wrong = await post(base, '/api/register', { login: 'bravo', password: 'secret-123', role: 'DISPATCHER', room: a.room, pin: '000000' === a.pin ? '111111' : '000000' });
    expect(wrong.status).toBe(403);
    expect((await wrong.json()).error).toBe('bad_shift_pin');
    expect(store.hasUser('bravo')).toBe(false);
    // Без данных смены диспетчер не регистрируется: смену создаёт начальник
    expect((await (await post(base, '/api/register', { login: 'bravo', password: 'secret-123', role: 'DISPATCHER' })).json()).error).toBe('shift_required');
    // Создать смену может только начальник
    expect((await (await post(base, '/api/register', { login: 'bravo', password: 'secret-123', role: 'DISPATCHER', create: true })).json()).error).toBe('lead_only');

    const join = await post(base, '/api/register', { login: 'bravo', password: 'secret-123', role: 'DISPATCHER', room: a.room, pin: a.pin });
    expect(join.status).toBe(200);
    expect(await join.json()).toMatchObject({ role: 'DISPATCHER', room: a.room });
    // Участник смены возвращается без PIN
    const back = await (await post(base, '/api/login', { login: 'bravo', password: 'secret-123', role: 'DISPATCHER' })).json();
    expect(back.room).toBe(a.room);
  });

  it('выключенная регистрация отвечает 403', async () => {
    const base = await start({ registration: false });
    expect((await (await get(base, '/api/health')).json()).registration).toBe(false);
    const r = await post(base, '/api/register', { login: 'ivanov', password: 'secret-123' });
    expect(r.status).toBe(403);
    expect((await r.json()).error).toBe('registration_closed');
  });

  it('с одного адреса регистрируется много людей: предел смен считается на пользователя, а не на адрес', async () => {
    const base = await start();
    for (const u of ['u1', 'u2', 'u3', 'u4', 'u5']) {
      const r = await post(base, '/api/register', { login: `user.${u}`, password: 'secret-123', role: 'SHIFT_LEAD', create: true });
      expect(r.status, u).toBe(200);
    }
  });

  it('повторный вход возвращает в свою идущую смену, а не открывает новую', async () => {
    const base = await start();
    const a = await (await post(base, '/api/register', { login: 'alpha', password: 'secret-123', role: 'SHIFT_LEAD', create: true })).json();
    const b = await (await post(base, '/api/login', { login: 'alpha', password: 'secret-123' })).json();
    expect(b.room).toBe(a.room);
  });

  it('не открылась смена — логин остаётся свободным', async () => {
    const base = await start({ maxRooms: 1 });
    const busy = await (await post(base, '/api/register', { login: 'first', password: 'secret-123', role: 'SHIFT_LEAD', create: true })).json();
    app.rooms.get(busy.room).host.addClient({ role: 'DISPATCHER', login: 'first', workerId: null, send() {} });
    const r = await post(base, '/api/register', { login: 'second', password: 'secret-123', role: 'SHIFT_LEAD', create: true });
    expect(r.status).toBe(503);
    expect(store.hasUser('second')).toBe(false);
  });
});
