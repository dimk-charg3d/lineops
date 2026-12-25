#!/usr/bin/env bash
# Живой smoke Go-сервера LineOps Copilot: HTTP, WS (ready + tick), SPA.
# Всё временное — в /tmp/opencode; рабочая БД data/lineops.db не трогается.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP=/tmp/opencode/lineops-go-smoke
PORT="${SMOKE_PORT:-18080}" # SMOKE_PORT=18081 — если 18080 занят другим процессом
BASE="http://127.0.0.1:${PORT}"
DB="$TMP/smoke.db"
USERS="$TMP/users.json"
BIN="$TMP/lineops-server"
LOG="$TMP/server.log"
PID=""
cleanup() {
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    kill -TERM "$PID" 2>/dev/null || true
    for _ in $(seq 1 50); do
      kill -0 "$PID" 2>/dev/null || break
      sleep 0.1
    done
    kill -KILL "$PID" 2>/dev/null || true
    wait "$PID" 2>/dev/null || true
  fi
  echo "--- server log ---" >&2
  cat "$LOG" >&2 2>/dev/null || true
}
trap cleanup EXIT

mkdir -p "$TMP" "$TMP/static"
rm -f "$DB" "$DB-shm" "$DB-wal" "$USERS" "$LOG"

for f in LineOps.sh LineOps.bat scripts/deploy-local.sh; do
  if grep -q 'node server/index\.mjs' "$ROOT/$f"; then
    echo "$f still starts Node" >&2
    exit 1
  fi
done
if (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; then
  echo "port $PORT busy: free it or set SMOKE_PORT" >&2
  exit 1
fi
cp "$ROOT/index.html" "$TMP/static/index.html"
cd "$ROOT/engine-go"
go build -o "$BIN" ./cmd/lineops-server

LINEOPS_JWT_SECRET=smoke-secret-0123456789 "$BIN" \
  -addr ":${PORT}" -db "$DB" -users "$USERS" -static "$TMP/static" >"$LOG" 2>&1 &
PID=$!
for _ in $(seq 1 100); do
  if curl -fsS -m 1 "$BASE/api/health" >"$TMP/health.json" 2>/dev/null; then
    break
  fi
  kill -0 "$PID" 2>/dev/null || { echo "server died" >&2; exit 1; }
  sleep 0.1
done
[ -s "$TMP/health.json" ] || { echo "health not reachable on $BASE" >&2; exit 1; }
echo "health: $(cat "$TMP/health.json")"
jq -e '.ok == true' "$TMP/health.json" >/dev/null

# На закрытом сервере регистрация без смены возвращает shift_required:
# смену создаёт начальник смены, поэтому просим роль SHIFT_LEAD и create.
curl -fsS -m 5 -X POST "$BASE/api/register" -H 'Content-Type: application/json' \
  -d '{"login":"smoke.user","password":"smoke-pass-123","role":"SHIFT_LEAD","create":true}' >"$TMP/register.json"
TOKEN="$(jq -r .token "$TMP/register.json")"
ROOM="$(jq -r .room "$TMP/register.json")"
[ -n "$TOKEN" ] && [ "$TOKEN" != null ] && [ -n "$ROOM" ] && [ "$ROOM" != null ]
echo "login: room=$ROOM role=$(jq -r .role "$TMP/register.json")"

# Закрытый сервер: open-stand вход /api/rooms запрещён, а доступ к своей смене отдаёт /api/shift/access
ROOMS_CODE="$(curl -sS -m 5 -o "$TMP/rooms.json" -w '%{http_code}' -X POST "$BASE/api/rooms" \
  -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" -d '{}')"
[ "$ROOMS_CODE" = "403" ]
[ "$(jq -r .error "$TMP/rooms.json")" = "login_required" ]
echo "rooms: 403 login_required"
curl -fsS -m 5 "$BASE/api/shift/access" -H "Authorization: Bearer $TOKEN" >"$TMP/access.json"
echo "access: room=$(jq -r .room "$TMP/access.json")"
[ "$(jq -r .room "$TMP/access.json")" = "$ROOM" ]

curl -fsS -m 5 "$BASE/api/metrics" >"$TMP/metrics.txt"
grep -q 'lineops_http_requests_total' "$TMP/metrics.txt"
echo 'metrics: ok'

curl -fsS -m 5 "$BASE/" >"$TMP/index.got.html"
grep -q '^<html' "$TMP/index.got.html"
echo 'static SPA: index.html'

