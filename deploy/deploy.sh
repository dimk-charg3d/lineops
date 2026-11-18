#!/usr/bin/env bash
# ==============================================================================
# Деплой LineOps: готовые образы из GitHub Container Registry, сборки на сервере нет.
#
#   deploy/deploy.sh charg3d.ru               # выкатить текущий коммит (его образы собрал CI)
#   deploy/deploy.sh charg3d.ru --tag d767c33 # выкатить конкретную версию
#   deploy/deploy.sh charg3d.ru --rollback    # вернуть предыдущую версию
#   DEPLOY_PASSWORD=... deploy/deploy.sh charg3d.ru   # вход по паролю вместо SSH-ключа
#   LINEOPS_AUTH=логин:пароль deploy/deploy.sh ...    # если сайт закрыт Basic Auth в nginx
#
# Что делает:
#   1. проверяет, что коммит запушен и CI собрал его образы (если есть gh);
#   2. кладёт на сервер docker-compose.yml для готовых образов и конфиг nginx;
#   3. скачивает образы, перезапускает контейнеры, ждёт проверки здоровья —
#      не дождался: возвращает предыдущую версию;
#   4. проверяет снаружи: версия в /api/health совпадает, сокет проксируется.
#
# Один раз на сервере:
#   docker login ghcr.io -u <логин GitHub>   (токен с правом read:packages)
#   в конфиге сайта nginx: include snippets/lineops.conf;   (см. deploy/nginx-lineops.conf)
#
# Запасной путь без CI — deploy/deploy-legacy.sh (сборка на сервере).
# ==============================================================================
set -euo pipefail
cd "$(dirname "$0")/.."
# shellcheck source=scripts/tui.sh
source scripts/tui.sh

SERVER=""
PASSWORD="${DEPLOY_PASSWORD:-}"
APP_DIR="${APP_DIR:-/srv/apps/lineops}"
PUBLIC_URL="${PUBLIC_URL:-https://charg3d.ru/lineops/}"
IMAGES="${LINEOPS_IMAGES:-ghcr.io/dimk-charg3d}"
TAG=""
ROLLBACK=false

while [ $# -gt 0 ]; do
    case "$1" in
        --tag) TAG="${2:-}"; shift ;;
        --rollback) ROLLBACK=true ;;
        -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
        -*) ui_die "неизвестный флаг $1 (см. deploy/deploy.sh --help)" ;;
        *) [ -z "$SERVER" ] && SERVER="$1" || PASSWORD="$1" ;;
    esac
    shift
done
[ -n "$SERVER" ] || ui_die "укажите сервер: deploy/deploy.sh charg3d.ru"
[[ "$SERVER" == *@* ]] || SERVER="root@${SERVER}"

# ── вход: один SSH-канал на весь деплой ──────────────────────────────────────
SSH_SOCKET="/tmp/lineops_deploy_ssh_mux.$$"
SSH_OPTS="-o ControlMaster=auto -o ControlPath=${SSH_SOCKET} -o ControlPersist=600 -o ServerAliveInterval=15 -o ServerAliveCountMax=4 -o Compression=yes -o TCPKeepAlive=yes -o ConnectTimeout=10"
export RSYNC_RSH="ssh $SSH_OPTS"
ASKPASS_DIR=""
CURL_AUTHFILE=""
cleanup() {
    ssh -O exit -o ControlPath="${SSH_SOCKET}" "$SERVER" 2>/dev/null || true
    rm -f "${SSH_SOCKET}" 2>/dev/null || true
    [ -n "$ASKPASS_DIR" ] && rm -rf "$ASKPASS_DIR"
    [ -n "$CURL_AUTHFILE" ] && rm -f "$CURL_AUTHFILE"
    tui_cleanup_logs
}
trap cleanup EXIT
ui_abort_on_signal
ui_trap_errors

remote() {
    ssh $SSH_OPTS "$SERVER" "$@" || {
        # если mux сокет оборвался — пересоздаём канал
        rm -f "${SSH_SOCKET}" 2>/dev/null || true
        ssh $SSH_OPTS "$SERVER" "$@"
    }
}

