#!/usr/bin/env bash
# ==============================================================================
# LineOps в Docker одной командой: сайт, сервер смены и каталог аэропортов России.
#
#   ./scripts/up.sh              собрать и запустить → http://localhost/lineops/
#   ./scripts/up.sh --cached     каталог аэропортов только из public/airports, без сети при сборке
#   ./scripts/up.sh --fast       без каталога аэропортов (LINEOPS_AIRPORTS=none)
#   ./scripts/up.sh --pg         с PostgreSQL вместо SQLite
#   ./scripts/up.sh --stt        плюс распознавание речи копилота на этой машине (Whisper, без облака)
#   ./scripts/up.sh stop|status|logs
#
# Порт: LINEOPS_PORT, иначе 80, а если он занят — первый свободный из 8080, 8081, 8090.
# Каталог аэропортов: что уже лежит в public/airports (npm run airports:fetch), в образ
# попадает как есть; недостающие выкачиваются при сборке, по одному запросу с паузой.
# ==============================================================================
set -euo pipefail
cd "$(dirname "$0")/.."

say()  { printf '\033[1;34m[LineOps]\033[0m %s\n' "$*"; }
# Распознавание речи копилота (scripts/stt): процесс на этой машине, не в Docker — ему нужны все ядра
STT_PID=.lineops-run/stt.pid
STT_LOG=.lineops-run/stt.log
stt_running() { [ -f "$STT_PID" ] && kill -0 "$(cat "$STT_PID")" 2>/dev/null; }
stt_stop() { if stt_running; then kill "$(cat "$STT_PID")" 2>/dev/null || true; fi; rm -f "$STT_PID"; }
stt_start() {
    if stt_running; then say "Распознавание речи уже запущено (127.0.0.1:${STT_PORT:-8178})."; return; fi
    [ -x "${STT_DIR:-$HOME/.local/share/lineops-stt}/whisper.cpp/build/bin/whisper-server" ] || {
        say "Whisper ещё не установлен: собираю whisper.cpp и скачиваю модель (один раз, несколько минут)…"
        scripts/stt/setup.sh
    }
    mkdir -p .lineops-run
    nohup scripts/stt/run.sh >"$STT_LOG" 2>&1 &
    echo $! >"$STT_PID"
    for _ in $(seq 1 30); do
        curl -fsS -o /dev/null "http://127.0.0.1:${STT_PORT:-8178}/" 2>/dev/null && { say "Распознавание речи: 127.0.0.1:${STT_PORT:-8178} (журнал — $STT_LOG)"; return; }
        stt_running || break
        sleep 1
    done
    warn "Распознавание речи не поднялось: tail $STT_LOG. Копилот будет слушать через браузер."
}
warn() { printf '\033[1;33m[LineOps]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[LineOps]\033[0m %s\n' "$*" >&2; exit 1; }

command -v docker >/dev/null 2>&1 || die "Нужен Docker: https://docs.docker.com/engine/install/"
docker info >/dev/null 2>&1 || die "Docker не отвечает: запустите службу (sudo systemctl start docker) или добавьте себя в группу docker."
# Compose — плагин «docker compose» или утилита «docker-compose»; без него контейнеры запускаются напрямую
COMPOSE=()
if docker compose version >/dev/null 2>&1; then COMPOSE=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then COMPOSE=(docker-compose); fi
VERSION="$(git rev-parse --short HEAD 2>/dev/null || echo dev)"

# Без Compose: те же два контейнера, сеть и том, что в docker-compose.yml
plain() {
    case "$1" in
        stop) docker rm -f lineops_web lineops_api >/dev/null 2>&1 || true; say "Остановлено." ;;
        status) docker ps -a --filter name=lineops_ ;;
        logs) docker logs --tail 50 lineops_api; exec docker logs -f --tail 50 lineops_web ;;
        up)
            [ ${#PROFILES[@]} -eq 0 ] || die "PostgreSQL (--pg) поднимается только через Docker Compose: установите плагин compose."
            docker network inspect lineops >/dev/null 2>&1 || docker network create lineops >/dev/null
            docker volume inspect lineops_data >/dev/null 2>&1 || docker volume create lineops_data >/dev/null
            docker build --target api --build-arg LINEOPS_VERSION="$VERSION" -t lineops-api:latest .
            docker build --target web --build-arg LINEOPS_VERSION="$VERSION" --build-arg LINEOPS_AIRPORTS="$AIRPORTS" -t lineops-web:latest .
            docker rm -f lineops_web lineops_api >/dev/null 2>&1 || true
            docker run -d --name lineops_api --network lineops --network-alias api --restart unless-stopped \
                --read-only --security-opt no-new-privileges:true --memory 256m -v lineops_data:/data \
                -e LINEOPS_OPEN_STAND="${LINEOPS_OPEN_STAND:-1}" -e DATABASE_URL="${DATABASE_URL:-}" \
                -e LINEOPS_ENGINEER_PIN="${LINEOPS_ENGINEER_PIN:-}" -e LINEOPS_DISPATCHER_PASSWORD="${LINEOPS_DISPATCHER_PASSWORD:-}" \
                -e LINEOPS_CHIEF_PASSWORD="${LINEOPS_CHIEF_PASSWORD:-}" -e LINEOPS_DATA_KEY="${LINEOPS_DATA_KEY:-}" \
                -e LINEOPS_TELEGRAM_TOKEN="${LINEOPS_TELEGRAM_TOKEN:-}" -e LINEOPS_TELEGRAM_OWNER="${LINEOPS_TELEGRAM_OWNER:-}" \
                lineops-api:latest >/dev/null
            docker run -d --name lineops_web --network lineops --restart unless-stopped \
                --read-only --tmpfs /var/cache/nginx --tmpfs /var/run --tmpfs /tmp --security-opt no-new-privileges:true --memory 64m \
                -p "${LINEOPS_BIND:-127.0.0.1}:${PORT}:8080" lineops-web:latest >/dev/null ;;
    esac
}
[ ${#COMPOSE[@]} -gt 0 ] || warn "Docker Compose не найден — запускаю контейнеры напрямую (docker run)."

PROFILES=()
AIRPORTS="${LINEOPS_AIRPORTS:-all}"
CMD=up
STT="${LINEOPS_STT:-}"
for a in "$@"; do
    case "$a" in
        --fast) AIRPORTS=none ;;
        --cached) AIRPORTS=cached ;;
        --stt) STT=1 ;;
        --pg) PROFILES+=(--profile db); export DATABASE_URL="${DATABASE_URL:-postgres://lineops:${POSTGRES_PASSWORD:-lineops_secret}@db:5432/lineops}" ;;
        stop|status|logs) CMD="$a" ;;
        -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
        *) die "Неизвестный параметр: $a (см. --help)" ;;
    esac