cat >"$TMP/ws.mjs" <<'EOF'
const [url, token, room, engineerToken] = process.argv.slice(2);
if (typeof WebSocket !== 'function') {
  console.error('global WebSocket is missing: Node.js >=22.13 required');
  process.exit(1);
}
const ws = new WebSocket(url);
const observer = new WebSocket(url);
const fail = (m) => { console.error(m); process.exit(1); };
const timer = setTimeout(() => fail('WS timeout: no ready+tick'), 8000);
let done = false;
let ready = false;
let gotTick = false;
let gotAck = false;
let gotChat = false;
let observerReady = false;
const checkDone = () => {
  if (gotTick && gotAck && gotChat) {
    done = true;
    clearTimeout(timer);
    ws.close();
    observer.close();
    process.exit(0);
  }
};
observer.addEventListener('open', () => observer.send(JSON.stringify({ t: 'auth', token: engineerToken })));
observer.addEventListener('message', (event) => {
  let msg;
  try { msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data)); } catch { return; }
  if (msg.t === 'ready') observerReady = true;
  if (msg.t === 'chat_msg' && msg.message?.id === 'smoke-chat-1') {
    gotChat = true;
    console.log(`chat_msg: id=${msg.message.id} text=${msg.message.text}`);
    checkDone();
  }
});
observer.addEventListener('error', () => fail('observer WS error'));
ws.addEventListener('open', () => ws.send(JSON.stringify({ t: 'auth', token })));
ws.addEventListener('message', (event) => {
  const raw = typeof event.data === 'string' ? event.data : String(event.data);
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  if (msg.t === 'room_closed') return fail('room_closed during smoke');
  if (msg.t === 'ready') {
    if (msg.room !== room) return fail(`ready room=${msg.room}, want ${room}`);
    ready = true;
    console.log(`ready: role=${msg.role} room=${msg.room}`);
  }
  if (msg.t === 'tick' && ready && !gotTick) {
    gotTick = true;
    console.log(`tick: rev=${msg.rev} sim=${msg.sim} w=${msg.w.length} k=${msg.k.length}`);
    ws.send(JSON.stringify({ t: 'cmd', id: 1, cid: 'smoke-cid-1', cmd: { type: 'SET_PAUSED', paused: true } }));
    ws.send(JSON.stringify({ t: 'gps', workerId: 'w-b1-01', x: 52.1, y: 36.2, accuracyM: 12 }));
    ws.send(JSON.stringify({ t: 'chat_msg', message: { id: 'smoke-chat-1', text: 'smoke ok', recipientId: 'all', senderId: 'desk' } }));
  }
  if (msg.t === 'ack' && msg.id === 1) {
    if (!msg.ok) return fail(`cmd ack failed: ${msg.error}`);
    gotAck = true;
    console.log(`ack: cid=${msg.cid} ok=${msg.ok}`);
  }
  checkDone();
});
ws.addEventListener('error', () => fail('WS error'));
ws.addEventListener('close', (event) => {
  if (!done) fail(`WS closed before tick: ${event.code}`);
});
EOF
# Node.js 22.13+ (требование LineOps.sh) имеет глобальный WebSocket:
# отдельный пакет ws и node_modules для проверки сокета не нужны.
if command -v node >/dev/null 2>&1 \
   && (cd "$ROOT" && node -e "process.exit(typeof WebSocket === 'function' ? 0 : 1)" >/dev/null 2>&1); then
  PIN="$(jq -r .pin "$TMP/register.json")"
  curl -fsS -m 5 -X POST "$BASE/api/login" -H 'Content-Type: application/json' \
    -d "{\"login\":\"w-b1-01\",\"password\":\"$PIN\",\"room\":\"$ROOM\"}" >"$TMP/engineer.json"
  ENGINEER_TOKEN="$(jq -r .token "$TMP/engineer.json")"
  (cd "$ROOT" && node --input-type=module - \
    "ws://127.0.0.1:${PORT}/ws" "$TOKEN" "$ROOM" "$ENGINEER_TOKEN" <"$TMP/ws.mjs")
  echo 'ws: ready + tick + ack + chat'
elif [ "${SMOKE_ALLOW_SKIP_WS:-0}" = "1" ]; then
  echo 'ws: skipped (SMOKE_ALLOW_SKIP_WS=1)'
else
  echo 'ws: FAIL: global WebSocket missing (Node.js >=22.13 required; set SMOKE_ALLOW_SKIP_WS=1 to skip)' >&2
  exit 1
fi

curl -fsS -m 5 -X POST "$BASE/api/rooms/close" -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TOKEN" -d '{}' >"$TMP/close.json"
jq -e '.ok == true' "$TMP/close.json" >/dev/null
echo 'rooms/close: ok'
echo 'SMOKE PASS'
