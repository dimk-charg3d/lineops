#!/usr/bin/env node
/**
 * Дифференциальная проверка Go-сервера против Node-оракула.
 *
 * Оба сервера стартуют на пустых временных базах SQLite с одинаковым окружением,
 * затем один и тот же сценарий из scripts/contract/route-inventory.json выполняется
 * на обоих. Сравниваются HTTP-статус и нормализованная форма тела (набор полей,
 * типы, длины массивов, строковые значения после замены requestId, токенов,
 * ISO-времени и сгенерированных идентификаторов). Числа сравниваются только по
 * типу: SLA-минуты и прочие вычисляемые значения зависят от момента запроса.
 *
 * Запуск: node scripts/contract/differential.mjs
 * Выход:  0 — все 94 маршрута /api/v1 совпали, 1 — есть расхождения.
 *
 * node_modules для Node-оракула нужен только пакет ws и собранное ядро
 * (npm ci --ignore-scripts && npm run build:engine).
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENGINE_GO = join(ROOT, 'engine-go');
const INVENTORY = JSON.parse(readFileSync(join(ROOT, 'scripts/contract/route-inventory.json'), 'utf8'));
const V1_ROUTES = [...INVENTORY.v1].sort();
const SCOPES = ['read', 'calls:write', 'emergency:write', 'crew:write', 'requests:write', 'workers:write', 'parts:write', 'catalog:write', 'shift:write', 'audit:read', 'webhooks', 'override', 'track'];
// /tmp in this environment is a tmpfs with a small per-user quota; the cache
// directory keeps a 55 MB database copy and the Go build reliable.
const TMP_ROOT = process.env.LINEOPS_TMP || process.env.TMPDIR || join(homedir(), '.cache', 'lineops-sdd-tmp');
process.env.TMPDIR ||= TMP_ROOT;
process.env.GOTMPDIR ||= TMP_ROOT;
const LOG_PREFIX = 'lineops-differential';

const failures = [];
const opResults = [];
const apiResults = [];
const skipped = [];

const log = (...args) => console.log(...args);

mkdirSync(TMP_ROOT, { recursive: true });
const WORK = mkdtempSync(join(TMP_ROOT, `${LOG_PREFIX}-`));
const servers = [];

const sleep = ms => new Promise(r => setTimeout(r, ms));

function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(err => (err ? reject(err) : resolvePort(port)));
    });
  });
}

async function waitForHealth(base, name, child, logPath) {
  const deadline = Date.now() + 45_000;
  let lastError = '';
  while (Date.now() < deadline) {
    if (child.exitCode != null) {
      throw new Error(`${name} exited with ${child.exitCode}\n--- ${logPath} ---\n${readFile(logPath)}`);
    }
    try {
      const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err.message;
    }
    await sleep(150);
  }
  throw new Error(`${name} did not become healthy: ${lastError}\n--- ${logPath} ---\n${readFile(logPath)}`);
}

function readFile(path) {
  try { return readFileSync(path, 'utf8'); } catch { return ''; }
}

function startServer(name, command, args, cwd, env, port) {
  const logPath = join(WORK, `${name}.log`);
  const out = createWriteStream(logPath);
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: false,
  });
  child.stdout.pipe(out);
  child.stderr.pipe(out);
  const entry = { name, child, logPath, port, base: `http://127.0.0.1:${port}` };
  servers.push(entry);
  return entry;
}

async function stopServers() {
  await Promise.all(servers.map(async server => {
    if (server.child.exitCode != null) return;
    server.child.kill('SIGTERM');
    const deadline = Date.now() + 5000;
    while (server.child.exitCode == null && Date.now() < deadline) await sleep(50);
    if (server.child.exitCode == null) server.child.kill('SIGKILL');
  }));
}

function serverEnv(kind, port, dbPath) {
  const base = {
    ...process.env,
    LINEOPS_PORT: String(port),
    LINEOPS_DB: dbPath,
    LINEOPS_JWT_SECRET: 'lineops-differential-secret-0123456789',
    LINEOPS_ENGINEER_PIN: '4321',
    LINEOPS_DISPATCHER_PASSWORD: 'parity-pass-123',
    LINEOPS_CHIEF_PASSWORD: 'parity-pass-123',
    LINEOPS_PASSWORD: 'parity-pass-123',
    LINEOPS_REGISTRATION: '1',
    LINEOPS_DOCS: '1',
    LINEOPS_LOG_LEVEL: 'error',
    LINEOPS_IDLE_MS: '3600000',
    LINEOPS_ARCHIVE_KEEP: '100',
    LINEOPS_WEBHOOK_ALLOW_PRIVATE: '1',
    LINEOPS_VERSION: 'parity-1.0',
    // Оба сервера тикуют только по вызову: лента событий не зависит от фазы
    // фонового 100 мс таймера и секундной каденции SLA/anomaly.
    LINEOPS_TEST_TICK: '1',
    LINEOPS_BUILT_AT: '2026-12-01T00:00:00Z',
    LINEOPS_OPEN_STAND: '0',
    NODE_ENV: 'test',
  };
  if (kind === 'go') return base;
  // Node uses the same variable names; NODE_ENV=test keeps the non-production path.
  return base;
}

function makeSide(name, server, extra = {}) {
  return {
    name,
    base: server.base,
    server,
    leadToken: '',
    refreshToken: '',
    engineerToken: '',
    engineerSid: '',
    key: '',
    keyId: '',
    room: '',
    vars: {},
    replacements: [],
    ...extra,
  };
}

function remember(side, name, value, placeholder) {
  if (typeof value !== 'string' || !value) return;
  side.vars[name] = value;
  side.replacements.push([value, placeholder]);
  side.replacements.sort((a, b) => b[0].length - a[0].length);
}

async function rawRequest(side, method, path, body, { auth = 'none', headers = {} } = {}) {
  const token = auth === 'lead' ? side.leadToken
    : auth === 'key' ? side.key
      : auth === 'engineer' ? side.engineerToken
        : '';
  const init = { method, headers: { ...headers } };
  if (token) init.headers.authorization = `Bearer ${token}`;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(side.base + path, init);
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return {
    status: res.status,
    headers: Object.fromEntries(res.headers.entries()),
    body: parsed,
    text,
    path,
  };
}

async function tick(side) {
  const res = await rawRequest(side, 'POST', '/api/test/tick');
  if (res.status !== 200) throw new Error(`${side.name}: manual tick ${res.status}: ${res.text}`);
  return res;
}

// ── нормализация ──────────────────────────────────────────────────────────────

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const JWT = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const API_KEY = /^lops_[A-Za-z0-9._-]+\.[A-Za-z0-9_-]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX = /^[0-9a-f]{12,}$/i;
const GENERATED = /^(?:EXT|PH|REQ|CL|K|WH|SES)-[A-Za-z0-9-]{3,}$/;
const REDACT_KEYS = new Set(['token', 'accessToken', 'refreshToken', 'secret', 'hash', 'password', 'pin', 'key']);
const ID_KEYS = new Set(['requestId', 'sid', 'keyId', 'webhookId']);
// Свободный текст (сообщения, объяснения) сравнивается только по типу: он
// локализован и содержит вычисляемые минуты. Смысловые перечисления и коды
// ошибок сравниваются значением — иначе дифференциал пропустил бы, например,
// not_yours вместо not_inspecting.
const ENUM_KEYS = new Set([
  'error', 'code', 'kind', 'state', 'status', 'priority', 'severity', 'type',
  'source', 'mode', 'role', 'category', 'stand', 'standId', 'tail', 'flight',
  'aircraft.type', 'fault.id', 'name', 'label', 'mel', 'melRef', 'decision',
  'finding', 'response', 'delivery', 'store', 'workerId', 'callId', 'externalRef',
  'shift', 'airport', 'version', 'devName', 'deviceKind',
]);

function normalizeString(value, side, key) {
  if (typeof value !== 'string') return value;
  for (const [raw, placeholder] of side.replacements) {
    if (value === raw) return placeholder;
  }
  if (ISO.test(value)) return '<timestamp>';
  if (JWT.test(value)) return '<jwt>';
  if (API_KEY.test(value)) return '<api-key>';
  if (UUID.test(value)) return '<uuid>';
  if (GENERATED.test(value)) return '<generated-id>';
  if (HEX.test(value)) return '<hex>';
  if (key === 'nextCursor' || key === 'cursor') return '<cursor>';
  return value;
}

function flatten(value, path, out, side, key = '') {
  if (Array.isArray(value)) {
    out[path] = `array:${value.length}`;
    // Списки сравниваются как множества: порядок выдачи может зависеть от
    // момента запроса, а набор элементов — нет. Сортируем по нормализованному
    // виду, затем сравниваем позиционно (длины уже зафиксированы выше).
    const sorted = value
      .map(item => ({ item, sort: JSON.stringify(canonical(side, item, key)) }))
      .sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0));
    sorted.forEach(({ item }, index) => flatten(item, `${path}[${index}]`, out, side, key));
    return;
  }
  if (value && typeof value === 'object') {
    out[path] = 'object';
    for (const childKey of Object.keys(value).sort()) {
      flatten(value[childKey], path ? `${path}.${childKey}` : childKey, out, side, childKey);
    }
    return;
  }
  if (value === null) { out[path] = 'null'; return; }
  const type = typeof value;
  if (type === 'number') { out[path] = 'number'; return; }
  if (type === 'boolean') { out[path] = `boolean:${value}`; return; }
  if (type === 'string') {
    if (REDACT_KEYS.has(key)) { out[path] = 'string:<redacted>'; return; }
    if (ID_KEYS.has(key)) { out[path] = 'string:<id>'; return; }
    out[path] = ENUM_KEYS.has(key) ? `string:${normalizeString(value, side, key)}` : 'string';
    return;
  }
  out[path] = type;
}

function canonical(side, body, key = '') {
  const out = {};
  flatten(body, '', out, side, key);
  return out;
}

function compareResponses(aSide, a, bSide, b) {
  const aMap = canonical(aSide, a.body);
  const bMap = canonical(bSide, b.body);
  const keys = [...new Set([...Object.keys(aMap), ...Object.keys(bMap)])].sort();
  const diffs = [];
  for (const key of keys) {
    if (aMap[key] !== bMap[key]) {
      diffs.push(`${key || '<root>'}: Node=${JSON.stringify(aMap[key])} Go=${JSON.stringify(bMap[key])}`);
    }
  }
  return diffs;
}

// ── сценарий ─────────────────────────────────────────────────────────────────

const ops = [];
function op(route, name, expect, run) {
  ops.push({ route, name, expect, run });
}

function record(side, name, value, placeholder) {
  remember(side, name, value, placeholder);
  return value;
}

async function bootstrap(side) {
  // 1. Регистрация начальника смены (одновременно проверка /api/register).
  const reg = await rawRequest(side, 'POST', '/api/register', {
    login: 'paritylead', password: 'parity-pass-123', role: 'SHIFT_LEAD', create: true, pin: '4321',
  });
  if (reg.status !== 200) throw new Error(`${side.name}: register ${reg.status}: ${reg.text}`);
  remember(side, 'leadToken', reg.body.token, '<access-token>');
  remember(side, 'refreshToken', reg.body.refreshToken, '<refresh-token>');
  remember(side, 'room', reg.body.room, '<room>');
  side.leadToken = reg.body.token;
  side.refreshToken = reg.body.refreshToken;
  side.room = reg.body.room;

  // 2. Ключ интеграции со всеми правами, кроме manage: manage доступен только
  //    токену начальника смены, как в Node.
  const key = await rawRequest(side, 'POST', '/api/v1/keys', { name: 'parity', scopes: SCOPES, expiresInDays: 30 }, { auth: 'lead' });
  if (key.status !== 201) throw new Error(`${side.name}: create key ${key.status}: ${key.text}`);
  side.key = key.body.key;
  side.keyId = key.body.id;
  remember(side, 'key', key.body.key, '<api-key>');
  remember(side, 'keyId', key.body.id, '<key-id>');
}

// Проверка базового API, не входящего в таблицу /api/v1.
async function apiChecks(side) {
  const health = await rawRequest(side, 'GET', '/api/health');
  const check = await rawRequest(side, 'POST', '/api/account/check', { login: 'paritylead', password: 'parity-pass-123' });
  if (check.status !== 200) throw new Error(`${side.name}: account/check ${check.status}: ${check.text}`);
  const engineer = await rawRequest(side, 'POST', '/api/login', { login: 'w-b1-01', password: '4321', room: side.room });
  if (engineer.status !== 200) throw new Error(`${side.name}: engineer login ${engineer.status}: ${engineer.text}`);
  remember(side, 'engineerToken', engineer.body.token, '<engineer-token>');
  remember(side, 'engineerSid', engineer.body.sid, '<engineer-sid>');
  side.engineerToken = engineer.body.token;
  side.engineerSid = engineer.body.sid;
  const access = await rawRequest(side, 'GET', '/api/shift/access', undefined, { auth: 'lead' });
  return { health, check, engineer, access };
}

/** Останавливает модельное время: без этого фоновые тики сдвигают бригады
 *  за время сценария и Node/Go расходятся не реализацией, а расписанием. */
