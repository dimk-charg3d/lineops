/**
 * HTTP + WebSocket слой LineOps.
 *
 * Смены-комнаты (rooms.mjs): у каждой вкладки диспетчерской своя симуляция с
 * кодом из 4 знаков. Токен входа несёт код смены; всё — команды, журнал,
 * погода, сокет — идёт в свою смену.
 *
 *   GET  /healthz              проверка живости (для контейнера)
 *   GET  /api/health           сервер: смены, подключения, открытый стенд
 *   POST /api/rooms            новая смена и вход диспетчером (открытый стенд)
 *   POST /api/rooms/close      завершить свою смену (диспетчерская)
 *   GET  /api/workers?room=    сотрудники смены — для экрана входа инженера
 *   POST /api/login            {login, password, room?} → {token, role, login, room, workerId?}
 *   GET  /api/journal          служебные события смены (диспетчерская)
 *   GET  /api/commands         журнал команд смены
 *   GET  /api/decisions        решения назначения с аудитом; ?task=ID — по вызову
 *   POST /api/weather/metar    погода смены по свежей сводке METAR (диспетчерская)
 *   WS   /ws                   {t:'auth', token}, затем {t:'cmd', id, cmd} → {t:'ack'};
 *                              сервер присылает {t:'state'} / {t:'snapshot'};
 *                              смена закрыта — {t:'room_closed'} и код 4410
 *
 * Инженер входит под ID сотрудника смены (K7Q2-B1-07) и PIN. Диспетчер и
 * начальник смены — под учётными записями; на открытом стенде (openStand) —
 * без пароля.
 */
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { hashPassword, safeEqual, signToken, verifyPassword, verifyToken } from './auth.mjs';
import { ROLES } from './host.mjs';
import { RoomManager } from './rooms.mjs';
import { parseShiftId } from './ids.mjs';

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

