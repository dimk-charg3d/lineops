#!/usr/bin/env bash
# ==============================================================================
# Локальный деплой LineOps без Docker (Node.js 22.13+ для сайта, Go 1.26+ для сервера смены).
#
#   ./scripts/deploy-local.sh start           — запуск сервера и веб-клиента
#   ./scripts/deploy-local.sh start -f        — запуск на переднем плане (Ctrl+C для остановки)
#   ./scripts/deploy-local.sh stop            — корректная остановка без утечки портов
#   ./scripts/deploy-local.sh status          — статус работающих процессов
#   ./scripts/deploy-local.sh check | test    — проверка здоровья всех эндпоинтов
#   ./scripts/deploy-local.sh qr              — показать QR-код и ссылки для инженеров
# ==============================================================================
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
RUN_DIR="$ROOT/.lineops-run"
mkdir -p "$RUN_DIR"

say()  { printf '\033[1;34m[LineOps]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[LineOps]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[LineOps]\033[0m %s\n' "$*" >&2; exit 1; }

CMD="start"
FOREGROUND=0
FORCE_BUILD=0
WEB_PORT="${PORT:-}"
API_PORT="${LINEOPS_PORT:-8787}"
ROOM="${LINEOPS_ROOM:-DEMO}"
PIN="${LINEOPS_ENGINEER_PIN:-demo}"
HOST_OVERRIDE="${LINEPROXY_HOST:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    start|stop|status|check|test|qr|logs) CMD="$1" ;;
    -f|--foreground) FOREGROUND=1 ;;
    -b|--build)      FORCE_BUILD=1 ;;
    -p|--port)       [[ -n "${2:-}" ]] || die "--port требует номер порта"; WEB_PORT="$2"; shift ;;
    --api-port)      [[ -n "${2:-}" ]] || die "--api-port требует номер порта"; API_PORT="$2"; shift ;;
    --room)          [[ -n "${2:-}" ]] || die "--room требует код смены"; ROOM="$2"; shift ;;
    --pin)           [[ -n "${2:-}" ]] || die "--pin требует PIN инженера"; PIN="$2"; shift ;;
    --host)          [[ -n "${2:-}" ]] || die "--host требует IP адрес"; HOST_OVERRIDE="$2"; shift ;;
    -h|--help)       sed -n '2,11p' "$0"; exit 0 ;;
    *) die "Неизвестный параметр: $1 (см. --help)" ;;
  esac
  shift
done

port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") >/dev/null 2>&1; }

pick_web_port() {
  if [ -n "$WEB_PORT" ]; then return; fi
  for p in 8080 8081 8090 5173 3000; do
    if ! port_busy "$p"; then WEB_PORT="$p"; return; fi
  done
  die "Все порты (8080, 8081, 8090, 5173, 3000) заняты. Задайте PORT=<порт>."
}

wait_http() {
  local target="$1"
  local max_sec="${2:-30}"
  local tries=$(( max_sec * 4 ))
  for (( _i=1; _i<=tries; _i++ )); do
    if curl -fsS -o /dev/null --connect-timeout 1 --max-time 2 "$target" 2>/dev/null; then
      return 0
    fi
    sleep 0.25 2>/dev/null || sleep 1
  done
  return 1
}

pid_is_ours() {
  local cwd
  cwd="$(readlink "/proc/$1/cwd" 2>/dev/null || lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')"
  [ "$cwd" = "$ROOT" ]
}

# Go-бинарник могли запустить как .lineops-run/..., ./... или абсолютным путём;
# pid_is_ours отсекает такие же серверы из соседних worktree.
go_server_pids() {
  pgrep -f '^([^ ]*/)?\.lineops-run/bin/lineops-server( |$)' 2>/dev/null || true
}

