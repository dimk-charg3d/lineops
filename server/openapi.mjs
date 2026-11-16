/**
 * Спецификация API LineOps (OpenAPI 3.0.3). Отдаётся сервером на
 * GET /api/openapi.json и страницей /api/docs; docs/tech/openapi.json — её копия,
 * которую пишет npm run docs:openapi. Тест server/api.test.mjs сверяет пути
 * и права доступа с таблицей маршрутов app.mjs.
 */

import { readFileSync, existsSync } from 'node:fs';
import { integrationPaths, integrationSchemas, integrationTags, INTEGRATION_INTRO } from './integration/openapi.mjs';

const swaggerCssUrl = new URL('./vendor/swagger-ui/swagger-ui.css', import.meta.url);
const swaggerJsUrl = new URL('./vendor/swagger-ui/swagger-ui-bundle.js', import.meta.url);

export const swaggerCss = existsSync(swaggerCssUrl) ? readFileSync(swaggerCssUrl, 'utf-8') : '';
export const swaggerJs = existsSync(swaggerJsUrl) ? readFileSync(swaggerJsUrl, 'utf-8') : '';

const ref = name => ({ $ref: `#/components/schemas/${name}` });
const json = (schema, description = 'OK') => ({ description, content: { 'application/json': { schema } } });
const err = (description, codes) => ({
  description: `${description}. Коды: ${codes.join(', ')}`,
  headers: { 'X-Request-Id': { $ref: '#/components/headers/RequestId' } },
  content: { 'application/json': { schema: ref('Error') } }
});
const ok = (schema, description) => ({ ...json(schema, description), headers: { 'X-Request-Id': { $ref: '#/components/headers/RequestId' } } });
const desk = [{ bearer: [] }];
const DESK_401 = err('Нет токена диспетчерской или он просрочен', ['unauthorized']);
const BAD_QUERY = err('Неверный параметр', ['bad_query']);

const journalParams = [{ $ref: '#/components/parameters/limit' }, { $ref: '#/components/parameters/after' }, { $ref: '#/components/parameters/before' }];

