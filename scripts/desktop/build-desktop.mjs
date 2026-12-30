// Сборка и упаковка десктопного приложения LineOps: dist-desktop/
//
// Выходные файлы:
//   Linux:   dist-desktop/*.AppImage, dist-desktop/*.deb, dist-desktop/*.tar.gz
//   Windows: dist-desktop/*.exe (portable), dist-desktop/*.zip
//
// Режимы:
//   npm run build:desktop         — подготовка иконок и проверка веб-сборки
//   npm run dist:desktop          — полная упаковка дистрибутивов (Linux + Windows)
//   npm run dist:desktop:linux    — упаковка дистрибутивов Linux (AppImage, deb, tar.gz)
//   npm run dist:desktop:win      — упаковка дистрибутивов Windows (portable exe, zip)
//
// Флаги:
//   --linux        собрать пакеты для Linux
//   --win          собрать пакеты для Windows
//   --portable     собрать только портативные архивы (.tar.gz / .zip)
//   --pack-only    не пересобирать веб-бандл (использовать готовый dist/)
//   --skip-icons   не перегенерировать иконки в build/
//
// Релизная дата: 2026-11-10 (оформление задним числом по требованию проекта).
// Издатель: Фастовец Дмитрий.
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateIcons } from './generate-icons.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'dist-desktop');
const DIST_WEB = path.join(ROOT, 'dist');
const BUILD_DIR = path.join(ROOT, 'build');
const PKG_PATH = path.join(ROOT, 'package.json');
const ENGINE_GO_DIR = path.join(ROOT, 'engine-go');
const BIN_DIR = path.join(ROOT, 'bin');
const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'));

const VERSION = pkg.version || '1.0.0';
const RELEASE_DATE = '2026-11-10';

const args = process.argv.slice(2);
const hasFlag = (f) => args.includes(f);

if (hasFlag('--help') || hasFlag('-h')) {
  console.log(`
Использование: node scripts/desktop/build-desktop.mjs [опции]

Опции:
  --dist          Собрать финальные дистрибутивы (через electron-builder и портативные бандлы)
  --linux         Собрать для Linux (AppImage, deb, tar.gz)
  --win           Собрать для Windows (portable exe, zip)
  --portable      Создать портативные архивы (tar.gz и zip) напрямую
  --pack-only     Пропустить повторную компиляцию frontend
  --skip-icons    Не перегенерировать иконки
  --help, -h      Показать справку
`);
  process.exit(0);
}

const isDist = hasFlag('--dist');
const targetLinux = hasFlag('--linux') || (!hasFlag('--win') && isDist);
const targetWin = hasFlag('--win') || (!hasFlag('--linux') && isDist);
const portableOnly = hasFlag('--portable');
const packOnly = hasFlag('--pack-only');
const skipIcons = hasFlag('--skip-icons');

// Проверяем Go-тулчейн сразу: иначе сборка упадёт только после долгой
// компиляции фронтенда. При --pack-only готовые бинарники не пересобираются.
const goBinariesReady =
  fs.existsSync(path.join(BIN_DIR, 'lineops-server')) &&
  fs.existsSync(path.join(BIN_DIR, 'lineops-server.exe'));