ui_title "Деплой LineOps" "$SERVER · готовые образы $IMAGES"
ui_plan 4

# ── 1. Версия ────────────────────────────────────────────────────────────────
ui_step "Версия"
if [ "$ROLLBACK" = false ] && [ -z "$TAG" ]; then
    TAG="$(git rev-parse --short=7 HEAD)"
    FULL="$(git rev-parse HEAD)"
    [ -z "$(git status --porcelain --untracked-files=no)" ] \
        || ui_warn "есть незакоммиченные изменения — они в образ не попадут, выкатывается коммит $TAG"
    git fetch -q origin 2>/dev/null || true
    git merge-base --is-ancestor HEAD origin/main 2>/dev/null \
        || ui_die "коммит $TAG не в origin/main — сначала git push, CI соберёт образы"
    # CI собирает образы после пуша: дождаться его, если он ещё идёт
    if command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then
        RUN=""
        for _attempt in 1 2 3 4; do
            RUN="$(gh run list --workflow images.yml --commit "$FULL" --json databaseId,status,conclusion \
                   --jq '.[0] | "\(.databaseId) \(.status) \(.conclusion)"' 2>/dev/null || true)"
            [ -n "${RUN:-}" ] && [ "$RUN" != "null null null" ] && break
            sleep 1.5
        done
        read -r RUN_ID RUN_STATUS RUN_CONCLUSION <<<"${RUN:-}"
        if [ -z "${RUN_ID:-}" ] || [ "${RUN_ID:-}" = "null" ]; then
            ui_warn "не нашёл запуск CI для $TAG — если образов нет, скачивание упадёт"
        elif [ "$RUN_STATUS" != "completed" ]; then
            ui_run "ждём CI: тесты и образы $TAG" gh run watch "$RUN_ID" --exit-status \
                || ui_die "CI не прошёл: gh run view $RUN_ID --log-failed"
        elif [ "$RUN_CONCLUSION" != "success" ]; then
            ui_die "CI для $TAG завершился с «$RUN_CONCLUSION»: gh run view $RUN_ID --log-failed"
        else
            ui_ok "CI собрал образы $TAG"
        fi
    fi
fi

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
        || ui_die "не удалось войти на $SERVER по ключу — DEPLOY_PASSWORD=... deploy/deploy.sh $SERVER"
fi

CURRENT="$(remote "cat $APP_DIR/.lineops_tag 2>/dev/null || true")"
PREVIOUS="$(remote "cat $APP_DIR/.lineops_tag.prev 2>/dev/null || true")"
if [ "$ROLLBACK" = true ]; then
    [ -n "$PREVIOUS" ] || ui_die "на сервере нет предыдущей версии для отката"
    TAG="$PREVIOUS"
fi
[[ "$TAG" =~ ^[0-9a-f]{7,40}$|^latest$ ]] || ui_die "странный тег «$TAG»"
ui_kv "Сейчас" "${CURRENT:-—}"
ui_kv "Будет" "$TAG"

# ── 2. Конфигурация на сервере ───────────────────────────────────────────────
ui_step "Конфигурация"
# Создаём каталог заранее (один быстрый вызов)
remote "mkdir -p $APP_DIR && cd $APP_DIR && touch .env && chmod 600 .env"

# Синхронизируем все файлы конфигурации одним пакетом rsync за один сетевой вызов
ui_rsync_files "файлы конфигурации" "${SERVER}:${APP_DIR}/" \
    deploy/docker-compose.prod.yml deploy/nginx-lineops.conf deploy/nginx-lineops-limits.conf

