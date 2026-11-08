/**
 * Одна смена на диспетчерскую: на закрытом сервере вход без кода попадает в идущую смену,
 * начальник видит ту же смену, что диспетчер; диспетчер переключается между пультом и кабинетом начальника.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { hashPassword } from './auth.mjs';
import { openStore } from './store.mjs';
import { createApp } from './app.mjs';
import { ShiftEngine } from '../src/engine/ShiftEngine';
import { resetWeatherOverrides } from '../src/services/dijkstra';

describe('общая смена и рабочие места', () => {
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
  const login = async (base, l, p) => (await post(base, '/api/login', { login: l, password: p })).json();

  it('начальник и второй диспетчер входят в уже идущую смену, а не открывают новые', async () => {
    const base = await start();
    const d1 = await login(base, 'dispatcher', 'disp-pw');
    const lead = await login(base, 'chief', 'chief-pw');
    const d2 = await login(base, 'dispatcher', 'disp-pw');
    expect(lead).toMatchObject({ role: 'SHIFT_LEAD', room: d1.room });
    expect(d2.room).toBe(d1.room);
    expect(app.rooms.list()).toHaveLength(1);
  });

  it('после «Завершить смену» следующий вход начинает новую', async () => {
    const base = await start();
    const d1 = await login(base, 'dispatcher', 'disp-pw');
    expect((await post(base, '/api/rooms/close', {}, d1.token)).status).toBe(200);
    const d2 = await login(base, 'dispatcher', 'disp-pw');
    expect(d2.room).toBeTruthy();
    expect(d2.room).not.toBe(d1.room);
  });

  it('диспетчер открывает кабинет начальника и возвращается за пульт в той же смене; chief — так же', async () => {
    const base = await start();
    const d = await login(base, 'dispatcher', 'disp-pw');
    const asLead = await (await post(base, '/api/role', { role: 'SHIFT_LEAD' }, d.token)).json();
    expect(asLead).toMatchObject({ role: 'SHIFT_LEAD', login: 'dispatcher', room: d.room });

    const lead = await login(base, 'chief', 'chief-pw');
    const desk = await (await post(base, '/api/role', { role: 'DISPATCHER' }, lead.token)).json();
    expect(desk).toMatchObject({ role: 'DISPATCHER', login: 'chief', room: d.room });
    const back = await post(base, '/api/role', { role: 'SHIFT_LEAD' }, desk.token);
    expect(back.status).toBe(200);
  });

  it('открытый стенд: у каждой вкладки своя смена, переход в начальники свободный', async () => {
    const base = await start({ openStand: true });
    const a = await (await post(base, '/api/rooms')).json();
    const b = await (await post(base, '/api/rooms')).json();
    expect(a.room).not.toBe(b.room);
    expect((await post(base, '/api/role', { role: 'SHIFT_LEAD' }, a.token)).status).toBe(200);
  });
});