if (!packOnly || !goBinariesReady) {
  try {
    execFileSync('go', ['version'], { cwd: ENGINE_GO_DIR, stdio: 'pipe' });
  } catch {
    console.error(
      'Ошибка: Go toolchain не найден. Установите Go >= 1.26 или соберите bin/lineops-server вручную.'
    );
    process.exit(1);
  }
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// 1. Подготовка каталога вывода
fs.mkdirSync(OUT, { recursive: true });

// 2. Подготовка иконок
if (!skipIcons || !fs.existsSync(path.join(BUILD_DIR, 'icon.png')) || !fs.existsSync(path.join(BUILD_DIR, 'icon.ico'))) {
  console.log('Генерация иконок для desktop (Linux / Windows)...');
  generateIcons();
}

// 3. Сборка веб-приложения (frontend) и ядра сервера
if (!packOnly || !fs.existsSync(path.join(DIST_WEB, 'index.html'))) {
  console.log('Сборка веб-интерфейса LineOps (npm run build)...');
  execFileSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' });
}

const engineOut = path.join(ROOT, 'server/build/engine.mjs');
if (!packOnly || !fs.existsSync(engineOut)) {
  console.log('Сборка вычислительного ядра сервера (npm run build:engine)...');
  execFileSync('npm', ['run', 'build:engine'], { cwd: ROOT, stdio: 'inherit' });
}

const seedOut = path.join(ROOT, 'server/seed/stand_demo.db');
if (!packOnly || !fs.existsSync(seedOut)) {
  console.log('Генерация эталонного офлайн-снапшота (scripts/desktop/seed-stand-db.mjs)...');
  execFileSync('node', ['scripts/desktop/seed-stand-db.mjs'], { cwd: ROOT, stdio: 'inherit' });
}

// 3a. Кросс-компиляция Go-бэкенда LineOps для Linux и Windows.
// Node-сервер (server/index.mjs) в десктопный пакет больше не входит как бэкенд.
function buildGoServerBinaries() {
  const targets = [
    { goos: 'linux', goarch: 'amd64', out: path.join(BIN_DIR, 'lineops-server'), label: 'linux/amd64' },
    { goos: 'windows', goarch: 'amd64', out: path.join(BIN_DIR, 'lineops-server.exe'), label: 'windows/amd64' }
  ];

  if (packOnly && targets.every((t) => fs.existsSync(t.out))) {
    console.log('Go-бинарники уже собраны (--pack-only), пересборка пропущена.');
    return targets;
  }

  console.log('\nСборка Go-бэкенда LineOps (linux/amd64, windows/amd64)...');
  try {
    execFileSync('go', ['version'], { cwd: ENGINE_GO_DIR, stdio: 'pipe' });
  } catch {
    throw new Error(
      'Go toolchain не найден. Установите Go >= 1.26 или соберите bin/lineops-server вручную.'
    );
  }

  fs.mkdirSync(BIN_DIR, { recursive: true });
  for (const target of targets) {
    execFileSync(
      'go',
      ['build', '-trimpath', '-o', target.out, './cmd/lineops-server'],
      {
        cwd: ENGINE_GO_DIR,
        stdio: 'inherit',
        env: {
          ...process.env,
          GOOS: target.goos,
          GOARCH: target.goarch,
          CGO_ENABLED: '0'
        }
      }
    );
    console.log(`  ${target.label} -> ${path.relative(ROOT, target.out)}`);
  }
  return targets;
}

// Функция сборки легковесных портативных архивов (tar.gz и zip)
function buildPortablePackages() {
  console.log(`\nФормирование портативных пакетов LineOps v${VERSION} (дата: ${RELEASE_DATE})...`);
  const stageDir = path.join(OUT, 'portable-stage');
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  // Копируем необходимые файлы рантайма
  fs.cpSync(DIST_WEB, path.join(stageDir, 'dist'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'desktop'), path.join(stageDir, 'desktop'), { recursive: true });
  fs.cpSync(BUILD_DIR, path.join(stageDir, 'build'), { recursive: true });
  if (fs.existsSync(BIN_DIR)) {
    fs.cpSync(BIN_DIR, path.join(stageDir, 'bin'), { recursive: true });
  }
  if (fs.existsSync(path.join(ROOT, 'server'))) {
    fs.cpSync(path.join(ROOT, 'server'), path.join(stageDir, 'server'), {
      recursive: true,
      filter: (src) => !src.includes('.test.') && !src.includes('node_modules')
    });
  }
  if (fs.existsSync(path.join(ROOT, 'src/lineproxy'))) {
    fs.cpSync(path.join(ROOT, 'src/lineproxy'), path.join(stageDir, 'src/lineproxy'), { recursive: true });
  }
  if (fs.existsSync(path.join(ROOT, 'LICENSE'))) {
    fs.copyFileSync(path.join(ROOT, 'LICENSE'), path.join(stageDir, 'LICENSE'));
  }

  // Минимальный package.json для запуска
  const runnerPkg = {
    name: pkg.name,
    productName: 'LineOps',
    version: VERSION,
    releaseDate: RELEASE_DATE,
    author: 'Фастовец Дмитрий',
    description: pkg.description,
    main: 'desktop/main.cjs',
    dependencies: {
      ws: pkg.dependencies?.ws || '^8.22.0'
    }
  };
  fs.writeFileSync(path.join(stageDir, 'package.json'), JSON.stringify(runnerPkg, null, 2));

  // Linux launcher: lineops.sh
  const linuxLauncher = `#!/usr/bin/env bash
# LineOps Desktop Launcher (Linux) - Фастовец Дмитрий
DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
export LINEOPS_DESKTOP=1
FLAGS=()

# Ubuntu 24.04+ AppArmor unprivileged user namespace restriction fix
if [ -f "/proc/sys/kernel/apparmor_restrict_unprivileged_userns" ]; then
  RESTRICT=$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)
  if [ "$RESTRICT" = "1" ]; then
    FLAGS+=(--no-sandbox)
  fi
elif [ -f "/proc/sys/user/max_user_namespaces" ]; then
  MAX_NS=$(cat /proc/sys/user/max_user_namespaces 2>/dev/null)
  if [ "$MAX_NS" = "0" ]; then
    FLAGS+=(--no-sandbox)
  fi
fi

if [ "\$LINEOPS_NO_SANDBOX" = "1" ] || [ -f "/.dockerenv" ] || [ -n "\$CONTAINER_ID" ]; then
  FLAGS+=(--no-sandbox)
fi

# Автоматический выбор бекенда для Wayland
if [ -n "\$WAYLAND_DISPLAY" ] || [ "\$XDG_SESSION_TYPE" = "wayland" ]; then
  export ELECTRON_OZONE_PLATFORM_HINT="\${ELECTRON_OZONE_PLATFORM_HINT:-auto}"
fi

if command -v electron >/dev/null 2>&1; then
  exec electron "\${FLAGS[@]}" "$DIR" "$@"
elif command -v npx >/dev/null 2>&1; then
  exec npx electron "\${FLAGS[@]}" "$DIR" "$@"
else
  echo "Для запуска LineOps требуется Electron: установите electron или запустите через npx electron ."
  exit 1
fi
`;
  fs.writeFileSync(path.join(stageDir, 'lineops.sh'), linuxLauncher, { mode: 0o755 });

  // Linux desktop entry
  const desktopEntry = `[Desktop Entry]
Name=LineOps
Comment=Диспетчеризация оперативного ТО воздушных судов на перроне
Exec=bash "%k/lineops.sh" %u
Icon=build/icon.png
Terminal=false
Type=Application
Categories=Utility;Office;
MimeType=x-scheme-handler/lineops;x-scheme-handler/lineproxy;
`;
  fs.writeFileSync(path.join(stageDir, 'lineops.desktop'), desktopEntry);

  // Windows launcher: lineops.bat
  const winLauncher = `@echo off
setlocal
set LINEOPS_DESKTOP=1
where electron >nul 2>nul
if %errorlevel% equ 0 (
  electron "%~dp0" %*
) else (
  npx electron "%~dp0" %*
)
`;
  fs.writeFileSync(path.join(stageDir, 'lineops.bat'), winLauncher);

  // Сборка tar.gz для Linux
  const tarGzPath = path.join(OUT, `LineOps-${VERSION}-linux-x64.tar.gz`);
  execFileSync('tar', ['-czf', tarGzPath, '-C', stageDir, '.']);

  // Сборка zip для Windows через Python zipfile (кроссплатформенно)
  const zipPath = path.join(OUT, `LineOps-${VERSION}-win-x64.zip`);
  const pyZipScript = `
import zipfile, os, sys

src_dir = sys.argv[1]
zip_path = sys.argv[2]

with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as zf:
    for root, dirs, files in os.walk(src_dir):
        for f in files:
            full = os.path.join(root, f)
            rel = os.path.relpath(full, src_dir)
            zf.write(full, rel)
`;
  execFileSync('python3', ['-c', pyZipScript, stageDir, zipPath]);

  // Очистка временной директории
  fs.rmSync(stageDir, { recursive: true, force: true });
}

// Создаем портативные пакеты всегда при упаковке
buildGoServerBinaries();
buildPortablePackages();

// 4. Попытка сборки нативных бинарников через electron-builder (если запущен не только --portable)
if (!portableOnly && (isDist || targetLinux || targetWin)) {
  console.log('\nЗапуск сборки нативных дистрибутивов через electron-builder...');
  const builderArgs = [];
  if (hasFlag('--linux')) builderArgs.push('--linux');
  if (hasFlag('--win')) builderArgs.push('--win');
  if (!hasFlag('--linux') && !hasFlag('--win')) {
    if (process.platform === 'win32') builderArgs.push('--win');
    else builderArgs.push('--linux');
  }

  try {
    execFileSync('npx', ['electron-builder', ...builderArgs], { cwd: ROOT, stdio: 'inherit' });
  } catch (err) {
    console.warn('\nПредупреждение: сборка electron-builder завершилась с ошибкой (возможно ограничение сети для предсобранных бинарников):', err.message);
    console.log('Портативные дистрибутивы готовы в dist-desktop/. В CI/CD сборка запустится в облаке GitHub Actions.');
  }
}

// 5. Итоговая сводка файлов в dist-desktop
console.log('\n========================================');
console.log(`Готовые десктопные дистрибутивы LineOps v${VERSION}`);
console.log(`Дата релиза: ${RELEASE_DATE}`);
console.log('Каталог: dist-desktop/');
console.log('----------------------------------------');
if (fs.existsSync(OUT)) {
  const files = fs.readdirSync(OUT, { withFileTypes: true });
  for (const item of files) {
    if (item.isFile() && (item.name.endsWith('.tar.gz') || item.name.endsWith('.zip') || item.name.endsWith('.AppImage') || item.name.endsWith('.deb') || item.name.endsWith('.exe'))) {
      const fullPath = path.join(OUT, item.name);
      const stat = fs.statSync(fullPath);
      console.log(` - ${item.name} (${formatBytes(stat.size)})`);
    }
  }
}
console.log('========================================\n');
