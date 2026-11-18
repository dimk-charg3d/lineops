/**
 * Скриншоты для README: docs/img/screen_*.png со свежей сборки.
 * Сервер смены не нужен — страница работает в локальной симуляции (запросы к /api обрываются).
 *
 *   npm run build && npx vite preview --port 5179
 *   BASE=http://localhost:5179 PLAYWRIGHT=<путь к playwright> CHROMIUM=/usr/bin/chromium \
 *     node scripts/docs/readme-screens.mjs [имя ...]
 *
 * Без имён снимаются все кадры; с именами — только они (map, heatmap, form, …).
 */
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const req = createRequire(join(root, 'server/package.json'));
const { chromium } = req(process.env.PLAYWRIGHT || 'playwright');
const BASE = process.env.BASE || 'http://localhost:5179';
const OUT = process.env.OUT_DIR || join(root, 'docs/img');
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });

/** Новая диспетчерская: без заставки, без сервера, тёмная тема по умолчанию */
async function desk({ width = 1600, height = 900 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, locale: 'ru-RU' });
  await ctx.route('**/api/**', r => r.abort());
  const page = await ctx.newPage();
  await page.goto(`${BASE}/?nosplash`);
  await page.getByRole('button', { name: 'Новый вызов' }).first().waitFor();
  await page.waitForTimeout(800);
  return { ctx, page };
}

const btn = (page, name) => page.getByRole('button', { name }).first();

async function scenario(page, re) {
  await btn(page, 'Сценарии').click();
  await page.getByRole('button', { name: re }).click();
}

/** Пункт меню «Ещё»; close — закрыть меню (окна отчётов закрываются тем же Escape, их оставляем) */
async function more(page, name, close = true) {
  await btn(page, 'Ещё').click();
  // Пункты-переключатели («Тепловая карта стоянок») — не кнопки: ищем по тексту
  await page.getByText(name).first().click();
  // Меню закрывается кликом мимо: по пустому месту шапки (Escape у переключателей не срабатывает)
  if (close) await page.mouse.click(1000, 27);
}

/** Скорость ×20: кнопка переключает ×1 → ×5 → ×20 */
async function fast(page) {
  for (let i = 0; i < 3 && !(await page.getByRole('button', { name: 'Скорость ×20' }).count()); i++) {
    await page.getByRole('button', { name: /^Скорость ×/ }).click();
  }
}

async function shot(page, name, clip) {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(OUT, `screen_${name}.png`), clip });
  console.log(join(OUT, `screen_${name}.png`));
}

