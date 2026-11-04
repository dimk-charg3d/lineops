/** Описание /api/v1 для общей спецификации (server/openapi.mjs); тест сверяет его с таблицей маршрутов */
const ref = name => ({ $ref: `#/components/schemas/${name}` });
const key = [{ bearer: [] }];
const ok = (schema, description = 'OK') => ({ description, content: { 'application/json': { schema } } });
const fail = (description, codes) => ({ description: `${description}. Коды: ${codes.join(', ')}`, content: { 'application/json': { schema: ref('Error') } } });
const E401 = fail('Нет ключа или токена, либо они неверны', ['unauthorized']);
const E403 = fail('Не хватает прав', ['insufficient_scope', 'shift_lead_only']);
const E410 = fail('Смена закрыта', ['room_closed']);
const E429 = fail('Больше 600 запросов в минуту на ключ', ['too_many_requests']);
const common = { 401: E401, 403: E403, 410: E410, 429: E429 };
const idParam = { name: 'id', in: 'path', required: true, schema: { type: 'string' } };
const idemHeader = { name: 'Idempotency-Key', in: 'header', schema: { type: 'string' }, description: 'Повтор запроса с тем же ключом в течение суток возвращает первый ответ. Нужен при слабой связи.' };
const body = (schema, required = true) => ({ required, content: { 'application/json': { schema } } });
const obj = (properties, required) => ({ type: 'object', ...(required ? { required } : {}), properties });
const str = { type: 'string' };
const okFlag = obj({ ok: { type: 'boolean' } });
const op = (tag, summary, extra = {}, responses = {}) => ({ tags: [tag], summary, security: key, ...extra, responses: { 200: ok({ type: 'object' }), ...common, ...responses } });

const CALLS = 'API: вызовы', PEOPLE = 'API: люди и борта', PARTS = 'API: ЗИП', EVENTS = 'API: события', ACCESS = 'API: доступ';

export const integrationTags = [
  { name: CALLS, description: 'Заявки, вызовы и логика назначения для ЦУП и системы ТОиР' },
  { name: PEOPLE, description: 'Сотрудники, GPS из внешних трекеров, стоянки, каталог неисправностей' },
  { name: PARTS, description: 'Остатки складов и шаттлы: для складской системы' },
  { name: EVENTS, description: 'Что произошло в смене: лента, вебхуки, тревоги' },
  { name: ACCESS, description: 'Ключи доступа внешних систем' }
];

export const INTEGRATION_INTRO = [
  '**Интеграция (`/api/v1`).** Внешняя система подключается к идущей смене по ключу: начальник смены выпускает его в кабинете (раздел «Интеграции») или `POST /api/v1/keys`. Ключ передаётся как `Authorization: Bearer lops_…`, подойдёт и токен диспетчерской. Все изменения проходят те же проверки и журнал, что и действия с пульта; в журнале автор — `api:<имя ключа>`.',
  '',
  '**Права ключа:** `read`, `calls:write`, `requests:write`, `workers:write`, `parts:write`, `webhooks`, `override`. `override` — решения начальника смены: ручное назначение и AOG. По регламенту AOG объявляет инженер после осмотра, поэтому внешней системе это недоступно без отдельного права.',
  '',
  '**Живая смена.** Пока интеграция обращается к API, смена не закрывается по простою. Старые адреса и WebSocket работают как раньше.'
].join('\n');

