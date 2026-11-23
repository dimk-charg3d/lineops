#!/usr/bin/env bash
# ==============================================================================
# ЗАПАСНОЙ деплой LineOps: сборка образов на сервере, без CI и реестра.
# Основной путь — deploy/deploy.sh (готовые образы из GitHub Container Registry).
# Этот скрипт кладёт на сервер свой docker-compose.yml; вернуться к основному
# пути — просто запустить deploy/deploy.sh, он положит compose для готовых образов.
#   deploy/deploy-legacy.sh <ip> <пароль>              # сборка, выгрузка и пересборка контейнера lineops_web
#   deploy/deploy-legacy.sh <ip> <пароль> --no-build   # выкатить готовую папку dist
#   deploy/deploy-legacy.sh <ip> --with-server         # плюс контейнер lineops_api (вход, журнал, телефоны);
#                                          # пароли и PIN берутся из $APP_DIR/.env на сервере
#   deploy/deploy-legacy.sh user@host <пароль>         # другой пользователь (по умолчанию root)
#   deploy/deploy-legacy.sh <ip>                       # без пароля: вход по SSH-ключу
#
# Пароль, переданный аргументом, остаётся в истории команд оболочки и виден в
# списке процессов, пока идёт деплой. Чтобы не светить его, передайте через
# переменную: DEPLOY_PASSWORD=... deploy/deploy.sh <ip> — или настройте вход по ключу.
# ==============================================================================
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=scripts/tui.sh
source scripts/tui.sh

SERVER="${SERVER:-}"
PASSWORD="${DEPLOY_PASSWORD:-}"
APP_DIR="${APP_DIR:-/srv/apps/lineops}"   # здесь лежит docker-compose.yml контейнера lineops_web
RELEASE_DIR="$APP_DIR/release"            # контекст сборки образа: готовый dist + nginx.conf
PUBLIC_URL="https://charg3d.ru/lineops/"
DO_BUILD=true
WITH_SERVER=false

# Позиционные аргументы: первый — адрес сервера, второй — пароль
POSITIONAL=()
for arg in "$@"; do
    case "$arg" in
        --no-build) DO_BUILD=false ;;
        --with-server) WITH_SERVER=true ;;
        *) POSITIONAL+=("$arg") ;;
    esac
done
[ "${#POSITIONAL[@]}" -ge 1 ] && SERVER="${POSITIONAL[0]}"
[ "${#POSITIONAL[@]}" -ge 2 ] && PASSWORD="${POSITIONAL[1]}"
[ -n "$SERVER" ] || ui_die "укажите сервер: deploy/deploy.sh <ip> <пароль>"
[[ "$SERVER" == *@* ]] || SERVER="root@${SERVER}"

# Один SSH-канал на весь деплой: пароль/ключ запрашивается ровно один раз
SSH_SOCKET="/tmp/lineops_deploy_ssh_mux.$$"
SSH_OPTS="-o ControlMaster=auto -o ControlPath=${SSH_SOCKET} -o ControlPersist=600"
export RSYNC_RSH="ssh $SSH_OPTS"

# Вход по паролю без сторонних утилит: ssh сам запрашивает пароль у программы
# из SSH_ASKPASS (нужен OpenSSH 8.4+). Пароль лежит во временном файле с
# правами 600 и удаляется при выходе; остальные команды идут по уже открытому каналу.
ASKPASS_DIR=""
cleanup() {
    ssh -O exit -o ControlPath="${SSH_SOCKET}" "$SERVER" 2>/dev/null || true
    rm -f "${SSH_SOCKET}" 2>/dev/null || true
    [ -n "$ASKPASS_DIR" ] && rm -rf "$ASKPASS_DIR"
    tui_cleanup_logs
}
trap cleanup EXIT
ui_abort_on_signal
ui_trap_errors

ui_title "Деплой LineOps" "$SERVER → контейнер lineops_web"

if [ -n "$PASSWORD" ]; then
    ASKPASS_DIR="$(mktemp -d)"
    chmod 700 "$ASKPASS_DIR"
    (umask 077; printf '%s' "$PASSWORD" > "$ASKPASS_DIR/secret")
    printf '#!/bin/sh\ncat "%s/secret"\n' "$ASKPASS_DIR" > "$ASKPASS_DIR/askpass"
    chmod 700 "$ASKPASS_DIR/askpass"
    SSH_ASKPASS="$ASKPASS_DIR/askpass" SSH_ASKPASS_REQUIRE=force \
        ssh $SSH_OPTS -o StrictHostKeyChecking=accept-new -o PreferredAuthentications=password,keyboard-interactive \
            -o NumberOfPasswordPrompts=1 -o ConnectTimeout=15 -fN "$SERVER" </dev/null \
        || ui_die "не удалось войти на $SERVER: проверьте адрес и пароль"
    rm -rf "$ASKPASS_DIR"; ASKPASS_DIR=""
else
    ssh $SSH_OPTS -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 -fN "$SERVER" </dev/null \
        || ui_die "не удалось войти на $SERVER по ключу — передайте пароль: deploy/deploy.sh <ip> <пароль>"
fi
if [ "$DO_BUILD" = true ]; then ui_plan 4; else ui_plan 3; fi

# ── 1. Сборка ────────────────────────────────────────────────────────────────
if [ "$DO_BUILD" = true ]; then
    ui_step "Сборка"
    ui_run "tsc + vite build" npm run build
    if [ "$WITH_SERVER" = true ]; then ui_run "ядро смены для сервера" npm run build:engine; fi
