#!/usr/bin/env node
/**
 * UI smoke на Go-сервере: вход начальника смены, создание смены, вход инженера
 * по PIN и появление инженера в сессиях пульта.
 *
 * Playwright не входит в зависимости проекта. Скрипт берёт его из PLAYWRIGHT
 * (путь к модулю) или из установленного пакета `playwright`, а браузер — из
 * CHROMIUM. Если Playwright/Chromium недоступны, проверка честно пропускается
 * с кодом 0 и явным сообщением: это разрешено планом миграции.
 *
 *   PLAYWRIGHT=/path/to/playwright CHROMIUM=/usr/bin/chromium \
 *     node scripts/contract/ui-smoke.mjs
 */
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ENGINE_GO = join(ROOT, 'engine-go');
const TMP_ROOT = process.env.LINEOPS_TMP || process.env.TMPDIR || join(homedir(), '.cache', 'lineops-sdd-tmp');
process.env.TMPDIR ||= TMP_ROOT;
process.env.GOTMPDIR ||= TMP_ROOT;
const require = createRequire(import.meta.url);

const skip = reason => {
  console.log(`UI SMOKE SKIP: ${reason}`);
  process.exit(0);
};
const fail = reason => {
  console.error(`UI SMOKE FAIL: ${reason}`);
  process.exit(1);
};

let playwright;
try {
  const target = process.env.PLAYWRIGHT || 'playwright';
  playwright = require(target);
} catch (err) {
  skip(`Playwright недоступен (${err.code || err.message}). Установите playwright или задайте PLAYWRIGHT=<путь>.`);
}
if (!playwright?.chromium) skip('модуль Playwright найден, но chromium в нём отсутствует');

if (!existsSync(join(ROOT, 'dist/index.html'))) {
  fail('нет dist/index.html: выполните npm run build перед UI smoke');
}

mkdirSync(TMP_ROOT, { recursive: true });
const WORK = mkdtempSync(join(TMP_ROOT, 'lineops-ui-smoke-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

function freePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(err => (err ? reject(err) : resolvePort(port)));
    });
  });
}

async function waitForHealth(base, child) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw new Error(`Go server exited with ${child.exitCode}`);
    try {
      const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (res.ok) return;
    } catch { /* not up yet */ }
    await sleep(100);
  }
  throw new Error('Go server did not become healthy');
}