# Применяем конфигурацию и перезагружаем nginx (если он подключен)
ui_run "применение конфигов и nginx" remote "set -e
    cd $APP_DIR
    [ -f docker-compose.yml ] && ! grep -q 'ghcr.io' docker-compose.yml && cp docker-compose.yml docker-compose.legacy.yml || true
    cp docker-compose.prod.yml docker-compose.yml
    mkdir -p /etc/nginx/snippets /etc/nginx/conf.d
    [ -f /etc/nginx/snippets/lineops.conf ] && cp /etc/nginx/snippets/lineops.conf /tmp/lineops.conf.bak || rm -f /tmp/lineops.conf.bak
    [ -f /etc/nginx/conf.d/lineops-limits.conf ] && cp /etc/nginx/conf.d/lineops-limits.conf /tmp/lineops-limits.conf.bak || rm -f /tmp/lineops-limits.conf.bak
    cp $APP_DIR/nginx-lineops.conf /etc/nginx/snippets/lineops.conf
    cp $APP_DIR/nginx-lineops-limits.conf /etc/nginx/conf.d/lineops-limits.conf
    if grep -rqs 'snippets/lineops.conf' /etc/nginx/sites-enabled /etc/nginx/conf.d /etc/nginx/charg3d.d /etc/nginx/nginx.conf 2>/dev/null; then
        if nginx -t; then
            systemctl reload nginx 2>/dev/null || nginx -s reload
        else
            [ -f /tmp/lineops.conf.bak ] && cp /tmp/lineops.conf.bak /etc/nginx/snippets/lineops.conf
            [ -f /tmp/lineops-limits.conf.bak ] && cp /tmp/lineops-limits.conf.bak /etc/nginx/conf.d/lineops-limits.conf || rm -f /etc/nginx/conf.d/lineops-limits.conf
            exit 1
        fi
    fi" || ui_warn "nginx -t не прошёл — контейнеры выкатываются дальше"

