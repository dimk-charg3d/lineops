// Android-приложение инженера: dist-apk/LineOps.apk.
//
// WebView со страницей `#/engineer`: интерфейс лежит в APK, по сети ходят
// только вход, вызовы и ответы (api/ и ws на сервере LineOps). Подробности —
// в android/src/ru/charg3d/lineops/MainActivity.java.
//
//   npm run build:apk
//   LINEOPS_URL=http://192.168.1.10:8091/ npm run build:apk   — свой сервер
//   scripts/apk/endpoints.local.json (или LINEOPS_ENDPOINTS_FILE) — список маршрутов «из коробки», формат в docs/tech/LINEPROXY.md
//
// Нужны JDK и Android SDK (build-tools и platforms), Gradle не нужен. SDK
// ищется в ANDROID_HOME, ANDROID_SDK_ROOT или ~/Android/Sdk.
// Ключ подписи создаётся при первой сборке в ~/.android/lineops-release.jks
// (пароль рядом, в lineops-release.pass) и в репозиторий не попадает: одним
// и тем же ключом подписываются все версии, иначе телефон не даст обновиться.
//
// Издатель: charg3d.
import { build } from 'vite';
import JavaScriptObfuscator from 'javascript-obfuscator';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = path.join(ROOT, 'android');
const WORK = path.join(ROOT, 'dist-apk/build');
const OUT = path.join(ROOT, 'dist-apk/LineOps.apk');
const SERVER_URL = process.env.LINEOPS_URL || 'https://charg3d.ru/lineops/';
const MIN_SDK = 24; // Android 7.0
const TARGET_SDK = 34;

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], ...opts }).toString().trim();
const newest = dir => fs.readdirSync(dir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();

function findSdk() {
  const dirs = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, path.join(os.homedir(), 'Android/Sdk')].filter(Boolean);
  const sdk = dirs.find(d => fs.existsSync(path.join(d, 'build-tools')) && fs.existsSync(path.join(d, 'platforms')));
  if (!sdk) throw new Error('Android SDK не найден: задайте ANDROID_HOME (нужны build-tools и platforms)');
  const tools = path.join(sdk, 'build-tools', newest(path.join(sdk, 'build-tools')));
  const androidJar = path.join(sdk, 'platforms', newest(path.join(sdk, 'platforms')), 'android.jar');
  return { tools, androidJar };
}

function listFiles(dir, ext) {
  return fs.readdirSync(dir, { recursive: true }).map(f => path.join(dir, f)).filter(f => f.endsWith(ext));
}

function signingKey() {
  const ks = path.join(os.homedir(), '.android/lineops-release.jks');
  const passFile = path.join(os.homedir(), '.android/lineops-release.pass');
  if (!fs.existsSync(ks)) {
    fs.mkdirSync(path.dirname(ks), { recursive: true });
    const pass = crypto.randomBytes(18).toString('base64url');
    run('keytool', ['-genkeypair', '-keystore', ks, '-storepass', pass, '-keypass', pass, '-alias', 'lineops',
      '-keyalg', 'RSA', '-keysize', '3072', '-validity', '10000', '-dname', 'CN=charg3d, O=LineOps, C=RU']);
    fs.writeFileSync(passFile, pass + '\n', { mode: 0o600 });
    console.log(`Создан ключ подписи ${ks} — храните его: без него не выпустить обновление`);
  }
  return { ks, pass: fs.readFileSync(passFile, 'utf8').trim() };
}

const { tools, androidJar } = findSdk();
const tool = name => path.join(tools, name);
const versionCode = Number(run('git', ['rev-list', '--count', 'HEAD'], { cwd: ROOT })) || 1;
const versionName = `1.${versionCode} (${run('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT })})`;

fs.rmSync(WORK, { recursive: true, force: true });
const assets = path.join(WORK, 'assets');
const res = path.join(WORK, 'res');
const www = path.join(assets, 'www');