stop_services() {
  say "Остановка локальных сервисов LineOps..."
  local pids=()
  for pf in "$RUN_DIR/server.pid" "$RUN_DIR/web.pid" "$RUN_DIR/lineproxy.pid" "$RUN_DIR/stt.pid" "$RUN_DIR/relay.pid"; do
    if [ -f "$pf" ]; then
      local p; p="$(cat "$pf" 2>/dev/null || true)"
      if [ -n "$p" ] && kill -0 "$p" 2>/dev/null; then
        pids+=("$p")
      fi
      rm -f "$pf"
    fi
  done

  # Проверяем также Go-сервер и оставшиеся от миграции Node-процессы
  # из текущего рабочего каталога: соседние worktree не трогаем.
  for p in $(go_server_pids) \
           $(pgrep -f '^[^ ]*node [^ ]*server/index\.mjs' 2>/dev/null || true) \
           $(pgrep -f '^[^ ]*node [^ ]*vite(\.js)? preview' 2>/dev/null || true); do
    if pid_is_ours "$p" 2>/dev/null; then
      pids+=("$p")
    fi
  done

  if [ ${#pids[@]} -gt 0 ]; then
    # Дедупликация PID
    local uniq_pids=($(printf "%s\n" "${pids[@]}" | sort -u))
    # Мягкая остановка SIGTERM
    kill "${uniq_pids[@]}" 2>/dev/null || true
    
    # Ожидание до 3 секунд
    for (( i=1; i<=15; i++ )); do
      local any_alive=0
      for p in "${uniq_pids[@]}"; do
        if kill -0 "$p" 2>/dev/null; then any_alive=1; break; fi
      done
      [ "$any_alive" -eq 0 ] && break
      sleep 0.2
    done

    # Принудительная остановка SIGKILL для зависших
    for p in "${uniq_pids[@]}"; do
      if kill -0 "$p" 2>/dev/null; then
        kill -9 "$p" 2>/dev/null || true
      fi
    done
  fi

  # Освобождение порта API (8787)
  for (( i=1; i<=20; i++ )); do
    if ! port_busy "$API_PORT"; then break; fi
    sleep 0.1
  done
  if port_busy "$API_PORT"; then
    warn "Порт $API_PORT все еще занят сторонним процессом."
  fi

  rm -f "$RUN_DIR/web.port" "$RUN_DIR/server.port"
  say "Сервисы остановлены."
}

sync_apk() {
  if [ -f "dist-apk/LineOps.apk" ]; then
    mkdir -p dist public
    cp -u dist-apk/LineOps.apk dist/LineOps.apk 2>/dev/null || cp dist-apk/LineOps.apk dist/LineOps.apk
    cp -u dist-apk/LineOps.apk public/LineOps.apk 2>/dev/null || cp dist-apk/LineOps.apk public/LineOps.apk
    if [ -f "dist-apk/LineOps.apk.idsig" ]; then
      cp -u dist-apk/LineOps.apk.idsig dist/LineOps.apk.idsig 2>/dev/null || cp dist-apk/LineOps.apk.idsig dist/LineOps.apk.idsig
      cp -u dist-apk/LineOps.apk.idsig public/LineOps.apk.idsig 2>/dev/null || cp dist-apk/LineOps.apk.idsig public/LineOps.apk.idsig
    fi
  fi
}

start_services() {
  stop_services
  pick_web_port

  command -v go >/dev/null 2>&1 || die "Для сервера смены нужен Go 1.26+ (engine-go). Установите Go и запустите снова."
  say "Запуск локального стенда LineOps (Node.js $(node -v), Go $(go version | awk '{print $3}'))..."

  # Сборка если необходимо
  local need_build=0
  [ ! -f dist/index.html ] && need_build=1
  [ "$FORCE_BUILD" -eq 1 ] && need_build=1

  if [ "$need_build" -eq 1 ]; then
    say "Сборка фронтенда..."
    npm run build || die "Ошибка при сборке веб-клиента (npm run build)."
  fi

  sync_apk

  # 1. Сборка и запуск Go-сервера смены
  local srv_bin="$RUN_DIR/bin/lineops-server"
  mkdir -p "$RUN_DIR/bin"
  say "Сборка Go-сервера смены..."
  ( cd engine-go && go build -o "$srv_bin" ./cmd/lineops-server ) \
    || die "Ошибка при сборке сервера смены (engine-go/cmd/lineops-server)."
  say "Запуск backend API (порт $API_PORT)..."
  LINEOPS_PORT="$API_PORT" \
  LINEOPS_OPEN_STAND="${LINEOPS_OPEN_STAND:-1}" \
  LINEOPS_ENGINEER_PIN="$PIN" \
  LINEOPS_DISPATCHER_PASSWORD="${LINEOPS_DISPATCHER_PASSWORD:-}" \
  LINEOPS_CHIEF_PASSWORD="${LINEOPS_CHIEF_PASSWORD:-}" \
  LINEOPS_DATA_KEY="${LINEOPS_DATA_KEY:-}" \
  nohup "$srv_bin" >>"$RUN_DIR/server.log" 2>&1 &
  echo $! >"$RUN_DIR/server.pid"
  echo "$API_PORT" >"$RUN_DIR/server.port"

  # 2. Запуск Vite preview для раздачи фронтенда и APK
  say "Запуск веб-клиента (порт $WEB_PORT)..."
  nohup node node_modules/vite/bin/vite.js preview --host 0.0.0.0 --port "$WEB_PORT" --strictPort >>"$RUN_DIR/web.log" 2>&1 &
  echo $! >"$RUN_DIR/web.pid"
  echo "$WEB_PORT" >"$RUN_DIR/web.port"

  # Ожидание готовности сервисов
  if ! wait_http "http://127.0.0.1:${API_PORT}/api/health" 25; then
    warn "Backend API не ответил вовремя. См. $RUN_DIR/server.log"
  fi

  if ! wait_http "http://127.0.0.1:${WEB_PORT}/" 25; then
    die "Веб-интерфейс не ответил вовремя. См. $RUN_DIR/web.log"
  fi

  say "Локальный деплой готов к работе!"

  # Вывод ссылок и QR-кода
  node scripts/print-qr.mjs --port "$WEB_PORT" --api-port "$API_PORT" --room "$ROOM" --pin "$PIN" ${HOST_OVERRIDE:+--host "$HOST_OVERRIDE"}

  if [ "$FOREGROUND" -eq 1 ]; then
    say "Работа в режиме переднего плана. Нажмите Ctrl+C для остановки."
    trap 'echo ""; stop_services; exit 0' INT TERM
    tail -n 0 -f "$RUN_DIR/server.log" "$RUN_DIR/web.log"
  fi
}

status_services() {
  local s_pid="" w_pid="" s_alive=0 w_alive=0
  [ -f "$RUN_DIR/server.pid" ] && s_pid="$(cat "$RUN_DIR/server.pid")"
  [ -f "$RUN_DIR/web.pid" ] && w_pid="$(cat "$RUN_DIR/web.pid")"
  [ -n "$s_pid" ] && kill -0 "$s_pid" 2>/dev/null && s_alive=1
  [ -n "$w_pid" ] && kill -0 "$w_pid" 2>/dev/null && w_alive=1
  # pid-файл мог устареть: ищем живой Go-сервер именно из этой папки
  if [ "$s_alive" -eq 0 ]; then
    local p
    for p in $(go_server_pids); do
      if pid_is_ours "$p" 2>/dev/null; then s_pid="$p"; s_alive=1; fi
    done
  fi

  local wp; wp="$(cat "$RUN_DIR/web.port" 2>/dev/null || echo "$WEB_PORT")"
  local sp; sp="$(cat "$RUN_DIR/server.port" 2>/dev/null || echo "$API_PORT")"

  echo "=========================================="
  echo " Статус локального деплоя LineOps"
  echo "=========================================="
  if [ "$s_alive" -eq 1 ]; then
    printf '  Backend (Go API): \033[32mАКТИВЕН\033[0m (PID %s, порт %s)\n' "$s_pid" "$sp"
  else
    printf '  Backend (Go API): \033[31mОСТАНОВЛЕН\033[0m\n'
  fi

  if [ "$w_alive" -eq 1 ]; then
    printf '  Frontend (Web):  \033[32mАКТИВЕН\033[0m (PID %s, порт %s)\n' "$w_pid" "$wp"
  else
    printf '  Frontend (Web):  \033[31mОСТАНОВЛЕН\033[0m\n'
  fi
  echo "=========================================="
}

check_services() {
  local wp; wp="$(cat "$RUN_DIR/web.port" 2>/dev/null || echo "8080")"
  local sp; sp="$(cat "$RUN_DIR/server.port" 2>/dev/null || echo "8787")"
  node scripts/check-health.mjs --port "$wp" --api-port "$sp"
}

case "$CMD" in
  start)        start_services ;;
  stop)         stop_services ;;
  status)       status_services ;;
  check|test)   check_services ;;
  qr)
    wp="$(cat "$RUN_DIR/web.port" 2>/dev/null || echo "8080")"
    sp="$(cat "$RUN_DIR/server.port" 2>/dev/null || echo "8787")"
    node scripts/print-qr.mjs --port "$wp" --api-port "$sp" --room "$ROOM" --pin "$PIN" ${HOST_OVERRIDE:+--host "$HOST_OVERRIDE"}
    ;;
  logs)
    exec tail -n 100 -f "$RUN_DIR"/*.log
    ;;
esac
