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
SSH_OPTS="-o ControlMaster=auto -o ControlPath=${SSH_SOCKET} -o ControlPersist=600 -o ServerAliveInterval=15 -o ServerAliveCountMax=4"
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
        RUN="$(gh run list --workflow images.yml --commit "$FULL" --json databaseId,status,conclusion \
               --jq '.[0] | "\(.databaseId) \(.status) \(.conclusion)"' 2>/dev/null || true)"
        read -r RUN_ID RUN_STATUS RUN_CONCLUSION <<<"${RUN:-}"
        if [ -z "${RUN_ID:-}" ]; then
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
ui_run "каталог и .env" remote "mkdir -p $APP_DIR && cd $APP_DIR && touch .env && chmod 600 .env"
# Старый compose (сборка на сервере) сохраняется один раз — на него откатываемся,
# если первый деплой готовых образов не поднимется
remote "cd $APP_DIR && [ -f docker-compose.yml ] && ! grep -q 'ghcr.io' docker-compose.yml && cp docker-compose.yml docker-compose.legacy.yml || true"
ui_rsync_files "docker-compose.yml" "${SERVER}:${APP_DIR}/docker-compose.yml" deploy/docker-compose.prod.yml
ui_rsync_files "конфиг nginx" "${SERVER}:${APP_DIR}/nginx-lineops.conf" deploy/nginx-lineops.conf
ui_rsync_files "пределы nginx" "${SERVER}:${APP_DIR}/nginx-lineops-limits.conf" deploy/nginx-lineops-limits.conf

# Конфиг внешнего nginx кладём всегда (неподключённый ни на что не влияет), а
# перезагружаем nginx, только если сайт его подключает и nginx -t доволен
ui_run "nginx: snippets/lineops.conf" remote "set -e
    mkdir -p /etc/nginx/snippets
    [ -f /etc/nginx/snippets/lineops.conf ] && cp /etc/nginx/snippets/lineops.conf /tmp/lineops.conf.bak || rm -f /tmp/lineops.conf.bak
    cp $APP_DIR/nginx-lineops.conf /etc/nginx/snippets/lineops.conf
    # Зона предела частоты объявляется на уровне http: отдельный файл в conf.d
    mkdir -p /etc/nginx/conf.d
    [ -f /etc/nginx/conf.d/lineops-limits.conf ] && cp /etc/nginx/conf.d/lineops-limits.conf /tmp/lineops-limits.conf.bak || rm -f /tmp/lineops-limits.conf.bak
    cp $APP_DIR/nginx-lineops-limits.conf /etc/nginx/conf.d/lineops-limits.conf
    if grep -rqs 'snippets/lineops.conf' /etc/nginx/sites-enabled /etc/nginx/conf.d /etc/nginx/charg3d.d /etc/nginx/nginx.conf; then
        if nginx -t; then systemctl reload nginx || nginx -s reload
        else
            [ -f /tmp/lineops.conf.bak ] && cp /tmp/lineops.conf.bak /etc/nginx/snippets/lineops.conf
            if [ -f /tmp/lineops-limits.conf.bak ]; then cp /tmp/lineops-limits.conf.bak /etc/nginx/conf.d/lineops-limits.conf; else rm -f /etc/nginx/conf.d/lineops-limits.conf; fi
            exit 1
        fi
    fi" || ui_warn "nginx -t не прошёл — работающий nginx не перезагружен, контейнеры выкатываются дальше (вывод выше)"
NGINX_STATE="$(remote "grep -rqs 'snippets/lineops.conf' /etc/nginx/sites-enabled /etc/nginx/conf.d /etc/nginx/charg3d.d /etc/nginx/nginx.conf && echo included || echo missing")"
[ "$NGINX_STATE" = included ] \
    || ui_warn "сайт пока не подключает конфиг: в server { } charg3d.ru замените location /lineops/ на include snippets/lineops.conf;"

