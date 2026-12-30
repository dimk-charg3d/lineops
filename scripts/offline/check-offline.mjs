// Проверка офлайн-версии LineOps.html в настоящем браузере без сети.
//
//   node scripts/offline/check-offline.mjs dist-offline/LineOps.html [папка для скриншотов]
//
// Открывает файл через file:// с отключённой сетью и проверяет: страница без
// ошибок, шрифты встроены, сценарий отрабатывает, 14 контрольных тестов
// проходят прямо в браузере, приложение инженера во второй вкладке видит
// диспетчерскую. Нужен пакет playwright (в CI ставится отдельно) и Chromium;
// путь к своему Chromium — в CHROMIUM. Издатель: Фастовец Дмитрий.
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const skip = reason => {
  console.log(`OFFLINE CHECK SKIP: ${reason}`);
  process.exit(0);
};

const file = path.resolve(process.argv[2] || 'dist-offline/LineOps.html');
const shots = process.argv[3];
if (!fs.existsSync(file)) { console.error(`нет файла ${file}: сначала npm run build:offline`); process.exit(1); }
const url = 'file://' + file;

let playwright;
try {
  playwright = require(process.env.PLAYWRIGHT || 'playwright');
} catch (err) {
  skip(`Playwright недоступен (${err.code || err.message}). Установите playwright или задайте PLAYWRIGHT=<путь>.`);
}
if (!playwright?.chromium) skip('модуль Playwright найден, но chromium в нём отсутствует');

let browser;
try {
  browser = await playwright.chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args: ['--no-sandbox'] });
} catch (err) {
  if (/Executable doesn't exist|Failed to launch|is not found|ENOENT/i.test(String(err))) {
    skip(`Chromium недоступен: ${String(err).split('\n')[0]}`);
  }
  throw err;
}
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, offline: true });
const errors = [];
const watch = (p) => {
  p.on('pageerror', e => errors.push(`ошибка на странице: ${e.message}`));
  // Chrome предупреждает о вибрации тревоги AOG до первого касания страницы — это не ошибка
  p.on('console', m => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (text.includes('navigator.vibrate')) return;
    // В офлайн-режиме сетевые пробы (health, LineProxy, endpoints.json) закономерно не находят сервер
    if (/net::ERR_INTERNET_DISCONNECTED|net::ERR_FAILED|CORS policy|WebSocket connection to|Fetch API cannot load/i.test(text)) return;
    errors.push(`консоль: ${text.slice(0, 200)}`);
  });
  p.on('requestfailed', r => {
    const u = r.url();
    if (u.startsWith('data:')) return;
    if (/^(?:https?|wss?):/.test(u) || u.endsWith('/endpoints.json') || u.endsWith('/api/health')) return;
    errors.push(`не загрузилось: ${u.slice(0, 120)}`);
  });
};
const fail = [];
const check = (ok, what) => { console.log(`${ok ? '✓' : '✗'} ${what}`); if (!ok) fail.push(what); };

const desk = await ctx.newPage(); watch(desk);
await desk.goto(url + '?splash=0&noblueprint=1');
await desk.waitForTimeout(3000);
const deskText = await desk.evaluate(() => document.body.innerText);
check(deskText.includes('Сценарии') && deskText.includes('Новая заявка'), 'диспетчерская открылась на перроне SVO');
const fonts = await desk.evaluate(async () => { await document.fonts.ready; return [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family); });
check(fonts.includes('Montserrat Alternates'), `шрифты встроены (${[...new Set(fonts)].join(', ')})`);

await desk.getByRole('button', { name: /Сценарии/ }).click();
await desk.getByRole('button', { name: /2\. Обычный вызов/ }).click();
await desk.waitForTimeout(6000);
check(/Бригада\s*\d+\s*чел\./.test(await desk.evaluate(() => document.body.innerText)), 'сценарий «Обычный вызов» создал вызов и подобрал бригаду');
if (shots) await desk.screenshot({ path: path.join(shots, 'offline_aog.png') });

await desk.keyboard.press('a');
await desk.getByRole('button', { name: /Запустить контрольные тесты/ }).click();
await desk.waitForFunction(() => /Сценариев пройдено[\s\S]{0,80}14\s*\/\s*14/i.test(document.body.innerText), null, { timeout: 60000 }).catch(() => {});
check(/Сценариев пройдено[\s\S]{0,80}14\s*\/\s*14/i.test(await desk.evaluate(() => document.body.innerText)), 'контрольные тесты 14 / 14 в браузере');
if (shots) await desk.screenshot({ path: path.join(shots, 'offline_tests.png') });

const eng = await ctx.newPage(); watch(eng);
await eng.goto(url + '#/engineer');
await eng.waitForTimeout(3000);
const engText = await eng.evaluate(() => document.body.innerText);
check(engText.includes('LineOps · инженер') && !engText.includes('Ошибка отображения'), 'приложение инженера открылось в офлайне');

check(errors.length === 0, `без ошибок в консоли${errors.length ? ':\n  ' + errors.join('\n  ') : ''}`);
await browser.close();
if (fail.length) { console.error(`\nне прошло: ${fail.length}`); process.exit(1); }
console.log('\nофлайн-версия в порядке');
