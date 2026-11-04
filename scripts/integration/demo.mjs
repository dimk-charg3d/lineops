#!/usr/bin/env node
/**
 * Показ интеграции: внешняя система (условные ЦУП и склад) работает с идущей сменой только через API.
 *
 *   npm run demo:integration                     новая смена открытого стенда, ключ выпускается сам
 *   BASE=http://host:8787 KEY=lops_… npm run demo:integration    идущая смена, ключ из кабинета
 *                                                (права: вызовы, ответы инженеров, заявки, сотрудники и GPS, склад ЗИП, каталог, журнал)
 *
 * Названия систем условные: настоящего подключения к ним нет, это проверка самого API.
 */
const BASE = (process.env.BASE || 'http://localhost:8787').replace(/\/$/, '');
const step = title => console.log(`\n=== ${title}`);
const show = (label, v) => console.log(`${label}: ${typeof v === 'string' ? v : JSON.stringify(v)}`);

async function req(token, method, path, body, headers = {}) {
  const res = await fetch(BASE + path, { method, headers: { authorization: `Bearer ${token}`, ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const json = await res.json().catch(() => null);
  if (!res.ok && res.status !== 422) throw new Error(`${method} ${path}: ${res.status} ${json?.error} — ${json?.message}`);
  return { status: res.status, json, headers: res.headers };
}

async function provisionKey() {
  const open = await fetch(`${BASE}/api/rooms`, { method: 'POST', body: '{}' });
  if (!open.ok) throw new Error('Стенд закрыт: выпустите ключ в кабинете начальника смены и передайте его в KEY');
  const desk = await open.json();
  const { json: lead } = await req(desk.token, 'POST', '/api/role', { role: 'SHIFT_LEAD' });
  const { json: k } = await req(lead.token, 'POST', '/api/v1/keys', { name: 'Демо: ЦУП и склад', scopes: ['calls:write', 'crew:write', 'requests:write', 'workers:write', 'parts:write', 'catalog:write', 'audit:read'] });
  return { key: k.key, own: desk.room };
}

const { key, own } = process.env.KEY ? { key: process.env.KEY, own: null } : await provisionKey();
const api = (m, p, b, h) => req(key, m, p, b, h);
const stamp = Date.now().toString(36).toUpperCase();

step('1. Кто я и что в смене');
show('Подключение', (await api('GET', '/api/v1/me')).json);
const shift = (await api('GET', '/api/v1/shift')).json;
show('Сводка', { вызовов: shift.calls.open, свободных: shift.workers.available, шаттлов: shift.shuttles.total, норматив: shift.slaMinutes });
const stands = (await api('GET', '/api/v1/stands?limit=1000')).json.items.filter(s => !s.openCallId);
const [s1, s2] = stands;

step('2. Пилот сообщает о неисправности: это заявка, инженера она не назначает');
const report = (await api('POST', '/api/v1/requests', { source: 'PILOT', stand: s1.stand, text: 'Течь гидрожидкости у основной стойки', tail: 'RA-73001', flight: 'SU1234' })).json;
show('Заявка', { id: report.id, состояние: report.state, сообщено: report.reportedAt });

step('3. Описание своими словами: система не гадает, а предлагает варианты');
const guess = await api('POST', '/api/v1/calls/preview', { stand: s1.stand, faultText: 'Течь гидрожидкости у основной стойки' });
const suggestions = guess.json.detail?.suggestions ?? [];
show('Варианты', suggestions.map(x => `${x.name} (ATA ${x.ata}, ${x.category})`));
const faultId = suggestions[0]?.id ?? (await api('GET', '/api/v1/faults?limit=1')).json.items[0].id;

step('4. Предпросмотр: кто поедет и успевает ли. Смена не меняется');
const preview = (await api('POST', '/api/v1/calls/preview', { stand: s1.stand, faultId })).json;
show('Предложение', { кто: preview.crew.map(w => w.name), мин: preview.etaMin, вНорме: preview.sla.willMeet });

step('5. Диспетчерская принимает заявку. Запрос повторён из-за обрыва связи: вызов один');
const externalRef = `ЗАЯВКА-${stamp}-1`;
const first = (await api('POST', `/api/v1/requests/${report.id}/accept`, { faultId, externalRef })).json;
const again = await api('POST', '/api/v1/calls', { stand: s1.stand, faultId, externalRef });
show('Вызов', { id: first.id, номерУНас: first.externalRef, тотЖе: first.id === again.json.id, состояние: first.state, норматив: first.sla, бригада: first.crew.map(c => `${c.name} ${c.etaMin} мин`) });
show('Поиск по своему номеру', (await api('GET', `/api/v1/calls?externalRef=${encodeURIComponent(externalRef)}`)).json.items.map(c => c.id));

step('6. Почему назначены именно они');
show('Разбор', (await api('GET', `/api/v1/calls/${first.id}/decision`)).json.audit);

step('7. Сообщение пришло 12 минут назад: норматив идёт от него, а не от запроса');
const late = await api('POST', '/api/v1/calls/preview', { stand: s2.stand, faultId, reportedAt: new Date(Date.now() - (12 * 60_000) / (shift.simulation.speed || 1)).toISOString() });
show('Предложение', { инженерЧерезМин: late.json.etaMin, осталосьОтНорматива: late.json.sla.leftMin, успевает: late.json.sla.willMeet });

step('8. Склад: детали нет. Бригада идёт к борту, работы ждут, начальник видит тревогу');
const withPart = (await api('GET', `/api/v1/faults?q=${encodeURIComponent('блок')}&limit=200`)).json.items.find(f => f.part);
const { stores } = (await api('GET', '/api/v1/reference')).json;
show('Склад', (await api('PUT', '/api/v1/parts/stock', { items: stores.map(s => ({ store: s.label, partName: withPart.part, qty: 0 })) })).json);
const waiting = (await api('POST', '/api/v1/calls', { stand: s2.stand, faultId: withPart.id, externalRef: `ЗАЯВКА-${stamp}-2` })).json;
show('Деталь', `${waiting.part.delivery}: ${waiting.part.explanation}`);
show('Тревоги', (await api('GET', '/api/v1/alerts')).json.items.filter(a => a.callId === waiting.id).map(a => `${a.severity} ${a.kind}`));

step('9. Склад сообщает о приходе детали: шаттл выезжает сам');
await api('PUT', '/api/v1/parts/stock', { items: [{ store: stores[0].label, partName: withPart.part, qty: 1 }] });
const moved = (await api('GET', `/api/v1/calls/${waiting.id}`)).json;
show('Деталь', `${moved.part.delivery}: ${moved.part.explanation}`);

step('10. Трекер присылает точку по табельному номеру');
const free = (await api('GET', '/api/v1/workers?limit=1000')).json.items.find(w => w.state === 'AVAILABLE');
await api('PATCH', `/api/v1/workers/${free.id}`, { employeeNumber: `T-${stamp}` });
show('Точки', (await api('POST', '/api/v1/workers/positions', { positions: [{ worker: `T-${stamp}`, lat: free.position.lat, lon: free.position.lon, accuracyM: 8, at: new Date().toISOString() }, { worker: 'НЕТ-ТАКОГО', x: 1, y: 1 }] })).json);

step('11. Кадровая система принимает инженера: повтор не создаёт второго, ответы идут с его планшета');
const baseId = stores.length ? (await api('GET', '/api/v1/reference')).json.bases[0].id : null;
const number = `10${Date.now() % 100000}`;
const form = { lastName: 'Петров', firstName: 'Иван', employeeNumber: number, category: 'B1', baseId, respondsViaApi: true };
const hired = await api('POST', '/api/v1/workers', form);
const rehired = await api('POST', '/api/v1/workers', form);
show('Сотрудник', { имя: hired.json.name, табельный: hired.json.employeeNumber, состояние: hired.json.state, повторТотЖе: rehired.json.id === hired.json.id });

step('12. Планшет инженера: все отвечают сами, вызов ждёт принятия. Инженер принимает, после осмотра объявляет AOG');
for (const w of (await api('GET', '/api/v1/workers?state=AVAILABLE&limit=1000')).json.items) await api('PATCH', `/api/v1/workers/${w.id}`, { respondsViaApi: true });
const s3 = stands.find(s => s !== s1 && s !== s2) ?? s1;
const tablet = (await api('POST', '/api/v1/calls', { stand: s3.stand, faultId, externalRef: `ЗАЯВКА-${stamp}-3` })).json;
const engineer = tablet.crew[0];
show('Вызов', { состояние: tablet.state, инженер: engineer.name, ответ: engineer.response });
const accepted = (await api('POST', `/api/v1/calls/${tablet.id}/crew/${engineer.workerId}/accept`, {})).json;
show('Принял', { состояние: accepted.state, ответ: accepted.crew[0].response });
show('Осмотр', { приоритет: (await api('POST', `/api/v1/calls/${tablet.id}/crew/${engineer.workerId}/aog`, { aog: true })).json.priority });

step('13. Система ТОиР загружает свой каталог: плохая строка не мешает остальным');
const imported = (await api('POST', '/api/v1/faults/import', { items: [
  { id: `AFL-${stamp}-1`, name: `Отказ насоса гидросистемы ${stamp}`, ata: '29', category: 'B1', workSec: 1200, requiredCrew: [{ category: 'B1', count: 2 }] },
  { id: `AFL-${stamp}-2`, name: `Течь в кондиционировании ${stamp}`, ata: 'нет', category: 'B2' }
] })).json;
show('Каталог', imported);

step('14. Регламент и журнал: всё, что сделал ключ, записано под его именем');
show('Регламент', { норматив: (await api('GET', '/api/v1/regulation')).json.values.slaMinutes });
const journal = (await api('GET', '/api/v1/shift/journal?kinds=command&limit=3')).json;
for (const r of journal.items) console.log(`${r.at.slice(11, 19)}  ${r.actor}  ${r.text}`);

step('15. Детали: каталожный номер, выдача со склада, куда едет деталь');
await api('PATCH', `/api/v1/parts/items/${encodeURIComponent(withPart.part)}`, { partNumber: `PN-${stamp}` });
const income = (await api('POST', '/api/v1/parts/stock/movements', { items: [{ store: stores[0].label, partNumber: `PN-${stamp}`, delta: 5 }, { store: stores[0].label, partNumber: `PN-${stamp}`, delta: -100 }] })).json;
show('Движения', income);
show('Доставки', (await api('GET', '/api/v1/parts/deliveries')).json.items.map(d => `${d.part} → ${d.stand}: ${d.delivery}, ${d.etaMin} мин`));

step('16. Машины и аномалии: что свободно и что идёт не так');
show('Спецтехника', (await api('GET', '/api/v1/vehicles/availability')).json.items.slice(0, 4).map(v => `${v.label}: ${v.free} из ${v.total}`));
show('Аномалии', (await api('GET', '/api/v1/anomalies')).json.items.slice(0, 3).map(a => `${a.severity} ${a.kind}: ${a.title}`));

step('17. Лента: система за корпоративной сетью ждёт события сама (длинный опрос)');
await new Promise(r => setTimeout(r, 1200));
const { items, nextCursor } = (await api('GET', '/api/v1/events?limit=500')).json;
for (const e of items.slice(-10)) console.log(`${e.at.slice(11, 19)}  ${e.type.padEnd(22)} ${e.data.externalRef ?? ''} ${e.data.stand ?? ''} ${e.data.delivery ?? ''}`);
show('Курсор для следующего запроса', nextCursor);
console.log(own ? `\nГотово. Демо создало свою смену ${own}: чтобы видеть всё на экране, выпустите ключ в кабинете и запустите с KEY=…` : '\nГотово: вызовы и шаттлы уже на пульте и в кабинете начальника смены.');
