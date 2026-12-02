// Проверка Go-упаковки десктопного бэкенда LineOps.
//
// Утверждения:
//   1. electron-builder.json поставляет bin/lineops-server (Linux) и
//      bin/lineops-server.exe (Windows) и кладёт их вне ASAR.
//   2. scripts/desktop/build-desktop.mjs кросс-компилирует оба бинарника
//      (GOOS=linux/GOARCH=amd64 и GOOS=windows/GOARCH=amd64) из engine-go.
//   3. desktop/embeddedServer.cjs не содержит фолбэка на server/index.mjs и
//      возвращает ошибку, если Go-бинарник не найден.
//
// Запуск: node scripts/desktop/check-go-package.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const failures = [];
const checks = [];

function check(name, fn) {
  try {
    const detail = fn();
    checks.push({ name, ok: true, detail });
  } catch (err) {
    checks.push({ name, ok: false, detail: err.message });
    failures.push(name);
  }
}

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// --- 1. Конфигурация electron-builder ---------------------------------------
const builder = JSON.parse(read('electron-builder.json'));

const normalized = (entry) => String(entry).replace(/^\.\//, '').replace(/\\/g, '/');
const fileEntries = (builder.files || []).map(normalized);
const unpackEntries = (builder.asarUnpack || []).map(normalized);
const extraEntries = (builder.extraResources || [])
  .map((entry) => (typeof entry === 'string' ? entry : entry?.from))
  .filter(Boolean)
  .map(normalized);

const covers = (entries, file) =>
  entries.some(
    (entry) =>
      entry === file ||
      entry === 'bin' ||
      entry === 'bin/*' ||
      entry === 'bin/**' ||
      entry === 'bin/**/*'
  );

check('electron-builder files/extraResources include bin/lineops-server', () => {
  assert(
    covers(fileEntries, 'bin/lineops-server') || covers(extraEntries, 'bin/lineops-server'),
    'bin/lineops-server is not included in files/extraResources'
  );
  return 'ok';
});

check('electron-builder files/extraResources include bin/lineops-server.exe', () => {
  assert(
    covers(fileEntries, 'bin/lineops-server.exe') || covers(extraEntries, 'bin/lineops-server.exe'),
    'bin/lineops-server.exe is not included in files/extraResources'
  );
  return 'ok';
});

check('Go binaries are delivered outside ASAR', () => {
  const viaExtraResources =
    covers(extraEntries, 'bin/lineops-server') && covers(extraEntries, 'bin/lineops-server.exe');
  const viaFilesAndUnpack =
    covers(fileEntries, 'bin/lineops-server') &&
    covers(unpackEntries, 'bin/lineops-server') &&
    covers(unpackEntries, 'bin/lineops-server.exe');
  assert(
    viaExtraResources || viaFilesAndUnpack,
    'bin/** is packaged inside ASAR without extraResources or asarUnpack'
  );
  return viaExtraResources ? 'extraResources' : 'files + asarUnpack';
});

// --- 2. Скрипт сборки -------------------------------------------------------
const buildScript = read('scripts/desktop/build-desktop.mjs');

check('build-desktop.mjs cross-compiles Linux amd64', () => {
  assert(/goos\s*:\s*['"]linux['"]/.test(buildScript), 'linux/amd64 target is missing');
  assert(/goarch\s*:\s*['"]amd64['"]/.test(buildScript), 'GOARCH=amd64 target is missing');
  assert(/\bGOOS\b/.test(buildScript), 'GOOS is never passed to go build');
  assert(
    buildScript.includes('lineops-server') && buildScript.includes('engine-go'),
    'Linux binary output or engine-go source directory is missing'
  );
  return 'ok';
});

check('build-desktop.mjs cross-compiles Windows amd64', () => {
  assert(/goos\s*:\s*['"]windows['"]/.test(buildScript), 'windows/amd64 target is missing');
  assert(buildScript.includes('lineops-server.exe'), 'lineops-server.exe output is missing');
  return 'ok';
});

// --- 3. Встроенный сервер ---------------------------------------------------
const embedded = read('desktop/embeddedServer.cjs');

check('embeddedServer.cjs has no server/index.mjs fallback', () => {
  assert(!embedded.includes('server/index.mjs'), 'found a server/index.mjs fallback reference');
  return 'ok';
});

check('embeddedServer.resolveBackendExec returns an error when the Go binary is absent', () => {
  const start = embedded.indexOf('resolveBackendExec(');
  const end = embedded.indexOf('spawnBackendProcess(');
  assert(start !== -1 && end > start, 'resolveBackendExec is missing');
  const method = embedded.slice(start, end);
  assert(/throw new Error/.test(method), 'resolveBackendExec does not throw when the binary is absent');
  return 'ok';
});

// --- Итог -------------------------------------------------------------------
for (const item of checks) {
  console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}${item.ok && item.detail !== 'ok' ? ` (${item.detail})` : ''}`);
  if (!item.ok) console.log(`      → ${item.detail}`);
}

if (failures.length > 0) {
  console.error(`\n${failures.length} проверк(и) не прошли: Go-упаковка десктопа не завершена.`);
  process.exitCode = 1;
} else {
  console.log('\nOK: десктопный бэкенд упакован как Go-бинарник.');
}
