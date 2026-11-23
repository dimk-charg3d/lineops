/** Описание /api/v1 для общей спецификации (server/openapi.mjs); тест сверяет его с таблицей маршрутов */
const ref = name => ({ $ref: `#/components/schemas/${name}` });
const key = [{ bearer: [] }];
const ok = (schema, description = 'OK') => ({ description, content: { 'application/json': { schema } } });
const fail = (description, codes) => ({ description: `${description}. Коды: ${codes.join(', ')}`, content: { 'application/json': { schema: ref('Error') } } });
const common = {
  401: fail('Нет ключа или токена, они неверны или просрочены', ['unauthorized', 'key_expired']),
  403: fail('Не хватает прав', ['insufficient_scope', 'shift_lead_only']),
  410: fail('Смена своего полигона закрыта и не может быть поднята', ['room_closed']),
  429: fail('Больше 600 запросов в минуту на ключ. Заголовок Retry-After', ['too_many_requests']),
  503: fail('Нет мест для новой смены', ['no_free_rooms'])
};
const pathParam = (name, description) => ({ name, in: 'path', required: true, schema: { type: 'string' }, description });
const pathId = (description = 'Номер') => pathParam('id', description);
const idem = { name: 'Idempotency-Key', in: 'header', schema: { type: 'string' }, description: 'Повтор с тем же ключом в течение суток возвращает первый ответ и заголовок Idempotency-Replayed: true' };
const q = (name, description, schema = { type: 'string' }) => ({ name, in: 'query', schema, description });
const paging = [q('limit', 'Размер страницы', { type: 'integer', default: 200, maximum: 1000 }), q('cursor', 'nextCursor из прошлого ответа')];
const body = (schema, required = true) => ({ required, content: { 'application/json': { schema } } });
const obj = (properties, required) => ({ type: 'object', ...(required ? { required } : {}), properties });
const str = { type: 'string' };
const num = { type: 'number' };
const int = { type: 'integer' };
const bool = { type: 'boolean' };
const iso = { type: 'string', format: 'date-time' };
const arr = items => ({ type: 'array', items });
const oneOf = (...values) => ({ type: 'string', enum: values });
const list = (item, extra = {}) => obj({ items: arr(item), total: int, nextCursor: { type: 'string', nullable: true, description: 'null — это последняя страница' }, ...extra });
const op = (tag, summary, extra = {}, responses = {}) => ({ tags: [tag], summary, security: key, ...extra, responses: { ...responses, ...common } });

const START = 'API: начало работы', CALLS = 'API: вызовы', CREW = 'API: бригада', REQS = 'API: заявки', PEOPLE = 'API: сотрудники', STANDS = 'API: стоянки', CATALOG = 'API: каталог', PARTS = 'API: ЗИП', SHIFT = 'API: смена и регламент', AUDIT = 'API: журнал и архив', VEHICLES = 'API: машины', ANOMALIES = 'API: аномалии', EVENTS = 'API: события', ACCESS = 'API: доступ', EMERGENCY = 'API: ЧС', SESSIONS = 'API: сессии', ROAD_BLOCKS = 'API: перекрытия и телематика перрона';

export const integrationTags = [
  { name: START, description: 'Кто я, справочники' },
  { name: CALLS, description: 'Вызовы: создание, ход, разбор решения, закрытие' },
  { name: CREW, description: 'Ответы инженера с внешнего устройства, AOG, снятие с вызова' },
  { name: REQS, description: 'Сообщения о неисправностях до решения диспетчерской' },
  { name: PEOPLE, description: 'Штат, допуски, GPS' },
  { name: STANDS, description: 'Стоянки и борт вне стоянки' },
  { name: ROAD_BLOCKS, description: 'Ограничения перрона, радар A-SMGCS (ASTERIX Cat 011/012), телематика ГЛОНАСС и независимые обходные коридоры (галереи, поезд МТК под ВПП)' },
  { name: CATALOG, description: 'Каталог неисправностей смены и загрузка своего' },
  { name: PARTS, description: 'Номенклатура и каталожные номера, остатки, движения склада, доставки, шаттлы' },
  { name: VEHICLES, description: 'Машины и спецтехника поимённо, что свободно' },
  { name: ANOMALIES, description: 'Что идёт не так прямо сейчас: то же, что видит начальник смены' },
  { name: SHIFT, description: 'Сводка, итоги, погода, регламент, автопарки' },
  { name: AUDIT, description: 'Журнал идущей смены и архив закрытых' },
  { name: EVENTS, description: 'Тревоги, лента событий, вебхуки' },
  { name: EMERGENCY, description: 'Чрезвычайная ситуация: объявить из системы оповещения, перекличка, отбой' },
  { name: ACCESS, description: 'Ключи внешних систем' },
  { name: SESSIONS, description: 'Учёт подключённых устройств, активных сессий и принудительный отзыв' }
];

export const INTEGRATION_INTRO = [
  '**Интеграция (`/api/v1`).** Внешняя система работает со своими идентификаторами: номер заявки (`externalRef`), бортовой номер, номер стоянки, табельный номер. Всё время — ISO 8601. Код смены не нужен: ключ принадлежит аэропорту и переживает смены.',
  '',
  '**Начало.** Начальник смены выпускает ключ в кабинете («Интеграции») или `POST /api/v1/keys`. Запросы идут с `Authorization: Bearer lops_…`; первый запрос — `GET /api/v1/me`, затем `GET /api/v1/reference`.',
  '',
  '**Единый вид.** Действие возвращает изменённый объект: отмена — вызов, отклонение — заявку. Список — `{ items, total, nextCursor }`. Пакет — `{ applied, rejected }`, плохие строки не мешают остальным. Ошибка — `{ error, message, detail?, requestId }`.',
  '',
  '**Права:** `read`, `calls:write`, `emergency:write`, `crew:write`, `requests:write`, `workers:write`, `parts:write`, `catalog:write`, `shift:write`, `audit:read`, `webhooks`, `override`. `override` — решения начальника смены: ручное назначение, снятие с вызова, состав бригады, AOG и решение MCC по дефекту. Все изменения проходят те же проверки и журнал, что и действия с пульта, автор в журнале — `api:<имя ключа>`.',
  '',
  '**Учебная смена** может идти быстрее реального времени (`GET /api/v1/shift`, `simulation.speed`): тогда времена пересчитаны по текущей скорости.'
].join('\n');

const callStates = ['NEW', 'AWAITING_ACCEPT', 'EN_ROUTE', 'ON_SITE', 'INSPECTING', 'MCC_DECISION', 'WAITING_PART', 'IN_WORK', 'COMPLETED', 'CANCELLED'];
const mccDecision = oneOf('RECTIFY', 'DEFER', 'AOG', 'NO_FAULT');
const mccFinding = oneOf('CONFIRMED', 'AOG', 'NOT_CONFIRMED');
const priority = oneOf('AOG', 'URGENT', 'ROUTINE');
const category = oneOf('A', 'B1', 'B2');
const delivery = { type: 'string', nullable: true, enum: ['COURIER', 'VIA_STORE', 'QUEUED', 'ORDER', 'NONE', null], description: 'COURIER — шаттл; VIA_STORE — инженер берёт по пути; QUEUED — ждёт шаттл; ORDER — нет на складах; NONE — не нужна' };
const crewNeed = arr(obj({ category, count: { type: 'integer', minimum: 1, maximum: 20 } }, ['category', 'count']));
const rejectedRows = arr(obj({ index: int, error: str }));
const removed = obj({ id: str, removed: bool });

const emergencyZone = obj({ kind: oneOf('ALL', 'NORTH', 'SOUTH', 'CIRCLE'), x: num, y: num, radiusM: num });