export const integrationSchemas = {
  ApiCall: obj({
    id: str, externalRef: str, requestId: str, status: { type: 'string', enum: ['QUEUED', 'DISPATCHED', 'WORKING', 'COMPLETED'] }, priority: { type: 'string', enum: ['AOG', 'URGENT', 'ROUTINE'] },
    stand: obj({ id: str, label: str }), aircraft: obj({ type: str, tail: str }), fault: obj({ id: str, name: str, ata: str, category: str }),
    requiredCrew: { type: 'array', items: { type: 'object' } },
    crew: { type: 'array', items: obj({ workerId: str, name: str, category: str, etaMin: { type: 'number' }, distanceM: { type: 'number' }, transport: str }) },
    sla: obj({ limitMin: { type: 'number' }, leftMin: { type: 'number', nullable: true }, met: { type: 'boolean', nullable: true }, risk: { type: 'object', nullable: true } }),
    part: obj({ name: str, mode: { type: 'string', nullable: true, enum: ['VIA_STORE', 'COURIER', 'QUEUED', 'ORDER', 'NONE', null] }, storeId: str, etaMin: { type: 'number' }, readyEtaMin: { type: 'number' }, delivered: { type: 'boolean' }, explanation: str }),
    waitingReason: str, createdAtSimSec: { type: 'number', nullable: true }
  }),
  ApiCallInput: obj({
    standId: { type: 'string', description: 'Или standLabel — номер стоянки' }, standLabel: str,
    faultId: { type: 'string', description: 'Позиция каталога: GET /api/v1/faults' },
    text: { type: 'string', description: 'Неисправность своими словами. Если каталог не определил её однозначно, ответ 422 с вариантами suggestions; новую неисправность описывают вместе с ata и category' },
    ata: { type: 'string', example: '29' }, category: { type: 'string', enum: ['A', 'B1', 'B2'] },
    tailNumber: { type: 'string', example: 'RA-73001' }, aircraftType: str, needPart: { type: 'boolean' }, partName: str,
    externalRef: { type: 'string', description: 'Номер заявки во внешней системе, возвращается в вызове и событиях' },
    requestId: { type: 'string', description: 'Заявка, по которой создан вызов' }
  }),
  ApiEvent: obj({ id: { type: 'integer', description: 'Растёт; передаётся как after' }, type: str, at: { type: 'string', format: 'date-time' }, simSec: { type: 'number' }, data: { type: 'object' } })
};

const writeCall = { 400: fail('Неверные данные', ['unknown_stand', 'aog_by_engineer', 'bad_task', 'bad_idempotency_key']), 422: fail('Неисправность не определена', ['fault_required', 'fault_unresolved', 'unknown_fault']) };
const callAction = { 404: fail('Нет вызова', ['unknown_task']) };

