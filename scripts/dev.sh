#!/usr/bin/env bash
# Локальный сервер LineOps на Vite с горячей перезагрузкой.
#   ./scripts/dev.sh [порт]        — http://localhost:порт (по умолчанию 5173)
#   ./scripts/dev.sh 3000 --open   — открыть в браузере
#   ./scripts/dev.sh --host        — доступ по локальной сети (0.0.0.0)
#   ./scripts/dev.sh --test        — сначала vitest
#   ./scripts/dev.sh --build       — сначала tsc + production-сборка и размеры бандла
#   ./scripts/dev.sh --install     — принудительно npm install
#   ./scripts/dev.sh --clean       — очистить dist/ и кэш vite
# Остановка — Ctrl+C. Сервер смены (вход, телефоны инженеров, журнал) — отдельно: npm run server;
# без него сайт работает целиком в браузере. /api и /ws проксируются на 127.0.0.1:8787 (vite.config.ts).
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
# shellcheck source=scripts/tui.sh
source scripts/tui.sh
trap tui_cleanup_logs EXIT
ui_abort_on_signal

PORT="${PORT:-5173}"; HOST_FLAG=""; OPEN_FLAG=""
RUN_TESTS=0; RUN_BUILD=0; FORCE_INSTALL=0; CLEAN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    -p|--port)    [[ -n "${2:-}" ]] || ui_die "--port требует номер порта"; PORT="$2"; shift ;;
    -H|--host)    HOST_FLAG="--host" ;;
    -o|--open)    OPEN_FLAG="--open" ;;
    -t|--test)    RUN_TESTS=1 ;;
    -b|--build)   RUN_BUILD=1 ;;
    -i|--install) FORCE_INSTALL=1 ;;
    -c|--clean)   CLEAN=1 ;;
    -h|--help)    sed -n '2,11p' "$0"; exit 0 ;;
    [0-9]*)       PORT="$1" ;;
    *) ui_die "неизвестный аргумент: $1 (см. --help)" ;;
  esac
  shift
done
ui_valid_port "$PORT" || ui_die "порт должен быть числом 1–65535, получено: $PORT"

ui_title "LineOps" "dev-сервер"

# ── окружение ───────────────────────────────────────────────────────────────
command -v node >/dev/null || ui_die "Node.js не найден (нужна версия 18+)"
command -v npm  >/dev/null || ui_die "npm не найден"
node_major=$(node -p 'process.versions.node.split(".")[0]')
(( node_major >= 18 )) || ui_die "нужен Node.js 18+, сейчас $(node -v)"

if (( CLEAN )); then
  rm -rf dist node_modules/.vite
  ui_ok "кэш сборки очищен"
fi

if (( FORCE_INSTALL )) || [[ ! -d node_modules ]]; then
  ui_run "npm install" npm install
else
  ui_ok "зависимости на месте"
fi

if (( RUN_TESTS )); then
  ui_run "vitest" npm test
  grep -E "Tests |Test Files" "$UI_LAST_LOG" | sed 's/^/    /' || true
fi
if (( RUN_BUILD )); then
  ui_run "tsc + vite build" npm run build
  ui_sizes dist/assets 5
fi

ui_free_port "$PORT" "$ROOT"

lan=""
[[ -n "$HOST_FLAG" ]] && lan="http://$(hostname -I 2>/dev/null | awk '{print $1}'):$PORT/"
ui_panel "Сервер"
ui_kv "URL"    "http://localhost:$PORT/"
[[ -n "$lan" ]] && ui_kv "Сеть" "$lan"
ui_kv "Node"   "$(node -v)"
ui_kv "База"   "нет: всё состояние в браузере"
ui_dim "Ctrl+C — остановить"
echo

# --strictPort: если порт внезапно занят, vite должен упасть, а не уехать на другой
# shellcheck disable=SC2086
ui_serve node_modules/.bin/vite --port "$PORT" --strictPort $HOST_FLAG $OPEN_FLAG
