#!/usr/bin/env bash
# ==============================================================================
# Деплой LineOps SVO на боевой сервер
#   ./deploy.sh                # сборка (npm run build) и rsync в /var/www/lineops
#   ./deploy.sh --no-build     # выкатить готовую папку dist без пересборки
#   SERVER=root@host ./deploy.sh
# ==============================================================================
set -euo pipefail
cd "$(dirname "$0")"
# shellcheck source=scripts/tui.sh
source scripts/tui.sh

SERVER="${SERVER:-}"
TARGET_DIR="${TARGET_DIR:-/var/www/lineops}"
MIRROR_DIR="/var/www/aeroflot_case"   # зеркало для старых ссылок
PUBLIC_URL="https://charg3d.ru/lineops/"
DO_BUILD=true

for arg in "$@"; do
    case "$arg" in
        --no-build) DO_BUILD=false ;;
        root@*|*.*.*.*) SERVER="$arg" ;;
    esac
done
[ -n "$SERVER" ] || ui_die "задайте SERVER, например: SERVER=root@example.com ./deploy.sh"

# Один SSH-канал на весь деплой: пароль/ключ запрашивается ровно один раз
SSH_SOCKET="/tmp/lineops_deploy_ssh_mux.$$"
SSH_OPTS="-o ControlMaster=auto -o ControlPath=${SSH_SOCKET} -o ControlPersist=600"
export RSYNC_RSH="ssh $SSH_OPTS"

cleanup() {
    ssh -O exit -o ControlPath="${SSH_SOCKET}" "$SERVER" 2>/dev/null || true
    rm -f "${SSH_SOCKET}" 2>/dev/null || true
    tui_cleanup_logs
}
trap cleanup EXIT
ui_abort_on_signal
ui_trap_errors

ui_title "Деплой LineOps" "$SERVER → $TARGET_DIR"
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
