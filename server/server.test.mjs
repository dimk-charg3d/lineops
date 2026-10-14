import { describe, it, expect, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { hashPassword, signToken, verifyPassword, verifyToken } from './auth.mjs';
import { Hub, HOST_STALE_MS, ROLES } from './hub.mjs';
import { openStore } from './store.mjs';
import { createApp } from './app.mjs';

const notif = (over = {}) => ({ id: 'n1', taskId: 't1', workerId: 'w1', status: 'SENT', standLabel: '12', etaMinutes: 4, ...over });
const snap = (over = {}) => ({
  t: 'snapshot', sentAtMs: 1, simClockSec: 100,
  workers: [{ id: 'w1', name: 'Иванов', categoryCode: 'B1', status: 'IN_TRANSIT', x: 1, y: 2 }, { id: 'w2', name: 'Петров', categoryCode: 'B2', status: 'FREE_STATIONARY', x: 3, y: 4 }],
  notifications: [notif(), notif({ id: 'n2', workerId: 'w2', taskId: 't2' })],
  tasks: [{ id: 't1', status: 'DISPATCHED', crew: [{ workerId: 'w1' }] }, { id: 't2', status: 'DISPATCHED', crew: [{ workerId: 'w2' }] }],
  ...over
});
const fake = (role, login, workerId = null) => {
  const c = { role, login, workerId, got: [], send(m) { c.got.push(m); } };
  return c;
};

describe('пароли и токены', () => {
  it('пароль проверяется по хэшу, хэш содержит соль', () => {
    const h = hashPassword('секрет');
    expect(h).not.toContain('секрет');
    expect(verifyPassword('секрет', h)).toBe(true);
    expect(verifyPassword('секрет!', h)).toBe(false);
    expect(hashPassword('секрет')).not.toBe(h);
  });
  it('токен: подпись, срок и подделка', () => {
    const t = signToken({ login: 'a', role: 'DISPATCHER' }, 's', 60, 1_000_000);
    expect(verifyToken(t, 's', 1_000_000)?.login).toBe('a');
    expect(verifyToken(t, 'другой', 1_000_000)).toBeNull();
    expect(verifyToken(t, 's', 1_000_000 + 61_000)).toBeNull();
    const [body, sig] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ login: 'a', role: 'SHIFT_LEAD', exp: 9e9 })).toString('base64url');
    expect(verifyToken(`${forged}.${sig}`, 's', 1_000_000)).toBeNull();
    expect(verifyToken(body, 's')).toBeNull();
    expect(verifyToken(undefined, 's')).toBeNull();
  });
});