export const integrationPaths = {
  '/api/v1/shift': { get: op(CALLS, 'Сводка смены: вызовы, люди, шаттлы, норматив') },
  '/api/v1/calls': {
    get: op(CALLS, 'Вызовы смены', { parameters: [{ name: 'status', in: 'query', schema: { type: 'string', enum: ['open', 'all', 'QUEUED', 'DISPATCHED', 'WORKING', 'COMPLETED'], default: 'open' } }, { name: 'limit', in: 'query', schema: { type: 'integer', default: 200 } }] }, { 200: ok(obj({ calls: { type: 'array', items: ref('ApiCall') } })), 400: fail('Неверный параметр', ['bad_query']) }),
    post: op(CALLS, 'Создать вызов: система сразу подбирает бригаду', { parameters: [idemHeader], requestBody: body(ref('ApiCallInput')) }, { 200: undefined, 201: ok(ref('ApiCall'), 'Вызов создан'), ...writeCall })
  },
  '/api/v1/calls/preview': { post: op(CALLS, 'Что будет, если создать вызов: кто, за сколько, успевает ли, как приедет деталь. Смена не меняется', { requestBody: body(ref('ApiCallInput')) }, writeCall) },
  '/api/v1/calls/{id}': { get: op(CALLS, 'Вызов: бригада, норматив, деталь', { parameters: [idParam] }, { 200: ok(ref('ApiCall')), ...callAction }) },
  '/api/v1/calls/{id}/decision': { get: op(CALLS, 'Почему назначены именно они: аудит назначения, кто доступен сейчас, решение по детали', { parameters: [idParam] }, callAction) },
  '/api/v1/calls/{id}/cancel': { post: op(CALLS, 'Отменить вызов', { parameters: [idParam, idemHeader], requestBody: body(obj({ reason: str }), false) }, { 200: ok(okFlag), ...callAction }) },
  '/api/v1/calls/{id}/priority': { post: op(CALLS, 'Сменить приоритет; AOG — только с правом override', { parameters: [idParam, idemHeader], requestBody: body(obj({ priority: { type: 'string', enum: ['AOG', 'URGENT', 'ROUTINE'] } }, ['priority'])) }, { 200: ok(okFlag), ...callAction }) },
  '/api/v1/calls/{id}/assign': { post: op(CALLS, 'Назначить вручную (право override), с причиной', { parameters: [idParam, idemHeader], requestBody: body(obj({ workerId: str, reason: str }, ['workerId', 'reason'])) }, { 200: ok(okFlag), 400: fail('Неверные данные', ['bad_assignment']), ...callAction }) },
  '/api/v1/requests': {
    get: op(CALLS, 'Заявки извне и их разбор'),
    post: op(CALLS, 'Заявка от пилота, экипажа или ЦУП: попадает в разбор диспетчерской, инженера сама не назначает', { parameters: [idemHeader], requestBody: body(obj({ source: { type: 'string', enum: ['PILOT', 'CABIN_CREW', 'GROUND_STAFF', 'OCC'] }, standId: str, text: str, reporter: str, tailNumber: str, flight: str }, ['source', 'standId', 'text'])) }, { 200: undefined, 201: ok(obj({ id: str }), 'Заявка принята'), 400: fail('Неверные данные', ['bad_text', 'bad_source', 'unknown_stand', 'bad_tail']) })
  },
  '/api/v1/requests/{id}': { get: op(CALLS, 'Что стало с заявкой', { parameters: [idParam] }, { 404: fail('Нет заявки', ['unknown_request']) }) },
  '/api/v1/requests/{id}/reject': { post: op(CALLS, 'Отклонить заявку с причиной', { parameters: [idParam, idemHeader], requestBody: body(obj({ reason: str }, ['reason'])) }, { 200: ok(okFlag), 404: fail('Нет заявки', ['unknown_request']) }) },
  '/api/v1/workers': { get: op(PEOPLE, 'Сотрудники смены: статус, квалификация, положение') },
  '/api/v1/workers/{id}': { patch: op(PEOPLE, 'Изменить сотрудника: категория, база, транспорт, на смене ли', { parameters: [idParam], requestBody: body(obj({ category: { type: 'string', enum: ['A', 'B1', 'B2'] }, baseId: str, vehicle: str, offShift: { type: 'boolean' }, phone: str })) }, { 400: fail('Неверные данные', ['bad_worker_update', 'bad_command']) }) },
  '/api/v1/workers/positions': { post: op(PEOPLE, 'Точки из трекеров (до 500): lat, lon или x, y. Сигнал пропал — движение считается по маршруту', { requestBody: body(obj({ positions: { type: 'array', items: obj({ workerId: str, lat: { type: 'number' }, lon: { type: 'number' }, x: { type: 'number' }, y: { type: 'number' }, accuracyM: { type: 'number' } }, ['workerId']) } }, ['positions'])) }, { 200: ok(obj({ accepted: { type: 'integer' }, rejected: { type: 'array', items: obj({ workerId: str, error: str }) } })), 400: fail('Неверные данные', ['bad_positions']) }) },
  '/api/v1/stands': { get: op(PEOPLE, 'Стоянки смены и открытые на них вызовы') },
  '/api/v1/faults': {
    get: op(PEOPLE, 'Поиск по каталогу неисправностей, в том числе бытовыми словами', { parameters: [{ name: 'q', in: 'query', schema: str }, { name: 'limit', in: 'query', schema: { type: 'integer', default: 50 } }] }),
    post: op(PEOPLE, 'Добавить новую неисправность: название, глава ATA, категория', { requestBody: body(obj({ name: str, ata: str, category: { type: 'string', enum: ['A', 'B1', 'B2'] } }, ['name', 'ata', 'category'])) }, { 200: undefined, 201: ok(okFlag, 'Добавлена'), 400: fail('Неверные данные', ['bad_command']) })
  },
  '/api/v1/parts': { get: op(PARTS, 'Склады, шаттлы, вызовы, ждущие деталь; q — остаток по названию', { parameters: [{ name: 'q', in: 'query', schema: str }] }) },
  '/api/v1/parts/stock': { put: op(PARTS, 'Склад сообщает свободные остатки (до 500 позиций). Заявки, ждущие деталь, сразу получают её', { requestBody: body(obj({ items: { type: 'array', items: obj({ storeId: str, partName: str, qty: { type: 'integer' } }, ['storeId', 'partName', 'qty']) } }, ['items'])) }, { 200: ok(okFlag), 400: fail('Неверные данные', ['bad_command']) }) },
  '/api/v1/alerts': { get: op(EVENTS, 'Что требует вмешательства сейчас: риск и нарушение норматива, нет детали') },
  '/api/v1/events': { get: op(EVENTS, 'Лента событий: опрос с курсором. Хранятся последние 2000, после перезапуска сервера сверяйтесь по /calls', { parameters: [{ name: 'after', in: 'query', schema: { type: 'integer', default: 0 } }, { name: 'limit', in: 'query', schema: { type: 'integer', default: 100 } }] }, { 200: ok(obj({ events: { type: 'array', items: ref('ApiEvent') }, cursor: { type: 'integer' } })), 400: fail('Неверный параметр', ['bad_query']) }) },
  '/api/v1/webhooks': {
    get: op(EVENTS, 'Вебхуки смены и типы событий'),
    post: op(EVENTS, 'Подписать адрес на события. Запрос подписан: X-LineOps-Signature = sha256=HMAC(секрет, `${X-LineOps-Timestamp}.${тело}`). Секрет показывается один раз', { requestBody: body(obj({ url: str, events: { type: 'array', items: str } }, ['url'])) }, { 200: undefined, 201: ok(obj({ id: str, url: str, events: { type: 'array', items: str }, secret: str }), 'Создан'), 400: fail('Неверные данные', ['bad_webhook_url', 'bad_webhook_events', 'webhook_private_address', 'webhook_unresolved']), 409: fail('Предел вебхуков', ['too_many_webhooks']) })
  },
  '/api/v1/webhooks/{id}': { delete: op(EVENTS, 'Удалить вебхук', { parameters: [idParam] }, { 200: ok(okFlag), 404: fail('Нет вебхука', ['unknown_webhook']) }) },
  '/api/v1/webhooks/{id}/test': { post: op(EVENTS, 'Отправить проверочное событие ping и вернуть результат', { parameters: [idParam] }, { 404: fail('Нет вебхука', ['unknown_webhook']) }) },
  '/api/v1/keys': {
    get: op(ACCESS, 'Ключи смены (только начальник смены, по токену)'),
    post: op(ACCESS, 'Выпустить ключ. Показывается один раз, в базе остаётся хэш', { requestBody: body(obj({ name: str, scopes: { type: 'array', items: str } }, ['name'])) }, { 200: undefined, 201: ok(obj({ id: str, name: str, scopes: { type: 'array', items: str }, key: str }), 'Выпущен'), 400: fail('Неверные данные', ['bad_key_name', 'bad_scope']), 409: fail('Предел ключей', ['too_many_keys']) })
  },
  '/api/v1/keys/{id}': { delete: op(ACCESS, 'Отозвать ключ', { parameters: [idParam] }, { 200: ok(okFlag), 404: fail('Нет ключа', ['unknown_key']) }) }
};

// Создающие запросы отвечают 201: убираем заготовку 200
for (const ops of Object.values(integrationPaths)) for (const o of Object.values(ops)) if (o.responses[200] === undefined) delete o.responses[200];
