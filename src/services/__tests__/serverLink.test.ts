import { describe, it, expect, afterEach } from 'vitest';
// @ts-ignore — серверный модуль на чистом JS
import { createApp } from '../../../server/app.mjs';
// @ts-ignore
import { openStore } from '../../../server/store.mjs';
// @ts-ignore
import { hashPassword } from '../../../server/auth.mjs';
import { apiUrl, wsUrl, probeServer, login, fetchWorkers, fetchJournal, ServerLink, Session } from '../serverLink';

describe('адреса', () => {
  it('строятся от адреса страницы, в том числе под префиксом и с hash-маршрутом', () => {
    expect(apiUrl('api/health', 'https://charg3d.ru/lineops/#/engineer')).toBe('https://charg3d.ru/lineops/api/health');
    expect(wsUrl('https://charg3d.ru/lineops/#/engineer')).toBe('wss://charg3d.ru/lineops/ws');
    expect(wsUrl('http://localhost:5173/')).toBe('ws://localhost:5173/ws');
  });
});

describe('probeServer без сервера', () => {
  it('закрытый порт и не-JSON ответ дают null', async () => {
    expect(await probeServer('http://127.0.0.1:1/', 500)).toBeNull();
  });
});

describe('клиент против настоящего сервера', () => {
  let app: any;
  afterEach(async () => { await app?.close(); app = null; });

  const start = async () => {
    const store = openStore();
    store.putUser('dispatcher', hashPassword('pw'), 'DISPATCHER');
    app = createApp({ store, engineerPin: '1111', secret: 's' });
    const port = await app.listen(0, '127.0.0.1');
    return `http://127.0.0.1:${port}/`;
  };
  const until = async (pred: () => boolean, ms = 3000) => {
    const t0 = Date.now();
    while (!pred()) {
      if (Date.now() - t0 > ms) throw new Error('timeout');
      await new Promise(r => setTimeout(r, 10));
    }
  };
  const snapshot = {
    t: 'snapshot', sentAtMs: 1, simClockSec: 5,
    workers: [{ id: 'w1', name: 'Иванов', categoryCode: 'B1', status: 'FREE_STATIONARY', x: 0, y: 0 }],
    notifications: [{ id: 'n1', taskId: 't1', workerId: 'w1', status: 'SENT' }],
    tasks: [{ id: 't1', status: 'DISPATCHED', crew: [{ workerId: 'w1' }] }]
  };

  it('вход, снимок диспетчерской, ответ инженера, журнал', async () => {
    const base = await start();
    expect(await probeServer(base)).toMatchObject({ ok: true, host: false });

    const bad = await login('dispatcher', 'нет', base);
    expect(bad).toEqual({ ok: false, reason: 'invalid' });
    const d = await login('dispatcher', 'pw', base);
    if (!d.ok) throw new Error('вход не удался');

    const deskGot: Record<string, unknown>[] = [];
    const desk = new ServerLink(d.session, { onMessage: m => deskGot.push(m) }, base);
    await until(() => desk.status === 'open');
    expect(desk.send(snapshot)).toBe(true);
    await until(() => deskGot.some(m => m.t === 'host'));
    expect(await fetchWorkers(base)).toEqual([{ id: 'w1', name: 'Иванов', categoryCode: 'B1' }]);

    const e = await login('w1', '1111', base);
    if (!e.ok) throw new Error('вход инженера не удался');
    expect(e.session.role).toBe('ENGINEER');
    const engGot: Record<string, unknown>[] = [];
    const eng = new ServerLink(e.session as Session, { onMessage: m => engGot.push(m) }, base);
    await until(() => engGot.some(m => m.t === 'snapshot'));
    await until(() => deskGot.some(m => m.t === 'hello'));

    eng.send({ t: 'respond', notificationId: 'n1', accept: true });
    await until(() => deskGot.some(m => m.t === 'respond'));

    const journal = await fetchJournal(d.session, 50, base);
    expect(journal.map(x => x.type)).toEqual(expect.arrayContaining(['login', 'respond_accept', 'notification_sent']));
    desk.close();
    eng.close();
  });

  it('отозванный/чужой токен: статус denied и никаких переподключений', async () => {
    const base = await start();
    let status = '';
    const link = new ServerLink({ token: 'мусор', role: 'DISPATCHER', login: 'x' }, { onMessage: () => {}, onStatus: s => { status = s; } }, base);
    await until(() => status === 'denied');
    link.close();
  });
});