async function pauseSimulation(side) {
  return new Promise((resolvePause, reject) => {
    const ws = new WebSocket(`${side.base.replace(/^http/, 'ws')}/ws`);
    const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error(`${side.name}: WS pause timeout`)); }, 10_000);
    let authed = false;
    ws.addEventListener('open', () => ws.send(JSON.stringify({ t: 'auth', token: side.leadToken })));
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`${side.name}: WS error`)); });
    ws.addEventListener('close', event => {
      if (authed) return;
      clearTimeout(timer);
      reject(new Error(`${side.name}: WS closed ${event.code}`));
    });
    ws.addEventListener('message', event => {
      let msg;
      try { msg = JSON.parse(String(event.data)); } catch { return; }
      if (msg.t === 'ready' && !authed) {
        authed = true;
        ws.send(JSON.stringify({ t: 'cmd', id: 1, cid: 'differential-pause', cmd: { type: 'SET_PAUSED', paused: true } }));
      }
      if (msg.t === 'ack' && msg.id === 1) {
        clearTimeout(timer);
        ws.close();
        if (!msg.ok) reject(new Error(`${side.name}: pause rejected: ${msg.error}`));
        else resolvePause();
      }
    });
  });
}

// ── операции /api/v1 ─────────────────────────────────────────────────────────

