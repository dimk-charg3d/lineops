#!/usr/bin/env bash
# ==============================================================================
# Установка узла LineProxy на VPS. Запускается НА СЕРВЕРЕ (обычно через deploy.sh).
#
#   sudo ./install.sh --host 203.0.113.7 --upstream http://127.0.0.1:8091/ [--port 8443] [--name "VPS"]
#
# Node.js 20+: если на сервере нет подходящего, скачивается официальный сборник в
# /opt/lineproxy/runtime (проверяется контрольная сумма), системный Node и apt не трогаются.
# Ставит узел в /opt/lineproxy,
# создаёт конфиг с ключом (права 0600), systemd-службу lineproxy и печатает
# ссылку-приглашение с QR. Повторный запуск обновляет файл узла и перезапускает
# службу, конфиг и ключи не трогает.
# ==============================================================================
set -euo pipefail

DIR=/opt/lineproxy
HERE="$(cd "$(dirname "$0")" && pwd)"
BUNDLE="${BUNDLE:-$HERE/lineproxy.mjs}"
HOST=""; PORT=8443; NAME="LineProxy"; UPSTREAMS=()

while [ $# -gt 0 ]; do
  case "$1" in
    --host) HOST="$2"; shift ;;
    --port) PORT="$2"; shift ;;
    --name) NAME="$2"; shift ;;
    --upstream) UPSTREAMS+=("$2"); shift ;;
    *) echo "неизвестный параметр: $1" >&2; exit 2 ;;
  esac
  shift
done

[ "$(id -u)" -eq 0 ] || { echo "нужен root (sudo)" >&2; exit 1; }
[ -f "$BUNDLE" ] || { echo "нет файла узла: $BUNDLE" >&2; exit 1; }
mkdir -p "$DIR"

# Подходящий Node: системный 20+, иначе собственный в $DIR/runtime
NODE_BIN=""
if command -v node >/dev/null && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ]; then
  NODE_BIN="$(command -v node)"
elif [ -x "$DIR/runtime/bin/node" ]; then
  NODE_BIN="$DIR/runtime/bin/node"
else
  case "$(uname -m)" in x86_64) ARCH=x64 ;; aarch64|arm64) ARCH=arm64 ;; *) echo "архитектура $(uname -m) не поддержана" >&2; exit 1 ;; esac
  echo "== Node.js не найден: ставлю собственный в $DIR/runtime"
  TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
  BASE="https://nodejs.org/dist/latest-v22.x"
  curl -fsSL "$BASE/SHASUMS256.txt" -o "$TMP/SUMS"
  FILE="$(grep "linux-$ARCH.tar.xz" "$TMP/SUMS" | awk '{print $2}' | head -1)"
  [ -n "$FILE" ] || { echo "не нашёл сборку Node для $ARCH" >&2; exit 1; }
  curl -fsSL "$BASE/$FILE" -o "$TMP/$FILE"
  (cd "$TMP" && grep " $FILE\$" SUMS | sha256sum -c -) || { echo "контрольная сумма Node не сошлась" >&2; exit 1; }
  mkdir -p "$DIR/runtime" && tar -xJf "$TMP/$FILE" -C "$DIR/runtime" --strip-components=1
  NODE_BIN="$DIR/runtime/bin/node"
fi
echo "Node: $NODE_BIN ($("$NODE_BIN" -v))"

id lineproxy >/dev/null 2>&1 || useradd --system --home "$DIR" --shell /usr/sbin/nologin lineproxy
install -m 0644 "$BUNDLE" "$DIR/lineproxy.mjs"

if [ ! -f "$DIR/lineproxy.json" ]; then
  [ -n "$HOST" ] || { echo "первый запуск: укажите --host (публичный адрес VPS)" >&2; exit 1; }
  [ "${#UPSTREAMS[@]}" -gt 0 ] || { echo "первый запуск: укажите --upstream (сервер смены)" >&2; exit 1; }
  ARGS=(init --config "$DIR/lineproxy.json" --host "$HOST" --port "$PORT" --name "$NAME")
  for u in "${UPSTREAMS[@]}"; do ARGS+=(--upstream "$u"); done
  # LINEPROXY_QUIET=1 — ключ не печатается (его забирают отдельной командой link --raw)
  [ "${LINEPROXY_QUIET:-}" = "1" ] && ARGS+=(--quiet)
  (cd "$DIR" && "$NODE_BIN" lineproxy.mjs "${ARGS[@]}")
fi
chown -R lineproxy:lineproxy "$DIR"
chmod 600 "$DIR/lineproxy.json"

cat > /etc/systemd/system/lineproxy.service <<UNIT
[Unit]
Description=LineProxy relay
After=network-online.target
Wants=network-online.target

[Service]
User=lineproxy
WorkingDirectory=$DIR
ExecStart=$NODE_BIN $DIR/lineproxy.mjs run --config $DIR/lineproxy.json
Restart=always
RestartSec=2
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$DIR

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now lineproxy
systemctl restart lineproxy
sleep 1
systemctl --no-pager --lines=4 status lineproxy || true

PORT_NOW="$("$NODE_BIN" -p "require('$DIR/lineproxy.json').port")"
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow "$PORT_NOW"/tcp >/dev/null && echo "ufw: порт $PORT_NOW/tcp открыт"
fi
echo
echo "Ссылка-приглашение:  sudo $NODE_BIN $DIR/lineproxy.mjs link --config $DIR/lineproxy.json"
echo "Новый ключ (гостевой): sudo $NODE_BIN $DIR/lineproxy.mjs newkey \"Гостевой\" --config $DIR/lineproxy.json && sudo systemctl restart lineproxy"
