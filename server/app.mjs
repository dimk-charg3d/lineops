/**
 * HTTP + WebSocket слой LineOps.
 *
 * Смены-комнаты (rooms.mjs): у каждой вкладки диспетчерской своя симуляция с
 * кодом из 4 знаков. Токен входа несёт код смены; всё — команды, журнал,
 * погода, сокет — идёт в свою смену.
 *
 * Маршруты собраны в таблицу ROUTES (метод, путь, кто может, обработчик); по ней
 * же тест сверяет спецификацию OpenAPI (openapi.mjs), поэтому описание API не
 * расходится с кодом. Полный список — GET /api/openapi.json, страница — /api/docs.
 *
 *   WS   /ws   {t:'auth', token}, затем {t:'cmd', id, cmd} → {t:'ack'};
 *              сервер присылает {t:'state'} / {t:'snapshot'};
 *              смена закрыта — {t:'room_closed'} и код 4410;
 *              раз в 15 с — ping и {t:'hb'}, нет ответа — закрытие
 *
 * Каждый запрос получает идентификатор (заголовок X-Request-Id; nginx передаёт
 * свой $request_id): он возвращается в ответе и в теле ошибки и стоит в строке
 * журнала работы — по нему жалоба «не работает» находится за секунды.
 * Ошибка всегда одного вида: {error: код, message: текст, requestId}.
 *
 * Инженер входит под ID сотрудника смены (K7Q2-B1-07) и PIN. Диспетчер и
 * начальник смены — под учётными записями; на открытом стенде (openStand) —
 * без пароля.
 */
import http from 'node:http';
import { existsSync, statSync, createReadStream } from 'node:fs';
import { resolve } from 'node:path';
import { createIntegration } from './integration/api.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { hashPassword, safeEqual, signToken, verifyPassword, verifyToken } from './auth.mjs';
import { ROLES, COMMAND_ERROR_TEXT } from './host.mjs';
import { RoomManager } from './rooms.mjs';
import { parseShiftId } from './ids.mjs';
import { silentLogger } from './log.mjs';
import { Metrics } from './metrics.mjs';
import { openapiSpec, docsPage, swaggerCss, swaggerJs } from './openapi.mjs';
import { mergeTimeline, timelineCsv } from './timeline.mjs';
import { parseCall, melAdvice, explainDispatch, shiftSummary, copilotQuery } from './ai.mjs';

const TOKEN_TTL_SEC = 12 * 3600;
/** Токен инженера живёт одну смену: телефон теряют и оставляют чаще, чем диспетчерскую */
const ENGINEER_TOKEN_TTL_SEC = 8 * 3600;
/**
 * Токен продления (typ: refresh): по нему клиент сам получает новую пару до истечения рабочего.
 * Диспетчерская не вылетает из смены посреди работы; инженер — одну смену, как и раньше.
 * Каждый токен продления одноразовый: при продлении старый отзывается.
 */
const REFRESH_TTL_SEC = 30 * 24 * 3600;
const ENGINEER_REFRESH_TTL_SEC = 12 * 3600;
/** Ключ аэропорта: VDNKH, SVO или отпечаток схемы своего полигона (engine/airports.ts) */
const AIRPORT_KEY_RE = /^(VDNKH|SVO|CUSTOM:[a-z0-9]{1,13})$/;
/** Отозванные токены (выход из смены) хранятся до своего срока: список короткий */
const REVOKED_META = 'revoked_tokens';
const AUTH_TIMEOUT_MS = 5000;
/** Сколько неотправленного может лежать в сокете, прежде чем снимки смены клиенту пропускаются */
const WS_BACKLOG_BYTES = 64 * 1024;
const LOGIN_WINDOW_MS = 60_000;
const LOGIN_MAX_ATTEMPTS = 10;
/**
 * Список сотрудников смены открыт без входа (инженер выбирает в нём себя), а
 * код смены — 4 знака, около миллиона вариантов. Чтобы коды нельзя было
 * перебрать, у адреса два предела с одного адреса: запросов вообще и промахов
 * (кодов, под которыми смены нет). Человеку хватает одного-двух запросов; запас —
 * на смену, которая входит через один Wi-Fi аэропорта (один внешний адрес).
 * Перебор при 30 промахах за 10 минут — порядка 46 суток на адрес до попадания.
 */
const WORKERS_LIMIT = { windowMs: 60_000, max: 120 };
const WORKERS_MISS_LIMIT = { windowMs: 10 * 60_000, max: 30 };
const MAX_BODY = 4096;
/**
 * Смен с одного адреса. Без этого один человек открывает все места (их 5) и держит их
 * живыми сокетами: остальные получают «мест нет». Три хватает вкладкам одного эксперта;
 * пользователи за общим Wi-Fi делят эти смены, но у каждого своя и она закрывается
 * сама через 5 минут без диспетчерской.
 */
const MAX_ROOMS_PER_IP = 30;
/** Открытых смен у одного зарегистрированного пользователя */
const MAX_ROOMS_PER_USER = 2;
/** Логин регистрации: латиница в нижнем регистре, цифры, точка, дефис, подчёркивание */
const LOGIN_RE = /^[a-z][a-z0-9._-]{2,31}$/;
/** Служебные имена: встроенные учётные записи и то, что легко спутать с ними */
const RESERVED_LOGINS = new Set(['dispatcher', 'chief', 'admin', 'root', 'system', 'lineops', 'engineer', 'support', 'api']);
const REGISTER_MAX = 10;
const WS_MAX_PAYLOAD = 25 * 1024 * 1024; // 25 МБ: вмещает медиа/видео до 15 МБ в base64
/**
 * Защита сокета от потока сообщений. Пределы с большим запасом: обычная работа
 * — единицы команд в минуту, а сценарий или голос дают короткие пачки.
 *   — до входа и от инженера — не больше 64 КБ (токен и ответ на вызов — сотни
 *     байт); большие сообщения (схема аэродрома) — только диспетчерской;
 *   — частота — «ведро с жетонами»: пачка до burst сразу, дальше perSec в секунду.
 *     Лишнее отбрасывается с ack {error:'rate_limited'}; кто продолжает
 *     заваливать (WS_FLOOD_CLOSE отброшенных за 10 с), отключается кодом 1008.
 */
const WS_SMALL_PAYLOAD = 64 * 1024;
const WS_RATE = { desk: { perSec: 30, burst: 300 }, engineer: { perSec: 5, burst: 60 } };
const WS_FLOOD_CLOSE = 500;
const WS_FLOOD_WINDOW_MS = 10_000;
/**
 * Проверка живости соединения. Телефон потерял сеть (лифт, ангар), а TCP об
 * этом не узнаёт минутами: сервер считал бы инженера «в сети» и ждал от него
 * ответа. Каждые HEARTBEAT_MS сервер шлёт ping (браузер отвечает pong сам) и
 * {t:'hb'} — по нему клиент понимает, что жив сервер. Нет pong за один круг —
 * соединение закрывается, инженер уходит из «в сети».
 */
const HEARTBEAT_MS = 15_000;

/** Текст к коду ошибки: код — для программ, текст — для человека */
export const ERROR_TEXT = {
  not_found: 'Такого адреса в API нет',
  insufficient_scope: 'У ключа нет права на это действие',
  bad_idempotency_key: 'Idempotency-Key: 6–80 символов [A-Za-z0-9_.:-]',
  unknown_stand: 'Такой стоянки нет в этой смене',
  unknown_task: 'Такого вызова нет',
  unknown_request: 'Такой заявки нет',
  unknown_webhook: 'Такого вебхука нет',
  unknown_key: 'Такого ключа нет',
  aog_by_engineer: 'AOG объявляет инженер после осмотра борта: через API это доступно только ключу с правом override',
  fault_required: 'Укажите faultId из каталога или описание неисправности text',
  fault_unresolved: 'По описанию неисправность не определена: выберите позицию из suggestions или передайте ata и category',
  unknown_fault: 'Такой позиции нет в каталоге',
  bad_assignment: 'Нужны worker (id или табельный номер) и причина не короче 3 символов',
  key_expired: 'Срок действия ключа истёк',
  bad_key_expiry: 'expiresInDays: целое от 1 до 3650',
  bad_reported_at: 'reportedAt: время ISO 8601, не из будущего и не старше суток',
  bad_stock: 'items: непустой список до 500 позиций',
  not_in_work: 'Вызов сейчас не в работе: закрыть можно только начатые работы',
  crew_not_removable: 'Снять можно только того, кто в бригаде и ещё не начал работы у борта',
  worker_busy: 'Сотрудник на вызове: сначала снимите его с вызова',
  fault_exists: 'Такая позиция каталога уже есть',
  stand_has_call: 'На этой точке открыт вызов: сначала закройте или отмените его',
  unknown_parking: 'Такого автопарка нет',
  unknown_vehicle: 'Такой машины нет в смене',
  unknown_shuttle: 'Такого шаттла нет',
  unknown_part: 'Такой детали нет в номенклатуре смены',
  bad_part_number: 'Каталожный номер: 1–40 знаков, латиница, цифры, точка, дефис, косая черта',
  part_number_taken: 'Этот каталожный номер уже закреплён за другой деталью',
  bad_movements: 'items: непустой список до 500 движений',
  bad_aog: 'aog: true объявляет AOG, false возвращает прежний приоритет',
  unknown_worker: 'Такого сотрудника нет в смене',
  bad_positions: 'positions: непустой список до 500 точек',
  bad_key_name: 'Имя ключа: не короче 2 символов',
  bad_scope: 'Неизвестное право доступа',
  too_many_keys: 'В смене уже максимум ключей',
  too_many_webhooks: 'В смене уже максимум вебхуков',
  bad_webhook_url: 'Адрес вебхука: http или https без логина и пароля',
  bad_webhook_events: 'Неизвестный тип события',
  webhook_private_address: 'Адрес вебхука ведёт во внутреннюю сеть',
  webhook_unresolved: 'Имя адреса вебхука не найдено',
  method_not_allowed: 'Этот адрес не принимает такой метод',
  unauthorized: 'Нужен вход: токен отсутствует, просрочен или не той роли',
  login_required: 'Стенд закрыт: войдите под учётной записью',
  invalid_credentials: 'Неверный логин или пароль',
  too_many_attempts: 'Слишком много попыток входа, подождите минуту',
  too_many_rooms: 'Открыто слишком много смен: закройте лишние вкладки или подождите несколько минут',
  too_many_requests: 'Слишком много запросов с вашего адреса, подождите несколько минут',
  room_closed: 'Смена уже закрыта',
  no_free_rooms: 'Все места для смен заняты, попробуйте позже',
  bad_json: 'Тело запроса — не JSON',
  too_large: 'Тело запроса больше 4 КБ',
  bad_query: 'Неверный параметр запроса',
  not_available: 'Функция на этом сервере не включена',
  metar_unavailable: 'Сводка METAR сейчас недоступна',
  registration_closed: 'Регистрация на этом сервере выключена',
  login_taken: 'Такой логин уже занят',
  bad_login: 'Логин: 3–32 знака — латинские буквы, цифры, точка, дефис, подчёркивание',
  weak_password: 'Пароль: не короче 8 знаков, не совпадает с логином',
  bad_role: 'Роль рабочего места: DISPATCHER или SHIFT_LEAD',
  bad_shift_pin: 'Неверный код или PIN смены',
  lead_only: 'Создать смену может только начальник смены; диспетчер подключается по коду и PIN',
  shift_required: 'Укажите код и PIN смены: создаёт смену начальник смены',
  bad_pin: 'PIN смены: от 4 до 8 цифр',
  too_many_registrations: 'С вашего адреса уже зарегистрировано много учётных записей, попробуйте позже',
  forbidden: 'Эта смена принадлежит другому пользователю',
  internal: 'Внутренняя ошибка сервера; сообщите requestId'
};