op('GET /api/v1/me', 'identity of integration key', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/me', undefined, { auth: 'key' }));

op('GET /api/v1/reference', 'reference dictionary', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/reference', undefined, { auth: 'key' }));

op('GET /api/v1/shift', 'live shift summary', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/shift', undefined, { auth: 'key' }));

op('GET /api/v1/shift/report', 'live shift report', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/shift/report', undefined, { auth: 'key' }));

op('GET /api/v1/shift/journal', 'live shift journal', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/shift/journal?limit=50', undefined, { auth: 'key' }));

op('GET /api/v1/regulation', 'regulation values', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/regulation', undefined, { auth: 'key' }));

op('PATCH /api/v1/regulation', 'change regulation parameter', [200], async side =>
  rawRequest(side, 'PATCH', '/api/v1/regulation', { lookahead: false }, { auth: 'key' }));

op('PUT /api/v1/shift/weather', 'set weather', [200], async side =>
  rawRequest(side, 'PUT', '/api/v1/shift/weather', { mode: 'RAIN', source: 'differential' }, { auth: 'key' }));

op('GET /api/v1/vehicle-parks', 'vehicle parks before change', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/vehicle-parks', undefined, { auth: 'key' }));

op('PATCH /api/v1/vehicle-parks', 'change parking capacity', [200], async side =>
  rawRequest(side, 'PATCH', '/api/v1/vehicle-parks', { items: [{ id: 'PARKING_1', capacity: 3 }] }, { auth: 'key' }));

op('GET /api/v1/workers', 'worker list', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/workers', undefined, { auth: 'key' }));

op('POST /api/v1/workers', 'hire worker', [201], async side => {
  const res = await rawRequest(side, 'POST', '/api/v1/workers', {
    lastName: 'Паритетов', firstName: 'Иван', middleName: 'Сергеевич',
    category: 'B1', baseId: 'AK_4', transport: 'WALK',
    employeeNumber: 'PAR-001', position: 'Инженер по ТО ВС',
    phone: '+7 999 111-22-33', respondsViaApi: true,
  }, { auth: 'key' });
  if (res.status === 201) record(side, 'workerId', res.body.id, '<worker-id>');
  return res;
});

op('GET /api/v1/workers/{id}', 'worker by id', [200], async side =>
  rawRequest(side, 'GET', `/api/v1/workers/${encodeURIComponent(side.vars.workerId)}`, undefined, { auth: 'key' }));

op('PATCH /api/v1/workers/{id}', 'update worker', [200], async side =>
  rawRequest(side, 'PATCH', `/api/v1/workers/${encodeURIComponent(side.vars.workerId)}`, {
    category: 'B2', transport: 'APRON_VEHICLE', phone: '+7 999 333-44-55',
    ratings: [{ aircraftTypes: ['Airbus A320'], validUntil: '2027-01-01' }],
  }, { auth: 'key' }));

op('POST /api/v1/workers/positions', 'bulk worker positions', [200], async side =>
  rawRequest(side, 'POST', '/api/v1/workers/positions', {
    positions: [{ worker: 'PAR-001', lat: 55.972, lon: 37.415, accuracyM: 5 }],
  }, { auth: 'key' }));

op('GET /api/v1/shuttles', 'shuttle list', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/shuttles', undefined, { auth: 'key' }));

op('GET /api/v1/shuttles/{id}', 'shuttle by id', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/shuttles/ZIP-1', undefined, { auth: 'key' }));

op('GET /api/v1/vehicles', 'vehicle roster', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/vehicles', undefined, { auth: 'key' }));

op('GET /api/v1/vehicles/availability', 'vehicle availability', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/vehicles/availability', undefined, { auth: 'key' }));

op('GET /api/v1/vehicles/{callsign}', 'vehicle by callsign', [200], async side =>
  rawRequest(side, 'GET', `/api/v1/vehicles/${encodeURIComponent('С-11')}`, undefined, { auth: 'key' }));

op('GET /api/v1/parts', 'parts overview', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/parts', undefined, { auth: 'key' }));

op('GET /api/v1/parts/stores', 'parts stores', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/parts/stores', undefined, { auth: 'key' }));

const PARITY_PART = 'масляный фильтр и уплотнения';

op('PUT /api/v1/parts/stock', 'set part stock', [200], async side =>
  rawRequest(side, 'PUT', '/api/v1/parts/stock', {
    items: [{ store: 'AK_4', partName: PARITY_PART, qty: 5 }],
  }, { auth: 'key' }));

op('POST /api/v1/parts/stock/movements', 'stock movement', [200], async side =>
  rawRequest(side, 'POST', '/api/v1/parts/stock/movements', {
    items: [{ store: 'AK_4', partName: PARITY_PART, delta: 1 }],
  }, { auth: 'key' }));

op('GET /api/v1/parts/items', 'parts items', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/parts/items', undefined, { auth: 'key' }));

// Смена стартует на Шереметьево: каталог ЗИП не пуст, оба сервера отдают
// позицию склада и привязывают каталожный номер одинаково.
op('GET /api/v1/parts/items/{part}', 'part by name', [200], async side =>
  rawRequest(side, 'GET', `/api/v1/parts/items/${encodeURIComponent(PARITY_PART)}`, undefined, { auth: 'key' }));

op('PATCH /api/v1/parts/items/{part}', 'bind part number', [200], async side =>
  rawRequest(side, 'PATCH', `/api/v1/parts/items/${encodeURIComponent(PARITY_PART)}`, { partNumber: 'PN-PAR-1' }, { auth: 'key' }));

op('GET /api/v1/parts/deliveries', 'part deliveries', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/parts/deliveries?state=all', undefined, { auth: 'key' }));

op('GET /api/v1/faults', 'fault catalog', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/faults?limit=20', undefined, { auth: 'key' }));

op('POST /api/v1/faults', 'create fault', [201], async side =>
  rawRequest(side, 'POST', '/api/v1/faults', {
    id: 'parity_fault', name: 'Паритетная неисправность', ata: '29', category: 'B1',
    priority: 'URGENT', workSec: 600, keywords: 'паритет гидравлика',
    requiredCrew: [{ category: 'B1', count: 1 }],
  }, { auth: 'key' }));

op('GET /api/v1/faults/{id}', 'fault by id', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/faults/parity_fault', undefined, { auth: 'key' }));

op('PATCH /api/v1/faults/{id}', 'patch fault', [200], async side =>
  rawRequest(side, 'PATCH', '/api/v1/faults/parity_fault', {
    name: 'Паритетная неисправность обновлённая', priority: 'ROUTINE',
  }, { auth: 'key' }));

op('POST /api/v1/faults/import', 'import faults', [200], async side =>
  rawRequest(side, 'POST', '/api/v1/faults/import', {
    items: [{ id: 'parity_fault_import', name: 'Импортированная', ata: '32', category: 'B1' }],
  }, { auth: 'key' }));

op('POST /api/v1/requests', 'create request', [201], async side => {
  const res = await rawRequest(side, 'POST', '/api/v1/requests', {
    source: 'PILOT', stand: 'STAND_1A', text: 'Течёт гидравлика на стоянке',
    reporter: 'Иван Петров', tail: 'RA-12345', flight: 'SU123', externalRef: 'PAR-REQ-1',
  }, { auth: 'key' });
  if (res.status === 201) record(side, 'requestId', res.body.id, '<request-id>');
  return res;
});

op('GET /api/v1/requests', 'request list', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/requests', undefined, { auth: 'key' }));

op('GET /api/v1/requests/{id}', 'request by id', [200], async side =>
  rawRequest(side, 'GET', `/api/v1/requests/${encodeURIComponent(side.vars.requestId)}`, undefined, { auth: 'key' }));

op('POST /api/v1/requests/{id}/accept', 'accept request creates call', [201], async side => {
  const res = await rawRequest(side, 'POST', `/api/v1/requests/${encodeURIComponent(side.vars.requestId)}/accept`, {
    faultId: 'parity_fault',
  }, { auth: 'key' });
  if (res.status === 201) record(side, 'callFromRequest', res.body.id, '<call-id>');
  return res;
});

op('POST /api/v1/requests', 'create request to reject', [201], async side => {
  const res = await rawRequest(side, 'POST', '/api/v1/requests', {
    source: 'GROUND_STAFF', stand: 'STAND_2', text: 'Посторонний предмет у борта', externalRef: 'PAR-REQ-2',
  }, { auth: 'key' });
  if (res.status === 201) record(side, 'rejectRequestId', res.body.id, '<request-id>');
  return res;
});

op('POST /api/v1/requests/{id}/reject', 'reject request', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/requests/${encodeURIComponent(side.vars.rejectRequestId)}/reject`, {
    reason: 'Не по адресу смены',
  }, { auth: 'key' }));

op('GET /api/v1/calls', 'call list', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/calls?state=all', undefined, { auth: 'key' }));

op('GET /api/v1/calls/{id}', 'call by id', [200], async side =>
  rawRequest(side, 'GET', `/api/v1/calls/${encodeURIComponent(side.vars.callFromRequest)}`, undefined, { auth: 'key' }));

op('GET /api/v1/calls/{id}/decision', 'dispatch decision audit', [200], async side =>
  rawRequest(side, 'GET', `/api/v1/calls/${encodeURIComponent(side.vars.callFromRequest)}/decision`, undefined, { auth: 'key' }));

op('GET /api/v1/calls/{id}/crs', 'CRS is not issued yet', [404], async side =>
  rawRequest(side, 'GET', `/api/v1/calls/${encodeURIComponent(side.vars.callFromRequest)}/crs`, undefined, { auth: 'key' }));

// Освобождаем бригаду вызова из заявки: иначе автоподбор на следующем тике
// делает разные машины доступными в Node и Go и сравнивать уже нечего.
op(null, 'cancel call from request', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callFromRequest)}/cancel`, { reason: 'освободить бригаду' }, { auth: 'key' }));

op('POST /api/v1/calls/preview', 'preview dispatch', [200], async side =>
  rawRequest(side, 'POST', '/api/v1/calls/preview', {
    stand: 'STAND_1A', faultId: 'parity_fault', tail: 'RA-73001', flight: 'SU1234',
  }, { auth: 'key' }));

op('POST /api/v1/calls', 'create call', [201], async side => {
  const res = await rawRequest(side, 'POST', '/api/v1/calls', {
    stand: 'STAND_1A', faultId: 'parity_fault', externalRef: 'PAR-CALL-1', tail: 'RA-73001', flight: 'SU1234',
  }, { auth: 'key' });
  if (res.status === 201) record(side, 'callB', res.body.id, '<call-id>');
  return res;
});

op('POST /api/v1/calls/{id}/priority', 'set priority', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callB)}/priority`, { priority: 'URGENT' }, { auth: 'key' }));

op('POST /api/v1/calls/{id}/assign', 'manual assign', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callB)}/assign`, { worker: 'w-b1-01', reason: 'дифференциальная проверка' }, { auth: 'key' }));

op('POST /api/v1/calls/{id}/crew/{worker}/accept', 'crew accepts', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callB)}/crew/w-b1-01/accept`, undefined, { auth: 'key' }));

op('POST /api/v1/calls/{id}/crew/{worker}/aog', 'crew sets AOG', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callB)}/crew/w-b1-01/aog`, { aog: true }, { auth: 'key' }));

op('POST /api/v1/calls', 'create call to decline', [201], async side => {
  const res = await rawRequest(side, 'POST', '/api/v1/calls', {
    stand: 'STAND_2', faultId: 'parity_fault', externalRef: 'PAR-CALL-2', tail: 'RA-73002',
  }, { auth: 'key' });
  if (res.status === 201) record(side, 'callC', res.body.id, '<call-id>');
  return res;
});

op(null, 'assign worker for decline', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callC)}/assign`, { worker: 'w-b1-02', reason: 'дифференциальная проверка' }, { auth: 'key' }));

op('POST /api/v1/calls/{id}/crew/{worker}/decline', 'crew declines', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callC)}/crew/w-b1-02/decline`, undefined, { auth: 'key' }));

op('POST /api/v1/calls', 'create call to withdraw', [201], async side => {
  const res = await rawRequest(side, 'POST', '/api/v1/calls', {
    stand: 'STAND_3', faultId: 'parity_fault', externalRef: 'PAR-CALL-3', tail: 'RA-73003',
  }, { auth: 'key' });
  if (res.status === 201) record(side, 'callD', res.body.id, '<call-id>');
  return res;
});

op(null, 'assign and accept worker for withdraw', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callD)}/assign`, { worker: 'w-b1-03', reason: 'дифференциальная проверка' }, { auth: 'key' }));

op(null, 'accept before withdraw', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callD)}/crew/w-b1-03/accept`, undefined, { auth: 'key' }));

op('POST /api/v1/calls/{id}/crew/{worker}/withdraw', 'crew withdraws', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callD)}/crew/w-b1-03/withdraw`, { reason: 'передумал' }, { auth: 'key' }));

op('POST /api/v1/calls', 'create call to remove crew', [201], async side => {
  const res = await rawRequest(side, 'POST', '/api/v1/calls', {
    stand: 'STAND_4', faultId: 'parity_fault', externalRef: 'PAR-CALL-4', tail: 'RA-73004',
  }, { auth: 'key' });
  if (res.status === 201) record(side, 'callE', res.body.id, '<call-id>');
  return res;
});

op(null, 'assign worker for removal', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callE)}/assign`, { worker: 'w-a-01', reason: 'дифференциальная проверка' }, { auth: 'key' }));

op('POST /api/v1/calls/{id}/crew/{worker}/remove', 'remove crew member', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callE)}/crew/w-a-01/remove`, { reason: 'дифференциальная проверка' }, { auth: 'key' }));

op('PUT /api/v1/calls/{id}/required-crew', 'change required crew', [200], async side =>
  rawRequest(side, 'PUT', `/api/v1/calls/${encodeURIComponent(side.vars.callE)}/required-crew`, {
    requiredCrew: [{ category: 'B2', count: 2 }], reason: 'нужен B2',
  }, { auth: 'key' }));

op('POST /api/v1/calls/{id}/finding', 'finding outside inspection is rejected', [409], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callE)}/finding`, { finding: 'CONFIRMED' }, { auth: 'key' }));

