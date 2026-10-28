import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { startRelay } from './relay.mjs';
import { LineProxyClient, tunnelFetch } from '../../src/lineproxy/client';
import { newPsk } from '../../src/lineproxy/protocol';

const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

/** Поддельный сервер смены: /api/health, /api/echo (эхо тела и заголовков), сокет /ws с эхом */
const fakeLineOps = async (tag = 'A') => {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', d => chunks.push(d));
    req.on('end', () => {
      seen.push({ url: req.url, headers: req.headers });
      res.setHeader('content-type', 'application/json');
      res.setHeader('set-cookie', 'secret=1');
      if (req.url === '/api/health') return void res.end(JSON.stringify({ ok: true, tag }));
      if (req.url.startsWith('/api/echo')) return void res.end(JSON.stringify({ tag, method: req.method, url: req.url, body: Buffer.concat(chunks).toString(), auth: req.headers.authorization ?? null, cookie: req.headers.cookie ?? null }));
      res.statusCode = 404; res.end('{}');
    });
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/ws') return void socket.destroy();
    wss.handleUpgrade(req, socket, head, ws => {
      ws.send(JSON.stringify({ t: 'hello', tag }));
      ws.on('message', d => ws.send(`эхо:${d}`));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const stop = () => new Promise(r => { for (const c of wss.clients) c.terminate(); server.close(() => r()); server.closeAllConnections?.(); });
  cleanups.push(stop);
  return { port, url: `http://127.0.0.1:${port}/`, seen, stop };
};

const setup = async ({ upstreams, psk = newPsk() } = {}) => {
  const relay = await startRelay({ port: 0, host: '127.0.0.1', keys: [{ name: 'тест', psk }], upstreams });
  cleanups.push(() => relay.close());
  const client = new LineProxyClient({ host: '127.0.0.1', port: relay.port, tls: false, key: psk, name: 'тест' });
  cleanups.push(() => client.close());
  return { relay, client, psk };
};

const json = async res => res.json();

describe('LineProxy: узел и клиент на настоящих сокетах', () => {
  it('HTTP через туннель: метод, путь, тело и заголовок авторизации доходят, чужие заголовки нет', async () => {
    const up = await fakeLineOps('A');
    const { client } = await setup({ upstreams: [up.url] });
    const res = await tunnelFetch(client, '/api/echo?x=1', { method: 'POST', headers: { authorization: 'Bearer T0K', 'content-type': 'application/json', cookie: 'sid=1', 'x-evil': 'y' }, body: '{"a":"привет"}' });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body).toMatchObject({ tag: 'A', method: 'POST', url: '/api/echo?x=1', body: '{"a":"привет"}', auth: 'Bearer T0K', cookie: null });
    // ответ: безопасные заголовки проходят, set-cookie сервера смены — нет
    expect(res.headers.get('content-type')).toContain('json');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(up.seen.at(-1).headers['x-evil']).toBeUndefined();
    expect(up.seen.at(-1).headers['x-forwarded-for']).toBeTruthy();
  });

  it('WebSocket через туннель: сообщения идут в обе стороны, закрытие доходит', async () => {
    const up = await fakeLineOps('A');
    const { client } = await setup({ upstreams: [up.url] });
    const sock = client.openSocket('/ws');
    const got = [];
    sock.onmessage = ev => got.push(ev.data);
    const closed = new Promise(r => { sock.onclose = ev => r(ev.code); });
    await new Promise((resolve, reject) => { sock.onopen = resolve; sock.onerror = () => reject(new Error('сокет не открылся')); });
    await new Promise(r => setTimeout(r, 150));
    sock.send('один');
    await new Promise(r => setTimeout(r, 150));
    expect(got.some(m => m.includes('"hello"'))).toBe(true);
    expect(got).toContain('эхо:один');
    sock.close();
    expect(await closed).toBe(1000);
  });

  it('узел не открытый прокси: чужие пути, обход каталогов и посторонние сокеты запрещены', async () => {
    const up = await fakeLineOps('A');
    const { client } = await setup({ upstreams: [up.url] });
    await expect(client.request('GET', '/etc/passwd')).rejects.toThrow(/не разрешён/);
    await expect(client.request('GET', '/api/../secret')).rejects.toThrow(/не разрешён/);
    await expect(client.request('PATCH', '/api/echo')).rejects.toThrow(/не разрешён/);
    const sock = client.openSocket('/admin');
    expect(await new Promise(r => { sock.onclose = ev => r(ev.code); })).toBe(1011);
    expect(up.seen.some(s => s.url === '/etc/passwd' || s.url.includes('..'))).toBe(false);
  });

  it('неверный ключ: узел молчит, клиент получает понятную ошибку, а не данные', async () => {
    const up = await fakeLineOps('A');
    const { relay } = await setup({ upstreams: [up.url] });
    const bad = new LineProxyClient({ host: '127.0.0.1', port: relay.port, tls: false, key: newPsk(), name: 'чужой' });
    cleanups.push(() => bad.close());
    await expect(bad.ready()).rejects.toThrow(/проверьте адрес, порт и ключ/);
    expect(relay.stats.rejected).toBeGreaterThan(0);
    expect(relay.stats.requests).toBe(0);
    expect(bad.state).toBe('closed');
  }, 15000);

  it('переключение серверов смены: первый упал — запрос и сокет идут на второй, без вмешательства клиента', async () => {
    const a = await fakeLineOps('A');
    const b = await fakeLineOps('B');
    const { client, relay } = await setup({ upstreams: [a.url, b.url] });
    expect((await json(await tunnelFetch(client, '/api/echo'))).tag).toBe('A');
    await a.stop();
    // узел ещё не заметил (проверка раз в 5 с): первый запрос сам повторяется на втором
    expect((await json(await tunnelFetch(client, '/api/echo'))).tag).toBe('B');
    expect(relay.stats.failovers).toBeGreaterThan(0);
    const sock = client.openSocket('/ws');
    const first = await new Promise(r => { sock.onmessage = ev => r(ev.data); });
    expect(first).toContain('"tag":"B"');
    sock.close();
  });

  it('все серверы смены недоступны: честная ошибка, туннель остаётся живым', async () => {
    const a = await fakeLineOps('A');
    const { client } = await setup({ upstreams: [a.url] });
    await a.stop();
    await expect(client.request('GET', '/api/echo')).rejects.toThrow(/не отвечает/);
    expect(client.state).toBe('ready');
  });

  it('обрыв узла: ожидающий сокет получает закрытие 1006, туннель поднимается заново', async () => {
    const up = await fakeLineOps('A');
    const psk = newPsk();
    const relay1 = await startRelay({ port: 0, host: '127.0.0.1', keys: [{ name: 'k', psk }], upstreams: [up.url] });
    const client = new LineProxyClient({ host: '127.0.0.1', port: relay1.port, tls: false, key: psk, name: 'k' });
    cleanups.push(() => client.close());
    const sock = client.openSocket('/ws');
    await new Promise(r => { sock.onopen = r; });
    const closed = new Promise(r => { sock.onclose = ev => r(ev.code); });
    await relay1.close();
    expect(await closed).toBe(1006);
    expect(client.state).toBe('closed');
    // узел вернулся на том же порту — клиент поднимает туннель сам при следующем запросе
    const relay2 = await startRelay({ port: relay1.port, host: '127.0.0.1', keys: [{ name: 'k', psk }], upstreams: [up.url] });
    cleanups.push(() => relay2.close());
    expect((await json(await tunnelFetch(client, '/api/echo'))).tag).toBe('A');
  });

  it('здоровье узла отдаётся без секретов: адреса серверов без логинов и паролей', async () => {
    const up = await fakeLineOps('A');
    const secret = `http://user:pass@127.0.0.1:${up.port}/`;
    const { relay } = await setup({ upstreams: [secret] });
    const res = await fetch(`http://127.0.0.1:${relay.port}/lp/health`);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(JSON.stringify(body)).not.toContain('pass');
    expect(body.upstreams[0].up).toBe(true);
  });
});