# ── 3. Контейнеры ────────────────────────────────────────────────────────────
ui_step "Контейнеры"
set_tag() { # записать LINEOPS_TAG в .env на сервере, не трогая пароли
    remote "cd $APP_DIR && { grep -v '^LINEOPS_TAG=' .env 2>/dev/null || true; echo 'LINEOPS_TAG=$1'; } > .env.new && chmod 600 .env.new && mv .env.new .env"
}
wait_healthy() { # оба контейнера healthy (быстрая проверка каждые 0.5 с)
    remote "for i in \$(seq 1 80); do
        statuses=\$(docker inspect -f '{{.State.Health.Status}}' lineops_api lineops_web 2>/dev/null | tr '\n' ' ' || echo 'none none')
        if [ \"\$statuses\" = \"healthy healthy \" ] || [ \"\$statuses\" = \"healthy healthy\" ]; then
            exit 0
        fi
        sleep 0.5
    done; echo \"api+web status: \$statuses\"; exit 1"
}

set_tag "$TAG"
if ! ui_run "скачивание образов $TAG (параллельно)" remote "cd $APP_DIR && (LINEOPS_TAG=$TAG LINEOPS_IMAGES=$IMAGES docker compose pull -q --parallel 2>/dev/null || LINEOPS_TAG=$TAG LINEOPS_IMAGES=$IMAGES docker compose pull -q)"; then
    ui_die "образы $TAG не скачались: нет такой версии в реестре или сервер не вошёл в ghcr.io (docker login ghcr.io)"
fi

ui_run "запуск $TAG" remote "cd $APP_DIR && LINEOPS_IMAGES=$IMAGES docker compose up -d --remove-orphans"
if ! ui_run "проверка здоровья контейнеров" wait_healthy; then
    LOGS="$(mktemp)"; remote "docker logs --tail 30 lineops_api 2>&1" > "$LOGS" || true
    ui_tail "$LOGS" 30 >&2; rm -f "$LOGS"
    if [ -n "$CURRENT" ] && [ "$CURRENT" != "$TAG" ]; then
        set_tag "$CURRENT"
        ui_run "откат на $CURRENT" remote "cd $APP_DIR && LINEOPS_IMAGES=$IMAGES docker compose up -d" || true
        ui_die "версия $TAG не поднялась — вернул $CURRENT"
    elif remote "[ -f $APP_DIR/docker-compose.legacy.yml ]"; then
        ui_run "откат на прежнюю сборку" remote "cd $APP_DIR && LINEOPS_BIND=127.0.0.1 LINEOPS_PORT=8091 docker compose -f docker-compose.legacy.yml --profile server up -d --no-build web api" || true
        ui_die "версия $TAG не поднялась — вернул прежнюю сборку с сервера"
    fi
    ui_die "версия $TAG не поднялась, откатываться не на что"
fi

# Запоминаем версии для --rollback
if [ "$CURRENT" != "$TAG" ]; then
    remote "cd $APP_DIR && { [ -n '$CURRENT' ] && echo '$CURRENT' > .lineops_tag.prev || true; } && echo '$TAG' > .lineops_tag"
fi
remote "nohup docker image prune -f >/dev/null 2>&1 &"

# ── 4. Проверка снаружи ──────────────────────────────────────────────────────
ui_step "Проверка"
HEALTH_URL="${PUBLIC_URL%/}/api/health"
WS_URL="${PUBLIC_URL%/}/ws"
LP_URL="${PUBLIC_URL%/}/lp"

# Логин:пароль сайта передаётся curl через файл (права 600), а не в аргументах: аргументы видны в списке процессов
CURL_AUTH=()
if [ -n "${LINEOPS_AUTH:-}" ]; then
    CURL_AUTHFILE="$(mktemp)"; chmod 600 "$CURL_AUTHFILE"
    _auth="${LINEOPS_AUTH//\\/\\\\}"; _auth="${_auth//\"/\\\"}"
    printf 'user = "%s"\n' "$_auth" > "$CURL_AUTHFILE"
    CURL_AUTH=(-K "$CURL_AUTHFILE")
fi

# Параллельный опрос health, websocket и lineproxy
TMP_CHECK="$(mktemp -d)"
curl -fsS "${CURL_AUTH[@]}" --max-time 6 "$HEALTH_URL" > "$TMP_CHECK/health.json" 2>"$TMP_CHECK/health.err" &
PID_H=$!
curl -s "${CURL_AUTH[@]}" -o /dev/null -w '%{http_code}' --max-time 5 \
    -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H 'Sec-WebSocket-Key: bGluZW9wcy1kZXBsb3k=' "$WS_URL" > "$TMP_CHECK/ws_code" 2>&1 &
PID_WS=$!
curl -s "${CURL_AUTH[@]}" -o /dev/null -w '%{http_code}' --max-time 5 \
    -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H 'Sec-WebSocket-Key: bGluZW9wcy1kZXBsb3k=' "$LP_URL" > "$TMP_CHECK/lp_code" 2>&1 &
PID_LP=$!

wait $PID_H 2>/dev/null || true
wait $PID_WS 2>/dev/null || true
wait $PID_LP 2>/dev/null || true

LIVE="$(grep -o '"version":"[^"]*"' "$TMP_CHECK/health.json" 2>/dev/null | cut -d'"' -f4 || true)"
WS_CODE="$(cat "$TMP_CHECK/ws_code" 2>/dev/null || true)"
LP_CODE="$(cat "$TMP_CHECK/lp_code" 2>/dev/null || true)"
rm -rf "$TMP_CHECK"

if [ -n "$LIVE" ] && { [ "$LIVE" = "$TAG" ] || [ "$TAG" = latest ]; }; then
    ui_ok "сервер смены отвечает снаружи, версия $LIVE"
elif [ -n "$LIVE" ]; then
    ui_die "снаружи версия «$LIVE», ожидалась $TAG — внешний nginx смотрит не на этот контейнер?"
else
    ui_die "сайт не отвечает по $HEALTH_URL снаружи"
fi

if [ "$WS_CODE" = 101 ]; then
    ui_ok "WebSocket проксируется: телефоны инженеров подключатся"
else
    ui_warn "WebSocket: код ${WS_CODE:-нет ответа} вместо 101 — проверьте Upgrade в nginx"
fi

if [ "$LP_CODE" = 101 ]; then
    ui_ok "LineProxy туннель доступен: мобильные клиенты на связи через узел"
else
    ui_warn "LineProxy туннель: код ${LP_CODE:-нет ответа} на $LP_URL (проверьте службу lineproxy на VPS)"
fi

ui_summary "Готово"
ui_kv "Сайт" "$PUBLIC_URL"
ui_kv "Версия" "$TAG"
[ -n "$CURRENT" ] && [ "$CURRENT" != "$TAG" ] && ui_kv "Откат" "deploy/deploy.sh ${SERVER#root@} --rollback  (→ $CURRENT)"
exit 0
