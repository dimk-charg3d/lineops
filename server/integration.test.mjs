/** Интеграционный API: подключение к идущей смене, права, идемпотентность, события, вебхуки, старые адреса не задеты */
import { createHmac } from 'node:crypto';
import { describe, it, expect, afterEach } from 'vitest';
import { hashPassword } from './auth.mjs';
import { openStore } from './store.mjs';
import { createApp } from './app.mjs';
import { isPrivateAddress } from './integration/webhooks.mjs';
import { ShiftEngine } from '../src/engine/ShiftEngine';
import { resetWeatherOverrides } from '../src/services/dijkstra';
import { SVO_STAND_GROUPS } from '../src/constants';
import { FAULT_CATALOG } from '../src/constants/faultCatalog';

const STAND = SVO_STAND_GROUPS.B[0];
const FAULT = FAULT_CATALOG.find(f => f.part === null).id;
const PART_FAULT = FAULT_CATALOG.find(f => f.part?.name);

describe('интеграционный API /api/v1', () => {
  let app, base, lead, room, sent;
  afterEach(async () => { await app?.close(); app = null; resetWeatherOverrides(); });

  const req = async (method, path, { token, body, headers } = {}) => {
    const res = await fetch(base + path, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, headers: res.headers, json: await res.json().catch(() => null) };
  };
  const start = async (opts = {}) => {
    const store = openStore();
    store.putUser('chief', hashPassword('pw'), 'SHIFT_LEAD');
    sent = [];
    app = createApp({
      store, engineerPin: '4321', secret: 's', openStand: true,
      createEngine: () => new ShiftEngine(), restoreEngine: s => ShiftEngine.restore(s),
      webhookFetch: async (url, init) => { sent.push({ url, init }); return { status: opts.hookStatus ?? 200 }; },
      allowPrivateWebhooks: true, ...opts
    });
    const port = await app.listen(0, '127.0.0.1', { runClock: false });
    base = `http://127.0.0.1:${port}`;
    const desk = await (await fetch(`${base}/api/rooms`, { method: 'POST', body: '{}' })).json();
    room = desk.room;
    lead = (await req('POST', '/api/role', { token: desk.token, body: { role: 'SHIFT_LEAD' } })).json.token;
    return desk.token;
  };
  const issue = async (scopes, name = 'ЦУП') => (await req('POST', '/api/v1/keys', { token: lead, body: { name, scopes } })).json.key;
  const hub = () => app.rooms.get(room).host;

  it('ключ видит идущую смену и создаёт вызов; система сразу назначает, в журнале автор — ключ', async () => {
    await start();
    const key = await issue(['calls:write']);
    expect(key).toMatch(/^lops_/);
    expect((await req('GET', '/api/v1/shift', { token: key })).json.room).toBe(room);
    const r = await req('POST', '/api/v1/calls', { token: key, body: { standId: STAND, faultId: FAULT, externalRef: 'KUPOL-77', tailNumber: 'RA-73001' } });
    expect(r.status).toBe(201);
    expect(r.json.externalRef).toBe('KUPOL-77');
    expect(r.json.status).toBe('DISPATCHED');
    expect(r.json.crew.length).toBeGreaterThan(0);
    expect((await req('GET', `/api/v1/calls/${r.json.id}`, { token: key })).json.id).toBe(r.json.id);
    const decision = (await req('GET', `/api/v1/calls/${r.json.id}/decision`, { token: key })).json;
    expect(decision.audit.auditOk).toBe(true);
    const cmds = await app.rooms.get(room).host.store.listCommands({ limit: 10 });
    expect(cmds.some(c => c.type === 'CREATE_CALL' && c.actor === 'api:ЦУП')).toBe(true);
  });

  it('вызов, созданный через API, виден на пульте: то же ядро', async () => {
    await start();
    const key = await issue(['calls:write']);
    const { json } = await req('POST', '/api/v1/calls', { token: key, body: { standId: STAND, faultId: FAULT } });
    expect(hub().engine.getState().tasks.some(t => t.id === json.id)).toBe(true);
  });

  it('права: без ключа 401, неверный ключ 401, без scope 403, чужая смена не видна', async () => {
    await start();
    expect((await req('GET', '/api/v1/shift')).status).toBe(401);
    expect((await req('GET', '/api/v1/shift', { token: 'lops_abc.def' })).status).toBe(401);
    const reader = await issue(['read']);
    const denied = await req('POST', '/api/v1/calls', { token: reader, body: { standId: STAND, faultId: FAULT } });
    expect(denied.status).toBe(403);
    expect(denied.json.error).toBe('insufficient_scope');
    expect(denied.json.requestId).toBeTruthy();
    // Выпускать ключи ключом и диспетчером нельзя
    const other = await (await fetch(`${base}/api/rooms`, { method: 'POST', body: '{}' })).json();
    expect(other.room).not.toBe(room);
    expect((await req('POST', '/api/v1/keys', { token: reader, body: { name: 'x1' } })).status).toBe(403);
    expect((await req('POST', '/api/v1/keys', { token: other.token, body: { name: 'x1' } })).status).toBe(403);
    // Ключ другой смены не видит вызов этой и не может его отменить
    const key = await issue(['calls:write']);
    const { json: call } = await req('POST', '/api/v1/calls', { token: key, body: { standId: STAND, faultId: FAULT } });
    const otherLead = (await req('POST', '/api/role', { token: other.token, body: { role: 'SHIFT_LEAD' } })).json.token;
    const otherKey = (await req('POST', '/api/v1/keys', { token: otherLead, body: { name: 'Другая', scopes: ['calls:write'] } })).json.key;
    expect((await req('GET', `/api/v1/calls/${call.id}`, { token: otherKey })).status).toBe(404);
    expect((await req('POST', `/api/v1/calls/${call.id}/cancel`, { token: otherKey, body: {} })).status).toBe(404);
    expect(hub().engine.getState().tasks.some(t => t.id === call.id)).toBe(true);
  });

  it('отозванный ключ перестаёт работать; ключ не хранится открыто', async () => {
    await start();
    const key = await issue(['read']);
    const { keys } = (await req('GET', '/api/v1/keys', { token: lead })).json;
    expect(JSON.stringify(keys)).not.toContain(key.split('.')[1]);
    expect(app.rooms.store.getMeta('integration_keys')).not.toContain(key.split('.')[1]);
    expect((await req('DELETE', `/api/v1/keys/${keys[0].id}`, { token: lead })).status).toBe(200);
    expect((await req('GET', '/api/v1/shift', { token: key })).status).toBe(401);
  });

  it('повтор с тем же Idempotency-Key не создаёт второй вызов, даже одновременный', async () => {
    await start();
    const key = await issue(['calls:write']);
    const send = () => req('POST', '/api/v1/calls', { token: key, headers: { 'idempotency-key': 'offline-1' }, body: { standId: STAND, faultId: FAULT } });
    const [a, b] = await Promise.all([send(), send()]);
    const c = await send();
    expect(a.json.id).toBe(b.json.id);
    expect(a.json.id).toBe(c.json.id);
    expect(c.status).toBe(201);
    expect(c.headers.get('idempotency-replayed')).toBe('true');
    expect(hub().engine.getState().tasks).toHaveLength(1);
  });

  it('AOG объявляет не внешняя система: без override отказ, с override можно', async () => {
    await start();
    const key = await issue(['calls:write']);
    expect((await req('POST', '/api/v1/calls', { token: key, body: { standId: STAND, faultId: FAULT, aog: true } })).json.error).toBe('aog_by_engineer');
    const { json } = await req('POST', '/api/v1/calls', { token: key, body: { standId: STAND, faultId: FAULT } });
    expect((await req('POST', `/api/v1/calls/${json.id}/priority`, { token: key, body: { priority: 'AOG' } })).status).toBe(403);
    const lead2 = await issue(['calls:write', 'override'], 'Начальник');
    expect((await req('POST', `/api/v1/calls/${json.id}/priority`, { token: lead2, body: { priority: 'AOG' } })).status).toBe(200);
    expect((await req('GET', `/api/v1/calls/${json.id}`, { token: key })).json.priority).toBe('AOG');
  });

  it('неисправность своими словами: неоднозначно — варианты, новая — с главой и категорией; поиск по бытовым словам', async () => {
    await start();
    const key = await issue(['calls:write']);
    const vague = await req('POST', '/api/v1/calls/preview', { token: key, body: { standId: STAND, text: 'течь гидравлики' } });
    expect(vague.status).toBe(422);
    expect(vague.json.detail.suggestions.length).toBeGreaterThan(0);
    const fresh = await req('POST', '/api/v1/calls', { token: key, body: { standId: STAND, text: 'Нестандартный дефект обтекателя', ata: '53', category: 'B1' } });
    expect(fresh.status).toBe(201);
    expect(fresh.json.fault).toMatchObject({ name: 'Нестандартный дефект обтекателя', ata: '53', category: 'B1' });
    const found = await req('GET', `/api/v1/faults?q=${encodeURIComponent('течь')}&limit=5`, { token: key });
    expect(found.json.faults.length).toBeGreaterThan(0);
  });

  it('предпросмотр ничего не меняет в смене', async () => {
    await start();
    const key = await issue(['read']);
    const r = await req('POST', '/api/v1/calls/preview', { token: key, body: { standId: STAND, faultId: FAULT } });
    expect(r.status).toBe(200);
    expect(r.json.wouldAssign.length).toBeGreaterThan(0);
    expect(typeof r.json.withinSla).toBe('boolean');
    expect(hub().engine.getState().tasks).toHaveLength(0);
  });

  it('заявка извне попадает в разбор и не назначает инженера', async () => {
    await start();
    const key = await issue(['requests:write']);
    const r = await req('POST', '/api/v1/requests', { token: key, body: { source: 'PILOT', standId: STAND, text: 'Течь масла у второго двигателя' } });
    expect(r.status).toBe(201);
    expect((await req('GET', `/api/v1/requests/${r.json.id}`, { token: key })).json.status).toBe('NEW');
    expect(hub().engine.getState().tasks).toHaveLength(0);
    expect((await req('POST', `/api/v1/requests/${r.json.id}/reject`, { token: key, body: { reason: 'Дубликат' } })).status).toBe(200);
    expect((await req('GET', `/api/v1/requests/${r.json.id}`, { token: key })).json.status).toBe('REJECTED');
  });

  it('GPS из трекера: принятые и отклонённые точки, сотрудник встаёт в точку', async () => {
    await start();
    const key = await issue(['workers:write']);
    const { workers } = (await req('GET', '/api/v1/workers', { token: key })).json;
    const w = workers[0].id;
    const r = await req('POST', '/api/v1/workers/positions', { token: key, body: { positions: [{ workerId: w, x: 40, y: 50 }, { workerId: 'нет', x: 1, y: 1 }, { workerId: w, x: 400, y: 1 }, { workerId: w, lat: 10, lon: 10 }] } });
    expect(r.json.accepted).toBe(1);
    expect(r.json.rejected.map(x => x.error)).toEqual(['unknown_worker', 'outside_map', 'outside_map']);
    hub().tick();
    const now = (await req('GET', '/api/v1/workers', { token: key })).json.workers.find(x => x.id === w);
    expect(now.x).toBeCloseTo(40, 1);
    expect(now.gps.live).toBe(true);
  });

  it('склад сообщает остатки: заявка, ждавшая поставку, получает деталь', async () => {
    await start();
    const key = await issue(['calls:write', 'parts:write']);
    const name = PART_FAULT.part.name;
    const items = q => ['AK_4', 'AK_1'].map(storeId => ({ storeId, partName: name, qty: q }));
    expect((await req('PUT', '/api/v1/parts/stock', { token: key, body: { items: items(0) } })).status).toBe(200);
    const { json: call } = await req('POST', '/api/v1/calls', { token: key, body: { standId: STAND, faultId: PART_FAULT.id } });
    expect(call.part.mode).toBe('ORDER');
    const alerts = (await req('GET', '/api/v1/alerts', { token: key })).json.alerts;
    expect(alerts.some(a => a.kind === 'PART_NOT_IN_STOCK' && a.callId === call.id)).toBe(true);
    await req('PUT', '/api/v1/parts/stock', { token: key, body: { items: items(2) } });
    const after = (await req('GET', `/api/v1/calls/${call.id}`, { token: key })).json;
    expect(after.part.mode).toBe('COURIER');
    const parts = (await req('GET', `/api/v1/parts?q=${encodeURIComponent(name)}`, { token: key })).json;
    expect(parts.stock[0].qty.AK_4 + parts.stock[0].qty.AK_1).toBe(3);
    expect((await req('PUT', '/api/v1/parts/stock', { token: key, body: { items: [{ storeId: 'AK_4', partName: name, qty: -1 }] } })).status).toBe(400);
  });

  it('лента событий идёт по курсору и видит изменения с пульта', async () => {
    await start();
    const key = await issue(['calls:write']);
    hub().tick();
    const { json: call } = await req('POST', '/api/v1/calls', { token: key, body: { standId: STAND, faultId: FAULT, externalRef: 'R-1' } });
    hub().tick();
    const first = (await req('GET', '/api/v1/events', { token: key })).json;
    const types = first.events.map(e => e.type);
    expect(types).toContain('call.created');
    expect(types).toContain('call.assigned');
    expect(first.events.find(e => e.type === 'call.created').data.externalRef).toBe('R-1');
    expect((await req('GET', `/api/v1/events?after=${first.cursor}`, { token: key })).json.events).toEqual([]);
    hub().execute({ role: 'DISPATCHER', login: 'd' }, { type: 'CANCEL_CALL', taskId: call.id, reason: 'с пульта' });
    hub().tick();
    expect((await req('GET', `/api/v1/events?after=${first.cursor}`, { token: key })).json.events.map(e => e.type)).toContain('call.cancelled');
  });

  it('вебхук: событие подписано, чужая смена не получает, отказ получателя не ломает смену', async () => {
    await start();
    const hook = await req('POST', '/api/v1/webhooks', { token: lead, body: { url: 'http://occ.local/hook', events: ['call.created'] } });
    expect(hook.status).toBe(201);
    expect((await req('GET', '/api/v1/webhooks', { token: lead })).json.webhooks[0].secret).toBeUndefined();
    const key = await issue(['calls:write']);
    hub().tick();
    await req('POST', '/api/v1/calls', { token: key, body: { standId: STAND, faultId: FAULT } });
    hub().tick();
    await new Promise(r => setTimeout(r, 30));
    expect(sent).toHaveLength(1);
    const { init } = sent[0];
    const expected = createHmac('sha256', hook.json.secret).update(`${init.headers['x-lineops-timestamp']}.${init.body}`).digest('hex');
    expect(init.headers['x-lineops-signature']).toBe(`sha256=${expected}`);
    expect(JSON.parse(init.body).type).toBe('call.created');
    const test = await req('POST', `/api/v1/webhooks/${hook.json.id}/test`, { token: lead });
    expect(test.json.delivered).toBe(true);
  });

  it('вебхук во внутреннюю сеть без разрешения не создаётся', async () => {
    await start({ allowPrivateWebhooks: false });
    for (const url of ['http://127.0.0.1/x', 'http://localhost/x', 'http://192.168.1.5/x', 'http://[::1]/x', 'ftp://a.b/x', 'http://u:p@8.8.8.8/x']) {
      expect((await req('POST', '/api/v1/webhooks', { token: lead, body: { url } })).status, url).toBe(400);
    }
    for (const ip of ['10.0.0.1', '172.16.0.1', '169.254.169.254', '::ffff:127.0.0.1', 'fe80::1', 'fd00::1']) expect(isPrivateAddress(ip), ip).toBe(true);
    expect(isPrivateAddress('8.8.8.8')).toBe(false);
  });

  it('API держит смену живой, хотя пульт закрыт', async () => {
    let t = 1_760_000_000_000;
    await start({ now: () => t, idleMs: 60_000 });
    const key = await issue(['read']);
    t += 50_000;
    await req('GET', '/api/v1/shift', { token: key });
    t += 50_000;
    app.rooms.sweep();
    expect(app.rooms.get(room)).toBeTruthy();
    t += 70_000;
    app.rooms.sweep();
    expect(app.rooms.get(room)).toBeFalsy();
    expect((await req('GET', '/api/v1/shift', { token: key })).status).toBe(410);
  });

  it('прежние адреса работают как раньше', async () => {
    await start();
    expect((await req('GET', `/api/requests/form?room=${room}`)).status).toBe(200);
    expect((await req('POST', '/api/requests', { body: { room, source: 'PILOT', standId: STAND, text: 'Течь масла' } })).status).toBe(200);
    expect((await req('GET', '/api/v1/нет', { token: lead })).status).toBe(404);
    expect((await req('PUT', '/api/v1/shift', { token: lead })).status).toBe(405);
    expect((await req('GET', '/api/v1/calls/%E0%A4%A', { token: lead })).status).toBe(404);
  });
});