op('POST /api/v1/calls/{id}/mcc', 'MCC decision without inspection is rejected', [409], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callE)}/mcc`, { decision: 'RECTIFY' }, { auth: 'key' }));

op(null, 'assign and accept worker for finding', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callE)}/assign`, { worker: 'w-b1-04', reason: 'дифференциальная проверка' }, { auth: 'key' }));

// Withdraw above correctly replaces w-b1-03 with w-b1-04, so this assign is a
// no-op and there is no notification to accept. Node returns 409 not_yours;
// the Go engine must agree instead of accepting an unassigned worker.
op(null, 'accept worker without a notification is rejected', [409], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callE)}/crew/w-b1-24/accept`, undefined, { auth: 'key' }));

op('POST /api/v1/calls/{id}/crew/{worker}/finding', 'crew finding without ownership is rejected', [409], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callE)}/crew/w-b1-04/finding`, { finding: 'CONFIRMED', note: 'течь' }, { auth: 'key' }));

op('POST /api/v1/calls', 'create call to complete', [201], async side => {
  const res = await rawRequest(side, 'POST', '/api/v1/calls', {
    stand: 'STAND_5', faultId: 'parity_fault', externalRef: 'PAR-CALL-5', tail: 'RA-73005',
  }, { auth: 'key' });
  if (res.status === 201) record(side, 'callF', res.body.id, '<call-id>');
  return res;
});

