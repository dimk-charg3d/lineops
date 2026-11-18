import { describe, it, expect } from 'vitest';
import { ShiftHost, ROLES } from './host.mjs';
import { ShiftEngine } from '../src/engine/ShiftEngine.ts';
import { openStore } from './store.mjs';
import { createApp } from './app.mjs';
import { WebSocket } from 'ws';

describe('Edge cases and server stability', () => {
  it('обрабатывает искажённые команды и null без падения процесса', () => {
    const host = new ShiftHost({ store: openStore(), createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    const got = [];
    const desk = { role: ROLES.DISPATCHER, login: 'd', send: m => got.push(m) };
    host.addClient(desk);

    // null / undefined команды
    expect(host.execute(null, null)).toBe('forbidden');
    expect(host.execute(desk, null)).toBe('bad_command');
    expect(host.execute(desk, undefined)).toBe('bad_command');
    expect(host.execute(desk, 'not_an_object')).toBe('bad_command');
    expect(host.execute(desk, [])).toBe('bad_command');
    expect(host.execute(desk, { type: null })).toBe('bad_command');

    // Неполные / некорректные параметры
    expect(host.execute(desk, { type: 'PROMOTE_AOG', taskId: 123 })).toBe('bad_command');
    expect(host.execute(desk, { type: 'PROMOTE_AOG', taskId: 'non_existent_task' })).toBe('unknown_task');

    expect(host.execute(desk, { type: 'CANCEL_CALL', taskId: 'non_existent' })).toBe('unknown_task');
    expect(host.execute(desk, { type: 'CANCEL_CALL', taskId: 123 })).toBe('bad_command');
    expect(host.execute(desk, { type: 'SET_PRIORITY', taskId: 'non_existent', priority: 'AOG' })).toBe('unknown_task');

    // RUN_SCENARIO с кривыми параметрами
    expect(host.execute(desk, { type: 'RUN_SCENARIO', scenarioId: null })).toBe('bad_command');
    expect(host.execute(desk, { type: 'RUN_SCENARIO', scenarioId: '' })).toBe('bad_command');

    // WITHDRAW
    expect(host.execute(desk, { type: 'WITHDRAW', notificationId: null })).toBe('bad_command');
    expect(host.execute(desk, { type: 'WITHDRAW', notificationId: 'unknown_notice' })).toBe('bad_command');

    // Начальник смены: MANUAL_ASSIGN / UNASSIGN с кривыми параметрами
    const lead = { role: ROLES.SHIFT_LEAD, login: 'chief' };
    expect(host.execute(lead, { type: 'MANUAL_ASSIGN' })).toBe('bad_command');
    expect(host.execute(lead, { type: 'MANUAL_ASSIGN', taskId: 'bad', workerId: 'bad' })).toBe('unknown_task');
    expect(host.execute(lead, { type: 'UNASSIGN' })).toBe('bad_command');
    expect(host.execute(lead, { type: 'UNASSIGN', taskId: 'bad', workerId: 'bad' })).toBe('unknown_task');

    host.stop();
  });

  it('очищает таймеры и scheduler при закрытии смены (нет утечек)', () => {
    const store = openStore();
    const app = createApp({
      store,
      engineerPin: '1234',
      openStand: true,
      createEngine: () => new ShiftEngine(),
      restoreEngine: s => ShiftEngine.restore(s)
    });

    app.rooms.start();
    const room = app.rooms.create();
    expect(room).toBeDefined();
    expect(room.host.timers.length).toBeGreaterThanOrEqual(1);

    // Закрываем смену
    app.rooms.close(room.code, 'test_close');
    expect(room.host.timers.length).toBe(0);
    expect(room.host.scheduler.isRunning).toBe(false);
    app.rooms.stop();
  });

  it('реконнект с того же устройства тихо гасит старый сокет инженера, а новое устройство вытесняет', () => {
    const host = new ShiftHost({ store: openStore(), createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });

    let oldKicked = null;
    let oldMsgs = [];
    const oldClient = {
      role: ROLES.ENGINEER,
      workerId: 'w-b1-01',
      login: 'w-b1-01',
      sid: 'sess-1',
      deviceId: 'dev-phone-1',
      dev: 'D01',
      send: m => oldMsgs.push(m),
      kick: r => { oldKicked = r; }
    };
    host.addClient(oldClient);
    expect(host.engineerIds()).toContain('w-b1-01');

    // Быстрый реконнект того же устройства (sid / deviceId совпадает)
    const sameDeviceReconnect = {
      role: ROLES.ENGINEER,
      workerId: 'w-b1-01',
      login: 'w-b1-01',
      sid: 'sess-1',
      deviceId: 'dev-phone-1',
      dev: 'D01',
      send: () => {},
      kick: () => {}
    };
    host.addClient(sameDeviceReconnect);
    expect(oldKicked).toBe('reconnected');

    // Вход с другого устройства (другой sid / deviceId)
    let preemptedKicked = null;
    const anotherClient = {
      role: ROLES.ENGINEER,
      workerId: 'w-b1-01',
      login: 'w-b1-01',
      sid: 'sess-2',
      deviceId: 'dev-tablet-2',
      dev: 'D02',
      send: () => {},
      kick: r => { preemptedKicked = r; }
    };
    host.addClient(anotherClient);
    expect(preemptedKicked).toBeNull(); // anotherClient активен
    host.stop();
  });

  it('защита от сбоя c.send: не роняет publish и рассылку остальным клиентам', () => {
    const host = new ShiftHost({ store: openStore(), createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    const goodClientMsgs = [];
    const brokenClient = {
      role: ROLES.DISPATCHER,
      login: 'broken',
      send: () => { throw new Error('Socket write failure!'); }
    };
    const goodClient = {
      role: ROLES.DISPATCHER,
      login: 'good',
      send: m => goodClientMsgs.push(m)
    };

    host.addClient(brokenClient);
    host.addClient(goodClient);

    // publish не бросает исключение
    expect(() => host.publish()).not.toThrow();
    // goodClient получил сообщение
    expect(goodClientMsgs.length).toBeGreaterThan(0);

    host.stop();
  });
});
