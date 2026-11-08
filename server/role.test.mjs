import { describe, expect, it, afterEach } from 'vitest';
import { createApp } from './app.mjs';
import { openStore } from './store.mjs';
import { ShiftEngine } from '../src/engine/ShiftEngine';
import { signToken, verifyToken } from './auth.mjs';
import { resetWeatherOverrides } from '../src/services/dijkstra';

let app;
afterEach(async () => { await app?.close(); app = null; resetWeatherOverrides(); });

const start = async () => {
  const store = openStore();
  app = createApp({
    store, engineerPin: '4321', secret: 'role-secret', openStand: false,
    createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s)
  });
  const port = await app.listen(0, '127.0.0.1', { runClock: false });
  return { base: `http://127.0.0.1:${port}`, store };
};
const post = (base, path, body, token) => fetch(base + path, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body)
});

describe('рабочее место: диспетчер ↔ начальник смены', () => {
  it('зарегистрированный человек переключает роль в той же смене без пароля', async () => {
    const { base } = await start();
    const reg = await post(base, '/api/register', { login: 'leaduser', password: 'secret-123', role: 'SHIFT_LEAD', create: true });
    expect(reg.status).toBe(200);
    const first = await reg.json();
    expect(first).toMatchObject({ role: 'SHIFT_LEAD', login: 'leaduser' });
    expect(first.room).toMatch(/^[A-Z0-9]{4}$/);

    const changed = await post(base, '/api/role', { role: 'DISPATCHER', refreshToken: first.refreshToken }, first.token);
    expect(changed.status).toBe(200);
    const lead = await changed.json();
    expect(lead).toMatchObject({ role: 'DISPATCHER', login: 'leaduser', room: first.room });
    expect(lead.token).not.toBe(first.token);
    expect(verifyToken(lead.token, 'role-secret')).toMatchObject({ role: 'DISPATCHER', login: 'leaduser', room: first.room });

    // Прежний рабочий токен отозван, прежний токен продления тоже
    expect((await fetch(base + '/api/journal', { headers: { authorization: `Bearer ${first.token}` } })).status).toBe(401);
    expect((await post(base, '/api/refresh', { refreshToken: first.refreshToken })).status).toBe(401);

    const back = await post(base, '/api/role', { role: 'SHIFT_LEAD', refreshToken: lead.refreshToken }, lead.token);
    expect(back.status).toBe(200);
    expect(await back.json()).toMatchObject({ role: 'SHIFT_LEAD', login: 'leaduser', room: first.room });
  });

  it('инженер не переключает рабочее место, мусорная роль отклоняется', async () => {
    const { base } = await start();
    const reg = await (await post(base, '/api/register', { login: 'deskuser', password: 'secret-123', role: 'SHIFT_LEAD', create: true })).json();
    const bad = await post(base, '/api/role', { role: 'ADMIN' }, reg.token);
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toBe('bad_role');

    const engineer = signToken({ role: 'ENGINEER', login: 'w-1', workerId: 'w-1', room: reg.room, sub: 'w-1', jti: 'eng-1' }, 'role-secret', 60);
    const denied = await post(base, '/api/role', { role: 'SHIFT_LEAD' }, engineer);
    expect(denied.status).toBe(401);
  });

  it('событие смены рабочего места попадает в журнал смены', async () => {
    const { base, store } = await start();
    const reg = await (await post(base, '/api/register', { login: 'loguser', password: 'secret-123', role: 'SHIFT_LEAD', create: true })).json();
    await post(base, '/api/role', { role: 'DISPATCHER', refreshToken: reg.refreshToken }, reg.token);
    const event = store.listEvents({ room: reg.room, limit: 20 }).find(e => e.type === 'role_switched');
    expect(event).toMatchObject({ actor: 'loguser', data: { from: 'SHIFT_LEAD', to: 'DISPATCHER' } });
  });
});
