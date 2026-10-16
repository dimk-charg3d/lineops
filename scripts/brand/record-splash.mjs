/**
 * Запись заставки LineOps в видео и GIF — покадрово, поэтому результат
 * одинаков при каждом запуске: страница открывается в режиме съёмки
 * (?splash=1&capture=1, без таймеров), время всех анимаций выставляется
 * вручную, кадр снимается скриншотом, затем ffmpeg склеивает.
 *
 *   BASE=http://localhost:5179 PLAYWRIGHT=<путь к playwright> CHROMIUM=/usr/bin/chromium \
 *     node scripts/brand/record-splash.mjs
 *
 * Результат: docs/brand/splash.mp4 (1920×1080, для презентации) и
 * docs/brand/splash.gif (840 px, для README).
 */
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const req = createRequire(join(root, 'server/package.json'));
const { chromium } = req(process.env.PLAYWRIGHT || 'playwright');
const BASE = process.env.BASE || 'http://localhost:5173';
const FPS = 30;
const END_MS = 5400;
const HOLD_MS = 700; // последний кадр держится: шапка с настоящим логотипом

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
await page.route('**/api/**', r => r.abort());
await page.goto(`${BASE}/?splash=1&capture=1`);
await page.waitForFunction(() => document.querySelectorAll('svg text').length > 12 && document.getAnimations().length > 20, null, { timeout: 15000 });
await page.evaluate(() => document.getAnimations().forEach(a => a.pause()));

const dir = mkdtempSync(join(tmpdir(), 'splash-'));
const frames = Math.round(((END_MS + HOLD_MS) / 1000) * FPS);
for (let i = 0; i < frames; i++) {
  const t = Math.min(END_MS, (i / FPS) * 1000);
  await page.evaluate(t => document.getAnimations().forEach(a => { a.currentTime = t; }), t);
  await page.waitForTimeout(40);
  await page.screenshot({ path: join(dir, `${String(i).padStart(4, '0')}.png`) });
}
await browser.close();

const ff = args => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args]);
const mp4 = join(root, 'docs/brand/splash.mp4');
ff(['-framerate', String(FPS), '-i', join(dir, '%04d.png'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', '-movflags', '+faststart', mp4]);
const gif = join(root, 'docs/brand/splash.gif');
ff(['-framerate', String(FPS), '-i', join(dir, '%04d.png'), '-vf', 'fps=15,scale=840:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=112[p];[b][p]paletteuse=dither=bayer:bayer_scale=4', '-loop', '0', gif]);
rmSync(dir, { recursive: true, force: true });
console.log('docs/brand/splash.mp4', Math.round(statSync(mp4).size / 1024), 'КБ');
console.log('docs/brand/splash.gif', Math.round(statSync(gif).size / 1024), 'КБ');
