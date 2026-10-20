// Снимки слайдов колоды (png/sNN.png) и PDF из них: PLAYWRIGHT=<путь к playwright> node shoot.mjs
import fs from 'fs';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const b = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--no-sandbox', '--allow-file-access-from-files'] });
const p = await b.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: Number(process.env.SCALE || 1) });
await p.goto('file://' + process.cwd() + '/index.html');
await p.evaluate(() => document.fonts.ready);
await p.waitForTimeout(700);
fs.mkdirSync('png', { recursive: true });
const n = await p.evaluate(() => document.querySelectorAll('.s').length);
for (let i = 0; i < n; i++) {
  await p.evaluate(k => document.querySelectorAll('.s').forEach((e, j) => e.style.display = j === k ? '' : 'none'), i);
  await p.waitForTimeout(150);
  await p.screenshot({ path: `png/s${String(i + 1).padStart(2, '0')}.png` });
}
await p.evaluate(() => document.querySelectorAll('.s').forEach(e => e.style.display = ''));

await b.close(); console.log(n);