export const integrationSchemas = {
  ApiEmergency: obj({
    id: str, kind: oneOf('AIR', 'FIRE', 'BOMB', 'STORM'), label: str, zone: emergencyZone, reason: str,
    declaredAt: iso, allShelteredAt: iso, allShelteredMin: num, clearedAt: iso, durationMin: num, heldCalls: int,
    roll: obj({ total: int, sheltered: int, enRoute: int }),
    people: arr(obj({ workerId: str, name: str, shelter: str, state: oneOf('EN_ROUTE', 'SHELTERED'), phone: bool, ackAt: iso, shelteredAt: iso }))
  }),
  ApiMe: obj({ name: str, kind: oneOf('key', 'token'), scopes: arr(str), airport: { type: 'string', example: 'UUEE' }, shift: str, expiresAt: iso }),
  ApiReference: obj({
    callStates: arr(str), priorities: arr(str), categories: arr(str), slaStates: arr(str), crewResponses: arr(str), workerStates: arr(str), partDelivery: arr(str), requestSources: arr(str), weatherModes: arr(str), vehicleKinds: arr(str), eventTypes: arr(str), scopes: arr(str),
    faultSystems: arr(obj({ id: str, name: str, ataChapters: arr(str) })), stores: arr(obj({ id: str, label: str })), bases: arr(obj({ id: str, code: str, name: str, type: str }))
  }),
  ApiShift: obj({
    airport: str, shift: str, time: iso, slaMinutes: num, weather: str, simulation: obj({ speed: num, paused: bool, scenario: { type: 'string', nullable: true } }),
    calls: obj({ open: int, aog: int, atRisk: int, breached: int }), anomalies: obj({ total: int, red: int }), workers: obj({ total: int, available: int, offShift: int }), shuttles: obj({ total: int, free: int }),
    emergency: { ...obj({ id: str, kind: str, label: str, sheltered: int, people: int, heldCalls: int }), nullable: true, description: 'Действующая ЧС; null — нет' }
  }),
  ApiCall: {
    ...obj({
      id: str, externalRef: str, requestId: str,
      state: { type: 'string', enum: callStates, description: 'NEW — ищем бригаду; AWAITING_ACCEPT — ждём ответа инженера; EN_ROUTE — едут; ON_SITE — у борта; INSPECTING — осмотр у борта; MCC_DECISION — ждём решения MCC (предложено отложить по MEL); WAITING_PART — ждут деталь: бригада у борта или отпущена до её прихода; IN_WORK — работы' },
      priority, stand: { type: 'string', example: '125' }, standId: str,
      aircraft: obj({ type: str, tail: str, flight: str }), fault: obj({ id: str, name: str, ata: str, category: str }),
      sla: obj({ limitMin: num, deadlineAt: iso, state: { ...oneOf('ON_TRACK', 'AT_RISK', 'MET', 'BREACHED', 'NOT_APPLICABLE', 'PAUSED'), description: 'PAUSED — вызов на паузе ЧС (норматив стоит до отбоя) или ждёт деталь без бригады (новый норматив пойдёт к приходу детали)' }, leftMin: num, expectedLateMin: num, arrivedAfterMin: num, pausedMin: { type: 'number', description: 'Сколько минут вызов простоял на паузе ЧС: в норматив не входит' } }),
      crew: arr(obj({ workerId: str, employeeNumber: str, name: str, category: str, response: { ...oneOf('PENDING', 'ACCEPTED'), description: 'Ответ инженера на вызов' }, etaMin: num, etaAt: iso, distanceM: num, transport: str })),
      requiredCrew: crewNeed,
      part: obj({ name: str, delivery, store: str, shuttle: str, carriedBy: str, etaMin: num, delivered: bool, explanation: str }),
      waitingReason: str,
      mel: { ...oneOf('A', 'B', 'C', 'D'), description: 'Категория MEL, если дефект можно отложить' },
      mcc: { ...ref('ApiMcc'), description: 'Осмотр и решение MCC: есть, если решение MCC включено в регламенте' },
      closure: { ...oneOf('DEFERRED', 'NO_FAULT'), description: 'Закрыт без устранения: отложен по MEL или дефект не подтвердился' },
      crs: { ...ref('ApiCrs'), description: 'Сертификат готовности ВС к вылету (CRS), оформленный при закрытии вызова' },
      times: obj({ reportedAt: iso, arrivedAt: iso, workStartedAt: iso, completedAt: iso, cancelledAt: iso }), cancelReason: str
    }),
    example: {
      id: 'EXT-MW23H4DZ-9418', externalRef: 'ЗАЯВКА-0001', state: 'EN_ROUTE', priority: 'URGENT', stand: '125', standId: 'STAND_125',
      aircraft: { type: 'Airbus A320neo', tail: 'RA-73001', flight: 'SU1234' }, fault: { name: 'Течь масла', ata: '79', category: 'B1' },
      sla: { limitMin: 15, deadlineAt: '2026-11-04T10:30:00.000Z', state: 'ON_TRACK', leftMin: 9.5 },
      crew: [{ workerId: 'w-b1-02', employeeNumber: '10452', name: 'Фролов Г. В.', category: 'B1', response: 'ACCEPTED', etaMin: 3.3, etaAt: '2026-11-04T10:24:00.000Z', distanceM: 420, transport: 'Пешком' }],
      requiredCrew: [{ category: 'B1', count: 1 }], times: { reportedAt: '2026-11-04T10:15:00.000Z' }
    }
  },
  ApiMcc: obj({
    phase: { ...oneOf('INSPECTING', 'FINDING', 'PENDING', 'DECIDED'), description: 'INSPECTING — осмотр; FINDING — ждём, что нашёл инженер; PENDING — ждём решения MCC; DECIDED — решено' },
    finding: mccFinding, findingBy: oneOf('ENGINEER', 'DESK', 'MODEL', 'TIMEOUT'), findingWorkerId: str, note: str, inspectedAt: iso,
    proposal: obj({ decision: mccDecision, reason: { type: 'string', description: 'Почему система так предлагает' } }),
    decisionLeftSec: { type: 'integer', description: 'Сколько секунд осталось на решение MCC; дальше — устранить. Система сама дефект не откладывает' },
    decision: mccDecision, decidedBy: oneOf('ENGINEER', 'MCC', 'TIMEOUT', 'REGULATION'), decidedByLogin: str, decidedAt: iso, comment: str,
    deferral: obj({ melRef: str, mel: str, dueAt: iso, procedures: obj({ m: bool, o: bool }), placard: bool })
  }),
  ApiDeferred: obj({
    id: { type: 'string', example: 'DD-0001' }, callId: str, stand: str, aircraft: obj({ type: str, tail: str }), fault: obj({ id: str, name: str, ata: str }),
    mel: oneOf('A', 'B', 'C', 'D'), melRef: { type: 'string', example: '34-11-01' }, procedures: obj({ m: bool, o: bool }), placard: bool, part: str, comment: str,
    openedAt: iso, dueAt: iso, overdue: bool, decidedBy: str
  }),
  ApiCrs: obj({
    callId: str,
    code: str,
    hash: str,
    releasedAt: iso,
    closure: oneOf('RECTIFIED', 'DEFERRED', 'NO_FAULT'),
    text: str,
    certifier: obj({ workerId: str, name: str, category: str, employeeNumber: str }),
    shiftLead: obj({ name: str, tabNo: str }),
    dispatcher: obj({ name: str, tabNo: str })
  }, ['code', 'hash', 'releasedAt', 'closure', 'text', 'certifier', 'shiftLead', 'dispatcher']),
  ApiCrsVerify: obj({
    valid: bool,
    callId: str,
    tail: str,
    stand: str,
    code: str,
    hash: str,
    releasedAt: iso,
    closure: oneOf('RECTIFIED', 'DEFERRED', 'NO_FAULT'),
    text: str,
    certifier: obj({ workerId: str, name: str, category: str, employeeNumber: str }),
    shiftLead: obj({ name: str, tabNo: str }),
    dispatcher: obj({ name: str, tabNo: str })
  }, ['valid', 'callId', 'code', 'hash', 'releasedAt', 'closure', 'text', 'certifier', 'shiftLead', 'dispatcher']),
  ApiCallInput: {
    ...obj({
      stand: { type: 'string', description: 'Номер стоянки или id точки вне стоянки', example: '125' },
      externalRef: { type: 'string', description: 'Номер заявки у вас. Повтор с тем же номером вернёт уже созданный вызов с кодом 200' },
      reportedAt: { ...iso, description: 'Когда поступило сообщение: от него идёт норматив. Не старше суток. По умолчанию — момент запроса' },
      faultId: { type: 'string', description: 'Позиция каталога: GET /api/v1/faults' },
      faultText: { type: 'string', description: 'Неисправность своими словами. Не определилась однозначно — ответ 422 с вариантами detail.suggestions; новая неисправность передаётся вместе с ata и category' },
      ata: { type: 'string', example: '29' }, category,
      tail: { type: 'string', example: 'RA-73001' }, flight: { type: 'string', example: 'SU1234' }, aircraftType: str, needPart: bool, partName: str, partNumber: { type: 'string', description: 'Вместо partName, если номер закреплён' }
    }, ['stand']),
    example: { stand: '125', externalRef: 'ЗАЯВКА-0001', faultText: 'течь масла', tail: 'RA-73001', flight: 'SU1234', reportedAt: '2026-11-04T10:15:00Z' }
  },
  ApiPreview: obj({
    crew: arr(obj({ workerId: str, name: str, category: str, etaMin: num, transport: str })), etaMin: { type: 'number', nullable: true },
    sla: obj({ limitMin: num, leftMin: { type: 'number', description: 'Сколько осталось с учётом уже прошедшего времени' }, willMeet: { type: 'boolean', nullable: true } }),
    waitingReason: str, part: obj({ name: str, delivery, store: str, etaMin: num, explanation: str }), fault: obj({ id: str, name: str, ata: str, category: str })
  }),
  ApiDecision: obj({
    callId: str, priority, assigned: arr(obj({ workerId: str, name: str, etaMin: num, transport: str })), manualOverride: str, waitingReason: str, removed: arr({ type: 'object' }),
    audit: obj({ candidates: { type: 'integer', nullable: true }, fastestAvailableEtaMin: { type: 'number', nullable: true }, passed: { type: 'boolean', nullable: true }, systemEtaMin: num, intuitiveEtaMin: num, savedMin: num, withinSla: bool }),
    partDecision: str, availableNow: arr(obj({ workerId: str, name: str, category: str, etaMin: num, transport: str }))
  }),
  ApiRequest: obj({ id: str, state: oneOf('NEW', 'ACCEPTED', 'REJECTED'), source: oneOf('PILOT', 'CABIN_CREW', 'GROUND_STAFF', 'OCC'), stand: str, standId: str, text: str, tail: str, flight: str, reporter: str, reportedAt: iso, rejectReason: str, callId: str, callState: oneOf(...callStates) }),
  ApiWorker: obj({
    id: str, employeeNumber: str, name: str, category: str, ratings: arr(obj({ aircraftTypes: arr(str), validUntil: { type: 'string', format: 'date' } })),
    state: { ...oneOf('AVAILABLE', 'EN_ROUTE', 'ON_SITE', 'RETURNING', 'OFF_SHIFT', 'SHELTERING', 'SHELTERED'), description: 'SHELTERING, SHELTERED — ЧС: идёт в укрытие или в укрытии (shelter), до отбоя вызовов не получает' }, shelter: str, currentCallId: { type: 'string', nullable: true }, baseId: str, transport: str,
    respondsViaApi: { type: 'boolean', description: 'На вызовы отвечает внешнее устройство: без ответа вызов уйдёт другому' },
    position: obj({ lat: num, lon: num, x: num, y: num, source: oneOf('GPS', 'MODEL'), accuracyM: num })
  }),
  ApiWorkerInput: obj({
    lastName: str, firstName: str, middleName: str, employeeNumber: { type: 'string', description: 'Повтор с тем же номером вернёт уже принятого сотрудника' }, category, baseId: { type: 'string', description: 'База: GET /api/v1/reference' },
    transport: oneOf('WALK', 'APRON_VEHICLE'), phone: str, position: { type: 'string', description: 'Должность' }, aircraftGroups: arr(oneOf('NARROW', 'WIDE', 'REGIONAL')), ratingsValidUntil: { type: 'string', format: 'date' }, respondsViaApi: bool
  }, ['lastName', 'firstName', 'category', 'baseId']),
  ApiStand: obj({ id: str, stand: str, aircraftType: { type: 'string', nullable: true }, lat: num, lon: num, offStand: { type: 'boolean', description: 'Временная точка борта вне стоянки' }, openCallId: { type: 'string', nullable: true } }),
  ApiFault: obj({
    id: str, name: str, ata: str, category: str, specialization: str, priority: oneOf('URGENT', 'ROUTINE'), oftenAog: { type: 'boolean', description: 'Часто приводит к AOG; сам AOG объявляет инженер' },
    requiredCrew: crewNeed, requiredVehicle: { type: 'string', nullable: true }, workSec: int, part: { type: 'string', nullable: true }, mel: str
  }),
  ApiFaultInput: obj({
    id: { type: 'string', description: 'Ваш код позиции: 3–64 знака. Если не указан, создаётся сервером' }, name: str, ata: { type: 'string', example: '29' }, category, priority, oftenAog: bool, specialization: str,
    requiredCrew: crewNeed, requiredVehicle: { type: 'string', nullable: true }, workSec: { type: 'integer', minimum: 10, maximum: 28800 }, part: { type: 'string', nullable: true, description: 'Название детали' }, action: str, keywords: str, mel: str
  }),
  ApiPartItem: {
    ...obj({ name: str, partNumber: { type: 'string', description: 'Каталожный номер (P/N), если закреплён' }, total: int, stores: arr(obj({ id: str, label: str, qty: int, incoming: { type: 'integer', description: 'Пополнение в пути на этот склад: заказано, когда остаток упал ниже нормы' } })), faults: arr(obj({ id: str, name: str })), waitingCalls: arr(str) }),
    example: { name: 'выпрямительный блок', partNumber: '28-1234-5', total: 3, stores: [{ id: 'AK_4', label: 'АК-СЗ', qty: 2 }, { id: 'AK_1', label: 'АК-СВ', qty: 1 }], faults: [{ id: 'f_24_1', name: 'Отказ выпрямителя' }], waitingCalls: [] }
  },
  ApiPartStore: obj({ id: str, label: str, positions: { type: 'integer', description: 'Сколько наименований в наличии' }, units: { type: 'integer', description: 'Всего единиц' }, shuttles: arr(str) }),
  ApiPartDelivery: obj({ callId: str, externalRef: str, stand: str, priority, part: str, partNumber: str, delivery, store: str, shuttle: str, carriedBy: str, delivered: bool, etaMin: num, etaAt: iso, alternativeEtaMin: num, explanation: str }),
  ApiShuttle: obj({ id: str, label: str, state: oneOf('IDLE', 'TO_STORE', 'LOADING', 'TO_STAND', 'RETURNING'), homeStore: str, callId: { type: 'string', nullable: true }, cargo: obj({ part: str, stand: str }), lat: num, lon: num }),
  ApiParts: obj({ stores: arr(obj({ id: str, label: str })), items: arr(ref('ApiPartItem')), shuttles: arr(ref('ApiShuttle')), deliveries: arr(ref('ApiPartDelivery')) }),
  ApiVehicle: {
    ...obj({
      callsign: { type: 'string', description: 'Позывной', example: 'АВ-12' }, type: { type: 'string', description: 'SERVICE — служебная, ASSIGNED — закреплена за сотрудником, иначе вид спецтехники' }, label: str, state: oneOf('FREE', 'IN_USE'),
      parking: obj({ id: str, label: str }), holder: obj({ workerId: str, employeeNumber: str, name: str, callId: { type: 'string', nullable: true } }), lat: num, lon: num
    }),
    example: { callsign: 'АВ-12', type: 'LIFT', label: 'Автовышка', state: 'IN_USE', parking: { id: 'PARKING_1', label: 'Автопарк-1' }, holder: { workerId: 'w-b1-02', employeeNumber: '10452', name: 'Фролов Г. В.', callId: 'EXT-MW23H4DZ-9418' }, lat: 55.97, lon: 37.41 }
  },
  ApiVehicleAvailability: obj({ type: str, label: str, free: int, total: int }),
  ApiAnomaly: {
    ...obj({ id: str, kind: oneOf('QUEUE_LONG', 'NO_REPLY', 'ROUTE_STALLED', 'NO_QUALIFIED', 'NO_FREE_QUALIFIED', 'NO_VEHICLE', 'GPS_LOST', 'EMERGENCY_NO_ACK'), severity: oneOf('red', 'amber'), callId: str, externalRef: str, stand: str, workerId: str, employeeNumber: str, title: str, message: str, action: { type: 'string', nullable: true, description: 'Что проверить или сделать' }, since: iso }),
    example: { id: 'EXT-MW23H4DZ-9418:vehicle', kind: 'NO_VEHICLE', severity: 'red', callId: 'EXT-MW23H4DZ-9418', stand: '125', title: 'Нет спецтехники: Автовышка', message: 'Вызов требует автовышку, свободных единиц в автопарках нет.', action: 'Дождитесь возврата техники или измените требование в каталоге для новых вызовов.', since: '2026-11-04T10:15:00.000Z' }
  },
  ApiAlert: obj({ kind: oneOf('EMERGENCY', 'SLA_BREACHED', 'SLA_RISK', 'SLA_NO_CREW', 'PART_NOT_IN_STOCK', 'PART_WAITS_SHUTTLE'), emergencyId: str, declaredAt: iso, severity: oneOf('red', 'amber'), callId: str, externalRef: str, stand: str, priority, deadlineAt: iso, leftMin: num, etaLeftMin: num, lateMin: num, part: str, etaMin: num, message: str }),
  ApiEvent: {
    ...obj({ id: { type: 'integer', description: 'Растёт' }, type: str, at: iso, data: { type: 'object' } }),
    example: { id: 1793795414891002, type: 'call.assigned', at: '2026-11-04T10:15:02.000Z', data: { callId: 'EXT-MW23H4DZ-9418', externalRef: 'ЗАЯВКА-0001', stand: '125', standId: 'STAND_125', tail: 'RA-73001', priority: 'URGENT', crew: [{ workerId: 'w-b1-02', name: 'Фролов Г. В.', etaMin: 3.3 }], etaMin: 3.3 } }
  },
  ApiEventPage: obj({ items: arr(ref('ApiEvent')), nextCursor: { type: 'string', description: 'Передайте в cursor следующего запроса' }, resync: { type: 'boolean', description: 'Часть событий потеряна: сверьтесь по /calls' } }),
  ApiRegulation: obj({ values: { type: 'object', additionalProperties: true, example: { slaMinutes: 15, priorityMode: 'AOG_FIRST', replySec: 60 } }, params: arr(obj({ key: str, kind: oneOf('number', 'bool', 'choice'), label: str, min: num, max: num, step: num, unit: str, options: arr(obj({ id: str, label: str })) })) }),
  ApiVehiclePark: obj({ id: str, label: str, lat: num, lon: num, available: int, capacity: int, kinds: { type: 'object', additionalProperties: { type: 'integer' } }, kindsCapacity: { type: 'object', additionalProperties: { type: 'integer' } } }),
  ApiJournalRow: obj({ at: iso, text: { type: 'string', description: 'Что произошло, по-русски' }, kind: oneOf('command', 'decision', 'event'), id: int, actor: str, role: str, type: str, data: { type: 'object' } }),
  ApiShiftReport: obj({
    shift: str, durationMin: num, calls: obj({ total: int, completed: int, cancelled: int, open: int, aog: int, urgent: int, routine: int }),
    sla: obj({ arrived: int, within: int, pct: { type: 'number', nullable: true }, avgArrivalMin: { type: 'number', nullable: true }, maxArrivalMin: { type: 'number', nullable: true } }),
    algorithm: obj({ decisions: int, avgSystemEtaMin: { type: 'number', nullable: true }, avgIntuitiveEtaMin: { type: 'number', nullable: true }, savedMin: num }), topDefects: arr({ type: 'object' }), crew: obj({ b1: int, b2: int, a: int, total: int })
  }),
  ApiClosedShift: obj({ code: str, createdAt: iso, closedAt: iso, closeReason: str, report: { ...ref('ApiShiftReport'), nullable: true } }),
  ApiWebhook: obj({ id: str, url: str, events: arr(str), createdAt: { type: 'integer' }, failures: int, disabled: bool, lastStatus: int, lastError: str }),
  ApiKey: obj({ id: str, name: str, scopes: arr(str), airport: str, createdBy: str, createdAt: iso, lastUsedAt: iso, expiresAt: iso }),
  ApiBypassCorridor: obj({
    name: str,
    mode: oneOf('UNDERGROUND_RAIL', 'TERMINAL_GALLERIES'),
    status: oneOf('OPERATIONAL', 'SUSPENDED'),
    isolation: str,
    description: str
  }),
  ApiBypassStatus: obj({
    independentCorridors: arr(ref('ApiBypassCorridor')),
    mtkRunning: bool,
    bypassEngaged: bool,
    architecturalBypassNote: str
  }),
  ApiRoadBlock: obj({
    id: str,
    kind: oneOf('ROAD', 'STAND'),
    targets: arr(str),
    for: oneOf('ALL', 'VEHICLE', 'WALK'),
    label: str,
    reason: str,
    source: oneOf('A_SMGCS', 'GLONASS_TELEMATICS', 'NOTAM', 'MANUAL'),
    sourceDetail: { type: 'object', additionalProperties: true },
    declaredAt: iso,
    expiresAt: { ...iso, nullable: true },
    leftMin: { type: 'number', nullable: true },
    active: bool
  }),
  ApiRoadBlockInput: obj({
    stand: { type: 'string', description: 'Номер или ID стоянки' },
    nearStand: { type: 'string', description: 'Номер стоянки, у которой перекрывается дорога' },
    targets: arr(str),
    kind: oneOf('ROAD', 'STAND'),
    for: oneOf('ALL', 'VEHICLE', 'WALK'),
    source: oneOf('A_SMGCS', 'GLONASS_TELEMATICS', 'NOTAM', 'MANUAL'),
    sourceDetail: { type: 'object', additionalProperties: true },
    label: str,
    reason: str,
    durationMin: num
  }),
  ApiRoadBlocksResponse: obj({
    items: arr(ref('ApiRoadBlock')),
    total: int,
    nextCursor: { type: 'string', nullable: true },
    bypassStatus: ref('ApiBypassStatus')
  }),
  ApiRoadBlockCreateResponse: obj({
    closure: ref('ApiRoadBlock'),
    affectedCrews: int,
    bypass: ref('ApiBypassStatus'),
    message: str
  }),
  ApiRoadBlockDeleteResponse: obj({
    id: str,
    removed: bool,
    activeClosuresCount: int,
    bypassStatus: ref('ApiBypassStatus')
  }),
  ApiTelematicsStatus: obj({
    asmgcs: obj({
      system: str,
      radarProtocol: str,
      status: str,
      surfaceCoverage: str,
      activeRadarBlocks: int
    }),
    glonassTelematics: obj({
      system: str,
      protocol: str,
      status: str,
      calibrationMethod: str,
      nominalSpeeds: obj({
        pedestrianKmH: num,
        vehicleKmH: num,
        tunnelVehicleKmH: num
      }),
      speedDropsDetected: int
    }),
    architecturalBypass: ref('ApiBypassStatus')
  }),
  ApiTelematicsInput: obj({
    source: oneOf('A_SMGCS', 'GLONASS_TELEMATICS'),
    stand: str,
    nearStand: str,
    targets: arr(str),
    edgeId: str,
    speedKmH: num,
    avgSpeedKmH: num,
    nominalSpeedKmH: num,
    sampleCount: int,
    radarTrackId: str,
    callsign: str,
    taxiway: str,
    event: str,
    reason: str,
    durationMin: num
  }),
  ApiTelematicsResponse: obj({
    source: oneOf('A_SMGCS', 'GLONASS_TELEMATICS'),
    protocol: { type: 'string', nullable: true },
    calibratedSpeedKmH: { type: 'number', nullable: true },
    nominalSpeedKmH: { type: 'number', nullable: true },
    congestionDetected: { type: 'boolean', nullable: true },
    radarEvent: { type: 'string', nullable: true },
    roadBlockCreated: { allOf: [ref('ApiRoadBlock')], nullable: true },
    bypassStatus: ref('ApiBypassStatus')
  })
};

