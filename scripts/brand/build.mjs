/**
 * Сборка фирменных файлов LineOps из одного источника — src/brand/mark.ts.
 *
 *   PLAYWRIGHT=/path/to/playwright CHROMIUM=/usr/bin/chromium node scripts/brand/build.mjs
 *
 * Результат:
 *   public/        favicon.svg, favicon-32.png, apple-touch-icon.png,
 *                  icon-192.png, icon-512.png, icon-maskable-512.png

 *   server/brand/  аватар бота (уходит в образ сервера)
 *   docs/brand/    знак на тёмном/светлом/одним цветом, иконка приложения,
 *                  аватар бота, надпись для README (светлая и тёмная),
 *                  обложка репозитория 1280×640
 * Иконки рисует resvg (без шрифтов), надпись и обложку — Chromium: нужен Unbounded.
 */
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { BRAND, MARK_VIEWBOX, appIconSvg, markInner, markSvg } from '../../src/brand/mark.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const req = createRequire(join(root, 'server/package.json'));
const { Resvg } = req('@resvg/resvg-js');
const png = (svg, size) => new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
mkdirSync(join(root, 'server/brand'), { recursive: true });
const out = (rel, data) => { writeFileSync(join(root, rel), data); console.log(rel); };

// ── Знак и иконки (SVG, PNG) ─────────────────────────────────────────────
out('docs/brand/mark.svg', markSvg({ onDark: false }));
out('docs/brand/mark-on-dark.svg', markSvg({ onDark: true }));
out('docs/brand/mark-white.svg', markSvg({ mono: '#ffffff' }));
out('docs/brand/app-icon.svg', appIconSvg());
out('public/favicon.svg', appIconSvg());
out('public/favicon-32.png', png(appIconSvg(), 32));
out('public/icon-192.png', png(appIconSvg(), 192));
out('public/icon-512.png', png(appIconSvg(), 512));
out('public/icon-maskable-512.png', png(appIconSvg({ bleed: true }), 512));
out('public/apple-touch-icon.png', png(appIconSvg({ bleed: true }), 180));
// Аватар бота: Telegram сам обрезает по кругу — знак ближе к центру
const avatar = png(appIconSvg({ bleed: true }), 640);
out('docs/brand/bot-avatar.png', avatar);
out('server/brand/bot-avatar.png', avatar);

// ── Надпись и обложка (Chromium: шрифт Unbounded) ────────────────────────
const { chromium } = req(process.env.PLAYWRIGHT || 'playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const FONT = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Unbounded:wght@600&family=Golos+Text:wght@400;500&display=swap">';
const mark = (id, plane, h) => `<svg viewBox="${MARK_VIEWBOX}" height="${h}" style="display:block">${markInner(id, BRAND.blue, plane)}</svg>`;
const lockup = (ink, plane, size, id) => `<div class="lock" style="font-size:${size}px;color:${ink}">${mark(id, plane, size * 1.28)}<span class="wm">Line<span style="color:${BRAND.blue}">Ops</span></span></div>`;
const base = `<style>*{box-sizing:border-box;margin:0}body{background:transparent}.lock{display:inline-flex;align-items:center;gap:.36em}.wm{font-family:'Unbounded',sans-serif;font-weight:600;letter-spacing:-.045em;line-height:1}</style>`;

async function shot(html, file, { w, h, transparent = true, scale = 3, selector }) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: scale });
  await page.setContent(`<!doctype html><meta charset="utf-8">${FONT}${base}${html}`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  const el = selector ? page.locator(selector) : null;
  const buf = el ? await el.screenshot({ omitBackground: transparent }) : await page.screenshot({ omitBackground: transparent });
  writeFileSync(join(root, file), buf);
  console.log(file);
  await page.close();
}

// Надпись для README: две версии, прозрачный фон
await shot(`<div id="l" style="display:inline-block;padding:6px">${lockup('#ffffff', '#ffffff', 64, 'a')}</div>`, 'docs/brand/lockup-on-dark.png', { w: 700, h: 200, selector: '#l' });
await shot(`<div id="l" style="display:inline-block;padding:6px">${lockup(BRAND.navy, BRAND.navy, 64, 'b')}</div>`, 'docs/brand/lockup-on-light.png', { w: 700, h: 200, selector: '#l' });

// Обложка репозитория 1280×640: слева название и суть, справа карта
const map = 'data:image/png;base64,' + readFileSync(join(root, 'docs/img/screen_map.png')).toString('base64');
await shot(`
<style>
.cover{position:relative;width:1280px;height:640px;background:#0b1220;overflow:hidden;font-family:'Golos Text',sans-serif;color:#e8eef8}
.grid{position:absolute;inset:0;background-image:linear-gradient(rgba(120,160,230,.07) 1px,transparent 1px),linear-gradient(90deg,rgba(120,160,230,.07) 1px,transparent 1px);background-size:32px 32px}
.left{position:absolute;left:84px;top:0;bottom:0;width:520px;display:flex;flex-direction:column;justify-content:center;gap:30px}
.tag{font-family:'Golos Text';font-size:30px;line-height:1.28;font-weight:500;letter-spacing:-.01em;color:#e8eef8}
.tag b{color:#7fa2ff;font-weight:500}
.meta{font-family:'Golos Text';font-size:19px;color:#7f93b5;letter-spacing:.02em}
.shot{position:absolute;left:640px;top:104px;width:760px;border-radius:16px;border:1px solid #22324d;box-shadow:0 24px 60px rgba(0,0,0,.5)}
.fade{position:absolute;left:560px;top:0;bottom:0;width:120px;background:linear-gradient(90deg,#0b1220,rgba(11,18,32,0))}
</style>
<div class="cover" id="cover"><div class="grid"></div>
<img class="shot" src="${map}"><div class="fade"></div>
<div class="left">${lockup('#ffffff', '#ffffff', 58, 'mk-cover')}
<div class="tag">Кого отправить к борту <b>прямо сейчас</b> — и успеет ли он <span style="white-space:nowrap">за 15 минут</span></div>
<div class="meta">Диспетчеризация ОТО воздушных судов на перроне</div></div></div>`,
  'docs/brand/social-preview.png', { w: 1280, h: 640, scale: 1, transparent: false, selector: '#cover' });

await browser.close();
