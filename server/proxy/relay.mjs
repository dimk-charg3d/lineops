/**
 * ============================================================================
 * LINEPROXY: ПРОМЕЖУТОЧНЫЙ УЗЕЛ (RELAY)
 * ----------------------------------------------------------------------------
 * Стоит на VPS между приложением и сервером смены. Принимает шифрованный туннель
 * LineProxy (src/lineproxy/protocol.ts), расшифровывает запросы и пробрасывает
 * их на настоящий сервер LineOps; ответы и сообщения WebSocket идут обратно
 * по тому же туннелю.
 *
 * Чего узел НЕ делает: не становится открытым прокси. Наружу выпускается только
 * то, что нужно приложению: HTTP-запросы к `/api/*` и `/healthz` и один сокет
 * `/ws`. Куда именно — решает список upstream в настройках узла, а не клиент.
 * Узел не знает паролей и токенов: логин, токены и PIN проходят сквозь него как
 * обычные заголовки и в журнал не попадают.
 *
 * Устойчивость: список серверов смены по порядку («локальный», «основной», «запасной»);
 * раз в 5 с каждый проверяется `api/health`, запрос идёт на первый живой, при сбое
 * соединения один повтор на следующий. Неверный или чужой ключ — молчание.
 * ============================================================================
 */
import './env.mjs';
import http from 'node:http';
import https from 'node:https';
import { WebSocketServer, WebSocket } from 'ws';
import {
  acceptHello, keyIdOf, equalBytes, REC, MSG, encodeMsg, decodeMsg, LpError, MAX_MESSAGE
} from '../../src/lineproxy/protocol.ts';

const HELLO_TIMEOUT_MS = 5000;
const IDLE_MS = 70_000;
const PING_MS = 20_000;
const HEALTH_MS = 5000;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_HTTP_PER_SESSION = 8;
const MAX_SOCKETS_PER_SESSION = 4;
const MAX_SESSIONS = 200;
/** Заголовки, которые проходят к серверу смены; остальное отбрасывается */
const FORWARD_REQ = new Set(['authorization', 'content-type', 'accept', 'if-none-match']);
const FORWARD_RES = new Set(['content-type', 'cache-control', 'etag', 'retry-after', 'content-disposition']);
const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE']);

const nowMs = () => Date.now();
const td = new TextDecoder();

/** Адрес без логина и пароля — для журнала и /lp/health */
const redact = u => { const x = new URL(u); x.username = ''; x.password = ''; return x.toString(); };

function normalizeUpstream(raw) {
  const u = new URL(raw);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`upstream: нужен http:// или https://, а не ${u.protocol}`);
  if (!u.pathname.endsWith('/')) u.pathname += '/';
  const auth = u.username ? `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64')}` : null;
  u.username = ''; u.password = '';
  return { base: u, label: redact(u.toString()), basicAuth: auth, up: false, ms: null, checkedAt: 0, fails: 0 };
}

/**
 * @param {{
 *   port: number, host?: string,
 *   keys: { name: string, psk: Uint8Array }[],
 *   upstreams: string[],
 *   tls?: { key: string|Buffer, cert: string|Buffer },
 *   log?: (level: string, msg: string, data?: object) => void
 * }} opts
 */