// 1. Интерфейс: только экран инженера (src/engineer/main.tsx) — диспетчерской, движка смены
// и презентации в APK нет вовсе, их нельзя достать из приложения
await build({
  root: ROOT,
  configFile: path.join(ROOT, 'vite.config.ts'),
  logLevel: 'warn',
  plugins: [{
    name: 'lineops-engineer-entry',
    transformIndexHtml: {
      order: 'pre',
      handler: html => html.replace('/src/main.tsx', '/src/engineer/main.tsx').replace(/<title>[^<]*<\/title>/, '<title>LineOps — инженер</title>')
    }
  }],
  build: {
    outDir: www,
    emptyOutDir: true,
    // Библиотеки (React и прочие) отдельно: обфусцируется только наш код
    rollupOptions: { output: { manualChunks: id => (id.includes('node_modules') ? 'vendor' : undefined) } }
  },
});
// Офлайн-кэш браузера, каталог аэропортов и картинки для презентации приложению инженера не нужны:
// карту смены телефон получает с сервера
for (const extra of ['sw.js', 'pitch', 'svo.png', 'SVO.png', 'airports']) fs.rmSync(path.join(www, extra), { recursive: true, force: true });

// 2. Обфускация нашего кода: имена, строки и ход выполнения запутаны, код не читается и не
// переносится в другой проект целиком. Защищает от быстрого копирования, а не от упорного разбора —
// поэтому всё ценное (назначение, движок смены) живёт на сервере и в APK не попадает
const OBFUSCATE = {
  compact: true,
  target: 'browser',
  identifierNamesGenerator: 'hexadecimal',
  renameGlobals: false,
  stringArray: true,
  stringArrayEncoding: ['base64'],
  stringArrayThreshold: 0.5,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayWrappersCount: 1,
  stringArrayWrappersType: 'variable',
  splitStrings: false,
  controlFlowFlattening: false,
  deadCodeInjection: false,
  numbersToExpressions: false,
  transformObjectKeys: false,
  selfDefending: false,
  disableConsoleOutput: true,
  unicodeEscapeSequence: false,
  sourceMap: false,
};
for (const file of listFiles(path.join(www, 'assets'), '.js')) {
  if (path.basename(file).startsWith('vendor')) continue;
  const code = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, JavaScriptObfuscator.obfuscate(code, { ...OBFUSCATE, seed: 0 }).getObfuscatedCode());
  console.log(`Обфусцирован ${path.relative(www, file)}: ${(code.length / 1024).toFixed(0)} → ${(fs.statSync(file).size / 1024).toFixed(0)} КБ`);
}
fs.writeFileSync(path.join(assets, 'server.txt'), SERVER_URL + '\n');
// Маршруты «из коробки» (Настройки → Серверы): прямые адреса и узлы LineProxy. Файл с ключами в git не попадает
const ENDPOINTS_FILE = process.env.LINEOPS_ENDPOINTS_FILE || path.join(ROOT, 'scripts/apk/endpoints.local.json');
if (fs.existsSync(ENDPOINTS_FILE)) {
  fs.copyFileSync(ENDPOINTS_FILE, path.join(www, 'endpoints.json'));
  console.log(`Маршруты из ${path.relative(ROOT, ENDPOINTS_FILE)}: ${JSON.parse(fs.readFileSync(ENDPOINTS_FILE, 'utf8')).endpoints?.length ?? 0}`);
}

