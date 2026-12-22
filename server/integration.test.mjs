/** Интеграционный API глазами потребителя в авиакомпании: свои номера, настоящее время, ключ переживает смены */
import { createHmac } from 'node:crypto';
import { describe, it, expect, afterEach } from 'vitest';
import { openStore } from './store.mjs';
import { createApp } from './app.mjs';
import { isPrivateAddress } from './integration/webhooks.mjs';
import { ShiftEngine } from '../src/engine/ShiftEngine';
import { resetWeatherOverrides } from '../src/services/dijkstra';
import { SVO_STAND_GROUPS, SVO_STANDS } from '../src/constants';
import { FAULT_CATALOG } from '../src/constants/faultCatalog';
import { latLonToMap, mapToLatLon } from '../src/constants/svo/geo';

const STAND = SVO_STANDS.find(s => s.id === SVO_STAND_GROUPS.B[0]).label;
const FAULT = FAULT_CATALOG.find(f => f.part === null).id;
const PART_FAULT = FAULT_CATALOG.find(f => f.part?.name);
const call = (extra = {}) => ({ stand: STAND, faultId: FAULT, ...extra });

describe('интеграционный API /api/v1', () => {
  let app, base, lead, room, sent;
  afterEach(async () => { await app?.close(); app = null; resetWeatherOverrides(); });

  const req = async (method, path, { token, body, headers } = {}) => {
    const res = await fetch(base + path, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, headers: res.headers, json: await res.json().catch(() => null) };
  };
  const start = async (opts = {}) => {
    sent = [];
    app = createApp({
      store: openStore(), engineerPin: '4321', secret: 's', openStand: true,
      // Оракул B2B API описан на Шереметьево: без явного SVO ядро стартует в VDNKH,
      // и тесты сравнивают стоянки/ЗИП/перекрытия не с тем аэродромом.
      createEngine: () => {
        const e = new ShiftEngine({ airfieldMode: 'SVO' });
        e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO', requireCloseApproval: false } });
        return e;
      },
      restoreEngine: s => ShiftEngine.restore(s, { airfieldMode: 'SVO' }),
      webhookFetch: async (url, init) => { sent.push({ url, init }); return { status: 200 }; },
      allowPrivateWebhooks: true, ...opts
    });
    base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1', { runClock: false })}`;
    const desk = await (await fetch(`${base}/api/rooms`, { method: 'POST', body: '{}' })).json();
    room = desk.room;
    lead = (await req('POST', '/api/role', { token: desk.token, body: { role: 'SHIFT_LEAD' } })).json.token;
  };
  const issue = async (scopes, name = 'ЦУП', extra = {}) => (await req('POST', '/api/v1/keys', { token: lead, body: { name, scopes, ...extra } })).json.key;
  const hub = () => app.rooms.get(room).host;
  const finishAll = () => { for (let i = 0; i < 3; i++) hub().tick(); };

  it('первые шаги: кто я и справочники, без кода смены', async () => {
    await start();
    const key = await issue(['calls:write'], 'ЦУП', { expiresInDays: 30 });
    const me = (await req('GET', '/api/v1/me', { token: key })).json;
    expect(me).toMatchObject({ name: 'ЦУП', kind: 'key', airport: 'UUEE' });
    expect(me.scopes).toContain('calls:write');
    expect(Date.parse(me.expiresAt)).toBeGreaterThan(Date.now());
    const refs = (await req('GET', '/api/v1/reference', { token: key })).json;
    expect(refs.callStates).toContain('WAITING_PART');
    expect(refs.stores.map(s => s.label)).toContain('АК-СЗ');
    expect(refs.eventTypes).toContain('sla.risk');
    expect(refs.faultSystems.length).toBeGreaterThan(3);
  });

  it('вызов создаётся на языке авиакомпании и читается без модельного времени', async () => {
    await start();
    const key = await issue(['calls:write']);
    const r = await req('POST', '/api/v1/calls', { token: key, body: call({ externalRef: 'KUPOL-77', tail: 'RA-73001', flight: 'SU1234' }) });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ externalRef: 'KUPOL-77', stand: STAND, aircraft: { tail: 'RA-73001', flight: 'SU1234' } });
    expect(['AWAITING_ACCEPT', 'EN_ROUTE']).toContain(r.json.state);
    expect(r.json.sla.state).toBe('ON_TRACK');
    expect(Date.parse(r.json.sla.deadlineAt)).toBeGreaterThan(Date.now());
    expect(Date.parse(r.json.times.reportedAt)).toBeLessThanOrEqual(Date.now() + 1000);
    expect(JSON.stringify(r.json)).not.toMatch(/SimSec/);
    const cmds = await hub().store.listCommands({ limit: 10 });
    expect(cmds.some(c => c.type === 'CREATE_CALL' && c.actor === 'api:ЦУП')).toBe(true);
    expect(hub().engine.getState().tasks.some(t => t.id === r.json.id)).toBe(true);
  });

  it('вызов находится по своему номеру, борту и стоянке; повтор номера не создаёт дубль', async () => {
    await start();
    const key = await issue(['calls:write']);
    const a = await req('POST', '/api/v1/calls', { token: key, body: call({ externalRef: 'Z-1', tail: 'RA-73002' }) });
    const again = await req('POST', '/api/v1/calls', { token: key, body: call({ externalRef: 'Z-1', tail: 'RA-73002' }) });
    expect(again.status).toBe(200);
    expect(again.json.id).toBe(a.json.id);
    expect(again.headers.get('idempotency-replayed')).toBe('true');
    expect(hub().engine.getState().tasks).toHaveLength(1);
    for (const q of ['externalRef=Z-1', 'tail=RA-73002', `stand=${encodeURIComponent(STAND)}`]) {
      expect((await req('GET', `/api/v1/calls?${q}`, { token: key })).json.items.map(c => c.id), q).toEqual([a.json.id]);
    }
    expect((await req('GET', '/api/v1/calls?externalRef=NO', { token: key })).json.items).toEqual([]);
    expect((await req('GET', '/api/v1/calls?state=МУСОР', { token: key })).status).toBe(400);
  });

  it('норматив идёт от сообщения экипажа, а не от запроса к API', async () => {
    await start();
    const key = await issue(['calls:write']);
    hub().engine.dispatch({ type: 'SET_SPEED', speed: 1 });
    for (let i = 0; i < 1300; i++) hub().engine.advance(1);
    const reportedAt = new Date(Date.now() - 20 * 60_000).toISOString();
    const preview = (await req('POST', '/api/v1/calls/preview', { token: key, body: call({ reportedAt }) })).json;
    expect(preview.sla.leftMin).toBeLessThan(0);
    expect(preview.sla.willMeet).toBe(false);
    const r = await req('POST', '/api/v1/calls', { token: key, body: call({ reportedAt }) });
    expect(r.status).toBe(201);
    expect(r.json.sla.state).toBe('BREACHED');
    expect(Math.abs(Date.parse(r.json.times.reportedAt) - Date.parse(reportedAt))).toBeLessThan(5000);
    const alerts = (await req('GET', '/api/v1/alerts', { token: key })).json.items;
    expect(alerts.find(a => a.callId === r.json.id)).toMatchObject({ kind: 'SLA_BREACHED', severity: 'red' });
    for (const bad of ['вчера', new Date(Date.now() + 3600_000).toISOString(), new Date(Date.now() - 2 * 86_400_000).toISOString()]) {
      expect((await req('POST', '/api/v1/calls', { token: key, body: call({ reportedAt: bad }) })).json.error, bad).toBe('bad_reported_at');
    }
  }, 60000);

  it('сообщение поступило до начала смены: от норматива осталось столько, сколько есть на самом деле', async () => {
    await start();
    const key = await issue(['calls:write']);
    hub().engine.dispatch({ type: 'SET_SPEED', speed: 1 });
    const reportedAt = new Date(Date.now() - 12 * 60_000).toISOString();
    const preview = (await req('POST', '/api/v1/calls/preview', { token: key, body: call({ reportedAt }) })).json;
    expect(preview.sla.leftMin).toBeCloseTo(3, 0);
    const r = await req('POST', '/api/v1/calls', { token: key, body: call({ reportedAt }) });
    expect(r.json.sla.leftMin).toBeCloseTo(3, 0);
    expect(Math.abs(Date.parse(r.json.times.reportedAt) - Date.parse(reportedAt))).toBeLessThan(5000);
    for (let i = 0; i < 20; i++) { hub().engine.advance(1); }
    expect((await req('GET', `/api/v1/calls/${r.json.id}`, { token: key })).status).toBe(200);
  });

  it('ключ переживает смену: закрытие кнопкой открывает новую, ключ и вебхук переходят на неё', async () => {
    await start();
    const key = await issue(['calls:write', 'webhooks']);
    const hook = (await req('POST', '/api/v1/webhooks', { token: key, body: { url: 'http://occ.local/h' } })).json;
    const before = (await req('GET', '/api/v1/me', { token: key })).json.shift;
    expect(app.rooms.close(before, 'closed_by_desk')).toBe(true);
    const after = await req('GET', '/api/v1/me', { token: key });
    expect(after.status).toBe(200);
    expect(after.json.shift).not.toBe(before);
    const created = await req('POST', '/api/v1/calls', { token: key, body: call() });
    expect(created.status).toBe(201);
    room = after.json.shift;
    expect((await req('GET', '/api/v1/webhooks', { token: key })).json.items.map(h => h.id)).toEqual([hook.id]);
    hub().tick();
    await req('POST', '/api/v1/calls', { token: key, body: { ...call(), stand: SVO_STANDS[5].label } });
    hub().tick();
    await new Promise(r => setTimeout(r, 30));
    expect(sent.length).toBeGreaterThan(0);
  });

  it('смена, закрытая по простою, поднимается под тем же кодом с теми же вызовами', async () => {
    await start();
    const key = await issue(['calls:write']);
    const { json } = await req('POST', '/api/v1/calls', { token: key, body: call({ externalRef: 'KEEP' }) });
    hub().saveSnapshot();
    app.rooms.close(room, 'idle');
    const found = await req('GET', '/api/v1/calls?externalRef=KEEP', { token: key });
    expect(found.json.items.map(c => c.id)).toEqual([json.id]);
    expect((await req('GET', '/api/v1/me', { token: key })).json.shift).toBe(room);
  });

  it('жизненный цикл: у борта, в работе, система ТОиР закрывает; отмена читается и повторяется', async () => {
    await start();
    const key = await issue(['calls:write']);
    const { json: c } = await req('POST', '/api/v1/calls', { token: key, body: call({ externalRef: 'L-1' }) });
    expect((await req('POST', `/api/v1/calls/${c.id}/complete`, { token: key, body: {} })).status).toBe(409);
    const e = hub().engine;
    const ack = () => { for (const n of e.getState().notifications) if (n.taskId === c.id && n.status === 'SENT') e.dispatch({ type: 'RESPOND', notificationId: n.id, accept: true }); };
    let state;
    const seen = new Set();
    e.dispatch({ type: 'SET_SPEED', speed: 20 });
    for (let i = 0; i < 2000; i++) {
      ack();
      e.advance(0.5);
      state = (await req('GET', `/api/v1/calls/${c.id}`, { token: key })).json.state;
      seen.add(state);
      if (state === 'IN_WORK') break;
    }
    expect(state).toBe('IN_WORK');
    expect(seen.has('EN_ROUTE')).toBe(true);
    const done = await req('POST', `/api/v1/calls/${c.id}/complete`, { token: key, body: { reference: 'CRS-5' } });
    expect(done.status).toBe(202);
    e.advance(0.1);
    const closed = (await req('GET', `/api/v1/calls/${c.id}`, { token: key })).json;
    expect(closed.state).toBe('COMPLETED');
    expect(closed.sla.state).toMatch(/MET|BREACHED/);
    expect(Date.parse(closed.times.completedAt)).toBeGreaterThan(0);

    const { json: x } = await req('POST', '/api/v1/calls', { token: key, body: { ...call(), stand: SVO_STANDS[7].label } });
    expect((await req('POST', `/api/v1/calls/${x.id}/cancel`, { token: key, body: { reason: 'борт убран' } })).status).toBe(200);
    expect((await req('POST', `/api/v1/calls/${x.id}/cancel`, { token: key, body: {} })).status).toBe(200);
    const gone = (await req('GET', `/api/v1/calls/${x.id}`, { token: key })).json;
    expect(gone).toMatchObject({ state: 'CANCELLED', cancelReason: 'борт убран', sla: { state: 'NOT_APPLICABLE' } });
    expect((await req('GET', '/api/v1/calls?state=CANCELLED', { token: key })).json.items.map(k => k.id)).toEqual([x.id]);
    expect((await req('GET', '/api/v1/calls', { token: key })).json.items.map(k => k.id)).not.toContain(x.id);
  }, 60000);

  it('заявка: пилот сообщает, диспетчерская принимает одним запросом, норматив от сообщения', async () => {
    await start();
    const crew = await issue(['requests:write']);
    const occ = await issue(['calls:write', 'requests:write'], 'Диспетчерская');
    const r = await req('POST', '/api/v1/requests', { token: crew, body: { source: 'PILOT', stand: STAND, text: 'Течь масла у второго двигателя', tail: 'RA-73005', flight: 'SU100' } });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ state: 'NEW', stand: STAND, tail: 'RA-73005' });
    expect(hub().engine.getState().tasks).toHaveLength(0);
    expect((await req('POST', `/api/v1/requests/${r.json.id}/accept`, { token: crew, body: { faultId: FAULT } })).status).toBe(403);
    const accepted = await req('POST', `/api/v1/requests/${r.json.id}/accept`, { token: occ, body: { faultId: FAULT, externalRef: 'OCC-9' } });
    expect(accepted.status).toBe(201);
    expect(accepted.json).toMatchObject({ requestId: r.json.id, externalRef: 'OCC-9', aircraft: { tail: 'RA-73005', flight: 'SU100' } });
    expect((await req('GET', `/api/v1/requests/${r.json.id}`, { token: crew })).json).toMatchObject({ state: 'ACCEPTED', callId: accepted.json.id });
    expect((await req('POST', `/api/v1/requests/${r.json.id}/accept`, { token: occ, body: { faultId: FAULT } })).status).toBe(404);
  });

  it('права: ключ, истёкший ключ, замена секрета, чужая смена', async () => {
    await start();
    expect((await req('GET', '/api/v1/me')).status).toBe(401);
    expect((await req('GET', '/api/v1/me', { token: 'lops_abc.def' })).status).toBe(401);
    const reader = await issue(['read']);
    const denied = await req('POST', '/api/v1/calls', { token: reader, body: call() });
    expect(denied.status).toBe(403);
    expect(denied.json).toMatchObject({ error: 'insufficient_scope', detail: 'calls:write' });
    expect(denied.json.requestId).toBeTruthy();
    expect((await req('POST', '/api/v1/keys', { token: reader, body: { name: 'x1' } })).status).toBe(403);
    expect((await req('POST', '/api/v1/keys', { token: lead, body: { name: 'x1', expiresInDays: 0 } })).json.error).toBe('bad_key_expiry');

    const { items } = (await req('GET', '/api/v1/keys', { token: lead })).json;
    expect(JSON.stringify(items)).not.toContain(reader.split('.')[1]);
    expect(app.rooms.store.getMeta('integration_keys')).not.toContain(reader.split('.')[1]);
    const rotated = (await req('POST', `/api/v1/keys/${items[0].id}/rotate`, { token: lead })).json.key;
    expect((await req('GET', '/api/v1/me', { token: reader })).status).toBe(401);
    expect((await req('GET', '/api/v1/me', { token: rotated })).status).toBe(200);
    expect((await req('DELETE', `/api/v1/keys/${items[0].id}`, { token: lead })).status).toBe(200);
    expect((await req('GET', '/api/v1/me', { token: rotated })).status).toBe(401);

    const key = await issue(['calls:write']);
    const { json: c } = await req('POST', '/api/v1/calls', { token: key, body: call() });
    const other = await (await fetch(`${base}/api/rooms`, { method: 'POST', body: '{}' })).json();
    expect((await req('POST', '/api/v1/keys', { token: other.token, body: { name: 'x1' } })).status).toBe(403);
    const otherLead = (await req('POST', '/api/role', { token: other.token, body: { role: 'SHIFT_LEAD' } })).json.token;
    const otherKey = (await req('POST', '/api/v1/keys', { token: otherLead, body: { name: 'Другая', scopes: ['calls:write'] } })).json.key;
    expect((await req('GET', `/api/v1/calls/${c.id}`, { token: otherKey })).status).toBe(404);
    expect((await req('POST', `/api/v1/calls/${c.id}/cancel`, { token: otherKey, body: {} })).status).toBe(404);
  });

  it('проверка ключей устойчива к повреждённым записям и не пускает без секрета', async () => {
    await start();
    const store = app.rooms.store;
    const keys = JSON.parse(store.getMeta('integration_keys') || '[]');
    keys.push({ id: 'corrupt_empty', name: 'EmptyHash', scopes: ['read'], hash: '' });
    keys.push({ id: 'corrupt_invalid', name: 'InvalidHash', scopes: ['read'], hash: 'not-a-valid-hex-hash' });
    store.setMeta('integration_keys', JSON.stringify(keys));

    // Ключи с повреждённым хэшем не дают войти ни с пустым, ни с неверным секретом
    expect((await req('GET', '/api/v1/me', { token: 'lops_corrupt_empty.' })).status).toBe(401);
    expect((await req('GET', '/api/v1/me', { token: 'lops_corrupt_empty' })).status).toBe(401);
    expect((await req('GET', '/api/v1/me', { token: 'lops_corrupt_empty.wrong' })).status).toBe(401);
    expect((await req('GET', '/api/v1/me', { token: 'lops_corrupt_invalid.' })).status).toBe(401);
    expect((await req('GET', '/api/v1/me', { token: 'lops_corrupt_invalid' })).status).toBe(401);
    expect((await req('GET', '/api/v1/me', { token: 'lops_corrupt_invalid.wrong' })).status).toBe(401);
    // Несуществующий ключ
    expect((await req('GET', '/api/v1/me', { token: 'lops_nonexistent.secret' })).status).toBe(401);
    expect((await req('GET', '/api/v1/me', { token: 'lops_nonexistent.' })).status).toBe(401);
  });

  it('истёкший ключ отказывает, предел запросов сообщает, когда повторить', async () => {
    let t = Date.now();
    await start({ now: () => t });
    const key = await issue(['read'], 'Срочный', { expiresInDays: 1 });
    expect((await req('GET', '/api/v1/me', { token: key })).status).toBe(200);
    for (let i = 0; i < 600; i++) await req('GET', '/api/v1/me', { token: key });
    const limited = await req('GET', '/api/v1/me', { token: key });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    t += 2 * 86_400_000;
    const expired = await req('GET', '/api/v1/me', { token: key });
    expect(expired.status).toBe(401);
    expect(expired.json.error).toBe('key_expired');
  }, 30000);

  it('повтор с Idempotency-Key выполняется один раз, даже одновременно', async () => {
    await start();
    const key = await issue(['calls:write']);
    const send = () => req('POST', '/api/v1/calls', { token: key, headers: { 'idempotency-key': 'offline-1' }, body: call() });
    const [a, b] = await Promise.all([send(), send()]);
    const c = await send();
    expect(new Set([a.json.id, b.json.id, c.json.id]).size).toBe(1);
    expect(c.headers.get('idempotency-replayed')).toBe('true');
    expect(hub().engine.getState().tasks).toHaveLength(1);
  });

  it('AOG объявляет не внешняя система: без override отказ', async () => {
    await start();
    const key = await issue(['calls:write']);
    expect((await req('POST', '/api/v1/calls', { token: key, body: call({ aog: true }) })).json.error).toBe('aog_by_engineer');
    const { json } = await req('POST', '/api/v1/calls', { token: key, body: call() });
    expect((await req('POST', `/api/v1/calls/${json.id}/priority`, { token: key, body: { priority: 'AOG' } })).status).toBe(403);
    const chief = await issue(['calls:write', 'override'], 'Начальник');
    expect((await req('POST', `/api/v1/calls/${json.id}/priority`, { token: chief, body: { priority: 'AOG' } })).status).toBe(200);
    expect((await req('GET', `/api/v1/calls/${json.id}`, { token: key })).json.priority).toBe('AOG');
  });

  it('неисправность своими словами: неоднозначно — варианты, новая — с главой и категорией', async () => {
    await start();
    const key = await issue(['calls:write']);
    const vague = await req('POST', '/api/v1/calls/preview', { token: key, body: { stand: STAND, faultText: 'течь гидравлики' } });
    expect(vague.status).toBe(422);
    expect(vague.json.detail.suggestions.length).toBeGreaterThan(0);
    const fresh = await req('POST', '/api/v1/calls', { token: key, body: { stand: STAND, faultText: 'Нестандартный дефект обтекателя', ata: '53', category: 'B1' } });
    expect(fresh.json.fault).toMatchObject({ name: 'Нестандартный дефект обтекателя', ata: '53', category: 'B1' });
    const page = (await req('GET', `/api/v1/faults?q=${encodeURIComponent('течь')}&limit=2`, { token: key })).json;
    expect(page.items).toHaveLength(2);
    expect(page.total).toBeGreaterThan(2);
    expect(page.nextCursor).toBe('2');
    expect((await req('GET', `/api/v1/faults?q=${encodeURIComponent('течь')}&limit=2&cursor=2`, { token: key })).json.items[0].id).not.toBe(page.items[0].id);
    expect((await req('POST', '/api/v1/calls', { token: key, body: { stand: 'нет', faultId: FAULT } })).json.error).toBe('unknown_stand');
  });

  it('предпросмотр ничего не меняет', async () => {
    await start();
    const key = await issue(['read']);
    const r = await req('POST', '/api/v1/calls/preview', { token: key, body: call() });
    expect(r.json.crew.length).toBeGreaterThan(0);
    expect(typeof r.json.sla.willMeet).toBe('boolean');
    expect(hub().engine.getState().tasks).toHaveLength(0);
  });

  it('сотрудник по табельному номеру: допуски, GPS с координатами и устаревшие точки', async () => {
    await start();
    const key = await issue(['workers:write']);
    const { items } = (await req('GET', '/api/v1/workers', { token: key })).json;
    const w = items.find(x => x.state === 'AVAILABLE');
    expect(w.ratings.length).toBeGreaterThan(0);
    expect(w.position.source).toBe('MODEL');
    expect(Math.abs(w.position.lat - 55.97)).toBeLessThan(0.2);
    const patched = await req('PATCH', `/api/v1/workers/${w.id}`, { token: key, body: { employeeNumber: 'T-1007' } });
    expect(patched.json.employeeNumber).toBe('T-1007');
    expect((await req('PATCH', '/api/v1/workers/T-1007', { token: key, body: { offShift: true } })).json.state).toBe('OFF_SHIFT');
    await req('PATCH', '/api/v1/workers/T-1007', { token: key, body: { offShift: false } });
    expect((await req('PATCH', '/api/v1/workers/НЕТ', { token: key, body: { offShift: true } })).status).toBe(404);

    const here = mapToLatLon(40, 50);
    const r = await req('POST', '/api/v1/workers/positions', { token: key, body: { positions: [
      { worker: 'T-1007', ...here, at: new Date().toISOString() },
      { worker: 'нет', x: 1, y: 1 },
      { worker: 'T-1007', x: 400, y: 1 },
      { worker: 'T-1007', lat: 10, lon: 10 },
      { worker: 'T-1007', ...here, at: new Date(Date.now() - 600_000).toISOString() }
    ] } });
    expect(r.json.applied).toBe(1);
    expect(r.json.rejected.map(x => x.error)).toEqual(['unknown_worker', 'outside_map', 'no_georeference', 'stale_fix']);
    hub().tick();
    const now = (await req('GET', '/api/v1/workers', { token: key })).json.items.find(x => x.id === w.id);
    expect(now.position).toMatchObject({ source: 'GPS' });
    expect(now.position.x).toBeCloseTo(40, 1);
  });

  it('координаты: прямое и обратное преобразование сходятся', () => {
    const { lat, lon } = mapToLatLon(33.3, 66.6);
    const back = latLonToMap(lat, lon);
    expect(back.x).toBeCloseTo(33.3, 6);
    expect(back.y).toBeCloseTo(66.6, 6);
  });

  it('склад: коды складов как на карте, плохие строки не мешают, расхождение названий видно', async () => {
    await start();
    const key = await issue(['calls:write', 'parts:write']);
    const name = PART_FAULT.part.name;
    const items = q => ['АК-СЗ', 'AK_1'].map(store => ({ store, partName: name, qty: q }));
    const bad = await req('PUT', '/api/v1/parts/stock', { token: key, body: { items: [...items(0), { store: 'МИМО', partName: name, qty: 1 }, { store: 'АК-СЗ', partName: name, qty: -1 }, { store: 'АК-СЗ', partName: 'Деталь не из каталога', qty: 3 }] } });
    expect(bad.json.applied).toBe(3);
    expect(bad.json.rejected.map(r => r.error)).toEqual(['unknown_store', 'bad_qty']);
    expect(bad.json.notInCatalog).toEqual(['Деталь не из каталога']);
    const { json: c } = await req('POST', '/api/v1/calls', { token: key, body: { stand: STAND, faultId: PART_FAULT.id } });
    expect(c.part.delivery).toBe('ORDER');
    expect((await req('GET', '/api/v1/alerts', { token: key })).json.items.find(a => a.callId === c.id).kind).toBe('PART_NOT_IN_STOCK');
    await req('PUT', '/api/v1/parts/stock', { token: key, body: { items: items(2) } });
    expect((await req('GET', `/api/v1/calls/${c.id}`, { token: key })).json.part.delivery).toBe('COURIER');
    const parts = (await req('GET', '/api/v1/parts', { token: key })).json;
    expect(parts.items.length).toBeGreaterThan(20);
    expect(parts.items.find(p => p.name === name).stores.find(x => x.id === 'AK_1').qty).toBe(2);
  });

  it('ЧС: система оповещения объявляет и снимает, перекличка поимённо, события в ленте', async () => {
    await start();
    const reader = await issue(['read']);
    const key = await issue(['emergency:write'], 'Оповещение');
    finishAll();
    await req('GET', '/api/v1/events', { token: key });
    expect((await req('GET', '/api/v1/emergency', { token: key })).json).toEqual({ active: null, history: [] });
    expect((await req('POST', '/api/v1/emergency', { token: reader, body: { kind: 'AIR' } })).status).toBe(403);
    expect((await req('POST', '/api/v1/emergency', { token: key, body: { kind: 'METEOR' } })).json.error).toBe('bad_emergency');
    expect((await req('POST', '/api/v1/emergency', { token: key, body: { kind: 'FIRE', zone: { x: 50, y: 50, radiusM: 10 } } })).json.error).toBe('bad_emergency');
    expect((await req('POST', '/api/v1/emergency/clear', { token: key })).status).toBe(409);

    // Пожар по координатам: круг вокруг точки, в перекличке только те, кто был в нём
    const fire = await req('POST', '/api/v1/emergency', { token: key, body: { kind: 'FIRE', zone: { lat: 55.9726, lon: 37.4146, radiusM: 3000 }, reason: 'Разлив у стоянки' } });
    expect(fire.status).toBe(201);
    expect(fire.json).toMatchObject({ kind: 'FIRE', label: 'Пожар или разлив топлива', reason: 'Разлив у стоянки', zone: { kind: 'CIRCLE', radiusM: 3000 } });
    expect(fire.json.roll.total).toBe(fire.json.people.length);
    expect(Date.parse(fire.json.declaredAt)).toBeGreaterThan(0);
    expect((await req('POST', '/api/v1/emergency', { token: key, body: { kind: 'AIR' } })).status).toBe(409);
    const cmds = await hub().store.listCommands({ limit: 5 });
    expect(cmds.some(c => c.type === 'DECLARE_EMERGENCY' && c.actor === 'api:Оповещение')).toBe(true);

    const cleared = await req('POST', '/api/v1/emergency/clear', { token: key, headers: { 'idempotency-key': 'clear-0001' } });
    expect(cleared.status).toBe(200);
    expect(cleared.json.clearedAt).toBeTruthy();
    // Повтор после обрыва связи — тот же ответ, а не ошибка
    const again = await req('POST', '/api/v1/emergency/clear', { token: key, headers: { 'idempotency-key': 'clear-0001' } });
    expect(again.json.id).toBe(cleared.json.id);
    hub().tick();
    const state = (await req('GET', '/api/v1/emergency', { token: reader })).json;
    expect(state.active).toBeNull();
    expect(state.history).toHaveLength(1);

    // Весь аэродром: и снова отбой; события ЧС — в ленте
    expect((await req('POST', '/api/v1/emergency', { token: key, body: { kind: 'AIR', zone: 'ALL', reason: 'Режим «Ковёр»' } })).status).toBe(201);
    hub().tick();
    await req('POST', '/api/v1/emergency/clear', { token: key });
    hub().tick();
    const types = (await req('GET', '/api/v1/events', { token: key })).json.items.map(e => e.type);
    expect(types.filter(t => t === 'emergency.declared')).toHaveLength(2);
    expect(types.filter(t => t === 'emergency.cleared')).toHaveLength(2);
  });

  it('решение MCC: внешняя система видит осмотр и предложение, ключ с override откладывает по MEL, отсрочка — в списке и событиях', async () => {
    await start();
    const reader = await issue(['read']);
    const calls = await issue(['calls:write'], 'ТОиР');
    const mcc = await issue(['override'], 'MCC');
    const refs = (await req('GET', '/api/v1/reference', { token: reader })).json;
    expect(refs.callStates).toEqual(expect.arrayContaining(['INSPECTING', 'MCC_DECISION']));
    expect(refs.eventTypes).toEqual(expect.arrayContaining(['call.inspected', 'call.mcc_pending', 'call.mcc_decided', 'defect.deferred']));
    expect(refs.mccDecisions).toEqual(['RECTIFY', 'DEFER', 'AOG', 'NO_FAULT']);

    const fault = FAULT_CATALOG.find(f => f.part?.name && f.mel && f.mel !== 'A');
    const { json: c } = await req('POST', '/api/v1/calls', { token: calls, body: call({ faultId: fault.id, externalRef: 'MEL-1', tail: 'RA-73001' }) });
    finishAll();
    await req('GET', '/api/v1/events', { token: reader });
    expect((await req('GET', `/api/v1/calls/${c.id}`, { token: reader })).json.mcc).toBeUndefined();

    // Решать до конца осмотра рано, диспетчеру — нельзя
    const engine = hub().engine;
    const set = patch => { engine.tasks = engine.tasks.map(t => (t.id === c.id ? { ...t, ...patch(t) } : t)); };
    set(() => ({ status: 'WORKING', mcc: { phase: 'INSPECTING', inspectSec: 8, waitSec: 0 } }));
    expect((await req('POST', `/api/v1/calls/${c.id}/mcc`, { token: mcc, body: { decision: 'DEFER' } })).json.error).toBe('mcc_not_ready');
    expect(hub().execute({ role: 'DISPATCHER', login: 'd' }, { type: 'MCC_DECISION', taskId: c.id, decision: 'DEFER' })).toBe('shift_lead_only');
    expect(hub().execute({ role: 'ENGINEER', login: 'x', workerId: 'w-nobody' }, { type: 'MCC_FINDING', taskId: c.id, finding: 'CONFIRMED' })).toBe('not_yours');

    // Осмотр закончен, деталь нескоро: система предлагает отложить
    set(() => ({ mcc: { phase: 'PENDING', inspectSec: 8, waitSec: 10, finding: 'CONFIRMED', findingBy: 'auto', findingAtSimSec: 0, proposal: { decision: 'DEFER', reason: 'Деталь через 60 мин, заказ' } } }));
    finishAll();
    const pending = (await req('GET', `/api/v1/calls/${c.id}`, { token: reader })).json;
    expect(pending.state).toBe('MCC_DECISION');
    expect(pending.mel).toBe(fault.mel);
    expect(pending.mcc).toMatchObject({ phase: 'PENDING', finding: 'CONFIRMED', findingBy: 'MODEL', proposal: { decision: 'DEFER' } });
    expect(pending.mcc.decisionLeftSec).toBeGreaterThan(0);

    expect((await req('POST', `/api/v1/calls/${c.id}/mcc`, { token: reader, body: { decision: 'DEFER' } })).status).toBe(403);
    expect((await req('POST', `/api/v1/calls/${c.id}/mcc`, { token: calls, body: { decision: 'DEFER' } })).status).toBe(403);
    expect((await req('POST', `/api/v1/calls/${c.id}/mcc`, { token: mcc, body: { decision: 'LATER' } })).json.error).toBe('bad_mcc');

    const decided = await req('POST', `/api/v1/calls/${c.id}/mcc`, { token: mcc, body: { decision: 'DEFER', melRef: '34-11-01', procedures: { m: true, o: true }, placard: true, comment: 'Деталь на заказе' } });
    expect(decided.status).toBe(200);
    expect(decided.json.mcc).toMatchObject({ decision: 'DEFER', decidedBy: 'MCC', decidedByLogin: 'api:MCC', deferral: { melRef: '34-11-01', placard: true, procedures: { m: true, o: true } } });
    finishAll();
    const closed = (await req('GET', `/api/v1/calls/${c.id}`, { token: reader })).json;
    expect(closed).toMatchObject({ state: 'COMPLETED', closure: 'DEFERRED' });
    expect(closed.crs).toMatchObject({
      closure: 'DEFERRED',
      code: expect.stringMatching(/^CRS-SVO-/),
      hash: expect.stringMatching(/^[A-F0-9]{8}$/)
    });

    const crsDirect = (await req('GET', `/api/v1/calls/${c.id}/crs`, { token: reader })).json;
    expect(crsDirect).toMatchObject({
      callId: c.id,
      code: closed.crs.code,
      hash: closed.crs.hash
    });

    const crsVerified = (await req('GET', `/api/v1/crs/${closed.crs.code}`, { token: reader })).json;
    expect(crsVerified).toMatchObject({
      valid: true,
      callId: c.id,
      code: closed.crs.code,
      hash: closed.crs.hash
    });

    const deferred = (await req('GET', '/api/v1/deferred', { token: reader })).json;
    expect(deferred.total).toBe(1);
    expect(deferred.items[0]).toMatchObject({ id: 'DD-0001', callId: c.id, mel: fault.mel, melRef: '34-11-01', decidedBy: 'api:MCC', overdue: false, aircraft: { tail: 'RA-73001' } });
    expect(Date.parse(deferred.items[0].dueAt)).toBeGreaterThan(Date.now());

    const events = (await req('GET', '/api/v1/events', { token: reader })).json.items;
    const types = events.map(e => e.type);
    expect(types).toEqual(expect.arrayContaining(['call.mcc_pending', 'call.mcc_decided', 'defect.deferred', 'call.completed']));
    expect(events.find(e => e.type === 'call.mcc_decided').data).toMatchObject({ callId: c.id, decision: 'DEFER', by: 'mcc:api:MCC' });
    expect(events.find(e => e.type === 'defect.deferred').data).toMatchObject({ id: 'DD-0001', mel: fault.mel, melRef: '34-11-01' });
    expect(events.find(e => e.type === 'call.completed').data.closure).toBe('DEFERRED');
    expect(events.find(e => e.type === 'call.completed').data.crs).toMatchObject({ code: closed.crs.code });
    const cmds = await hub().store.listCommands({ limit: 10 });
    expect(cmds.some(x => x.type === 'MCC_DECISION' && x.actor === 'api:MCC')).toBe(true);

    // Находка по рации через систему ТОиР: дефект не подтвердился — вызов закрыт без работ
    const { json: c2 } = await req('POST', '/api/v1/calls', { token: calls, body: call({ externalRef: 'NFF-1' }) });
    finishAll();
    expect((await req('POST', `/api/v1/calls/${c2.id}/finding`, { token: calls, body: { finding: 'NOT_CONFIRMED' } })).json.error).toBe('not_inspecting');
    engine.tasks = engine.tasks.map(t => (t.id === c2.id ? { ...t, status: 'WORKING', mcc: { phase: 'INSPECTING', inspectSec: 8, waitSec: 0 } } : t));
    expect((await req('POST', `/api/v1/calls/${c2.id}/finding`, { token: calls, body: { finding: 'MAYBE' } })).status).toBe(400);
    const nff = await req('POST', `/api/v1/calls/${c2.id}/finding`, { token: calls, body: { finding: 'NOT_CONFIRMED', note: 'Ложное срабатывание датчика' } });
    expect(nff.json.mcc).toMatchObject({ finding: 'NOT_CONFIRMED', findingBy: 'DESK', note: 'Ложное срабатывание датчика', decision: 'NO_FAULT' });
    finishAll();
    expect((await req('GET', `/api/v1/calls/${c2.id}`, { token: reader })).json).toMatchObject({ state: 'COMPLETED', closure: 'NO_FAULT' });
  });

  it('лента: курсор, длинный опрос, потеря событий; смена с пульта тоже видна', async () => {
    await start();
    const key = await issue(['calls:write']);
    finishAll();
    const { json: c } = await req('POST', '/api/v1/calls', { token: key, body: call({ externalRef: 'R-1' }) });
    finishAll();
    const first = (await req('GET', '/api/v1/events', { token: key })).json;
    expect(first.items.map(e => e.type)).toEqual(expect.arrayContaining(['call.created', 'call.assigned']));
    expect(first.items.find(e => e.type === 'call.created').data.externalRef).toBe('R-1');
    expect(first.resync).toBeUndefined();
    expect((await req('GET', `/api/v1/events?cursor=${first.nextCursor}`, { token: key })).json.items).toEqual([]);

    const t0 = Date.now();
    const pending = req('GET', `/api/v1/events?cursor=${first.nextCursor}&wait=5`, { token: key });
    await new Promise(r => setTimeout(r, 300));
    hub().execute({ role: 'DISPATCHER', login: 'd' }, { type: 'CANCEL_CALL', taskId: c.id, reason: 'с пульта' });
    hub().tick();
    const woke = (await pending).json;
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(woke.items.find(e => e.type === 'call.cancelled').data).toMatchObject({ callId: c.id, externalRef: 'R-1' });

    const empty = Date.now();
    expect((await req('GET', `/api/v1/events?cursor=${woke.nextCursor}&wait=1`, { token: key })).json.items).toEqual([]);
    expect(Date.now() - empty).toBeGreaterThanOrEqual(900);
    expect((await req('GET', '/api/v1/events?cursor=5', { token: key })).json.resync).toBe(true);
    expect((await req('GET', '/api/v1/events?wait=99', { token: key })).status).toBe(200);
  });

  it('вебхук подписан и несёт ваш номер заявки; внутренняя сеть закрыта без разрешения', async () => {
    await start();
    const hook = await req('POST', '/api/v1/webhooks', { token: lead, body: { url: 'http://occ.local/hook', events: ['call.created'] } });
    expect((await req('GET', '/api/v1/webhooks', { token: lead })).json.items[0].secret).toBeUndefined();
    const key = await issue(['calls:write']);
    hub().tick();
    await req('POST', '/api/v1/calls', { token: key, body: call({ externalRef: 'H-1' }) });
    hub().tick();
    await new Promise(r => setTimeout(r, 30));
    expect(sent).toHaveLength(1);
    const { init } = sent[0];
    const expected = createHmac('sha256', hook.json.secret).update(`${init.headers['x-lineops-timestamp']}.${init.body}`).digest('hex');
    expect(init.headers['x-lineops-signature']).toBe(`sha256=${expected}`);
    expect(JSON.parse(init.body)).toMatchObject({ type: 'call.created', data: { externalRef: 'H-1' } });
    expect((await req('POST', `/api/v1/webhooks/${hook.json.id}/test`, { token: lead })).json.delivered).toBe(true);
  });

  it('адреса внутренней сети для вебхуков запрещены', async () => {
    await start({ allowPrivateWebhooks: false });
    for (const url of [
      'http://127.0.0.1/x', 'http://localhost/x', 'http://192.168.1.5/x', 'http://[::1]/x',
      'http://[::ffff:127.0.0.1]/x', 'http://[::ffff:a9fe:a9fe]/x', 'ftp://a.b/x', 'http://u:p@8.8.8.8/x',
      'http://[::127.0.0.1]/x', 'http://[64:ff9b::127.0.0.1]/x', 'http://[2002:7f00:1::]/x', 'http://[fec0::1]/x', 'http://198.18.0.1/x'
    ]) {
      expect((await req('POST', '/api/v1/webhooks', { token: lead, body: { url } })).status, url).toBe(400);
    }
    for (const ip of [
      '10.0.0.1', '172.16.0.1', '169.254.169.254', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe',
      'fe80::1', 'fd00::1', '::127.0.0.1', '64:ff9b::127.0.0.1', '2002:7f00:1::', 'fec0::1', '198.18.0.1'
    ]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    expect(isPrivateAddress('8.8.8.8')).toBe(false);
    expect(isPrivateAddress('::ffff:8.8.8.8')).toBe(false);
    expect(isPrivateAddress('::ffff:0808:0808')).toBe(false);
    expect(isPrivateAddress('2606:4700:4700::1111')).toBe(false);
  });

  it('API держит смену живой, хотя пульт закрыт', async () => {
    let t = Date.now();
    await start({ now: () => t, idleMs: 60_000 });
    const key = await issue(['read']);
    t += 50_000;
    await req('GET', '/api/v1/shift', { token: key });
    t += 50_000;
    app.rooms.sweep();
    expect(app.rooms.get(room)).toBeTruthy();
  });

  // ── Ответы инженера с внешнего устройства ──────────────────────────────────────────
  const onDevice = async key => {
    for (const w of (await req('GET', '/api/v1/workers', { token: key })).json.items) await req('PATCH', `/api/v1/workers/${w.id}`, { token: key, body: { respondsViaApi: true } });
  };

  it('планшет инженера: вызов ждёт ответа, принятие видно в вызове и в ленте', async () => {
    await start();
    const key = await issue(['calls:write', 'crew:write', 'workers:write']);
    finishAll();
    await onDevice(key);
    const c = (await req('POST', '/api/v1/calls', { token: key, body: call() })).json;
    expect(c.state).toBe('AWAITING_ACCEPT');
    const worker = c.crew[0].workerId;
    expect(c.crew[0].response).toBe('PENDING');
    // Модель за него не отвечает
    for (let i = 0; i < 300; i++) hub().tick();
    expect((await req('GET', `/api/v1/calls/${c.id}`, { token: key })).json.crew[0].response).toBe('PENDING');

    const accepted = await req('POST', `/api/v1/calls/${c.id}/crew/${worker}/accept`, { token: key, body: {} });
    expect(accepted.status).toBe(200);
    expect(accepted.json.state).toBe('EN_ROUTE');
    expect(accepted.json.crew[0].response).toBe('ACCEPTED');
    expect((await req('POST', `/api/v1/calls/${c.id}/crew/${worker}/accept`, { token: key, body: {} })).status).toBe(409);
    hub().tick();
    const types = (await req('GET', '/api/v1/events?limit=500', { token: key })).json.items.map(e => e.type);
    expect(types).toContain('call.crew_accepted');
    expect((await req('GET', `/api/v1/calls?worker=${worker}`, { token: key })).json.total).toBe(1);
  });

  it('отказ передаёт вызов другому; чужой вызов принять нельзя; без права crew:write нельзя', async () => {
    await start();
    const key = await issue(['calls:write', 'crew:write', 'workers:write']);
    finishAll();
    await onDevice(key);
    const c = (await req('POST', '/api/v1/calls', { token: key, body: call() })).json;
    const first = c.crew[0].workerId;
    const stranger = (await req('GET', '/api/v1/workers?state=AVAILABLE', { token: key })).json.items.find(w => w.id !== first).id;
    expect((await req('POST', `/api/v1/calls/${c.id}/crew/${stranger}/accept`, { token: key, body: {} })).status).toBe(409);
    expect((await req('POST', `/api/v1/calls/${c.id}/crew/нет/accept`, { token: key, body: {} })).status).toBe(404);
    const reader = await issue(['calls:write'], 'Только вызовы');
    expect((await req('POST', `/api/v1/calls/${c.id}/crew/${first}/accept`, { token: reader, body: {} })).status).toBe(403);

    const declined = await req('POST', `/api/v1/calls/${c.id}/crew/${first}/decline`, { token: key, body: {} });
    expect(declined.status).toBe(200);
    expect(declined.json.crew.map(m => m.workerId)).not.toContain(first);
    hub().tick();
    expect((await req('GET', '/api/v1/events?limit=500', { token: key })).json.items.map(e => e.type)).toContain('call.crew_declined');
  });

  it('инженер принял и не может продолжить: встаёт другой; AOG объявляет только принявший', async () => {
    await start();
    const key = await issue(['calls:write', 'crew:write', 'workers:write']);
    await onDevice(key);
    const c = (await req('POST', '/api/v1/calls', { token: key, body: call() })).json;
    const worker = c.crew[0].workerId;
    expect((await req('POST', `/api/v1/calls/${c.id}/crew/${worker}/aog`, { token: key, body: { aog: true } })).status).toBe(409);
    await req('POST', `/api/v1/calls/${c.id}/crew/${worker}/accept`, { token: key, body: {} });
    expect((await req('POST', `/api/v1/calls/${c.id}/crew/${worker}/aog`, { token: key, body: {} })).status).toBe(400);
    const aog = await req('POST', `/api/v1/calls/${c.id}/crew/${worker}/aog`, { token: key, body: { aog: true } });
    expect(aog.json.priority).toBe('AOG');
    expect((await req('POST', `/api/v1/calls/${c.id}/crew/${worker}/aog`, { token: key, body: { aog: false } })).json.priority).toBe('URGENT');

    const out = await req('POST', `/api/v1/calls/${c.id}/crew/${worker}/withdraw`, { token: key, body: { reason: 'поломка машины' } });
    expect(out.status).toBe(200);
    expect(out.json.crew.map(m => m.workerId)).not.toContain(worker);
  });

  it('снять с вызова: только с override и только пока не начаты работы', async () => {
    await start();
    const key = await issue(['calls:write', 'override']);
    const plain = await issue(['calls:write'], 'Без override');
    const c = (await req('POST', '/api/v1/calls', { token: key, body: call() })).json;
    const worker = c.crew[0].workerId;
    expect((await req('POST', `/api/v1/calls/${c.id}/crew/${worker}/remove`, { token: plain, body: { reason: 'ошибка назначения' } })).status).toBe(403);
    expect((await req('POST', `/api/v1/calls/${c.id}/crew/${worker}/remove`, { token: key, body: {} })).status).toBe(400);
    const stranger = (await req('GET', '/api/v1/workers?state=AVAILABLE', { token: key })).json.items.find(w => w.id !== worker).id;
    expect((await req('POST', `/api/v1/calls/${c.id}/crew/${stranger}/remove`, { token: key, body: { reason: 'ошибка назначения' } })).status).toBe(409);
    const r = await req('POST', `/api/v1/calls/${c.id}/crew/${worker}/remove`, { token: key, body: { reason: 'ошибка назначения' } });
    expect(r.status).toBe(200);
    expect(r.json.crew.map(m => m.workerId)).not.toContain(worker);
  });

  it('состав бригады вызова меняет начальник смены', async () => {
    await start();
    const key = await issue(['calls:write', 'override']);
    const c = (await req('POST', '/api/v1/calls', { token: key, body: call() })).json;
    const r = await req('PUT', `/api/v1/calls/${c.id}/required-crew`, { token: key, body: { requiredCrew: [{ category: 'B1', count: 1 }, { category: 'A', count: 1 }], reason: 'по осмотру' } });
    expect(r.status).toBe(200);
    expect(r.json.requiredCrew).toEqual([{ category: 'B1', count: 1 }, { category: 'A', count: 1 }]);
    expect((await req('PUT', `/api/v1/calls/${c.id}/required-crew`, { token: key, body: { requiredCrew: [{ category: 'Z', count: 1 }] } })).status).toBe(400);
  });

  it('действие возвращает изменённый объект', async () => {
    await start();
    const key = await issue(['calls:write', 'requests:write']);
    finishAll();
    const c = (await req('POST', '/api/v1/calls', { token: key, body: call() })).json;
    hub().tick();
    expect((await req('POST', `/api/v1/calls/${c.id}/priority`, { token: key, body: { priority: 'ROUTINE' } })).json).toMatchObject({ id: c.id, priority: 'ROUTINE' });
    const cancelled = await req('POST', `/api/v1/calls/${c.id}/cancel`, { token: key, body: { reason: 'борт убыл' } });
    expect(cancelled.json).toMatchObject({ id: c.id, state: 'CANCELLED', cancelReason: 'борт убыл' });
    expect((await req('POST', `/api/v1/calls/${c.id}/cancel`, { token: key, body: {} })).json.state).toBe('CANCELLED');
    const r = (await req('POST', '/api/v1/requests', { token: key, body: { source: 'OCC', stand: STAND, text: 'Проверить обтекатель' } })).json;
    expect((await req('POST', `/api/v1/requests/${r.id}/reject`, { token: key, body: { reason: 'дубль' } })).json).toMatchObject({ id: r.id, state: 'REJECTED', rejectReason: 'дубль' });
    hub().tick();
    const events = (await req('GET', '/api/v1/events?limit=500', { token: key })).json.items;
    expect(events.map(e => e.type)).toContain('request.rejected');
    // Модельное время наружу не выходит, стоянка — номером, как в вызове
    expect(JSON.stringify(events)).not.toMatch(/simSec|standLabel/);
    expect(events.find(e => e.type === 'call.created').data.stand).toBe(c.stand);
  });

  // ── Штат ───────────────────────────────────────────────────────────────────────────
  it('кадровая система: приём по анкете, повтор не создаёт второго, снятие со смены', async () => {
    await start();
    const key = await issue(['calls:write', 'workers:write']);
    const baseId = (await req('GET', '/api/v1/reference', { token: key })).json.bases[0].id;
    const form = { lastName: 'Петров', firstName: 'Иван', employeeNumber: '10452', category: 'B1', baseId, respondsViaApi: true };
    const hired = await req('POST', '/api/v1/workers', { token: key, body: form });
    expect(hired.status).toBe(201);
    expect(hired.json).toMatchObject({ employeeNumber: '10452', category: 'B1', state: 'AVAILABLE', respondsViaApi: true });
    const total = (await req('GET', '/api/v1/workers', { token: key })).json.total;
    const again = await req('POST', '/api/v1/workers', { token: key, body: form });
    expect(again.status).toBe(200);
    expect(again.json.id).toBe(hired.json.id);
    expect((await req('GET', '/api/v1/workers', { token: key })).json.total).toBe(total);
    expect((await req('GET', '/api/v1/workers/10452', { token: key })).json.id).toBe(hired.json.id);

    expect((await req('POST', '/api/v1/workers', { token: key, body: { ...form, employeeNumber: '10453', baseId: 'нет такой' } })).status).toBe(400);
    expect((await req('POST', '/api/v1/workers', { token: key, body: { firstName: 'Иван' } })).status).toBe(400);
    expect((await req('GET', '/api/v1/workers', { token: key })).json.total).toBe(total);

    expect((await req('DELETE', '/api/v1/workers/10452', { token: key })).json).toEqual({ id: hired.json.id, removed: true });
    expect((await req('GET', '/api/v1/workers/10452', { token: key })).status).toBe(404);
    expect((await req('DELETE', '/api/v1/workers/10452', { token: key })).status).toBe(404);
  });

  it('сотрудника на вызове нельзя снять со смены: это видно в ответе, а не молча игнорируется', async () => {
    await start();
    const key = await issue(['calls:write', 'workers:write']);
    const c = (await req('POST', '/api/v1/calls', { token: key, body: call() })).json;
    const busy = c.crew[0].workerId;
    expect((await req('DELETE', `/api/v1/workers/${busy}`, { token: key })).status).toBe(409);
    expect((await req('PATCH', `/api/v1/workers/${busy}`, { token: key, body: { offShift: true } })).status).toBe(409);
  });

  // ── Регламент, парк, погода, итоги ─────────────────────────────────────────────────
  it('регламент: чтение с описанием, правка, неизвестный параметр, право shift:write', async () => {
    await start();
    const key = await issue(['shift:write']);
    const reader = await issue(['read'], 'Панель');
    const got = (await req('GET', '/api/v1/regulation', { token: reader })).json;
    expect(got.values.slaMinutes).toBe(15);
    expect(got.params.find(p => p.key === 'slaMinutes')).toMatchObject({ kind: 'number', min: 5, max: 60 });
    expect((await req('PATCH', '/api/v1/regulation', { token: reader, body: { slaMinutes: 20 } })).status).toBe(403);
    expect((await req('PATCH', '/api/v1/regulation', { token: key, body: { slaMinutes: 20 } })).json.values.slaMinutes).toBe(20);
    expect((await req('PATCH', '/api/v1/regulation', { token: key, body: { slaMinutes: 9999 } })).json.values.slaMinutes).toBe(60);
    const bad = await req('PATCH', '/api/v1/regulation', { token: key, body: { nope: 1 } });
    expect(bad.status).toBe(400);
    expect(bad.json.detail.unknown).toEqual(['nope']);
  });

  it('автопарки, погода и итоги смены', async () => {
    await start();
    const key = await issue(['shift:write', 'calls:write']);
    const parks = (await req('GET', '/api/v1/vehicle-parks', { token: key })).json;
    expect(parks.total).toBeGreaterThan(0);
    const id = parks.items[0].id;
    const changed = await req('PATCH', '/api/v1/vehicle-parks', { token: key, body: { items: [{ id, capacity: parks.items[0].capacity + 2 }] } });
    expect(changed.status).toBe(200);
    expect(changed.json.items.find(p => p.id === id).capacity).toBe(parks.items[0].capacity + 2);
    expect((await req('PATCH', '/api/v1/vehicle-parks', { token: key, body: { items: [{ id: 'нет', capacity: 1 }] } })).status).toBe(400);
    expect((await req('PUT', '/api/v1/shift/weather', { token: key, body: { mode: 'FOG', source: 'АМСГ' } })).status).toBe(200);
    expect((await req('GET', '/api/v1/shift', { token: key })).json.weather).toBe('FOG');
    expect((await req('PUT', '/api/v1/shift/weather', { token: key, body: { mode: 'SUN' } })).status).toBe(400);
    await req('POST', '/api/v1/calls', { token: key, body: call() });
    const report = await req('GET', '/api/v1/shift/report', { token: key });
    expect(report.status).toBe(200);
    expect(report.json.shift).toBe(room);
    expect(report.json.calls.total).toBe(1);
    expect(report.json.closedReason).toBeUndefined();
  });

  // ── Борт вне стоянки ───────────────────────────────────────────────────────────────
  it('борт вне стоянки: точка по координатам, вызов на неё, удалить можно только без вызова', async () => {
    await start();
    const key = await issue(['calls:write']);
    const { lat, lon } = mapToLatLon(50, 50);
    const point = await req('POST', '/api/v1/stands/off-stand', { token: key, body: { lat, lon, aircraftType: 'Airbus A320neo' } });
    expect(point.status).toBe(201);
    expect(point.json).toMatchObject({ offStand: true, openCallId: null });
    expect((await req('POST', '/api/v1/stands/off-stand', { token: key, body: { lat: 10, lon: 10, aircraftType: 'A320' } })).status).toBe(400);
    expect((await req('GET', '/api/v1/stands?limit=1000', { token: key })).json.items.some(s => s.id === point.json.id)).toBe(true);

    const c = await req('POST', '/api/v1/calls', { token: key, body: call({ stand: point.json.id }) });
    expect(c.status).toBe(201);
    expect((await req('DELETE', `/api/v1/stands/off-stand/${point.json.id}`, { token: key })).status).toBe(409);
    await req('POST', `/api/v1/calls/${c.json.id}/cancel`, { token: key, body: {} });
    const free = await req('POST', '/api/v1/stands/off-stand', { token: key, body: { lat, lon, aircraftType: 'A320' } });
    expect((await req('DELETE', `/api/v1/stands/off-stand/${free.json.id}`, { token: key })).json.removed).toBe(true);
    expect((await req('DELETE', `/api/v1/stands/off-stand/${free.json.id}`, { token: key })).status).toBe(404);
    // Обычную стоянку так не удалить
    expect((await req('DELETE', `/api/v1/stands/off-stand/${SVO_STAND_GROUPS.B[0]}`, { token: key })).status).toBe(404);
  });

  // ── Каталог ────────────────────────────────────────────────────────────────────────
  it('каталог: позиция целиком, правка, удаление, право catalog:write', async () => {
    await start();
    const key = await issue(['catalog:write']);
    const reader = await issue(['read'], 'Панель');
    const body = { id: 'AFL-2901', name: 'Отказ насоса гидросистемы', ata: '29', category: 'B1', requiredCrew: [{ category: 'B1', count: 2 }], workSec: 1200, part: 'насос гидросистемы' };
    expect((await req('POST', '/api/v1/faults', { token: reader, body })).status).toBe(403);
    const made = await req('POST', '/api/v1/faults', { token: key, body });
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ id: 'AFL-2901', requiredCrew: [{ category: 'B1', count: 2 }], part: 'насос гидросистемы', workSec: 1200 });
    expect((await req('POST', '/api/v1/faults', { token: key, body })).status).toBe(409);
    expect((await req('POST', '/api/v1/faults', { token: key, body: { name: 'Короткое описание неисправности', ata: 'xx', category: 'B1' } })).status).toBe(400);
    expect((await req('GET', '/api/v1/faults/AFL-2901', { token: reader })).json.name).toBe(body.name);
    expect((await req('GET', '/api/v1/faults?ata=29&q=насос', { token: reader })).json.items.map(f => f.id)).toContain('AFL-2901');
    expect((await req('PATCH', '/api/v1/faults/AFL-2901', { token: key, body: { workSec: 900, part: null } })).json).toMatchObject({ workSec: 900, part: null });
    expect((await req('PATCH', '/api/v1/faults/нет', { token: key, body: { workSec: 900 } })).status).toBe(404);
    expect((await req('DELETE', '/api/v1/faults/AFL-2901', { token: key })).json.removed).toBe(true);
    expect((await req('GET', '/api/v1/faults/AFL-2901', { token: reader })).status).toBe(404);
    // Базовая позиция скрывается у этой смены
    expect((await req('DELETE', `/api/v1/faults/${FAULT}`, { token: key })).status).toBe(200);
    expect((await req('GET', `/api/v1/faults/${FAULT}`, { token: reader })).status).toBe(404);
  });

  it('загрузка своего каталога: новые добавляются, известные обновляются, плохие строки не мешают', async () => {
    await start();
    const key = await issue(['catalog:write']);
    const items = [
      { id: 'AFL-1', name: 'Первая позиция каталога', ata: '21', category: 'B2' },
      { id: 'AFL-2', name: 'Вторая позиция каталога', ata: '32', category: 'B1', workSec: 600 },
      { id: 'bad id!', name: 'Плохой код позиции', ata: '32', category: 'B1' },
      { name: 'Строка без кода позиции', ata: '32', category: 'B1' }
    ];
    const first = (await req('POST', '/api/v1/faults/import', { token: key, body: { items } })).json;
    expect(first).toMatchObject({ applied: 2, created: 2, updated: 0 });
    expect(first.rejected.map(r => r.index)).toEqual([2, 3]);
    const second = (await req('POST', '/api/v1/faults/import', { token: key, body: { items: [{ id: 'AFL-2', name: 'Вторая позиция каталога', ata: '32', category: 'B1', workSec: 700 }] } })).json;
    expect(second).toMatchObject({ applied: 1, created: 0, updated: 1, rejected: [] });
    expect((await req('GET', '/api/v1/faults/AFL-2', { token: key })).json.workSec).toBe(700);
    expect((await req('POST', '/api/v1/faults/import', { token: key, body: { items: [] } })).status).toBe(400);
  });

  // ── Журнал и архив ─────────────────────────────────────────────────────────────────
  it('журнал идущей смены: автор — имя ключа, время ISO, право audit:read', async () => {
    await start();
    const key = await issue(['calls:write', 'audit:read'], 'Система ТОиР');
    const plain = await issue(['calls:write'], 'Без журнала');
    await req('POST', '/api/v1/calls', { token: plain, body: call() });
    expect((await req('GET', '/api/v1/shift/journal', { token: plain })).status).toBe(403);
    const rows = (await req('GET', '/api/v1/shift/journal?kinds=command', { token: key })).json;
    expect(rows.total).toBeGreaterThan(0);
    expect(rows.items[0].actor).toBe('api:Без журнала');
    expect(Date.parse(rows.items[0].at)).toBeGreaterThan(0);
    expect(rows.items[0].text).toMatch(/Вызов/);
    expect(JSON.stringify(rows)).not.toMatch(/simSec|SimSec/);
    expect((await req('GET', `/api/v1/shift/journal?since=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`, { token: key })).json.total).toBe(0);
    expect((await req('GET', '/api/v1/shift/journal?since=вчера', { token: key })).status).toBe(400);
    const csv = await fetch(`${base}/api/v1/shift/journal?format=csv`, { headers: { authorization: `Bearer ${key}` } });
    expect(csv.headers.get('content-type')).toMatch(/csv/);
  });

  it('архив: закрытая смена с вызовами в том же виде, журнал; чужую не прочитать', async () => {
    await start();
    const key = await issue(['calls:write', 'audit:read']);
    const c = (await req('POST', '/api/v1/calls', { token: key, body: call({ externalRef: 'АРХИВ-1' }) })).json;
    const closed = room;
    expect(app.rooms.close(closed, 'closed_by_desk')).toBe(true);

    const list = (await req('GET', '/api/v1/shifts', { token: key })).json;
    expect(list.items.map(s => s.code)).toContain(closed);
    expect(Date.parse(list.items.find(s => s.code === closed).closedAt)).toBeGreaterThan(0);
    expect(list.items.find(s => s.code === closed).report.calls.total).toBe(1);
    const one = (await req('GET', `/api/v1/shifts/${closed}`, { token: key })).json;
    const old = one.calls.find(x => x.id === c.id);
    expect(old).toMatchObject({ externalRef: 'АРХИВ-1', priority: c.priority, stand: c.stand });
    expect(old.state).toBeTruthy();
    expect(Math.abs(Date.parse(old.times.reportedAt) - Date.now())).toBeLessThan(60_000);
    expect(JSON.stringify(one)).not.toMatch(/SimSec/);
    expect((await req('GET', `/api/v1/shifts/${closed}/journal`, { token: key })).json.total).toBeGreaterThan(0);
    expect((await req('GET', '/api/v1/shifts/ZZZZ', { token: key })).status).toBe(404);
  });

  // ── Аномалии ───────────────────────────────────────────────────────────────────────
  const everyoneOff = async key => {
    for (const w of (await req('GET', '/api/v1/workers', { token: key })).json.items) await req('PATCH', `/api/v1/workers/${w.id}`, { token: key, body: { offShift: true } });
  };

  it('аномалии: те же, что у начальника смены; появление и снятие приходят событиями', async () => {
    let t = Date.now();
    await start({ now: () => t });
    const key = await issue(['calls:write', 'workers:write']);
    t += 2000; hub().tick();
    await everyoneOff(key);
    const c = (await req('POST', '/api/v1/calls', { token: key, body: call({ externalRef: 'АНОМ-1' }) })).json;
    expect(c.state).toBe('NEW');

    const list = (await req('GET', '/api/v1/anomalies', { token: key })).json;
    const a = list.items.find(x => x.callId === c.id && x.kind === 'NO_FREE_QUALIFIED');
    expect(a).toMatchObject({ severity: 'amber', externalRef: 'АНОМ-1', stand: c.stand });
    expect(a.title).toMatch(/заняты/);
    expect(Date.parse(a.since)).toBeGreaterThan(0);
    expect((await req('GET', '/api/v1/anomalies?kind=GPS_LOST', { token: key })).json.total).toBe(0);
    expect((await req('GET', '/api/v1/anomalies?kind=НЕТ', { token: key })).status).toBe(400);
    expect((await req('GET', '/api/v1/shift', { token: key })).json.anomalies.total).toBe(list.total);

    t += 2000; hub().tick();
    const raised = (await req('GET', '/api/v1/events?limit=500', { token: key })).json.items.find(e => e.type === 'anomaly.raised' && e.data.callId === c.id);
    expect(raised.data.kind).toBe('NO_FREE_QUALIFIED');
    const sinceAt = (await req('GET', '/api/v1/anomalies', { token: key })).json.items.find(x => x.id === a.id).since;
    t += 2000; hub().tick();
    expect((await req('GET', '/api/v1/anomalies', { token: key })).json.items.find(x => x.id === a.id).since).toBe(sinceAt);

    await req('POST', `/api/v1/calls/${c.id}/cancel`, { token: key, body: {} });
    t += 2000; hub().tick();
    const types = (await req('GET', '/api/v1/events?limit=500', { token: key })).json.items.filter(e => e.data.id === a.id).map(e => e.type);
    expect(types).toEqual(['anomaly.raised', 'anomaly.resolved']);
    expect((await req('GET', '/api/v1/anomalies', { token: key })).json.total).toBe(0);
  });

  it('аномалия: инженер с планшета молчит дольше порога', async () => {
    let t = Date.now();
    await start({ now: () => t });
    const key = await issue(['calls:write', 'workers:write', 'shift:write']);
    await onDevice(key);
    const { anomalyReplySec } = (await req('GET', '/api/v1/regulation', { token: key })).json.values;
    const c = (await req('POST', '/api/v1/calls', { token: key, body: call() })).json;
    // Учебная смена идёт в 5 раз быстрее; порог аномалии наступает раньше передачи вызова другому
    t += ((anomalyReplySec + 10) * 1000) / hub().engine.getState().simSpeed;
    hub().tick();
    const worker = c.crew[0].workerId;
    const items = (await req('GET', `/api/v1/anomalies?kind=NO_REPLY&worker=${worker}`, { token: key })).json.items;
    expect(items.length).toBe(1);
    expect(items[0].callId).toBe(c.id);
  });

  // ── Машины ─────────────────────────────────────────────────────────────────────────
  it('машины: поимённо, фильтры, по позывному, что свободно', async () => {
    await start();
    const key = await issue(['read']);
    const all = (await req('GET', '/api/v1/vehicles?limit=1000', { token: key })).json;
    expect(all.total).toBeGreaterThan(5);
    const lifts = (await req('GET', '/api/v1/vehicles?type=LIFT', { token: key })).json.items;
    expect(lifts.length).toBeGreaterThan(0);
    expect(lifts[0]).toMatchObject({ type: 'LIFT', state: 'FREE' });
    expect(lifts[0].parking.id).toBeTruthy();
    expect(lifts[0].lat).toBeGreaterThan(55);
    const one = await req('GET', `/api/v1/vehicles/${encodeURIComponent(lifts[0].callsign)}`, { token: key });
    expect(one.json).toEqual(lifts[0]);
    expect((await req('GET', '/api/v1/vehicles/НЕТ-1', { token: key })).status).toBe(404);
    const avail = (await req('GET', '/api/v1/vehicles/availability', { token: key })).json.items;
    expect(avail.find(x => x.type === 'LIFT')).toMatchObject({ total: lifts.length, free: lifts.length });
    expect(avail.reduce((n, x) => n + x.total, 0)).toBe(all.total);
  });

  it('машина на руках: видно, кто на ней и на каком вызове', async () => {
    await start();
    const key = await issue(['calls:write', 'workers:write']);
    await req('PATCH', '/api/v1/workers/w-a-01', { token: key, body: { transport: 'APRON_VEHICLE' } });
    const own = (await req('GET', '/api/v1/vehicles?type=ASSIGNED&limit=1000', { token: key })).json.items.find(v => v.holder.workerId === 'w-a-01');
    expect(own).toMatchObject({ state: 'IN_USE', holder: { workerId: 'w-a-01', callId: null } });
    expect(own.lat).toBeGreaterThan(55);
  });

  // ── Детали ─────────────────────────────────────────────────────────────────────────
  it('детали: номенклатура, каталожный номер, склады, отбор по наличию', async () => {
    await start();
    const key = await issue(['parts:write']);
    const name = PART_FAULT.part.name;
    const item = (await req('GET', `/api/v1/parts/items/${encodeURIComponent(name)}`, { token: key })).json;
    expect(item.faults.map(f => f.id)).toContain(PART_FAULT.id);
    expect(item.total).toBe(item.stores.reduce((n, x) => n + x.qty, 0));
    expect((await req('GET', '/api/v1/parts/items/нет такой', { token: key })).status).toBe(404);

    const set = await req('PATCH', `/api/v1/parts/items/${encodeURIComponent(name)}`, { token: key, body: { partNumber: '28-1234-5' } });
    expect(set.json.partNumber).toBe('28-1234-5');
    expect((await req('GET', '/api/v1/parts/items/28-1234-5', { token: key })).json.name).toBe(name);
    expect((await req('GET', '/api/v1/parts/items?q=28-1234', { token: key })).json.items.map(i => i.name)).toEqual([name]);
    expect((await req('PATCH', `/api/v1/parts/items/${encodeURIComponent(name)}`, { token: key, body: { partNumber: 'плохой номер!' } })).status).toBe(400);
    const other = (await req('GET', '/api/v1/parts/items?limit=1000', { token: key })).json.items.find(i => i.name !== name);
    expect((await req('PATCH', `/api/v1/parts/items/${encodeURIComponent(other.name)}`, { token: key, body: { partNumber: '28-1234-5' } })).status).toBe(409);

    const { stores } = (await req('GET', '/api/v1/reference', { token: key })).json;
    await req('PUT', '/api/v1/parts/stock', { token: key, body: { items: stores.map(st => ({ store: st.id, partNumber: '28-1234-5', qty: 0 })) } });
    expect((await req('GET', '/api/v1/parts/items?inStock=false&limit=1000', { token: key })).json.items.map(i => i.name)).toContain(name);
    expect((await req('GET', '/api/v1/parts/items?inStock=true&limit=1000', { token: key })).json.items.map(i => i.name)).not.toContain(name);
    expect((await req('GET', '/api/v1/parts/items?inStock=может', { token: key })).status).toBe(400);
    const rows = (await req('GET', '/api/v1/parts/stores', { token: key })).json.items;
    expect(rows.map(r => r.id)).toEqual(stores.map(st => st.id));
    expect(rows[0].units).toBeGreaterThan(0);

    // Номер переживает смену
    app.rooms.close(room, 'idle');
    expect((await req('GET', '/api/v1/parts/items/28-1234-5', { token: key })).json.name).toBe(name);
  });

  it('движения склада: приход, выдача, нельзя выдать больше, чем есть, повтор не считается дважды', async () => {
    await start();
    const key = await issue(['parts:write']);
    const name = PART_FAULT.part.name;
    await req('PUT', '/api/v1/parts/stock', { token: key, body: { items: [{ store: 'AK_1', partName: name, qty: 2 }] } });
    const headers = { 'idempotency-key': 'движение-1'.replace('движение', 'move') };
    const income = await req('POST', '/api/v1/parts/stock/movements', { token: key, headers, body: { items: [{ store: 'AK_1', partName: name, delta: 3 }] } });
    expect(income.json).toEqual({ applied: 1, rejected: [], stock: [{ store: 'АК-СВ', partName: name, qty: 5 }] });
    const replay = await req('POST', '/api/v1/parts/stock/movements', { token: key, headers, body: { items: [{ store: 'AK_1', partName: name, delta: 3 }] } });
    expect(replay.headers.get('idempotency-replayed')).toBe('true');
    const qty = async () => (await req('GET', `/api/v1/parts/items/${encodeURIComponent(name)}`, { token: key })).json.stores.find(x => x.id === 'AK_1').qty;
    expect(await qty()).toBe(5);

    const r = (await req('POST', '/api/v1/parts/stock/movements', { token: key, body: { items: [
      { store: 'AK_1', partName: name, delta: -4 }, { store: 'AK_1', partName: name, delta: -2 },
      { store: 'МИМО', partName: name, delta: 1 }, { store: 'AK_1', partName: name, delta: 0 }, { store: 'AK_1', partNumber: 'нет', delta: 1 }
    ] } })).json;
    expect(r.applied).toBe(1);
    expect(r.rejected.map(x => x.error)).toEqual(['insufficient_stock', 'unknown_store', 'bad_delta', 'unknown_part']);
    expect(await qty()).toBe(1);
    expect((await req('POST', '/api/v1/parts/stock/movements', { token: key, body: { items: [] } })).status).toBe(400);
  });

  it('доставки и шаттлы: как едет деталь, кто везёт; вызов без склада ждёт поставку', async () => {
    await start();
    const key = await issue(['calls:write', 'parts:write']);
    const name = PART_FAULT.part.name;
    const { stores } = (await req('GET', '/api/v1/reference', { token: key })).json;
    await req('PUT', '/api/v1/parts/stock', { token: key, body: { items: stores.map(st => ({ store: st.id, partName: name, qty: 0 })) } });
    const c = (await req('POST', '/api/v1/calls', { token: key, body: call({ faultId: PART_FAULT.id, externalRef: 'ЗИП-1' }) })).json;
    const open = (await req('GET', '/api/v1/parts/deliveries', { token: key })).json.items;
    const d = open.find(x => x.callId === c.id);
    expect(d).toMatchObject({ part: name, delivery: 'ORDER', delivered: false, externalRef: 'ЗИП-1', stand: c.stand });
    expect(Date.parse(d.etaAt)).toBeGreaterThan(Date.now());
    expect((await req('GET', `/api/v1/parts/items/${encodeURIComponent(name)}`, { token: key })).json.waitingCalls).toContain(c.id);

    await req('PUT', '/api/v1/parts/stock', { token: key, body: { items: [{ store: stores[0].id, partName: name, qty: 1 }] } });
    const moved = (await req('GET', `/api/v1/parts/deliveries?callId=${c.id}`, { token: key })).json.items[0];
    if (moved.delivery === 'COURIER') {
      const s = (await req('GET', `/api/v1/shuttles/${moved.shuttle}`, { token: key })).json;
      expect(s.callId).toBe(c.id);
      expect(s.cargo).toMatchObject({ part: name, stand: c.stand });
      expect(s.lat).toBeGreaterThan(55);
    }
    const shuttles = (await req('GET', '/api/v1/shuttles', { token: key })).json;
    expect(shuttles.total).toBeGreaterThan(0);
    expect((await req('GET', '/api/v1/shuttles/НЕТ', { token: key })).status).toBe(404);
    expect((await req('GET', '/api/v1/parts/deliveries?state=никакое', { token: key })).status).toBe(400);
    await req('POST', `/api/v1/calls/${c.id}/cancel`, { token: key, body: {} });
    expect((await req('GET', '/api/v1/parts/deliveries', { token: key })).json.items.map(x => x.callId)).not.toContain(c.id);
    expect((await req('GET', '/api/v1/parts/deliveries?state=all', { token: key })).json.items.map(x => x.callId)).toContain(c.id);
    const summary = (await req('GET', '/api/v1/parts', { token: key })).json;
    expect(Object.keys(summary)).toEqual(['stores', 'items', 'shuttles', 'deliveries']);
  });

  it('прежние адреса работают как раньше', async () => {
    await start();
    const form = await req('GET', `/api/requests/form?room=${room}`);
    expect(form.status).toBe(200);
    expect((await req('POST', '/api/requests', { body: { room, source: 'PILOT', standId: form.json.stands[0].id, text: 'Течь масла' } })).status).toBe(200);
    expect((await req('GET', '/api/v1/нет', { token: lead })).status).toBe(404);
    expect((await req('PUT', '/api/v1/shift', { token: lead })).status).toBe(405);
    expect((await req('GET', '/api/v1/calls/%E0%A4%A', { token: lead })).status).toBe(404);
  });

  it('настройка открытого доступа и заголовок x-api-key', async () => {
    await start();
    // 1. По умолчанию открытый доступ выключен, запрос без токена даёт 401
    expect((await req('GET', '/api/v1/calls')).status).toBe(401);

    // 2. Включаем открытый доступ через /api/v1/access
    const toggle = await req('POST', '/api/v1/access', { token: lead, body: { openAccess: true } });
    expect(toggle.status).toBe(200);
    expect(toggle.json.openAccess).toBe(true);

    // 3. Запрос без токена теперь успешен
    const openRes = await req('GET', '/api/v1/calls');
    expect(openRes.status).toBe(200);
    expect(Array.isArray(openRes.json.items)).toBe(true);

    // 4. Заголовок x-api-key поддерживается наравне с Bearer
    const createdKey = (await req('POST', '/api/v1/keys', { token: lead, body: { name: 'X-Key-Test', scopes: ['read', 'calls:write'] } })).json.key;
    const xKeyRes = await fetch(`${base}/api/v1/calls`, { headers: { 'x-api-key': createdKey } });
    expect(xKeyRes.status).toBe(200);

    // 5. Выключаем открытый доступ обратно
    await req('POST', '/api/v1/access', { token: lead, body: { openAccess: false } });
    expect((await req('GET', '/api/v1/calls')).status).toBe(401);
  });

  it('перекрытия и телематика перрона (/road-blocks и /road_block): радар A-SMGCS (ASTERIX Cat 011/012), трекеры ГЛОНАСС и архитектурный байпас', async () => {
    await start();
    const token = await issue(['read', 'calls:write']);

    // 1. Изначально список пуст, статус байпаса сообщает о готовности независимых коридоров
    const initial = (await req('GET', '/api/v1/road-blocks', { token })).json;
    expect(initial.items).toEqual([]);
    expect(initial.bypassStatus.mtkRunning).toBe(true);
    expect(initial.bypassStatus.independentCorridors).toHaveLength(2);
    expect(initial.bypassStatus.architecturalBypassNote).toContain('Критичные маршруты инженеров страхуются независимыми коридорами');

    // 2. Добавление перекрытия от A-SMGCS (руление/буксировка борта у стоянки)
    const asmgcsBlock = await req('POST', '/api/v1/road-blocks', {
      token,
      body: {
        stand: '32',
        source: 'A_SMGCS',
        sourceDetail: { protocol: 'ASTERIX Cat 011/012', callsign: 'AFL210', radarTrackId: 'TOW-91' },
        durationMin: 45
      }
    });
    expect(asmgcsBlock.status).toBe(201);
    expect(asmgcsBlock.json.closure).toMatchObject({
      kind: 'STAND',
      source: 'A_SMGCS',
      reason: expect.stringContaining('A-SMGCS'),
      active: true
    });
    expect(asmgcsBlock.json.bypass.mtkRunning).toBe(true);

    // 3. Добавление перекрытия дороги через алиас /api/v1/road_block (телематика ГЛОНАСС, затор спецтехники)
    const glonassBlock = await req('POST', '/api/v1/road_block', {
      token,
      body: {
        nearStand: '32',
        source: 'GLONASS_TELEMATICS',
        for: 'VEHICLE',
        durationMin: 30
      }
    });
    expect(glonassBlock.status).toBe(201);
    expect(glonassBlock.json.closure.for).toBe('VEHICLE');
    expect(glonassBlock.json.closure.source).toBe('GLONASS_TELEMATICS');

    // 4. Проверка получения списка действующих перекрытий
    const list = (await req('GET', '/api/v1/road-blocks', { token })).json;
    expect(list.total).toBeGreaterThanOrEqual(2);
    expect(list.bypassStatus.bypassEngaged).toBe(true);

    // 5. Проверка эндпоинта телематики: GET /api/v1/road-blocks/telematics
    const telematics = (await req('GET', '/api/v1/road-blocks/telematics', { token })).json;
    expect(telematics.asmgcs.radarProtocol).toContain('ASTERIX Cat 011/012');
    expect(telematics.glonassTelematics.protocol).toContain('EGTS');
    expect(telematics.architecturalBypass.independentCorridors).toHaveLength(2);

    // 6. Приём потока телеметрии ГЛОНАСС с детекцией затора
    const telemPost = await req('POST', '/api/v1/road-blocks/telematics', {
      token,
      body: {
        source: 'GLONASS_TELEMATICS',
        nearStand: '125',
        speedKmH: 3.2,
        nominalSpeedKmH: 20.0
      }
    });
    expect(telemPost.status).toBe(200);
    expect(telemPost.json.congestionDetected).toBe(true);
    expect(telemPost.json.roadBlockCreated).not.toBeNull();

    // 7. Снятие перекрытия через DELETE /api/v1/road_block/{id}
    const delRes = await req('DELETE', `/api/v1/road_block/${glonassBlock.json.closure.id}`, { token });
    expect(delRes.status).toBe(200);
    expect(delRes.json.removed).toBe(true);
  });
});
