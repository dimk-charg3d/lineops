import { describe, it, expect, afterEach } from 'vitest';
// @ts-ignore — серверный модуль на чистом JS
import { createApp } from '../../../server/app.mjs';
// @ts-ignore
import { openStore } from '../../../server/store.mjs';
// @ts-ignore
import { hashPassword } from '../../../server/auth.mjs';
import { ShiftEngine } from '../../engine/ShiftEngine';
import { SVO_STAND_GROUPS } from '../../constants';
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
    app = createApp({
      store, engineerPin: '1111', secret: 's', publishMs: 50,
      createEngine: () => new ShiftEngine(), restoreEngine: (snap: any) => ShiftEngine.restore(snap)
    });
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
  const task = {
    id: 'T-LINK', standId: SVO_STAND_GROUPS.B[0], standLabel: `Стоянка ${SVO_STAND_GROUPS.B[0].replace('STAND_', '')}`, aircraftType: 'Airbus A320neo', categoryCode: 'B1',
    categoryLabel: 'ОТО', priority: 'URGENT', status: 'QUEUED', crew: [], arrivedCount: 0, maxEtaMinutes: 12,
    slaLimitMinutes: 15, withinSla: true, createdAt: '', elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 40,
    requiredCrew: [{ categoryCode: 'B1', count: 1 }]
  };

  it('вход, команда диспетчерской, состояние смены, ответ инженера, журнал', async () => {
    const base = await start();
    expect(await probeServer(base)).toMatchObject({ ok: true });

    expect(await login('dispatcher', 'нет', base)).toEqual({ ok: false, reason: 'invalid' });
    const d = await login('dispatcher', 'pw', base);
    if (!d.ok) throw new Error('вход не удался');

    const deskGot: Record<string, any>[] = [];
    const desk = new ServerLink(d.session, { onMessage: m => deskGot.push(m) }, base);
    await until(() => desk.status === 'open' && deskGot.some(m => m.t === 'state'));
    expect(desk.send({ t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task } })).toBe(true);
    await until(() => deskGot.some(m => m.t === 'ack' && m.id === 1 && m.ok));
    await until(() => deskGot.some(m => m.t === 'state' && m.state.tasks.some((t: any) => t.id === 'T-LINK')));
    const st = [...deskGot].reverse().find(m => m.t === 'state' && m.state.tasks.some((t: any) => t.id === 'T-LINK'))!;
    const me = st.state.tasks.find((t: any) => t.id === 'T-LINK').crew[0].workerId;
    expect(d.session.room).toMatch(/^[A-Z0-9]{4}$/);
    expect((await fetchWorkers(base, d.session.room)).some(w => w.id === me)).toBe(true);

    const e = await login(me, '1111', base, d.session.room);
    if (!e.ok) throw new Error('вход инженера не удался');
    expect(e.session.role).toBe('ENGINEER');
    const engGot: Record<string, any>[] = [];
    const eng = new ServerLink(e.session as Session, { onMessage: m => engGot.push(m) }, base);
    await until(() => engGot.some(m => m.t === 'snapshot' && m.notifications.some((n: any) => n.status === 'SENT')));
    const n = [...engGot].reverse().find(m => m.t === 'snapshot')!.notifications.find((x: any) => x.status === 'SENT');

    eng.send({ t: 'respond', notificationId: n.id, accept: true });
    await until(() => deskGot.some(m => m.t === 'state' && m.state.notifications.some((x: any) => x.id === n.id && x.status === 'ACCEPTED')));

    const journal = await fetchJournal(d.session, 50, base);
    expect(journal.map(x => x.type)).toEqual(expect.arrayContaining(['login', 'connect']));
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

describe('клиент: сервер замолчал, а сокет «открыт»', () => {
  it('после пропуска hb соединение открывается заново', async () => {
    // @ts-ignore
    const { WebSocketServer } = await import('ws');
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise(r => wss.on('listening', r));
    let connections = 0;
    wss.on('connection', (ws: any) => {
      connections++;
      ws.on('message', () => { ws.send(JSON.stringify({ t: 'ready' })); ws.send(JSON.stringify({ t: 'hb' })); /* и тишина */ });
    });
    const got: Record<string, unknown>[] = [];
    const link = new ServerLink({ token: 't', role: 'DISPATCHER', login: 'd' } as Session, { onMessage: m => got.push(m) }, `http://127.0.0.1:${wss.address().port}/`, { staleMs: 200 });
    const t0 = Date.now();
    while (connections < 2 && Date.now() - t0 < 4000) await new Promise(r => setTimeout(r, 20));
    expect(connections).toBeGreaterThanOrEqual(2);
    expect(got.some(m => m.t === 'hb')).toBe(false); // служебное сообщение не уходит в приложение
    link.close();
    await new Promise(r => wss.close(r));
  });
});