const callInputErrors = { 400: fail('Неверные данные', ['unknown_stand', 'aog_by_engineer', 'bad_reported_at', 'bad_idempotency_key', 'bad_task']), 422: fail('Неисправность не определена', ['fault_required', 'fault_unresolved', 'unknown_fault']) };
const noCall = { 404: fail('Нет вызова', ['unknown_task']) };
const callId = pathId('Номер вызова');
const workerParam = pathParam('worker', 'id или табельный номер');
const crewParams = [callId, workerParam, idem];
const call200 = { 200: ok(ref('ApiCall'), 'Вызов после действия') };
const crewErrors = { 404: fail('Нет вызова или сотрудника', ['unknown_task', 'unknown_worker']), 409: fail('Сейчас это действие недоступно', ['not_pending', 'not_accepted', 'not_yours', 'bad_priority']) };
const noWorker = { 404: fail('Нет сотрудника', ['unknown_worker']) };
const noFault = { 404: fail('Нет позиции', ['unknown_fault']) };
const faultErrors = { 400: fail('Неверные данные', ['bad_fault']), 409: fail('Такая позиция уже есть', ['fault_exists']) };
const partParam = pathParam('part', 'Название или каталожный номер');
const noPart = { 404: fail('Нет такой детали', ['unknown_part']) };
const shiftCode = pathParam('code', 'Код закрытой смены');
const notFound = { 404: fail('Нет такой смены', ['not_found']) };
const journalParams = [q('limit', 'Сколько строк', { type: 'integer', default: 200, maximum: 1000 }), q('since', 'Не раньше этого времени, ISO 8601'), q('kinds', 'command, decision, event через запятую'), q('actor', 'Кто: логин или api:<имя ключа>'), q('format', 'json, csv, ndjson')];

