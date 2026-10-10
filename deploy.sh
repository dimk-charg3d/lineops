#!/usr/bin/env bash
# ==============================================================================
# Деплой LineOps SVO на боевой сервер
#   ./deploy.sh <ip> <пароль>              # сборка и выгрузка в /var/www/lineops
#   ./deploy.sh <ip> <пароль> --no-build   # выкатить готовую папку dist
#   ./deploy.sh user@host <пароль>         # другой пользователь (по умолчанию root)
#   ./deploy.sh <ip>                       # без пароля: вход по SSH-ключу
#
# Пароль, переданный аргументом, остаётся в истории команд оболочки и виден в
# списке процессов, пока идёт деплой. Чтобы не светить его, передайте через
# переменную: DEPLOY_PASSWORD=... ./deploy.sh <ip> — или настройте вход по ключу.
# ==============================================================================
set -euo pipefail
cd "$(dirname "$0")"
# shellcheck source=scripts/tui.sh
source scripts/tui.sh

SERVER="${SERVER:-}"
PASSWORD="${DEPLOY_PASSWORD:-}"
TARGET_DIR="${TARGET_DIR:-/var/www/lineops}"
MIRROR_DIR="/var/www/aeroflot_case"   # зеркало для старых ссылок
PUBLIC_URL="https://charg3d.ru/lineops/"
DO_BUILD=true

# Позиционные аргументы: первый — адрес сервера, второй — пароль
POSITIONAL=()
for arg in "$@"; do
    case "$arg" in
        --no-build) DO_BUILD=false ;;
        *) POSITIONAL+=("$arg") ;;
    esac
done
[ "${#POSITIONAL[@]}" -ge 1 ] && SERVER="${POSITIONAL[0]}"
[ "${#POSITIONAL[@]}" -ge 2 ] && PASSWORD="${POSITIONAL[1]}"
[ -n "$SERVER" ] || ui_die "укажите сервер: ./deploy.sh <ip> <пароль>"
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

ui_title "Деплой LineOps" "$SERVER → $TARGET_DIR"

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
        || ui_die "не удалось войти на $SERVER по ключу — передайте пароль: ./deploy.sh <ip> <пароль>"
fi
if [ "$DO_BUILD" = true ]; then ui_plan 4; else ui_plan 3; fi

# ── 1. Сборка ────────────────────────────────────────────────────────────────
if [ "$DO_BUILD" = true ]; then
    ui_step "Сборка"
    ui_run "tsc + vite build" npm run build
else
    ui_info "сборка пропущена (--no-build)"
fi
[ -d dist ] || ui_die "каталог dist/ не найден — выполните сборку"
ui_sizes dist/assets 5

# ── 2. Выгрузка ──────────────────────────────────────────────────────────────
ui_step "Выгрузка"
ui_run "каталоги на сервере" ssh $SSH_OPTS "$SERVER" "mkdir -p $TARGET_DIR $MIRROR_DIR"
ui_rsync "dist → $TARGET_DIR" dist/ "${SERVER}:${TARGET_DIR}/" -c --delete
ui_rsync "dist → $MIRROR_DIR (зеркало)" dist/ "${SERVER}:${MIRROR_DIR}/" -c --delete

# ── 3. Права ─────────────────────────────────────────────────────────────────
ui_step "Права доступа"
ui_run "chown / chmod" ssh $SSH_OPTS "$SERVER" "chown -R www-data:www-data $TARGET_DIR $MIRROR_DIR && chmod -R 755 $TARGET_DIR $MIRROR_DIR"

# ── 4. Проверка снаружи (предупреждение, а не ошибка: деплой уже выложен) ────
ui_step "Проверка"
if command -v curl >/dev/null; then
    ui_health "$PUBLIC_URL" 5 2 curl -fsS -o /dev/null --max-time 10 "$PUBLIC_URL" \
        || ui_warn "сайт не ответил с этой машины — проверьте вручную: $PUBLIC_URL"
fi

ui_summary "Готово"
ui_kv "Сайт" "$PUBLIC_URL"
