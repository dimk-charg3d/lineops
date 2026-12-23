import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { connect } from 'node:net';
import { WebSocket } from 'ws';
import { LineProxyClient, tunnelFetch } from '../src/lineproxy/client';
import { parseLink } from '../src/lineproxy/protocol';

/** Быстрая проверка, что на host:port кто-то слушает: без узла тест не должен падать */
function canConnect(host: string, port: number, timeoutMs = 500): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect({ host, port });
    const done = (ok: boolean) => { socket.removeAllListeners(); socket.destroy(); resolve(ok); };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

describe('LineProxy local offline messenger E2E test', () => {
  const cfgPath = resolve('.lineops-run/lineproxy.json');
  if (!existsSync(cfgPath)) {
    it.skip('LineProxy config not found (.lineops-run/lineproxy.json)', () => {});
    return;
  }

  const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  const key = cfg.keys[0].key;
  const lpPort = cfg.port || 8443;
  const lpHost = '127.0.0.1';
  const srvPort = 8787;

  // Конфиг может остаться от прошлого запуска, а узел и сервер смены уже не слушать порт:
  // тогда тест пропускается с понятной причиной, а не падает на ECONNREFUSED
  let lpAvailable = false;
  let srvAvailable = false;
  beforeAll(async () => {
    lpAvailable = await canConnect(lpHost, lpPort);
    srvAvailable = await canConnect(lpHost, srvPort);
  });

  let client: LineProxyClient | null = null;
  let dispatcherWs: WebSocket | null = null;
  let engineerWs: any = null;

  let roomCode = '';
  let deskToken = '';
  let engineerToken = '';
  let selectedWorker: any = null;

  afterAll(() => {
    if (dispatcherWs && dispatcherWs.readyState === WebSocket.OPEN) dispatcherWs.close();
    if (engineerWs) engineerWs.close();
    if (client) client.close();
  });

  it('1. Connects to local LineProxy without internet access and checks health', async ctx => {
    if (!lpAvailable) return ctx.skip(`LineProxy не слушает ${lpHost}:${lpPort} — поднимите локальный узел`);
    const link = `lineproxy://${lpHost}:${lpPort}?k=${key}&n=LocalTest`;
    const target = parseLink(link);
    expect(target).toBeTruthy();
    expect(target.host).toBe(lpHost);
    expect(target.port).toBe(lpPort);

    client = new LineProxyClient(target);
    expect(client).toBeDefined();

    // Healthcheck via LineProxy HTTP tunnel
    const res = await tunnelFetch(client, '/api/health');
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);

    // Get shift room
    const roomRes = await tunnelFetch(client, '/api/rooms', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({})
    });
    if (roomRes.ok) {
      const rData = await roomRes.json();
      roomCode = rData.room;
      deskToken = rData.token;
    } else {
      const logRes = await tunnelFetch(client, '/api/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          login: 'chief',
          password: 'demo',
          role: 'SHIFT_LEAD',
          create: true,
          pin: '11111'
        })
      });
      const logData = await logRes.json();
      roomCode = logData.room;
      deskToken = logData.token;
    }
    expect(roomCode).toBeTruthy();
    expect(deskToken).toBeTruthy();
  });

  it('2. Authenticates mobile engineer via LineProxy tunnel', async ctx => {
    if (!lpAvailable) return ctx.skip(`LineProxy не слушает ${lpHost}:${lpPort} — поднимите локальный узел`);
    expect(client).toBeTruthy();
    const res = await tunnelFetch(client, `/api/workers?room=${encodeURIComponent(roomCode)}`);
    expect(res.status).toBe(200);
    const workers = await res.json();
    expect(Array.isArray(workers)).toBe(true);
    expect(workers.length).toBeGreaterThan(0);
    selectedWorker = workers[0];

    // Engineer login via tunnel
    let logged = false;
    for (const pin of ['demo', '11111', '12345', '77777']) {
      const eRes = await tunnelFetch(client, '/api/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          login: selectedWorker.id,
          password: pin,
          room: roomCode
        })
      });
      if (eRes.ok) {
        const eData = await eRes.json();
        engineerToken = eData.token;
        logged = true;
        break;
      }
    }
    expect(logged).toBe(true);
    expect(engineerToken).toBeTruthy();
  });

  it('3. Runs messenger exchange with read receipts through LineProxy tunnel', async ctx => {
    if (!lpAvailable) return ctx.skip(`LineProxy не слушает ${lpHost}:${lpPort} — поднимите локальный узел`);
    if (!srvAvailable) return ctx.skip(`сервер смены не слушает ${lpHost}:${srvPort} — поднимите backend`);
    expect(client).toBeTruthy();

    // 1. Open Desktop Dispatcher WebSocket directly to backend
    dispatcherWs = new WebSocket(`ws://127.0.0.1:${srvPort}/ws`);
    await new Promise<void>((resolve, reject) => {
      dispatcherWs!.on('open', () => resolve());
      dispatcherWs!.on('error', reject);
    });

    const deskMessages: any[] = [];
    dispatcherWs.on('message', data => {
      try {
        deskMessages.push(JSON.parse(data.toString()));
      } catch {}
    });

    // Authenticate Dispatcher
    dispatcherWs.send(JSON.stringify({ t: 'auth', token: deskToken }));
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Dispatcher auth timeout')), 3000);
      const check = setInterval(() => {
        if (deskMessages.some(m => m.t === 'ready')) {
          clearInterval(check);
          clearTimeout(timeout);
          resolve();
        }
      }, 50);
    });

    // 2. Open Mobile Engineer WebSocket through LineProxy tunnel
    engineerWs = client!.openSocket('/ws');
    await new Promise<void>((resolve, reject) => {
      engineerWs.onopen = () => resolve();
      engineerWs.onerror = () => reject(new Error('Engineer socket failed to open via tunnel'));
    });

    const engMessages: any[] = [];
    engineerWs.onmessage = (ev: any) => {
      try {
        engMessages.push(JSON.parse(ev.data));
      } catch {}
    };

    // Authenticate Engineer through tunnel
    engineerWs.send(JSON.stringify({ t: 'auth', token: engineerToken }));
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Engineer auth timeout')), 3000);
      const check = setInterval(() => {
        if (engMessages.some(m => m.t === 'ready')) {
          clearInterval(check);
          clearTimeout(timeout);
          resolve();
        }
      }, 50);
    });

    // 3. Dispatcher sends message to «Общий эфир»
    const broadcastMsgId = 'msg-' + Date.now();
    dispatcherWs.send(JSON.stringify({
      t: 'chat_msg',
      message: {
        id: broadcastMsgId,
        recipientId: 'all',
        text: 'Тест шифрованного туннеля LineProxy в локальной сети',
        senderName: 'Диспетчер ОТО',
        senderId: 'desk'
      }
    }));

    // Verify Engineer receives it via tunnel
    let engReceived = false;
    for (let i = 0; i < 30; i++) {
      if (engMessages.some(m => m.t === 'chat_msg' && m.message?.id === broadcastMsgId)) {
        engReceived = true;
        break;
      }
      await new Promise(r => setTimeout(r, 50));
    }
    expect(engReceived).toBe(true);

    // 4. Engineer marks message as read through LineProxy tunnel
    engineerWs.send(JSON.stringify({
      t: 'chat_read',
      contactId: 'all'
    }));

    // Verify Dispatcher sees delivery receipt (read: true / 2 checkmarks)
    let deskSawRead = false;
    for (let i = 0; i < 30; i++) {
      if (deskMessages.some(m => m.t === 'chat_read' && (m.contactId === 'all' || m.ids?.includes(broadcastMsgId)))) {
        deskSawRead = true;
        break;
      }
      await new Promise(r => setTimeout(r, 50));
    }
    expect(deskSawRead).toBe(true);

    // 5. Reverse communication: Engineer -> "Диспетчерская" (desk) -> Dispatcher via tunnel
    const engMsgId = 'eng-msg-' + Date.now();
    engineerWs.send(JSON.stringify({
      t: 'chat_msg',
      message: {
        id: engMsgId,
        recipientId: 'desk',
        text: 'Диспетчер, сигнал принят через зашифрованный туннель LineProxy!',
        senderName: selectedWorker.name,
        senderId: selectedWorker.id
      }
    }));

    let deskSawEngMsg = false;
    for (let i = 0; i < 30; i++) {
      if (deskMessages.some(m => m.t === 'chat_msg' && m.message?.id === engMsgId)) {
        deskSawEngMsg = true;
        break;
      }
      await new Promise(r => setTimeout(r, 50));
    }
    expect(deskSawEngMsg).toBe(true);
  });
});