class HttpError extends Error {
  constructor(status, code, detail) {
    super(code);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

/** Адрес без префикса, под которым сайт может быть опубликован (/lineops/api/... → /api/...) */
function normalizePath(pathname) {
  const m = pathname.match(/\/(api\/.*|ws|healthz)$/);
  return m ? `/${m[1]}` : pathname;
}

function readJson(req, max = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > max) { reject(new HttpError(400, 'too_large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        const parsed = JSON.parse(raw || '{}');
        resolve(parsed === null ? {} : parsed);
      } catch {
        reject(new HttpError(400, 'bad_json'));
      }
    });
    req.on('error', reject);
  });
}

const PRIVATE_IP = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|fc|fd|::ffff:(127|10|192\.168)\.)/i;

/**
 * Адрес человека, а не прокси: за nginx сокет всегда 127.0.0.1 или адрес сети
 * Docker, и тогда все входы делили бы один лимит попыток. Если запрос пришёл
 * из внутренней сети, берётся последний внешний адрес из X-Forwarded-For
 * (справа налево: подделать можно только левую часть цепочки).
 */
export function clientIp(req) {
  const remote = req.socket?.remoteAddress || '?';
  if (!PRIVATE_IP.test(remote)) return remote;
  const chain = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
  for (let i = chain.length - 1; i >= 0; i--) if (!PRIVATE_IP.test(chain[i])) return chain[i];
  return chain[0] || remote;
}

const requestIdOf = req => {
  const given = req.headers['x-request-id'];
  return typeof given === 'string' && /^[\w.-]{6,64}$/.test(given) ? given : randomBytes(8).toString('hex');
};

/** Ответ не JSON (текст, CSV, HTML); обычный объект уходит как JSON */
const RAW = Symbol('raw');
const text = (body, type, headers = {}) => ({ [RAW]: true, body, type, headers });

/** Целое из строки запроса в пределах; пусто — по умолчанию; мусор — 400 */
function intParam(url, name, { min, max, fallback }) {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min) throw new HttpError(400, 'bad_query', `${name}: целое не меньше ${min}`);
  return Math.min(n, max);
}

/**
 * Кэш METAR: сводка выходит раз в 30 минут, поэтому 5 минут держим ответ у себя —
 * нажатия из всех смен не идут каждый раз на внешний сервис. Одновременные
 * запросы ждут один и тот же ответ. Сервис погоды не ответил — отдаём последнюю
 * сводку не старше часа с пометкой stale: погода «час назад» лучше, чем никакой.
 */
const METAR_TTL_MS = 5 * 60_000;
const METAR_STALE_MAX_MS = 60 * 60_000;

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

/**
 * @param {{
 *   store: any, engineerPin: string, now?: () => number, secret?: string,
 *   createEngine: () => any, restoreEngine: (snapshot: any) => any,
 *   publishMs?: number, snapshotMs?: number, log?: any, metrics?: Metrics
 * }} opts
 */
