#!/usr/bin/env bash
# ==============================================================================
# LineOps — запуск на своём компьютере (Linux, macOS). Издатель: charg3d.
#
#   ./LineOps.sh          запустить и открыть в браузере
#   ./LineOps.sh stop     остановить
#
# Выбирает способ сам, по порядку:
#   1. Docker   — сайт и сервер смены в контейнерах: http://localhost:8080
#   2. Node.js  — то же без Docker (нужен Node.js 22.13+), сборка займёт минуту
#   3. ничего   — открывает офлайн-версию LineOps.html (если лежит рядом)
#                 или демо https://charg3d.ru/lineops/
#
# Бот в Telegram локально не запускается: для него нужен токен
# (LINEOPS_TELEGRAM_TOKEN, см. docs/ENGINEER_APP_AND_BOT.md). Без бота работает
# всё остальное, вызовы инженерам приходят в приложение инженера.
# ==============================================================================
set -euo pipefail
cd "$(dirname "$0")"

PORT="${LINEOPS_PORT:-8080}"
URL="http://localhost:${PORT}/"
DEMO="https://charg3d.ru/lineops/"
RUN_DIR=".lineops-run"

say()  { printf '\033[1;34m[LineOps]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[LineOps]\033[0m %s\n' "$*"; }

open_url() {
    if command -v xdg-open >/dev/null 2>&1; then xdg-open "$1" >/dev/null 2>&1 &
    elif command -v open >/dev/null 2>&1; then open "$1"
    else say "Откройте в браузере: $1"; fi
}

wait_http() {
    for _ in $(seq 1 120); do
        curl -fsS -o /dev/null "$1" 2>/dev/null && return 0
        sleep 1
    done
    return 1
}

# Docker Compose: плагин «docker compose» или отдельная утилита «docker-compose»
COMPOSE=()
if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then COMPOSE=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then COMPOSE=(docker-compose); fi
have_docker() { [ ${#COMPOSE[@]} -gt 0 ] && docker info >/dev/null 2>&1; }

node_ok() {
    command -v node >/dev/null 2>&1 || return 1
    node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)'
}

stop_all() {
    if have_docker; then "${COMPOSE[@]}" --profile server down >/dev/null 2>&1 || true; fi
    if [ -d "$RUN_DIR" ]; then
        for f in "$RUN_DIR"/*.pid; do [ -f "$f" ] && kill "$(cat "$f")" 2>/dev/null || true; done
        rm -rf "$RUN_DIR"
    fi
    say "Остановлено."
}

if [ "${1:-}" = "stop" ]; then stop_all; exit 0; fi

# ── 1. Docker ────────────────────────────────────────────────────────────────
if have_docker; then
    say "Docker найден: собираю и запускаю сайт и сервер смены (первый раз — несколько минут)…"
    LINEOPS_OPEN_STAND="${LINEOPS_OPEN_STAND:-1}" "${COMPOSE[@]}" --profile server up -d --build
    if wait_http "${URL}healthz"; then
        wait_http "${URL}api/health" || warn "Сервер смены не ответил (${COMPOSE[*]} logs api): сайт работает в режиме без сервера."
        say "Готово: $URL   (остановить: ./LineOps.sh stop)"
        say "Телефоны инженеров в той же сети: http://<IP этого компьютера>:${PORT}/#/engineer"
        open_url "$URL"; exit 0
    fi
    warn "Сайт не ответил за 2 минуты: ${COMPOSE[*]} logs. Пробую без Docker…"
fi

# ── 2. Node.js ───────────────────────────────────────────────────────────────
if node_ok; then
    say "Node.js $(node -v): ставлю зависимости и собираю (около минуты)…"
    [ -d node_modules ] || npm ci --no-audit --no-fund
    [ -d server/node_modules ] || (cd server && npm ci --no-audit --no-fund)
    npm run build
    npm run build:offline >/dev/null && cp dist-offline/LineOps.html dist/LineOps.html
    mkdir -p "$RUN_DIR"
    # Сервер слушает 8787: на этот адрес vite preview проксирует /api и /ws
    LINEOPS_PORT=8787 LINEOPS_OPEN_STAND="${LINEOPS_OPEN_STAND:-1}" nohup npm run server >"$RUN_DIR/server.log" 2>&1 &
    echo $! >"$RUN_DIR/server.pid"
    nohup npx vite preview --host 0.0.0.0 --port "$PORT" --strictPort >"$RUN_DIR/web.log" 2>&1 &
    echo $! >"$RUN_DIR/web.pid"
    if wait_http "$URL"; then
        wait_http "${URL}api/health" || warn "Сервер смены не ответил (см. $RUN_DIR/server.log): сайт работает в режиме без сервера."
        say "Готово: $URL   (остановить: ./LineOps.sh stop, журналы — в $RUN_DIR/)"
        open_url "$URL"; exit 0
    fi
    warn "Сайт не ответил: см. $RUN_DIR/web.log"
elif command -v node >/dev/null 2>&1; then
    warn "Node.js $(node -v) слишком старый, нужен 22.13 или новее."
fi

# ── 3. Без Docker и Node.js ──────────────────────────────────────────────────
for f in LineOps.html dist-offline/LineOps.html; do
    if [ -f "$f" ]; then
        say "Открываю офлайн-версию $f — работает без установки и без интернета."
        open_url "file://$PWD/$f"; exit 0
    fi
done
warn "Нет Docker и Node.js 22.13+. Открываю демо: $DEMO"
warn "Офлайн-версия одним файлом: ${DEMO}LineOps.html (сохраните и откройте двойным кликом)."
open_url "$DEMO"