// 3. Ресурсы Android и значок из иконки сайта
fs.cpSync(path.join(SRC, 'res'), res, { recursive: true });
fs.mkdirSync(path.join(res, 'mipmap-xxxhdpi'), { recursive: true });
fs.copyFileSync(path.join(ROOT, 'public/icon-192.png'), path.join(res, 'mipmap-xxxhdpi/ic_launcher.png'));
// Узлы LineProxy и прямые адреса из списка маршрутов ходят по ws:// и http:// (туннель LineProxy шифрует
// сам). Сборка для https-сервера запрещает незашифрованный трафик целиком, поэтому эти адреса
// разрешаются поимённо, а всё остальное остаётся только по HTTPS
const plainHosts = new Set(['localhost', '127.0.0.1', '10.0.2.2']);
try {
  const lan = Object.values(os.networkInterfaces()).flat().filter(Boolean).find(i => i.family === 'IPv4' && !i.internal);
  if (lan?.address) plainHosts.add(lan.address);
} catch {}
if (fs.existsSync(ENDPOINTS_FILE)) {
  for (const e of JSON.parse(fs.readFileSync(ENDPOINTS_FILE, 'utf8')).endpoints ?? []) {
    try {
      const u = new URL(e.link ?? e.url ?? '');
      if ((u.protocol === 'lineproxy:' && u.searchParams.get('tls') !== '1') || u.protocol === 'http:') plainHosts.add(u.hostname.replace(/^\[|\]$/g, ''));
    } catch { /* не ссылка */ }
  }
}
if (plainHosts.size > 0) {
  fs.mkdirSync(path.join(res, 'xml'), { recursive: true });
  const domains = [...plainHosts].map(h => `    <domain includeSubdomains="false">${h}</domain>`).join('\n');
  fs.writeFileSync(path.join(res, 'xml/network_security_config.xml'),
    `<?xml version="1.0" encoding="utf-8"?>\n<network-security-config>\n  <base-config cleartextTrafficPermitted="false" />\n  <domain-config cleartextTrafficPermitted="true">\n${domains}\n  </domain-config>\n</network-security-config>\n`);
  console.log(`Незашифрованный транспорт разрешён только узлам из списка маршрутов: ${plainHosts.size}`);
}
const compiled = path.join(WORK, 'res.zip');
run(tool('aapt2'), ['compile', '--dir', res, '-o', compiled]);
const gen = path.join(WORK, 'gen');
const unsigned = path.join(WORK, 'unsigned.apk');
// Незашифрованный HTTP разрешён только сборке для сервера по http:// (ноутбук в локальной сети);
// сборка для https-сервера отказывается от него совсем, чтобы токен смены нельзя было перехватить
const plain = !/^https:\/\//i.test(SERVER_URL);
const manifest = path.join(WORK, 'AndroidManifest.xml');
fs.writeFileSync(manifest, fs.readFileSync(path.join(SRC, 'AndroidManifest.xml'), 'utf8')
  .replace(/android:usesCleartextTraffic="(?:true|false)"/, `android:usesCleartextTraffic="${plain}"${!plain && plainHosts.size > 0 ? '\n        android:networkSecurityConfig="@xml/network_security_config"' : ''}`));
if (plain) console.warn('Внимание: адрес сервера без HTTPS, приложение будет ходить по открытому HTTP. Для боевого стенда соберите с https://');
run(tool('aapt2'), ['link', '-o', unsigned, '-I', androidJar, '--manifest', manifest,
  '--java', gen, '-A', assets, '--min-sdk-version', String(MIN_SDK), '--target-sdk-version', String(TARGET_SDK),
  '--version-code', String(versionCode), '--version-name', versionName, compiled]);

// 4. Код: javac → d8 → classes.dex внутрь APK
const classes = path.join(WORK, 'classes');
run('javac', ['--release', '11', '-Xlint:-options', '-encoding', 'UTF-8', '-classpath', androidJar, '-d', classes,
  ...listFiles(path.join(SRC, 'src'), '.java'), ...listFiles(gen, '.java')]);
const dex = path.join(WORK, 'dex');
fs.mkdirSync(dex);
run(tool('d8'), ['--release', '--min-api', String(MIN_SDK), '--lib', androidJar, '--output', dex, ...listFiles(classes, '.class')]);
run(tool('aapt'), ['add', unsigned, 'classes.dex'], { cwd: dex });

// 5. Выравнивание и подпись
const aligned = path.join(WORK, 'aligned.apk');
run(tool('zipalign'), ['-p', '-f', '4', unsigned, aligned]);
const { ks, pass } = signingKey();
fs.mkdirSync(path.dirname(OUT), { recursive: true });
run(tool('apksigner'), ['sign', '--ks', ks, '--ks-pass', `pass:${pass}`, '--ks-key-alias', 'lineops', '--out', OUT, aligned]);
run(tool('apksigner'), ['verify', OUT]);

const mb = (fs.statSync(OUT).size / 1024 / 1024).toFixed(1);
console.log(`Готово: ${path.relative(ROOT, OUT)} — ${mb} МБ, версия ${versionName}, Android 7.0+, сервер ${SERVER_URL}`);