describe('хаб: правила маршрутизации', () => {
  const setup = () => {
    let t = 1000;
    const store = openStore();
    const hub = new Hub({ store, now: () => t });
    return { hub, store, tick: ms => { t += ms; } };
  };

  it('инженер получает только себя, свои вызовы и свои задачи', () => {
    const { hub } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    const eng = fake(ROLES.ENGINEER, 'w1', 'w1');
    hub.addClient(desk);
    hub.onMessage(desk, snap());
    hub.addClient(eng);
    const s = eng.got.find(m => m.t === 'snapshot');
    expect(s.workers.map(w => w.id)).toEqual(['w1']);
    expect(s.notifications.map(n => n.id)).toEqual(['n1']);
    expect(s.tasks.map(x => x.id)).toEqual(['t1']);
  });

  it('вход и выход инженера доходят до диспетчерской как hello/bye', () => {
    const { hub } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    hub.addClient(desk);
    hub.onMessage(desk, snap());
    const eng = fake(ROLES.ENGINEER, 'w1', 'w1');
    hub.addClient(eng);
    expect(desk.got).toContainEqual({ t: 'hello', workerId: 'w1' });
    hub.removeClient(eng);
    expect(desk.got).toContainEqual({ t: 'bye', workerId: 'w1' });
  });

  it('инженер, пришедший раньше диспетчерской, отмечается, когда та появляется', () => {
    const { hub } = setup();
    const eng = fake(ROLES.ENGINEER, 'w1', 'w1');
    hub.addClient(eng);
    const desk = fake(ROLES.DISPATCHER, 'd');
    hub.addClient(desk);
    hub.onMessage(desk, snap());
    expect(desk.got).toContainEqual({ t: 'hello', workerId: 'w1' });
  });

  it('ответ принимается только на свой вызов в статусе SENT', () => {
    const { hub } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    const eng = fake(ROLES.ENGINEER, 'w1', 'w1');
    hub.addClient(desk);
    hub.onMessage(desk, snap({ notifications: [notif(), notif({ id: 'n2', workerId: 'w2' }), notif({ id: 'n3', status: 'ACCEPTED' })] }));
    hub.addClient(eng);

    hub.onMessage(eng, { t: 'respond', notificationId: 'n2', accept: true });
    expect(eng.got.at(-1)).toEqual({ t: 'error', code: 'not_yours' });

    hub.onMessage(eng, { t: 'respond', notificationId: 'n3', accept: true });
    expect(eng.got.at(-1)).toEqual({ t: 'error', code: 'not_pending' });

    hub.onMessage(eng, { t: 'respond', notificationId: 'n1', accept: false });
    expect(desk.got).toContainEqual({ t: 'respond', notificationId: 'n1', accept: false, workerId: 'w1' });
  });

  it('вторая диспетчерская не перехватывает ведение, пока первая жива', () => {
    const { hub, tick } = setup();
    const a = fake(ROLES.DISPATCHER, 'a');
    const b = fake(ROLES.SHIFT_LEAD, 'b');
    hub.addClient(a); hub.addClient(b);
    hub.onMessage(a, snap());
    hub.onMessage(b, snap());
    expect(b.got).toContainEqual({ t: 'error', code: 'not_host' });
    tick(HOST_STALE_MS + 1);
    hub.onMessage(b, snap());
    expect(b.got).toContainEqual({ t: 'host', online: true });
    expect(hub.host).toBe(b);
  });

  it('при уходе ведущей инженеры узнают, что диспетчерской нет, и ответ отклоняется', () => {
    const { hub } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    const eng = fake(ROLES.ENGINEER, 'w1', 'w1');
    hub.addClient(desk); hub.onMessage(desk, snap()); hub.addClient(eng);
    hub.removeClient(desk);
    expect(eng.got.at(-1)).toEqual({ t: 'host', online: false });
    hub.onMessage(eng, { t: 'respond', notificationId: 'n1', accept: true });
    expect(eng.got.at(-1)).toEqual({ t: 'error', code: 'no_dispatcher' });
  });

  it('некорректный снимок отвергается и не затирает состояние', () => {
    const { hub } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    hub.addClient(desk);
    hub.onMessage(desk, snap());
    hub.onMessage(desk, { t: 'snapshot', workers: 'нет' });
    expect(desk.got.at(-1)).toEqual({ t: 'error', code: 'bad_snapshot' });
    expect(hub.hasWorker('w1')).toBe(true);
  });

  it('журнал: создание, смена статуса, закрытие задачи; повторный снимок не дублирует', () => {
    const { hub, store } = setup();
    const desk = fake(ROLES.DISPATCHER, 'd');
    hub.addClient(desk);
    hub.onMessage(desk, snap());
    hub.onMessage(desk, snap());
    hub.onMessage(desk, snap({ notifications: [notif({ status: 'ACCEPTED' })], tasks: [{ id: 't1', status: 'WORKING', crew: [{ workerId: 'w1' }] }] }));
    hub.onMessage(desk, snap({ notifications: [], tasks: [] }));
    const types = store.listEvents({ limit: 100 }).map(e => e.type).reverse();
    expect(types.filter(x => x === 'task_created')).toHaveLength(2);
    expect(types).toContain('notification_accepted');
    expect(types).toContain('task_working');
    expect(types.filter(x => x === 'task_closed')).toHaveLength(2);
  });
});