else
    ui_info "сборка пропущена (--no-build)"
fi
[ -d dist ] || ui_die "каталог dist/ не найден — выполните сборку"
ui_sizes dist/assets 5

# ── 2. Выгрузка ──────────────────────────────────────────────────────────────
# Сайт отдаёт контейнер lineops_web (nginx сервера проксирует /lineops/ на
# 127.0.0.1:8091), поэтому файлы в /var/www ни на что не влияют. Собранный dist
# кладём в отдельный каталог и упаковываем в образ без сборки на сервере:
# там мало памяти, а npm ci + vite build могут вытеснить соседние сервисы.
ui_step "Выгрузка"
ui_run "каталоги на сервере" ssh $SSH_OPTS "$SERVER" "mkdir -p $RELEASE_DIR"
ui_rsync "dist → $RELEASE_DIR/dist" dist/ "${SERVER}:${RELEASE_DIR}/dist/" -c --delete
ui_rsync_files "nginx.conf, docker-compose.yml" "${SERVER}:${APP_DIR}/" deploy/nginx.conf docker-compose.yml
ui_rsync_files "конфиги nginx" "${SERVER}:${RELEASE_DIR}/" deploy/nginx.conf deploy/security-headers.conf deploy/csp.conf
ui_rsync "исходники → $APP_DIR" ./ "${SERVER}:${APP_DIR}/" -c --delete \
    --exclude=node_modules --exclude=dist --exclude=.git --exclude=docs \
    --exclude=.env --exclude=/server/data --exclude=.pytest_cache --exclude="/$(basename "$RELEASE_DIR")"

# ── 3. Контейнер ─────────────────────────────────────────────────────────────
ui_step "Контейнер"
ui_run "образ lineops-web" ssh $SSH_OPTS "$SERVER" "printf '%s\n' \
    'FROM nginx:1.27-alpine' \
    'COPY nginx.conf /etc/nginx/conf.d/default.conf' \
    'RUN mkdir -p /etc/nginx/snippets' \
    'COPY security-headers.conf csp.conf /etc/nginx/snippets/' \
    'COPY dist /usr/share/nginx/html' \
    'HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1' \
    | docker build -q -t lineops-web:latest -f - $RELEASE_DIR"
ui_run "перезапуск lineops_web" ssh $SSH_OPTS "$SERVER" "cd $APP_DIR && LINEOPS_BIND=127.0.0.1 LINEOPS_PORT=8091 docker compose up -d --no-build --force-recreate web"
if [ "$WITH_SERVER" = true ]; then
    # Образ api собирается на сервере: ставится один пакет (ws), памяти почти не нужно.
    # Секреты лежат в $APP_DIR/.env на сервере и деплоем не перезаписываются.
    # Ядро собрано здесь (server/build пришёл вместе с исходниками), на сервере
    # ставится только ws: сборка TypeScript там не нужна
    [ -f server/build/engine.mjs ] || ui_die "нет server/build/engine.mjs — запустите без --no-build или npm run build:engine"
    ui_run "образ lineops-api" ssh $SSH_OPTS "$SERVER" "cd $APP_DIR && printf '%s\\n' \\
        'FROM node:24-alpine' \\
        'WORKDIR /app' \\
        'ENV NODE_ENV=production LINEOPS_DB=/data/lineops.db' \\
        'COPY server/package.json server/package-lock.json ./server/' \\
        'RUN cd server && npm ci --omit=dev --no-audit --no-fund' \\
        'COPY server ./server' \\
        'RUN mkdir -p /data && chown node:node /data' \\
        'USER node' \\
        'EXPOSE 8787' \\
        'CMD [\"node\", \"server/index.mjs\"]' \\
        | docker build -q -t lineops-api:latest -f - ."
    ui_run "перезапуск lineops_api" ssh $SSH_OPTS "$SERVER" "cd $APP_DIR && docker compose --profile server up -d --no-build api"
    ui_info "внешний nginx должен проксировать /lineops/api/ и /lineops/ws на контейнер web (см. README, «Сервер»)"
fi

# ── 4. Проверка снаружи (предупреждение, а не ошибка: деплой уже выложен) ────
ui_step "Проверка"
if command -v curl >/dev/null; then
    AUTH_ARGS=()
    [ -n "${LINEOPS_AUTH:-}" ] && AUTH_ARGS=(-u "$LINEOPS_AUTH")
    ui_health "$PUBLIC_URL" 5 2 curl "${AUTH_ARGS[@]}" -fsS -o /dev/null --max-time 10 "$PUBLIC_URL" \
        || ui_warn "сайт не ответил с этой машины — проверьте вручную: $PUBLIC_URL"
    # Сайт должен отдавать именно тот бандл, что лежит в dist
    BUNDLE="$(grep -o 'assets/index-[A-Za-z0-9_-]*\.js' dist/index.html | head -1)"
    if curl "${AUTH_ARGS[@]}" -fsS --max-time 10 "$PUBLIC_URL" | grep -q "$BUNDLE"; then
        ui_ok "сайт отдаёт новую сборку: $BUNDLE"
    else
        ui_die "сайт отдаёт другую сборку (ожидалась $BUNDLE) — контейнер не обновился"
    fi
fi

ui_summary "Готово"
ui_kv "Сайт" "$PUBLIC_URL"
