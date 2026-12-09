/**
 * API и журнал работы: спецификация совпадает с кодом, у каждого ответа есть
 * requestId, ошибки одного вида, единая лента смены, метрики, строки журнала
 * без секретов.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { hashPassword, signToken } from './auth.mjs';
import { openStore } from './store.mjs';
import { createApp, clientIp, ERROR_TEXT } from './app.mjs';
import { createLogger, redact } from './log.mjs';
import { Metrics } from './metrics.mjs';
import { openapiSpec } from './openapi.mjs';
import { mergeTimeline, timelineCsv } from './timeline.mjs';
import { ShiftEngine } from '../src/engine/ShiftEngine';
import { resetWeatherOverrides } from '../src/services/dijkstra';
import { SVO_STAND_GROUPS } from '../src/constants';

const S1 = SVO_STAND_GROUPS.B[0];
const call = id => ({
  id, standId: S1, standLabel: `Стоянка ${S1.replace('STAND_', '')}`, aircraftType: 'Airbus A320neo', categoryCode: 'B1',
  categoryLabel: 'ОТО', priority: 'URGENT', status: 'QUEUED', crew: [], arrivedCount: 0, maxEtaMinutes: 12,
  slaLimitMinutes: 15, withinSla: true, createdAt: '', elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 40,
  requiredCrew: [{ categoryCode: 'B1', count: 1 }]
});

describe('API: спецификация, ошибки, лента, метрики', () => {
  let app;
  let lines;
  beforeEach(() => { lines = []; });
  afterEach(async () => { vi.restoreAllMocks(); await app?.close(); app = null; resetWeatherOverrides(); });

  const start = async (store = openStore()) => {
    store.putUser('dispatcher', hashPassword('pw-d'), 'DISPATCHER');
    app = createApp({
      store, engineerPin: '4321', secret: 'test-secret', openStand: true,
      // Стенд тестов — Шереметьево (SVO_STAND_GROUPS), назначение бригад автоматическое.
      createEngine: () => {
        const e = new ShiftEngine({ airfieldMode: 'SVO' });
        e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
        return e;
      },
      restoreEngine: s => ShiftEngine.restore(s),
      log: createLogger({ level: 'debug', format: 'json', write: l => lines.push(JSON.parse(l)) })
    });
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    return { base: `http://127.0.0.1:${port}`, store };
  };
  const post = (base, path, body, headers = {}) => fetch(base + path, { method: 'POST', body: JSON.stringify(body), headers });
  const auth = token => ({ authorization: `Bearer ${token}` });
  const deskClient = login => ({ role: 'DISPATCHER', login, workerId: null, send() {} });

  it('каждый маршрут описан в OpenAPI, и каждый путь спецификации существует', async () => {
    await start();
    // Старые CSV-алиасы оставлены для совместимости клиентов; канонический /api/shifts/export?format=csv описан в спецификации.
    const legacyCsvAliases = new Set([
      'GET /api/shift/events.csv', 'GET /api/shift/export.csv',
      'GET /api/shifts/export.csv', 'GET /api/v1/events/export.csv'
    ]);
    const inCode = app.routes.map(r => `${r.method} ${r.path}`).filter(r => !legacyCsvAliases.has(r)).sort();
    const inSpec = Object.entries(openapiSpec.paths).flatMap(([p, ops]) => Object.keys(ops).map(m => `${m.toUpperCase()} ${p}`)).sort();
    expect(inSpec).toEqual(inCode);
    // Закрытые маршруты помечены в спецификации как требующие токена, и наоборот
    for (const r of app.routes.filter(r => !legacyCsvAliases.has(`${r.method} ${r.path}`))) {
      const op = openapiSpec.paths[r.path][r.method.toLowerCase()];
      expect(!!op.security, `${r.method} ${r.path}`).toBe(!!r.auth);
      if (r.auth) expect(op.responses[401], `${r.method} ${r.path}`).toBeDefined();
    }
    // Ссылки на схемы не битые
    const refs = JSON.stringify(openapiSpec).match(/#\/components\/[a-z]+\/[A-Za-z]+/gi);
    for (const ref of new Set(refs)) {
      const [, , kind, name] = ref.split('/');
      expect(openapiSpec.components[kind]?.[name], ref).toBeDefined();
    }
  });

  it('спецификация и страница документации отдаются сервером', async () => {
    const { base } = await start();
    const spec = await (await fetch(base + '/api/openapi.json')).json();
    expect(spec.openapi).toBe('3.0.3');
    expect(spec.paths['/api/timeline']).toBeDefined();
    const page = await fetch(base + '/lineops/api/docs');
    expect(page.headers.get('content-type')).toContain('text/html');
    expect(await page.text()).toContain('swagger-ui');
  });

  it('LINEOPS_DOCS=0: спецификация и Swagger UI закрыты (404), остальной API работает', async () => {
    const localApp = createApp({
      store: openStore(), engineerPin: '4321', secret: 'test-secret', openStand: true, docs: false,
      createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s)
    });
    const base = `http://127.0.0.1:${await localApp.listen(0, '127.0.0.1', { runClock: false })}`;
    try {
      expect((await fetch(base + '/api/openapi.json')).status).toBe(404);
      expect((await fetch(base + '/api/docs')).status).toBe(404);
      expect((await fetch(base + '/api/docs/swagger-ui.css')).status).toBe(404);
      expect((await fetch(base + '/api/docs/swagger-ui-bundle.js')).status).toBe(404);
      expect((await fetch(base + '/api/health')).status).toBe(200);
    } finally { await localApp.close(); }
  });

  it('requestId: свой принимается, иначе выдаётся; ошибки одного вида', async () => {
    const { base } = await start();
    const mine = await fetch(base + '/api/health', { headers: { 'x-request-id': 'nginx-abc123' } });
    expect(mine.headers.get('x-request-id')).toBe('nginx-abc123');
    const junk = await fetch(base + '/api/health', { headers: { 'x-request-id': 'bad id; drop' } });
    expect(junk.headers.get('x-request-id')).toMatch(/^[0-9a-f]{16}$/);

    const nf = await fetch(base + '/api/nope');
    expect(nf.status).toBe(404);
    const body = await nf.json();
    expect(body).toEqual({ error: 'not_found', message: ERROR_TEXT.not_found, requestId: nf.headers.get('x-request-id') });

    const wrongMethod = await fetch(base + '/api/login');
    expect(wrongMethod.status).toBe(405);
    expect((await wrongMethod.json()).error).toBe('method_not_allowed');

    const unauth = await fetch(base + '/api/journal');
    expect(unauth.status).toBe(401);
    expect((await unauth.json()).message).toMatch(/вход/i);

    const bad = await post(base, '/api/login', 'не json');
    expect(bad.status).toBe(401); // строка — валидный JSON без логина
    const broken = await fetch(base + '/api/login', { method: 'POST', body: '{' });
    expect(broken.status).toBe(400);
    expect((await broken.json()).error).toBe('bad_json');
  });

  it('неверные параметры журнала — 400, а не тихая подстановка', async () => {
    const { base } = await start();
    const { token } = await (await post(base, '/api/rooms', {})).json();
    for (const q of ['limit=abc', 'limit=0', 'after=-1', 'limit=1.5']) {
      const res = await fetch(`${base}/api/journal?${q}`, { headers: auth(token) });
      expect(res.status, q).toBe(400);
      expect((await res.json()).error).toBe('bad_query');
    }
    expect((await fetch(`${base}/api/journal?limit=5000`, { headers: auth(token) })).status).toBe(200); // большее урезается до 1000
    expect((await fetch(`${base}/api/timeline?format=xml`, { headers: auth(token) })).status).toBe(400);
    expect((await fetch(`${base}/api/timeline?kinds=command,secret`, { headers: auth(token) })).status).toBe(400);
  });

  it('токен без смены журналы не читает (иначе увидел бы все смены)', async () => {
    const { base } = await start();
    const old = signToken({ role: 'DISPATCHER', login: 'dispatcher' }, 'test-secret', 60);
    expect((await fetch(base + '/api/journal', { headers: auth(old) })).status).toBe(401);
  });

  it('хранилище с асинхронным чтением (PostgreSQL): журнал приходит списком, а не {}', async () => {
    const store = openStore();
    const sync = store.listEvents;
    store.listEvents = async q => sync(q);
    const { base } = await start(store);
    const { token } = await (await post(base, '/api/rooms', {})).json();
    const list = await (await fetch(base + '/api/journal', { headers: auth(token) })).json();
    expect(Array.isArray(list)).toBe(true);
    expect(list.some(e => e.type === 'login')).toBe(true);
  });

  it('единая лента: команда, решение и отказ — по времени, только своей смены', async () => {
    const { base } = await start();
    const a = await (await post(base, '/api/rooms', {})).json();
    const b = await (await post(base, '/api/rooms', {})).json();
    const host = app.rooms.get(a.room).host;
    host.onMessage(deskClient('dispatcher'), { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    host.onMessage(deskClient('dispatcher'), { t: 'cmd', id: 2, cmd: { type: 'MANUAL_ASSIGN', taskId: 'T1', workerId: 'w' } });

    const res = await fetch(base + '/api/timeline', { headers: auth(a.token) });
    expect(res.status).toBe(200);
    const tl = await res.json();
    expect(tl.room).toBe(a.room);
    const kinds = new Set(tl.items.map(r => r.kind));
    expect([...kinds].sort()).toEqual(['command', 'decision', 'event']);
    const created = tl.items.find(r => r.type === 'CREATE_CALL');
    expect(created.summary).toContain('Вызов');
    expect(created.actor).toBe('dispatcher');
    const rejected = tl.items.find(r => r.type === 'command_rejected');
    expect(rejected.summary).toBe('Команда MANUAL_ASSIGN отклонена: shift_lead_only');
    expect(tl.items.find(r => r.kind === 'decision').summary).toMatch(/Назначение T1 .* мин/);
    // новые первыми
    for (let i = 1; i < tl.items.length; i++) expect(tl.items[i - 1].ts).toBeGreaterThanOrEqual(tl.items[i].ts);

    const other = await (await fetch(base + '/api/timeline', { headers: auth(b.token) })).json();
    expect(other.items.some(r => r.type === 'CREATE_CALL' || r.type === 'command_rejected')).toBe(false);

    const onlyCmd = await (await fetch(base + '/api/timeline?kinds=command&actor=dispatcher', { headers: auth(a.token) })).json();
    expect(onlyCmd.items.every(r => r.kind === 'command')).toBe(true);
  });

  it('выгрузка ленты: CSV для Excel и NDJSON', async () => {
    const { base } = await start();
    const a = await (await post(base, '/api/rooms', {})).json();
    app.rooms.get(a.room).host.onMessage(deskClient('dispatcher'), { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });

    const csv = await fetch(base + '/api/timeline?format=csv', { headers: auth(a.token) });
    expect(csv.headers.get('content-type')).toContain('text/csv');
    expect(csv.headers.get('content-disposition')).toMatch(new RegExp(`attachment; filename="lineops-${a.room}-.*\\.csv"`));
    const bytes = Buffer.from(await csv.arrayBuffer());
    expect([...bytes.subarray(0, 3)]).toEqual([0xEF, 0xBB, 0xBF]); // BOM: Excel открывает кириллицу без кракозябр
    const text = bytes.toString('utf8').slice(1);
    expect(text.split('\r\n')[0]).toBe('Время (UTC с мс);Категория;Инициатор;Роль;Событие;Время смены (сек);Время формирования кандидатов (мс);Описание;Параметры');
    expect(text).toContain('CREATE_CALL');

    const nd = await (await fetch(base + '/api/timeline?format=ndjson', { headers: auth(a.token) })).text();
    const rows = nd.trim().split('\n').map(l => JSON.parse(l));
    expect(rows.some(r => r.type === 'CREATE_CALL')).toBe(true);
  });

  it('метрики Prometheus: запросы, входы, команды с кодами отказов', async () => {
    const { base } = await start();
    const a = await (await post(base, '/api/rooms', {})).json();
    await post(base, '/api/login', { login: 'dispatcher', password: 'неверный' });
    const host = app.rooms.get(a.room).host;
    host.onMessage(deskClient('dispatcher'), { t: 'cmd', id: 1, cmd: { type: 'CREATE_CALL', task: call('T1') } });
    host.onMessage(deskClient('dispatcher'), { t: 'cmd', id: 2, cmd: { type: 'NO_SUCH' } });

    const res = await fetch(base + '/api/metrics');
    expect(res.headers.get('content-type')).toContain('text/plain');
    const m = await res.text();
    expect(m).toContain('# TYPE lineops_http_requests_total counter');
    expect(m).toMatch(/lineops_http_requests_total\{method="POST",route="\/api\/rooms",status="200"\} 1/);
    expect(m).toMatch(/lineops_logins_total\{result="fail"\} 1/);
    expect(m).toMatch(/lineops_commands_total\{code="unknown_command",result="rejected"\} 1/);
    expect(m).toMatch(/lineops_commands_by_type_total\{type="CREATE_CALL"\} 1/);
    expect(m).toMatch(/lineops_decisions_total\{audit="(ok|fail)",priority="URGENT"\} 1/);
    expect(m).toMatch(/lineops_rooms_open 1/);
    expect(m).toMatch(/lineops_http_request_duration_seconds_bucket\{route="\/api\/rooms",le="\+Inf"\} 1/);
    // Неизвестные адреса не плодят метки
    await fetch(base + '/api/a1'); await fetch(base + '/api/a2');
    expect(await (await fetch(base + '/api/metrics')).text()).toMatch(/route="unmatched",status="404"\} 2/);
  });

  it('журнал работы: строка на запрос с requestId и кто вызвал; пароля в журнале нет', async () => {
    const { base } = await start();
    const res = await post(base, '/api/login', { login: 'dispatcher', password: 'pw-d' }, { 'x-request-id': 'req-login-1' });
    await res.json();
    await post(base, '/api/login', { login: 'dispatcher', password: 'секрет-123' });
    await new Promise(r => setTimeout(r, 20));

    const http = lines.find(l => l.msg === 'http' && l.reqId === 'req-login-1');
    expect(http).toMatchObject({ level: 'info', method: 'POST', path: '/api/login', status: 200, actor: 'dispatcher', role: 'DISPATCHER' });
    expect(typeof http.ms).toBe('number');
    expect(lines.find(l => l.msg === 'login_failed')).toMatchObject({ level: 'warn', login: 'dispatcher', reason: 'password' });
    expect(JSON.stringify(lines)).not.toContain('секрет-123');
    expect(JSON.stringify(lines)).not.toContain('pw-d');
    expect(lines.find(l => l.msg === 'room_opened')).toBeDefined();
  });
});

describe('журнал работы: модуль', () => {
  it('скрывает секреты, разворачивает ошибки, режет глубину', () => {
    const r = redact({ login: 'a', password: 'x', token: 't', headers: { authorization: 'Bearer 1' }, pin: '', err: new Error('boom'), deep: { a: { b: { c: { d: { e: 1 } } } } } });
    expect(r.password).toBe('[скрыто]');
    expect(r.token).toBe('[скрыто]');
    expect(r.headers.authorization).toBe('[скрыто]');
    expect(r.pin).toBe(''); // пустое и так ничего не выдаёт
    expect(r.err).toMatchObject({ name: 'Error', message: 'boom' });
    expect(r.deep.a.b.c).toBe('[…]');
  });

  it('уровень отсекает подробности; child добавляет поля', () => {
    const out = [];
    const log = createLogger({ level: 'warn', format: 'json', write: l => out.push(JSON.parse(l)), now: () => 0 });
    log.info('не попадёт');
    log.child({ room: 'K7Q2' }).warn('попадёт', { code: 'x' });
    expect(out).toEqual([{ ts: '1970-01-01T00:00:00.000Z', level: 'warn', msg: 'попадёт', room: 'K7Q2', code: 'x' }]);
  });
});

describe('адрес клиента за прокси', () => {
  const req = (remote, xff) => ({ socket: { remoteAddress: remote }, headers: xff ? { 'x-forwarded-for': xff } : {} });
  it('прямое подключение — адрес сокета, заголовок не принимается', () => {
    expect(clientIp(req('203.0.113.5', '1.1.1.1'))).toBe('203.0.113.5');
  });
  it('через nginx — последний внешний адрес цепочки; подделка слева не помогает', () => {
    expect(clientIp(req('172.18.0.3', '198.51.100.7, 172.18.0.1'))).toBe('198.51.100.7');
    expect(clientIp(req('127.0.0.1', '6.6.6.6, 198.51.100.7'))).toBe('198.51.100.7');
    expect(clientIp(req('127.0.0.1'))).toBe('127.0.0.1');
  });
});

describe('лента и метрики: модули', () => {
  it('CSV не исполняет формулы и экранирует разделители', () => {
    const csv = timelineCsv([{ time: 't', kind: 'event', actor: '=HYPERLINK("x")', type: 'login', summary: 'a;b "c"', data: {} }]);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('"a;b ""c"""');
  });
  it('большие массивы в ленте сворачиваются в число', () => {
    const [row] = mergeTimeline({ commands: [{ id: 1, ts: 1, simSec: 0, actor: 'd', role: 'DISPATCHER', type: 'SET_AIRFIELD', payload: { mode: 'CUSTOM', customElements: new Array(300).fill({}) } }] });
    expect(row.data.customElements).toBe('[300 элементов]');
    expect(row.summary).toBe('Схема аэродрома: CUSTOM');
  });
  it('гистограмма считает накопительно', () => {
    const m = new Metrics();
    m.observe('t', 'h', {}, 0.02, [0.01, 0.05, 1]);
    m.observe('t', 'h', {}, 0.5, [0.01, 0.05, 1]);
    const text = m.render();
    expect(text).toContain('t_bucket{le="0.01"} 0');
    expect(text).toContain('t_bucket{le="0.05"} 1');
    expect(text).toContain('t_bucket{le="1"} 2');
    expect(text).toContain('t_count 2');
  });
});

describe('WebSocket: проверка живости', () => {
  let app;
  afterEach(async () => { await app?.close(); app = null; resetWeatherOverrides(); });

  it('клиент без ответа на ping отключается; живой получает hb и остаётся', async () => {
    const { WebSocket } = await import('ws');
    const store = openStore();
    app = createApp({ store, engineerPin: '1', secret: 's', openStand: true, heartbeatMs: 80, createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    const { token } = await (await fetch(`http://127.0.0.1:${port}/api/rooms`, { method: 'POST' })).json();
    const open = autoPong => new Promise(resolve => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { autoPong });
      const got = [];
      ws.on('message', m => got.push(JSON.parse(m.toString())));
      ws.on('open', () => { ws.send(JSON.stringify({ t: 'auth', token })); resolve({ ws, got, closed: new Promise(r => ws.on('close', c => r(c))) }); });
    });
    const alive = await open(true);
    const dead = await open(false);
    expect(await dead.closed).toBe(1006);
    await new Promise(r => setTimeout(r, 250));
    expect(alive.ws.readyState).toBe(1);
    expect(alive.got.some(m => m.t === 'hb')).toBe(true);
    expect(app.metrics.value('lineops_ws_dead_total')).toBe(1);
    alive.ws.close();
  });
});

describe('WebSocket: пределы размера и частоты', () => {
  let app;
  afterEach(async () => { await app?.close(); app = null; resetWeatherOverrides(); });

  const boot = async () => {
    const { WebSocket } = await import('ws');
    app = createApp({ store: openStore(), engineerPin: '1', secret: 's', openStand: true, createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    const { token } = await (await fetch(`http://127.0.0.1:${port}/api/rooms`, { method: 'POST' })).json();
    const open = () => new Promise(resolve => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      const got = [];
      ws.on('message', m => got.push(JSON.parse(m.toString())));
      const closed = new Promise(r => ws.on('close', c => r(c)));
      ws.on('open', () => resolve({ ws, got, closed }));
    });
    return { token, open };
  };
  const until = async (pred, ms = 3000) => { const t0 = Date.now(); while (!pred() && Date.now() - t0 < ms) await new Promise(r => setTimeout(r, 10)); };

  it('до входа большое сообщение не принимается; диспетчерской — можно', async () => {
    const { token, open } = await boot();
    const anon = await open();
    anon.ws.send(JSON.stringify({ t: 'auth', token, pad: 'x'.repeat(100_000) }));
    expect(await anon.closed).toBe(1009);

    const desk = await open();
    desk.ws.send(JSON.stringify({ t: 'auth', token }));
    await until(() => desk.got.some(m => m.t === 'ready'));
    desk.ws.send(JSON.stringify({ t: 'ping', pad: 'x'.repeat(500_000) }));
    await new Promise(r => setTimeout(r, 100));
    expect(desk.ws.readyState).toBe(1);
    desk.ws.close();
  });

  it('поток команд: пачка проходит, лишнее — rate_limited, заваливание — отключение', async () => {
    const { token, open } = await boot();
    const { burst } = app.wsLimits.rate.desk;
    const desk = await open();
    desk.ws.send(JSON.stringify({ t: 'auth', token }));
    await until(() => desk.got.some(m => m.t === 'ready'));
    for (let i = 1; i <= burst + 100; i++) desk.ws.send(JSON.stringify({ t: 'cmd', id: i, cmd: { type: 'SET_PAUSED', paused: i % 2 === 0 } }));
    await until(() => desk.got.filter(m => m.t === 'ack').length >= burst + 100);
    const acks = desk.got.filter(m => m.t === 'ack');
    expect(acks.filter(a => a.ok).length).toBeGreaterThanOrEqual(burst);
    expect(acks.some(a => a.error === 'rate_limited')).toBe(true);
    expect(desk.ws.readyState).toBe(1); // пачка — ещё не повод отключать

    for (let i = 0; i < app.wsLimits.floodClose + 200; i++) desk.ws.send('{"t":"ping"}');
    expect(await desk.closed).toBe(1008);
    expect(app.metrics.value('lineops_ws_limited_total', { reason: 'rate' })).toBeGreaterThan(0);
  }, 10_000);
});

describe('METAR: кэш и запасная сводка', () => {
  let app;
  afterEach(async () => { await app?.close(); app = null; resetWeatherOverrides(); });

  it('5 минут из кэша, одновременные запросы — один поход наружу, сбой — прежняя сводка', async () => {
    const { parseMetarWeather } = await import('../src/core/weather');
    let clock = 1_800_000_000_000;
    let calls = 0;
    let fail = false;
    const store = openStore();
    // Закрытый сервер: смену открывает начальник смены
    store.putUser('dispatcher', hashPassword('pw'), 'SHIFT_LEAD');
    app = createApp({
      store, engineerPin: '1', secret: 's', now: () => clock, parseMetar: parseMetarWeather,
      fetchMetar: async () => { calls++; await new Promise(r => setTimeout(r, 20)); if (fail) throw new Error('down'); return 'METAR UUEE 150300Z 05007MPS 9999 BKN030 M03/M05 Q1012'; },
      createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s)
    });
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    const base = `http://127.0.0.1:${port}`;
    const { token } = await (await fetch(base + '/api/login', { method: 'POST', body: JSON.stringify({ login: 'dispatcher', password: 'pw' }) })).json();
    const metar = async () => { const r = await fetch(base + '/api/weather/metar', { method: 'POST', headers: { authorization: `Bearer ${token}` } }); return { status: r.status, body: await r.json() }; };

    const [a, b] = await Promise.all([metar(), metar()]);
    expect(calls).toBe(1);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    clock += 4 * 60_000;
    expect((await metar()).body).toMatchObject({ cached: true, stale: false, ageSec: 240 });
    expect(calls).toBe(1);
    clock += 2 * 60_000;
    expect((await metar()).body.cached).toBe(false);
    expect(calls).toBe(2);

    fail = true;
    clock += 10 * 60_000;
    expect((await metar()).body).toMatchObject({ stale: true, cached: true });
    clock += 2 * 3600_000;
    const down = await metar();
    expect(down.status).toBe(502);
    expect(down.body.error).toBe('metar_unavailable');
  });
});

describe('перебор кодов смены и сведения о смене без входа', () => {
  let app;
  afterEach(async () => { await app?.close(); app = null; resetWeatherOverrides(); });
  const boot = async () => {
    app = createApp({ store: openStore(), engineerPin: '1', secret: 's', openStand: true, createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    return `http://127.0.0.1:${port}`;
  };

  it('список сотрудников: человеку хватает, перебор кодов упирается в 429', async () => {
    const base = await boot();
    const { room } = await (await fetch(base + '/api/rooms', { method: 'POST' })).json();
    expect((await fetch(`${base}/api/workers?room=${room}`)).status).toBe(200);
    // Ошибся кодом пару раз — ничего страшного
    for (const code of ['AAAA', 'BBBB']) expect((await fetch(`${base}/api/workers?room=${code}`)).status).toBe(404);
    let limited = 0;
    for (let i = 0; i < 35; i++) if ((await fetch(`${base}/api/workers?room=Z${String(i).padStart(3, '0')}`)).status === 429) limited++;
    expect(limited).toBeGreaterThan(0);
    // После перебора и верный код с этого адреса закрыт: иначе перебор просто продолжился бы
    const blocked = await fetch(`${base}/api/workers?room=${room}`);
    expect(blocked.status).toBe(429);
    expect((await blocked.json()).error).toBe('too_many_requests');
  });

  it('с одного адреса открывается не больше 5 смен, чтобы один человек не занял все места', async () => {
    const base = await boot();
    const made = [];
    // Предел одновременных смен по умолчанию (server/rooms.mjs: maxRooms = 5).
    for (let i = 0; i < 5; i++) made.push(await (await fetch(base + '/api/rooms', { method: 'POST' })).json());
    // Брошенную смену вытесняют; занятые диспетчерскими смены мест не отдают.
    for (const r of made) app.rooms.get(r.room).host.addClient({ role: 'DISPATCHER', login: 'dispatcher', send() {} });
    const over = await fetch(base + '/api/rooms', { method: 'POST' });
    expect(over.status).toBe(503);
    expect((await over.json()).error).toBe('no_free_rooms');
    // Закрыл свою смену, значит место освободилось
    expect((await fetch(base + '/api/rooms/close', { method: 'POST', headers: { authorization: `Bearer ${made[0].token}` } })).status).toBe(200);
    expect((await fetch(base + '/api/rooms', { method: 'POST' })).status).toBe(200);
    // Вход без кода смены тоже считается: новая смена создаётся только в пределе
    const login = await fetch(base + '/api/login', { method: 'POST', body: JSON.stringify({ login: 'dispatcher', password: '' }) });
    expect([401, 503]).toContain(login.status);
  });

  it('страница /api/docs автономна: не зависит от внешних CDN и отдаёт локальные Swagger UI ассеты', async () => {
    const base = await boot();
    const res = await fetch(base + '/api/docs');
    expect(res.status).toBe(200);
    const html = await res.text();
    // Нет внешних обращений к CDN
    expect(html).not.toContain('unpkg.com');
    expect(html.match(/<(script|link)\b[^>]*(src|href)="https:[^>]*>/g)).toBeNull();
    // Подключаются локальные ассеты
    expect(html).toContain('href="./docs/swagger-ui.css"');
    expect(html).toContain('src="./docs/swagger-ui-bundle.js"');

    // Сервер отдаёт локальный CSS и JS
    const css = await fetch(base + '/api/docs/swagger-ui.css');
    expect(css.status).toBe(200);
    expect(css.headers.get('content-type')).toContain('text/css');
    const cssText = await css.text();
    expect(cssText).toContain('.swagger-ui');

    const js = await fetch(base + '/api/docs/swagger-ui-bundle.js');
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toContain('application/javascript');
    const jsText = await js.text();
    expect(jsText).toContain('SwaggerUIBundle');
  });

  it('/api/health?room= без токена этой смены сведений о смене не даёт', async () => {
    const base = await boot();
    const a = await (await fetch(base + '/api/rooms', { method: 'POST' })).json();
    const b = await (await fetch(base + '/api/rooms', { method: 'POST' })).json();
    expect((await (await fetch(`${base}/api/health?room=${a.room}`)).json()).shift).toBeUndefined();
    const other = await (await fetch(`${base}/api/health?room=${a.room}`, { headers: { authorization: `Bearer ${b.token}` } })).json();
    expect(other.shift).toBeUndefined();
    const own = await (await fetch(`${base}/api/health?room=${a.room}`, { headers: { authorization: `Bearer ${a.token}` } })).json();
    expect(own).toMatchObject({ room: a.room, shift: { workers: expect.any(Number) } });
  });
});

describe('отказы команд: код и текст', () => {
  it('у каждого кода отказа, который может вернуть сервер, есть текст по-русски', async () => {
    const { readFileSync } = await import('node:fs');
    const { COMMAND_ERROR_TEXT } = await import('./host.mjs');
    const host = readFileSync(new URL('./host.mjs', import.meta.url), 'utf8');
    const app = readFileSync(new URL('./app.mjs', import.meta.url), 'utf8');
    // Коды отказа команды возвращают только проверки #check…#validate и явные reply(false, …);
    // GPS-причины из positionFix (phone_connected, outlier_*) командами не являются.
    const checkRegion = host.slice(host.indexOf('#check(client, cmd)'), host.indexOf('#validCrew('));
    const codes = new Set([...checkRegion.matchAll(/return '([a-z_]+)'|'([a-z_]+)' : null|\? null : '([a-z_]+)'/g)].map(m => m.slice(1).find(Boolean)));
    for (const m of (host + app).matchAll(/reply\(false, '([a-z_]+)'\)|error: '(rate_limited)'/g)) codes.add(m[1] ?? m[2]);
    expect(codes.size).toBeGreaterThan(10);
    for (const c of codes) expect(COMMAND_ERROR_TEXT[c], c).toMatch(/[а-я]/i);
  });

  it('ack с отказом несёт текст, инженер получает его же', async () => {
    const { ShiftHost, ROLES } = await import('./host.mjs');
    const host = new ShiftHost({ store: openStore(), createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    const got = [];
    const desk = { role: ROLES.DISPATCHER, login: 'd', send: m => got.push(m) };
    host.addClient(desk);
    host.onMessage(desk, { t: 'cmd', id: 7, cmd: { type: 'MANUAL_ASSIGN', taskId: 'x', workerId: 'y' } });
    expect(got.find(m => m.t === 'ack')).toEqual({ t: 'ack', id: 7, ok: false, error: 'shift_lead_only', message: 'Действие доступно только начальнику смены' });
    const eng = { role: ROLES.ENGINEER, login: 'w-b1-01', workerId: 'w-b1-01', send: m => got.push(m) };
    host.addClient(eng);
    host.onMessage(eng, { t: 'cmd', id: 8, cmd: { type: 'RESPOND', notificationId: 'nope', accept: true } });
    expect(got.find(m => m.t === 'error')).toEqual({ t: 'error', code: 'not_yours', message: 'Этот вызов назначен другому сотруднику' });
    host.stop();
  });

  it('приём и снятие со смены: анкета проверяется на сервере, принятый появляется в смене', async () => {
    const { ShiftHost, ROLES } = await import('./host.mjs');
    // Анкета указывает базу PTO_1 — она есть на стенде Шереметьево.
    const host = new ShiftHost({ store: openStore(), createEngine: () => new ShiftEngine({ airfieldMode: 'SVO' }), restoreEngine: s => ShiftEngine.restore(s) });
    const acks = [];
    const desk = { role: ROLES.DISPATCHER, login: 'd', send: m => { if (m.t === 'ack') acks.push(m); } };
    host.addClient(desk);
    const worker = { lastName: 'Соколова', firstName: 'Анна', categoryCode: 'B2', baseId: 'PTO_1', vehicle: 'WALK', phone: '+7 916 123-45-67', position: 'Инженер по ТО ВС (авионика)' };
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'ADD_WORKER', worker: { ...worker, lastName: '<script>' } } });
    host.onMessage(desk, { t: 'cmd', id: 2, cmd: { type: 'ADD_WORKER', worker: { ...worker, categoryCode: 'C' } } });
    host.onMessage(desk, { t: 'cmd', id: 3, cmd: { type: 'ADD_WORKER', worker } });
    host.onMessage(desk, { t: 'cmd', id: 4, cmd: { type: 'REMOVE_WORKER', workerId: 'w-nobody' } });
    expect(acks.find(a => a.id === 1)).toMatchObject({ ok: false, error: 'bad_worker' });
    expect(acks.find(a => a.id === 2)).toMatchObject({ ok: false, error: 'bad_worker' });
    expect(acks.find(a => a.id === 3)).toMatchObject({ ok: true });
    expect(acks.find(a => a.id === 4)).toMatchObject({ ok: false, error: 'unknown_worker' });
    expect(host.engine.getState().workers.find(w => w.fullName === 'Соколова Анна')).toMatchObject({ position: 'Инженер по ТО ВС (авионика)' });
    host.stop();
  });

  it('регламент меняют диспетчер и начальник смены; у каждой смены свой, в журнале — что изменено', async () => {
    const { ShiftHost, ROLES } = await import('./host.mjs');
    const store = openStore();
    const make = () => new ShiftHost({ store, createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    const host = make();
    const other = make();
    const acks = [];
    const desk = { role: ROLES.DISPATCHER, login: 'd', send: m => { if (m.t === 'ack') acks.push(m); } };
    const lead = { role: ROLES.SHIFT_LEAD, login: 'l', send: m => { if (m.t === 'ack') acks.push(m); } };
    host.addClient(desk);
    host.addClient(lead);
    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'SET_REGULATION', regulation: { slaMinutes: 25 } } });
    host.onMessage(lead, { t: 'cmd', id: 2, cmd: { type: 'SET_REGULATION', regulation: { slaMinutes: '<b>' } } });
    host.onMessage(lead, { t: 'cmd', id: 3, cmd: { type: 'SET_REGULATION', regulation: [] } });
    host.onMessage(lead, { t: 'cmd', id: 4, cmd: { type: 'SET_REGULATION', regulation: { slaMinutes: 20, priorityMode: 'SLA_FIRST', reassign: false } } });
    expect(acks.find(a => a.id === 1)).toMatchObject({ ok: true });
    expect(acks.find(a => a.id === 2)).toMatchObject({ ok: false, error: 'bad_regulation' });
    expect(acks.find(a => a.id === 3)).toMatchObject({ ok: false, error: 'bad_regulation' });
    expect(acks.find(a => a.id === 4)).toMatchObject({ ok: true });
    expect(host.engine.getState().regulation).toMatchObject({ slaMinutes: 20, priorityMode: 'SLA_FIRST', reassign: false });
    // Соседняя смена на том же сервере живёт по своему регламенту
    expect(other.engine.getState().regulation).toMatchObject({ slaMinutes: 15, priorityMode: 'AOG_FIRST', reassign: true });
    expect(mergeTimeline({ commands: [{ id: 1, ts: 1, type: 'SET_REGULATION', payload: { type: 'SET_REGULATION', regulation: { slaMinutes: 20 } } }] })[0].summary).toBe('Регламент: slaMinutes = 20');
    host.stop();
    other.stop();
  });
});

describe('differential: управляемый тик', () => {
  let app;
  afterEach(async () => { await app?.close(); app = null; });

  const start = async testTick => {
    app = createApp({
      store: openStore(), engineerPin: '4321', secret: 's', openStand: true, testTick,
      createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s)
    });
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    const base = `http://127.0.0.1:${port}`;
    const desk = await (await fetch(`${base}/api/rooms`, { method: 'POST', body: '{}' })).json();
    return { base, desk };
  };

  it('без testTick маршрут принудительного тика не открыт', async () => {
    const { base } = await start(false);
    expect((await fetch(`${base}/api/test/tick`, { method: 'POST' })).status).toBe(404);
  });

  it('с testTick один вызов тикает все открытые смены', async () => {
    const { base } = await start(true);
    const res = await fetch(`${base}/api/test/tick`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, ticks: 1 });
  });
});

describe('конфигурация nginx стенда', () => {
  it('открытый стенд: страницы, API, сокет и APK открыты без пароля nginx, вход и регистрация ограничены по частоте, метрики — только с самой машины', async () => {
    const { readFileSync } = await import('node:fs');
    const conf = readFileSync(new URL('../deploy/nginx-lineops.conf', import.meta.url), 'utf8');
    const block = re => conf.match(re)?.[0] ?? '';
    // Страницы и API открыты без пароля nginx (демо-режим)
    expect(block(/^location \/lineops\/ \{[^}]*\}/ms)).not.toMatch(/^\s*auth_basic\b/m);
    for (const re of [/location \/lineops\/api\/ \{[^}]*\}/s, /location = \/lineops\/ws \{[^}]*\}/s, /location = \/lineops\/LineOps\.apk \{[^}]*\}/s]) {
      expect(block(re)).not.toBe('');
      expect(block(re)).not.toMatch(/^\s*auth_basic\b/m);
    }
    expect(block(/location \/lineops\/api\/ \{[^}]*\}/s)).toMatch(/limit_req zone=lineops_gate/);
    const limits = readFileSync(new URL('../deploy/nginx-lineops-limits.conf', import.meta.url), 'utf8');
    expect(limits).toMatch(/\(login\|rooms\|register\)/);
    expect(conf).toMatch(/limit_req zone=lineops_gate/);
    // Метрики Prometheus наружу не отдаются
    expect(conf).toMatch(/location = \/lineops\/api\/metrics \{[^}]*deny all;/s);
  });
});

describe('команды диспетчерской: что в теле запроса разрешено', () => {
  let app;
  afterEach(async () => { await app?.close(); app = null; resetWeatherOverrides(); });
  const setup = async () => {
    app = createApp({ store: openStore(), engineerPin: '1', secret: 's', openStand: true, createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    const { room } = await (await fetch(`http://127.0.0.1:${port}/api/rooms`, { method: 'POST' })).json();
    const host = app.rooms.get(room).host;
    const acks = [];
    const desk = { role: 'DISPATCHER', login: 'dispatcher', workerId: null, send: m => { if (m.t === 'ack') acks.push(m); } };
    const send = cmd => { host.onMessage(desk, { t: 'cmd', id: acks.length + 1, cmd }); return acks.at(-1); };
    return { host, send, worker: host.engine.getState().workers[0] };
  };

  it('карточка сотрудника меняет ФИО, должность, телефон, категорию, допуски и базу, но не номер и счётчики, и не снимает проверку допусков', async () => {
    const { host, send, worker } = await setup();
    expect(send({ type: 'UPDATE_WORKER', workerId: worker.id, updates: { baseId: worker.baseId } }).ok).toBe(true);
    // ФИО, должность и телефон — да, но без разметки и мусора
    expect(send({ type: 'UPDATE_WORKER', workerId: worker.id, updates: { name: 'Иванов И. И.', fullName: 'Иванов Иван Иванович', position: 'Сменный инженер ПТО', phone: '+7 916 123-45-67' } }).ok).toBe(true);
    for (const updates of [{ name: '<img src=x>' }, { name: '' }, { fullName: 'Иванов<script>' }, { position: '<b>начальник</b>' }, { phone: 'позвоните мне' }]) {
      expect(send({ type: 'UPDATE_WORKER', workerId: worker.id, updates }).error, JSON.stringify(updates)).toBe('bad_worker_update');
    }
    expect(host.engine.getState().workers.find(w => w.id === worker.id)).toMatchObject({ name: 'Иванов И. И.', position: 'Сменный инженер ПТО' });
    for (const updates of [{ ratings: [] }, { id: 'w-x' }, { currentTaskId: 'T' }, { dispatchedCount: 0 }]) {
      const ack = send({ type: 'UPDATE_WORKER', workerId: worker.id, updates });
      expect(ack.ok, JSON.stringify(updates)).toBe(false);
      expect(ack.error).toBe('bad_worker_update');
    }
    // Пост на стоянке (расстановка дежурных) разрешён, в том числе снятие через null; чужие типы нет
    expect(send({ type: 'UPDATE_WORKER', workerId: worker.id, updates: { dutyStandId: null } }).ok).toBe(true);
    expect(send({ type: 'UPDATE_WORKER', workerId: worker.id, updates: { dutyStandId: 5 } }).ok).toBe(false);
    expect(send({ type: 'UPDATE_WORKER', workerId: worker.id, updates: { categoryCode: 'ZZ' } }).ok).toBe(false);
    expect(send({ type: 'UPDATE_WORKER', workerId: 'нет-такого', updates: {} }).ok).toBe(false);
    expect(host.engine.getState().workers.find(w => w.id === worker.id)?.id).toBe(worker.id);
  });

  it('вызов не принимает готовую бригаду, а схема полигона — неизвестный режим и огромные массивы', async () => {
    const { host, send, worker } = await setup();
    const stand = host.engine.getStands()[0];
    const task = { id: 'SEC-1', standId: stand.id, priority: 'URGENT', categoryCode: 'B1', crew: [{ workerId: worker.id }] };
    expect(send({ type: 'CREATE_CALL', task }).error).toBe('bad_task');
    expect(send({ type: 'CREATE_CALL', task: { ...task, crew: [], status: 'COMPLETED' } }).error).toBe('bad_task');
    expect(send({ type: 'SET_AIRFIELD', mode: 'HACK', customElements: [], customConnections: [] }).ok).toBe(false);
    expect(send({ type: 'SET_AIRFIELD', mode: 'CUSTOM', customElements: new Array(3001).fill({}), customConnections: [] }).ok).toBe(false);
  });
});

describe('выход и отзыв токена', () => {
  let app;
  afterEach(async () => { await app?.close(); app = null; resetWeatherOverrides(); });
  const boot = async (store = openStore()) => {
    app = createApp({ store, engineerPin: '4321', secret: 's', openStand: true, createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    return `http://127.0.0.1:${port}`;
  };
  const wsAuth = (base, token) => new Promise(resolve => {
    const ws = new WebSocket(base.replace('http', 'ws') + '/ws');
    ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token }));
    ws.onmessage = e => { if (JSON.parse(e.data).t === 'ready') resolve({ ws, ok: true }); };
    ws.onclose = e => resolve({ ws, ok: false, code: e.code });
  });

  it('после выхода токен не принимается ни по HTTP, ни по сокету, а открытый сокет закрывается', async () => {
    const base = await boot();
    const a = await (await fetch(base + '/api/rooms', { method: 'POST' })).json();
    const h = { authorization: `Bearer ${a.token}` };
    expect((await fetch(base + '/api/timeline', { headers: h })).status).toBe(200);
    const live = await wsAuth(base, a.token);
    expect(live.ok).toBe(true);
    const closed = new Promise(r => { live.ws.onclose = e => r(e.code); });
    expect((await fetch(base + '/api/logout', { method: 'POST', headers: h })).status).toBe(200);
    expect(await closed).toBe(4003);
    expect((await fetch(base + '/api/timeline', { headers: h })).status).toBe(401);
    expect((await wsAuth(base, a.token)).ok).toBe(false);
    // второй вход той же смены не затронут: отозван один токен, а не вся смена
    const b = await (await fetch(base + '/api/login', { method: 'POST', body: JSON.stringify({ login: 'dispatcher', password: '', room: a.room }) })).json().catch(() => null);
    if (b?.token) expect((await fetch(base + '/api/timeline', { headers: { authorization: `Bearer ${b.token}` } })).status).toBe(200);
  });

  it('выход гасит и refresh-токен, даже если клиент его не прислал (украденный refresh мёртв)', async () => {
    const base = await boot();
    const a = await (await fetch(base + '/api/rooms', { method: 'POST' })).json();
    expect(a.refreshToken).toBeTruthy();
    // выход с одним только access-токеном: refresh у клиента не отправлен (его мог забрать похититель)
    expect((await fetch(base + '/api/logout', { method: 'POST', headers: { authorization: `Bearer ${a.token}` } })).status).toBe(200);
    // украденный refresh больше не продлевает сессию
    const r = await fetch(base + '/api/refresh', { method: 'POST', body: JSON.stringify({ refreshToken: a.refreshToken }) });
    expect(r.status).toBe(401);
  });

  it('старый refresh без sid (выдан до фикса выхода) не продлевается', async () => {
    const base = await boot();
    const a = await (await fetch(base + '/api/rooms', { method: 'POST' })).json();
    const old = signToken({ role: 'DISPATCHER', login: 'dispatcher', room: a.room, sub: 'dispatcher', typ: 'refresh', jti: 'oldtoken0001' }, 's', 3600);
    expect((await fetch(base + '/api/refresh', { method: 'POST', body: JSON.stringify({ refreshToken: old }) })).status).toBe(401);
  });

  it('продление и смена роли сохраняют сессию: refresh после них работает, а выход гасит всю цепочку', async () => {
    const base = await boot();
    const a = await (await fetch(base + '/api/rooms', { method: 'POST' })).json();
    // продлились — получили новую пару
    const ref1 = await (await fetch(base + '/api/refresh', { method: 'POST', body: JSON.stringify({ refreshToken: a.refreshToken }) })).json();
    expect(ref1.token).toBeTruthy();
    // выход по новому access-токену гасит и свежий refresh (тот же sid)
    await fetch(base + '/api/logout', { method: 'POST', headers: { authorization: `Bearer ${ref1.token}` } });
    expect((await fetch(base + '/api/refresh', { method: 'POST', body: JSON.stringify({ refreshToken: ref1.refreshToken }) })).status).toBe(401);
  });

  it('без токена выход закрыт, отзыв переживает перезапуск сервера, у инженера срок короче', async () => {
    const store = openStore();
    let base = await boot(store);
    expect((await fetch(base + '/api/logout', { method: 'POST' })).status).toBe(401);
    const a = await (await fetch(base + '/api/rooms', { method: 'POST' })).json();
    // JWT: заголовок.нагрузка.подпись — срок в нагрузке
    const exp = t => JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()).exp;
    const deskLife = exp(a.token) - Math.floor(Date.now() / 1000);
    expect(deskLife).toBeGreaterThan(11.9 * 3600);
    await fetch(base + '/api/logout', { method: 'POST', headers: { authorization: `Bearer ${a.token}` } });
    await app.close();
    // новый процесс с той же базой
    app = createApp({ store, engineerPin: '4321', secret: 's', openStand: true, createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1', { runClock: false })}`;
    expect((await fetch(base + '/api/timeline', { headers: { authorization: `Bearer ${a.token}` } })).status).toBe(401);
    // инженер: токен на 8 часов
    const room = app.rooms.create();
    const w = room.host.engine.getState().workers[0];
    const login = await (await fetch(base + '/api/login', { method: 'POST', body: JSON.stringify({ login: `${room.code}-${w.id.replace(/^w-/, '').toUpperCase()}`, password: '4321' }) })).json();
    expect(login.role).toBe('ENGINEER');
    expect(exp(login.token) - Math.floor(Date.now() / 1000)).toBeLessThan(8.1 * 3600);
  });
});


describe('действия из очереди телефона', () => {
  it('повтор с тем же номером не выполняется второй раз и получает тот же ответ', async () => {
    const { ShiftHost } = await import('./host.mjs');
    const host = new ShiftHost({ store: openStore(), createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    const acks = [];
    const desk = { role: 'DISPATCHER', login: 'd', send: m => { if (m.t === 'ack') acks.push(m); } };
    const taskId = 'T-Q';
    const standId = host.requestForm().stands[0].id;
    const cmd = { type: 'CREATE_CALL', task: { id: taskId, standId, standLabel: 's', aircraftType: 'Airbus A320-200', priority: 'URGENT', categoryCode: 'B1', categoryLabel: 'ATA 29', defectLabel: 'x', requiredCrew: [{ categoryCode: 'B1', count: 1 }], crew: [], status: 'QUEUED', arrivedCount: 0, maxEtaMinutes: 0, withinSla: true, slaLimitMinutes: 15, createdAt: '', elapsedWorkSec: 0, targetWorkSec: 40, part: null } };
    host.onMessage(desk, { t: 'cmd', id: 1, cid: 'c1', cmd });
    host.onMessage(desk, { t: 'cmd', id: 2, cid: 'c1', cmd });
    expect(acks.map(a => [a.cid, a.ok])).toEqual([['c1', true], ['c1', true]]);
    // Без номера та же команда была бы отклонена как дубль: значит, повтор не дошёл до ядра
    host.onMessage(desk, { t: 'cmd', id: 3, cmd });
    expect(acks[2]).toMatchObject({ ok: false, error: 'duplicate_task' });
  });

  it('дедупликация cid переживает рестарт сервера (персистентность в store)', async () => {
    const { ShiftHost } = await import('./host.mjs');
    const store = openStore();
    const host1 = new ShiftHost({ store, createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    const acks1 = [];
    const desk1 = { role: 'DISPATCHER', login: 'd', send: m => { if (m.t === 'ack') acks1.push(m); } };
    const taskId = 'T-PERSIST';
    const standId = host1.requestForm().stands[0].id;
    const cmd = { type: 'CREATE_CALL', task: { id: taskId, standId, standLabel: 's', aircraftType: 'Airbus A320-200', priority: 'URGENT', categoryCode: 'B1', categoryLabel: 'ATA 29', defectLabel: 'x', requiredCrew: [{ categoryCode: 'B1', count: 1 }], crew: [], status: 'QUEUED', arrivedCount: 0, maxEtaMinutes: 0, withinSla: true, slaLimitMinutes: 15, createdAt: '', elapsedWorkSec: 0, targetWorkSec: 40, part: null } };

    host1.onMessage(desk1, { t: 'cmd', id: 1, cid: 'persist-cid-1', cmd });
    expect(acks1[0]).toMatchObject({ t: 'ack', id: 1, cid: 'persist-cid-1', ok: true });
    host1.stop();

    // Рестарт сервера: создаем новый ShiftHost с тем же хранилищем store
    const host2 = new ShiftHost({ store, createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    const acks2 = [];
    const desk2 = { role: 'DISPATCHER', login: 'd', send: m => { if (m.t === 'ack') acks2.push(m); } };

    // Повторный запрос из очереди с тем же cid: должен вернуть сохраненный ответ из базы без повторного вызова ядра
    host2.onMessage(desk2, { t: 'cmd', id: 99, cid: 'persist-cid-1', cmd });
    expect(acks2).toHaveLength(1);
    expect(acks2[0]).toMatchObject({ t: 'ack', id: 99, cid: 'persist-cid-1', ok: true });
    host2.stop();
  });

  it('graceful fallback на in-memory Map, если методы хранилища отсутствуют', async () => {
    const { ShiftHost } = await import('./host.mjs');
    // Хранилище без getHandledCid и saveHandledCid
    const store = openStore();
    delete store.getHandledCid;
    delete store.saveHandledCid;
    const host = new ShiftHost({ store, createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    const acks = [];
    const desk = { role: 'DISPATCHER', login: 'd', send: m => { if (m.t === 'ack') acks.push(m); } };
    const taskId = 'T-FALLBACK';
    const standId = host.requestForm().stands[0].id;
    const cmd = { type: 'CREATE_CALL', task: { id: taskId, standId, standLabel: 's', aircraftType: 'Airbus A320-200', priority: 'URGENT', categoryCode: 'B1', categoryLabel: 'ATA 29', defectLabel: 'x', requiredCrew: [{ categoryCode: 'B1', count: 1 }], crew: [], status: 'QUEUED', arrivedCount: 0, maxEtaMinutes: 0, withinSla: true, slaLimitMinutes: 15, createdAt: '', elapsedWorkSec: 0, targetWorkSec: 40, part: null } };

    host.onMessage(desk, { t: 'cmd', id: 1, cid: 'fallback-cid-1', cmd });
    expect(acks[0]).toMatchObject({ ok: true, cid: 'fallback-cid-1' });

    // Повтор того же cid обрабатывается in-memory Map
    host.onMessage(desk, { t: 'cmd', id: 2, cid: 'fallback-cid-1', cmd });
    expect(acks[1]).toMatchObject({ ok: true, cid: 'fallback-cid-1' });
    host.stop();
  });
});

describe('снимок диспетчерской', () => {
  it('заявка и потеря GPS, пришедшие не командой, доходят до экрана полным снимком', async () => {
    const { ShiftHost } = await import('./host.mjs');
    let t = 1_000_000;
    const host = new ShiftHost({ store: openStore(), now: () => t, createEngine: () => new ShiftEngine({ now: () => t }), restoreEngine: s => ShiftEngine.restore(s) });
    const seen = [];
    const desk = { role: 'DISPATCHER', login: 'd', send: m => seen.push(m) };
    host.addClient(desk);
    const stand = host.requestForm().stands[0];
    const lastState = () => seen.filter(m => m.t === 'state').at(-1)?.state;
    t += 60_000; host.publish();
    seen.length = 0;
    host.engine.dispatch({ type: 'SUBMIT_REQUEST', request: { id: 'R-S', source: 'PILOT', standId: stand.id, standLabel: stand.label, text: 'течь' } });
    t += 1000; host.publish();
    expect(lastState()?.requests?.map(r => r.id)).toEqual(['R-S']);
    host.onMessage(desk, { t: 'seen', rev: host.revision });
    const wid = host.workerList()[0].id;
    host.engine.dispatch({ type: 'GPS_FIX', workerId: wid, x: 10, y: 10, accuracyM: 5 });
    host.engine.advance(0.1);
    t += 1000; seen.length = 0; host.publish();
    expect(lastState()?.workers.find(w => w.id === wid).gps?.live).toBe(true);
  });
});

describe('заявка извне: пилот сообщает, диспетчер разбирает', () => {
  let app;
  afterEach(async () => { await app?.close(); app = null; resetWeatherOverrides(); });
  const boot = async () => {
    app = createApp({ store: openStore(), engineerPin: '1', secret: 's', openStand: true, createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    const base = `http://127.0.0.1:${port}`;
    const { room, token } = await (await fetch(base + '/api/rooms', { method: 'POST' })).json();
    const { stands } = await (await fetch(`${base}/api/requests/form?room=${room}`)).json();
    return { base, room, token, stand: stands[0] };
  };
  const post = (base, body) => fetch(base + '/api/requests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  it('заявка принимается без входа и ждёт разбора; статус виден заявителю', async () => {
    const { base, room, stand } = await boot();
    const res = await post(base, { room, source: 'PILOT', standId: stand.id, text: 'Запах гари в кабине', tailNumber: 'RA-73001', crew: [{ workerId: 'x' }], priority: 'AOG' });
    expect(res.status).toBe(200);
    const { id } = await res.json();
    const status = await (await fetch(`${base}/api/requests/status?room=${room}&id=${id}`)).json();
    expect(status).toEqual({ id, status: 'NEW' });
  });

  it('без кода смены: форма, заявка и статус — в работающую смену (пилот кода не знает)', async () => {
    const { base, room } = await boot();
    const form = await (await fetch(`${base}/api/requests/form`)).json();
    expect(form.stands.length).toBeGreaterThan(0);
    const res = await post(base, { source: 'GROUND_STAFF', reporter: 'Техник перрона', standId: form.stands[0].id, text: 'Скол на передней кромке' });
    expect(res.status).toBe(200);
    const { id } = await res.json();
    expect(app.rooms.get(room).host.engine.getState().requests.some(r => r.id === id)).toBe(true);
    expect(await (await fetch(`${base}/api/requests/status?id=${id}`)).json()).toEqual({ id, status: 'NEW' });
  });

  it('вся цепочка: заявка → диспетчер создаёт вызов → заявитель видит назначение; заявитель больше ничего не может', async () => {
    const { ShiftHost } = await import('./host.mjs');
    const host = new ShiftHost({ store: openStore(), createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s) });
    const stand = host.requestForm().stands[0];
    const { id } = host.submitRequest({ source: 'PILOT', standId: stand.id, text: 'Течь гидрожидкости' });
    const desk = { role: 'DISPATCHER', login: 'desk' };
    const task = { id: 'T-1', standId: stand.id, standLabel: stand.label, aircraftType: 'Airbus A320-200', priority: 'URGENT', categoryCode: 'B1', categoryLabel: 'ATA 29', defectLabel: 'Течь', requiredCrew: [{ categoryCode: 'B1', count: 1 }], crew: [], status: 'QUEUED', arrivedCount: 0, maxEtaMinutes: 0, withinSla: true, slaLimitMinutes: 15, createdAt: '12:00', elapsedWorkSec: 0, targetWorkSec: 40, part: null };
    // Заявитель не создаёт вызов и не решает судьбу заявки
    expect(host.execute({ role: 'REPORTER', login: 'p' }, { type: 'CREATE_CALL', task })).toBe('forbidden');
    expect(host.execute({ role: 'REPORTER', login: 'p' }, { type: 'REJECT_REQUEST', requestId: id, reason: 'x' })).toBe('forbidden');
    // Автоматическое назначение: заявитель должен увидеть назначенного инженера, а не ожидание одобрения.
    expect(host.execute(desk, { type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } })).toBeNull();
    // Принятие — обычный вызов со ссылкой на заявку
    expect(host.execute(desk, { type: 'CREATE_CALL', task: { ...task, requestId: id } })).toBeNull();
    expect(host.requestStatus(id)).toMatchObject({ status: 'ACCEPTED', call: { engineerAssigned: true } });
    // Разобранную заявку повторно не разобрать
    expect(host.execute(desk, { type: 'REJECT_REQUEST', requestId: id, reason: 'x' })).toBe('unknown_request');
    expect(host.execute(desk, { type: 'CREATE_CALL', task: { ...task, id: 'T-2', requestId: id } })).toBe('unknown_request');
  });

  it('неверная заявка отклоняется кодом, чужой код смены — 404', async () => {
    const { base, room, stand } = await boot();
    const codes = async b => { const r = await post(base, b); return [r.status, (await r.json()).error]; };
    expect(await codes({ room, source: 'PILOT', standId: stand.id, text: '' })).toEqual([400, 'bad_text']);
    expect(await codes({ room, source: 'BOSS', standId: stand.id, text: 'течь' })).toEqual([400, 'bad_source']);
    expect(await codes({ room, source: 'PILOT', standId: 'NOPE', text: 'течь' })).toEqual([400, 'unknown_stand']);
    expect(await codes({ room: 'ZZZZ', source: 'PILOT', standId: stand.id, text: 'течь' })).toEqual([404, 'room_closed']);
  });
});