describe('сервер целиком: HTTP и WebSocket', () => {
  let app;
  afterEach(async () => { await app?.close(); app = null; });

  const start = async () => {
    const store = openStore();
    store.putUser('dispatcher', hashPassword('pw-d'), 'DISPATCHER');
    app = createApp({ store, engineerPin: '4321', secret: 'test-secret' });
    const port = await app.listen(0, '127.0.0.1');
    return { base: `http://127.0.0.1:${port}`, ws: `ws://127.0.0.1:${port}/ws`, store };
  };
  const post = (base, path, body) => fetch(base + path, { method: 'POST', body: JSON.stringify(body) });
  const connect = (url, token) => new Promise((resolve, reject) => {
    const s = new WebSocket(url);
    const inbox = [];
    const waiters = [];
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
        const timer = setTimeout(() => rej(new Error('timeout')), 2000);
        waiters.push({ pred, res: m => { clearTimeout(timer); res(m); } });
      }),
      closed: new Promise(r => s.on('close', code => r(code))),
      close: () => s.close()
    };
    s.on('open', () => { if (token) api.send({ t: 'auth', token }); resolve(api); });
    s.on('error', reject);
  });

  it('вход диспетчера, вход инженера по ID и PIN, неверные данные отклоняются', async () => {
    const { base } = await start();
    expect((await post(base, '/api/login', { login: 'dispatcher', password: 'xx' })).status).toBe(401);
    const ok = await post(base, '/api/login', { login: 'dispatcher', password: 'pw-d' });
    expect((await ok.json()).role).toBe('DISPATCHER');
    // сотрудника нет в смене: диспетчерская ещё не прислала снимок
    expect((await post(base, '/api/login', { login: 'w1', password: '4321' })).status).toBe(401);
  });

  it('сквозной сценарий: снимок → инженер → «Принял» → диспетчерская', async () => {
    const { base, ws } = await start();
    const dTok = (await (await post(base, '/api/login', { login: 'dispatcher', password: 'pw-d' })).json()).token;
    const desk = await connect(ws, dTok);
    await desk.next(m => m.t === 'ready');
    desk.send(snap());
    await desk.next(m => m.t === 'host');

    const workers = await (await fetch(base + '/api/workers')).json();
    expect(workers.map(w => w.id)).toEqual(['w1', 'w2']);

    const eTok = (await (await post(base, '/api/login', { login: 'w1', password: '4321' })).json()).token;
    const eng = await connect(ws, eTok);
    const ready = await eng.next(m => m.t === 'ready');
    expect(ready.role).toBe('ENGINEER');
    const view = await eng.next(m => m.t === 'snapshot');
    expect(view.notifications.map(n => n.id)).toEqual(['n1']);
    await desk.next(m => m.t === 'hello' && m.workerId === 'w1');

    eng.send({ t: 'respond', notificationId: 'n1', accept: true });
    const got = await desk.next(m => m.t === 'respond');
    expect(got).toMatchObject({ notificationId: 'n1', accept: true, workerId: 'w1' });
    desk.close(); eng.close();
  });

  it('сокет без токена или с чужим токеном закрывается', async () => {
    const { ws } = await start();
    const s = await connect(ws, signToken({ role: 'SHIFT_LEAD', login: 'x' }, 'не-тот-секрет', 60));
    expect(await s.closed).toBe(4003);
  });

  it('журнал доступен только диспетчерской и содержит вход', async () => {
    const { base } = await start();
    expect((await fetch(base + '/api/journal')).status).toBe(401);
    const tok = (await (await post(base, '/api/login', { login: 'dispatcher', password: 'pw-d' })).json()).token;
    const res = await fetch(base + '/api/journal', { headers: { authorization: `Bearer ${tok}` } });
    const events = await res.json();
    expect(events.map(e => e.type)).toContain('login');
  });

  it('частые попытки входа блокируются', async () => {
    const { base } = await start();
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await post(base, '/api/login', { login: 'dispatcher', password: 'bad' })).status;
    expect(last).toBe(429);
  });

  it('работает за префиксом публикации (/lineops/api/…)', async () => {
    const { base } = await start();
    expect((await fetch(base + '/lineops/api/health')).status).toBe(200);
  });
});
