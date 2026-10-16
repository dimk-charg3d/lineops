/**
 * Сборка анимированного стикерпака LineOps: кадры из stickers.html снимаются
 * браузером (Playwright) и склеиваются ffmpeg в WEBM VP9 с прозрачностью —
 * формат видеостикеров Telegram: 512×512, до 3 с, до 256 КБ, без звука.
 *
 *   PLAYWRIGHT=/path/to/playwright node scripts/stickers/build.mjs
 *
 * Результат — server/stickers/*.webm (лежат в репозитории, сервер только
 * загружает их в Telegram).
 */
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '../../server/stickers');
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');

const STICKERS = { hello: 2, call: 2, aog: 1, go: 2, work: 2, done: 2, cancel: 2, late: 2 };
const FPS = 30;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const page = await browser.newPage({ viewport: { width: 512, height: 512 } });
await page.goto(pathToFileURL(join(here, 'stickers.html')).href);
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(600);

for (const [id, dur] of Object.entries(STICKERS)) {
  const dir = mkdtempSync(join(tmpdir(), `st-${id}-`));
  const frames = Math.round(dur * FPS);
  for (let i = 0; i < frames; i++) {
    await page.evaluate(([s, t]) => window.show(s, t), [id, i / FPS]);
    await page.screenshot({ path: join(dir, `${String(i).padStart(3, '0')}.png`), omitBackground: true });
  }
  const file = join(out, `${id}.webm`);
  // Подбор качества: файл должен уложиться в 256 КБ
  for (const crf of [34, 40, 46, 52]) {
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(dir, '%03d.png'),
      '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', String(crf), '-deadline', 'good', '-an', '-t', String(dur), file]);
    if (statSync(file).size <= 250_000) break;
  }
  console.log(id, Math.round(statSync(file).size / 1024), 'КБ');
  rmSync(dir, { recursive: true, force: true });
}
await browser.close();