export const integrationPaths = {
  '/api/v1/me': { get: op(START, 'Кто я: имя ключа, права, аэропорт, смена, срок ключа', {}, { 200: ok(ref('ApiMe')) }) },
  '/api/v1/reference': { get: op(START, 'Справочники: состояния, приоритеты, категории, склады, базы, главы ATA, типы событий', {}, { 200: ok(ref('ApiReference')) }) },

  '/api/v1/calls': {
    get: op(CALLS, 'Вызовы. По умолчанию открытые', { parameters: [q('state', 'Через запятую: open, all или состояния'), q('externalRef', 'Ваш номер заявки'), q('tail', 'Бортовой номер'), q('stand', 'Номер стоянки'), q('priority', 'AOG, URGENT, ROUTINE'), q('worker', 'id или табельный номер члена бригады'), ...paging] }, { 200: ok(list(ref('ApiCall'))), 400: fail('Неверный параметр', ['bad_query']) }),
    post: op(CALLS, 'Создать вызов: бригада подбирается сразу', { parameters: [idem], requestBody: body(ref('ApiCallInput')) }, { 200: ok(ref('ApiCall'), 'Вызов с таким externalRef уже есть'), 201: ok(ref('ApiCall'), 'Создан'), ...callInputErrors })
  },
  '/api/v1/calls/preview': { post: op(CALLS, 'Что будет, если создать вызов: кто, за сколько, успевает ли, как приедет деталь. Смена не меняется', { requestBody: body(ref('ApiCallInput')) }, { 200: ok(ref('ApiPreview')), ...callInputErrors }) },
  '/api/v1/calls/{id}': { get: op(CALLS, 'Вызов', { parameters: [callId] }, { 200: ok(ref('ApiCall')), ...noCall }) },
  '/api/v1/calls/{id}/decision': { get: op(CALLS, 'Почему назначены они: аудит, кто доступен сейчас, решение по детали', { parameters: [callId] }, { 200: ok(ref('ApiDecision')), ...noCall }) },
  '/api/v1/calls/{id}/crs': { get: op(CALLS, 'Сертификат готовности ВС к вылету (CRS)', { parameters: [callId] }, { 200: ok(ref('ApiCrs')), 404: fail('Вызов не найден или CRS ещё не оформлен', ['unknown_task', 'crs_not_issued']) }) },
  '/api/v1/calls/{id}/cancel': { post: op(CALLS, 'Отменить. Повторная отмена — не ошибка', { parameters: [callId, idem], requestBody: body(obj({ reason: str }), false) }, { ...call200, ...noCall }) },
  '/api/v1/calls/{id}/priority': { post: op(CALLS, 'Сменить приоритет. AOG — только с правом override: его устанавливает инженер после осмотра', { parameters: [callId, idem], requestBody: body(obj({ priority }, ['priority'])) }, { ...call200, ...noCall }) },
  '/api/v1/calls/{id}/assign': { post: op(CALLS, 'Назначить вручную с причиной: решение начальника смены', { parameters: [callId, idem], requestBody: body(obj({ worker: { type: 'string', description: 'id или табельный номер' }, reason: str }, ['worker', 'reason'])) }, { ...call200, ...noCall, 400: fail('Неверные данные', ['bad_assignment']) }) },
  '/api/v1/calls/{id}/complete': { post: op(CALLS, 'Работы закончены: сообщает система ТОиР. Вызов закроется на ближайшем такте, придёт call.completed', { parameters: [callId, idem], requestBody: body(obj({ reference: { type: 'string', description: 'Номер записи в вашей системе' } }), false) }, { 202: ok(ref('ApiCall'), 'Принято'), ...noCall, 409: fail('Работы ещё не начаты', ['not_in_work']) }) },
  '/api/v1/calls/{id}/finding': { post: op(CALLS, 'Что нашёл инженер при осмотре, если он сообщил голосом или по рации. CONFIRMED — дефект подтверждён, AOG — вылет невозможен, NOT_CONFIRMED — не подтвердился (вызов закроется)', { parameters: [callId, idem], requestBody: body(obj({ finding: mccFinding, note: str }, ['finding'])) }, { ...call200, ...noCall, 409: fail('Осмотр по вызову не идёт', ['not_inspecting']) }) },
  '/api/v1/calls/{id}/mcc': { post: op(CALLS, 'Решение MCC по дефекту: право override (начальник смены как дежурный инженер MCC). DEFER — отложить по MEL: срок по категории B 3, C 10, D 120 сут, для A — dueDays. Отложенный дефект — в /api/v1/deferred и событии defect.deferred', {
    parameters: [callId, idem],
    requestBody: body({ ...obj({ decision: mccDecision, melRef: { type: 'string', description: 'Пункт MEL, до 40 знаков' }, dueDays: { type: 'integer', description: 'Срок для категории A, 1–365 суток' }, procedures: obj({ m: bool, o: bool }), placard: { type: 'boolean', description: 'Плакард INOP установлен' }, comment: str }, ['decision']), example: { decision: 'DEFER', melRef: '34-11-01', procedures: { m: true, o: true }, placard: true, comment: 'Деталь на заказе' } })
  }, { ...call200, ...noCall, 400: fail('Неверные данные', ['bad_mcc', 'mel_due_required']), 409: fail('Рано или уже решено, отложить нельзя', ['mcc_not_ready', 'mcc_decided', 'not_deferrable']) }) },
  '/api/v1/deferred': { get: op(CALLS, 'Открытые отложенные дефекты по MEL: что, на каком борту, до какого срока', {}, { 200: ok(list(ref('ApiDeferred'))) }) },
  '/api/v1/crs/{code}': { get: op(CALLS, 'Проверка подлинности сертификата допуска (CRS) по номеру или цифровому отпечатку', { parameters: [pathParam('code', 'Номер CRS (CRS-SVO-...) или 8-значный хэш')] }, { 200: ok(ref('ApiCrsVerify')), 404: fail('Сертификат не найден', ['crs_not_found']) }) },
  '/api/v1/calls/{id}/required-crew': { put: op(CALLS, 'Состав бригады этого вызова: решение начальника смены. rebuild — снять едущих и подобрать заново', { parameters: [callId], requestBody: body(obj({ requiredCrew: crewNeed, rebuild: bool, reason: str }, ['requiredCrew'])) }, { ...call200, ...noCall, 400: fail('Неверный состав', ['bad_task_crew']) }) },

  '/api/v1/calls/{id}/crew/{worker}/accept': { post: op(CREW, 'Инженер принял вызов. Для сотрудников с respondsViaApi: true', { parameters: crewParams }, { ...call200, ...crewErrors }) },
  '/api/v1/calls/{id}/crew/{worker}/finding': { post: op(CREW, 'Инженер закончил осмотр и сообщает, что нашёл. Для сотрудников с respondsViaApi: true', { parameters: crewParams, requestBody: body(obj({ finding: mccFinding, note: str }, ['finding'])) }, { ...call200, ...crewErrors }) },
  '/api/v1/calls/{id}/crew/{worker}/decline': { post: op(CREW, 'Инженер отказался: вызов уйдёт другому', { parameters: crewParams }, { ...call200, ...crewErrors }) },
  '/api/v1/calls/{id}/crew/{worker}/withdraw': { post: op(CREW, 'Принял, но продолжить не может: его место занимает ближайший подходящий', { parameters: crewParams, requestBody: body(obj({ reason: str }), false) }, { ...call200, ...crewErrors }) },
  '/api/v1/calls/{id}/crew/{worker}/aog': { post: op(CREW, 'AOG по итогам осмотра: объявляет или снимает инженер, принявший вызов', { parameters: crewParams, requestBody: body(obj({ aog: { type: 'boolean', description: 'false возвращает прежний приоритет' } }, ['aog'])) }, { ...call200, ...crewErrors, 400: fail('Неверные данные', ['bad_aog']) }) },
  '/api/v1/calls/{id}/crew/{worker}/remove': { post: op(CREW, 'Снять с вызова: решение начальника смены, вызов уходит на новый подбор', { parameters: crewParams, requestBody: body(obj({ reason: str }, ['reason'])) }, { ...call200, 400: fail('Причина короче 3 символов', ['bad_assignment']), 404: crewErrors[404], 409: fail('Работы уже начаты или сотрудник не в бригаде', ['crew_not_removable']) }) },

  '/api/v1/requests': {
    get: op(REQS, 'Заявки', { parameters: [q('state', 'NEW, ACCEPTED, REJECTED'), ...paging] }, { 200: ok(list(ref('ApiRequest'))) }),
    post: op(REQS, 'Сообщение от пилота, экипажа или ЦУП: попадает в разбор диспетчерской, инженера само не назначает', { parameters: [idem], requestBody: body(obj({ source: oneOf('PILOT', 'CABIN_CREW', 'GROUND_STAFF', 'OCC'), stand: str, text: str, reporter: str, tail: str, flight: str }, ['source', 'stand', 'text'])) }, { 201: ok(ref('ApiRequest'), 'Принята'), 400: fail('Неверные данные', ['bad_text', 'bad_source', 'unknown_stand', 'bad_tail']) })
  },
  '/api/v1/requests/{id}': { get: op(REQS, 'Заявка и что с ней стало', { parameters: [pathId('Номер заявки')] }, { 200: ok(ref('ApiRequest')), 404: fail('Нет заявки', ['unknown_request']) }) },
  '/api/v1/requests/{id}/accept': { post: op(REQS, 'Принять: создаётся вызов, стоянка и борт из заявки, норматив от времени сообщения', { parameters: [pathId('Номер заявки'), idem], requestBody: body(ref('ApiCallInput')) }, { 201: ok(ref('ApiCall'), 'Вызов создан'), 404: fail('Нет заявки или она уже разобрана', ['unknown_request']), 422: callInputErrors[422] }) },
  '/api/v1/requests/{id}/reject': { post: op(REQS, 'Отклонить с причиной', { parameters: [pathId('Номер заявки'), idem], requestBody: body(obj({ reason: str }, ['reason'])) }, { 200: ok(ref('ApiRequest'), 'Заявка после действия'), 404: fail('Нет заявки', ['unknown_request']) }) },

  '/api/v1/workers': {
    get: op(PEOPLE, 'Сотрудники: состояние, допуски, положение', { parameters: [q('state', 'AVAILABLE, EN_ROUTE, ON_SITE, RETURNING, OFF_SHIFT'), q('category', 'A, B1, B2'), ...paging] }, { 200: ok(list(ref('ApiWorker'))) }),
    post: op(PEOPLE, 'Принять на смену. Повтор с тем же табельным номером возвращает уже принятого', { parameters: [idem], requestBody: body(ref('ApiWorkerInput')) }, { 200: ok(ref('ApiWorker'), 'Уже принят'), 201: ok(ref('ApiWorker'), 'Принят'), 400: fail('Неверная анкета', ['bad_worker']) })
  },
  '/api/v1/workers/{id}': {
    get: op(PEOPLE, 'Сотрудник', { parameters: [pathId('id или табельный номер')] }, { 200: ok(ref('ApiWorker')), ...noWorker }),
    patch: op(PEOPLE, 'Изменить сотрудника: табельный номер, категория, допуски, база, транспорт, на смене ли, отвечает ли через API', { parameters: [pathId('id или табельный номер')], requestBody: body(obj({ employeeNumber: str, category, ratings: arr(obj({ aircraftTypes: arr(str), validUntil: { type: 'string', format: 'date' } })), baseId: str, transport: str, offShift: bool, phone: str, respondsViaApi: bool })) }, { 200: ok(ref('ApiWorker')), 400: fail('Неверные данные', ['bad_worker_update']), ...noWorker, 409: fail('Сотрудник на вызове', ['worker_busy']) }),
    delete: op(PEOPLE, 'Снять со смены: только свободного', { parameters: [pathId('id или табельный номер')] }, { 200: ok(removed), ...noWorker, 409: fail('Сотрудник на вызове', ['worker_busy']) })
  },
  '/api/v1/workers/positions': { post: op(PEOPLE, 'Точки из трекеров, до 500. Сигнал пропал — движение считается по маршруту', { requestBody: body(obj({ positions: arr(obj({ worker: { type: 'string', description: 'id или табельный номер' }, lat: num, lon: num, accuracyM: num, at: { ...iso, description: 'Время измерения; старше 5 минут отклоняется' } }, ['worker'])) }, ['positions'])) }, { 200: ok(obj({ applied: int, rejected: arr(obj({ index: int, worker: str, error: str })) })), 400: fail('Неверные данные', ['bad_positions']) }) },

  '/api/v1/track': {
    post: op(PEOPLE, 'Единая ручка приёма координат агентов (ИТ-2026): одиночная точка или пакет', {
      requestBody: body(obj({
        obj: { type: 'string', description: 'Идентификатор агента: e-01, v-01, RA-73142' },
        lat: { type: 'number', description: 'Широта WGS-84' },
        lon: { type: 'number', description: 'Долгота WGS-84' },
        t: { type: 'string', format: 'date-time', description: 'Время ISO 8601 UTC' },
        acc: { type: 'number', description: 'Точность, метры' },
        spd: { type: 'number', description: 'Скорость, м/с' },
        points: { type: 'array', items: obj({ obj: str, lat: num, lon: num, t: iso, acc: num, spd: num }) }
      }))
    }, {
      200: ok(obj({ accepted: bool, applied: bool, obj: str, t: str })),
      400: fail('Неверные координаты или данные', ['bad_request'])
    })
  },

  '/api/v1/stands': { get: op(STANDS, 'Стоянки: номер, координаты, открытый вызов', { parameters: paging }, { 200: ok(list(ref('ApiStand'))) }) },
  '/api/v1/stands/off-stand': { post: op(STANDS, 'Борт вне стоянки: временная точка на поле. Её id передаётся в stand при создании вызова', { parameters: [idem], requestBody: body(obj({ lat: num, lon: num, aircraftType: str }, ['lat', 'lon', 'aircraftType'])) }, { 201: ok(ref('ApiStand'), 'Точка создана'), 400: fail('Неверные данные', ['outside_map', 'no_georeference', 'bad_phantom']) }) },
  '/api/v1/stands/off-stand/{id}': { delete: op(STANDS, 'Убрать точку. С закрытием вызова она убирается сама', { parameters: [pathId('id точки')] }, { 200: ok(removed), 404: fail('Нет такой точки', ['unknown_stand']), 409: fail('На точке открыт вызов', ['stand_has_call']) }) },

  '/api/v1/road-blocks': {
    get: op(ROAD_BLOCKS, 'Действующие перекрытия дорог и стоянок с данными источника (A-SMGCS / ГЛОНАСС) и статусом архитектурного байпаса', { parameters: [q('kind', 'ROAD, STAND'), q('for', 'ALL, VEHICLE, WALK'), q('source', 'A_SMGCS, GLONASS_TELEMATICS, NOTAM, MANUAL'), ...paging] }, { 200: ok(ref('ApiRoadBlocksResponse')) }),
    post: op(ROAD_BLOCKS, 'Зафиксировать перекрытие участка перрона или стоянки (A-SMGCS Cat 011/012, телематика ГЛОНАСС, NOTAM, ремонт)', { parameters: [idem], requestBody: body(ref('ApiRoadBlockInput'), false) }, { 201: ok(ref('ApiRoadBlockCreateResponse'), 'Перекрытие создано'), 400: fail('Неверные данные', ['bad_closure_targets', 'bad_command', 'unknown_stand']) })
  },
  '/api/v1/road-blocks/{id}': {
    delete: op(ROAD_BLOCKS, 'Снять перекрытие (открыть участок/стоянку) с пересчётом маршрутов', { parameters: [pathId('ID перекрытия (CL-...)')] }, { 200: ok(ref('ApiRoadBlockDeleteResponse')), 404: fail('Нет такого перекрытия', ['unknown_closure']) })
  },
  '/api/v1/road-blocks/telematics': {
    get: op(ROAD_BLOCKS, 'Состояние источников данных: радар обзора летного поля A-SMGCS (ASTERIX Cat 011/012), телематика ГЛОНАСС-трекеров спецтехники и готовность обходных коридоров (МТК под ВПП, галереи)', {}, { 200: ok(ref('ApiTelematicsStatus')) }),
    post: op(ROAD_BLOCKS, 'Приём телеметрии: калибровка скоростей потока по ребрам графа от трекеров ГЛОНАСС или события радара A-SMGCS', { parameters: [idem], requestBody: body(ref('ApiTelematicsInput')) }, { 200: ok(ref('ApiTelematicsResponse')), 400: fail('Неверные данные', ['bad_telematics_source', 'bad_command']) })
  },
  '/api/v1/road_block': {
    get: op(ROAD_BLOCKS, 'Алиас /api/v1/road-blocks: список перекрытий и статус байпаса', { parameters: [q('kind', 'ROAD, STAND'), q('for', 'ALL, VEHICLE, WALK'), q('source', 'A_SMGCS, GLONASS_TELEMATICS, NOTAM, MANUAL'), ...paging] }, { 200: ok(ref('ApiRoadBlocksResponse')) }),
    post: op(ROAD_BLOCKS, 'Алиас /api/v1/road-blocks: фиксация перекрытия (A-SMGCS / ГЛОНАСС / NOTAM)', { parameters: [idem], requestBody: body(ref('ApiRoadBlockInput'), false) }, { 201: ok(ref('ApiRoadBlockCreateResponse'), 'Перекрытие создано'), 400: fail('Неверные данные', ['bad_closure_targets', 'bad_command', 'unknown_stand']) })
  },
  '/api/v1/road_block/{id}': {
    delete: op(ROAD_BLOCKS, 'Алиас /api/v1/road-blocks/{id}: снять перекрытие', { parameters: [pathId('ID перекрытия (CL-...)')] }, { 200: ok(ref('ApiRoadBlockDeleteResponse')), 404: fail('Нет такого перекрытия', ['unknown_closure']) })
  },

  '/api/v1/faults': {
    get: op(CATALOG, 'Поиск по каталогу неисправностей, в том числе бытовыми словами', { parameters: [q('q', 'Что искать'), q('ata', 'Глава ATA'), q('category', 'A, B1, B2'), ...paging] }, { 200: ok(list(ref('ApiFault'))) }),
    post: op(CATALOG, 'Новая позиция: достаточно названия, главы ATA и категории', { parameters: [idem], requestBody: body(ref('ApiFaultInput')) }, { 201: ok(ref('ApiFault'), 'Добавлена'), ...faultErrors })
  },
  '/api/v1/faults/import': { post: op(CATALOG, 'Загрузить свой каталог, до 500 позиций: новые добавляются, известные по id обновляются. Повтор безопасен', { requestBody: body(obj({ items: arr(ref('ApiFaultInput')) }, ['items'])) }, { 200: ok(obj({ applied: int, created: int, updated: int, rejected: arr(obj({ index: int, id: str, error: str })) })), 400: fail('Неверные данные', ['bad_fault']) }) },
  '/api/v1/faults/{id}': {
    get: op(CATALOG, 'Позиция каталога', { parameters: [pathId('Код позиции')] }, { 200: ok(ref('ApiFault')), ...noFault }),
    patch: op(CATALOG, 'Изменить позицию: действует на новые вызовы, идущие не пересчитываются', { parameters: [pathId('Код позиции')], requestBody: body(ref('ApiFaultInput')) }, { 200: ok(ref('ApiFault')), ...noFault, 400: faultErrors[400] }),
    delete: op(CATALOG, 'Убрать из каталога этой смены', { parameters: [pathId('Код позиции')] }, { 200: ok(removed), ...noFault })
  },

  '/api/v1/parts': { get: op(PARTS, 'Всё по ЗИП одним запросом: склады, номенклатура с остатками, шаттлы, идущие доставки', {}, { 200: ok(ref('ApiParts')) }) },
  '/api/v1/parts/stores': { get: op(PARTS, 'Склады: сколько наименований и единиц, какие шаттлы приписаны', {}, { 200: ok(list(ref('ApiPartStore'))) }) },
  '/api/v1/parts/items': { get: op(PARTS, 'Номенклатура: остаток по складам, в каких неисправностях нужна, какие вызовы ждут', { parameters: [q('q', 'Часть названия или каталожного номера'), q('store', 'id или название склада: только то, что там есть'), q('inStock', 'true — есть на складах, false — нет'), ...paging] }, { 200: ok(list(ref('ApiPartItem'))), 400: fail('Неверный параметр', ['bad_query']) }) },
  '/api/v1/parts/items/{part}': {
    get: op(PARTS, 'Деталь', { parameters: [partParam] }, { 200: ok(ref('ApiPartItem')), ...noPart }),
    patch: op(PARTS, 'Закрепить за деталью каталожный номер (P/N); null снимает. Дальше склад работает по нему', { parameters: [partParam], requestBody: body(obj({ partNumber: { type: 'string', nullable: true, example: '28-1234-5' } }, ['partNumber'])) }, { 200: ok(ref('ApiPartItem')), 400: fail('Неверный номер', ['bad_part_number']), ...noPart, 409: fail('Номер уже закреплён за другой деталью', ['part_number_taken']) })
  },
  '/api/v1/parts/stock': { put: op(PARTS, 'Свободные остатки от склада, до 500 позиций. Заявки, ждущие деталь, сразу её получают. Плохие строки не мешают остальным', { requestBody: body(obj({ items: arr(obj({ store: { type: 'string', description: 'id или название склада' }, partName: str, partNumber: { type: 'string', description: 'Вместо partName, если номер закреплён' }, qty: int }, ['store', 'qty'])) }, ['items'])) }, { 200: ok(obj({ applied: int, rejected: rejectedRows, notInCatalog: { type: 'array', items: str, description: 'Принятые детали, которых нет в каталоге: возможно, названия у систем расходятся' } })), 400: fail('Неверные данные', ['bad_stock']) }) },
  '/api/v1/parts/stock/movements': { post: op(PARTS, 'Движения склада: приход и выдача относительно текущего остатка, до 500. Выдать больше, чем есть, нельзя. Используйте Idempotency-Key: повтор иначе посчитается дважды', { parameters: [idem], requestBody: body(obj({ items: arr(obj({ store: { type: 'string', description: 'id или название склада' }, partName: str, partNumber: { type: 'string', description: 'Вместо partName, если номер закреплён' }, delta: { type: 'integer', description: 'Плюс — приход, минус — выдача' } }, ['store', 'delta'])) }, ['items'])) }, { 200: ok(obj({ applied: int, rejected: rejectedRows, stock: arr(obj({ store: str, partName: str, qty: int })) })), 400: fail('Неверные данные', ['bad_movements']) }) },
  '/api/v1/parts/deliveries': { get: op(PARTS, 'Доставки деталей к бортам: как едет, кто везёт, когда будет', { parameters: [q('state', 'open — идущие, all — все за смену'), q('callId', 'Номер вызова'), ...paging] }, { 200: ok(list(ref('ApiPartDelivery'))), 400: fail('Неверный параметр', ['bad_query']) }) },
  '/api/v1/shuttles': { get: op(PARTS, 'Шаттлы ЗИП: что делают, что везут, где находятся', {}, { 200: ok(list(ref('ApiShuttle'))) }) },
  '/api/v1/shuttles/{id}': { get: op(PARTS, 'Шаттл', { parameters: [pathId('Номер шаттла')] }, { 200: ok(ref('ApiShuttle')), 404: fail('Нет шаттла', ['unknown_shuttle']) }) },

  '/api/v1/vehicles': { get: op(VEHICLES, 'Машины и спецтехника поимённо: позывной, вид, у кого, где', { parameters: [q('type', 'SERVICE, ASSIGNED или вид спецтехники: см. /reference'), q('state', 'FREE, IN_USE'), q('parking', 'id автопарка'), ...paging] }, { 200: ok(list(ref('ApiVehicle'))) }) },
  '/api/v1/vehicles/availability': { get: op(VEHICLES, 'Сколько свободно по видам', {}, { 200: ok(list(ref('ApiVehicleAvailability'))) }) },
  '/api/v1/vehicles/{callsign}': { get: op(VEHICLES, 'Машина по позывному', { parameters: [pathParam('callsign', 'Позывной, например АВ-12')] }, { 200: ok(ref('ApiVehicle')), 404: fail('Нет машины', ['unknown_vehicle']) }) },

  '/api/v1/anomalies': { get: op(ANOMALIES, 'Аномалии смены: долгая очередь, нет ответа, стоит маршрут, нет допущенных или техники, потерян GPS. Появление и снятие приходят событиями anomaly.raised и anomaly.resolved', { parameters: [q('kind', 'Вид аномалии: см. /reference'), q('severity', 'red, amber'), q('callId', 'Номер вызова'), q('worker', 'id или табельный номер'), ...paging] }, { 200: ok(list(ref('ApiAnomaly'))), 400: fail('Неверный параметр', ['bad_query']) }) },

  '/api/v1/shift': { get: op(SHIFT, 'Сводка смены: вызовы, риск по нормативу, люди, шаттлы', {}, { 200: ok(ref('ApiShift')) }) },
  '/api/v1/shift/report': { get: op(SHIFT, 'Итоги смены на сейчас: те же показатели, что в архиве после закрытия', {}, { 200: ok(ref('ApiShiftReport')) }) },
  '/api/v1/shift/weather': { put: op(SHIFT, 'Погода смены: меняет скорость движения и маршруты', { requestBody: body(obj({ mode: oneOf('CLEAR', 'RAIN', 'BLIZZARD', 'ICE', 'FOG'), source: { type: 'string', description: 'Откуда сведения: попадает в журнал' } }, ['mode'])) }, { 200: ok(obj({ mode: str, source: str })), 400: fail('Неверные данные', ['bad_weather']) }) },
  '/api/v1/emergency': {
    get: op(EMERGENCY, 'Действующая ЧС с перекличкой поимённо и завершённые за смену', {}, { 200: ok(obj({ active: { allOf: [ref('ApiEmergency')], nullable: true }, history: arr(ref('ApiEmergency')) })) }),
    post: op(EMERGENCY, 'Объявить ЧС: люди из зоны получают тревогу с маршрутом до укрытия, вызовы в зоне на паузе без штрафа по нормативу. zone — ALL, NORTH, SOUTH или круг {lat, lon, radiusM} / {x, y, radiusM}, радиус 50–3000 м', {
      parameters: [idem],
      requestBody: body({ ...obj({ kind: oneOf('AIR', 'FIRE', 'BOMB', 'STORM'), zone: { oneOf: [oneOf('ALL', 'NORTH', 'SOUTH'), obj({ lat: num, lon: num, radiusM: num }), obj({ x: num, y: num, radiusM: num })] }, reason: { type: 'string', description: 'От кого сигнал: попадает на телефоны и в журнал' } }, ['kind']), example: { kind: 'AIR', zone: 'ALL', reason: 'Режим «Ковёр»' } })
    }, { 201: ok(ref('ApiEmergency'), 'Объявлена'), 400: fail('Неверные данные', ['bad_emergency', 'no_georeference']), 409: fail('ЧС уже объявлена', ['emergency_active']) })
  },
  '/api/v1/emergency/clear': {
    post: op(EMERGENCY, 'Отбой ЧС: вызовы снова в подборе (AOG первыми), люди из укрытий — на базы. Возвращает завершённую ЧС с итогами переклички', { parameters: [idem] }, { 200: ok(ref('ApiEmergency')), 409: fail('Действующей ЧС нет', ['no_emergency']) })
  },
  '/api/v1/shift/journal': { get: op(AUDIT, 'Журнал идущей смены: команды, решения, события', { parameters: journalParams }, { 200: ok(list(ref('ApiJournalRow'))), 400: fail('Неверный параметр', ['bad_query']) }) },
  '/api/v1/regulation': {
    get: op(SHIFT, 'Регламент: действующие значения и описание параметров', {}, { 200: ok(ref('ApiRegulation')) }),
    patch: op(SHIFT, 'Изменить регламент: только нужные параметры. Значение вне пределов приводится к ближайшему допустимому', { requestBody: body({ type: 'object', additionalProperties: true, example: { slaMinutes: 20 } }) }, { 200: ok(ref('ApiRegulation')), 400: fail('Неверные данные', ['bad_regulation']) })
  },
  '/api/v1/vehicle-parks': {
    get: op(SHIFT, 'Автопарки: машины и спецтехника, сколько свободно', {}, { 200: ok(list(ref('ApiVehiclePark'))) }),
    patch: op(SHIFT, 'Изменить парк: занятые машины остаются в рейсах', { requestBody: body(obj({ items: arr(obj({ id: str, capacity: int, kinds: { type: 'object', additionalProperties: { type: 'integer' } } }, ['id'])) }, ['items'])) }, { 200: ok(list(ref('ApiVehiclePark'))), 400: fail('Неверные данные', ['unknown_parking', 'bad_shift']) })
  },

  '/api/v1/shifts': { get: op(AUDIT, 'Архив: закрытые смены с итогами, новые первыми', { parameters: [q('limit', 'Сколько смен', { type: 'integer', default: 30, maximum: 100 })] }, { 200: ok(list(ref('ApiClosedShift'))) }) },
  '/api/v1/shifts/{code}': { get: op(AUDIT, 'Закрытая смена: итоги и вызовы в том же виде, что и в идущей', { parameters: [shiftCode] }, { 200: ok({ allOf: [ref('ApiClosedShift'), obj({ calls: arr(ref('ApiCall')) })] }), ...notFound }) },
  '/api/v1/shifts/{code}/journal': { get: op(AUDIT, 'Журнал закрытой смены', { parameters: [shiftCode, ...journalParams] }, { 200: ok(list(ref('ApiJournalRow'))), ...notFound }) },

  '/api/v1/alerts': { get: op(EVENTS, 'Что требует вмешательства сейчас: риск и нарушение норматива, нет детали', {}, { 200: ok(list(ref('ApiAlert'))) }) },
  '/api/v1/events': { get: op(EVENTS, 'Лента событий. wait — длинный опрос для сетей без входящих соединений. resync: true — часть событий потеряна, сверьтесь по /calls', { parameters: [q('cursor', 'nextCursor из прошлого ответа', { type: 'integer' }), q('limit', 'Сколько событий', { type: 'integer', default: 100, maximum: 500 }), q('wait', 'Ждать новых событий, секунд', { type: 'integer', default: 0, maximum: 30 })] }, { 200: ok(ref('ApiEventPage')) }) },
  '/api/v1/webhooks': {
    get: op(EVENTS, 'Вебхуки и типы событий', {}, { 200: ok(list(ref('ApiWebhook'), { eventTypes: arr(str) })) }),
    post: op(EVENTS, 'Подписать адрес. Запрос подписан: X-LineOps-Signature = sha256=HMAC(секрет, `${X-LineOps-Timestamp}.${тело}`). Секрет показывается один раз', { requestBody: body(obj({ url: str, events: arr(str) }, ['url'])) }, { 201: ok(obj({ id: str, url: str, events: arr(str), secret: str }), 'Создан'), 400: fail('Неверные данные', ['bad_webhook_url', 'bad_webhook_events', 'webhook_private_address', 'webhook_unresolved']), 409: fail('Уже максимум вебхуков', ['too_many_webhooks']) })
  },
  '/api/v1/webhooks/{id}': { delete: op(EVENTS, 'Удалить вебхук', { parameters: [pathId()] }, { 200: ok(removed), 404: fail('Нет вебхука', ['unknown_webhook']) }) },
  '/api/v1/webhooks/{id}/test': { post: op(EVENTS, 'Отправить проверочное событие и вернуть результат', { parameters: [pathId()] }, { 200: ok(obj({ delivered: bool, status: { type: 'integer', nullable: true }, error: { type: 'string', nullable: true } })), 404: fail('Нет вебхука', ['unknown_webhook']) }) },

  '/api/v1/access': {
    get: op(ACCESS, 'Текущий режим доступа к API: строгий по ключам или открытый', {}, { 200: ok(obj({ openAccess: bool, activeKeysCount: int, allowedScopes: arr(str) })) }),
    post: op(ACCESS, 'Переключить режим доступа: строгий по ключам или открытый', { requestBody: body(obj({ openAccess: bool }, ['openAccess'])) }, { 200: ok(obj({ openAccess: bool })) })
  },

  '/api/v1/keys': {
    get: op(ACCESS, 'Ключи (начальник смены, по токену)', {}, { 200: ok(list(ref('ApiKey'), { scopes: arr(str) })) }),
    post: op(ACCESS, 'Выпустить ключ. Показывается один раз, в базе хэш', { requestBody: body(obj({ name: str, scopes: arr(str), expiresInDays: int }, ['name'])) }, { 201: ok(obj({ id: str, name: str, scopes: arr(str), key: str }), 'Создан'), 400: fail('Неверные данные', ['bad_key_name', 'bad_scope', 'bad_key_expiry']), 409: fail('Уже максимум ключей', ['too_many_keys']) })
  },
  '/api/v1/keys/{id}': { delete: op(ACCESS, 'Отозвать ключ', { parameters: [pathId()] }, { 200: ok(removed), 404: fail('Нет ключа', ['unknown_key']) }) },
  '/api/v1/keys/{id}/rotate': { post: op(ACCESS, 'Заменить секрет: старый перестаёт действовать, права и привязка сохраняются', { parameters: [pathId()] }, { 200: ok(obj({ id: str, name: str, scopes: arr(str), key: str })), 404: fail('Нет ключа', ['unknown_key']) }) },

  '/api/v1/sessions': {
    get: op(SESSIONS, 'Список активных сессий и устройств системы', {}, {
      200: ok(obj({
        summary: obj({ totalSessions: int, onlineSessions: int, activeDesks: int, activeEngineers: int, activeApiClients: int, devicesCount: int }),
        sessions: arr(obj({ sid: str, role: str, login: str, workerId: { type: 'string', nullable: true }, workerName: { type: 'string', nullable: true }, room: { type: 'string', nullable: true }, dev: { type: 'string', nullable: true }, devName: { type: 'string', nullable: true }, deviceKind: str, ip: str, isOnline: bool, status: str, createdAt: num, lastSeenAt: num, activeSockets: int, apiCalls: int })),
        devices: arr(obj({ dev: str, devName: str, kind: str, isOnline: bool, firstSeenAt: num, lastSeenAt: num, lastLogin: str, lastIp: str, sessionsCount: int }))
      }))
    })
  },
  '/api/v1/sessions/{id}/revoke': {
    post: op(SESSIONS, 'Принудительно отозвать сессию и отключить связанные клиенты', { parameters: [pathId('ID сессии (sid)')] }, {
      200: ok(obj({ ok: bool, sid: str }))
    })
  }
};