export const openapiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'LineOps API',
    version: '1.2.0',
    description: [
      'API сервера смены LineOps — диспетчеризация оперативного ТО воздушных судов на перроне.',
      '',
      INTEGRATION_INTRO,
      '',
      '**Смены.** Каждая диспетчерская работает в своей смене с кодом из 4 знаков. Токен входа несёт код смены, и все журналы читаются только своей смены.',
      '',
      '**Токен.** `POST /api/login` или `POST /api/rooms` возвращают `token` (HMAC-SHA256, 12 ч). Он передаётся в `Authorization: Bearer …` и в первом сообщении WebSocket.',
      '',
      '**Ошибки** всегда одного вида: `{ "error": "код", "message": "текст", "requestId": "…" }`. Код — для программы, текст — для человека, requestId — для поиска в журнале работы сервера.',
      '',
      '**X-Request-Id.** Можно прислать свой (6–64 символа `[A-Za-z0-9_.-]`), иначе сервер создаст. Он возвращается в каждом ответе и стоит в строке журнала.',
      '',
      '**WebSocket `/ws`** (не описывается OpenAPI):',
      '1. клиент → `{t:"auth", token}`; за 5 с не прислал — закрытие 4001;',
      '2. сервер → `{t:"ready", role, workerId, room}`, затем `{t:"state"}` (диспетчерская, целиком) или `{t:"snapshot"}` (инженер, только своё);',
      '3. клиент → `{t:"cmd", id, cmd:{type,…}}`, сервер → `{t:"ack", id, ok}` или при отказе `{t:"ack", id, ok:false, error:"код", message:"текст по-русски"}`;',
      '4. раз в 15 с сервер шлёт ping и `{t:"hb"}`; нет pong за круг — закрытие (1006). Клиент, не получавший ничего 35 с, переподключается сам;',
      '5. коды закрытия: 4001 нет входа, 4003 неверный токен, 4004 сотрудника нет в смене, 4410 смена закрыта, 1008 поток сообщений, 1009 слишком большое сообщение.',
      '',
      'Команды: CREATE_CALL, CANCEL_CALL (с причиной), PROMOTE_AOG, SET_PRIORITY, RESPOND, WITHDRAW, UPDATE_WORKER, MOVE_WORKER, ADD_WORKER (анкета: ФИО, должность, категория, база, транспорт, телефон), REMOVE_WORKER, RUN_SCENARIO, SET_WEATHER, SET_SPEED, SET_PAUSED, SET_MANUAL_ACK, SET_AIRFIELD, CONFIGURE_SHIFT, SET_REGULATION, PLACE_PHANTOM и REMOVE_PHANTOM (борт вне стоянки: точка на поле, вызов на неё — обычный CREATE_CALL) (параметры смены: норматив, AOG или норматив, ожидание ответа, правила назначения, скорости, экономика — только изменённые поля); только начальник смены — MANUAL_ASSIGN, UNASSIGN, SET_FAULT_CATALOG (правка позиции каталога), ADD_FAULT, REMOVE_FAULT, RESET_FAULT_CATALOG (каталог этой смены: правки действуют на новые вызовы) и SET_TASK_REQUIRED_CREW (состав идущего вызова; rebuild — явно пересобрать бригаду), SET_VEHICLE_PARK (парк по автопаркам и видам техники); инженер — только RESPOND и WITHDRAW по своим вызовам и SET_PRIORITY: объявить AOG на своём вызове или вернуть прежний приоритет (автора и сотрудника ставит сервер). Отказы: forbidden, shift_lead_only, unknown_command, bad_command, bad_task, unknown_stand, duplicate_task, not_yours, not_pending, not_accepted, unknown_task, bad_priority, bad_speed, bad_weather, bad_shift, bad_regulation, bad_fault, bad_task_crew, bad_phantom, engine_error. Каждый отказ записывается в журнал смены (command_rejected).',
      '',
      '**Пределы сокета.** До входа и от инженера — сообщения до 64 КБ, от диспетчерской — до 2 МБ (схема аэродрома); больше — закрытие 1009. Частота: диспетчерская — пачка до 300 сообщений, дальше 30 в секунду; инженер — 60 и 5 в секунду. Сверх этого — `{t:"ack", ok:false, error:"rate_limited"}`; 500 отброшенных за 10 с — закрытие 1008.'
    ].join('\n')
  },
  servers: [
    { url: '..', description: 'Этот сервер (относительно адреса спецификации — работает и под /lineops/)' },
    { url: 'http://localhost:8787', description: 'Локальная разработка (npm run server)' }
  ],
  tags: [
    { name: 'Служебное', description: 'Живость, метрики, описание API' },
    { name: 'Вход', description: 'Смены и токены' },
    { name: 'Журнал смены', description: 'Что произошло в смене и кто это сделал (база данных)' },
    { name: 'Смена', description: 'Действия диспетчерской вне WebSocket' },
    { name: 'LineOps Copilot AI', description: 'Интеллектуальный анализ дефектов, MEL и поддержка диспетчера' },
    ...integrationTags
  ],
  paths: {
    '/healthz': {
      get: { tags: ['Служебное'], summary: 'Проверка живости для контейнера', responses: { 200: { description: 'Сервер отвечает', content: { 'text/plain': { schema: { type: 'string', example: 'ok\n' } } } } } }
    },
    '/api/health': {
      get: {
        tags: ['Служебное'], summary: 'Состояние сервера: смены, подключения, версия',
        parameters: [{ name: 'room', in: 'query', schema: { type: 'string', example: 'K7Q2' }, description: 'Добавить сведения об этой смене — только с токеном этой же смены (Authorization: Bearer); без него параметр не действует' }],
        responses: { 200: ok(ref('Health')) }
      }
    },
    '/api/metrics': {
      get: {
        tags: ['Служебное'], summary: 'Метрики в формате Prometheus',
        description: 'HTTP-запросы по маршрутам и кодам, время ответа (гистограмма), команды (принятые / отклонённые по кодам), решения назначения, входы, WebSocket, открытые смены, память процесса. Личных данных и идентификаторов вызовов в метках нет.',
        responses: { 200: { description: 'Текст Prometheus 0.0.4', content: { 'text/plain': { schema: { type: 'string', example: 'lineops_commands_total{code="",result="ok"} 42\n' } } } } }
      }
    },
    '/api/openapi.json': {
      get: { tags: ['Служебное'], summary: 'Эта спецификация', responses: { 200: json({ type: 'object' }) } }
    },
    '/api/docs': {
      get: { tags: ['Служебное'], summary: 'Страница с описанием API (Swagger UI)', responses: { 200: { description: 'HTML', content: { 'text/html': { schema: { type: 'string' } } } } } }
    },
    '/api/docs/swagger-ui.css': {
      get: { tags: ['Служебное'], summary: 'Стили Swagger UI', responses: { 200: { description: 'CSS', content: { 'text/css': { schema: { type: 'string' } } } } } }
    },
    '/api/docs/swagger-ui-bundle.js': {
      get: { tags: ['Служебное'], summary: 'Скрипт Swagger UI', responses: { 200: { description: 'JavaScript', content: { 'application/javascript': { schema: { type: 'string' } } } } } }
    },
    '/api/rooms': {
      post: {
        tags: ['Вход'], summary: 'Новая смена и вход диспетчером (только открытый стенд)',
        description: 'Необязательное тело `{resume: "K7Q2"}` — код смены, которую вело это рабочее место: идущая смена открывается снова, а прерванная (вкладку закрыли, сервер остановили, смену вытеснили; не кнопкой «Завершить») и недавняя (до суток), в которой были вызовы, продолжается с итогового состояния в новой смене. В ответе `resumed` (`live` или `archive`) и `resumedFrom`.',
        requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', properties: { resume: { type: 'string', example: 'K7Q2' } } } } } },
        responses: {
          200: ok(ref('Session')),
          403: err('Стенд закрыт', ['login_required']),
          429: err('Лимит попыток: 10 в минуту с адреса; не больше 3 открытых смен с адреса', ['too_many_attempts', 'too_many_rooms']),
          503: err('Нет мест для смены', ['no_free_rooms'])
        }
      }
    },
    '/api/rooms/close': {
      post: {
        tags: ['Вход'], summary: 'Завершить свою смену', security: desk,
        responses: { 200: ok({ type: 'object', properties: { ok: { type: 'boolean' } } }), 401: DESK_401, 404: err('Смена уже закрыта', ['room_closed']) }
      }
    },
    '/api/logout': {
      post: {
        tags: ['Вход'], summary: 'Выйти: токен перестаёт действовать на сервере, открытые сокеты закрываются (любая роль)', security: desk,
        responses: { 200: ok({ type: 'object', properties: { ok: { type: 'boolean' } } }), 401: DESK_401 }
      }
    },
    '/api/role': {
      post: {
        tags: ['Вход'], summary: 'Переключить рабочее место: диспетчер ↔ начальник смены', security: desk,
        description: 'Один аккаунт и одна смена, меняется только роль токена. Доступно и зарегистрированным пользователям, и встроенным учётным записям. Тело `{role, refreshToken?}`: роль `DISPATCHER` для экрана диспетчера или `SHIFT_LEAD` для кабинета. Старая пара токенов отзывается; возвращается новая пара с той же сменой.',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object', required: ['role'], properties: {
            role: { type: 'string', enum: ['DISPATCHER', 'SHIFT_LEAD'] },
            refreshToken: { type: 'string', description: 'Прежний токен продления: сервер отзовёт его вместе с рабочим' }
          } } } }
        },
        responses: {
          200: ok(ref('Session')),
          400: err('Неверная роль', ['bad_role', 'bad_json', 'too_large']),
          401: DESK_401,
          410: err('Смена уже закрыта', ['room_closed'])
        }
      }
    },
    '/api/refresh': {
      post: {
        tags: ['Вход'], summary: 'Продлить вход: новая пара токенов по токену продления',
        description: 'Тело `{refreshToken}`. Токен продления одноразовый (при продлении отзывается), живёт 30 дней у диспетчерской и 12 часов у инженера. Смена закрылась сама (простой, переход на другой аэропорт) — поднимается под тем же кодом; закрыта кнопкой «Завершить смену» — 410.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['refreshToken'], properties: { refreshToken: { type: 'string' } } } } } },
        responses: {
          200: ok(ref('Session')),
          401: err('Токен продления неверен, просрочен или уже использован', ['unauthorized']),
          410: err('Смену не поднять', ['room_closed', 'unknown_worker']),
          429: err('Лимит попыток', ['too_many_attempts'])
        }
      }
    },
    '/api/rooms/airport': {
      post: {
        tags: ['Вход'], summary: 'Смена аэропорта: у каждого аэропорта свой код смены', security: desk,
        description: 'Тело `{key, hint}`: ключ аэропорта (`SVO` или `CUSTOM:…` — отпечаток схемы) и код, который клиент помнит за этим аэропортом. Возвращается идущая смена этого аэропорта, закрытая сама — под тем же кодом (`airport.how: reopened`), иначе новая (`created`; схему клиент присылает командой SET_AIRFIELD). Прежняя смена закрывается, как только от неё отключаются, и ждёт возвращения.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['key'], properties: { key: { type: 'string', example: 'SVO' }, hint: { type: 'string', example: 'K7Q2' } } } } } },
        responses: {
          200: ok(ref('Session')),
          400: err('Неверный ключ аэропорта', ['bad_airport']),
          401: DESK_401,
          429: err('Не больше 2 смен на пользователя и 3 на адрес', ['too_many_rooms']),
          503: err('Нет мест для смены', ['no_free_rooms'])
        }
      }
    },
    '/api/scene': {
      get: {
        tags: ['Смена'], summary: 'Полигон смены для навигатора инженера (любая роль со сменой)',
        description: 'Для Шереметьево (`mode: SVO`) элементы пусты: карта строится в приложении. Для своего полигона (`CUSTOM`) — элементы и связи, из которых строится схема под маршрутом. `rev` растёт с каждой заменой полигона; тот же ключ приходит инженеру в снимке (`airfield.key`).',
        security: desk,
        responses: {
          200: ok({ type: 'object', properties: { mode: { type: 'string', enum: ['SVO', 'CUSTOM'] }, rev: { type: 'integer' }, elements: { type: 'array', items: { type: 'object' } }, connections: { type: 'array', items: { type: 'object' } } } }),
          401: DESK_401, 410: err('Смена закрыта', ['room_closed'])
        }
      }
    },
    '/api/requests': {
      post: {
        tags: ['Вход'], summary: 'Заявка о неисправности извне: пилот, экипаж, наземная служба, система авиакомпании',
        description: 'Открыт по коду смены. Заявка попадает в разбор диспетчерской: вызов создаёт диспетчер, инженера и AOG назначить этим запросом нельзя.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['room', 'source', 'standId', 'text'], properties: {
          room: { type: 'string', example: 'K7Q2' }, source: { type: 'string', enum: ['PILOT', 'CABIN_CREW', 'GROUND_STAFF', 'OCC'] }, standId: { type: 'string' },
          text: { type: 'string', description: 'Описание своими словами, 3–500 символов' }, reporter: { type: 'string' }, tailNumber: { type: 'string' }, flight: { type: 'string' }
        } } } } },
        responses: { 200: ok({ type: 'object', properties: { id: { type: 'string' } } }), 400: err('Неверные данные', ['bad_text', 'bad_source', 'unknown_stand', 'bad_tail']), 404: err('Смены нет', ['room_closed']), 429: err('Слишком много запросов', ['too_many_requests']) }
      }
    },
    '/api/requests/form': {
      get: {
        tags: ['Вход'], summary: 'Стоянки смены для формы заявки',
        parameters: [{ name: 'room', in: 'query', required: true, schema: { type: 'string' } }],
        responses: { 200: ok({ type: 'object', properties: { stands: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' } } } } } }), 404: err('Смены нет', ['room_closed']), 429: err('Слишком много запросов', ['too_many_requests']) }
      }
    },
    '/api/requests/status': {
      get: {
        tags: ['Вход'], summary: 'Что стало с заявкой: разобрана ли, назначен ли инженер',
        parameters: [{ name: 'room', in: 'query', required: true, schema: { type: 'string' } }, { name: 'id', in: 'query', required: true, schema: { type: 'string' } }],
        responses: { 200: ok({ type: 'object', properties: { id: { type: 'string' }, status: { type: 'string', enum: ['NEW', 'ACCEPTED', 'REJECTED'] }, rejectReason: { type: 'string' }, call: { type: 'object', properties: { status: { type: 'string' }, engineerAssigned: { type: 'boolean' } } } } }), 404: err('Нет смены или заявки', ['room_closed', 'unknown_request']), 429: err('Слишком много запросов', ['too_many_requests']) }
      }
    },
    '/api/workers': {
      get: {
        tags: ['Вход'], summary: 'Сотрудники смены — для экрана входа инженера',
        description: 'Открыт без входа: инженер выбирает себя из списка. Защита от перебора кодов смены — пределы с одного адреса: 120 запросов в минуту и 30 промахов (несуществующих кодов) за 10 минут.',
        parameters: [{ name: 'room', in: 'query', required: true, schema: { type: 'string', example: 'K7Q2' } }],
        responses: { 200: ok({ type: 'array', items: ref('WorkerBrief') }), 404: err('Смены нет', ['room_closed']), 429: err('Предел запросов с адреса', ['too_many_requests']) }
      }
    },
    '/api/register': {
      post: {
        tags: ['Вход'], summary: 'Регистрация: своя учётная запись, роль и данные смены',
        description: 'Регистрация — выбор роли — данные смены — работа. Начальник смены (`role: SHIFT_LEAD, create: true`) создаёт смену и получает её код и PIN; диспетчер подключается по `room` и `pin`. Сначала проверяется смена, потом создаётся учётная запись: неверный PIN — логин не занят. На открытом стенде — сразу своя смена. Выключается `LINEOPS_REGISTRATION=0`. Логин: 3–32 знака, латиница в нижнем регистре, цифры, `.`, `-`, `_`; пароль не короче 8 знаков. С одного адреса — не больше 10 регистраций в час.',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object', required: ['login', 'password'], properties: { login: { type: 'string', example: 'ivanov' }, password: { type: 'string', minLength: 8 }, role: { type: 'string', enum: ['DISPATCHER', 'SHIFT_LEAD'], description: 'Кем работать в смене; без поля — роль учётной записи' }, create: { type: 'boolean', description: 'Создать смену: только SHIFT_LEAD; код и PIN вернутся в ответе' }, room: { type: 'string', example: 'K7Q2', description: 'Код идущей смены' }, pin: { type: 'string', example: '482913', description: 'PIN смены (при create — свой PIN из 4–8 цифр, иначе выдаётся 6 цифр)' }, device: { type: 'object', description: 'Отпечаток устройства: постоянный случайный номер браузера и описание', properties: { id: { type: 'string' }, label: { type: 'string', example: 'Chrome · Windows' } } } } } } }
        },
        responses: {
          200: ok(ref('Session')),
          400: err('Неподходящий логин, пароль или PIN', ['bad_login', 'weak_password', 'bad_pin', 'bad_json']),
          403: err('Регистрация выключена, неверный PIN смены или создать смену может только начальник', ['registration_closed', 'bad_shift_pin', 'lead_only']),
          409: err('Логин занят или не указана смена', ['login_taken', 'shift_required']),
          410: err('Смены с таким кодом нет', ['room_closed']),
          429: err('Предел попыток или регистраций с адреса', ['too_many_attempts', 'too_many_registrations', 'too_many_rooms']),
          503: err('Нет мест для смены', ['no_free_rooms'])
        }
      }
    },
    '/api/login': {
      post: {
        tags: ['Вход'], summary: 'Вход: диспетчер, начальник смены или инженер',
        description: 'Диспетчер и начальник смены — учётная запись (`dispatcher`, `chief` или своя). На закрытом сервере смену создаёт только начальник (`role: SHIFT_LEAD, create: true`), в ответе код и PIN смены; остальные подключаются по `room` и `pin`. Участник смены возвращается без PIN; без данных смены — в свою идущую, иначе начальнику новая, диспетчеру 409 `shift_required`. Роль переключается через `/api/role`. Инженер — ID сотрудника вида `K7Q2-B1-07` и PIN инженеров или PIN смены. Неизвестный логин отвечает так же долго, как неверный пароль.',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { type: 'object', required: ['login'], properties: { login: { type: 'string', maxLength: 64, example: 'K7Q2-B1-07' }, password: { type: 'string' }, role: { type: 'string', enum: ['DISPATCHER', 'SHIFT_LEAD'], description: 'Кем работать в смене; без поля — роль учётной записи' }, create: { type: 'boolean', description: 'Создать смену: только SHIFT_LEAD; код и PIN вернутся в ответе' }, room: { type: 'string', example: 'K7Q2', description: 'Код идущей смены' }, pin: { type: 'string', example: '482913', description: 'PIN смены (при create — свой PIN из 4–8 цифр, иначе выдаётся 6 цифр)' }, device: { type: 'object', description: 'Отпечаток устройства: постоянный случайный номер браузера и описание', properties: { id: { type: 'string' }, label: { type: 'string', example: 'Chrome · Windows' } } } } } } }
        },
        responses: {
          200: ok(ref('Session')),
          400: err('Тело не JSON или больше 4 КБ', ['bad_json', 'too_large']),
          401: err('Неверный логин или пароль', ['invalid_credentials']),
          403: err('Неверный PIN смены или создать смену может только начальник', ['bad_shift_pin', 'lead_only']),
          409: err('Укажите код и PIN смены', ['shift_required']),
          410: err('Смена закрыта', ['room_closed']),
          429: err('Лимит попыток; не больше 3 открытых смен с адреса', ['too_many_attempts', 'too_many_rooms']),
          503: err('Нет мест для смены', ['no_free_rooms'])
        }
      }
    },
    '/api/account/check': {
      post: {
        tags: ['Вход'], summary: 'Первый шаг входа: проверить пароль и получить свои идущие смены',
        description: 'Смену не открывает. В свои смены (`shifts`) человек возвращается без PIN; `lead` — смену создал он.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['login', 'password'], properties: { login: { type: 'string' }, password: { type: 'string' } } } } } },
        responses: {
          200: ok({ type: 'object', properties: { login: { type: 'string' }, role: { type: 'string' }, shifts: { type: 'array', items: { type: 'object', properties: { code: { type: 'string' }, lead: { type: 'boolean' } } } } } }),
          401: err('Неверный логин или пароль', ['invalid_credentials']),
          429: err('Лимит попыток', ['too_many_attempts'])
        }
      }
    },
    '/api/shift/access': {
      get: {
        tags: ['Вход'], summary: 'Код и PIN своей смены и её участники', security: desk,
        description: 'Начальник сообщает код и PIN диспетчерам; видно всем за пультом этой смены.',
        responses: { 200: ok({ type: 'object', properties: { room: { type: 'string' }, pin: { type: 'string', nullable: true }, members: { type: 'array', items: { type: 'string' } } } }), 401: DESK_401 }
      }
    },
    '/api/journal': {
      get: {
        tags: ['Журнал смены'], summary: 'Служебные события: входы, подключения, отказы команд, тревоги', security: desk, parameters: journalParams,
        responses: { 200: ok({ type: 'array', items: ref('Event') }, 'Новые первыми'), 400: BAD_QUERY, 401: DESK_401 }
      }
    },
    '/api/commands': {
      get: {
        tags: ['Журнал смены'], summary: 'Журнал принятых команд: кто, когда, что приказал', security: desk, parameters: journalParams,
        responses: { 200: ok({ type: 'array', items: ref('Command') }, 'Новые первыми'), 400: BAD_QUERY, 401: DESK_401 }
      }
    },
    '/api/decisions': {
      get: {
        tags: ['Журнал смены'], summary: 'Решения назначения с аудитом', security: desk,
        parameters: [...journalParams, { name: 'task', in: 'query', schema: { type: 'string' }, description: 'Все решения по одному вызову, по порядку' }],
        responses: { 200: ok({ type: 'array', items: ref('Decision') }), 400: BAD_QUERY, 401: DESK_401 }
      }
    },
    '/api/sessions': {
      get: {
        tags: ['Сессии'], summary: 'Список активных сессий и устройств системы',
        security: desk,
        responses: { 200: ok({ type: 'object' }), 401: DESK_401 }
      }
    },
    '/api/sessions/revoke': {
      post: {
        tags: ['Сессии'], summary: 'Принудительно отозвать сессию или доступ устройства',
        security: desk,
        requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { sid: { type: 'string' }, dev: { type: 'string' } } } } } },
        responses: { 200: ok({ type: 'object' }), 400: BAD_QUERY, 401: DESK_401 }
      }
    },
    '/api/shifts': {
      get: {
        tags: ['Архив смен'], summary: 'Закрытые смены с итогами; с code — одна смена с вызовами',
        description: 'Без `code`: закрытые смены, новые первыми, с итогами (вызовы, AOG, отмены, норматив, экономия алгоритма, кто был за пультом). С `code`: итоги и список вызовов смены из её итогового состояния. Хранится последних 100 смен (`LINEOPS_ARCHIVE_KEEP`), старшие удаляются целиком вместе с журналами.',
        security: desk,
        parameters: [
          { name: 'code', in: 'query', schema: { type: 'string', example: 'K7Q2' }, description: 'Код закрытой смены' },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 30 } }
        ],
        responses: { 200: ok({ type: 'object' }), 401: DESK_401, 404: err('Такой закрытой смены нет', ['not_found']) }
      }
    },
    '/api/shifts/timeline': {
      get: {
        tags: ['Архив смен'], summary: 'Лента закрытой смены: команды, решения и события',
        description: 'То же, что `/api/timeline`, но для смены из архива. `format=csv|ndjson|json`.',
        security: desk,
        parameters: [
          { name: 'code', in: 'query', required: true, schema: { type: 'string' } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 1000, default: 200 } },
          { name: 'since', in: 'query', schema: { type: 'integer', minimum: 0 } },
          { name: 'kinds', in: 'query', schema: { type: 'string', default: 'command,decision,event' } },
          { name: 'actor', in: 'query', schema: { type: 'string' } },
          { name: 'format', in: 'query', schema: { type: 'string', enum: ['json', 'csv', 'ndjson'], default: 'json' } }
        ],
        responses: { 200: ok({ type: 'object' }), 401: DESK_401, 404: err('Такой закрытой смены нет', ['not_found']) }
      }
    },
    '/api/shifts/export': {
      get: {
        tags: ['Архив смен'], summary: 'Вся закрытая смена одним файлом',
        description: 'JSON `lineops-shift-archive`: итоги, вызовы, события, команды и решения алгоритма (до 20 000 записей каждого журнала).',
        security: desk,
        parameters: [{ name: 'code', in: 'query', required: true, schema: { type: 'string' } }],
        responses: { 200: ok({ type: 'object' }), 401: DESK_401, 404: err('Такой закрытой смены нет', ['not_found']) }
      }
    },
    '/api/shifts/resume': {
      post: {
        tags: ['Архив смен'], summary: 'Продолжить закрытую смену в новой',
        description: 'Новая смена (с новым кодом) начинается с итогового состояния закрытой: вызовы, сотрудники, часы. Инженеры входят по новому коду. В журнал новой смены пишется `shift_resumed`.',
        security: desk,
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['code'], properties: { code: { type: 'string', example: 'K7Q2' } } } } } },
        responses: { 200: ok(ref('Session')), 401: DESK_401, 404: err('Такой закрытой смены нет или у неё нет итогового состояния', ['not_found']), 503: err('Нет мест для смены', ['no_free_rooms']) }
      }
    },
    '/api/timeline': {
      get: {
        tags: ['Журнал смены'], summary: 'Единая лента смены: команды, решения и события по времени',
        description: 'Три журнала одним списком, новые первыми, с короткой строкой `summary` по-русски. `format=csv` — файл для Excel (разделитель «;»), `format=ndjson` — построчно для загрузки в системы анализа журналов.',
        security: desk,
        parameters: [
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 1000, default: 200 } },
          { name: 'since', in: 'query', schema: { type: 'integer', minimum: 0 }, description: 'Только записи позже этого момента (мс Unix) — для дозагрузки' },
          { name: 'kinds', in: 'query', schema: { type: 'string', default: 'command,decision,event' }, description: 'Какие журналы включить' },
          { name: 'actor', in: 'query', schema: { type: 'string' }, description: 'Только действия этого пользователя или сотрудника' },
          { name: 'format', in: 'query', schema: { type: 'string', enum: ['json', 'csv', 'ndjson'], default: 'json' } }
        ],
        responses: {
          200: {
            description: 'Лента',
            headers: { 'X-Request-Id': { $ref: '#/components/headers/RequestId' } },
            content: {
              'application/json': { schema: ref('Timeline') },
              'text/csv': { schema: { type: 'string' } },
              'application/x-ndjson': { schema: { type: 'string' } }
            }
          },
          400: BAD_QUERY, 401: DESK_401
        }
      }
    },
    '/api/weather/metar': {
      post: {
        tags: ['Смена'], summary: 'Погода смены по свежей сводке METAR Шереметьево', security: desk,
        description: 'Сводка кэшируется на 5 минут (выходит раз в 30). Если сервис погоды не ответил, применяется последняя сводка не старше часа — с `stale: true`.',
        responses: {
          200: ok({ type: 'object', properties: { raw: { type: 'string' }, mode: { type: 'string', enum: ['CLEAR', 'RAIN', 'BLIZZARD', 'ICE', 'FOG'] }, reason: { type: 'string' }, tempC: { type: 'number', nullable: true }, visibilityM: { type: 'number', nullable: true }, cached: { type: 'boolean' }, stale: { type: 'boolean', description: 'Сервис погоды не ответил, применена прежняя сводка' }, ageSec: { type: 'integer', description: 'Возраст ответа в кэше' } } }),
          401: DESK_401, 403: err('Команда отклонена', ['forbidden', 'bad_weather']), 410: err('Смена закрыта', ['room_closed']),
          501: err('Разбор METAR не подключён', ['not_available']), 502: err('Сервис погоды не ответил', ['metar_unavailable'])
        }
      }
    },
    '/api/ai/parse-call': {
      post: {
        tags: ['LineOps Copilot AI'], summary: 'Извлечение параметров дефекта из текста или речи',
        description: 'Распознавание борта, стоянки, рейса и кода дефекта ATA с определением требуемой квалификации и приоритета',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['text'], properties: { text: { type: 'string', example: 'Борт RA-73012 на стоянке 104, течь гидросистемы, срочно' } } } } } },
        responses: { 200: ok(ref('AiParseCall')), 400: err('Отсутствует текст для анализа', ['missing_text']) }
      }
    },
    '/api/ai/mel-advice': {
      post: {
        tags: ['LineOps Copilot AI'], summary: 'Анализ дефекта по каталогу MEL и эксплуатационным ограничениям',
        description: 'Определение категории отсрочки устранения неисправности (A/B/C/D), плакатов и регламентных действий',
        requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', properties: { faultId: { type: 'string' }, ataChapter: { type: 'string', example: '29' }, description: { type: 'string' } } } } } },
        responses: { 200: ok(ref('AiMelAdvice')) }
      }
    },
    '/api/ai/explain-dispatch': {
      post: {
        tags: ['LineOps Copilot AI'], summary: 'Объяснение решения о назначении исполнителя (Explainable AI)', security: desk,
        description: 'Аналитическое обоснование выбора сотрудника венгерским алгоритмом с проверкой категорий и риска SLA',
        requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', properties: { taskId: { type: 'string' }, stand: { type: 'string', example: '104' }, priority: { type: 'string', example: 'AOG' }, workerId: { type: 'string' }, etaMin: { type: 'number', example: 6.2 } } } } } },
        responses: { 200: ok(ref('AiExplainDispatch')), 401: DESK_401 }
      }
    },
    '/api/ai/shift-summary': {
      post: {
        tags: ['LineOps Copilot AI'], summary: 'Аналитическая сводка оперативной обстановки смены', security: desk,
        description: 'Генерация отчёта сдачи смены, анализ соблюдения нормативов реагирования и рекомендации по расстановке резерва',
        responses: { 200: ok(ref('AiShiftSummary')), 401: DESK_401 }
      }
    },
    '/api/ai/copilot': {
      post: {
        tags: ['LineOps Copilot AI'], summary: 'Оперативный ассистент диспетчера LineOps Copilot', security: desk,
        description: 'Естественно-языковые запросы по загрузке перронов, доступности квалификаций и рискам срыва вылетов',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['prompt'], properties: { prompt: { type: 'string', example: 'хватит ли инженеров B1 на вторую волну?' } } } } } },
        responses: { 200: ok(ref('AiCopilot')), 401: DESK_401, 400: err('Отсутствует запрос', ['missing_prompt']) }
      }
    },
    ...integrationPaths
  },
  components: {
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'HMAC-SHA256', description: 'Токен из /api/login или /api/rooms' } },
    headers: { RequestId: { description: 'Идентификатор запроса — тот же, что в журнале работы сервера', schema: { type: 'string', example: '3f9a1c2b7d4e8f60' } } },
    parameters: {
      limit: { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 1000, default: 100 } },
      after: { name: 'after', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 }, description: 'Дозагрузка: следующие `limit` записей с id больше этого, без пропусков. Продолжать с наибольшим id из ответа' },
      before: { name: 'before', in: 'query', schema: { type: 'integer', minimum: 0 }, description: 'Листание назад: предыдущие `limit` записей с id меньше этого' }
    },
    schemas: {
      ...integrationSchemas,
      Error: {
        type: 'object', required: ['error', 'message', 'requestId'],
        properties: { error: { type: 'string', example: 'unauthorized' }, message: { type: 'string', example: 'Нужен вход: токен отсутствует, просрочен или не той роли' }, detail: { type: 'string' }, requestId: { type: 'string' } }
      },
      Session: {
        type: 'object', required: ['token', 'role', 'login', 'room'],
        properties: { token: { type: 'string' }, role: { type: 'string', enum: ['DISPATCHER', 'SHIFT_LEAD', 'ENGINEER'] }, login: { type: 'string' }, room: { type: 'string', example: 'K7Q2' }, workerId: { type: 'string', example: 'w-b1-07' } }
      },
      Health: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' }, openStand: { type: 'boolean' }, rooms: { type: 'integer' }, maxRooms: { type: 'integer' }, engineers: { type: 'integer' }, desks: { type: 'integer' },
          room: { type: 'string' }, shift: { type: 'object', properties: { simClockSec: { type: 'integer' }, workers: { type: 'integer' }, activeCalls: { type: 'integer' } } },
          uptimeSec: { type: 'integer' }, version: { type: 'string' }, builtAt: { type: 'string', nullable: true }
        }
      },
      WorkerBrief: { type: 'object', properties: { id: { type: 'string' }, name: { type: 'string' }, categoryCode: { type: 'string', enum: ['B1', 'B2', 'A'] } } },
      Event: {
        type: 'object',
        properties: {
          id: { type: 'integer' }, ts: { type: 'integer', description: 'мс Unix' }, actor: { type: 'string' }, room: { type: 'string' },
          type: { type: 'string', example: 'command_rejected', description: 'login, login_failed, connect, disconnect, command_rejected, command_failed, aog_no_reply, room_opened, room_closed, shift_started, shift_restored, shift_restore_failed' },
          data: { type: 'object' }
        }
      },
      Command: {
        type: 'object',
        properties: { id: { type: 'integer' }, ts: { type: 'integer' }, simSec: { type: 'number' }, actor: { type: 'string' }, role: { type: 'string' }, type: { type: 'string', example: 'CREATE_CALL' }, payload: { type: 'object' }, room: { type: 'string' } }
      },
      Decision: {
        type: 'object',
        properties: {
          id: { type: 'integer' }, ts: { type: 'integer' }, simSec: { type: 'number' }, taskId: { type: 'string' }, stand: { type: 'string' }, priority: { type: 'string' },
          etaMin: { type: 'number', description: 'Время прибытия бригады по решению системы' }, intuitiveEtaMin: { type: 'number', description: 'То же при выборе «ближайший свободный»' },
          auditOk: { type: 'boolean', nullable: true }, data: { type: 'object', description: 'Кандидаты, бригада, расчёт' }
        }
      },
      TimelineRow: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['command', 'decision', 'event'] }, id: { type: 'integer' }, ts: { type: 'integer' }, time: { type: 'string', format: 'date-time' },
          simSec: { type: 'number' }, actor: { type: 'string' }, role: { type: 'string' }, type: { type: 'string' },
          summary: { type: 'string', example: 'Вызов: Стоянка 104 · AOG · Течь гидросистемы' }, data: { type: 'object' }
        }
      },
      Timeline: { type: 'object', properties: { room: { type: 'string' }, count: { type: 'integer' }, items: { type: 'array', items: ref('TimelineRow') } } },
      AiParseCall: {
        type: 'object', required: ['rawText', 'parsed'],
        properties: {
          rawText: { type: 'string' },
          parsed: {
            type: 'object',
            properties: {
              aircraft: { type: 'string', nullable: true, example: 'RA-73012' },
              stand: { type: 'string', nullable: true, example: '104' },
              flight: { type: 'string', nullable: true, example: 'SU-1420' },
              defectName: { type: 'string', example: 'Течь или падение давления в гидросистеме' },
              ataChapter: { type: 'string', example: '29' },
              system: { type: 'string', example: 'Hydraulic Power' },
              priority: { type: 'string', enum: ['ROUTINE', 'URGENT', 'AOG'] },
              recommendedSpecialization: { type: 'string', example: 'B1' },
              crew: { type: 'array', items: { type: 'object', properties: { category: { type: 'string' }, count: { type: 'integer' } } } },
              melCategory: { type: 'string', nullable: true, example: 'B' },
              confidence: { type: 'number', example: 0.95 }
            }
          }
        }
      },
      AiMelAdvice: {
        type: 'object', required: ['ataChapter', 'system', 'canDefer'],
        properties: {
          ataChapter: { type: 'string', example: '29' },
          system: { type: 'string', example: 'Hydraulic Power' },
          name: { type: 'string', example: 'Гидравлическая система' },
          melCategory: { type: 'string', nullable: true, example: 'B' },
          canDefer: { type: 'boolean', example: true },
          deferralPeriod: { type: 'string', example: '3 сут.' },
          opsLimits: { type: 'string', example: 'Разрешено при исправности смежных контуров, ограничение CAT III' },
          placardRequired: { type: 'boolean', example: true },
          placardText: { type: 'string', nullable: true, example: 'ELEC HYD PUMP INOP - MEL 29-10-02' },
          maintenanceAction: { type: 'string', example: 'Проверка уровней гидробаков и давления гидроаккумуляторов' },
          referenceDoc: { type: 'string', example: 'AMM/MEL B737/A320 Chapter 29' }
        }
      },
      AiExplainDispatch: {
        type: 'object', required: ['taskId', 'assignedWorker', 'metrics', 'explanation'],
        properties: {
          taskId: { type: 'string', example: 'call-104-hyd' },
          stand: { type: 'string', example: '104' },
          priority: { type: 'string', example: 'URGENT' },
          assignedWorker: {
            type: 'object',
            properties: {
              id: { type: 'string', example: 'w-b1-07' },
              name: { type: 'string', example: 'Иванов А.С.' },
              category: { type: 'string', example: 'B1' }
            }
          },
          metrics: {
            type: 'object',
            properties: {
              etaMin: { type: 'number', example: 6.5 },
              slaLimitMin: { type: 'number', example: 15 },
              slaMarginMin: { type: 'number', example: 8.5 },
              riskLevel: { type: 'string', enum: ['LOW', 'MEDIUM', 'HIGH'] },
              algorithm: { type: 'string', example: 'Hungarian Global Optimization' }
            }
          },
          explanation: { type: 'string', example: 'Назначение выполнено венгерским алгоритмом...' }
        }
      },
      AiShiftSummary: {
        type: 'object', required: ['room', 'generatedAt', 'kpi', 'operationalStatus', 'summaryText', 'recommendations'],
        properties: {
          room: { type: 'string', example: 'K7Q2' },
          generatedAt: { type: 'string', format: 'date-time' },
          kpi: {
            type: 'object',
            properties: {
              activeCalls: { type: 'integer', example: 3 },
              totalWorkers: { type: 'integer', example: 12 },
              availableWorkers: { type: 'integer', example: 5 },
              slaCompliancePercent: { type: 'number', example: 100 },
              avgResponseTimeMin: { type: 'number', example: 6.8 }
            }
          },
          operationalStatus: { type: 'string', enum: ['NORMAL', 'ELEVATED', 'CRITICAL'] },
          summaryText: { type: 'string', example: 'Смена K7Q2: оперативная обстановка в норме...' },
          recommendations: { type: 'array', items: { type: 'string' } }
        }
      },
      AiCopilot: {
        type: 'object', required: ['query', 'intent', 'reply', 'timestamp'],
        properties: {
          query: { type: 'string', example: 'хватит ли инженеров?' },
          intent: { type: 'string', example: 'WORKER_AVAILABILITY' },
          reply: { type: 'string', example: 'В оперативном резерве доступно свободных специалистов...' },
          timestamp: { type: 'string', format: 'date-time' }
        }
      }
    }
  }
};

/** Страница /api/docs: автономный Swagger UI без внешних CDN (работает и под /lineops/) */
export const docsPage = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>LineOps API</title>
<link rel="stylesheet" href="./docs/swagger-ui.css">
<style>body{margin:0}</style></head>
<body><div id="ui"></div>
<script src="./docs/swagger-ui-bundle.js"></script>
<script>SwaggerUIBundle({ url: new URL('openapi.json', location.href).href, dom_id: '#ui', persistAuthorization: true });</script>
</body></html>
`;
