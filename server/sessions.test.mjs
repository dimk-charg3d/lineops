import { describe, it, expect, afterEach } from 'vitest';
import { createApp } from './app.mjs';
import { openStore } from './store.mjs';
import { hashPassword } from './auth.mjs';
import WebSocket from 'ws';

describe('учёт сессий и устройств', () => {
  let app;
  afterEach(async () => {
    await app?.close();
    app = null;
  });

  const setup = async () => {
    const store = openStore();
    store.putUser('dispatcher', hashPassword('pw-d'), 'DISPATCHER');
    store.putUser('chief', hashPassword('pw-c'), 'SHIFT_LEAD');

    app = createApp({
      store,
      engineerPin: '4321',
      openStand: false,
      createEngine: () => {
        let simClockSec = 0;
        return {
          version: 1,
          getState: () => ({
            simClockSec,
            simSpeed: 1,
            shiftStartHour: 8,
            tasks: [],
            workers: [{ id: 'w-01', name: 'Иванов И.И.' }]
          }),
          advance: dt => { simClockSec += dt; },
          snapshot: () => ({ simClockSec }),
          on: () => () => {},
          slaRisks: () => [],
          shiftAnomalies: () => []
        };
      },
      restoreEngine: s => s
    });

    const port = await app.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${port}`;
    const wsUrl = `ws://127.0.0.1:${port}/ws`;
    return { app, store, base, wsUrl };
  };

  const post = (base, path, body, headers = {}) =>
    fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

  it('сессия регистрируется при входе и доступна через /api/sessions', async () => {
    const { base } = await setup();
    // Вход начальника
    const leadRes = await post(base, '/api/login', {
      login: 'chief',
      password: 'pw-c',
      role: 'SHIFT_LEAD',
      create: true,
      device: { id: '0123456789abcdef01234567', label: 'Chrome · Linux' }
    });
    expect(leadRes.status).toBe(200);
    const leadData = await leadRes.json();
    const token = leadData.token;
    expect(token).toBeDefined();

    // Запрос сессий
    const res = await fetch(base + '/api/sessions', {
      headers: { authorization: `Bearer ${token}` }
    });
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.summary).toBeDefined();
    expect(body.summary.totalSessions).toBeGreaterThanOrEqual(1);
    expect(body.sessions.length).toBeGreaterThanOrEqual(1);

    const s = body.sessions.find(x => x.login === 'chief');
    expect(s).toBeDefined();
    expect(s.role).toBe('SHIFT_LEAD');
    expect(s.isCurrent).toBe(true);
    expect(s.dev).toBeDefined();
    expect(s.devName).toBe('Chrome · Linux');

    // Устройства
    expect(body.devices.length).toBeGreaterThanOrEqual(1);
    const d = body.devices.find(x => x.dev === s.dev);
    expect(d).toBeDefined();
    expect(d.devName).toBe('Chrome · Linux');
  });

  it('принудительный отзыв сессии по sid гасит доступ и переводит в статус REVOKED', async () => {
    const { base } = await setup();
    const leadRes = await post(base, '/api/login', {
      login: 'chief',
      password: 'pw-c',
      role: 'SHIFT_LEAD',
      create: true,
      device: { id: '0123456789abcdef01234567', label: 'Desk Chief' }
    });
    const leadData = await leadRes.json();
    const chiefToken = leadData.token;

    // Вход второго диспетчера
    const dispRes = await post(base, '/api/login', {
      login: 'dispatcher',
      password: 'pw-d',
      role: 'DISPATCHER',
      room: leadData.room,
      pin: leadData.pin,
      device: { id: 'abcdef0123456789abcdef01', label: 'Desk Disp' }
    });
    const dispData = await dispRes.json();
    const dispToken = dispData.token;
    const dispSid = dispData.sid;

    // Диспетчер может запросить сессии
    const check1 = await fetch(base + '/api/sessions', {
      headers: { authorization: `Bearer ${dispToken}` }
    });
    expect(check1.status).toBe(200);

    // Начальник отзывает сессию диспетчера
    const revokeRes = await post(base, '/api/sessions/revoke', { sid: dispSid }, { authorization: `Bearer ${chiefToken}` });
    expect(revokeRes.status).toBe(200);
    const revokeBody = await revokeRes.json();
    expect(revokeBody.ok).toBe(true);

    // Отозванный токен больше не авторизуется
    const check2 = await fetch(base + '/api/sessions', {
      headers: { authorization: `Bearer ${dispToken}` }
    });
    expect(check2.status).toBe(401);

    // В списке сессий статус REVOKED
    const check3 = await (await fetch(base + '/api/sessions', {
      headers: { authorization: `Bearer ${chiefToken}` }
    })).json();
    const revokedSession = check3.sessions.find(x => x.sid === dispSid);
    expect(revokedSession.status).toBe('REVOKED');
  });

  it('отзыв по устройству (dev) отзывает все сессии этого оборудования', async () => {
    const { base } = await setup();
    const leadRes = await post(base, '/api/login', {
      login: 'chief',
      password: 'pw-c',
      role: 'SHIFT_LEAD',
      create: true,
      device: { id: '0123456789abcdef01234567', label: 'Desk Chief' }
    });
    const leadData = await leadRes.json();
    const chiefToken = leadData.token;

    const devId = '111122223333444455556666';
    const dispRes = await post(base, '/api/login', {
      login: 'dispatcher',
      password: 'pw-d',
      role: 'DISPATCHER',
      room: leadData.room,
      pin: leadData.pin,
      device: { id: devId, label: 'Shared Terminal' }
    });
    const dispData = await dispRes.json();

    // Отзыв по dev
    const revokeRes = await post(base, '/api/sessions/revoke', { dev: dispData.dev }, { authorization: `Bearer ${chiefToken}` });
    expect(revokeRes.status).toBe(200);

    // Токен диспетчера отозван
    const check = await fetch(base + '/api/sessions', {
      headers: { authorization: `Bearer ${dispData.token}` }
    });
    expect(check.status).toBe(401);
  });
});
