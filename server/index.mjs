/**
 * Точка входа сервера LineOps.
 *
 *   LINEOPS_PORT              порт (8787)
 *   LINEOPS_DB                файл SQLite (./data/lineops.db)
 *   LINEOPS_ENGINEER_PIN      PIN смены для входа инженеров
 *   LINEOPS_DISPATCHER_PASSWORD, LINEOPS_CHIEF_PASSWORD   пароли учётных записей
 *   LINEOPS_OPEN_STAND        1 — тестовый стенд: диспетчерская входит без пароля и сайт
 *                             сразу показывает смену сервера (по умолчанию: да, кроме production)
 *   LINEOPS_TELEGRAM_TOKEN    токен бота Telegram (@BotFather); без него бот не запускается
 *
 * Без явных паролей: в разработке «demo» с предупреждением, при NODE_ENV=production
 * (образ api) — случайные, один раз печатаются в лог.
 */
import { mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { hashPassword } from './auth.mjs';
import { existsSync } from 'node:fs';
import { createApp } from './app.mjs';
import { openStore } from './store.mjs';

// Ядро смены — тот же TypeScript, что и в браузере, собранный в один модуль
const enginePath = new URL('./build/engine.mjs', import.meta.url);
if (!existsSync(enginePath)) {
  console.error('[lineops] нет server/build/engine.mjs — выполните npm run build:engine');
  process.exit(1);
}
const engineLib = await import(enginePath.href);
const { ShiftEngine, parseMetarWeather } = engineLib;

const production = process.env.NODE_ENV === 'production';
const port = Number(process.env.LINEOPS_PORT) || 8787;
const dbPath = process.env.LINEOPS_DB || './data/lineops.db';
const databaseUrl = process.env.DATABASE_URL || process.env.LINEOPS_DATABASE_URL;

let store;
if (databaseUrl) {
  const { openPgStore } = await import('./pgStore.mjs');
  store = await openPgStore(databaseUrl);
  console.log('[lineops] подключено к PostgreSQL');
} else {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  store = openStore(dbPath);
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
  if (!production) {
    console.warn(`[lineops] ${label}: пароль по умолчанию «demo», задайте ${envName}`);
    return { value: 'demo', explicit: false };
  }
  return { value: null, explicit: false, label, envName };
}

const accounts = [
  ['dispatcher', 'LINEOPS_DISPATCHER_PASSWORD', 'DISPATCHER'],
  ['chief', 'LINEOPS_CHIEF_PASSWORD', 'SHIFT_LEAD']
];

for (const [login, envName, role] of accounts) {
  const c = credential(envName, `учётная запись ${login}`);
  if (c.value !== null) {
    // Явно заданный пароль перезаписывает; «demo» ставится только в пустую базу
    if (c.explicit || !store.hasUser(login)) store.putUser(login, hashPassword(c.value), role);
  } else if (!store.hasUser(login)) {
    const generated = randomSecret();
    store.putUser(login, hashPassword(generated), role);
    console.warn(`[lineops] ${login}: сгенерирован пароль ${generated} (показан один раз, задайте ${envName}, чтобы выбрать свой)`);
  }
}

let pin;
const pinCred = credential('LINEOPS_ENGINEER_PIN', 'PIN инженеров');
if (pinCred.value !== null) pin = pinCred.value;
else {
  // PIN не хранится в открытом виде нигде, кроме таблицы meta этой же базы
  let created = false;
  pin = store.meta('engineer_pin', () => { created = true; return randomSecret(); });
  if (created) console.warn(`[lineops] PIN инженеров сгенерирован: ${pin} (задайте LINEOPS_ENGINEER_PIN, чтобы выбрать свой)`);
}

const openStand = process.env.LINEOPS_OPEN_STAND ? process.env.LINEOPS_OPEN_STAND === '1' : !production;
if (openStand) console.warn('[lineops] открытый стенд: диспетчерская и начальник смены входят без пароля');

const app = createApp({
  store,
  engineerPin: pin,
  openStand,
  createEngine: () => new ShiftEngine(),
  restoreEngine: snap => ShiftEngine.restore(snap),
  parseMetar: parseMetarWeather
});
const bound = await app.listen(port);
console.log(`[lineops] сервер на порту ${bound}, база ${dbPath}`);

// Корпоративный бот в Telegram: включается токеном
let stopBot = null;
if (process.env.LINEOPS_TELEGRAM_TOKEN) {
  const { startTelegramBot } = await import('./botMain.mjs');
  stopBot = await startTelegramBot({ token: process.env.LINEOPS_TELEGRAM_TOKEN, rooms: app.rooms, store, lib: engineLib })
    .catch(e => { console.warn(`[lineops] бот Telegram не запущен: ${e.message}`); return null; });
}

const stop = async () => { stopBot?.(); await app.close(); store.close(); process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
