#!/usr/bin/env bash
# Локальный сервер смены LineOps на Go (npm run server / dev:server).
#
# Собирает engine-go/cmd/lineops-server и запускает его из корня проекта,
# чтобы база (data/lineops.db), статика (dist/) и .env работали как в LineOps.sh.
# Дополнительные аргументы команды передаются серверу.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

BIN="$ROOT/.lineops-run/bin/lineops-server"
mkdir -p "$(dirname "$BIN")"

command -v go >/dev/null 2>&1 || {
    echo "Нужен Go 1.26+ для сервера смены (engine-go)" >&2
    exit 1
}

(cd engine-go && go build -o "$BIN" ./cmd/lineops-server)
exec "$BIN" "$@"
