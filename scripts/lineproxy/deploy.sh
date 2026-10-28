#!/usr/bin/env bash
# ==============================================================================
# Выкатить узел LineProxy на VPS с этого компьютера. ВХОД ТОЛЬКО ПО SSH-КЛЮЧУ:
# пароль скрипт не принимает и нигде не хранит. Один раз пароль вводится у вас в
# терминале при `ssh-copy-id user@адрес`, дальше скрипт работает по ключу.
#
#   ./scripts/lineproxy/deploy.sh root@203.0.113.7 --upstream http://127.0.0.1:8091/ [--port 8443] [--name "VPS"]
#
# upstream — где сервер смены, считая ИЗ VPS:
#   http://127.0.0.1:8091/      сервер на ноутбуке, проброшенный обратным туннелем (demo-tunnel.sh)
#   https://charg3d.ru/lineops/ сервер на сайте (если на VPS он же — http://127.0.0.1:порт/)
# Можно указать несколько --upstream: по порядку предпочтения, переключение само.
# ==============================================================================
set -euo pipefail
cd "$(dirname "$0")/../.."

TARGET="${1:-}"
[ -n "$TARGET" ] || { sed -n '2,15p' "$0"; exit 2; }
shift
HOST="${TARGET#*@}"
ARGS=(--host "$HOST")
while [ $# -gt 0 ]; do ARGS+=("$1"); shift; done

SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=accept-new)
if ! ssh "${SSH_OPTS[@]}" "$TARGET" true 2>/dev/null; then
  echo "Нет входа по ключу на $TARGET." >&2
  echo "Выполните один раз у себя в терминале (пароль вводите там):  ssh-copy-id $TARGET" >&2
  exit 1
fi

echo "== сборка узла"
npm run --silent build:proxy
REMOTE_DIR="$(ssh "${SSH_OPTS[@]}" "$TARGET" 'mktemp -d /tmp/lineproxy.XXXXXX')"
scp "${SSH_OPTS[@]}" -q dist-proxy/lineproxy.mjs scripts/lineproxy/install.sh "$TARGET:$REMOTE_DIR/"
echo "== установка на $TARGET"
ssh "${SSH_OPTS[@]}" -t "$TARGET" "LINEPROXY_QUIET=1 bash $REMOTE_DIR/install.sh $(printf '%q ' "${ARGS[@]}"); rm -rf $REMOTE_DIR"