const SHOTS = {
  // Главный кадр: серия вызовов на северном комплексе — бригады в пути, самолёты на рулёжках
  async map() {
    const { ctx, page } = await desk();
    await btn(page, 'Сценарий «Серия вызовов»').click();
    await page.waitForTimeout(9000);
    await btn(page, 'Север').click();
    await page.waitForTimeout(1500);
    await shot(page, 'map');
    await ctx.close();
  },

  // Тепловая карта: жар стоянок по вызовам смены (только карта — очередь потока в кадр не нужна)
  async heatmap() {
    const { ctx, page } = await desk();
    await scenario(page, /^8\. Поток вызовов/);
    await fast(page);
    await page.waitForTimeout(10000);
    await more(page, /Тепловая карта стоянок/);
    await page.waitForTimeout(1200);
    await shot(page, 'heatmap', { x: 0, y: 56, width: 1196, height: 844 });
    await ctx.close();
  },

  // Новый вызов: стоянка, неисправность из каталога, предложение системы
  async form() {
    const { ctx, page } = await desk();
    await btn(page, 'Новый вызов').click();
    await page.getByRole('button', { name: '128', exact: true }).first().click().catch(async () => {
      await page.getByRole('button', { name: /^\d+$/ }).nth(6).click();
    });
    await page.getByPlaceholder(/Поиск: «течь»/).fill('течь гидро');
    await page.waitForTimeout(500);
    await page.locator('button:has-text("гидро")').first().click();
    await page.waitForTimeout(1500);
    await page.getByText('3. Предложение системы').scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    await shot(page, 'form');
    await ctx.close();
  },

  // Допуски: широкий борт, механик — список отсеянных с причиной (тип ВС, срок отметки)
  async ratings() {
    const { ctx, page } = await desk();
    await btn(page, 'Новый вызов').click();
    if (await page.getByText(/Все стоянки/).count() > 0) {
      await page.getByText(/Все стоянки/).click();
    }
    await page.getByLabel('Поиск стоянки').fill('777');
    await page.getByRole('button', { name: '42', exact: true }).first().click();
    await page.getByPlaceholder(/Поиск: «течь»/).fill('стойки шасси');
    await page.waitForTimeout(500);
    await page.locator('button:has-text("стойки шасси")').first().click();
    await page.waitForTimeout(1500);
    await btn(page, /Нет допуска/).click();
    await page.waitForTimeout(500);
    await btn(page, /Нет допуска/).scrollIntoViewIfNeeded();
    await shot(page, 'ratings');
    await ctx.close();
  },

  // Телефон инженера в диспетчерской: уведомление, маршрут, ответ
  async phone() {
    const { ctx, page } = await desk();
    await scenario(page, /2\. Обычный вызов/);
    await page.waitForTimeout(4000);
    await btn(page, 'Телефон').click();
    await page.waitForTimeout(1500);
    await shot(page, 'phone');
    await ctx.close();
  },

  // Карточка вызова у начальника смены: бригада по главе ATA, почему они, снять исполнителя
  async unassign() {
    const { ctx, page } = await desk();
    await more(page, 'Начальник смены');
    await scenario(page, /2\. Обычный вызов/);
    await page.waitForTimeout(4000);
    await page.locator('text=Работа двигателя').first().click();
    await page.waitForTimeout(1200);
    await shot(page, 'unassign');
    await ctx.close();
  },

  // Приложение инженера (как на телефоне) рядом с диспетчерской: тот же вызов
  async engineer_app() {
    const { ctx, page } = await desk();
    await scenario(page, /2\. Обычный вызов/);
    await page.waitForTimeout(3000);
    const phone = await ctx.newPage();
    await phone.setViewportSize({ width: 390, height: 844 });
    await phone.goto(`${BASE}/?nosplash#/engineer`);
    await phone.waitForTimeout(3500);
    await shot(phone, 'engineer_app');
    await ctx.close();
  },

  // Готовность перрона: какие стоянки не успевают в 15 минут и кого переставить
  async coverage() {
    const { ctx, page } = await desk();
    await scenario(page, /Мало людей/);
    await fast(page);
    await page.waitForTimeout(6000);
    await btn(page, 'Готовность').click();
    await page.waitForTimeout(1500);
    await shot(page, 'coverage');
    await ctx.close();
  },

  // Контрольные тесты на реальном ядре
  async tests() {
    const { ctx, page } = await desk();
    await more(page, 'Проверка алгоритма', false);
    await page.waitForTimeout(800);
    const run = page.getByRole('button', { name: /Запустить/ }).first();
    if (await run.count()) {
      await run.click();
      await page.waitForTimeout(12000);
    }
    await shot(page, 'tests');
    await ctx.close();
  },

  // Аэропорт по коду: Внуково из снимка OSM в проекте (без сети)
  async icao_import() {
    const { ctx, page } = await desk();
    await btn(page, 'Свой полигон').click();
    await btn(page, 'Редактор').click();
    await btn(page, /Аэропорт по коду/).click();
    await btn(page, 'Пример без сети').click();
    await btn(page, 'Открыть на карте').waitFor({ timeout: 30000 });
    await btn(page, 'Открыть на карте').click();
    await page.waitForTimeout(2500);
    await shot(page, 'icao_import');
    await ctx.close();
  },

  // Редактор своего полигона с проверкой регламента
  async builder() {
    const { ctx, page } = await desk();
    await btn(page, 'Свой полигон').click();
    await btn(page, 'Редактор').click();
    await page.waitForTimeout(1500);
    await shot(page, 'builder');
    await ctx.close();
  }
};

const wanted = process.argv.slice(2);
for (const [name, run] of Object.entries(SHOTS)) {
  if (wanted.length && !wanted.includes(name)) continue;
  try {
    await run();
  } catch (e) {
    console.error(`screen_${name}: ${e.message.split('\n')[0]}`);
    if (process.env.DEBUG_DIR) for (const c of browser.contexts()) for (const p of c.pages()) await p.screenshot({ path: join(process.env.DEBUG_DIR, `fail_${name}.png`) }).catch(() => {});
    process.exitCode = 1;
  }
}
await browser.close();