async function main() {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const binary = join(WORK, 'lineops-server');
  const build = spawnSync('go', ['build', '-o', binary, './cmd/lineops-server'], { cwd: ENGINE_GO, stdio: 'inherit' });
  if (build.status !== 0) throw new Error('go build ./cmd/lineops-server failed');

  const db = join(WORK, 'ui.db');
  const logPath = join(WORK, 'server.log');
  const log = require('node:fs').openSync(logPath, 'w');
  const child = spawn(binary, ['-addr', `127.0.0.1:${port}`, '-db', db, '-static', join(ROOT, 'dist')], {
    cwd: ROOT,
    env: {
      ...process.env,
      LINEOPS_ENGINEER_PIN: '4321',
      LINEOPS_JWT_SECRET: 'ui-smoke-secret-0123456789',
      LINEOPS_REGISTRATION: '1',
      LINEOPS_OPEN_STAND: '0',
      LINEOPS_IDLE_MS: '3600000',
      LINEOPS_VERSION: 'ui-smoke',
      NODE_ENV: 'test',
    },
    stdio: ['ignore', log, log],
  });

  let browser;
  try {
    await waitForHealth(base, child);
    try {
      browser = await playwright.chromium.launch({
        executablePath: process.env.CHROMIUM || undefined,
        headless: true,
        args: ['--no-sandbox'],
      });
    } catch (err) {
      if (/Executable doesn't exist|Failed to launch|is not found|ENOENT/i.test(String(err))) {
        skip(`Chromium недоступен: ${String(err).split('\n')[0]}`);
      }
      throw err;
    }

    const login = `ui${Date.now().toString(36)}`;
    const password = 'ui-smoke-pass-123';

    // Один контекст на все вкладки: у них общее хранилище сессии, как у окон браузера.
    const context = await browser.newContext();
    // 1. Начальник смены регистрируется и создаёт смену через UI.
    const lead = await context.newPage();
    await lead.goto(`${base}/#/shift-lead`, { waitUntil: 'domcontentloaded' });
    await lead.getByText('Кабинет начальника смены').waitFor({ timeout: 15_000 });
    await lead.getByRole('tab', { name: 'Регистрация' }).click();
    await lead.locator('input[autocomplete="username"]').fill(login);
    const newPasswords = lead.locator('input[autocomplete="new-password"]');
    await newPasswords.nth(0).fill(password);
    await newPasswords.nth(1).fill(password);
    await lead.getByRole('button', { name: 'Далее' }).click();
    await lead.getByRole('button', { name: /^Начальник смены/ }).click();
    const registerResponse = lead.waitForResponse(res =>
      res.url().endsWith('/api/register') && res.request().method() === 'POST', { timeout: 15_000 });
    await lead.getByRole('button', { name: /Зарегистрироваться и создать смену/ }).click();
    const registered = await registerResponse;
    const registeredBody = await registered.json().catch(() => null);
    if (registered.status() !== 200 || !registeredBody?.room) {
      fail(`регистрация через UI: HTTP ${registered.status()} ${JSON.stringify(registeredBody)}`);
    }
    const room = registeredBody.room;
    const pin = registeredBody.pin || '4321';
    await lead.getByText('Смена создана').waitFor({ timeout: 10_000 });
    const createdText = await lead.locator('body').innerText();
    if (!createdText.includes(room)) fail(`экран создания смены не показал код ${room}`);
    await lead.getByRole('button', { name: /Войти в диспетчерскую/ }).click();
    await lead.waitForTimeout(500);

    // 2. Пульт видит смену и авторизованную сессию.
    const desk = await context.newPage();
    await desk.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await desk.waitForTimeout(1000);
    const deskSession = await desk.evaluate(() => {
      try { return JSON.parse(localStorage.getItem('lineops.session') || 'null'); } catch { return null; }
    });
    if (!deskSession?.token) fail('пульт не сохранил сессию после создания смены');
    if (deskSession.room !== room) fail(`пульт показывает смену ${deskSession.room}, ожидалась ${room}`);

    // 3. Инженер входит по коду смены, сотруднику и PIN.
    const engineer = await context.newPage();
    await engineer.goto(`${base}/#/engineer`, { waitUntil: 'domcontentloaded' });
    const roomInput = engineer.getByPlaceholder('Код из шапки');
    await roomInput.waitFor({ timeout: 15_000 });
    await roomInput.fill(room);
    const workerSelect = engineer.locator('select').first();
    await workerSelect.waitFor({ timeout: 15_000 });
    await engineer.waitForFunction(() => {
      const s = document.querySelector('select');
      return !!s && s.options.length > 0;
    }, null, { timeout: 15_000 });
    const worker = await workerSelect.evaluate(select => ({
      id: select.value,
      name: select.options[select.selectedIndex]?.textContent || '',
    }));
    if (!worker.id) fail('список сотрудников смены пуст');
    await engineer.getByLabel('PIN смены').fill(pin);
    await engineer.getByRole('button', { name: 'Войти', exact: true }).click();
    await engineer.waitForFunction(() => {
      try { return !!JSON.parse(localStorage.getItem('lineops.session.engineer') || 'null')?.token; } catch { return false; }
    }, null, { timeout: 15000 }).catch(() => {});
    await engineer.waitForTimeout(300);
    const engineerText = await engineer.locator('body').innerText();
    const engineerSession = await engineer.evaluate(() => {
      try { return JSON.parse(localStorage.getItem('lineops.session.engineer') || 'null'); } catch { return null; }
    });
    if (engineerSession?.room !== room) fail(`сессия инженера в смене ${engineerSession?.room}, ожидалась ${room}`);
    if (!engineerText.includes(worker.name.split('·')[0].trim())) {
      fail(`приложение инженера не показало сотрудника ${worker.name}`);
    }

    // 4. Пульт (его собственная сессия) видит инженера в реестре как ONLINE.
    let seen = null;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && !seen) {
      seen = await desk.evaluate(async () => {
        try {
          const session = JSON.parse(localStorage.getItem('lineops.session') || 'null');
          const res = await fetch('/api/v1/sessions', { headers: { authorization: `Bearer ${session.token}` } });
          if (!res.ok) return null;
          const body = await res.json();
          return (body.sessions || []).find(row => row.role === 'ENGINEER' && row.status === 'ONLINE') || null;
        } catch { return null; }
      });
      if (!seen) await sleep(250);
    }
    if (!seen) fail('пульт не увидел инженера в /api/v1/sessions как ONLINE');
    if (seen.workerId !== worker.id) {
      fail(`пульт увидел инженера ${seen.workerId}, ожидался ${worker.id}`);
    }

    console.log(`UI SMOKE PASS: смена ${room}, инженер ${worker.id} (${seen.status}) виден пульту`);
    return 0;
  } finally {
    await browser?.close().catch(() => {});
    if (child.exitCode == null) {
      child.kill('SIGTERM');
      const deadline = Date.now() + 5000;
      while (child.exitCode == null && Date.now() < deadline) await sleep(50);
      if (child.exitCode == null) child.kill('SIGKILL');
    }
    if (!process.env.LINEOPS_KEEP_TEMP) rmSync(WORK, { recursive: true, force: true });
    else console.error(`ui-smoke: temp kept at ${WORK}; server log ${logPath}`);
  }
}

let code = 1;
try {
  code = await main();
} catch (err) {
  console.error(`UI SMOKE FAIL: ${err.stack || err}`);
  code = 1;
}
process.exit(code);
