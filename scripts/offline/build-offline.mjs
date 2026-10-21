// Офлайн-версия LineOps одним файлом: dist-offline/LineOps.html.
//
// Открывается двойным кликом, без сервера, Docker и интернета: скрипты, стили,
// шрифты и картинки встроены в страницу. Работает всё, что работает в браузере:
// карта, назначение, сценарии, контрольные тесты, телефон и приложение инженера
// (вторая вкладка того же файла), свой полигон, презентация. Без сервера нет
// входа по паролю, журнала на сервере и бота в Telegram; загрузка аэропорта по
// коду ИКАО требует интернета (встроенный пример UUEE работает и без него).
//
//   npm run build:offline
//
// Издатель: charg3d.
import { build } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'dist-offline');
const FONTS = path.join(ROOT, 'scripts/offline/fonts');

const dataUri = (file, mime) => `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
const pub = (p) => path.join(ROOT, 'public', p);

await build({
  root: ROOT,
  configFile: path.join(ROOT, 'vite.config.ts'),
  logLevel: 'warn',
  publicDir: false,
  build: {
    outDir: OUT,
    emptyOutDir: true,
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    cssCodeSplit: false,
    modulePreload: false,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});

let html = fs.readFileSync(path.join(OUT, 'index.html'), 'utf8');

// Встраиваем бандл: внешний <script src> из file:// браузер не загрузит
const readAsset = (rel) => fs.readFileSync(path.join(OUT, rel.replace(/^\.\//, '')), 'utf8');
let js = '';
html = html.replace(/<script type="module" crossorigin src="([^"]+)"><\/script>\s*/, (_, src) => { js = readAsset(src); return ''; });
let css = '';
html = html.replace(/<link rel="stylesheet" crossorigin href="([^"]+)">\s*/g, (_, href) => { css += readAsset(href); return ''; });
if (!js) throw new Error('не найден бандл в index.html');

// Картинки и шрифты из public/: в коде это строки-пути, заменяем их на data:-адреса
const PUBLIC_ASSETS = [
  ['./brand/aeroflot.svg', dataUri(pub('brand/aeroflot.svg'), 'image/svg+xml')],
  ['./brand/dvizhenie-pervyh.svg', dataUri(pub('brand/dvizhenie-pervyh.svg'), 'image/svg+xml')],
  ['@@BASE@@pitch/fonts/martian/cyrillic.woff2', dataUri(pub('pitch/fonts/martian/cyrillic.woff2'), 'font/woff2')],
  ['@@BASE@@pitch/fonts/martian/latin.woff2', dataUri(pub('pitch/fonts/martian/latin.woff2'), 'font/woff2')],
  ['@@BASE@@pitch/qr.png', dataUri(pub('pitch/qr.png'), 'image/png')],
];
for (const [from, to] of PUBLIC_ASSETS) {
  if (!js.includes(from)) throw new Error(`в бандле нет «${from}» — сборщик устарел, проверьте пути`);
  js = js.split(from).join(to);
}

// Шрифты интерфейса вместо Google Fonts
const fontFaces = [
  `@font-face{font-family:'Golos Text';src:url(${dataUri(path.join(FONTS, 'GolosText.ttf'), 'font/ttf')}) format('truetype');font-weight:400 900;font-display:swap}`,
  `@font-face{font-family:'JetBrains Mono';src:url(${dataUri(path.join(FONTS, 'JetBrainsMono.ttf'), 'font/ttf')}) format('truetype');font-weight:100 800;font-display:swap}`,
  `@font-face{font-family:'Unbounded';src:url(${dataUri(path.join(FONTS, 'Unbounded-600-latin.woff2'), 'font/woff2')}) format('woff2');font-weight:600;font-display:swap}`,
].join('\n');

html = html
  .replace(/\s*<link rel="preconnect"[^>]*>/g, '')
  .replace(/\s*<link href="https:\/\/fonts\.googleapis\.com[^>]*>/g, '')
  .replace(/\s*<link rel="manifest"[^>]*>/, '')
  .replace(/\s*<link rel="apple-touch-icon"[^>]*>/, '')
  .replace(/\s*<link rel="icon" type="image\/png"[^>]*>/, '')
  .replace('href="./favicon.svg"', `href="${dataUri(pub('favicon.svg'), 'image/svg+xml')}"`)
  .replace('<meta charset="UTF-8" />', '<meta charset="UTF-8" />\n    <meta name="author" content="charg3d" />\n    <meta name="generator" content="LineOps offline build" />')
  // Заменитель-функция: в минифицированном коде встречаются «$&» и «$`», строка их бы подставила
  .replace('</head>', () => `  <style>\n${fontFaces}\n${css}\n  </style>\n  </head>`)
  // «</script» внутри кода закрыл бы тег раньше времени
  .replace('</body>', () => `  <script type="module">${js.replace(/<\/script/gi, '<\\/script')}</script>\n  </body>`);

const target = path.join(OUT, 'LineOps.html');
fs.writeFileSync(target, html);
for (const f of fs.readdirSync(OUT)) if (f !== 'LineOps.html') fs.rmSync(path.join(OUT, f), { recursive: true, force: true });
console.log(`${path.relative(ROOT, target)}: ${(fs.statSync(target).size / 1024 / 1024).toFixed(1)} МБ`);
