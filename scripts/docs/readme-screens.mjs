/**
 * Скриншоты для README: docs/img/screen_*.png со свежей сборки.
 * Сервер смены не нужен — страница работает в локальной симуляции.
 *
 *   BASE=http://localhost:5179 PLAYWRIGHT=/home/dmitrij/Projects/SmartKIM/node_modules/playwright CHROMIUM=/usr/bin/chromium \
 *     node scripts/docs/readme-screens.mjs [имя ...]
 */
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const req = createRequire(join(root, 'server/package.json'));
const pwPath = process.env.PLAYWRIGHT || '/home/dmitrij/Projects/SmartKIM/node_modules/playwright';
const { chromium } = req(pwPath);
const BASE = process.env.BASE || 'http://localhost:5179';
const OUT = process.env.OUT_DIR || join(root, 'docs/img');
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium', headless: true });

async function desk({ width = 1600, height = 900 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, locale: 'ru-RU' });
  await ctx.route('**/api/**', r => r.abort());
  const page = await ctx.newPage();
  await page.goto(`${BASE}/?nosplash&noblueprint=1`);
  await page.getByRole('button', { name: 'Сценарии' }).first().waitFor();
  await page.waitForTimeout(1000);
  return { ctx, page };
}

const btn = (page, name) => page.getByRole('button', { name }).first();

async function scenario(page, re) {
  await btn(page, 'Сценарии').click();
  await page.waitForTimeout(400);
  await page.locator('button').filter({ hasText: re }).first().click();
}

async function more(page, name, close = true) {
  await btn(page, 'Ещё').click();
  await page.waitForTimeout(300);
  await page.locator('button, a').filter({ hasText: name }).first().click();
  if (close) {
    await page.waitForTimeout(300);
    await page.mouse.click(1000, 27);
  }
}

async function fast(page) {
  for (let i = 0; i < 3 && !(await page.getByRole('button', { name: 'Скорость ×20' }).count()); i++) {
    await page.getByRole('button', { name: /^Скорость ×|^×/ }).click();
  }
}

async function shot(page, name, clip) {
  await page.mouse.move(0, 0);
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(OUT, `screen_${name}.png`), clip });
  console.log(`OK: screen_${name}.png`);
}

const SHOTS = {
  // Главный кадр: карта перрона с заявками, инженерами и маршрутами
  async map() {
    const { ctx, page } = await desk();
    await scenario(page, /2\. Обычный вызов/);
    await page.waitForTimeout(4000);
    await shot(page, 'map');
    await ctx.close();
  },

  // Тепловая карта стоянок
  async heatmap() {
    const { ctx, page } = await desk();
    await scenario(page, /8\. Поток вызовов/);
    await fast(page);
    await page.waitForTimeout(8000);
    await shot(page, 'heatmap', { x: 0, y: 56, width: 1196, height: 844 });
    await ctx.close();
  },

  // Новый вызов: стоянка, выбор неисправности, предложение системы
  async form() {
    const { ctx, page } = await desk();
    await page.getByRole('tab', { name: 'Новая заявка' }).click().catch(() => {});
    await page.getByRole('button', { name: '128', exact: true }).first().click().catch(async () => {
      await page.getByRole('button', { name: /^\d+$/ }).nth(6).click();
    });
    await page.getByPlaceholder(/Поиск: «течь»/).fill('течь гидро');
    await page.waitForTimeout(500);
    await page.locator('button:has-text("гидро")').first().click();
    await page.waitForTimeout(1500);
    await page.getByText('3. Предложение системы').scrollIntoViewIfNeeded().catch(() => {});
    await shot(page, 'form');
    await ctx.close();
  },

  // Проверка допусков ФАП-147
  async ratings() {
    const { ctx, page } = await desk();
    await page.getByRole('tab', { name: 'Новая заявка' }).click().catch(() => {});
    await page.getByRole('button', { name: '42', exact: true }).first().click().catch(async () => {
      await page.getByRole('button', { name: /^\d+$/ }).nth(10).click();
    });
    await page.getByPlaceholder(/Поиск: «течь»/).fill('стойки шасси');
    await page.waitForTimeout(500);
    await page.locator('button:has-text("стойки шасси")').first().click().catch(() => {});
    await page.waitForTimeout(1500);
    const noQual = page.locator('button:has-text("допуск"), button:has-text("Квалификация"), button:has-text("Отклонено")').first();
    if (await noQual.count()) {
      await noQual.click().catch(() => {});
      await page.waitForTimeout(500);
    }
    await shot(page, 'ratings');
    await ctx.close();
  },

  // Телефон инженера
  async phone() {
    const { ctx, page } = await desk();
    await scenario(page, /2\. Обычный вызов/);
    await page.waitForTimeout(3000);
    await more(page, 'Телефон инженера', false);
    await page.waitForTimeout(1500);
    await shot(page, 'phone');
    await ctx.close();
  },

  // LineTime сменный мессенджер
  async linetime() {
    const { ctx, page } = await desk();
    await btn(page, 'LineTime').click();
    await page.waitForTimeout(1500);
    await shot(page, 'linetime');
    await ctx.close();
  },

  // Начальник смены: оперативный кабинет и экономика
  async unassign() {
    const { ctx, page } = await desk();
    await more(page, 'Начальник смены', false);
    await page.waitForTimeout(2000);
    await shot(page, 'unassign');
    await ctx.close();
  },

  // PWA мобильного инженера
  async engineer_app() {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'ru-RU' });
    await ctx.route('**/api/**', r => r.abort());
    const phone = await ctx.newPage();
    await phone.goto(`${BASE}/?nosplash&noblueprint=1#/engineer`);
    await phone.waitForTimeout(3000);
    await shot(phone, 'engineer_app');
    await ctx.close();
  },

  // Контрольные тесты алгоритма
  async tests() {
    const { ctx, page } = await desk();
    await more(page, 'Алгоритм', false);
    await page.waitForTimeout(1000);
    const run = page.getByRole('button', { name: /Запустить/ }).first();
    if (await run.count()) {
      await run.click();
      await page.waitForTimeout(6000);
    }
    await shot(page, 'tests');
    await ctx.close();
  },

  // Редактор своего полигона
  async builder() {
    const { ctx, page } = await desk();
    await btn(page, 'Свой полигон').click();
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
  }
}
await browser.close();
