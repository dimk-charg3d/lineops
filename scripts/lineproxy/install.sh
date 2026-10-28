#!/usr/bin/env bash
# ==============================================================================
# Установка узла LineProxy на VPS. Запускается НА СЕРВЕРЕ (обычно через deploy.sh).
#
#   sudo ./install.sh --host 203.0.113.7 --upstream http://127.0.0.1:8091/ [--port 8443] [--name "VPS"]
#
# Нужен Node.js 20+ (apt install nodejs или nvm). Ставит узел в /opt/lineproxy,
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
command -v node >/dev/null || { echo "не найден node: поставьте Node.js 20+ (apt install nodejs)" >&2; exit 1; }
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 20 ] || { echo "Node.js слишком старый ($NODE_MAJOR), нужен 20+" >&2; exit 1; }

id lineproxy >/dev/null 2>&1 || useradd --system --home "$DIR" --shell /usr/sbin/nologin lineproxy
mkdir -p "$DIR"
install -m 0644 "$BUNDLE" "$DIR/lineproxy.mjs"

if [ ! -f "$DIR/lineproxy.json" ]; then
  [ -n "$HOST" ] || { echo "первый запуск: укажите --host (публичный адрес VPS)" >&2; exit 1; }
  [ "${#UPSTREAMS[@]}" -gt 0 ] || { echo "первый запуск: укажите --upstream (сервер смены)" >&2; exit 1; }
  ARGS=(init --config "$DIR/lineproxy.json" --host "$HOST" --port "$PORT" --name "$NAME")
  for u in "${UPSTREAMS[@]}"; do ARGS+=(--upstream "$u"); done
  (cd "$DIR" && node lineproxy.mjs "${ARGS[@]}")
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
ExecStart=$(command -v node) $DIR/lineproxy.mjs run --config $DIR/lineproxy.json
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

PORT_NOW="$(node -p "require('$DIR/lineproxy.json').port")"
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow "$PORT_NOW"/tcp >/dev/null && echo "ufw: порт $PORT_NOW/tcp открыт"
fi
echo
echo "Ссылка-приглашение:  sudo node $DIR/lineproxy.mjs link --config $DIR/lineproxy.json"
echo "Новый ключ (для жюри): sudo node $DIR/lineproxy.mjs newkey \"Жюри\" --config $DIR/lineproxy.json && sudo systemctl restart lineproxy"
