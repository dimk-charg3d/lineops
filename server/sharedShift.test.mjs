/**
 * Доступ к смене на закрытом сервере: смену создаёт начальник смены и получает код и PIN;
 * диспетчеры подключаются по коду и PIN, участник смены возвращается без PIN.
 * Диспетчер переключается между пультом и кабинетом начальника в той же смене.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { hashPassword } from './auth.mjs';
import { openStore } from './store.mjs';
import { createApp } from './app.mjs';
import { ShiftEngine } from '../src/engine/ShiftEngine';
import { resetWeatherOverrides } from '../src/services/dijkstra';

describe('доступ к смене: код и PIN', () => {
  let app;
  afterEach(async () => { await app?.close(); app = null; resetWeatherOverrides(); });

  const start = async (opts = {}) => {
    const store = openStore();
    store.putUser('dispatcher', hashPassword('disp-pw'), 'DISPATCHER');
    store.putUser('chief', hashPassword('chief-pw'), 'SHIFT_LEAD');
    app = createApp({
      store, engineerPin: '4321', secret: 's', openStand: false, maxRooms: 10,
      createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s), ...opts
    });
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    return `http://127.0.0.1:${port}`;
  };
  const post = (base, path, body, token) => fetch(base + path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
  const get = (base, path, token) => fetch(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} });

  it('начальник создаёт смену с кодом и PIN; диспетчер без данных смены не входит и создать её не может', async () => {
    const base = await start();
    const alone = await post(base, '/api/login', { login: 'dispatcher', password: 'disp-pw', role: 'DISPATCHER' });
    expect(alone.status).toBe(409);
    expect((await alone.json()).error).toBe('shift_required');
    const create = await post(base, '/api/login', { login: 'dispatcher', password: 'disp-pw', role: 'DISPATCHER', create: true });
    expect((await create.json()).error).toBe('lead_only');

    const lead = await (await post(base, '/api/login', { login: 'chief', password: 'chief-pw', role: 'SHIFT_LEAD', create: true, pin: '2468' })).json();
    expect(lead).toMatchObject({ role: 'SHIFT_LEAD', pin: '2468' });
    expect((await (await post(base, '/api/login', { login: 'chief', password: 'chief-pw', role: 'SHIFT_LEAD', create: true, pin: '12' })).json()).error).toBe('bad_pin');
    // Код и PIN смены видны за пультом этой смены
    expect(await (await get(base, '/api/shift/access', lead.token)).json()).toMatchObject({ room: lead.room, pin: '2468', members: ['chief'] });
  });

  it('диспетчер входит по коду и PIN; неверный PIN — отказ; дальше возвращается без PIN', async () => {
    const base = await start();
    const lead = await (await post(base, '/api/login', { login: 'chief', password: 'chief-pw', role: 'SHIFT_LEAD', create: true })).json();
    expect(lead.pin).toMatch(/^\d{6}$/);
    const wrong = await post(base, '/api/login', { login: 'dispatcher', password: 'disp-pw', role: 'DISPATCHER', room: lead.room, pin: lead.pin === '000000' ? '111111' : '000000' });
    expect(wrong.status).toBe(403);
    expect((await wrong.json()).error).toBe('bad_shift_pin');
    expect((await post(base, '/api/login', { login: 'dispatcher', password: 'disp-pw', room: 'ZZZZ', pin: lead.pin })).status).toBe(410);

    const d = await (await post(base, '/api/login', { login: 'dispatcher', password: 'disp-pw', role: 'DISPATCHER', room: lead.room, pin: lead.pin })).json();
    expect(d).toMatchObject({ role: 'DISPATCHER', room: lead.room });
    const again = await (await post(base, '/api/login', { login: 'dispatcher', password: 'disp-pw', role: 'DISPATCHER' })).json();
    expect(again.room).toBe(lead.room);
    // Первый шаг входа показывает свои идущие смены
    const check = await (await post(base, '/api/account/check', { login: 'dispatcher', password: 'disp-pw' })).json();
    expect(check.shifts).toEqual([{ code: lead.room, lead: false }]);
    expect((await post(base, '/api/account/check', { login: 'dispatcher', password: 'wrong' })).status).toBe(401);
    expect(app.rooms.list()).toHaveLength(1);
  });

  it('после «Завершить смену» участник без новой смены не входит, начальник создаёт новую', async () => {
    const base = await start();
    const lead = await (await post(base, '/api/login', { login: 'chief', password: 'chief-pw', role: 'SHIFT_LEAD', create: true })).json();
    await post(base, '/api/login', { login: 'dispatcher', password: 'disp-pw', role: 'DISPATCHER', room: lead.room, pin: lead.pin });
    expect((await post(base, '/api/rooms/close', {}, lead.token)).status).toBe(200);
    expect((await post(base, '/api/login', { login: 'dispatcher', password: 'disp-pw', role: 'DISPATCHER' })).status).toBe(409);
    const next = await (await post(base, '/api/login', { login: 'chief', password: 'chief-pw', role: 'SHIFT_LEAD' })).json();
    expect(next.room).toBeTruthy();
    expect(next.room).not.toBe(lead.room);
  });

  it('диспетчер открывает кабинет начальника и возвращается за пульт в той же смене', async () => {
    const base = await start();
    const lead = await (await post(base, '/api/login', { login: 'chief', password: 'chief-pw', role: 'SHIFT_LEAD', create: true })).json();
    const d = await (await post(base, '/api/login', { login: 'dispatcher', password: 'disp-pw', role: 'DISPATCHER', room: lead.room, pin: lead.pin })).json();
    const asLead = await (await post(base, '/api/role', { role: 'SHIFT_LEAD' }, d.token)).json();
    expect(asLead).toMatchObject({ role: 'SHIFT_LEAD', login: 'dispatcher', room: lead.room });
    const back = await (await post(base, '/api/role', { role: 'DISPATCHER' }, asLead.token)).json();
    expect(back).toMatchObject({ role: 'DISPATCHER', room: lead.room });
  });

  it('инженер входит и PIN сервера, и PIN своей смены', async () => {
    const base = await start();
    const lead = await (await post(base, '/api/login', { login: 'chief', password: 'chief-pw', role: 'SHIFT_LEAD', create: true })).json();
    const worker = app.rooms.get(lead.room).host.engine.getState().workers[0].id;
    const id = `${lead.room}-${worker.replace(/^w-/, '').toUpperCase()}`;
    expect((await post(base, '/api/login', { login: id, password: lead.pin })).status).toBe(200);
    expect((await post(base, '/api/login', { login: id, password: '4321' })).status).toBe(200);
  });

  it('открытый стенд: у каждой вкладки своя смена, без кода и PIN', async () => {
    const base = await start({ openStand: true });
    const a = await (await post(base, '/api/rooms')).json();
    const b = await (await post(base, '/api/rooms')).json();
    expect(a.room).not.toBe(b.room);
    expect((await post(base, '/api/role', { role: 'SHIFT_LEAD' }, a.token)).status).toBe(200);
  });
});
