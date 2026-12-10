/**
 * Точка входа сервера LineOps.
 *
 *   LINEOPS_PORT              порт (8787)
 *   LINEOPS_DB                файл SQLite (./data/lineops.db)
 *   LINEOPS_ENGINEER_PIN      PIN смены для входа инженеров
 *   LINEOPS_DISPATCHER_PASSWORD, LINEOPS_CHIEF_PASSWORD   пароли учётных записей
 *   LINEOPS_REGISTRATION      0 — выключить регистрацию своих учётных записей (по умолчанию включена)
 *   LINEOPS_DOCS              0 — не отдавать /api/openapi.json и /api/docs наружу (по умолчанию отдаёт)
 *   LINEOPS_WEBHOOK_ALLOW_PRIVATE  1 — вебхуки могут вести во внутреннюю сеть (закрытый контур, показ)
 *   LINEOPS_OPEN_STAND        1 — тестовый стенд: диспетчерская входит без пароля и сайт
 *                             сразу показывает смену сервера (по умолчанию: да, кроме production)
 *   LINEOPS_TELEGRAM_TOKEN    токен бота Telegram (@BotFather); без него бот не запускается
 *   LINEOPS_ARCHIVE_KEEP      сколько закрытых смен хранится в архиве (100); старшие удаляются целиком
 *   LINEOPS_IDLE_MS           через сколько мс без диспетчерской смена закрывается сама (300000)
 *   LINEOPS_LOG_LEVEL         debug | info | warn | error — подробность журнала работы (info)
 *   LINEOPS_LOG_FORMAT        json | pretty (в терминале pretty, в контейнере json)
 *
 * Без явных паролей: в разработке «demo» с предупреждением, при NODE_ENV=production
 * (образ api) — случайные, один раз печатаются в лог.
 */
import { mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { hashPassword, verifyPassword } from './auth.mjs';
import { createSealer } from './seal.mjs';
import { existsSync } from 'node:fs';
import { createApp } from './app.mjs';
import { openStore } from './store.mjs';
import { createLogger } from './log.mjs';
import { Metrics } from './metrics.mjs';

const log = createLogger({ base: { svc: 'lineops-api' } });
// Сбой, который никто не поймал, попадает в журнал с трассировкой, а не теряется
process.on('unhandledRejection', e => log.error('unhandled_rejection', { err: e }));
process.on('uncaughtException', e => { log.fatal('uncaught_exception', { err: e }); process.exit(1); });

// Ядро смены — тот же TypeScript, что и в браузере, собранный в один модуль
const enginePath = new URL('./build/engine.mjs', import.meta.url);
if (!existsSync(enginePath)) {
  log.fatal('нет server/build/engine.mjs — выполните npm run build:engine');
  process.exit(1);
}
const engineLib = await import(enginePath.href);
const { ShiftEngine, parseMetarWeather } = engineLib;

const production = process.env.NODE_ENV === 'production';
const port = Number(process.env.LINEOPS_PORT) || 8787;
const dbPath = process.env.LINEOPS_DB || './data/lineops.db';
const databaseUrl = process.env.DATABASE_URL || process.env.LINEOPS_DATABASE_URL;

// Шифрование данных в базе: ключ в LINEOPS_DATA_KEY (seal.mjs). Без него данные хранятся открыто
const sealer = createSealer(process.env.LINEOPS_DATA_KEY);
if (production && !sealer.enabled) log.warn('LINEOPS_DATA_KEY не задан: снимки смен, журналы, имена и секреты лежат в базе открытым текстом');

let store;
if (databaseUrl) {
  try {
    const { openPgStore } = await import('./pgStore.mjs');
    store = await openPgStore(databaseUrl, { log: log.child({ mod: 'pg' }), sealer });
    log.info('store_ready', { kind: 'postgres', encrypted: sealer.enabled });
  } catch (err) {
    if (!production && (err.code === 'ENOTFOUND' || err.code === 'ECONNREFUSED' || String(err).includes('ENOTFOUND'))) {
      log.warn('postgres_unreachable', { err: err.message, fallback: 'sqlite' });
      if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
      store = openStore(dbPath, { sealer });
      log.info('store_ready', { kind: 'sqlite', path: dbPath, fallback: true, encrypted: sealer.enabled });
    } else {
      throw err;
    }
  }
} else {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  store = openStore(dbPath, { sealer });
  log.info('store_ready', { kind: 'sqlite', path: dbPath, encrypted: sealer.enabled });
}

const randomSecret = () => randomBytes(9).toString('base64url');

/**
 * Пароль учётной записи / PIN смены.
 *   — задан в окружении: берётся он и всегда перезаписывает сохранённый;
 *   — не задан, режим production: один раз генерируется случайный и печатается
 *     в лог (в базе остаётся только хэш), на публичном стенде «demo» недопустим;
 *   — не задан, разработка: «demo» с предупреждением.
 */
function credential(envName, label) {
  const fromEnv = process.env[envName];
  if (fromEnv) return { value: fromEnv, explicit: true };
  // Удобный пароль для локальной разработки; в production его нет — сгенерируется случайный
  if (envName === 'LINEOPS_PASSWORD' && !production) {
    return { value: 'lineops', explicit: true };
  }
  if (!production) {
    log.warn(`${label}: пароль по умолчанию «demo», задайте ${envName}`);
    return { value: 'demo', explicit: false };
  }
  return { value: null, explicit: false, label, envName };
}

const accounts = [
  ['dispatcher', 'LINEOPS_DISPATCHER_PASSWORD', 'DISPATCHER'],
  ['chief', 'LINEOPS_CHIEF_PASSWORD', 'SHIFT_LEAD'],
  ['lineops', 'LINEOPS_PASSWORD', 'SHIFT_LEAD']
];

for (const [login, envName, role] of accounts) {
  const c = credential(envName, `учётная запись ${login}`);
  if (c.value !== null) {
    // Явно заданный пароль перезаписывает; «demo» ставится только в пустую базу
    if (c.explicit || !store.hasUser(login)) store.putUser(login, hashPassword(c.value), role);
  } else if (!store.hasUser(login)) {
    const generated = randomSecret();
    store.putUser(login, hashPassword(generated), role);
    // Единственное место, где секрет попадает в журнал — намеренно и один раз
    log.warn(`${login}: сгенерирован пароль ${generated} (показан один раз, задайте ${envName}, чтобы выбрать свой)`);
  }
}

let pin;
const pinCred = credential('LINEOPS_ENGINEER_PIN', 'PIN инженеров');
if (pinCred.value !== null) pin = pinCred.value;
else {
  // PIN не хранится в открытом виде нигде, кроме таблицы meta этой же базы
  let created = false;
  pin = store.meta('engineer_pin', () => { created = true; return randomSecret(); });
  if (created) log.warn(`PIN инженеров сгенерирован: ${pin} (задайте LINEOPS_ENGINEER_PIN, чтобы выбрать свой)`);
}

const openStand = process.env.LINEOPS_OPEN_STAND === '1';
if (openStand) log.warn('открытый стенд: диспетчерская и начальник смены входят без пароля');

const app = createApp({
  store,
  // Только для differential: фоновые тики выключены, тик вызывается через /api/test/tick.
  testTick: process.env.LINEOPS_TEST_TICK === '1',
  engineerPin: pin,
  openStand,
  // Регистрация своих учётных записей диспетчера; LINEOPS_REGISTRATION=0 — выключить (закрытый стенд)
  registration: process.env.LINEOPS_REGISTRATION !== '0',
  // Спецификация API и Swagger UI; LINEOPS_DOCS=0 — не отдавать наружу (на проде закрыто)
  docs: process.env.LINEOPS_DOCS !== '0',
  // Закрытый контур: получатели вебхуков живут во внутренней сети
  allowPrivateWebhooks: process.env.LINEOPS_WEBHOOK_ALLOW_PRIVATE === '1',
  createEngine: () => new ShiftEngine({ airfieldMode: 'VDNKH' }),
  restoreEngine: snap => ShiftEngine.restore(snap),
  airportKeyOf: engineLib.airportKeyOf,
  parseMetar: parseMetarWeather,
  archiveKeep: Number(process.env.LINEOPS_ARCHIVE_KEEP) || undefined,
  idleMs: Number(process.env.LINEOPS_IDLE_MS) || undefined,
  log,
  metrics: new Metrics()
});
const bound = await app.listen(port);
log.info('listening', { port: bound, openStand, rooms: app.rooms.list().length, version: process.env.LINEOPS_VERSION || 'dev' });

// Корпоративный бот в Telegram: включается токеном
let stopBot = null;
if (process.env.LINEOPS_TELEGRAM_TOKEN) {
  const { startTelegramBot } = await import('./botMain.mjs');
  stopBot = await startTelegramBot({ token: process.env.LINEOPS_TELEGRAM_TOKEN, rooms: app.rooms, store, lib: engineLib, openStand, log: log.child({ mod: 'bot' }),
    // Вне тестового стенда вход в бота требует PIN инженеров и пароль начальника смены, как на сайте
    auth: { engineerPin: pin, checkLead: password => { const u = store.getUser('chief'); return !!u && verifyPassword(password, u.passHash); } } })
    .catch(e => { log.warn('bot_not_started', { err: e }); return null; });
}

const stop = async signal => { log.info('shutdown', { signal }); stopBot?.(); await app.close(); await store.close(); process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
