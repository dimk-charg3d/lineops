/**
 * Полуавтомат через сервер и отпечаток устройства: вызов ждёт одобрения диспетчера,
 * одобряет вошедший (логин и устройство ставит сервер), в журнале у команды видно, кто и откуда.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { WebSocket } from 'ws';
import { hashPassword } from './auth.mjs';
import { openStore } from './store.mjs';
import { createApp } from './app.mjs';
import { ShiftEngine } from '../src/engine/ShiftEngine';
import { resetWeatherOverrides } from '../src/services/dijkstra';
import { SVO_STAND_GROUPS } from '../src/constants';

const STAND = SVO_STAND_GROUPS.D[0];
const post = (base, path, body, token) => fetch(base + path, { method: 'POST', body: JSON.stringify(body ?? {}), headers: token ? { authorization: `Bearer ${token}` } : {} });
const connect = (url, token) => new Promise((resolve, reject) => {
  const s = new WebSocket(url);
  const inbox = [], waiters = [];
  s.on('message', raw => {
    const m = JSON.parse(raw.toString());
    const i = waiters.findIndex(w => w.pred(m));
    if (i >= 0) waiters.splice(i, 1)[0].res(m); else inbox.push(m);
  });
  const api = {
    send: m => s.send(JSON.stringify(m)),
    next: pred => new Promise((res, rej) => {
      const i = inbox.findIndex(pred);
      if (i >= 0) return res(inbox.splice(i, 1)[0]);
      const timer = setTimeout(() => rej(new Error('timeout')), 3000);
      waiters.push({ pred, res: m => { clearTimeout(timer); res(m); } });
    }),
    close: () => s.close()
  };
  s.on('open', () => { api.send({ t: 'auth', token }); resolve(api); });
  s.on('error', reject);
});
const call = id => ({
  id, standId: STAND, standLabel: `Стоянка ${STAND.replace('STAND_', '')}`, aircraftType: 'Airbus A320', categoryCode: 'B1',
  categoryLabel: 'ATA 32 шасси', defectLabel: 'ATA 32 шасси', priority: 'URGENT', status: 'QUEUED', crew: [], arrivedCount: 0, maxEtaMinutes: 0,
  slaLimitMinutes: 15, withinSla: true, createdAt: '', elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 40,
  requiredCrew: [{ categoryCode: 'B1', count: 1 }]
});
const DEVICE = { id: 'a1b2c3d4e5f6a7b8c9d0e1f2', label: 'Chrome · Linux' };

describe('полуавтомат и отпечаток устройства через сервер', () => {
  let app;
  afterEach(async () => { vi.restoreAllMocks(); await app?.close(); app = null; resetWeatherOverrides(); });

  it('отпечаток: короткий код в сессии, переживает смену роли; кривой номер игнорируется', async () => {
    const store = openStore();
    store.putUser('ivanov', hashPassword('pw-ivanov'), 'SHIFT_LEAD');
    app = createApp({ store, engineerPin: '4321', secret: 's', openStand: false, createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    const base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1', { runClock: false })}`;
    const d = await (await post(base, '/api/login', { login: 'ivanov', password: 'pw-ivanov', device: DEVICE })).json();
    expect(d.dev).toMatch(/^[0-9A-F]{4}$/);
    expect(d.devName).toBe('Chrome · Linux');
    const lead = await (await post(base, '/api/role', { role: 'DISPATCHER' }, d.token)).json();
    expect(lead).toMatchObject({ dev: d.dev, devName: 'Chrome · Linux' });
    const again = await (await post(base, '/api/login', { login: 'ivanov', password: 'pw-ivanov', device: DEVICE })).json();
    expect(again.dev).toBe(d.dev);
    const bad = await (await post(base, '/api/login', { login: 'ivanov', password: 'pw-ivanov', device: { id: '<script>', label: 'x' } })).json();
    expect(bad.dev).toBeUndefined();
  });

  it('вызов ждёт одобрения; одобряет вошедший, в журнале — логин и устройство', async () => {
    const store = openStore();
    store.putUser('ivanov', hashPassword('pw-ivanov'), 'SHIFT_LEAD');
    // Вызов создаётся на стоянке Шереметьево (SVO_STAND_GROUPS.D).
    app = createApp({ store, engineerPin: '4321', secret: 's', openStand: false, publishMs: 50, createEngine: () => new ShiftEngine({ airfieldMode: 'SVO' }), restoreEngine: s => ShiftEngine.restore(s) });
    const port = await app.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${port}`;
    const d = await (await post(base, '/api/login', { login: 'ivanov', password: 'pw-ivanov', device: DEVICE })).json();
    const desk = await connect(`ws://127.0.0.1:${port}/ws`, d.token);
    await desk.next(m => m.t === 'ready');

    desk.send({ t: 'cmd', id: 1, cmd: { type: 'SET_REGULATION', regulation: { dispatchMode: 'SEMI' } } });
    expect((await desk.next(m => m.t === 'ack' && m.id === 1)).ok).toBe(true);
    desk.send({ t: 'cmd', id: 2, cmd: { type: 'CREATE_CALL', task: { ...call('T-SEMI'), createdBy: { login: 'чужой' } } } });
    expect((await desk.next(m => m.t === 'ack' && m.id === 2)).ok).toBe(true);
    const waiting = (await desk.next(m => m.t === 'state' && m.state.tasks.some(t => t.id === 'T-SEMI'))).state.tasks.find(t => t.id === 'T-SEMI');
    expect(waiting).toMatchObject({ status: 'QUEUED', awaitingApproval: true, createdBy: { login: 'ivanov', role: 'SHIFT_LEAD', device: d.dev } });

    const host = app.rooms.get(d.room).host;
    const opts = host.engine.crewOptions('T-SEMI');
    const pick = opts.workers.slice(0, 2).map(w => w.workerId);
    desk.send({ t: 'cmd', id: 3, cmd: { type: 'APPROVE_CREW', taskId: 'T-SEMI', workerIds: pick, edited: true, by: 'подмена' } });
    expect((await desk.next(m => m.t === 'ack' && m.id === 3)).ok).toBe(true);
    // Второй раз — уже не ждёт
    desk.send({ t: 'cmd', id: 4, cmd: { type: 'APPROVE_CREW', taskId: 'T-SEMI', workerIds: [] } });
    expect((await desk.next(m => m.t === 'ack' && m.id === 4)).error).toBe('not_awaiting');

    const t = host.engine.getState().tasks.find(x => x.id === 'T-SEMI');
    expect(t.status).toBe('DISPATCHED');
    expect(t.crew.map(m => m.workerId).sort()).toEqual([...pick].sort());
    expect(t.approval).toMatchObject({ by: 'ivanov', device: d.dev, edited: true, crewSize: 2 });

    const timeline = await (await fetch(`${base}/api/timeline?limit=50&kinds=command`, { headers: { authorization: `Bearer ${d.token}` } })).json();
    const approve = timeline.items.find(r => r.type === 'APPROVE_CREW');
    expect(approve).toMatchObject({ actor: 'ivanov', device: d.dev, deviceName: 'Chrome · Linux' });
    expect(approve.summary).toMatch(/одобрена с правками/);
    desk.close();
  });
});
