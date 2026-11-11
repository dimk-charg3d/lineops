import { describe, it, expect, afterEach } from 'vitest';
import { createApp } from './app.mjs';
import { openStore } from './store.mjs';
import { hashPassword, verifyPassword } from './auth.mjs';

describe('вечная дневная смена ДЕМО и профиль lineops', () => {
  let app;
  afterEach(async () => {
    await app?.close();
    app = null;
  });

  const setup = async () => {
    const store = openStore();
    store.putUser('lineops', hashPassword('lineops'), 'SHIFT_LEAD');

    app = createApp({
      store,
      engineerPin: '00000',
      openStand: false,
      demoRoom: true,
      createEngine: () => {
        let simClockSec = 0;
        let version = 1;
        const listeners = new Set();
        return {
          version,
          getState: () => ({
            simClockSec,
            simSpeed: 1,
            shiftStartHour: 8,
            dayPart: 'DAY',
            tasks: [],
            workers: [{ id: 'w-b1-01', name: 'Иванов И.И.', x: 10, y: 10 }],
            notifications: []
          }),
          advance: dt => { simClockSec += dt; version++; },
          snapshot: () => ({ simClockSec }),
          on: fn => { listeners.add(fn); return () => listeners.delete(fn); },
          slaRisks: () => [],
          shiftAnomalies: () => []
        };
      },
      restoreEngine: snap => snap
    });

    const port = await app.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${port}`;
    return { app, store, base };
  };

  const post = (base, path, body) =>
    fetch(base + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });

  it('пользователь lineops с паролем lineops существует и проходит проверку', async () => {
    const { base, store } = await setup();
    const u = store.getUser('lineops');
    expect(u).toBeTruthy();
    expect(verifyPassword('lineops', u.passHash)).toBe(true);

    const checkRes = await post(base, '/api/account/check', { login: 'lineops', password: 'lineops' });
    expect(checkRes.status).toBe(200);
    const body = await checkRes.json();
    expect(body.login).toBe('lineops');
    expect(body.role).toBe('SHIFT_LEAD');
    // Смена ДЕМО не светится в списке идущих смен
    expect(body.shifts.some(s => s.code === 'ДЕМО' || s.code === 'DEMO')).toBe(false);
  });

  it('смена ДЕМО создаётся автоматически и доступна по коду ДЕМО / DEMO и PIN 11111', async () => {
    const { app, base } = await setup();
    const demo = app.rooms.get('ДЕМО');
    expect(demo).toBeTruthy();
    expect(demo.code).toBe('ДЕМО');
    expect(app.rooms.get('DEMO')).toBe(demo);

    // Неверный PIN отклоняется (до того, как пользователь добавлен в участники)
    const bad = await post(base, '/api/login', {
      login: 'lineops',
      password: 'lineops',
      room: 'ДЕМО',
      pin: '99999',
      role: 'DISPATCHER'
    });
    expect(bad.status).toBe(403);

    // Вход диспетчера по коду ДЕМО и правильному PIN 11111
    const res = await post(base, '/api/login', {
      login: 'lineops',
      password: 'lineops',
      room: 'ДЕМО',
      pin: '11111',
      role: 'DISPATCHER'
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.room).toBe('ДЕМО');
  });

  it('смена ДЕМО не закрывается по таймауту простоя (sweep)', async () => {
    const { app } = await setup();
    const demo = app.rooms.get('ДЕМО');
    expect(demo).toBeTruthy();

    // Симулируем отсутствие клиентов и вызов sweep
    app.rooms.sweep();
    expect(app.rooms.get('ДЕМО')).toBeTruthy();
  });

  it('после 24 часов (86400 с) симуляции смена ДЕМО сбрасывает суточный цикл', async () => {
    const { app } = await setup();
    const demo = app.rooms.get('ДЕМО');
    expect(demo).toBeTruthy();

    // Переводим часы за 24 часа
    demo.host.engine.advance(86405);
    demo.host.tick();

    // После такта часы нового цикла начинаются с 0
    expect(demo.host.engine.getState().simClockSec).toBeLessThan(10);
  });
});