export async function startRelay(opts) {
  const log = opts.log ?? (() => {});
  const upstreams = opts.upstreams.map(normalizeUpstream);
  if (upstreams.length === 0) throw new Error('Нужен хотя бы один upstream (сервер смены)');
  const keys = opts.keys.map(k => ({ ...k, kid: keyIdOf(k.psk) }));
  if (keys.length === 0) throw new Error('Нужен хотя бы один ключ');
  const lookup = kid => keys.find(k => equalBytes(k.kid, kid))?.psk ?? null;
  const stats = { sessions: 0, rejected: 0, requests: 0, sockets: 0, failovers: 0 };
  /** Неудачные рукопожатия по адресам: простая защита от перебора */
  const misses = new Map();

  // ── Здоровье серверов смены ────────────────────────────────────────────────
  const client = u => (u.protocol === 'https:' ? https : http);
  const probe = up => new Promise(resolve => {
    const t0 = nowMs();
    const req = client(up.base).request(new URL('api/health', up.base), { method: 'GET', timeout: 2000, headers: up.basicAuth ? { authorization: up.basicAuth } : {} }, res => {
      let body = '';
      res.on('data', d => { if (body.length < 4096) body += d; });
      res.on('end', () => resolve(res.statusCode === 200 && /"status"\s*:\s*"ok"|"ok"\s*:\s*true/.test(body) ? nowMs() - t0 : null));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end();
  });
  async function checkAll() {
    await Promise.all(upstreams.map(async up => {
      const ms = await probe(up);
      const was = up.up;
      up.up = ms != null; up.ms = ms; up.checkedAt = nowMs();
      up.fails = ms == null ? up.fails + 1 : 0;
      if (was !== up.up) log('info', up.up ? 'upstream_up' : 'upstream_down', { upstream: up.label });
    }));
  }
  /** Первый живой сервер; если живых нет — первый по списку (пусть попробует и вернёт честную ошибку) */
  const pickUpstream = skip => upstreams.find(u => u.up && u !== skip) ?? upstreams.find(u => u !== skip) ?? upstreams[0];
  await checkAll();
  const healthTimer = setInterval(() => { void checkAll(); }, HEALTH_MS);

  // ── HTTP: здоровье узла ────────────────────────────────────────────────────
  const handler = (req, res) => {
    if (req.method === 'GET' && req.url === '/lp/health') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ok: true, proto: 'lineproxy/1', upstreams: upstreams.map(u => ({ url: u.label, up: u.up, ms: u.ms })), sessions: stats.sessions }));
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  };
  const server = opts.tls ? https.createServer(opts.tls, handler) : http.createServer(handler);
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE + 8192 });
  let live = 0;

  server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/lp' || live >= MAX_SESSIONS) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, ws => onTunnel(ws, req.socket.remoteAddress ?? '?'));
  });

  // ── Один туннель ───────────────────────────────────────────────────────────
  function onTunnel(ws, ip) {
    live++;
    let session = null;
    let lastSeen = nowMs();
    let keyName = '';
    let httpActive = 0;
    const sockets = new Map(); // sid → WebSocket к серверу смены
    let confirmed = false;

    const reject = () => {
      stats.rejected++;
      const m = (misses.get(ip) ?? 0) + 1;
      misses.set(ip, m);
      // Ни ответа, ни подсказки; чем чаще промахи, тем дольше молчим
      setTimeout(() => { try { ws.terminate(); } catch { /* уже закрыт */ } }, Math.min(5000, 200 + m * 300 + Math.random() * 300));
    };
    const helloTimer = setTimeout(() => { if (!confirmed) reject(); }, HELLO_TIMEOUT_MS);
    const send = (type, payload) => { if (ws.readyState === WebSocket.OPEN && session) ws.send(session.seal(type, payload)); };
    const sendMsg = m => { try { send(REC.DATA, encodeMsg(m)); } catch (e) { log('warn', 'send_failed', { err: String(e) }); } };
    const heartbeat = setInterval(() => {
      if (!confirmed) return;
      if (nowMs() - lastSeen > IDLE_MS) { ws.terminate(); return; }
      send(REC.PING, new Uint8Array(0));
    }, PING_MS);

    const cleanup = () => {
      clearTimeout(helloTimer); clearInterval(heartbeat);
      for (const u of sockets.values()) { try { u.close(); } catch { /* закрыт */ } }
      sockets.clear();
      live--;
      if (confirmed) stats.sessions = Math.max(0, stats.sessions - 1);
    };
    ws.on('close', cleanup);
    ws.on('error', () => { /* за ошибкой следует close */ });

    ws.on('message', (data, isBinary) => {
      if (!isBinary) { ws.terminate(); return; }
      const buf = new Uint8Array(Array.isArray(data) ? Buffer.concat(data) : data);
      lastSeen = nowMs();
      if (!session) {
        const acc = acceptHello(buf, lookup);
        if (!acc) { reject(); return; }
        session = acc.session;
        keyName = keys.find(k => equalBytes(k.kid, buf.slice(2, 10)))?.name ?? '';
        ws.send(acc.reply);
        return;
      }
      let rec;
      try { rec = session.open(buf); } catch (e) {
        if (!confirmed) { reject(); return; }
        log('warn', 'bad_record', { code: e instanceof LpError ? e.code : 'error', key: keyName });
        ws.terminate();
        return;
      }
      if (!confirmed) {
        if (rec.type !== REC.FIN) { reject(); return; }
        confirmed = true; clearTimeout(helloTimer); stats.sessions++;
        misses.delete(ip);
        log('info', 'session_open', { key: keyName });
        return;
      }
      if (rec.type === REC.PING) { send(REC.PONG, new Uint8Array(0)); return; }
      if (rec.type === REC.PONG) return;
      if (rec.type === REC.BYE) { ws.close(1000); return; }
      if (rec.type !== REC.DATA) return;
      let msg;
      try { msg = decodeMsg(rec.payload); } catch { ws.terminate(); return; }
      onMessage(msg);
    });

    function onMessage(msg) {
      switch (msg.kind) {
        case MSG.REQ: return void handleRequest(msg);
        case MSG.WS_OPEN: return void handleSocketOpen(msg);
        case MSG.WS_TEXT:
        case MSG.WS_BIN: {
          const u = sockets.get(msg.sid);
          if (u?.readyState === WebSocket.OPEN) u.send(msg.kind === MSG.WS_TEXT ? td.decode(msg.body) : Buffer.from(msg.body), { binary: msg.kind === MSG.WS_BIN });
          return;
        }
        case MSG.WS_CLOSE: {
          const u = sockets.get(msg.sid);
          if (u) { sockets.delete(msg.sid); try { u.close(); } catch { /* закрыт */ } }
          return;
        }
        default: return;
      }
    }

    const err = (sid, code, text) => sendMsg({ kind: MSG.ERR, sid, meta: { code, message: text } });

    /** HTTP: только /api/* и /healthz, только разрешённые методы и заголовки */
    function handleRequest(msg) {
      const m = msg.meta ?? {};
      const method = String(m.m ?? 'GET').toUpperCase();
      const path = String(m.p ?? '');
      if (!HTTP_METHODS.has(method) || !/^\/(api\/[\w\-./%?=&:+,~]*|healthz)$/.test(path) || path.includes('..')) { err(msg.sid, 'forbidden', 'Путь не разрешён узлом'); return; }
      if (httpActive >= MAX_HTTP_PER_SESSION) { err(msg.sid, 'busy', 'Слишком много запросов сразу'); return; }
      httpActive++;
      stats.requests++;
      const headers = {};
      for (const [k, v] of Object.entries(m.h ?? {})) if (FORWARD_REQ.has(k.toLowerCase()) && typeof v === 'string') headers[k.toLowerCase()] = v;
      headers['x-forwarded-for'] = ip;
      const body = msg.body.length ? Buffer.from(msg.body) : null;
      if (body) headers['content-length'] = String(body.length);

      const attempt = (up, retried) => {
        const h = { ...headers };
        if (up.basicAuth && !h.authorization) h.authorization = up.basicAuth;
        const target = new URL(path.slice(1), up.base);
        const req = client(up.base).request(target, { method, headers: h, timeout: REQUEST_TIMEOUT_MS }, res => {
          const chunks = []; let size = 0;
          res.on('data', d => { size += d.length; if (size <= MAX_MESSAGE - 4096) chunks.push(d); });
          res.on('end', () => {
            httpActive--;
            if (size > MAX_MESSAGE - 4096) { err(msg.sid, 'too_big', 'Ответ сервера слишком большой'); return; }
            const rh = {};
            for (const [k, v] of Object.entries(res.headers)) if (FORWARD_RES.has(k) && typeof v === 'string') rh[k] = v;
            sendMsg({ kind: MSG.RES, sid: msg.sid, meta: { s: res.statusCode ?? 502, h: rh }, body: new Uint8Array(Buffer.concat(chunks)) });
          });
        });
        const fail = () => {
          up.up = false;
          const next = retried ? null : pickUpstream(up);
          if (next && next !== up) { stats.failovers++; log('warn', 'failover', { from: up.label, to: next.label }); attempt(next, true); return; }
          httpActive--; err(msg.sid, 'upstream', 'Сервер смены не отвечает');
        };
        req.on('timeout', () => req.destroy());
        req.on('error', fail);
        if (body) req.write(body);
        req.end();
      };
      attempt(pickUpstream(), false);
    }

    /** WebSocket: один путь /ws до сервера смены */
    function handleSocketOpen(msg) {
      const path = String(msg.meta?.p ?? '');
      if (path !== '/ws') { err(msg.sid, 'forbidden', 'Путь сокета не разрешён узлом'); return; }
      if (sockets.size >= MAX_SOCKETS_PER_SESSION || sockets.has(msg.sid)) { err(msg.sid, 'busy', 'Слишком много сокетов'); return; }
      stats.sockets++;
      const open = (up, retried) => {
        const url = new URL('ws', up.base);
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        const u = new WebSocket(url, { headers: { 'x-forwarded-for': ip, ...(up.basicAuth ? { authorization: up.basicAuth } : {}) }, handshakeTimeout: 6000 });
        sockets.set(msg.sid, u);
        let opened = false;
        u.on('open', () => { opened = true; sendMsg({ kind: MSG.WS_OPENED, sid: msg.sid }); });
        u.on('message', (d, isBinary) => {
          const b = new Uint8Array(Array.isArray(d) ? Buffer.concat(d) : d);
          sendMsg({ kind: isBinary ? MSG.WS_BIN : MSG.WS_TEXT, sid: msg.sid, body: b });
        });
        u.on('close', (code) => {
          if (sockets.get(msg.sid) === u) { sockets.delete(msg.sid); sendMsg({ kind: MSG.WS_CLOSE, sid: msg.sid, meta: { code } }); }
        });
        u.on('error', () => {
          if (opened) return; // за ошибкой после открытия идёт close
          up.up = false;
          const next = retried ? null : pickUpstream(up);
          if (sockets.get(msg.sid) === u) sockets.delete(msg.sid);
          if (next && next !== up) { stats.failovers++; open(next, true); return; }
          sendMsg({ kind: MSG.WS_CLOSE, sid: msg.sid, meta: { code: 1006 } });
        });
      };
      open(pickUpstream(), false);
    }
  }

  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(opts.port, opts.host ?? '0.0.0.0', resolve); });
  const port = server.address().port;
  log('info', 'listening', { port, tls: !!opts.tls, upstreams: upstreams.map(u => u.label), keys: keys.map(k => k.name) });

  return {
    port,
    stats,
    upstreams,
    async close() {
      clearInterval(healthTimer);
      for (const c of wss.clients) c.terminate();
      await new Promise(r => server.close(() => r(null)));
    }
  };
}