export function createApp({ store, engineerPin, openStand = false, now = Date.now, secret, createEngine, restoreEngine, publishMs, snapshotMs, parseMetar, fetchMetar = fetchMetarUUEE, maxRooms, idleMs }) {
  const tokenSecret = secret || store.secret();
  const rooms = new RoomManager({ store, createEngine, restoreEngine, now, publishMs, snapshotMs, maxRooms, idleMs });
  rooms.restoreAll();
  const isDeskRole = r => r === ROLES.DISPATCHER || r === ROLES.SHIFT_LEAD;
  const issue = session => ({ token: signToken(session, tokenSecret, TOKEN_TTL_SEC, now()), ...session });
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
        const room = rooms.get(url.searchParams.get('room'));
        json(res, 200, {
          ok: true, openStand, ...rooms.health(),
          ...(room ? { room: room.code, shift: room.host.health().shift } : {}),
          version: process.env.LINEOPS_VERSION || 'dev', builtAt: process.env.LINEOPS_BUILT_AT || null
        });
        return;
      }
      if (req.method === 'GET' && path === '/api/workers') {
        const room = rooms.get(url.searchParams.get('room'));
        json(res, room ? 200 : 404, room ? room.host.workerList() : { error: 'room_closed' });
        return;
      }
      if (req.method === 'POST' && path === '/api/rooms') {
        if (!openStand) { json(res, 403, { error: 'login_required' }); return; }
        if (rateLimited(req.socket.remoteAddress || '?')) { json(res, 429, { error: 'too_many_attempts' }); return; }
        const room = rooms.create();
        if (!room) { json(res, 503, { error: 'no_free_rooms' }); return; }
        store.addEvent(now(), 'dispatcher', 'login', { role: ROLES.DISPATCHER, open: true }, room.code);
        json(res, 200, issue({ role: ROLES.DISPATCHER, login: 'dispatcher', room: room.code }));
        return;
      }
      if (req.method === 'POST' && path === '/api/rooms/close') {
        const who = bearer(req);
        if (!who || !isDeskRole(who.role)) { json(res, 401, { error: 'unauthorized' }); return; }
        json(res, rooms.close(who.room, 'closed_by_desk') ? 200 : 404, { ok: true });
        return;
      }
      if (req.method === 'GET' && (path === '/api/journal' || path === '/api/commands' || path === '/api/decisions')) {
        const who = bearer(req);
        if (!who || !isDeskRole(who.role)) { json(res, 401, { error: 'unauthorized' }); return; }
        const q = { limit: Number(url.searchParams.get('limit')) || 100, afterId: Number(url.searchParams.get('after')) || 0, room: who.room ?? null };
        if (path === '/api/journal') json(res, 200, store.listEvents(q));
        else if (path === '/api/commands') json(res, 200, store.listCommands(q));
        else json(res, 200, store.listDecisions({ ...q, taskId: url.searchParams.get('task') || undefined }));
        return;
      }
      if (req.method === 'POST' && path === '/api/weather/metar') {
        const who = bearer(req);
        if (!who || !isDeskRole(who.role)) { json(res, 401, { error: 'unauthorized' }); return; }
        const room = rooms.get(who.room);
        if (!room) { json(res, 410, { error: 'room_closed' }); return; }
        if (!parseMetar) { json(res, 501, { error: 'not_available' }); return; }
        let raw;
        try { raw = await fetchMetar(); } catch (e) { json(res, 502, { error: 'metar_unavailable', detail: String(e?.message || e) }); return; }
        const w = parseMetar(raw);
        // «METAR UUEE 141930Z» — источник погоды для журнала и сообщения диспетчеру
        const stamp = raw.split(/\s+/).slice(0, 3).join(' ');
        const err = room.host.execute(who, { type: 'SET_WEATHER', mode: w.mode, source: stamp });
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
          if ((openStand && password === '') || verifyPassword(password, user.passHash)) {
            // В свою смену; без кода — новая
            const room = rooms.get(body.room) ?? (body.room ? null : rooms.create());
            if (!room) { json(res, body.room ? 410 : 503, { error: body.room ? 'room_closed' : 'no_free_rooms' }); return; }
            session = { role: user.role, login, room: room.code };
          }
        } else {
          // Инженер: K7Q2-B1-07 или прежний w-b1-07 + room
          const parsed = parseShiftId(login);
          const room = rooms.get(parsed?.room ?? body.room);
          const workerId = parsed?.workerId ?? login;
          if (room && room.host.hasWorker(workerId) && safeEqual(password, engineerPin)) {
            session = { role: ROLES.ENGINEER, login: workerId, workerId, room: room.code };
          } else {
            // Неизвестный логин не должен отвечать быстрее неверного пароля
            verifyPassword(password, hashPassword('x'));
          }
        }
        if (!session) {
          store.addEvent(now(), login || '?', 'login_failed', {});
          json(res, 401, { error: 'invalid_credentials' });
          return;
        }
        store.addEvent(now(), session.login, 'login', { role: session.role }, session.room);
        json(res, 200, issue(session));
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
    let hub = null;
    const send = msg => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };
    const authTimer = setTimeout(() => ws.close(4001, 'auth_timeout'), AUTH_TIMEOUT_MS);

    ws.on('message', raw => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (!client) {
        const who = msg?.t === 'auth' ? verifyToken(msg.token, tokenSecret, now()) : null;
        if (!who) { ws.close(4003, 'unauthorized'); return; }
        clearTimeout(authTimer);
        const room = rooms.get(who.room);
        if (!room) {
          // Смена закрыта — клиент начинает новую (диспетчерская) или входит заново
          send({ t: 'room_closed', reason: 'closed' });
          ws.close(4410, 'room_closed');
          return;
        }
        hub = room.host;
        client = { role: who.role, login: who.login, workerId: who.workerId ?? null, send, kick: () => ws.close(4410, 'room_closed') };
        if (client.role === ROLES.ENGINEER && !hub.hasWorker(client.workerId)) {
          // Смену пересобрали: такого сотрудника больше нет
          ws.close(4004, 'unknown_worker');
          client = null;
          return;
        }
        send({ t: 'ready', role: client.role, workerId: client.workerId, room: room.code });
        hub.addClient(client);
        return;
      }
      hub.onMessage(client, msg);
    });
    ws.on('close', () => { clearTimeout(authTimer); if (client) hub.removeClient(client); });
    ws.on('error', () => ws.close());
  });

  return {
    rooms,
    /** Первая открытая смена (для тестов и простых сценариев с одной сменой) */
    get hub() { return rooms.list()[0]?.host ?? null; },
    server,
    /** Запуск часов смен и HTTP; в тестах часы можно не запускать и вызывать hub.tick() */
    listen: (port, host = '0.0.0.0', { runClock = true } = {}) => new Promise(resolve => {
      if (runClock) rooms.start();
      server.listen(port, host, () => resolve(server.address().port));
    }),
    close: () => new Promise(resolve => {
      rooms.stop();
      for (const c of wss.clients) c.terminate();
      wss.close(() => server.close(() => resolve()));
    })
  };
}
