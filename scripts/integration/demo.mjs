#!/usr/bin/env node
/**
 * Показ интеграции: внешняя система (условный ЦУП и склад) работает с идущей сменой только через API.
 * Сервер не трогает: всё видно на пульте и в кабинете начальника смены.
 *
 *   npm run server
 *   node scripts/integration/demo.mjs                      новая смена открытого стенда, ключ выпускается сам
 *   BASE=http://host:8787 KEY=lops_… node scripts/integration/demo.mjs    идущая смена, ключ из кабинета
 *                                                          (права: calls:write, requests:write, workers:write, parts:write)
 *
 * Названия систем условные: настоящего подключения к ним нет, это проверка самого API.
 */
const BASE = (process.env.BASE || 'http://localhost:8787').replace(/\/$/, '');
const step = (title) => console.log(`\n=== ${title}`);
const show = (label, v) => console.log(`${label}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);

async function req(token, method, path, body, headers = {}) {
  const res = await fetch(BASE + path, { method, headers: { authorization: `Bearer ${token}`, ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const json = await res.json().catch(() => null);
  if (!res.ok && res.status !== 422) throw new Error(`${method} ${path}: ${res.status} ${json?.error} — ${json?.message}`);
  return { status: res.status, json };
}

async function provisionKey() {
  const open = await fetch(`${BASE}/api/rooms`, { method: 'POST', body: '{}' });
  if (!open.ok) throw new Error('Стенд закрыт: выпустите ключ в кабинете начальника смены и передайте его в KEY');
  const desk = await open.json();
  const { json: lead } = await req(desk.token, 'POST', '/api/role', { role: 'SHIFT_LEAD' });
  const { json: k } = await req(lead.token, 'POST', '/api/v1/keys', { name: 'Демо: ЦУП и склад', scopes: ['calls:write', 'requests:write', 'workers:write', 'parts:write'] });
  return { key: k.key, room: desk.room };
}

const { key, room } = process.env.KEY ? { key: process.env.KEY, room: null } : await provisionKey();
if (room) show('Смена', room);
const api = (m, p, b, h) => req(key, m, p, b, h);

step('1. Что сейчас в смене');
const shift = (await api('GET', '/api/v1/shift')).json;
show('Сводка', { вызовов: shift.calls.open, свободных: shift.workers.free, шаттлов: shift.shuttles.total, норматив: shift.slaMinutes });
const open = new Set((await api('GET', '/api/v1/calls')).json.calls.map(c => c.stand.id));
const stands = (await api('GET', '/api/v1/stands')).json.stands.filter(s => !open.has(s.id));
const [s1, s2, s3] = stands;

step('2. Пилот сообщает о неисправности: это заявка, инженера она не назначает');
const report = (await api('POST', '/api/v1/requests', { source: 'PILOT', standId: s1.id, text: 'Течь гидрожидкости у основной стойки', tailNumber: 'RA-73001' })).json;
show('Заявка', (await api('GET', `/api/v1/requests/${report.id}`)).json);

step('3. Описание своими словами: система не гадает, а предлагает варианты');
const guess = await api('POST', '/api/v1/calls/preview', { standId: s1.id, text: 'Течь гидрожидкости у основной стойки' });
const suggestions = guess.json.detail?.suggestions ?? [];
show('Варианты', suggestions.map(x => `${x.name} (ATA ${x.ata}, ${x.category})`));
const faultId = suggestions[0]?.id ?? (await api('GET', '/api/v1/faults?limit=1')).json.faults[0].id;

step('4. Предпросмотр: кто поедет и успевает ли. Смена не меняется');
const preview = (await api('POST', '/api/v1/calls/preview', { standId: s1.id, faultId })).json;
show('Предложение', { кто: preview.wouldAssign.map(w => w.name), мин: preview.etaMin, вНорме: preview.withinSla });

step('5. Вызов по заявке. Запрос ушёл дважды из-за обрыва связи: вызов один');
const idem = { 'idempotency-key': `demo-${Date.now()}` };
const body = { standId: s1.id, faultId, requestId: report.id, externalRef: 'ЗАЯВКА-0001', tailNumber: 'RA-73001' };
const first = (await api('POST', '/api/v1/calls', body, idem)).json;
const again = (await api('POST', '/api/v1/calls', body, idem)).json;
show('Вызов', { id: first.id, тотЖе: first.id === again.id, статус: first.status, бригада: first.crew.map(c => `${c.name} ${c.etaMin} мин`) });

step('6. Почему назначены именно они');
const why = (await api('GET', `/api/v1/calls/${first.id}/decision`)).json;
show('Разбор', why.audit ?? why);

step('7. Склад: детали нет. Бригада идёт к борту, работы ждут, начальник видит тревогу');
const withPart = (await api('GET', `/api/v1/faults?q=${encodeURIComponent('блок')}&limit=100`)).json.faults.find(f => f.part);
const noStock = ['AK_4', 'AK_1'].map(storeId => ({ storeId, partName: withPart.part, qty: 0 }));
await api('PUT', '/api/v1/parts/stock', { items: noStock });
const waiting = (await api('POST', '/api/v1/calls', { standId: s2.id, faultId: withPart.id, externalRef: 'ЗАЯВКА-0002' })).json;
show('План детали', `${waiting.part.mode}: ${waiting.part.explanation}`);
show('Тревоги', (await api('GET', '/api/v1/alerts')).json.alerts.filter(a => a.callId === waiting.id));

step('8. Склад сообщает о приходе детали: шаттл выезжает сам');
await api('PUT', '/api/v1/parts/stock', { items: [{ storeId: 'AK_4', partName: withPart.part, qty: 1 }] });
const moved = (await api('GET', `/api/v1/calls/${waiting.id}`)).json;
show('План детали', `${moved.part.mode}: ${moved.part.explanation}`);

step('9. Трекер присылает точку сотрудника');
const free = (await api('GET', '/api/v1/workers')).json.workers.find(w => !w.currentCallId && !w.offShift);
show('Точки', (await api('POST', '/api/v1/workers/positions', { positions: [{ workerId: free.id, lat: 55.9726, lon: 37.4146, accuracyM: 8 }, { workerId: 'НЕТ-ТАКОГО', x: 1, y: 1 }] })).json);

step('10. Лента событий: всё это внешняя система может читать или получать вебхуком');
await new Promise(r => setTimeout(r, 1500));
const { events } = (await api('GET', '/api/v1/events?limit=500')).json;
for (const e of events.slice(-14)) console.log(`${e.at.slice(11, 19)}  ${e.type.padEnd(22)} ${e.data.standLabel ?? ''} ${e.data.mode ?? ''}`);
console.log(room ? `\nГотово. Демо создало свою смену ${room}: чтобы видеть всё на экране, выпустите ключ в кабинете и запустите с KEY=…` : '\nГотово: вызовы и шаттлы уже на пульте и в кабинете начальника смены.');