export function createApp({
  store, engineerPin, openStand = false, now = Date.now, secret, createEngine, restoreEngine, publishMs, snapshotMs,
  /** Только для differential: выключить фоновые тики и тикать по HTTP. */
  testTick = false,
  parseMetar, fetchMetar = fetchMetarUUEE, maxRooms, idleMs, archiveKeep, log = silentLogger, metrics = new Metrics(), heartbeatMs = HEARTBEAT_MS,
  registration = true,
  /** Отдавать ли спецификацию и Swagger UI. На проде выключается (LINEOPS_DOCS=0): карта API не светится наружу */
  docs = true,
  /** (mode, elements, connections) → ключ аэропорта; без него смены по аэропортам не различаются */
  airportKeyOf = null,
  /** Для тестов и закрытых контуров: своя доставка вебхуков, разрешение адресов внутренней сети */
  webhookFetch, allowPrivateWebhooks = false
}) {
  const tokenSecret = secret || store.secret();
  const startedAt = now();
  const rooms = new RoomManager({ store, createEngine, restoreEngine, now, publishMs, snapshotMs, maxRooms, idleMs, archiveKeep, log, metrics });
  rooms.restoreAll();
  const isDeskRole = r => r === ROLES.DISPATCHER || r === ROLES.SHIFT_LEAD;
  // Отозванные токены: jti → срок токена (секунды). Переживают перезапуск, пока токен не истёк
  const revoked = new Map();
  try {
    for (const [jti, exp] of JSON.parse(store.getMeta(REVOKED_META) || '[]')) if (exp * 1000 > now()) revoked.set(jti, exp);
  } catch { /* повреждённый список не должен останавливать сервер */ }
  const saveRevoked = () => {
    for (const [jti, exp] of revoked) if (exp * 1000 <= now()) revoked.delete(jti);
    store.setMeta(REVOKED_META, JSON.stringify([...revoked]));
  };
  // Отзыв по jti — для одного токена; по sid — для всей сессии (пара токенов и её продления
  // имеют общий sid): выход гасит и украденный refresh, даже если клиент его не прислал
  const isRevoked = payload => !!payload && ((!!payload.jti && revoked.has(payload.jti)) || (!!payload.sid && revoked.has(`s:${payload.sid}`)));
  /** Соединения по токену: отзыв токена закрывает и открытые сокеты */
  const socketsByJti = new Map();
  const socketsBySid = new Map();
  /** Реестр активных сессий и физических устройств системы */
  const trackedSessions = new Map();
  const trackedDevices = new Map();

  const registerOrUpdateSession = (w, ctx = null) => {
    if (!w?.sid) return null;
    const nowMs = now();
    const existing = trackedSessions.get(w.sid);
    const ip = ctx?.ip || existing?.ip || (ctx?.req ? clientIp(ctx.req) : '127.0.0.1');
    const ua = ctx?.req?.headers?.['user-agent'] || existing?.userAgent || '';
    const dev = w.dev || existing?.dev || null;
    const devName = w.devName || existing?.devName || null;
    const isMobile = /Mobi|Android|iPhone|iPad/i.test(ua) || /телефон/i.test(devName || '');
    const isTablet = /iPad|Tablet/i.test(ua);
    const deviceKind = isTablet ? 'TABLET' : isMobile ? 'MOBILE' : w.role === 'API_SERVICE' ? 'API' : 'DESKTOP';

    const s = {
      sid: w.sid,
      role: w.role || existing?.role || ROLES.DISPATCHER,
      login: w.login || existing?.login || 'anonymous',
      workerId: w.workerId ?? existing?.workerId ?? null,
      room: w.room || existing?.room || null,
      dev,
      devName,
      deviceKind,
      ip,
      userAgent: ua,
      status: isRevoked(w) ? 'REVOKED' : (existing?.status === 'REVOKED' ? 'REVOKED' : 'ONLINE'),
      createdAt: existing?.createdAt || (w.iat ? w.iat * 1000 : nowMs),
      lastSeenAt: nowMs,
      activeSockets: existing?.activeSockets ?? 0,
      apiCalls: (existing?.apiCalls ?? 0) + (ctx ? 1 : 0)
    };
    trackedSessions.set(w.sid, s);

    if (dev) {
      const d = trackedDevices.get(dev) || {
        dev,
        devName: devName || 'Рабочее место',
        kind: deviceKind,
        firstSeenAt: nowMs,
        sessionsCount: 0
      };
      d.lastSeenAt = nowMs;
      d.lastLogin = s.login;
      d.lastIp = ip;
      d.userAgent = ua;
      if (devName) d.devName = devName;
      if (!existing) d.sessionsCount = (d.sessionsCount || 0) + 1;
      trackedDevices.set(dev, d);
    }
    return s;
  };

  /**
   * Отпечаток устройства: браузер присылает свой постоянный случайный номер и описание («Chrome · Windows»).
   * Сервер хранит в токене короткий код (4 знака хэша) и описание — по ним в журнале видно, кто и откуда
   * отправил команду. Номер сам по себе не хранится и не показывается
   */
  const deviceOf = body => {
    const d = body?.device;
    const id = typeof d?.id === 'string' ? d.id : '';
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return {};
    const name = typeof d.label === 'string' ? d.label.replace(/[^\p{L}\p{N} .,·/()_+-]/gu, '').trim().slice(0, 48) : '';
    return { dev: createHash('sha256').update(`lineops-device:${id}`).digest('hex').slice(0, 4).toUpperCase(), deviceId: id, ...(name ? { devName: name } : {}) };
  };
  /** Отпечаток переходит из прежнего токена при продлении, смене роли и переходе на другой аэропорт */
  const carryDevice = w => (w?.dev ? { dev: w.dev, ...(w.devName ? { devName: w.devName } : {}), ...(w.deviceId ? { deviceId: w.deviceId } : {}) } : {});

  const issue = (session, ctx = null) => {
    const engineer = session.role === ROLES.ENGINEER;
    // sid общий у access и refresh; при продлении и смене роли переносится, чтобы сессия оставалась одной
    const { sid: carried, ...pub } = session;
    const sid = carried || randomBytes(8).toString('hex');
    const fullSession = { ...pub, sid };
    registerOrUpdateSession(fullSession, ctx);
    return {
      token: signToken({ ...pub, sid, sub: pub.login, jti: randomBytes(8).toString('hex') }, tokenSecret, engineer ? ENGINEER_TOKEN_TTL_SEC : TOKEN_TTL_SEC, now()),
      refreshToken: signToken({ ...pub, sid, sub: pub.login, typ: 'refresh', jti: randomBytes(8).toString('hex') }, tokenSecret, engineer ? ENGINEER_REFRESH_TTL_SEC : REFRESH_TTL_SEC, now()),
      ...pub,
      sid
    };
  };
  const revoke = payload => {
    if (!payload?.jti) return;
    revoked.set(payload.jti, payload.exp);
    saveRevoked();
    for (const close of socketsByJti.get(payload.jti) ?? []) close();
    socketsByJti.delete(payload.jti);
  };
  // Погасить всю сессию по sid: любой её токен (в т.ч. не предъявленный refresh) перестаёт
  // действовать. Держим в чёрном списке, пока мог бы жить самый долгий refresh этой сессии
  const revokeSession = payload => {
    const sid = typeof payload === 'string' ? payload : payload?.sid;
    if (!sid) return;
    revoked.set(`s:${sid}`, Math.floor(now() / 1000) + REFRESH_TTL_SEC);
    saveRevoked();
    const s = trackedSessions.get(sid);
    if (s) {
      s.status = 'REVOKED';
      s.activeSockets = 0;
      s.lastSeenAt = now();
    }
    for (const close of socketsBySid.get(sid) ?? []) close();
    socketsBySid.delete(sid);
  };

  const getSessionsData = currentSession => {
    const nowMs = now();
    for (const [sid, s] of trackedSessions.entries()) {
      if (nowMs - s.lastSeenAt > 7 * 86_400_000) trackedSessions.delete(sid);
    }
    const room = currentSession?.room ? rooms.get(currentSession.room) : rooms.list()[0];
    const engineState = room?.host?.engine?.getState?.();
    const workersMap = new Map((engineState?.workers || []).map(wrk => [wrk.id, wrk.name]));

    const list = Array.from(trackedSessions.values()).map(s => {
      const isCurrent = Boolean(currentSession?.sid && s.sid === currentSession.sid);
      const isOnline = s.status !== 'REVOKED' && (s.activeSockets > 0 || (nowMs - s.lastSeenAt) < 90_000);
      return {
        ...s,
        workerName: s.workerId ? workersMap.get(s.workerId) || null : null,
        isOnline,
        status: s.status === 'REVOKED' ? 'REVOKED' : isOnline ? 'ONLINE' : 'IDLE',
        isCurrent
      };
    }).sort((a, b) => b.lastSeenAt - a.lastSeenAt);

    const devList = Array.from(trackedDevices.values()).map(d => ({
      ...d,
      isOnline: list.some(s => s.dev === d.dev && s.isOnline)
    })).sort((a, b) => b.lastSeenAt - a.lastSeenAt);

    const summary = {
      totalSessions: list.length,
      onlineSessions: list.filter(s => s.isOnline).length,
      activeDesks: list.filter(s => s.isOnline && isDeskRole(s.role)).length,
      activeEngineers: list.filter(s => s.isOnline && s.role === ROLES.ENGINEER).length,
      activeApiClients: list.filter(s => s.isOnline && s.role === 'API_SERVICE').length,
      devicesCount: devList.length
    };

    return { summary, sessions: list, devices: devList };
  };
  let wsOpen = 0;
  let metarCache = null;
  let metarInflight = null;

  /** @returns {Promise<{ raw: string, ageSec: number, cached: boolean, stale: boolean }>} */
  const getMetar = async () => {
    const t = now();
    if (metarCache && t - metarCache.at < METAR_TTL_MS) {
      metrics.inc('lineops_metar_total', 'Запросы METAR', { source: 'cache' });
      return { raw: metarCache.raw, ageSec: Math.round((t - metarCache.at) / 1000), cached: true, stale: false };
    }
    try {
      metarInflight ??= Promise.resolve().then(fetchMetar).finally(() => { metarInflight = null; });
      const raw = await metarInflight;
      if (!metarCache || metarCache.raw !== raw || t - metarCache.at >= METAR_TTL_MS) metarCache = { raw, at: now() };
      metrics.inc('lineops_metar_total', 'Запросы METAR', { source: 'network' });
      return { raw, ageSec: 0, cached: false, stale: false };
    } catch (e) {
      if (metarCache && t - metarCache.at < METAR_STALE_MAX_MS) {
        metrics.inc('lineops_metar_total', 'Запросы METAR', { source: 'stale' });
        log.warn('metar_stale', { err: e, ageSec: Math.round((t - metarCache.at) / 1000) });
        return { raw: metarCache.raw, ageSec: Math.round((t - metarCache.at) / 1000), cached: true, stale: true };
      }
      metrics.inc('lineops_metar_total', 'Запросы METAR', { source: 'error' });
      throw e;
    }
  };

  /** ЧС по сменам: сколько идёт и где люди по перекличке */
  const emergencyGauges = () => {
    let active = 0, sheltered = 0, enRoute = 0;
    for (const r of rooms.list()) {
      const e = r.host.engine.getState().emergency;
      if (!e) continue;
      active++;
      for (const x of e.roll) if (x.state === 'SHELTERED') sheltered++; else enRoute++;
    }
    return [
      ['lineops_emergencies_active', 'gauge', 'Смены с действующей ЧС', active],
      ['lineops_emergency_people', 'gauge', 'Люди в перекличке ЧС', sheltered, { state: 'sheltered' }],
      ['lineops_emergency_people', 'gauge', 'Люди в перекличке ЧС', enRoute, { state: 'en_route' }]
    ];
  };

  /** Решение MCC по сменам: сколько дефектов ждут решения и сколько открытых отложенных */
  const mccGauges = () => {
    let pending = 0, deferred = 0, inspecting = 0;
    for (const r of rooms.list()) {
      const st = r.host.engine.getState();
      for (const t of st.tasks) {
        if (t.status === 'COMPLETED' || !t.mcc) continue;
        if (t.mcc.phase === 'PENDING') pending++;
        else if (t.mcc.phase === 'INSPECTING' || t.mcc.phase === 'FINDING') inspecting++;
      }
      deferred += st.deferredDefects?.length ?? 0;
    }
    return [
      ['lineops_mcc_pending', 'gauge', 'Дефекты, ждущие решения MCC', pending],
      ['lineops_mcc_inspecting', 'gauge', 'Вызовы на осмотре у борта', inspecting],
      ['lineops_deferred_defects_open', 'gauge', 'Открытые отложенные дефекты (MEL)', deferred]
    ];
  };

  metrics.collect(() => {
    const h = rooms.health();
    const mem = process.memoryUsage();
    return [
      ['lineops_rooms_open', 'gauge', 'Открытые смены', h.rooms],
      ['lineops_rooms_max', 'gauge', 'Предел одновременных смен', h.maxRooms],
      ['lineops_clients_online', 'gauge', 'Подключённые клиенты смен', h.desks, { role: 'desk' }],
      ['lineops_clients_online', 'gauge', 'Подключённые клиенты смен', h.engineers, { role: 'engineer' }],
      ['lineops_ws_connections', 'gauge', 'Открытые WebSocket, включая ещё не вошедшие', wsOpen],
      ['lineops_uptime_seconds', 'gauge', 'Время работы процесса', Math.round((now() - startedAt) / 1000)],
      ['lineops_process_rss_bytes', 'gauge', 'Память процесса (RSS)', mem.rss],
      ['lineops_process_heap_used_bytes', 'gauge', 'Занятая куча V8', mem.heapUsed],
      ...emergencyGauges(),
      ...mccGauges()
    ];
  });

  /**
   * Скользящее окно попыток по ключу (адресу). hit — засчитать попытку и узнать,
   * превышен ли предел; over — только проверить, не засчитывая.
   */
  const slidingLimit = ({ windowMs, max }) => {
    const seen = new Map();
    const fresh = (key, t) => (seen.get(key) || []).filter(x => t - x < windowMs);
    return {
      hit: key => {
        const t = now();
        const list = fresh(key, t);
        list.push(t);
        seen.set(key, list);
        // Старые адреса не копятся: раз в несколько сотен записей выбрасываются пустые
        if (seen.size > 500) for (const [k, v] of seen) if (!v.some(x => t - x < windowMs)) seen.delete(k);
        return list.length > max;
      },
      over: key => fresh(key, now()).length >= max
    };
  };
  const loginLimit = slidingLimit({ windowMs: LOGIN_WINDOW_MS, max: LOGIN_MAX_ATTEMPTS });
  const rateLimited = ip => loginLimit.hit(ip);
  // Неверные PIN инженеров по смене: общий PIN из 4 цифр иначе перебирался бы с разных адресов
  const pinMisses = slidingLimit({ windowMs: 10 * 60_000, max: 30 });
  const workersLimit = slidingLimit(WORKERS_LIMIT);
  const workersMisses = slidingLimit(WORKERS_MISS_LIMIT);
  /** Смена для заявки извне: без входа, поэтому предел запросов и промахов по коду как у /api/workers */
  const reportRoom = (ctx, code) => {
    if (workersMisses.over(ctx.ip) || workersLimit.hit(ctx.ip)) throw new HttpError(429, 'too_many_requests');
    // Без кода — работающая смена: пилот и наземная служба кода смены не знают.
    // Берётся та, где сейчас кто-то за пультом и кто был там последним; иначе последняя идущая
    if (!code) {
      const live = rooms.list().sort((a, b) => Number(rooms.deskCount(b) > 0) - Number(rooms.deskCount(a) > 0) || b.lastDeskAt - a.lastDeskAt)[0];
      if (!live) throw new HttpError(404, 'room_closed');
      return live;
    }
    const room = rooms.get(code);
    if (!room) { workersMisses.hit(ctx.ip); throw new HttpError(404, 'room_closed'); }
    return room;
  };
  // Регистрация: не больше REGISTER_MAX учётных записей с адреса за час — от массового заведения ботами
  const registerLimit = slidingLimit({ windowMs: 60 * 60_000, max: REGISTER_MAX });

  /**
   * Владелец смены. Встроенные учётные записи dispatcher и chief и открытый стенд — общие (null):
   * это одна диспетчерская аэропорта, её смены общие для всех, кто входит так же.
   * Зарегистрированный пользователь — владелец своих смен. chief к тому же видит архив всех смен.
   */
  const ownerOf = w => (!w.login || w.login === 'dispatcher' || w.login === 'chief' || w.login === 'lineops' ? null : w.login);
  /**
   * Вход без кода попадает в уже идущую смену владельца: диспетчеры и начальник работают в одной смене.
   * Исключение — открытый стенд без учётной записи: там посетители не знают друг друга, у каждой вкладки своя.
   */
  const sharesLive = owner => owner != null || !openStand;
  /** Начальник смены видит все смены только у встроенной учётной записи chief; остальные — свои */
  const canSeeRoom = (w, r) => w.login === 'chief' || (r.owner ?? null) === ownerOf(w) || isMember(r.code, w.login);

  /** Новая смена с учётом предела на адрес; null — мест нет */
  const roomOwners = new Map();
  const createRoomFor = (ctx, opts) => {
    for (const code of roomOwners.keys()) if (!rooms.get(code)) roomOwners.delete(code);
    // У зарегистрированного пользователя предел свой, а не общий на адрес: из одного офиса
    // или через одну мобильную сеть работают многие. Без учётной записи — предел на адрес
    // Смены покинутых аэропортов (parked) не считаются: они закроются, как только от них отключатся
    let mine = 0;
    if (opts?.owner) { for (const r of rooms.list()) if (r.owner === opts.owner && !r.parked) mine++; }
    else for (const [code, ip] of roomOwners) if (ip === ctx.ip && !rooms.get(code)?.parked) mine++;
    if (mine >= (opts?.owner ? MAX_ROOMS_PER_USER : MAX_ROOMS_PER_IP)) {
      metrics.inc('lineops_rate_limited_total', 'Запросы сверх предела', { route: 'rooms_per_ip' });
      throw new HttpError(429, 'too_many_rooms');
    }
    const room = rooms.create(opts);
    if (room) roomOwners.set(room.code, ctx.ip);
    return room;
  };

  /**
   * Смена для рабочего места, которое просит «продолжить прошлую» (resume — код смены, которую оно вело).
   * Ещё идущая — туда же; закрытая прерванной (не кнопкой «Завершить»), недавно и с вызовами — продолжается
   * с итогового состояния в новой смене; иначе начинается новая.
   */
  const pickRoomFor = (ctx, resumeHint, owner = null, { joinLive = sharesLive(owner) } = {}) => {
    const hint = String(resumeHint ?? '').toUpperCase().slice(0, 8);
    if (hint) {
      const live = rooms.get(hint);
      if (live) return { room: live, resumed: 'live', from: hint };
      // Продолжить закрытую можно только свою: чужой код из памяти браузера не открывает чужой архив.
      // Сначала под тем же кодом (у аэропорта свой код), иначе — новой сменой с её состояния
      const src = rooms.resumable(hint);
      if (src && (src.owner ?? null) === owner) {
        const room = rooms.reopen(hint) ?? createRoomFor(ctx, { fromArchive: hint, owner });
        if (room) return { room, resumed: 'archive', from: hint };
      }
    }
    // Со второго устройства, после перезагрузки, начальник к диспетчеру — в идущую смену, а не в новую
    if (joinLive) {
      const live = rooms.list().filter(r => (r.owner ?? null) === owner).sort((x, y) => Number(!!x.parked) - Number(!!y.parked) || y.lastDeskAt - x.lastDeskAt)[0];
      if (live) return { room: live, resumed: 'live', from: live.code };
    }
    return { room: createRoomFor(ctx, { owner }), resumed: null, from: null };
  };
  const resumedFields = r => (r.resumed ? { resumed: r.resumed, resumedFrom: r.from } : {});

  /**
   * Доступ к смене на закрытом сервере. Смену создаёт начальник смены и получает её код и PIN;
   * остальные подключаются по коду и PIN. Кто подключился, тот участник: дальше входит без PIN.
   * Хранится в meta (шифруется вместе с базой, если задан ключ). Переход на другой аэропорт
   * и продолжение из архива — та же смена: доступ переходит к новому коду.
   */
  const ACCESS_KEY = 'room_access';
  const access = new Map(Object.entries((() => { try { return JSON.parse(store.getMeta(ACCESS_KEY) || '{}'); } catch { return {}; } })())
    .map(([code, a]) => [code, { pin: String(a.pin ?? ''), members: new Set(Array.isArray(a.members) ? a.members : []) }]));
  const saveAccess = () => {
    // Старые записи уходят первыми: больше 500 смен в памяти не держим
    while (access.size > 500) access.delete(access.keys().next().value);
    store.setMeta(ACCESS_KEY, JSON.stringify(Object.fromEntries([...access].map(([c, a]) => [c, { pin: a.pin, members: [...a.members] }]))));
  };
  const PIN_RE = /^\d{4,8}$/;
  const newPin = () => String(randomBytes(4).readUInt32BE(0) % 1_000_000).padStart(6, '0');
  const openAccess = (code, login, pin) => { access.set(code, { pin: pin || newPin(), members: new Set(login ? [login] : []) }); saveAccess(); return access.get(code); };
  const inheritAccess = (from, to) => {
    const a = access.get(from);
    if (!a || from === to) return;
    access.set(to, { pin: a.pin, members: new Set(a.members) });
    saveAccess();
  };
  const isMember = (code, login) => !!(access.get(code)?.members.has(login));
  const grant = (code, login) => {
    let a = access.get(code);
    if (!a) {
      if (!login) return;
      a = openAccess(code, login);
    } else if (login && !a.members.has(login)) {
      a.members.add(login);
      saveAccess();
    }
  };
  /** Идущие смены, где человек участник: в них он возвращается без PIN */
  const shiftsOf = login => rooms.list().filter(r => login === 'lineops' || isMember(r.code, login))
    .sort((a, b) => b.lastDeskAt - a.lastDeskAt)
    .map(r => ({ code: r.code, lead: r.lead === login }));

  /**
   * Вход рабочего места на закрытом сервере: роль выбрана, дальше — данные смены.
   *   room (+ pin) — подключиться к идущей смене; участнику PIN не нужен;
   *   create — новая смена, только начальнику: код и PIN вернутся в ответе;
   *   ничего — в свою идущую смену (по подсказке resume или последнюю), иначе начальнику — новая.
   * Возвращает { room, pin?, picked }; ошибки — HttpError.
   */
  const enterShift = (ctx, login, role, body) => {
    const code = String(body.room ?? '').toUpperCase().slice(0, 8);
    if (code) {
      const room = rooms.get(code);
      if (!room) throw new HttpError(410, 'room_closed');
      if (!isMember(code, login)) {
        if (pinMisses.over(code)) throw new HttpError(429, 'too_many_attempts');
        const a = access.get(code);
        if (!a || !safeEqual(String(body.pin ?? ''), a.pin)) {
          pinMisses.hit(code);
          store.addEvent(now(), login, 'login_failed', { reason: 'shift_pin', ip: ctx.ip }, code);
          throw new HttpError(403, 'bad_shift_pin');
        }
        grant(code, login);
      }
      return { room, picked: { room, resumed: null, from: null } };
    }
    const create = () => {
      if (role !== ROLES.SHIFT_LEAD) throw new HttpError(403, 'lead_only');
      const pin = body.pin === undefined || body.pin === '' ? '' : String(body.pin);
      if (pin && !PIN_RE.test(pin)) throw new HttpError(400, 'bad_pin');
      const room = createRoomFor(ctx, { owner: ownerOf({ login }) });
      if (!room) throw new HttpError(503, 'no_free_rooms');
      const a = openAccess(room.code, login, pin);
      room.lead = login;
      store.addEvent(now(), login, 'shift_created', { role }, room.code);
      return { room, pin: a.pin, picked: { room, resumed: null, from: null } };
    };
    if (body.create === true) return create();
    // Своя идущая смена: подсказка этого места, затем последняя по времени; закрытая сама — поднимается
    const hint = String(body.resume ?? '').toUpperCase().slice(0, 8);
    if (hint && isMember(hint, login)) {
      const live = rooms.get(hint);
      if (live) return { room: live, picked: { room: live, resumed: 'live', from: hint } };
      const src = rooms.resumable(hint);
      const room = src ? rooms.reopen(hint) : null;
      if (room) return { room, picked: { room, resumed: 'archive', from: hint } };
    }
    const mine = shiftsOf(login)[0];
    if (mine) {
      const room = rooms.get(mine.code);
      return { room, picked: { room, resumed: 'live', from: room.code } };
    }
    if (role === ROLES.SHIFT_LEAD) return create();
    throw new HttpError(409, 'shift_required');
  };
  const deskRoleOf = (body, user) => (body.role === ROLES.SHIFT_LEAD || body.role === ROLES.DISPATCHER ? body.role : user?.role === ROLES.SHIFT_LEAD ? ROLES.SHIFT_LEAD : ROLES.DISPATCHER);

  /** Страница ленты одной смены (идущей или из архива) */
  const pageAll = async (list, room, cap = 20_000) => {
    const out = [];
    let before = 0;
    for (;;) {
      const rows = await list({ room, limit: 1000, ...(before ? { beforeId: before } : {}) });
      if (!rows.length) break;
      out.push(...rows);
      before = rows[rows.length - 1].id;
      if (out.length >= cap || rows.length < 1000) break;
    }
    return out.reverse();
  };

  // IP операторов — инфраструктурные данные: в архиве, ленте и журнале их видит только
  // начальник-аудитор (chief), внешние API-ключи — никогда. Живые метрики и строки лога не трогает.
  const canSeeIp = w => !!w && !w.key && w.login === 'chief';
  const dropIp = ev => (ev && ev.data && 'ip' in ev.data ? { ...ev, data: (({ ip, ...rest }) => rest)(ev.data) } : ev);
  const redactEvents = (events, viewer) => (canSeeIp(viewer) ? events : events.map(dropIp));

  /** Единая лента смены (команды, решения, события) в json, csv или ndjson */
  const timelineFor = async (ctx, room, viewer) => {
    const limit = intParam(ctx.url, 'limit', { min: 1, max: 1000, fallback: 200 });
    const since = intParam(ctx.url, 'since', { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 });
    const kinds = new Set((ctx.url.searchParams.get('kinds') || 'command,decision,event').split(',').map(s => s.trim()));
    if ([...kinds].some(k => !['command', 'decision', 'event'].includes(k))) throw new HttpError(400, 'bad_query', 'kinds: command, decision, event');
    const format = ctx.url.searchParams.get('format') || 'json';
    if (!['json', 'csv', 'ndjson'].includes(format)) throw new HttpError(400, 'bad_query', 'format: json, csv, ndjson');
    const q = { limit, room };
    const [commands, decisions, events] = await Promise.all([
      kinds.has('command') ? store.listCommands(q) : [],
      kinds.has('decision') ? store.listDecisions(q) : [],
      kinds.has('event') ? store.listEvents(q) : []
    ]);
    const rows = mergeTimeline({ commands, decisions, events: redactEvents(events, viewer), limit, since, actor: ctx.url.searchParams.get('actor') || null });
    const file = `lineops-${room}-${new Date(now()).toISOString().slice(0, 16).replace(/[:T]/g, '-')}`;
    if (format === 'csv') return text(timelineCsv(rows), 'text/csv; charset=utf-8', { 'content-disposition': `attachment; filename="${file}.csv"` });
    if (format === 'ndjson') return text(rows.map(r => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''), 'application/x-ndjson; charset=utf-8');
    return { room, count: rows.length, items: rows };
  };
  const archiveItem = r => ({ code: r.code, createdAt: r.createdAt, closedAt: r.closedAt, closeReason: r.closeReason, summary: r.summary ?? null });
  /** Вызовы смены из её итогового снимка: коротко, без маршрутов и служебных полей */
  const taskRows = snap => {
    const st = snap?.state ?? {};
    const byId = new Map();
    for (const t of [...(st.archivedTasks ?? []), ...(st.allHistoricalTasks ?? []), ...(st.tasks ?? [])]) byId.set(t.id, t);
    return [...byId.values()].slice(0, 500).map(t => ({
      id: t.id, stand: String(t.standLabel ?? '').replace(/^Стоянка\s*/i, ''), defect: t.defectLabel || t.categoryLabel || '', priority: t.priority,
      status: t.cancelledAtSimSec != null ? 'CANCELLED' : t.status, createdAtSimSec: t.createdAtSimSec ?? null, arrivedAtSimSec: t.arrivedAtSimSec ?? null,
      completedAtSimSec: t.completedAtSimSec ?? null, cancelledAtSimSec: t.cancelledAtSimSec ?? null, cancelReason: t.cancelReason ?? null,
      crew: (t.crew ?? []).map(m => m.workerName), slaLimitMinutes: t.slaLimitMinutes ?? 15
    })).sort((a, b) => (a.createdAtSimSec ?? 0) - (b.createdAtSimSec ?? 0));
  };

  const shiftEventsCsvExport = async (ctx, w) => {
    const code = String(ctx.url.searchParams.get('code') ?? w?.room ?? '').toUpperCase();
    let r = store.getRoom(code);
    if (!r && rooms.has(code)) r = { code, createdAt: now() };
    if (!r || (w && !canSeeRoom(w, r))) throw new HttpError(404, 'not_found');

    const [events, decisions, commands] = await Promise.all([
      pageAll(store.listEvents, r.code),
      pageAll(store.listDecisions, r.code),
      pageAll(store.listCommands, r.code)
    ]);
    const rows = mergeTimeline({ commands, decisions, events: redactEvents(events, w), limit: 10000 });
    return text(timelineCsv(rows), 'text/csv; charset=utf-8', {
      'content-disposition': `attachment; filename="lineops-events-${r.code}.csv"`
    });
  };

  const shiftCsvExport = (ctx, w) => {
    if (ctx.url.searchParams.get('type') === 'events' || ctx.url.searchParams.get('events') === '1') {
      return shiftEventsCsvExport(ctx, w);
    }
    const code = String(ctx.url.searchParams.get('code') ?? w?.room ?? '').toUpperCase();
    let r = store.getRoom(code);
    let snap = r ? store.latestSnapshot(r.code) : null;
    if (!snap && rooms.has(code)) {
      const activeHost = rooms.get(code)?.host;
      if (activeHost) {
        snap = { state: activeHost.engine.getState() };
        if (!r) r = { code, createdAt: now() };
      }
    }
    if (!r || (w && !canSeeRoom(w, r))) throw new HttpError(404, 'not_found');
    const tasks = snap ? taskRows(snap.snapshot || snap) : [];
    const csvEscape = val => {
      // Формулы Excel/LibreOffice не должны исполняться из данных смены: экранируем опасное начало
      let s = String(val ?? '');
      if (typeof val === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
      return '"' + s.replace(/"/g, '""') + '"';
    };
    const fmtClock = sec => {
      if (sec == null || !Number.isFinite(sec)) return '';
      const h = Math.floor(sec / 3600) % 24;
      const m = Math.floor((sec % 3600) / 60);
      const s = Math.floor(sec % 60);
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    };

    const header = [
      '№', 'ID вызова', 'Стоянка', 'Неисправность', 'Приоритет', 'Статус',
      'Создан', 'Прибытие', 'Прибытие (мин)', 'Норматив SLA (мин)', 'В нормативе',
      'Завершён', 'Отмена', 'Причина отмены', 'Бригада'
    ];

    const lines = [header.map(csvEscape).join(';')];
    tasks.forEach((t, i) => {
      const arrMin = (t.arrivedAtSimSec != null && t.createdAtSimSec != null)
        ? Math.round(((t.arrivedAtSimSec - t.createdAtSimSec) / 60) * 10) / 10
        : '';
      const withinSla = arrMin !== '' ? (arrMin <= (t.slaLimitMinutes ?? 15) ? 'Да' : 'Нет') : '';
      const row = [
        i + 1,
        t.id,
        t.stand,
        t.defect,
        t.priority,
        t.status,
        fmtClock(t.createdAtSimSec),
        fmtClock(t.arrivedAtSimSec),
        arrMin,
        t.slaLimitMinutes ?? 15,
        withinSla,
        fmtClock(t.completedAtSimSec),
        fmtClock(t.cancelledAtSimSec),
        t.cancelReason ?? '',
        t.crew.join(', ')
      ];
      lines.push(row.map(csvEscape).join(';'));
    });

    return text('\uFEFF' + lines.join('\r\n'), 'text/csv; charset=utf-8', {
      'content-disposition': `attachment; filename="lineops-shift-${r.code}.csv"`
    });
  };

  const bearer = req => {
    const h = req.headers.authorization || '';
    const w = h.startsWith('Bearer ') ? verifyToken(h.slice(7), tokenSecret, now()) : null;
    // Токен продления годится только для /api/refresh
    return w && w.typ !== 'refresh' && !isRevoked(w) ? w : null;
  };

  /** Кто вызывает: desk — диспетчерская своей смены, null — без входа */
  const who = (ctx, need) => {
    if (!need) return null;
    if (need === 'track' || need === 'api:track') {
      let b = null;
      try { b = bearer(ctx.req); } catch {}
      if (b && b.room) { ctx.actor = b; return b; }
      try {
        const k = integration.keyFrom(ctx);
        if (k && k.room) { ctx.actor = { login: `api:${k.name}`, role: 'SHIFT_LEAD', room: k.room }; return ctx.actor; }
      } catch {}
      const roomParam = ctx.url.searchParams.get('room') || ctx.req.headers['x-room'];
      let targetRoom = roomParam ? rooms.get(roomParam) : (rooms.list().find(r => r.host?.engine?.airfieldMode === 'VDNKH') || rooms.list()[0] || null);
      if (!targetRoom) {
        targetRoom = rooms.create();
      }
      ctx.actor = { login: 'api:track', role: 'SHIFT_LEAD', room: targetRoom?.code ?? 'DEFAULT', openAccess: true };
      return ctx.actor;
    }
    if (need.startsWith('api:')) {
      ctx.actor = integration.authorize(ctx, need.slice(4), bearer(ctx.req));
      return ctx.actor;
    }
    const w = bearer(ctx.req);
    // 'token' — любая роль со сменой (выход), 'desk' — только диспетчерская
    if (!w || !w.room || (need === 'desk' && !isDeskRole(w.role))) throw new HttpError(401, 'unauthorized');
    ctx.actor = w;
    if (w.sid) registerOrUpdateSession(w, ctx);
    return w;
  };

  const loginFailed = (ctx, login, reason) => {
    store.addEvent(now(), login || '?', 'login_failed', { reason, ip: ctx.ip });
    metrics.inc('lineops_logins_total', 'Попытки входа', { result: 'fail' });
    ctx.log.warn('login_failed', { login, reason });
    throw new HttpError(401, 'invalid_credentials');
  };

  const journalQuery = (ctx, w) => ({
    limit: intParam(ctx.url, 'limit', { min: 1, max: 1000, fallback: 100 }),
    afterId: intParam(ctx.url, 'after', { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 }),
    beforeId: intParam(ctx.url, 'before', { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 }),
    room: w.room
  });

  /**
   * Таблица маршрутов. auth: 'desk' — нужен токен диспетчерской (смена берётся
   * из токена, чужую смену не прочитать); не указан — открытый адрес.
   * Обработчик возвращает тело JSON, text(…) или { status, body }.
   */
  const ROUTES = [
    { method: 'GET', path: '/healthz', quiet: true, handler: () => text('ok\n', 'text/plain; charset=utf-8') },

    {
      method: 'GET', path: '/api/health', quiet: true, handler: ctx => {
        // Версия зашивается в образ при сборке (CI): по ней деплой проверяет, что выкатилось.
        // Сведения о смене — только с токеном этой смены: без входа код смены ничего не открывает
        const w = bearer(ctx.req);
        const asked = ctx.url.searchParams.get('room');
        const room = w?.room && asked && String(asked).toUpperCase() === w.room ? rooms.get(w.room) : null;
        return {
          ok: true, openStand, registration, ...rooms.health(),
          ...(room ? { room: room.code, shift: room.host.health().shift } : {}),
          uptimeSec: Math.round((now() - startedAt) / 1000),
          version: process.env.LINEOPS_VERSION || 'dev', builtAt: process.env.LINEOPS_BUILT_AT || null
        };
      }
    },

    { method: 'GET', path: '/api/metrics', quiet: true, handler: () => text(metrics.render(), 'text/plain; version=0.0.4; charset=utf-8') },
    { method: 'GET', path: '/api/openapi.json', quiet: true, handler: () => { if (!docs) throw new HttpError(404, 'not_found'); return openapiSpec; } },
    { method: 'GET', path: '/api/docs', quiet: true, handler: () => { if (!docs) throw new HttpError(404, 'not_found'); return text(docsPage, 'text/html; charset=utf-8'); } },
    { method: 'GET', path: '/api/docs/swagger-ui.css', quiet: true, handler: () => { if (!docs) throw new HttpError(404, 'not_found'); return text(swaggerCss, 'text/css; charset=utf-8', { 'cache-control': 'public, max-age=86400' }); } },
    { method: 'GET', path: '/api/docs/swagger-ui-bundle.js', quiet: true, handler: () => { if (!docs) throw new HttpError(404, 'not_found'); return text(swaggerJs, 'application/javascript; charset=utf-8', { 'cache-control': 'public, max-age=86400' }); } },

    {
      method: 'GET', path: '/api/workers', handler: ctx => {
        if (workersMisses.over(ctx.ip) || workersLimit.hit(ctx.ip)) {
          metrics.inc('lineops_rate_limited_total', 'Запросы сверх предела', { route: '/api/workers' });
          ctx.log.warn('workers_rate_limited');
          throw new HttpError(429, 'too_many_requests');
        }
        const room = rooms.get(ctx.url.searchParams.get('room'));
        if (!room) {
          // Промах — возможный перебор кодов: считается отдельно и строже
          workersMisses.hit(ctx.ip);
          throw new HttpError(404, 'room_closed');
        }
        return room.host.workerList();
      }
    },

    // Заявки извне: пилот с планшета или система авиакомпании. Код смены — как у списка сотрудников, с той же защитой от перебора
    { method: 'GET', path: '/api/requests/form', handler: ctx => reportRoom(ctx, ctx.url.searchParams.get('room')).host.requestForm() },
    {
      method: 'POST', path: '/api/requests', handler: async ctx => {
        const body = await readJson(ctx.req);
        const result = reportRoom(ctx, body?.room).host.submitRequest(body);
        if (result.error) throw new HttpError(400, result.error);
        return result;
      }
    },
    {
      method: 'GET', path: '/api/requests/status', handler: ctx => {
        const code = ctx.url.searchParams.get('room');
        const id = ctx.url.searchParams.get('id');
        // Заявка без кода смены: ищется по номеру во всех идущих сменах
        const status = code
          ? reportRoom(ctx, code).host.requestStatus(id)
          : (reportRoom(ctx, null), rooms.list().map(r => r.host.requestStatus(id)).find(Boolean) ?? null);
        if (!status) throw new HttpError(404, 'unknown_request');
        return status;
      }
    },

    {
      method: 'POST', path: '/api/rooms', handler: async ctx => {
        if (!openStand) throw new HttpError(403, 'login_required');
        if (rateLimited(ctx.ip)) throw new HttpError(429, 'too_many_attempts');
        // Необязательное тело {resume: код смены, которую это место вело}: продолжить прошлую вместо новой
        const body = await readJson(ctx.req).catch(() => ({}));
        const picked = pickRoomFor(ctx, body?.resume, null, { joinLive: false });
        const room = picked.room;
        if (!room) throw new HttpError(503, 'no_free_rooms');
        store.addEvent(now(), 'dispatcher', 'login', { role: ROLES.DISPATCHER, open: true, ip: ctx.ip }, room.code);
        metrics.inc('lineops_logins_total', 'Попытки входа', { result: 'ok' });
        ctx.actor = { login: 'dispatcher', role: ROLES.DISPATCHER, room: room.code };
        return { ...issue({ role: ROLES.DISPATCHER, login: 'dispatcher', room: room.code, ...deviceOf(body) }), ...resumedFields(picked) };
      }
    },

    {
      method: 'POST', path: '/api/rooms/close', auth: 'desk', handler: (ctx, w) => {
        if (!rooms.close(w.room, 'closed_by_desk')) throw new HttpError(404, 'room_closed');
        return { ok: true };
      }
    },

    // ── Архив смен: закрытые смены с итогами, лентой, выгрузкой и продолжением ──────────
    {
      // Без code — список закрытых смен (новые первыми); с code — одна смена: итоги и вызовы
      method: 'GET', path: '/api/shifts', auth: 'desk', handler: (ctx, w) => {
        const code = ctx.url.searchParams.get('code');
        const limit = intParam(ctx.url, 'limit', { min: 1, max: 100, fallback: 30 });
        if (!code) return store.closedRooms(limit, w.login === 'chief' ? undefined : ownerOf(w)).map(archiveItem);
        const r = store.getRoom(code.toUpperCase());
        if (!r || r.closedAt == null || !canSeeRoom(w, r)) throw new HttpError(404, 'not_found');
        const snap = store.latestSnapshot(r.code);
        return { ...archiveItem(r), resumable: !!snap, tasks: snap ? taskRows(snap.snapshot) : [] };
      }
    },
    {
      method: 'GET', path: '/api/shifts/timeline', auth: 'desk', handler: async (ctx, w) => {
        const code = String(ctx.url.searchParams.get('code') ?? '').toUpperCase();
        const r = store.getRoom(code);
        if (!r || r.closedAt == null || !canSeeRoom(w, r)) throw new HttpError(404, 'not_found');
        return timelineFor(ctx, r.code, w);
      }
    },
    {
      // Вся смена одним файлом: итоги, вызовы, события, команды, решения алгоритма
      method: 'GET', path: '/api/shifts/export', auth: 'desk', handler: async (ctx, w) => {
        const fmt = String(ctx.url.searchParams.get('format') ?? '').toLowerCase();
        if (fmt === 'csv') return shiftCsvExport(ctx, w);
        const code = String(ctx.url.searchParams.get('code') ?? '').toUpperCase();
        const r = store.getRoom(code);
        if (!r || r.closedAt == null || !canSeeRoom(w, r)) throw new HttpError(404, 'not_found');
        const snap = store.latestSnapshot(r.code);
        const bundle = {
          format: 'lineops-shift-archive', version: 1, exportedAt: now(), shift: archiveItem(r),
          tasks: snap ? taskRows(snap.snapshot) : [],
          events: redactEvents(await pageAll(store.listEvents, r.code), w),
          commands: await pageAll(store.listCommands, r.code),
          decisions: await pageAll(store.listDecisions, r.code)
        };
        return text(JSON.stringify(bundle), 'application/json; charset=utf-8', { 'content-disposition': `attachment; filename="lineops-shift-${r.code}.json"` });
      }
    },
    {
      // Выгрузка журнала смены в CSV (для Excel / LibreOffice / оргкомитета)
      method: 'GET', path: '/api/shift/export.csv', auth: 'desk', handler: async (ctx, w) => {
        return shiftCsvExport(ctx, w);
      }
    },
    {
      method: 'GET', path: '/api/shifts/export.csv', auth: 'desk', handler: async (ctx, w) => {
        return shiftCsvExport(ctx, w);
      }
    },
    {
      // Выгрузка хронологического журнала событий с временем расчёта кандидатов (Критерий 22 ТЗ)
      method: 'GET', path: '/api/shift/events.csv', auth: 'desk', handler: async (ctx, w) => {
        return shiftEventsCsvExport(ctx, w);
      }
    },
    {
      method: 'GET', path: '/api/v1/events/export.csv', auth: 'desk', handler: async (ctx, w) => {
        return shiftEventsCsvExport(ctx, w);
      }
    },

    // ── Учёт сессий и подключённых устройств ────────────────────────────────
    {
      method: 'GET', path: '/api/sessions', auth: 'desk', handler: (ctx, w) => {
        const data = getSessionsData(w);
        const auditEvents = store.listEvents({ limit: 40, room: w.room })
          .filter(e => ['login', 'connect', 'session_revoked', 'device_revoked', 'registered'].includes(e.type))
          .map(e => ({
            id: e.id,
            ts: e.ts,
            actor: e.actor,
            type: e.type,
            ip: e.data?.ip,
            role: e.data?.role,
            device: e.data?.device
          }));
        return { ...data, auditEvents };
      }
    },
    {
      method: 'POST', path: '/api/sessions/revoke', auth: 'desk', handler: async (ctx, w) => {
        const body = await readJson(ctx.req).catch(() => ({}));
        const sid = typeof body?.sid === 'string' ? body.sid.trim() : null;
        const dev = typeof body?.dev === 'string' ? body.dev.trim() : null;
        if (!sid && !dev) throw new HttpError(400, 'missing_target');

        // Только своя смена: диспетчер может отозвать свой вход, начальник смены — любой в своей смене.
        // Чужие смены и чужие устройства не трогаем.
        const mayRevoke = s => s.room === w.room && (w.role === ROLES.SHIFT_LEAD || s.sid === w.sid);

        let revokedCount = 0;
        if (sid) {
          const target = trackedSessions.get(sid);
          if (!target) throw new HttpError(404, 'not_found');
          if (!mayRevoke(target)) throw new HttpError(403, 'forbidden');
          revokeSession(sid);
          store.addEvent(now(), w.login, 'session_revoked', { sid, by: w.login }, w.room);
          revokedCount++;
        }
        if (dev) {
          const targets = [...trackedSessions.values()].filter(s => s.dev === dev);
          if (targets.some(s => !mayRevoke(s))) throw new HttpError(403, 'forbidden');
          for (const s of targets) {
            revokeSession(s.sid);
            revokedCount++;
          }
          store.addEvent(now(), w.login, 'device_revoked', { dev, by: w.login }, w.room);
        }
        return { ok: true, revokedCount, sid, dev };
      }
    },
    {
      // Продолжить закрытую смену: новая смена начинается с её итогового состояния
      method: 'POST', path: '/api/shifts/resume', auth: 'desk', handler: async (ctx, w) => {
        const body = await readJson(ctx.req);
        const code = String(body.code ?? '').toUpperCase();
        const src = store.getRoom(code);
        if (!src || src.closedAt == null || !store.latestSnapshot(code) || !canSeeRoom(w, src)) throw new HttpError(404, 'not_found');
        const room = createRoomFor(ctx, { fromArchive: code, owner: ownerOf(w) });
        if (!room) throw new HttpError(503, 'no_free_rooms');
        // Продолжение — та же смена: участники и PIN переходят; без записи о доступе — открывает продолживший
        if (access.has(code)) inheritAccess(code, room.code); else if (!openStand) openAccess(room.code, w.login);
        if (!openStand) grant(room.code, w.login);
        store.addEvent(now(), w.login, 'shift_resumed', { from: code }, room.code);
        ctx.actor = { login: w.login, role: w.role, room: room.code };
        return { ...issue({ role: w.role, login: w.login, room: room.code, ...carryDevice(w) }), resumed: 'archive', resumedFrom: code };
      }
    },

    {
      // Карта для навигатора инженера: свой полигон смены; для Шереметьево — только признак
      method: 'GET', path: '/api/scene', auth: 'token', handler: (ctx, w) => {
        const room = rooms.get(w.room);
        if (!room) throw new HttpError(410, 'room_closed');
        return room.host.airfieldScene();
      }
    },
    {
      method: 'POST', path: '/api/logout', auth: 'token', handler: async (ctx, w) => {
        // Выход отзывает токены на сервере: украденный или забытый на чужом телефоне токен перестаёт работать
        const body = await readJson(ctx.req).catch(() => ({}));
        const refresh = verifyToken(body?.refreshToken, tokenSecret, now());
        if (refresh?.typ === 'refresh' && refresh.sub === w.sub) revoke(refresh);
        // Гасим всю сессию: украденный refresh с тем же sid больше не продлевается, даже если
        // клиент его не прислал (его мог забрать тот, у кого токен и украли)
        revokeSession(w);
        if (w.jti) {
          revoke(w);
          store.addEvent(now(), w.login, 'logout', { role: w.role }, w.room);
        }
        return { ok: true };
      }
    },

    {
      /**
       * Переключение рабочего места: зарегистрированный человек равен сам себе и
       * выбирает, кем работать в этой смене — диспетчером или начальником.
       * Смена, логин и права владельца не меняются; меняется только роль токена.
       * Старая пара токенов отзывается, чтобы прежний режим не остался открытым.
       */
      method: 'POST', path: '/api/role', auth: 'desk', handler: async (ctx, w) => {
        const body = await readJson(ctx.req);
        const role = body?.role;
        if (role !== ROLES.DISPATCHER && role !== ROLES.SHIFT_LEAD) throw new HttpError(400, 'bad_role');
        if (!rooms.get(w.room)) throw new HttpError(410, 'room_closed');
        const refresh = verifyToken(body?.refreshToken, tokenSecret, now());
        if (refresh?.typ === 'refresh' && refresh.sub === w.sub) revoke(refresh);
        const session = { role, login: w.login, room: w.room, sid: w.sid, ...carryDevice(w) };
        revoke(w);
        store.addEvent(now(), w.login, 'role_switched', { from: w.role, to: role }, w.room);
        ctx.actor = session;
        return issue(session);
      }
    },

    {
      // Продление входа: по токену продления — новая пара. Смена закрылась сама (простой, ушли на
      // другой аэропорт) — поднимается под тем же кодом; закрыта кнопкой — 410, нужна новая
      method: 'POST', path: '/api/refresh', handler: async ctx => {
        if (rateLimited(ctx.ip)) throw new HttpError(429, 'too_many_attempts');
        const body = await readJson(ctx.req);
        const r = verifyToken(body?.refreshToken, tokenSecret, now());
        // Без sid — токен выдан до того, как выход стал гасить сессию целиком: его нельзя отозвать
        // выходом, поэтому не продлеваем (один раз войти заново)
        if (!r || r.typ !== 'refresh' || !r.sid || isRevoked(r) || !r.room) throw new HttpError(401, 'unauthorized');
        let room = rooms.get(r.room);
        if (!room && isDeskRole(r.role)) {
          const src = store.getRoom(r.room);
          if (src && ((src.owner ?? null) === ownerOf(r) || isMember(src.code, r.login))) room = rooms.reopen(r.room);
        }
        if (!room) throw new HttpError(410, 'room_closed');
        if (r.role === ROLES.ENGINEER && !room.host.hasWorker(r.workerId)) throw new HttpError(410, 'unknown_worker');
        revoke(r);
        const session = { role: r.role, login: r.login, room: room.code, sid: r.sid, ...(r.workerId ? { workerId: r.workerId } : {}), ...carryDevice(r) };
        ctx.actor = session;
        return issue(session);
      }
    },

    {
      /**
       * У каждого аэропорта своя смена со своим кодом: Шереметьево — K7Q2, Внуково — M3PA; вернулись
       * в Шереметьево — снова K7Q2. Тело: { key: ключ аэропорта, hint: код, который клиент помнит за ним }.
       * Ищется идущая смена этого аэропорта (по подсказке, у зарегистрированного — среди своих), затем
       * закрытая сама — поднимается под тем же кодом; иначе новая (схему клиент пришлёт по сокету).
       * Прежняя смена закроется, как только от неё отключатся, и будет ждать возвращения.
       */
      method: 'POST', path: '/api/rooms/airport', auth: 'desk', handler: async (ctx, w) => {
        if (!airportKeyOf) throw new HttpError(501, 'not_supported');
        const body = await readJson(ctx.req);
        const key = String(body.key ?? '');
        if (!AIRPORT_KEY_RE.test(key)) throw new HttpError(400, 'bad_airport');
        const hint = String(body.hint ?? '').toUpperCase().slice(0, 8);
        const owner = ownerOf(w);
        const mine = r => (r.owner ?? null) === owner;
        const keyOfState = (st, els, conns) => airportKeyOf(st?.airfieldMode ?? 'VDNKH', els ?? st?.customElements ?? [], conns ?? st?.customConnections ?? []);
        const keyOfLive = r => keyOfState(r.host.engine.getState());
        const current = rooms.get(w.room);
        let target = null;
        let how = 'same';
        if (current && keyOfLive(current) === key) target = current;
        if (!target && hint) {
          const live = rooms.get(hint);
          if (live && mine(live) && keyOfLive(live) === key) { target = live; how = 'live'; }
        }
        // Свои идущие — у учётной записи; на открытом стенде без неё смены разных людей не различить
        if (!target && sharesLive(owner)) {
          target = rooms.list().find(r => mine(r) && r !== current && keyOfLive(r) === key) ?? null;
          if (target) how = 'live';
        }
        if (!target) {
          const candidates = [...new Set([hint, ...(sharesLive(owner) ? store.closedRooms(30, owner).map(r => r.code) : [])].filter(Boolean))];
          for (const code of candidates) {
            const src = store.getRoom(code);
            if (!src || src.closedAt == null || !mine(src) || src.closeReason === 'closed_by_desk') continue;
            const snap = store.latestSnapshot(code);
            if (!snap || keyOfState(snap.snapshot?.state, snap.snapshot?.customElements, snap.snapshot?.customConnections) !== key) continue;
            target = rooms.reopen(code);
            if (target) { how = 'reopened'; break; }
          }
        }
        if (!target) {
          target = createRoomFor(ctx, { owner });
          if (!target) throw new HttpError(503, 'no_free_rooms');
          how = 'created';
        }
        target.parked = false;
        if (current && current !== target) current.parked = true;
        // Та же смена на другом аэропорту: код другой, PIN и участники те же
        if (how === 'created' && current) inheritAccess(current.code, target.code);
        if (!openStand) grant(target.code, w.login);
        store.addEvent(now(), w.login, 'airport_switch', { from: w.room, key, how }, target.code);
        const session = { role: w.role, login: w.login, room: target.code, sid: w.sid, ...carryDevice(w) };
        ctx.actor = session;
        return { ...issue(session), airport: { key, how } };
      }
    },

    {
      // Регистрация: своя учётная запись диспетчера — свои смены, свой архив. Сразу входит в новую смену
      method: 'POST', path: '/api/register', handler: async ctx => {
        if (!registration) throw new HttpError(403, 'registration_closed');
        if (rateLimited(ctx.ip)) throw new HttpError(429, 'too_many_attempts');
        const body = await readJson(ctx.req);
        const login = String(body.login ?? '').trim().toLowerCase();
        const password = String(body.password ?? '');
        if (!LOGIN_RE.test(login) || RESERVED_LOGINS.has(login) || parseShiftId(login)) throw new HttpError(400, 'bad_login');
        if (password.length < 8 || password.length > 200 || password.toLowerCase() === login) throw new HttpError(400, 'weak_password');
        if (store.hasUser(login)) throw new HttpError(409, 'login_taken');
        if (registerLimit.hit(ctx.ip)) throw new HttpError(429, 'too_many_registrations');
        // Сначала смена, потом учётная запись: не открылась смена (неверный PIN, нет мест) — логин не занят, можно повторить.
        // Открытый стенд — как раньше: своя смена сразу. Закрытый — роль и данные смены: начальник создаёт, остальные подключаются
        const role = openStand ? ROLES.DISPATCHER : deskRoleOf(body, null);
        let entered;
        if (openStand) {
          const picked = pickRoomFor(ctx, null, login);
          if (!picked.room) throw new HttpError(503, 'no_free_rooms');
          entered = { room: picked.room, picked };
        } else entered = enterShift(ctx, login, role, body);
        // Выбранная роль — роль по умолчанию для следующих входов; переключаться можно и потом
        store.putUser(login, hashPassword(password), role);
        if (!openStand) grant(entered.room.code, login);
        const session = { role, login, room: entered.room.code, ...deviceOf(body) };
        store.addEvent(now(), login, 'registered', { ip: ctx.ip, ...(session.dev ? { device: session.dev } : {}) }, session.room);
        metrics.inc('lineops_registrations_total', 'Регистрации пользователей');
        ctx.actor = session;
        return { ...issue(session), registered: true, ...(entered.pin ? { pin: entered.pin } : {}) };
      }
    },

    {
      method: 'POST', path: '/api/login', handler: async ctx => {
        if (rateLimited(ctx.ip)) throw new HttpError(429, 'too_many_attempts');
        const body = await readJson(ctx.req);
        const login = String(body.login ?? '').slice(0, 64);
        const password = String(body.password ?? '');
        const user = store.getUser(login) ?? store.getUser(login.toLowerCase());
        let session = null;
        let picked = null;
        let createdPin = null;
        if (user) {
          // Открытый стенд: учётные записи диспетчерской — без пароля
          if (!((openStand && password === '') || verifyPassword(password, user.passHash))) loginFailed(ctx, login, 'password');
          if (openStand) {
            // Открытый стенд: в свою смену; без кода — новая
            picked = body.room ? { room: rooms.get(body.room) ?? null, resumed: null, from: null } : pickRoomFor(ctx, body.resume, ownerOf({ login: user.login }));
            const room = picked.room;
            if (!room) throw new HttpError(body.room ? 410 : 503, body.room ? 'room_closed' : 'no_free_rooms');
            session = { role: user.role, login: user.login, room: room.code, ...deviceOf(body) };
          } else {
            const role = deskRoleOf(body, user);
            const entered = enterShift(ctx, user.login, role, body);
            picked = entered.picked;
            if (entered.pin) createdPin = entered.pin;
            session = { role, login: user.login, room: entered.room.code, ...deviceOf(body) };
          }
        } else {
          // Инженер: K7Q2-B1-07 или прежний w-b1-07 + room
          const parsed = parseShiftId(login);
          const roomCode = String(parsed?.room ?? body.room ?? '').toUpperCase();
          const room = rooms.get(roomCode);
          const workerId = parsed?.workerId ?? login;
          if (room && pinMisses.over(room.code)) throw new HttpError(429, 'too_many_attempts');
          // PIN инженеров сервера или PIN этой смены
          const a = access.get(room?.code);
          if (room && room.host.hasWorker(workerId) && (safeEqual(password, engineerPin) || (!!a?.pin && safeEqual(password, a.pin)))) {
            session = { role: ROLES.ENGINEER, login: workerId, workerId, room: room.code, ...deviceOf(body) };
          } else {
            // Неизвестный логин не должен отвечать быстрее неверного пароля
            verifyPassword(password, hashPassword('x'));
            if (room) pinMisses.hit(room.code);
            loginFailed(ctx, login, room ? 'worker_or_pin' : 'room');
          }
        }
        store.addEvent(now(), session.login, 'login', { role: session.role, ip: ctx.ip, ...(session.dev ? { device: session.dev, deviceName: session.devName ?? null } : {}) }, session.room);
        metrics.inc('lineops_logins_total', 'Попытки входа', { result: 'ok' });
        ctx.actor = session;
        return { ...issue(session), ...(picked ? resumedFields(picked) : {}), ...(createdPin ? { pin: createdPin } : {}) };
      }
    },

    {
      // Первый шаг входа: пароль верен — список своих идущих смен (в них возвращаются без PIN). Смену не открывает
      method: 'POST', path: '/api/account/check', handler: async ctx => {
        if (rateLimited(ctx.ip)) throw new HttpError(429, 'too_many_attempts');
        const body = await readJson(ctx.req);
        const login = String(body.login ?? '').slice(0, 64);
        const user = store.getUser(login) ?? store.getUser(login.toLowerCase());
        if (!user) { verifyPassword(String(body.password ?? ''), hashPassword('x')); loginFailed(ctx, login, 'password'); }
        if (!((openStand && body.password === '') || verifyPassword(String(body.password ?? ''), user.passHash))) loginFailed(ctx, login, 'password');
        return { login: user.login, role: user.role, shifts: shiftsOf(user.login) };
      }
    },

    {
      // Код и PIN своей смены: начальник сообщает их диспетчерам
      method: 'GET', path: '/api/shift/access', auth: 'desk', handler: (ctx, w) => {
        const a = access.get(w.room);
        return { room: w.room, pin: a?.pin ?? null, members: a ? [...a.members].sort() : [] };
      }
    },

    { method: 'GET', path: '/api/journal', auth: 'desk', handler: async (ctx, w) => redactEvents(await store.listEvents(journalQuery(ctx, w)), w) },
    { method: 'GET', path: '/api/commands', auth: 'desk', handler: async (ctx, w) => store.listCommands(journalQuery(ctx, w)) },
    {
      method: 'GET', path: '/api/decisions', auth: 'desk', handler: async (ctx, w) =>
        store.listDecisions({ ...journalQuery(ctx, w), taskId: ctx.url.searchParams.get('task') || undefined })
    },

    { method: 'GET', path: '/api/timeline', auth: 'desk', handler: async (ctx, w) => timelineFor(ctx, w.room, w) },

    {
      method: 'POST', path: '/api/weather/metar', auth: 'desk', handler: async (ctx, w) => {
        const room = rooms.get(w.room);
        if (!room) throw new HttpError(410, 'room_closed');
        if (!parseMetar) throw new HttpError(501, 'not_available');
        let got;
        try { got = await getMetar(); } catch (e) { ctx.log.warn('metar_failed', { err: e }); throw new HttpError(502, 'metar_unavailable'); }
        const { raw } = got;
        const wx = parseMetar(raw);
        // «METAR UUEE 141930Z» — источник погоды для журнала и сообщения диспетчеру
        const stamp = raw.split(/\s+/).slice(0, 3).join(' ');
        const err = room.host.execute(w, { type: 'SET_WEATHER', mode: wx.mode, source: stamp });
        if (err) return { status: 403, body: { error: err, message: COMMAND_ERROR_TEXT[err] ?? err } };
        return { raw, mode: wx.mode, reason: wx.reason, tempC: wx.tempC, visibilityM: wx.visibilityM, cached: got.cached, stale: got.stale, ageSec: got.ageSec };
      }
    },

    // LineOps Copilot AI: аналитика дефектов, MEL и поддержка диспетчера
    {
      method: 'POST', path: '/api/ai/parse-call', handler: async ctx => {
        const body = await readJson(ctx.req).catch(() => ({}));
        const text = typeof body?.text === 'string' ? body.text : '';
        if (!text.trim()) throw new HttpError(400, 'missing_text');
        return await parseCall(text);
      }
    },
    {
      method: 'POST', path: '/api/ai/mel-advice', handler: async ctx => {
        const body = await readJson(ctx.req).catch(() => ({}));
        return await melAdvice(body || {});
      }
    },
    {
      method: 'POST', path: '/api/ai/explain-dispatch', auth: 'desk', handler: async (ctx, w) => {
        const body = await readJson(ctx.req).catch(() => ({}));
        const room = rooms.get(w.room);
        if (!room) throw new HttpError(410, 'room_closed');
        return await explainDispatch({ ...body, roomHost: room?.host });
      }
    },
    {
      method: 'POST', path: '/api/ai/shift-summary', auth: 'desk', handler: async (ctx, w) => {
        const room = rooms.get(w.room);
        if (!room) throw new HttpError(410, 'room_closed');
        return await shiftSummary({ roomHost: room?.host, roomCode: w.room, store });
      }
    },
    {
      method: 'POST', path: '/api/ai/copilot', auth: 'desk', handler: async (ctx, w) => {
        const body = await readJson(ctx.req).catch(() => ({}));
        const prompt = typeof body?.prompt === 'string' ? body.prompt : '';
        if (!prompt.trim()) throw new HttpError(400, 'missing_prompt');
        const room = rooms.get(w.room);
        if (!room) throw new HttpError(410, 'room_closed');
        return await copilotQuery({ prompt, roomHost: room?.host, roomCode: w.room });
      }
    }
  ];

  const integration = createIntegration({
    store, rooms, now, log, metrics, HttpError, readJson, slidingLimit, intParam, 
    fetchImpl: webhookFetch, allowPrivateWebhooks, airportKeyOf,
    archive: { item: archiveItem, canSee: canSeeRoom, ownerOf, journal: timelineFor },
    sessions: { getSessions: () => getSessionsData(null), revokeSession }
  });
  ROUTES.push(...integration.routes);
  if (testTick) {
    ROUTES.push({
      method: 'POST', path: '/api/test/tick', auth: null, quiet: true, handler: () => {
        const list = rooms.list();
        for (const room of list) room.host.tick();
        return { ok: true, ticks: list.length };
      }
    });
  }

  const routeByPath = new Map();
  // Пути с параметром ({id}) проверяются после точных: /api/v1/calls/preview — не вызов с номером preview
  const paramPaths = [];
  for (const r of ROUTES) {
    if (!routeByPath.has(r.path)) {
      routeByPath.set(r.path, new Map());
      if (r.path.includes('{')) paramPaths.push({ path: r.path, re: new RegExp(`^${r.path.replace(/\{(\w+)\}/g, '(?<$1>[^/]+)')}$`) });
    }
    routeByPath.get(r.path).set(r.method, r);
  }
  const matchPath = path => {
    const exact = routeByPath.get(path);
    if (exact) return { byMethod: exact, params: {} };
    for (const p of paramPaths) {
      const m = p.re.exec(path);
      if (m) return { byMethod: routeByPath.get(p.path), params: Object.fromEntries(Object.entries(m.groups).map(([k, v]) => [k, decodeURIComponent(v)])) };
    }
    return { byMethod: undefined, params: {} };
  };

  const CORS_HEADERS = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, PUT, DELETE, PATCH, OPTIONS',
    'access-control-allow-headers': 'Content-Type, Authorization, x-room, x-request-id'
  };

  const send = (ctx, status, out) => {
    const { res } = ctx;
    const base = { 'x-request-id': ctx.reqId, 'cache-control': 'no-store', ...CORS_HEADERS };
    if (out?.[RAW]) {
      res.writeHead(status, { ...base, 'content-type': out.type, ...out.headers });
      res.end(out.body);
      return;
    }
    res.writeHead(status, { ...base, 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(out));
  };

  const fail = (ctx, status, code, detail) => {
    ctx.errorCode = code;
    send(ctx, status, { error: code, message: ERROR_TEXT[code] ?? COMMAND_ERROR_TEXT[code] ?? code, ...(detail ? { detail } : {}), requestId: ctx.reqId });
  };

  const server = http.createServer(async (req, res) => {
    const t0 = process.hrtime.bigint();
    const url = new URL(req.url, 'http://x');
    const ctx = { req, res, url, reqId: requestIdOf(req), ip: clientIp(req), actor: null, errorCode: null, log: null, route: null };
    ctx.log = log.child({ reqId: ctx.reqId });

    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'x-request-id': ctx.reqId, ...CORS_HEADERS });
      res.end();
      return;
    }
    const path = normalizePath(url.pathname);
    let matched;
    try { matched = matchPath(path); } catch { matched = { byMethod: undefined, params: {} }; }
    const { byMethod, params } = matched;
    const route = byMethod?.get(req.method) ?? null;
    ctx.route = route;
    ctx.params = params;

    res.on('finish', () => {
      const sec = Number(process.hrtime.bigint() - t0) / 1e9;
      const label = route ? route.path : byMethod ? path : 'unmatched';
      metrics.inc('lineops_http_requests_total', 'HTTP-запросы', { method: req.method, route: label, status: res.statusCode });
      metrics.observe('lineops_http_request_duration_seconds', 'Время ответа HTTP', { route: label }, sec);
      const lvl = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 && res.statusCode !== 401 && res.statusCode !== 404 ? 'warn' : route?.quiet ? 'debug' : 'info';
      ctx.log[lvl]('http', {
        method: req.method, path, status: res.statusCode, ms: Math.round(sec * 1000 * 10) / 10, ip: ctx.ip,
        ...(ctx.actor ? { actor: ctx.actor.login, role: ctx.actor.role, room: ctx.actor.room } : {}),
        ...(ctx.errorCode ? { error: ctx.errorCode } : {})
      });
    });

    if ((req.method === 'GET' || req.method === 'HEAD') && (path === '/LineOps.apk' || path === '/dist-apk/LineOps.apk' || path === '/api/apk' || path === '/LineOps.apk.idsig' || path.endsWith('.apk.idsig'))) {
      const isIdSig = path.endsWith('.idsig');
      const filename = isIdSig ? 'LineOps.apk.idsig' : 'LineOps.apk';
      const contentType = isIdSig ? 'application/octet-stream' : 'application/vnd.android.package-archive';
      const candidates = [
        `dist-apk/${filename}`,
        `dist/${filename}`,
        `public/${filename}`
      ];
      let found = null;
      for (const p of candidates) {
        const full = resolve(p);
        if (existsSync(full)) { found = full; break; }
      }
      if (found) {
        const stat = statSync(found);
        const headers = {
          'x-request-id': ctx.reqId,
          'x-content-type-options': 'nosniff',
          'accept-ranges': 'bytes',
          'content-type': contentType,
          'content-disposition': `attachment; filename="${filename}"`,
          'cache-control': 'public, max-age=3600'
        };

        const range = req.headers.range;
        if (range && req.method === 'GET') {
          // bytes=start-end | bytes=start- | bytes=-suffix; всё остальное считается обычным запросом
          const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
          if (m && (m[1] !== '' || m[2] !== '')) {
            let start;
            let end;
            if (m[1] === '') {
              const suffix = parseInt(m[2], 10);
              start = Math.max(0, stat.size - suffix);
              end = stat.size - 1;
            } else {
              start = parseInt(m[1], 10);
              end = m[2] ? Math.min(parseInt(m[2], 10), stat.size - 1) : stat.size - 1;
            }
            if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || start >= stat.size) {
              res.writeHead(416, { 'content-range': `bytes */${stat.size}` });
              res.end();
              return;
            }
            headers['content-range'] = `bytes ${start}-${end}/${stat.size}`;
            headers['content-length'] = String(end - start + 1);
            res.writeHead(206, headers);
            const stream = createReadStream(found, { start, end });
            stream.on('error', () => { try { res.destroy(); } catch {} });
            res.on('close', () => { stream.destroy(); });
            stream.pipe(res);
            return;
          }
        }

        headers['content-length'] = String(stat.size);
        res.writeHead(200, headers);
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        const stream = createReadStream(found);
        stream.on('error', () => { try { res.destroy(); } catch {} });
        res.on('close', () => { stream.destroy(); });
        stream.pipe(res);
        return;
      }
      res.writeHead(404, { 'x-request-id': ctx.reqId, 'content-type': 'text/plain; charset=utf-8' });
      res.end('APK not found\n');
      return;
    }

    try {
      if (!route) throw new HttpError(byMethod ? 405 : 404, byMethod ? 'method_not_allowed' : 'not_found');
      const w = who(ctx, route.auth);
      const out = await route.handler(ctx, w);
      if (out && !out[RAW] && !Array.isArray(out) && typeof out.status === 'number' && 'body' in out) {
        if (out.status >= 400) ctx.errorCode = out.body?.error;
        send(ctx, out.status, out.status >= 400 ? { ...out.body, requestId: ctx.reqId } : out.body);
      } else send(ctx, 200, out);
    } catch (e) {
      if (e instanceof HttpError) { if (e.retryAfterSec) res.setHeader('retry-after', String(e.retryAfterSec)); fail(ctx, e.status, e.code, e.detail); return; }
      ctx.log.error('http_unhandled', { method: req.method, path, err: e });
      fail(ctx, 500, 'internal');
    }
  });

  // Оптимальное сжатие сообщений: тяжелые снимки сжимаются на лету без утечек памяти и избыточного оверхеда CPU
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: WS_MAX_PAYLOAD,
    perMessageDeflate: {
      threshold: 1024,
      zlibDeflateOptions: { level: 6, memLevel: 7 },
      clientNoContextTakeover: true,
      serverNoContextTakeover: true
    }
  });

  server.on('upgrade', (req, socket, head) => {
    const path = normalizePath(new URL(req.url, 'http://x').pathname);
    if (path !== '/ws') { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  });

  /** @type {Set<{ ws: any, alive: boolean, authed: () => boolean, dead: () => void }>} */
  const conns = new Set();
  let heartbeat = null;
  const beat = () => {
    for (const c of conns) {
      if (!c.alive) { c.dead(); continue; }
      c.alive = false;
      try { c.ws.ping(); } catch { /* закрывается */ }
      if (c.authed() && c.ws.readyState === 1) c.ws.send(`{"t":"hb","ts":${now()}}`);
    }
  };

  wss.on('connection', (ws, req) => {
    let client = null;
    let hub = null;
    const connId = randomBytes(4).toString('hex');
    const openedAt = now();
    let clog = log.child({ conn: connId, ip: req ? clientIp(req) : '?' });
    let closeInfo = null;
    wsOpen++;
    metrics.inc('lineops_ws_connections_total', 'Открытые WebSocket за всё время');
    const send = msg => {
      if (ws.readyState === 1) {
        try {
          ws.send(JSON.stringify(msg));
        } catch (err) {
          clog.warn('ws_send_failed', { err: String(err) });
        }
      }
    };
    const close = (code, reason) => { closeInfo = { code, reason }; try { ws.close(code, reason); } catch { try { ws.terminate(); } catch {} } };
    const authTimer = setTimeout(() => close(4001, 'auth_timeout'), AUTH_TIMEOUT_MS);
    const conn = {
      ws, alive: true, authed: () => !!client,
      dead: () => { closeInfo = { code: 1006, reason: 'heartbeat_timeout' }; metrics.inc('lineops_ws_dead_total', 'Соединения без ответа на ping'); ws.terminate(); }
    };
    conns.add(conn);
    ws.on('pong', () => { conn.alive = true; });

    let bucket = null;
    let dropped = 0;
    let dropSince = 0;
    ws.on('message', raw => {
      conn.alive = true;
      const size = raw.length ?? raw.byteLength ?? 0;
      if (size > (client ? WS_MAX_PAYLOAD : WS_SMALL_PAYLOAD)) {
        metrics.inc('lineops_ws_limited_total', 'Сообщения WebSocket сверх пределов', { reason: 'too_large' });
        clog.warn('ws_too_large', { bytes: size, authed: !!client });
        close(1009, 'too_large');
        return;
      }
      if (bucket) {
        const t = now();
        bucket.tokens = Math.min(bucket.burst, bucket.tokens + ((t - bucket.at) / 1000) * bucket.perSec);
        bucket.at = t;
        if (bucket.tokens < 1) {
          if (t - dropSince > WS_FLOOD_WINDOW_MS) { dropSince = t; dropped = 0; }
          if (dropped++ === 0) clog.warn('ws_rate_limited');
          metrics.inc('lineops_ws_limited_total', 'Сообщения WebSocket сверх пределов', { reason: 'rate' });
          if (dropped >= WS_FLOOD_CLOSE) { close(1008, 'rate_limited'); return; }
          try { const m = JSON.parse(raw.toString()); if (m?.t === 'cmd' && m.id !== undefined) send({ t: 'ack', id: m.id, ok: false, error: 'rate_limited', message: COMMAND_ERROR_TEXT.rate_limited }); } catch { /* мусор */ }
          return;
        }
        bucket.tokens -= 1;
      }
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch {
        clog.debug('ws_bad_json');
        if (!client) close(4000, 'bad_request');
        return;
      }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
        clog.debug('ws_bad_json');
        if (!client) close(4000, 'bad_request');
        return;
      }
      if (!client) {
        const w = msg?.t === 'auth' ? verifyToken(msg.token, tokenSecret, now()) : null;
        if (!w || w.typ === 'refresh' || isRevoked(w)) { close(4003, 'unauthorized'); return; }
        clearTimeout(authTimer);
        const room = rooms.get(w.room);
        clog = clog.child({ actor: w.login, role: w.role, room: w.room });
        if (!room) {
          // Смена закрыта — клиент начинает новую (диспетчерская) или входит заново
          send({ t: 'room_closed', reason: 'closed' });
          close(4410, 'room_closed');
          return;
        }
        hub = room.host;
        client = {
          sid: w.sid,
          role: w.role,
          login: w.login,
          workerId: w.workerId ?? null,
          dev: w.dev ?? null,
          devName: w.devName ?? null,
          deviceId: w.deviceId ?? w.dev ?? null,
          send,
          kick: reason => {
            try {
              if (reason === 'session_preempted') {
                send({ t: 'session_preempted', reason: 'Сессия завершена: выполнен вход с другого устройства.' });
              }
            } catch {}
            close(reason === 'session_preempted' ? 4009 : 4410, typeof reason === 'string' ? reason : 'room_closed');
          },
          congested: () => ws.bufferedAmount > WS_BACKLOG_BYTES
        };
        conn.client = client;
        if (w.jti) {
          if (!socketsByJti.has(w.jti)) socketsByJti.set(w.jti, new Set());
          const closeMe = () => close(4003, 'token_revoked');
          socketsByJti.get(w.jti).add(closeMe);
          ws.once('close', () => {
            const set = socketsByJti.get(w.jti);
            if (set) {
              set.delete(closeMe);
              if (set.size === 0) socketsByJti.delete(w.jti);
            }
          });
        }
        if (w.sid) {
          if (!socketsBySid.has(w.sid)) socketsBySid.set(w.sid, new Set());
          const closeBySid = () => close(4003, 'session_revoked');
          socketsBySid.get(w.sid).add(closeBySid);
          ws.once('close', () => {
            const set = socketsBySid.get(w.sid);
            if (set) {
              set.delete(closeBySid);
              if (set.size === 0) socketsBySid.delete(w.sid);
            }
          });

          const s = trackedSessions.get(w.sid) || registerOrUpdateSession(w, { ip: clientIp(req), req });
          if (s) {
            s.activeSockets = (s.activeSockets || 0) + 1;
            s.lastSeenAt = now();
            if (s.status !== 'REVOKED') s.status = 'ONLINE';
          }
        }
        if (client.role === ROLES.ENGINEER && !hub.hasWorker(client.workerId)) {
          // Смену пересобрали: такого сотрудника больше нет
          close(4004, 'unknown_worker');
          client = null;
          return;
        }
        const rate = isDeskRole(client.role) ? WS_RATE.desk : WS_RATE.engineer;
        bucket = { ...rate, tokens: rate.burst, at: now() };
        send({ t: 'ready', role: client.role, workerId: client.workerId, room: room.code });
        hub.addClient(client);
        clog.info('ws_ready');
        return;
      }
      if (client?.sid) {
        const s = trackedSessions.get(client.sid);
        if (s) s.lastSeenAt = now();
      }
      hub.onMessage(client, msg);
    });
    ws.on('close', (code, reason) => {
      clearTimeout(authTimer);
      conns.delete(conn);
      wsOpen--;
      if (client?.sid) {
        const s = trackedSessions.get(client.sid);
        if (s) {
          s.activeSockets = Math.max(0, (s.activeSockets || 1) - 1);
          s.lastSeenAt = now();
          if (s.activeSockets === 0 && s.status !== 'REVOKED') s.status = 'IDLE';
        }
      }
      if (client) hub.removeClient(client);
      const info = closeInfo ?? { code, reason: reason?.toString() || '' };
      metrics.inc('lineops_ws_closed_total', 'Закрытые WebSocket по коду', { code: info.code });
      // Отказ во входе — предупреждение, обычное закрытие вкладки — запись уровня info
      clog[[4001, 4003, 1008, 1009].includes(info.code) ? 'warn' : 'info']('ws_closed', { code: info.code, reason: info.reason, sec: Math.round((now() - openedAt) / 1000), authed: !!client });
    });
    ws.on('error', e => { clog.warn('ws_error', { err: e }); ws.close(); });
  });

  return {
    rooms,
    metrics,
    /** Пределы сокета (для тестов и документации) */
    wsLimits: { smallPayload: WS_SMALL_PAYLOAD, maxPayload: WS_MAX_PAYLOAD, rate: WS_RATE, floodClose: WS_FLOOD_CLOSE },
    /** Таблица маршрутов: по ней тест сверяет OpenAPI */
    routes: ROUTES.map(r => ({ method: r.method, path: r.path, auth: r.auth ?? null })),
    /** Первая открытая смена (для тестов и простых сценариев с одной сменой) */
    get hub() {
      const all = rooms.list();
      return all[0]?.host ?? null;
    },
    server,
    /** Запуск часов смен и HTTP; в тестах часы можно не запускать и вызывать hub.tick() */
    listen: (port, host = '0.0.0.0', { runClock = true } = {}) => new Promise(resolve => {
      if (runClock && !testTick) rooms.start();
      heartbeat = setInterval(beat, heartbeatMs);
      server.listen(port, host, () => resolve(server.address().port));
    }),
    close: () => new Promise(resolve => {
      rooms.stop();
      integration.close();
      clearInterval(heartbeat);
      for (const c of wss.clients) c.terminate();
      wss.close(() => server.close(() => resolve()));
    })
  };
}