done

[ "$CMD" = stop ] && stt_stop
[ "$CMD" = status ] && { if stt_running; then say "Распознавание речи: работает (127.0.0.1:${STT_PORT:-8178})"; else say "Распознавание речи: не запущено (--stt)"; fi; }
if [ ${#COMPOSE[@]} -eq 0 ] && [ "$CMD" != up ]; then plain "$CMD"; exit 0; fi
case "$CMD" in
    stop)   "${COMPOSE[@]}" --profile db down; say "Остановлено."; exit 0 ;;
    status) "${COMPOSE[@]}" --profile db ps; exit 0 ;;
    logs)   exec "${COMPOSE[@]}" --profile db logs -f --tail 100 ;;
esac

port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") >/dev/null 2>&1; }
ours() { docker ps --format '{{.Names}} {{.Ports}}' 2>/dev/null | grep -q "^lineops_web .*:$1->"; }
if [ -n "${LINEOPS_PORT:-}" ]; then PORT="$LINEOPS_PORT"
else
    PORT=""
    for p in 80 8080 8081 8090; do
        if ! port_busy "$p" || ours "$p"; then PORT="$p"; break; fi
    done
    [ -n "$PORT" ] || die "Порты 80, 8080, 8081, 8090 заняты: задайте LINEOPS_PORT=<порт>."
    [ "$PORT" = 80 ] || warn "Порт 80 занят — сайт будет на $PORT."
fi
export LINEOPS_PORT="$PORT" LINEOPS_AIRPORTS="$AIRPORTS"

if [ "$AIRPORTS" != none ]; then
    have=$(ls public/airports/*.json 2>/dev/null | grep -cv -e index.json -e list.json || true)
    if [ "${have:-0}" -gt 0 ]; then say "Каталог аэропортов: уже выкачано $have, недостающие докачаются при сборке."
    else say "Каталог аэропортов выкачивается при сборке (около часа в первый раз; --fast — без него)."; fi
fi

say "Собираю и запускаю: сайт, сервер смены${PROFILES:+, PostgreSQL}…"
if [ ${#COMPOSE[@]} -gt 0 ]; then
    "${COMPOSE[@]}" "${PROFILES[@]}" build --build-arg LINEOPS_VERSION="$VERSION"
    "${COMPOSE[@]}" "${PROFILES[@]}" up -d
else
    plain up
fi

BASE="http://localhost:${PORT}"
[ "$PORT" = 80 ] && BASE="http://localhost"
ok=""
for _ in $(seq 1 90); do
    if curl -fsS -o /dev/null "$BASE/lineops/" 2>/dev/null; then ok=1; break; fi
    sleep 1
done
[ -n "$ok" ] || die "Сайт не ответил за полторы минуты: ./scripts/up.sh logs"
if curl -fsS -o /dev/null "$BASE/lineops/api/health" 2>/dev/null; then api="сервер смены отвечает"
else api="сервер смены не ответил (./scripts/up.sh logs) — сайт работает без него"; fi
airports=$(curl -fsS "$BASE/lineops/airports/index.json" 2>/dev/null | grep -o '"mapped":true' | wc -l || true)

[ -n "$STT" ] && stt_start
say "Готово: $BASE/lineops/"
say "  $api"
say "  каталог аэропортов России: ${airports:-0} со схемой (редактор полигона → «Аэропорт по коду»)"
say "  приложение инженера: $BASE/lineops/#/engineer"
if stt_running; then say "  голос копилота: на этой машине (Whisper), без интернета"
else say "  голос копилота: через браузер (для работы без сети — ./scripts/up.sh --stt)"; fi
say "  остановить: ./scripts/up.sh stop   журналы: ./scripts/up.sh logs"
