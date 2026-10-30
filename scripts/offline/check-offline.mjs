// Проверка офлайн-версии LineOps.html в настоящем браузере без сети.
//
//   node scripts/offline/check-offline.mjs dist-offline/LineOps.html [папка для скриншотов]
//
// Открывает файл через file:// с отключённой сетью и проверяет: страница без
// ошибок, шрифты встроены, сценарий отрабатывает, 14 контрольных тестов
// проходят прямо в браузере, приложение инженера во второй вкладке видит
// диспетчерскую. Нужен пакет playwright (в CI ставится отдельно) и Chromium;
// путь к своему Chromium — в CHROMIUM. Издатель: charg3d.
import { chromium } from 'playwright';
import path from 'node:path';
import fs from 'node:fs';

const file = path.resolve(process.argv[2] || 'dist-offline/LineOps.html');
const shots = process.argv[3];
if (!fs.existsSync(file)) { console.error(`нет файла ${file}: сначала npm run build:offline`); process.exit(1); }
const url = 'file://' + file;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, offline: true });
const errors = [];
const watch = (p) => {
  p.on('pageerror', e => errors.push(`ошибка на странице: ${e.message}`));
  // Chrome предупреждает о вибрации тревоги AOG до первого касания страницы — это не ошибка
  p.on('console', m => { if (m.type() === 'error' && !m.text().includes('navigator.vibrate')) errors.push(`консоль: ${m.text().slice(0, 200)}`); });
  p.on('requestfailed', r => { if (!r.url().startsWith('data:')) errors.push(`не загрузилось: ${r.url().slice(0, 120)}`); });
};
const fail = [];
const check = (ok, what) => { console.log(`${ok ? '✓' : '✗'} ${what}`); if (!ok) fail.push(what); };

const desk = await ctx.newPage(); watch(desk);
await desk.goto(url + '?splash=0');
await desk.waitForTimeout(3000);
check((await desk.evaluate(() => document.body.innerText)).includes('Шереметьево'), 'диспетчерская открылась');
const fonts = await desk.evaluate(async () => { await document.fonts.ready; return [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family); });
check(fonts.includes('Montserrat Alternates') && fonts.includes('OpenGost Type A'), `шрифты встроены (${[...new Set(fonts)].join(', ')})`);

await desk.getByText('Сценарии', { exact: true }).first().click();
await desk.getByText('5. Перехват AOG').click();
await desk.waitForTimeout(6000);
check(/в работе\s*[1-9]/.test(await desk.evaluate(() => document.body.innerText)), 'сценарий «Перехват AOG» назначил бригады');
if (shots) await desk.screenshot({ path: path.join(shots, 'offline_aog.png') });

await desk.keyboard.press('a');
await desk.getByText('Запустить контрольные тесты').click();
await desk.waitForFunction(() => /Сценариев пройдено\s*14 \/ 14/i.test(document.body.innerText), null, { timeout: 60000 }).catch(() => {});
check(/Сценариев пройдено\s*14 \/ 14/i.test(await desk.evaluate(() => document.body.innerText)), 'контрольные тесты 14 / 14 в браузере');
if (shots) await desk.screenshot({ path: path.join(shots, 'offline_tests.png') });

const eng = await ctx.newPage(); watch(eng);
await eng.goto(url + '#/engineer');
await eng.waitForTimeout(3000);
check((await eng.evaluate(() => document.body.innerText)).includes('диспетчерская на связи'), 'приложение инженера на связи с диспетчерской');

check(errors.length === 0, `без ошибок в консоли${errors.length ? ':\n  ' + errors.join('\n  ') : ''}`);
await browser.close();
if (fail.length) { console.error(`\nне прошло: ${fail.length}`); process.exit(1); }
console.log('\nофлайн-версия в порядке');