op(null, 'assign and accept worker for completion', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callF)}/assign`, { worker: 'w-b2-01', reason: 'дифференциальная проверка' }, { auth: 'key' }));

op(null, 'accept before completion', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callF)}/crew/w-b2-01/accept`, undefined, { auth: 'key' }));

op('POST /api/v1/calls/{id}/complete', 'complete rejects work that has not started', [409], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callF)}/complete`, {}, { auth: 'key' }));

op('GET /api/v1/deferred', 'deferred defects', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/deferred', undefined, { auth: 'key' }));

op('GET /api/v1/crs/{code}', 'unknown CRS', [404], async side =>
  rawRequest(side, 'GET', '/api/v1/crs/CRS-SVO-NOPE', undefined, { auth: 'key' }));

op('POST /api/v1/calls/{id}/cancel', 'cancel call', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/calls/${encodeURIComponent(side.vars.callF)}/cancel`, { reason: 'проверка' }, { auth: 'key' }));

op('GET /api/v1/emergency', 'emergency state is empty', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/emergency', undefined, { auth: 'key' }));

op('POST /api/v1/emergency', 'declare emergency', [201], async side => {
  const res = await rawRequest(side, 'POST', '/api/v1/emergency', {
    kind: 'AIR', zone: 'ALL', reason: 'дифференциальная проверка',
  }, { auth: 'key' });
  if (res.status === 201) record(side, 'emergencyId', res.body.id, '<emergency-id>');
  return res;
});

// Состояние активной ЧС после тика: форма roll и people должна совпадать.
op('GET /api/v1/emergency', 'emergency state is active', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/emergency', undefined, { auth: 'key' }));

op('POST /api/v1/emergency/clear', 'clear emergency', [200], async side =>
  rawRequest(side, 'POST', '/api/v1/emergency/clear', undefined, { auth: 'key' }));

op('GET /api/v1/alerts', 'alerts list', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/alerts', undefined, { auth: 'key' }));

op('GET /api/v1/anomalies', 'anomalies list', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/anomalies', undefined, { auth: 'key' }));

op('GET /api/v1/events', 'event feed', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/events?limit=500', undefined, { auth: 'key' }));

op('POST /api/v1/track', 'single tracking fix', [200], async side =>
  rawRequest(side, 'POST', '/api/v1/track', {
    obj: 'w-b1-01', lat: 55.972, lon: 37.415, t: '2026-12-01T12:00:00Z', acc: 5, spd: 0,
  }, { auth: 'key' }));

op('GET /api/v1/stands', 'stand list', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/stands', undefined, { auth: 'key' }));

op('POST /api/v1/stands/off-stand', 'place off-stand aircraft', [201], async side => {
  const res = await rawRequest(side, 'POST', '/api/v1/stands/off-stand', {
    x: 50, y: 50, aircraftType: 'Airbus A320',
  }, { auth: 'key' });
  if (res.status === 201) record(side, 'phantomId', res.body.id, '<phantom-id>');
  return res;
});

op('DELETE /api/v1/stands/off-stand/{id}', 'remove off-stand aircraft', [200], async side =>
  rawRequest(side, 'DELETE', `/api/v1/stands/off-stand/${encodeURIComponent(side.vars.phantomId)}`, undefined, { auth: 'key' }));

op('GET /api/v1/road-blocks', 'road blocks list', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/road-blocks', undefined, { auth: 'key' }));

op('POST /api/v1/road-blocks', 'create road block', [201], async side => {
  const res = await rawRequest(side, 'POST', '/api/v1/road-blocks', {
    stand: 'STAND_1A', kind: 'STAND', reason: 'Паритетная проверка', durationMin: 15,
  }, { auth: 'key' });
  if (res.status === 201) record(side, 'closureId', res.body.closure?.id, '<closure-id>');
  return res;
});

op('DELETE /api/v1/road-blocks/{id}', 'delete road block', [200], async side =>
  rawRequest(side, 'DELETE', `/api/v1/road-blocks/${encodeURIComponent(side.vars.closureId)}`, undefined, { auth: 'key' }));

op('GET /api/v1/road-blocks/telematics', 'telematics status', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/road-blocks/telematics', undefined, { auth: 'key' }));

op('POST /api/v1/road-blocks/telematics', 'telematics congestion', [200], async side =>
  rawRequest(side, 'POST', '/api/v1/road-blocks/telematics', {
    source: 'GLONASS_TELEMATICS', avgSpeedKmH: 3, nominalSpeedKmH: 20,
    targets: ['STAND_2'], reason: 'Затор по телематике', durationMin: 10, sampleCount: 12,
  }, { auth: 'key' }));

op('GET /api/v1/road_block', 'road_block alias list', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/road_block', undefined, { auth: 'key' }));

op('POST /api/v1/road_block', 'road_block alias create', [201], async side => {
  const res = await rawRequest(side, 'POST', '/api/v1/road_block', {
    targets: ['STAND_3'], kind: 'ROAD', reason: 'Алиас-перекрытие', durationMin: 10,
  }, { auth: 'key' });
  if (res.status === 201) record(side, 'aliasClosureId', res.body.closure?.id, '<closure-id>');
  return res;
});

op('DELETE /api/v1/road_block/{id}', 'road_block alias delete', [200], async side =>
  rawRequest(side, 'DELETE', `/api/v1/road_block/${encodeURIComponent(side.vars.aliasClosureId)}`, undefined, { auth: 'key' }));

op('GET /api/v1/access', 'access status', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/access', undefined, { auth: 'lead' }));

op('POST /api/v1/access', 'enable open access', [200], async side =>
  rawRequest(side, 'POST', '/api/v1/access', { openAccess: true }, { auth: 'lead' }));

op('GET /api/v1/keys', 'integration keys list', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/keys', undefined, { auth: 'lead' }));

op('POST /api/v1/keys', 'issue extra key', [201], async side => {
  const res = await rawRequest(side, 'POST', '/api/v1/keys', { name: 'extra', scopes: ['read'], expiresInDays: 1 }, { auth: 'lead' });
  if (res.status === 201) record(side, 'extraKeyId', res.body.id, '<key-id>');
  return res;
});

op('POST /api/v1/keys/{id}/rotate', 'rotate extra key', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/keys/${encodeURIComponent(side.vars.extraKeyId)}/rotate`, undefined, { auth: 'lead' }));

op('DELETE /api/v1/keys/{id}', 'delete extra key', [200], async side =>
  rawRequest(side, 'DELETE', `/api/v1/keys/${encodeURIComponent(side.vars.extraKeyId)}`, undefined, { auth: 'lead' }));

op('GET /api/v1/webhooks', 'webhook list', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/webhooks', undefined, { auth: 'key' }));

op('POST /api/v1/webhooks', 'create webhook', [201], async side => {
  const res = await rawRequest(side, 'POST', '/api/v1/webhooks', {
    url: `${WEBHOOK_BASE}/hook`, events: ['call.created', 'ping'],
  }, { auth: 'key' });
  if (res.status === 201) record(side, 'webhookId', res.body.id, '<webhook-id>');
  return res;
});

op('POST /api/v1/webhooks/{id}/test', 'test webhook', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/webhooks/${encodeURIComponent(side.vars.webhookId)}/test`, undefined, { auth: 'key' }));

op('DELETE /api/v1/webhooks/{id}', 'delete webhook', [200], async side =>
  rawRequest(side, 'DELETE', `/api/v1/webhooks/${encodeURIComponent(side.vars.webhookId)}`, undefined, { auth: 'key' }));

op('GET /api/v1/sessions', 'session registry', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/sessions', undefined, { auth: 'lead' }));

op('POST /api/v1/sessions/{id}/revoke', 'revoke engineer session', [200], async side =>
  rawRequest(side, 'POST', `/api/v1/sessions/${encodeURIComponent(side.vars.engineerSid)}/revoke`, undefined, { auth: 'lead' }));

op('DELETE /api/v1/workers/{id}', 'delete hired worker', [200], async side =>
  rawRequest(side, 'DELETE', `/api/v1/workers/${encodeURIComponent(side.vars.workerId)}`, undefined, { auth: 'key' }));

op('DELETE /api/v1/faults/{id}', 'delete custom fault', [200], async side =>
  rawRequest(side, 'DELETE', '/api/v1/faults/parity_fault', undefined, { auth: 'key' }));

op(null, 'close shift', [200], async side =>
  rawRequest(side, 'POST', '/api/rooms/close', {}, { auth: 'lead' }));

op('GET /api/v1/shifts', 'closed shift list', [200], async side =>
  rawRequest(side, 'GET', '/api/v1/shifts', undefined, { auth: 'lead' }));

op('GET /api/v1/shifts/{code}', 'closed shift detail', [200], async side =>
  rawRequest(side, 'GET', `/api/v1/shifts/${encodeURIComponent(side.room)}`, undefined, { auth: 'lead' }));

op('GET /api/v1/shifts/{code}/journal', 'closed shift journal', [200], async side =>
  rawRequest(side, 'GET', `/api/v1/shifts/${encodeURIComponent(side.room)}/journal`, undefined, { auth: 'lead' }));

// ── webhook receiver ─────────────────────────────────────────────────────────

let WEBHOOK_BASE = '';
let webhookServer = null;
async function startWebhookReceiver() {
  const port = await freePort();
  WEBHOOK_BASE = `http://127.0.0.1:${port}`;
  webhookServer = createHttpServer((req, res) => {
    req.resume();
    req.on('end', () => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); });
  });
  await new Promise((resolveListen, reject) => {
    webhookServer.once('error', reject);
    webhookServer.listen(port, '127.0.0.1', resolveListen);
  });
}

/** Копия реальной базы (55 МБ) — проверка, что Go открывает существующий
 *  SQLite без пересоздания и отдаёт health. Рабочая data/lineops.db не трогается. */
async function checkExistingSQLite(goBin) {
  const source = join(ROOT, 'data/lineops.db');
  if (!existsSync(source)) {
    skipped.push('SQLite existing DB: data/lineops.db отсутствует');
    return;
  }
  // /tmp часто смонтирован как tmpfs с малым лимитом; 55 МБ копии кладём в
  // кэш пользователя, оставляя рабочие временные файлы в TMPDIR.
  const dataTmp = process.env.LINEOPS_DATA_TMP
    || (process.env.HOME ? join(process.env.HOME, '.cache', 'lineops-sdd-tmp') : WORK);
  mkdirSync(dataTmp, { recursive: true });
  const db = join(dataTmp, `lineops-existing-${process.pid}-${Date.now()}.db`);
  copyFileSync(source, db);
  const port = await freePort();
  const logPath = join(WORK, 'existing.log');
  const out = createWriteStream(logPath);
  const child = spawn(goBin, ['-addr', `127.0.0.1:${port}`, '-db', db, '-static', join(WORK, 'static')], {
    cwd: ROOT, env: serverEnv('go', port, db), stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.pipe(out);
  child.stderr.pipe(out);
  try {
    await waitForHealth(`http://127.0.0.1:${port}`, 'Go existing DB', child, logPath);
    const res = await fetch(`http://127.0.0.1:${port}/api/health`);
    const body = await res.json();
    apiResults.push({
      name: 'SQLite existing DB (copy of data/lineops.db)',
      state: res.ok && body.ok === true ? 'PASS' : 'FAIL',
      detail: `HTTP ${res.status}, rooms=${body.rooms} version=${body.version}`,
    });
  } finally {
    child.kill('SIGTERM');
    const deadline = Date.now() + 5000;
    while (child.exitCode == null && Date.now() < deadline) await sleep(50);
    if (child.exitCode == null) child.kill('SIGKILL');
    rmSync(db, { force: true });
    rmSync(`${db}-wal`, { force: true });
    rmSync(`${db}-shm`, { force: true });
  }
}

// ── run ──────────────────────────────────────────────────────────────────────

function printTable(title, rows) {
  log(`\n${title}`);
  log('─'.repeat(96));
  for (const row of rows) {
    const mark = row.state === 'PASS' ? 'PASS' : row.state === 'SKIP' ? 'SKIP' : 'FAIL';
    log(`${mark.padEnd(4)} ${(row.route ?? row.name).padEnd(52)} ${String(row.detail ?? '').slice(0, 38)}`);
  }
}

async function main() {
  log(`differential: work dir ${WORK}`);
  if (!existsSync(join(ROOT, 'server/build/engine.mjs'))) {
    throw new Error('server/build/engine.mjs отсутствует: выполните npm run build:engine для Node-оракула');
  }

  const goBin = join(WORK, process.platform === 'win32' ? 'lineops-server.exe' : 'lineops-server');
  const build = spawnSync('go', ['build', '-o', goBin, './cmd/lineops-server'], { cwd: ENGINE_GO, stdio: 'inherit' });
  if (build.status !== 0) throw new Error('go build ./cmd/lineops-server failed');

  await startWebhookReceiver();
  const [goPort, nodePort] = await Promise.all([freePort(), freePort()]);
  const goDb = join(WORK, 'go.db');
  const nodeDb = join(WORK, 'node.db');

  mkdirSync(join(WORK, 'static'), { recursive: true });
  const go = startServer('go', goBin, ['-addr', `127.0.0.1:${goPort}`, '-db', goDb, '-static', join(WORK, 'static')], ROOT, serverEnv('go', goPort, goDb), goPort);
  const node = startServer('node', process.execPath, ['server/index.mjs'], ROOT, serverEnv('node', nodePort, nodeDb), nodePort);

  await Promise.all([
    waitForHealth(go.base, 'Go server', go.child, go.logPath),
    waitForHealth(node.base, 'Node oracle', node.child, node.logPath),
  ]);
  log(`Go   ${go.base}`);
  log(`Node ${node.base}`);

  const a = makeSide('node', node);
  const b = makeSide('go', go);

  await bootstrap(a);
  await bootstrap(b);
  await Promise.all([pauseSimulation(a), pauseSimulation(b)]);
  apiResults.push({ name: 'WS SET_PAUSED', state: 'PASS', detail: 'ack' });

  // Базовый API: здоровье, регистрация, список смен, вход инженера, PIN смены.
  const apiA = await apiChecks(a);
  const apiB = await apiChecks(b);
  await Promise.all([tick(a), tick(b)]);
  for (const [name, left, right] of [
    ['GET /api/health', apiA.health, apiB.health],
    ['POST /api/account/check', apiA.check, apiB.check],
    ['POST /api/login (engineer PIN)', apiA.engineer, apiB.engineer],
    ['GET /api/shift/access', apiA.access, apiB.access],
  ]) {
    const diffs = compareResponses(a, left, b, right);
    apiResults.push({
      name,
      state: left.status === right.status && diffs.length === 0 ? 'PASS' : 'FAIL',
      detail: left.status !== right.status ? `status Node=${left.status} Go=${right.status}` : diffs[0] ?? '',
    });
  }

  for (const item of ops) {
    let left;
    let right;
    let error = '';
    try {
      await Promise.all([tick(a), tick(b)]);
      left = await item.run(a);
      right = await item.run(b);
    } catch (err) {
      error = err.stack || String(err);
    }
    if (error) {
      failures.push(`${item.name}: ${error}`);
      opResults.push({ route: item.route, name: item.name, state: 'FAIL', detail: error.split('\n')[0] });
      continue;
    }
    const diffs = compareResponses(a, left, b, right);
    const expected = item.expect ?? [];
    const badStatus = expected.length > 0 && (!expected.includes(left.status) || !expected.includes(right.status));
    const pass = left.status === right.status && diffs.length === 0 && !badStatus;
    if (!pass) {
      const detail = badStatus
        ? `unexpected status Node=${left.status} Go=${right.status}, want ${expected.join('/')}`
        : `status Node=${left.status} Go=${right.status}; ${diffs[0] ?? ''}`;
      failures.push(`${item.name}: ${detail}`);
      if (diffs.length > 1) failures.push(`  +${diffs.length - 1} more shape differences`);
    }
    opResults.push({
      route: item.route,
      name: item.name,
      state: pass ? 'PASS' : 'FAIL',
      status: `${left.status}/${right.status}`,
      detail: pass ? `${left.status}/${right.status}` : (badStatus ? `status ${left.status}/${right.status} want ${expected.join('/')}` : diffs[0] ?? ''),
      diffs,
    });
  }

  await checkExistingSQLite(goBin);

  // Таблица по маршрутам инвентаря: все операции маршрута должны совпасть.
  const byRoute = new Map();
  for (const item of opResults) {
    if (!item.route) continue;
    const row = byRoute.get(item.route) ?? { route: item.route, state: 'PASS', detail: '', ops: 0 };
    row.ops++;
    if (item.state !== 'PASS') {
      row.state = 'FAIL';
      row.detail = item.detail;
    } else if (!row.detail) {
      row.detail = item.detail ?? '';
    }
    byRoute.set(item.route, row);
  }
  const table = V1_ROUTES.map(route => byRoute.get(route) ?? { route, state: 'FAIL', detail: 'маршрут не вызван', ops: 0 });
  const covered = table.filter(row => row.state !== 'MISSING' && row.ops > 0).length;
  const passed = table.filter(row => row.state === 'PASS').length;

  printTable('Базовый API (сравнение ответов Node и Go)', apiResults);
  printTable(`Дифференциальная таблица /api/v1: ${passed}/${V1_ROUTES.length} маршрутов совпали`, table);

  const failedOps = opResults.filter(item => item.state !== 'PASS');
  if (failedOps.length > 0) {
    log('\nРасхождения по операциям');
    log('─'.repeat(96));
    for (const item of failedOps) {
      log(`FAIL ${item.name} (${item.status ?? '—'}): ${item.detail}`);
      for (const diff of item.diffs ?? []) log(`     ${diff}`);
    }
  }

  const extraRoutes = [...byRoute.keys()].filter(route => !V1_ROUTES.includes(route));
  const missingRoutes = V1_ROUTES.filter(route => !byRoute.has(route));
  if (extraRoutes.length) failures.push(`маршруты вне инвентаря: ${extraRoutes.join(', ')}`);
  if (missingRoutes.length) failures.push(`маршруты инвентаря не вызваны: ${missingRoutes.join(', ')}`);

  log('\nИтог');
  log('─'.repeat(96));
  log(`v1 покрытие: ${covered}/${V1_ROUTES.length}, совпало: ${passed}/${V1_ROUTES.length}`);
  log(`базовый API: ${apiResults.filter(r => r.state === 'PASS').length}/${apiResults.length}`);
  log(`операций: ${opResults.length}, из них вспомогательных: ${opResults.filter(r => !r.route).length}`);
  log(`пропусков: ${skipped.length}`);
  if (failures.length > 0) {
    log(`\nDIFFERENTIAL FAIL: ${failures.length} проблем(ы)`);
    for (const failure of failures) log(`  - ${failure}`);
    return 1;
  }
  log('\nDIFFERENTIAL PASS: Node и Go совпали по всем 94 маршрутам /api/v1');
  return 0;
}

let exitCode = 1;
try {
  exitCode = await main();
} catch (err) {
  console.error(`differential: ${err.stack || err}`);
  if (servers.length) {
    for (const server of servers) {
      console.error(`--- ${server.name} log (${server.logPath}) ---`);
      console.error(readFile(server.logPath).split('\n').slice(-80).join('\n'));
    }
  }
  exitCode = 1;
} finally {
  await stopServers();
  webhookServer?.close();
  if (!process.env.LINEOPS_KEEP_TEMP) rmSync(WORK, { recursive: true, force: true });
  else console.error(`differential: temp kept at ${WORK}`);
}
process.exit(exitCode);
