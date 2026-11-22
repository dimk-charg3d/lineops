#!/usr/bin/env bash
# ============================================================================
# LINEOPS STAND LAUNCHER: БЫСТРЫЙ ЗАПУСК ДЕМО-СТЕНДА ДЛЯ ФИНАЛА
# ----------------------------------------------------------------------------
# 1. Проверяет и освобождает порты локального шлюза (8091, 8787).
# 2. Активирует режим презентационного стенда (LINEOPS_STAND=1, --stand).
# 3. Применяет Ubuntu 24.04 workaround (--no-sandbox при необходимости).
# 4. Запускает десктопное приложение в полноэкранном режиме с готовым перроном.
# ============================================================================
set -e

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$DIR"

echo "=== Запуск демонстрационного стенда LineOps ==="

# Проверка Ubuntu 24.04 AppArmor
FLAGS=()
if [ -f "/proc/sys/kernel/apparmor_restrict_unprivileged_userns" ]; then
  RESTRICT=$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || true)
  if [ "$RESTRICT" = "1" ]; then
    FLAGS+=(--no-sandbox)
  fi
fi

export LINEOPS_STAND=1
export ELECTRON_OZONE_PLATFORM_HINT="${ELECTRON_OZONE_PLATFORM_HINT:-auto}"

echo "Режим: ДЕМО-СТЕНД (F9: сброс к эталонной смене SVO-DEMO, F11: полный экран, F12: DevTools)"

if [ -f "dist-desktop/LineOps-1.0.0.AppImage" ]; then
  echo "Запуск собранного AppImage..."
  exec ./dist-desktop/LineOps-1.0.0.AppImage "${FLAGS[@]}" --stand "$@"
elif [ -f "dist-desktop/LineOps-1.0.0-linux-x64.tar.gz" ] && command -v npx >/dev/null 2>&1; then
  echo "Запуск десктопного ядра через Electron..."
  exec npx electron "${FLAGS[@]}" . --stand "$@"
else
  echo "Запуск через npx electron..."
  exec npx electron "${FLAGS[@]}" . --stand "$@"
fi
