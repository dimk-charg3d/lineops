/**
 * HTTP + WebSocket слой LineOps.
 *
 *   GET  /healthz          проверка живости (для контейнера)
 *   GET  /api/health       смена на сервере: часы, сотрудники, вызовы, подключения
 *   GET  /api/workers      сотрудники смены — для экрана входа инженера
 *   POST /api/login        {login, password} → {token, role, login, workerId?}
 *   GET  /api/journal      служебные события: входы, подключения (диспетчерская)
 *   GET  /api/commands     журнал команд: кто, когда, что (диспетчерская)
 *   GET  /api/decisions    решения назначения с аудитом; ?task=ID — по вызову
 *   POST /api/weather/metar погода смены по свежей сводке METAR аэродрома (диспетчерская)
 *   WS   /ws               {t:'auth', token}, затем {t:'cmd', id, cmd} → {t:'ack'};
 *                          сервер присылает {t:'state'} (диспетчерской) или
 *                          {t:'snapshot'} (инженеру)
 *
 * Инженер входит под ID сотрудника и PIN смены. Диспетчер и начальник смены —
 * под учётными записями из базы. Открытый стенд (openStand): диспетчерская и
 * начальник смены входят без пароля — сайт подключается к смене сервера сам,
 * и всё, что происходит на карте, видно в боте, и наоборот.
 */
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { hashPassword, safeEqual, signToken, verifyPassword, verifyToken } from './auth.mjs';
import { ShiftHost, ROLES } from './host.mjs';

const TOKEN_TTL_SEC = 12 * 3600;
const AUTH_TIMEOUT_MS = 5000;
const LOGIN_WINDOW_MS = 60_000;
const LOGIN_MAX_ATTEMPTS = 10;
const MAX_BODY = 4096;
const WS_MAX_PAYLOAD = 2 * 1024 * 1024;

/** Адрес без префикса, под которым сайт может быть опубликован (/lineops/api/... → /api/...) */
function normalizePath(pathname) {
  const m = pathname.match(/\/(api\/.*|ws|healthz)$/);
  return m ? `/${m[1]}` : pathname;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('too_large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new Error('bad_json')); }
    });
    req.on('error', reject);
  });
}

/**
 * @param {{
 *   store: any, engineerPin: string, now?: () => number, secret?: string,
 *   createEngine: () => any, restoreEngine: (snapshot: any) => any,
 *   publishMs?: number, snapshotMs?: number
 * }} opts
 */
/** Свежая сводка METAR Шереметьево (UUEE) с aviationweather.gov */
async function fetchMetarUUEE() {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await fetch('https://aviationweather.gov/api/data/metar?ids=UUEE&format=raw', { signal: ctl.signal });
    if (!res.ok) throw new Error(`metar_http_${res.status}`);
    const line = (await res.text()).split('\n').map(l => l.trim()).find(l => l.startsWith('METAR') || l.startsWith('SPECI') || l.startsWith('UUEE'));
    if (!line) throw new Error('metar_empty');
    return line;
  } finally {
    clearTimeout(timer);
  }
}

