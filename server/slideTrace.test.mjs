// Данные для слайда «архитектура» короткой колоды (docs/presentation_xi/build/build_short.py):
// настоящий сервер смены, один вызов AOG от диспетчерской до «Принял» на телефоне инженера.
// Записывает строки журнала сервера, время шагов и ответы API. Файл — только с WRITE_SLIDES=1.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { writeFileSync } from 'fs';
import { WebSocket } from 'ws';
import { hashPassword } from './auth.mjs';
import { openStore } from './store.mjs';
import { createApp } from './app.mjs';
import { createLogger } from './log.mjs';
import { ShiftEngine } from '../src/engine/ShiftEngine';
import { resetWeatherOverrides } from '../src/services/dijkstra';
import { SVO_STAND_GROUPS } from '../src/constants';

const STAND = SVO_STAND_GROUPS.D[0];
const mulberry = (seed) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const post = (base, path, body) => fetch(base + path, { method: 'POST', body: JSON.stringify(body) });
/** Смену создаёт начальник, диспетчер подключается по её коду и PIN */
const deskLogin = async base => {
  const lead = await (await post(base, '/api/login', { login: 'chief', password: 'pw-c', role: 'SHIFT_LEAD', create: true })).json();
  return post(base, '/api/login', { login: 'dispatcher', password: 'pw-d', role: 'DISPATCHER', room: lead.room, pin: lead.pin });
};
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

describe('данные слайда «архитектура»', () => {
  let app;
  afterEach(async () => { vi.restoreAllMocks(); await app?.close(); app = null; resetWeatherOverrides(); });

  it('вызов AOG проходит сервер, ядро, телефон инженера и журнал', async () => {
    vi.spyOn(Math, 'random').mockImplementation(mulberry(8));
    const lines = [];
    const t0 = performance.now();
    const mark = [];
    const step = (what) => mark.push({ what, ms: Math.round((performance.now() - t0) * 10) / 10 });
    const store = openStore();
    store.putUser('dispatcher', hashPassword('pw-d'), 'DISPATCHER');
    store.putUser('chief', hashPassword('pw-c'), 'SHIFT_LEAD');
    app = createApp({
      store, engineerPin: '4321', secret: 'slide-secret', openStand: false,
      // Стенд слайда — Шереметьево, бригаду назначает ядро автоматически.
      createEngine: () => {
        const e = new ShiftEngine({ airfieldMode: 'SVO' });
        e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
        return e;
      },
      restoreEngine: s => ShiftEngine.restore(s), publishMs: 50,
      log: createLogger({ level: 'info', format: 'json', write: l => lines.push({ ms: Math.round((performance.now() - t0) * 10) / 10, line: l.trim() }) })
    });
    const port = await app.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${port}`, ws = `ws://127.0.0.1:${port}/ws`;

    step('POST /api/login');
    const d = await (await (await deskLogin(base))).json();
    const desk = await connect(ws, d.token);
    await desk.next(m => m.t === 'ready');
    await desk.next(m => m.t === 'state');
    step('WS: смена открыта');

    const task = {
      id: 'AOG-204', standId: STAND, standLabel: `Стоянка ${STAND.replace('STAND_', '')}`, aircraftType: 'Airbus A350-900', categoryCode: 'B1',
      categoryLabel: 'ATA 32 шасси', defectLabel: 'ATA 32 шасси', priority: 'AOG', status: 'QUEUED', crew: [], arrivedCount: 0, maxEtaMinutes: 0,
      slaLimitMinutes: 15, withinSla: true, createdAt: '', elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 40,
      requiredCrew: [{ categoryCode: 'B1', count: 1 }]
    };
    step('WS: CREATE_CALL');
    desk.send({ t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task } });
    const ack = await desk.next(m => m.t === 'ack' && m.id === 1);
    step('ack');
    const st = await desk.next(m => m.t === 'state' && m.state.tasks.some(t => t.id === task.id && t.crew.length));
    step('ядро назначило');
    const t = st.state.tasks.find(x => x.id === task.id);
    const member = t.crew[0];

    const ext = `${d.room}-${member.workerId.replace(/^w-/, '').toUpperCase()}`;
    const e = await (await post(base, '/api/login', { login: ext, password: '4321' })).json();
    const eng = await connect(ws, e.token);
    await eng.next(m => m.t === 'ready');
    const view = await eng.next(m => m.t === 'snapshot' && m.notifications.some(n => n.status === 'SENT'));
    step('телефон: вызов пришёл');
    const n = view.notifications.find(x => x.status === 'SENT');
    eng.send({ t: 'respond', notificationId: n.id, accept: true });
    await desk.next(m => m.t === 'state' && m.state.notifications.some(x => x.id === n.id && x.status === 'ACCEPTED'));
    step('«Принял»');

    const auth = { headers: { authorization: `Bearer ${d.token}` } };
    const decisions = await (await fetch(base + `/api/decisions?task=${task.id}`, auth)).json();
    const timeline = await (await fetch(base + '/api/timeline?limit=20', auth)).json();
    const metrics = await (await fetch(base + '/api/metrics')).text();
    desk.close(); eng.close();

    expect(ack.ok).toBe(true);
    expect(decisions.length).toBeGreaterThan(0);
    if (!process.env.WRITE_SLIDES) return;
    writeFileSync('docs/presentation_xi/build/slide_trace.json', JSON.stringify({
      room: d.room, task: { id: task.id, stand: task.standLabel, aircraft: task.aircraftType, priority: task.priority },
      member: { name: member.workerName, cat: member.categoryCode, eta: member.etaMinutes, vehicle: member.vehicleLabel, from: member.startLocationText },
      steps: mark, log: lines, decisions, timeline,
      metrics: metrics.split('\n').filter(l => /^lineops_(commands|decisions|http_requests)_total/.test(l))
    }, null, 1));
  });
});