# ── 3. Контейнеры ────────────────────────────────────────────────────────────
ui_step "Контейнеры"
set_tag() { # записать LINEOPS_TAG в .env на сервере, не трогая пароли
    remote "cd $APP_DIR && { grep -v '^LINEOPS_TAG=' .env || true; echo 'LINEOPS_TAG=$1'; } > .env.new && chmod 600 .env.new && mv .env.new .env"
}
wait_healthy() { # оба контейнера healthy (проверка каждую 1 с)
    remote "for i in \$(seq 1 60); do
        statuses=\$(docker inspect -f '{{.State.Health.Status}}' lineops_api lineops_web 2>/dev/null | tr '\n' ' ' || echo 'none none')
        if [ \"\$statuses\" = \"healthy healthy \" ] || [ \"\$statuses\" = \"healthy healthy\" ]; then
            exit 0
        fi
        sleep 1
    done; echo \"api+web status: \$statuses\"; exit 1"
}

if ! ui_run "скачивание образов $TAG" remote "cd $APP_DIR && LINEOPS_TAG=$TAG LINEOPS_IMAGES=$IMAGES docker compose pull"; then
    ui_die "образы $TAG не скачались: нет такой версии в реестре или сервер не вошёл в ghcr.io (docker login ghcr.io)"
fi
set_tag "$TAG"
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
# Логин:пароль сайта передаётся curl через файл (права 600), а не в аргументах: аргументы видны в списке процессов
CURL_AUTH=()
if [ -n "${LINEOPS_AUTH:-}" ]; then
    CURL_AUTHFILE="$(mktemp)"; chmod 600 "$CURL_AUTHFILE"
    _auth="${LINEOPS_AUTH//\\/\\\\}"; _auth="${_auth//\"/\\\"}"
    printf 'user = "%s"\n' "$_auth" > "$CURL_AUTHFILE"
    CURL_AUTH=(-K "$CURL_AUTHFILE")
fi
# Без LINEOPS_AUTH страница под паролем nginx отвечает 401 — это тоже «сайт жив»; версию проверит открытый API
site_up() {
    local code
    code="$(curl -s "${CURL_AUTH[@]}" -o /dev/null -w '%{http_code}' --max-time 10 "$PUBLIC_URL" || true)"
    [ "$code" = 200 ] || { [ "$code" = 401 ] && [ ${#CURL_AUTH[@]} -eq 0 ]; }
}
if ui_health "сайт $PUBLIC_URL" 10 2 site_up; then :; else
    ui_die "сайт не отвечает снаружи: $PUBLIC_URL"
fi
LIVE="$(curl -fsS "${CURL_AUTH[@]}" --max-time 10 "$HEALTH_URL" | grep -o '"version":"[^"]*"' | cut -d'"' -f4 || true)"
if [ "$LIVE" = "$TAG" ] || { [ "$TAG" = latest ] && [ -n "$LIVE" ]; }; then
    ui_ok "сервер смены отвечает, версия $LIVE"
else
    ui_die "снаружи версия «${LIVE:-нет ответа}», ожидалась $TAG — внешний nginx смотрит не на этот контейнер?"
fi
WS_URL="${PUBLIC_URL%/}/ws"
WS_CODE="$(curl -s "${CURL_AUTH[@]}" -o /dev/null -w '%{http_code}' --max-time 4 \
    -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H 'Sec-WebSocket-Key: bGluZW9wcy1kZXBsb3k=' "$WS_URL" || true)"
if [ "$WS_CODE" = 101 ]; then
    ui_ok "WebSocket проксируется: телефоны инженеров подключатся"
else
    ui_warn "WebSocket: код ${WS_CODE:-нет ответа} вместо 101 — внешний nginx не передаёт Upgrade."
    ui_warn "Подключите в конфиге сайта: include snippets/lineops.conf;  (deploy/nginx-lineops.conf)"
fi

LP_URL="${PUBLIC_URL%/}/lp"
LP_CODE="$(curl -s "${CURL_AUTH[@]}" -o /dev/null -w '%{http_code}' --max-time 4 \
    -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H 'Sec-WebSocket-Key: bGluZW9wcy1kZXBsb3k=' "$LP_URL" || true)"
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