export function createApp({ store, engineerPin, openStand = false, now = Date.now, secret, createEngine, restoreEngine, publishMs, snapshotMs, parseMetar, fetchMetar = fetchMetarUUEE }) {
  const tokenSecret = secret || store.secret();
  const hub = new ShiftHost({ store, createEngine, restoreEngine, now, publishMs, snapshotMs });
  const attempts = new Map();

  const rateLimited = ip => {
    const t = now();
    const list = (attempts.get(ip) || []).filter(x => t - x < LOGIN_WINDOW_MS);
    list.push(t);
    attempts.set(ip, list);
    return list.length > LOGIN_MAX_ATTEMPTS;
  };

  const json = (res, status, body) => {
    const data = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(data);
  };

  const bearer = req => {
    const h = req.headers.authorization || '';
    return h.startsWith('Bearer ') ? verifyToken(h.slice(7), tokenSecret, now()) : null;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const path = normalizePath(url.pathname);
    try {
      if (req.method === 'GET' && path === '/healthz') { res.writeHead(200).end('ok\n'); return; }
      if (req.method === 'GET' && path === '/api/health') {
        // Версия зашивается в образ при сборке (CI): по ней деплой проверяет, что выкатилось
        json(res, 200, { ...hub.health(), openStand, version: process.env.LINEOPS_VERSION || 'dev', builtAt: process.env.LINEOPS_BUILT_AT || null });
        return;
      }
      if (req.method === 'GET' && path === '/api/workers') { json(res, 200, hub.workerList()); return; }
      if (req.method === 'GET' && (path === '/api/journal' || path === '/api/commands' || path === '/api/decisions')) {
        const who = bearer(req);
        if (!who || (who.role !== ROLES.DISPATCHER && who.role !== ROLES.SHIFT_LEAD)) { json(res, 401, { error: 'unauthorized' }); return; }
        const q = { limit: Number(url.searchParams.get('limit')) || 100, afterId: Number(url.searchParams.get('after')) || 0 };
        if (path === '/api/journal') json(res, 200, store.listEvents(q));
        else if (path === '/api/commands') json(res, 200, store.listCommands(q));
        else json(res, 200, store.listDecisions({ ...q, taskId: url.searchParams.get('task') || undefined }));
        return;
      }
      if (req.method === 'POST' && path === '/api/weather/metar') {
        const who = bearer(req);
        if (!who || (who.role !== ROLES.DISPATCHER && who.role !== ROLES.SHIFT_LEAD)) { json(res, 401, { error: 'unauthorized' }); return; }
        if (!parseMetar) { json(res, 501, { error: 'not_available' }); return; }
        let raw;
        try { raw = await fetchMetar(); } catch (e) { json(res, 502, { error: 'metar_unavailable', detail: String(e?.message || e) }); return; }
        const w = parseMetar(raw);
        // «METAR UUEE 141930Z» — источник погоды для журнала и сообщения диспетчеру
        const stamp = raw.split(/\s+/).slice(0, 3).join(' ');
        const err = hub.execute(who, { type: 'SET_WEATHER', mode: w.mode, source: stamp });
        if (err) { json(res, 403, { error: err }); return; }
        json(res, 200, { raw, mode: w.mode, reason: w.reason, tempC: w.tempC, visibilityM: w.visibilityM });
        return;
      }
      if (req.method === 'POST' && path === '/api/login') {
        if (rateLimited(req.socket.remoteAddress || '?')) { json(res, 429, { error: 'too_many_attempts' }); return; }
        const body = await readJson(req);
        const login = String(body.login ?? '');
        const password = String(body.password ?? '');
        const user = store.getUser(login);
        let session = null;
        if (user) {
          // Открытый стенд: учётные записи диспетчерской — без пароля
          if ((openStand && password === '') || verifyPassword(password, user.passHash)) session = { role: user.role, login };
        } else if (hub.hasWorker(login) && safeEqual(password, engineerPin)) {
          session = { role: ROLES.ENGINEER, login, workerId: login };
        } else {
          // Неизвестный логин не должен отвечать быстрее неверного пароля
          verifyPassword(password, hashPassword('x'));
        }
        if (!session) {
          store.addEvent(now(), login || '?', 'login_failed', {});
          json(res, 401, { error: 'invalid_credentials' });
          return;
        }
        store.addEvent(now(), login, 'login', { role: session.role });
        const token = signToken(session, tokenSecret, TOKEN_TTL_SEC, now());
        json(res, 200, { token, ...session });
        return;
      }
      json(res, 404, { error: 'not_found' });
    } catch (e) {
      const bad = e instanceof Error && (e.message === 'bad_json' || e.message === 'too_large');
      json(res, bad ? 400 : 500, { error: bad ? e.message : 'internal' });
    }
  });

  // Сжатие сообщений: состояние смены ~30 КБ JSON сжимается примерно в 8 раз
  const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD, perMessageDeflate: { threshold: 1024 } });

  server.on('upgrade', (req, socket, head) => {
    const path = normalizePath(new URL(req.url, 'http://x').pathname);
    if (path !== '/ws') { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
  });

  wss.on('connection', ws => {
    let client = null;
    const send = msg => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
    const authTimer = setTimeout(() => ws.close(4001, 'auth_timeout'), AUTH_TIMEOUT_MS);

    ws.on('message', raw => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (!client) {
        const who = msg?.t === 'auth' ? verifyToken(msg.token, tokenSecret, now()) : null;
        if (!who) { ws.close(4003, 'unauthorized'); return; }
        clearTimeout(authTimer);
        client = { role: who.role, login: who.login, workerId: who.workerId ?? null, send };
        if (client.role === ROLES.ENGINEER && !hub.hasWorker(client.workerId)) {
          // Смену пересобрали: такого сотрудника больше нет
          ws.close(4004, 'unknown_worker');
          client = null;
          return;
        }
        send({ t: 'ready', role: client.role, workerId: client.workerId });
        hub.addClient(client);
        return;
      }
      hub.onMessage(client, msg);
    });
    ws.on('close', () => { clearTimeout(authTimer); if (client) hub.removeClient(client); });
    ws.on('error', () => ws.close());
  });

  return {
    hub,
    server,
    /** Запуск часов смены и HTTP; в тестах часы можно не запускать и вызывать hub.tick() */
    listen: (port, host = '0.0.0.0', { runClock = true } = {}) => new Promise(resolve => {
      if (runClock) hub.start();
      server.listen(port, host, () => resolve(server.address().port));
    }),
    close: () => new Promise(resolve => {
      hub.stop();
      for (const c of wss.clients) c.terminate();
      wss.close(() => server.close(() => resolve()));
    })
  };
}
