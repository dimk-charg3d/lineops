#!/usr/bin/env bash
# ==============================================================================
# LineOps на своём компьютере — одна команда (Linux, macOS). Издатель: Фастовец Дмитрий.
#
#   ./LineOps.sh                 в терминале — меню с переключателями (последний выбор запоминается); иначе — запуск
#   ./LineOps.sh start           собрать и запустить → http://localhost/lineops/
#   ./LineOps.sh check | test    проверка здоровья сервисов, API, сокетов и раздачи APK
#   ./LineOps.sh start --build   принудительная пересборка образов / Node
#   ./LineOps.sh start --lineprx плюс узел LineProxy (QR и шифрованный туннель для телефонов)
#   ./LineOps.sh start --relay=root@VPS  то же из любой сети: через VPS (один раз: scripts/lineproxy/relay-setup.sh)
#   ./LineOps.sh start --stt     плюс голос копилота без интернета (Whisper на этой машине)
#   ./LineOps.sh start --pg      PostgreSQL вместо SQLite
#   ./LineOps.sh start --cached  каталог аэропортов только из public/airports, без сети при сборке
#   ./LineOps.sh start --fast    без каталога аэропортов (аэропорты — из OpenStreetMap по запросу)
#   ./LineOps.sh start --node    без Docker: Go-сервер смены + сайт на Node.js 22.13+
#   ./LineOps.sh start --offline собрать также офлайн-файл LineOps.html
#   ./LineOps.sh stop | status | logs
#   --yes                        не спрашивать: ставить недостающее и запускать
#
# Порядок: Docker (нет — предложит поставить) → Node.js 22.13+ и Go 1.26+ → офлайн-файл или демо.
# Порт: LINEOPS_PORT, иначе 80, а если занят — первый свободный из 8080, 8081, 8090.
# Бот в Telegram — переменными LINEOPS_TELEGRAM_TOKEN и LINEOPS_TELEGRAM_OWNER (.env).
# ==============================================================================
set -euo pipefail
cd "$(dirname "$0")"

DEMO="https://charg3d.ru/lineops/"
RUN_DIR=".lineops-run"
STT_PORT="${STT_PORT:-8178}"
STT_DIR="${STT_DIR:-$HOME/.local/share/lineops-stt}"
LINEPROXY_PORT="${LINEPROXY_PORT:-8443}"
RELAY="${LINEOPS_RELAY:-}"
RELAY_PUBLIC_PORT="${RELAY_PUBLIC_PORT:-8444}"
RELAY_TUNNEL_PORT="${RELAY_TUNNEL_PORT:-18443}"
VERSION="$(git rev-parse --short HEAD 2>/dev/null || echo dev)"

say()  { printf '\033[1;34m[LineOps]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[LineOps]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[LineOps]\033[0m %s\n' "$*" >&2; exit 1; }

# ── Разбор параметров ────────────────────────────────────────────────────────
CMD=""; YES="${LINEOPS_YES:-}"; STT=""; LINEPRX=""; PG=""; NODE_ONLY=""; PROFILES=(); AIRPORTS="${LINEOPS_AIRPORTS:-all}"; FORCE_BUILD="${LINEOPS_BUILD:-}"; BUILD_OFFLINE=""
for a in "$@"; do
    case "$a" in
        start|stop|status|logs|check|test) CMD="$a" ;;
        --stt) STT=1 ;;
        --lineprx|--lineproxy) LINEPRX=1 ;;
        --relay=*) RELAY="${a#--relay=}"; LINEPRX=1 ;;
        --pg) PG=1 ;;
        --cached) AIRPORTS=cached ;;
        --fast) AIRPORTS=none ;;
        --node) NODE_ONLY=1 ;;
        --build|-b|--rebuild) FORCE_BUILD=1 ;;
        --offline) BUILD_OFFLINE=1 ;;
        --yes|-y) YES=1 ;;
        -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
        *) die "Неизвестный параметр: $a (см. --help)" ;;
    esac
done

ask() {
    [ -n "$YES" ] && return 0
    [ -t 0 ] || return 1
    local a; read -r -p "$(printf '\033[1;34m[LineOps]\033[0m %s [Д/н] ' "$1")" a || return 1
    [[ -z "$a" || "$a" =~ ^[YyДд] ]]
}

open_url() {
    if command -v xdg-open >/dev/null 2>&1; then xdg-open "$1" >/dev/null 2>&1 &
    elif command -v open >/dev/null 2>&1; then open "$1"
    else say "Откройте в браузере: $1"; fi
}

wait_http() {
    local target="$1"
    local max_sec="${2:-120}"
    local start_ts
    start_ts=$(date +%s 2>/dev/null || echo 0)
    local tries=$(( max_sec * 4 ))
    for (( _i=1; _i<=tries; _i++ )); do
        if curl -fsS -o /dev/null --connect-timeout 1 --max-time 2 "$target" 2>/dev/null; then
            return 0
        fi
        sleep 0.25 2>/dev/null || sleep 1
    done
    return 1
}

# ── Установка недостающего (с вашего согласия) ───────────────────────────────
OS="$(uname -s)"
DISTRO=""
if [ -r /etc/os-release ]; then . /etc/os-release; DISTRO=" ${ID:-} ${ID_LIKE:-} "; fi
is_distro() { [[ "$DISTRO" == *" $1 "* ]]; }

pkg_install() {   # pkg_install <arch> <debian> <fedora> <brew>
    if [ "$OS" = Darwin ]; then
        command -v brew >/dev/null 2>&1 || { warn "Нужен Homebrew: https://brew.sh"; return 1; }
        # shellcheck disable=SC2086
        brew install $4
    elif is_distro arch; then sudo pacman -S --needed --noconfirm $1
    elif is_distro debian || is_distro ubuntu; then sudo apt-get update -qq && sudo apt-get install -y $2
    elif is_distro fedora || is_distro rhel; then sudo dnf install -y $3
    else warn "Не знаю, как ставить пакеты в этой системе: поставьте вручную ($2)."; return 1; fi
}

install_docker() {
    if [ "$OS" = Darwin ]; then
        command -v brew >/dev/null 2>&1 || { warn "Поставьте Docker Desktop: https://docs.docker.com/desktop/setup/install/mac-install/"; return 1; }
        brew install --cask docker && open -a Docker
    elif is_distro arch; then
        sudo pacman -S --needed --noconfirm docker docker-compose docker-buildx
    else
        # Официальный скрипт Docker для Debian, Ubuntu, Fedora, CentOS, RHEL
        curl -fsSL https://get.docker.com | sudo sh
    fi
    if [ "$OS" != Darwin ]; then
        sudo systemctl enable --now docker
        sudo usermod -aG docker "$USER" || true
        warn "Вы добавлены в группу docker: без sudo она заработает после повторного входа в систему."
    fi
}

# docker без sudo — если пользователь в группе; сразу после установки — через sudo
DK=(docker)
docker_ready() {
    command -v docker >/dev/null 2>&1 || return 1
    if docker info >/dev/null 2>&1; then DK=(docker); return 0; fi
    if [ "$OS" != Darwin ] && sudo -n docker info >/dev/null 2>&1; then DK=(sudo docker); return 0; fi
    return 1
}

ensure_docker() {
    docker_ready && return 0
    if command -v docker >/dev/null 2>&1; then
        if [ "$OS" = Darwin ]; then
            ask "Docker установлен, но не запущен. Запустить Docker Desktop?" || return 1
            open -a Docker
        else
            ask "Docker установлен, но служба не запущена. Запустить (sudo systemctl start docker)?" || return 1
            sudo systemctl start docker
            docker info >/dev/null 2>&1 || DK=(sudo docker)
        fi
    else
        ask "Docker не найден. Поставить его (так проще всего: сайт, сервер и каталог в контейнерах)?" || return 1
        install_docker || return 1
        [ "$OS" = Darwin ] || DK=(sudo docker)
    fi
    say "Жду, пока Docker поднимется…"
    for _ in $(seq 1 90); do "${DK[@]}" info >/dev/null 2>&1 && return 0; sleep 2; done
    warn "Docker не ответил за 3 минуты."
    return 1
}

node_ok() {
    command -v node >/dev/null 2>&1 || return 1
    node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)'
}

ensure_node() {
    node_ok && return 0
    command -v node >/dev/null 2>&1 && warn "Node.js $(node -v) слишком старый, нужен 22.13 или новее."
    ask "Поставить Node.js?" || return 1
    if [ "$OS" = Darwin ] || is_distro arch || is_distro fedora; then pkg_install "nodejs npm" "" "nodejs npm" node || return 1
    else warn "В apt Node.js часто старый: поставьте 22+ с https://nodejs.org (или через nvm) и запустите снова."; return 1; fi
    node_ok
}

# ── Голос копилота без облака: whisper.cpp на этой машине (scripts/stt) ──────
stt_running() { [ -f "$RUN_DIR/stt.pid" ] && kill -0 "$(cat "$RUN_DIR/stt.pid")" 2>/dev/null; }
stt_stop() { if stt_running; then kill "$(cat "$RUN_DIR/stt.pid")" 2>/dev/null || true; fi; rm -f "$RUN_DIR/stt.pid"; }
stt_start() {
    if stt_running; then say "Голос копилота уже слушает на 127.0.0.1:$STT_PORT."; return 0; fi
    if [ ! -x "$STT_DIR/whisper.cpp/build/bin/whisper-server" ]; then
        local miss=()
        for b in git cmake c++ ffmpeg; do command -v "$b" >/dev/null 2>&1 || miss+=("$b"); done
        if [ ${#miss[@]} -gt 0 ]; then
            ask "Для Whisper не хватает: ${miss[*]}. Поставить?" || { warn "Голос копилота — через браузер."; return 0; }
            pkg_install "git cmake gcc ffmpeg" "git cmake build-essential ffmpeg" "git cmake gcc-c++ ffmpeg-free" "cmake ffmpeg" || return 0
        fi
        ask "Собрать whisper.cpp и скачать модель распознавания (~190 МБ, несколько минут)?" || { warn "Голос копилота — через браузер."; return 0; }
        scripts/stt/setup.sh || { warn "Whisper не собрался: голос копилота — через браузер."; return 0; }
    fi
    mkdir -p "$RUN_DIR"
    nohup scripts/stt/run.sh >"$RUN_DIR/stt.log" 2>&1 &
    echo $! >"$RUN_DIR/stt.pid"
    if wait_http "http://127.0.0.1:$STT_PORT/" 30; then say "Голос копилота: на этой машине (Whisper), без интернета."
    else warn "Whisper не поднялся (tail $RUN_DIR/stt.log): голос копилота — через браузер."; fi
}

# ── LineProxy: устойчивый шифрованный туннель для мобильных устройств ────────
lineproxy_running() { [ -f "$RUN_DIR/lineproxy.pid" ] && kill -0 "$(cat "$RUN_DIR/lineproxy.pid")" 2>/dev/null; }
# Узел этой папки, даже если pid-файл уже указывает на другой процесс: зависший старый узел держит порт и шлёт на старый адрес
lineproxy_pids() { pgrep -f "^node dist-proxy/lineproxy\.mjs run --config $RUN_DIR/lineproxy\.json" 2>/dev/null || true; }
lineproxy_stop() {
    local pids; pids="$(lineproxy_pids)"
    if lineproxy_running; then pids="$pids $(cat "$RUN_DIR/lineproxy.pid")"; fi
    # shellcheck disable=SC2086
    [ -n "${pids// /}" ] && kill $pids 2>/dev/null
    rm -f "$RUN_DIR/lineproxy.pid"
    local i; for i in 1 2 3 4 5 6 7 8 9 10; do lineproxy_port_busy || return 0; sleep 0.3; done
    return 0
}
lineproxy_port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$LINEPROXY_PORT") >/dev/null 2>&1; }
# Адрес этой машины в локальной сети: не VPN (его маршрут ip route get выбрал бы первым) и не мосты Docker, телефону туда не попасть
lineproxy_lan_host() {
    local addrs=""
    if command -v ip >/dev/null 2>&1; then
        addrs="$(ip -4 -o addr show scope global up 2>/dev/null | awk '$2 !~ /^(docker|br-|veth|virbr|tun|tap|wg|ppp|zt|tailscale)/ { sub(/\/.*/, "", $4); print $4 }')"
    elif command -v ifconfig >/dev/null 2>&1; then
        addrs="$(ifconfig 2>/dev/null | awk '/inet / && $2 != "127.0.0.1" { print $2 }')"
    fi
    addrs="$(printf '%s\n' "$addrs" | grep -Ev '^(198\.1[89]\.|$)' || true)"
    printf '%s\n' "$addrs" | grep -E '^(192\.168\.|10\.|172\.(1[6-9]|2[0-9]|3[01])\.)' | head -1 | grep . || printf '%s\n' "$addrs" | head -1
}
lineproxy_start() {
    ensure_node || { warn "Для запуска LineProxy нужен Node.js 20+"; return 0; }
    if [ ! -f "dist-proxy/lineproxy.mjs" ]; then
        say "Собираю узел LineProxy…"
        npm run --silent build:proxy || { warn "Сборка LineProxy не удалась."; return 0; }
    fi
    # Узел всегда перезапускается: настройки он читает только при старте, а сервер и адрес могли смениться
    lineproxy_stop
    if lineproxy_port_busy; then warn "Порт $LINEPROXY_PORT занят другой программой: LineProxy не запущен. Задайте LINEPROXY_PORT=<порт>."; return 0; fi
    mkdir -p "$RUN_DIR"
    local lp_cfg="$RUN_DIR/lineproxy.json"
    local upstream="$URL"
    # Сайт (vite preview) только раздаёт страницы, Go-сервер смены слушает отдельно
    if [ "${MODE:-}" = "Go" ] || [ "${MODE:-}" = "Node.js" ]; then upstream="http://127.0.0.1:8787/"; fi
    local host="${LINEPROXY_HOST:-}"
    # Адрес берётся при каждом запуске: на другой сети (Wi-Fi площадки) QR должен вести на новый адрес
    [ -n "$host" ] || host="$(lineproxy_lan_host)"
    if [ -z "$host" ]; then host=127.0.0.1; warn "Адрес в сети не определён: телефоны не подключатся. Задайте LINEPROXY_HOST."; fi
    if [ ! -f "$lp_cfg" ]; then
        node dist-proxy/lineproxy.mjs init --config "$lp_cfg" --host "$host" --port "$LINEPROXY_PORT" --upstream "$upstream" --name "LineOps Local" --quiet >/dev/null 2>&1 \
            || { warn "Не удалось создать конфиг LineProxy."; return 0; }
    else
        node scripts/lineproxy/sync-config.mjs "$lp_cfg" "$host" "$upstream" "$LINEPROXY_PORT" || warn "Конфиг LineProxy не обновлён: QR может вести на старый адрес ($lp_cfg)."
    fi
    ( setsid nohup node dist-proxy/lineproxy.mjs run --config "$lp_cfg" >"$RUN_DIR/lineproxy.log" 2>&1 & )
    sleep 0.5
    local pid; pid="$(pgrep -f "node dist-proxy/lineproxy\.mjs run --config $lp_cfg" 2>/dev/null | tail -1)"
    [ -n "$pid" ] && echo "$pid" >"$RUN_DIR/lineproxy.pid"
    if ! wait_http "http://127.0.0.1:$LINEPROXY_PORT/lp/health" 15; then
        warn "LineProxy не запустился (см. $RUN_DIR/lineproxy.log)"
        return 0
    fi
    # Узел жив, но телефоны увидят «сервер не отвечает», если он не достаёт сервер смены: говорим об этом сразу
    local i up=""
    for i in 1 2 3 4 5 6 7 8 9 10; do
        if curl -fsS --max-time 2 "http://127.0.0.1:$LINEPROXY_PORT/lp/health" 2>/dev/null | grep -q '"up":true'; then up=1; break; fi
        sleep 0.5
    done
    local raw_link
    raw_link="$(node dist-proxy/lineproxy.mjs link --raw --config "$lp_cfg" 2>/dev/null || true)"
    if [ -n "$raw_link" ]; then
        echo "$raw_link" > "$RUN_DIR/lineproxy_link.txt"
        node dist-proxy/lineproxy.mjs link --config "$lp_cfg" 2>/dev/null | grep -E '[█▀▄]' > "$RUN_DIR/lineproxy_qr.txt" 2>/dev/null || true
        command -v wl-copy >/dev/null && wl-copy < "$RUN_DIR/lineproxy_link.txt" 2>/dev/null || true
    fi
    say "LineProxy туннель: поднят на порту $LINEPROXY_PORT, адрес для телефонов $host"
    say "  сервер смены: $upstream"
    [ -n "$up" ] || warn "LineProxy не достаёт сервер смены $upstream: телефоны увидят «сервер не отвечает»."
    if [ -t 1 ]; then
        node dist-proxy/lineproxy.mjs link --config "$lp_cfg"
    else
        say "  ссылка подключения: $raw_link"
    fi
}

# ── Разные сети: порт на VPS → обратный SSH-туннель → узел LineProxy на этой машине ──
relay_pids() { pgrep -f "^ssh -N .*-R 127\.0\.0\.1:$RELAY_TUNNEL_PORT:127\.0\.0\.1:" 2>/dev/null || true; }
relay_running() { [ -n "$(relay_pids)" ]; }
relay_stop() {
    if [ -f "$RUN_DIR/relay.pid" ]; then kill "$(cat "$RUN_DIR/relay.pid")" 2>/dev/null || true; fi
    rm -f "$RUN_DIR/relay.pid"
    local pids; pids="$(relay_pids)"
    # shellcheck disable=SC2086
    [ -z "$pids" ] || kill $pids 2>/dev/null || true
}
relay_start() {
    lineproxy_running || { warn "Туннель через VPS не запущен: LineProxy не работает."; return 0; }
    relay_stop
    local host="${RELAY#*@}"
    # Туннель идёт мимо VPN ноутбука (адрес Wi-Fi/кабеля из основной таблицы маршрутов):
    # через VPN рукопожатие SSH и запросы к VPS иногда зависают. Если напрямую VPS
    # недоступен (сеть площадки режет), следующая попытка идёт обычным путём, и так по очереди.
    # На VPS sshd рвёт мёртвые сессии за ~45 с (relay-setup.sh), порт туннеля освобождается сам.
    nohup bash -c 'direct=1
    while true; do
        src=""
        [ "$direct" = 1 ] && src="$(ip -4 route show default table main 2>/dev/null | awk "{for(i=1;i<NF;i++) if(\$i==\"src\"){print \$(i+1); exit}}")"
        t0=$(date +%s)
        echo "$(date "+%F %T") подключение${src:+ напрямую с $src}"
        ssh -N ${src:+-b "$src"} -o BatchMode=yes -o ConnectTimeout=15 -o ExitOnForwardFailure=yes -o ServerAliveInterval=10 -o ServerAliveCountMax=3 -o TCPKeepAlive=yes -R "127.0.0.1:$1:127.0.0.1:$2" "$3"
        [ $(( $(date +%s) - t0 )) -lt 30 ] && direct=$((1 - direct))
        sleep 3
    done' lineops-relay "$RELAY_TUNNEL_PORT" "$LINEPROXY_PORT" "$RELAY" >"$RUN_DIR/relay.log" 2>&1 &
    echo $! >"$RUN_DIR/relay.pid"
    # Проверка снаружи: тот же путь, что у телефона в другой сети (тоже мимо VPN ноутбука)
    local src; src="$(ip -4 route show default table main 2>/dev/null | awk '{for(i=1;i<NF;i++) if($i=="src"){print $(i+1); exit}}')"
    local ok=""
    for _ in $(seq 1 20); do
        curl -fsS -m 5 -o /dev/null ${src:+--interface "$src"} "http://$host:$RELAY_PUBLIC_PORT/lp/health" 2>/dev/null && { ok=1; break; }
        curl -fsS -m 5 -o /dev/null "http://$host:$RELAY_PUBLIC_PORT/lp/health" 2>/dev/null && { ok=1; break; }
        sleep 1
    done
    if [ -n "$ok" ]; then
        say "Из любой сети: $host:$RELAY_PUBLIC_PORT → эта машина"
        node dist-proxy/lineproxy.mjs link --config "$RUN_DIR/lineproxy.json" --host "$host" --port "$RELAY_PUBLIC_PORT"
    else
        warn "VPS $host:$RELAY_PUBLIC_PORT не отвечает. Проверьте вход по ключу и настройку: scripts/lineproxy/relay-setup.sh $RELAY (журнал: $RUN_DIR/relay.log)"
    fi
}

# ── Docker: сайт и сервер смены в контейнерах ────────────────────────────────
COMPOSE=()
compose_detect() {
    if "${DK[@]}" compose version >/dev/null 2>&1; then COMPOSE=("${DK[@]}" compose)
    elif command -v docker-compose >/dev/null 2>&1; then COMPOSE=(docker-compose); [ "${DK[0]}" = sudo ] && COMPOSE=(sudo docker-compose)
    else COMPOSE=(); fi
}

# Без Compose: те же два контейнера, сеть и том, что в docker-compose.yml
plain() {
    case "$1" in
        stop) "${DK[@]}" rm -f lineops_web lineops_api >/dev/null 2>&1 || true ;;
        status) "${DK[@]}" ps -a --filter name=lineops_ ;;
        logs) "${DK[@]}" logs --tail 50 lineops_api; exec "${DK[@]}" logs -f --tail 50 lineops_web ;;
        up)
            [ ${#PROFILES[@]} -eq 0 ] || die "PostgreSQL (--pg) поднимается только через Docker Compose."
            "${DK[@]}" network inspect lineops >/dev/null 2>&1 || "${DK[@]}" network create lineops >/dev/null
            "${DK[@]}" volume inspect lineops_data >/dev/null 2>&1 || "${DK[@]}" volume create lineops_data >/dev/null
            if [ -n "$FORCE_BUILD" ] || ! "${DK[@]}" image inspect lineops-web:latest lineops-api:latest >/dev/null 2>&1; then
                say "Сборка образов Docker lineops-api и lineops-web…"
                "${DK[@]}" build --target api --build-arg LINEOPS_VERSION="$VERSION" -t lineops-api:latest .
                "${DK[@]}" build --target web --build-arg LINEOPS_VERSION="$VERSION" --build-arg LINEOPS_AIRPORTS="$AIRPORTS" -t lineops-web:latest .
            fi
            "${DK[@]}" rm -f lineops_web lineops_api >/dev/null 2>&1 || true
            "${DK[@]}" run -d --name lineops_api --network lineops --network-alias api --restart unless-stopped \
                --read-only --security-opt no-new-privileges:true --memory 256m -v lineops_data:/data \
                -e LINEOPS_OPEN_STAND="${LINEOPS_OPEN_STAND:-0}" -e DATABASE_URL="${DATABASE_URL:-}" \
                -e LINEOPS_ENGINEER_PIN="${LINEOPS_ENGINEER_PIN:-}" -e LINEOPS_DISPATCHER_PASSWORD="${LINEOPS_DISPATCHER_PASSWORD:-}" \
                -e LINEOPS_CHIEF_PASSWORD="${LINEOPS_CHIEF_PASSWORD:-}" -e LINEOPS_DATA_KEY="${LINEOPS_DATA_KEY:-}" \
                -e LINEOPS_TELEGRAM_TOKEN="${LINEOPS_TELEGRAM_TOKEN:-}" -e LINEOPS_TELEGRAM_OWNER="${LINEOPS_TELEGRAM_OWNER:-}" \
                lineops-api:latest >/dev/null
            "${DK[@]}" run -d --name lineops_web --network lineops --restart unless-stopped \
                --read-only --tmpfs /var/cache/nginx --tmpfs /var/run --tmpfs /tmp --security-opt no-new-privileges:true --memory 64m \
                -p "${LINEOPS_BIND:-127.0.0.1}:${PORT}:8080" lineops-web:latest >/dev/null ;;
    esac
}

pick_port() {
    port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") >/dev/null 2>&1; }
    ours() { "${DK[@]}" ps --format '{{.Names}} {{.Ports}}' 2>/dev/null | grep -q "^lineops_web .*:$1->"; }
    if [ -n "${LINEOPS_PORT:-}" ]; then PORT="$LINEOPS_PORT"; return; fi
    PORT=""
    for p in 80 8080 8081 8090; do
        if ! port_busy "$p" || ours "$p"; then PORT="$p"; break; fi
    done
    [ -n "$PORT" ] || die "Порты 80, 8080, 8081, 8090 заняты: задайте LINEOPS_PORT=<порт>."
    [ "$PORT" = 80 ] || warn "Порт 80 занят — сайт будет на $PORT."
}

run_docker() {
    compose_detect
    [ ${#COMPOSE[@]} -gt 0 ] || warn "Docker Compose не найден — запускаю контейнеры напрямую."
    pick_port
    export LINEOPS_PORT="$PORT" LINEOPS_AIRPORTS="$AIRPORTS"
    export DOCKER_BUILDKIT=1 COMPOSE_DOCKER_CLI_BUILD=1
    if [ "$AIRPORTS" != none ]; then
        have=$(ls public/airports/*.json 2>/dev/null | grep -cv -e index.json -e list.json || true)
        if [ "${have:-0}" -gt 0 ]; then say "Каталог аэропортов: уже выкачано $have, недостающие докачаются при сборке."
        else say "Каталог аэропортов выкачивается при сборке (около часа в первый раз; --fast — без него)."; fi
    fi
    local has_images=1
    "${DK[@]}" image inspect lineops-web:latest lineops-api:latest >/dev/null 2>&1 || has_images=0

    if [ ${#COMPOSE[@]} -gt 0 ]; then
        if [ "$has_images" = 1 ] && [ -z "$FORCE_BUILD" ]; then
            say "Запускаю сайт и сервер смены (быстрый старт; для пересборки: ./LineOps.sh start --build)…"
            "${COMPOSE[@]}" "${PROFILES[@]}" up -d
        else
            say "Собираю и запускаю сайт и сервер смены${PROFILES:+ с PostgreSQL}…"
            "${COMPOSE[@]}" "${PROFILES[@]}" build --build-arg LINEOPS_VERSION="$VERSION"
            "${COMPOSE[@]}" "${PROFILES[@]}" up -d
        fi
    else
        plain up
    fi
    BASE="http://localhost:${PORT}"; [ "$PORT" = 80 ] && BASE="http://localhost"
    URL="$BASE/lineops/"
    wait_http "$URL" 90 || { warn "Сайт не ответил за полторы минуты: ./LineOps.sh logs"; return 1; }
    # Сервер смены стартует параллельно сайту: даём ему до 30 секунд
    if wait_http "$BASE/lineops/api/health" 30; then API="сервер смены отвечает"
    else API="сервер смены не ответил (./LineOps.sh logs) — сайт работает без него"; fi
    return 0
}

pick_node_port() {
    port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") >/dev/null 2>&1; }
    if [ -n "${LINEOPS_PORT:-}" ]; then PORT="$LINEOPS_PORT"; return; fi
    PORT=""
    for p in 8080 8081 8090 3000 5173; do
        if ! port_busy "$p"; then PORT="$p"; break; fi
    done
    [ -n "$PORT" ] || die "Порты 8080, 8081, 8090 заняты: задайте LINEOPS_PORT=<порт>."
}

# ── Node.js: то же без Docker ────────────────────────────────────────────────
# Запущен ли процесс из этой папки: чужие серверы и сайты на машине не трогаем
pid_is_ours() {
    local cwd
    cwd="$(readlink "/proc/$1/cwd" 2>/dev/null || lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')"
    [ "$cwd" = "$PWD" ]
}
# Go-бинарник могли запустить как .lineops-run/..., ./... или абсолютным путём;
# pid_is_ours отсекает такие же серверы из соседних worktree.
go_server_pids() {
    pgrep -f '^([^ ]*/)?\.lineops-run/bin/lineops-server( |$)' 2>/dev/null || true
}
# Останавливает сервер и сайт, включая оставшиеся от прошлых запусков: иначе новый сервер
# не займёт порт 8787, а на экране останется старый код
node_stop() {
    local p pids=()
    for pf in "$RUN_DIR/server.pid" "$RUN_DIR/web.pid"; do
        if [ -f "$pf" ]; then
            local val; val="$(cat "$pf" 2>/dev/null || true)"
            [ -n "$val" ] && pids+=("$val")
            rm -f "$pf"
        fi
    done
    # Go-сервер и оставшиеся от миграции Node-процессы: чужие папки не трогаем
    for p in $(go_server_pids) $(pgrep -f '^[^ ]*node [^ ]*server/index\.mjs' 2>/dev/null) $(pgrep -f '^[^ ]*node [^ ]*vite(\.js)? preview' 2>/dev/null); do
        if kill -0 "$p" 2>/dev/null; then
            if [[ "$OS" =~ MINGW|MSYS ]] || pid_is_ours "$p"; then pids+=("$p"); fi
        fi
    done
    if [[ "$OS" =~ MINGW|MSYS ]]; then
        MSYS2_ARG_CONV_EXCL="*" taskkill /fi "WINDOWTITLE eq LineOps server*" /t /f >/dev/null 2>&1 || true
        MSYS2_ARG_CONV_EXCL="*" taskkill /fi "WINDOWTITLE eq LineOps web*" /t /f >/dev/null 2>&1 || true
        for p in $(netstat -ano -p tcp 2>/dev/null | awk '$4 == "LISTENING" && ($2 ~ /:8787$/ || $2 ~ /:8080$/ || $2 ~ /:8081$/ || $2 ~ /:8090$/) {print $5}'); do
            [ -n "$p" ] && [ "$p" != "0" ] && MSYS2_ARG_CONV_EXCL="*" taskkill /f /pid "$p" >/dev/null 2>&1 || true
        done
    fi
    rm -f "$RUN_DIR/server.pid" "$RUN_DIR/web.pid" "$RUN_DIR/server.port" "$RUN_DIR/web.port"
    if [ ${#pids[@]} -gt 0 ]; then
        local uniq_pids=($(printf "%s\n" "${pids[@]}" | sort -u))
        kill "${uniq_pids[@]}" 2>/dev/null || true
        for (( i=1; i<=15; i++ )); do
            local any_alive=0
            for p in "${uniq_pids[@]}"; do
                if kill -0 "$p" 2>/dev/null; then any_alive=1; break; fi
            done
            [ "$any_alive" -eq 0 ] && break
            sleep 0.2
        done
        for p in "${uniq_pids[@]}"; do
            if kill -0 "$p" 2>/dev/null; then kill -9 "$p" 2>/dev/null || true; fi
        done
    fi
    local i; for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
        (exec 3<>/dev/tcp/127.0.0.1/8787) >/dev/null 2>&1 || return 0
        sleep 0.1
    done
    warn "Порт 8787 всё ещё занят: сервер смены может не запуститься."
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

run_node() {
    node_stop
    pick_node_port
    URL="http://localhost:${PORT}/"
    command -v go >/dev/null 2>&1 || die "Для сервера смены нужен Go 1.26+ (engine-go). Установите Go и запустите снова."
    say "Node.js $(node -v), Go $(go version | awk '{print $3}'): проверка зависимостей и запуск…"
    [ -d node_modules ] || npm ci --no-audit --no-fund

    local need_build=0
    [ ! -f dist/index.html ] && need_build=1
    [ -n "$FORCE_BUILD" ] && need_build=1

    if [ "$need_build" = 1 ]; then
        say "Сборка веб-клиента…"
        npm run build || die "Ошибка при сборке веб-клиента (npm run build)."
    else
        say "Использую готовую сборку dist/ (для пересборки: ./LineOps.sh start --build)"
    fi

    sync_apk

    if [ -n "$BUILD_OFFLINE" ]; then
        say "Сборка офлайн-файла LineOps.html…"
        npm run build:offline >/dev/null && cp dist-offline/LineOps.html dist/LineOps.html || warn "Офлайн-файл не собран: сайт и сервер это не затрагивает."
    fi

    mkdir -p "$RUN_DIR" "$RUN_DIR/bin"
    echo "$PORT" >"$RUN_DIR/web.port"
    echo "8787" >"$RUN_DIR/server.port"
    # Сервер слушает 8787: на этот адрес vite preview проксирует /api и /ws.
    # Go-бинарник запускается напрямую: в pid-файле настоящий номер процесса, и stop его останавливает.
    local srv_bin="$RUN_DIR/bin/lineops-server"
    local srv_bin_abs="$PWD/$srv_bin"
    say "Сборка сервера смены на Go…"
    ( cd engine-go && go build -o "$srv_bin_abs" ./cmd/lineops-server ) \
        || die "Ошибка при сборке сервера смены (engine-go/cmd/lineops-server)."
    local srv_db="${DATABASE_URL:-}"
    if [[ "$srv_db" == *"@db:"* ]] || [[ "$srv_db" == *"@db/"* ]]; then
        if nc -z 127.0.0.1 5432 2>/dev/null; then
            srv_db="${srv_db//@db:/@127.0.0.1:}"
        else
            srv_db=""
            warn "PostgreSQL на 'db' доступен только внутри Docker Compose. Сервер смены запущен с SQLite."
        fi
    fi
    ( export DATABASE_URL="$srv_db" LINEOPS_PORT=8787 LINEOPS_OPEN_STAND="${LINEOPS_OPEN_STAND:-0}" \
        LINEOPS_ENGINEER_PIN="${LINEOPS_ENGINEER_PIN:-demo}" LINEOPS_DISPATCHER_PASSWORD="${LINEOPS_DISPATCHER_PASSWORD:-}" \
        LINEOPS_CHIEF_PASSWORD="${LINEOPS_CHIEF_PASSWORD:-}" LINEOPS_DATA_KEY="${LINEOPS_DATA_KEY:-}"; \
        setsid nohup "$srv_bin" >>"$RUN_DIR/server.log" 2>&1 & )
    sleep 0.5
    # Только процессы из этой папки: иначе stop одного worktree убил бы сервер соседнего
    local pid_srv="" pid_web="" p
    for p in $(go_server_pids); do pid_is_ours "$p" && pid_srv="$p"; done
    [ -n "$pid_srv" ] && echo "$pid_srv" >"$RUN_DIR/server.pid"
    # Все адреса: телефоны инженеров в той же сети открывают сайт по адресу ноутбука
    ( setsid nohup node node_modules/vite/bin/vite.js preview --host 0.0.0.0 --port "$PORT" --strictPort >>"$RUN_DIR/web.log" 2>&1 & )
    sleep 0.5
    for p in $(pgrep -f "node node_modules/vite/bin/vite\.js preview" 2>/dev/null); do pid_is_ours "$p" && pid_web="$p"; done
    [ -n "$pid_web" ] && echo "$pid_web" >"$RUN_DIR/web.pid"
    wait_http "$URL" || { warn "Сайт не ответил: см. $RUN_DIR/web.log"; return 1; }
    if wait_http "${URL}api/health" 30; then API="сервер смены отвечает"
    else API="сервер смены не ответил (см. $RUN_DIR/server.log) — сайт работает без него"; fi
    return 0
}

# ── Команды ──────────────────────────────────────────────────────────────────
stop_all() {
    relay_stop
    lineproxy_stop
    stt_stop
    if docker_ready; then
        compose_detect
        if [ ${#COMPOSE[@]} -gt 0 ]; then "${COMPOSE[@]}" --profile db down >/dev/null 2>&1 || true; else plain stop; fi
    fi
    node_stop
    rm -f "$RUN_DIR/qr.txt" "$RUN_DIR/lineproxy_qr.txt" "$RUN_DIR/lineproxy_link.txt"
    say "Остановлено."
}

status_all() {
    if docker_ready; then
        compose_detect
        if [ ${#COMPOSE[@]} -gt 0 ]; then "${COMPOSE[@]}" --profile db ps; else plain status; fi
    fi
    local go_pid="" p
    [ -f "$RUN_DIR/server.pid" ] && go_pid="$(cat "$RUN_DIR/server.pid" 2>/dev/null || true)"
    if [ -z "$go_pid" ] || ! kill -0 "$go_pid" 2>/dev/null; then
        go_pid=""
        for p in $(go_server_pids); do pid_is_ours "$p" && go_pid="$p"; done
    fi
    if [ -n "$go_pid" ]; then say "Go-сервер смены: работает (pid $go_pid, порт 8787, журнал — $RUN_DIR/server.log)"
    elif [ -f "$RUN_DIR/server.pid" ]; then say "Go-сервер смены: не запущен (устаревший pid-файл)"
    fi
    if [ -f "$RUN_DIR/web.pid" ] && kill -0 "$(cat "$RUN_DIR/web.pid")" 2>/dev/null; then
        say "Сайт (vite preview): работает (журнал — $RUN_DIR/web.log)"
    fi
    if stt_running; then say "Голос копилота: Whisper на 127.0.0.1:$STT_PORT"; else say "Голос копилота: через браузер (Whisper не запущен)"; fi
    if lineproxy_running; then say "LineProxy туннель: работает на порту $LINEPROXY_PORT"; else say "LineProxy туннель: выключен"; fi
    if relay_running; then say "Туннель через VPS: работает"; fi
}

logs_all() {
    if docker_ready; then
        compose_detect
        if [ ${#COMPOSE[@]} -gt 0 ]; then exec "${COMPOSE[@]}" --profile db logs -f --tail 100; else plain logs; fi
    fi
    exec tail -n 100 -f "$RUN_DIR"/*.log
}

open_offline() {
    for f in LineOps.html dist-offline/LineOps.html dist/LineOps.html; do
        if [ -f "$f" ]; then say "Открываю офлайн-версию $f — без установки и без интернета."; open_url "file://$PWD/$f"; return 0; fi
    done
    warn "Офлайн-файла рядом нет. Скачайте: ${DEMO}LineOps.html — и откройте двойным кликом."
    open_url "$DEMO"
}

start_all() {
    API=""; URL=""
    if [ -z "$NODE_ONLY" ] && ensure_docker && run_docker; then MODE="Docker"
    elif ensure_node && run_node; then MODE="Go"
    else
        warn "Без Docker нужны Node.js 22.13+ (сайт) и Go 1.26+ (сервер смены)."
        open_offline; exit 0
    fi
    [ -n "$STT" ] && stt_start
    [ -n "$LINEPRX" ] && lineproxy_start
    [ -n "$RELAY" ] && relay_start
    say "Готово ($MODE): $URL"
    say "  $API"
    say "  приложение инженера: ${URL}#/engineer"
    say "  раздача APK: ${URL}LineOps.apk"
    if stt_running; then say "  голос копилота: на этой машине (Whisper), без интернета"
    else say "  голос копилота: через браузер (без интернета — ./LineOps.sh start --stt)"; fi
    if lineproxy_running; then say "  LineProxy туннель: активен на порту $LINEPROXY_PORT"; fi
    say "  остановить: ./LineOps.sh stop   состояние: ./LineOps.sh status   проверка: ./LineOps.sh test   журналы: ./LineOps.sh logs"
    
    open_url "$URL"
}

check_all() {
    local wp; wp="$(cat "$RUN_DIR/web.port" 2>/dev/null || echo "${PORT:-8080}")"
    local sp; sp="$(cat "$RUN_DIR/server.port" 2>/dev/null || echo "8787")"
    node scripts/check-health.mjs --port "$wp" --api-port "$sp"
}

# ── Меню: действие и переключатели, включаются в любом сочетании ─────────────
MENU_CONF="$RUN_DIR/menu.conf"

menu_load() {   # прошлый выбор; параметры командной строки сюда не попадают
    [ -f "$MENU_CONF" ] || return 0
    local k v
    while IFS='=' read -r k v; do
        case "$k" in
            STT|LINEPRX|PG|NODE_ONLY|USE_RELAY|FORCE_BUILD) [[ "$v" =~ ^1?$ ]] && printf -v "$k" '%s' "$v" ;;
            AIRPORTS) [[ "$v" =~ ^(all|cached|none)$ ]] && AIRPORTS="$v" ;;
            RELAY_ADDR) [[ "$v" =~ ^[A-Za-z0-9._@:-]*$ ]] && RELAY_ADDR="${RELAY_ADDR:-$v}" ;;
        esac
    done < "$MENU_CONF"
    return 0
}

menu_save() {
    mkdir -p "$RUN_DIR"
    printf 'STT=%s\nLINEPRX=%s\nPG=%s\nNODE_ONLY=%s\nUSE_RELAY=%s\nRELAY_ADDR=%s\nAIRPORTS=%s\nFORCE_BUILD=%s\n' \
        "$STT" "$LINEPRX" "$PG" "$NODE_ONLY" "$USE_RELAY" "$RELAY_ADDR" "$AIRPORTS" "$FORCE_BUILD" > "$MENU_CONF"
}

draw_logo() {
    if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
        printf "%b\033[K\n" '  \x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m        \x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m   \x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;255;255;255m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m    \x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m  \x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m    \x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m'
        printf "%b\033[K\n" '  \x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m           \x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m   \x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m  \x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m\x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;220;223;227m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m         \x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m   \x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m\x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m   \x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m\x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;49;158;223m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m        '
        printf "%b\033[K\n" '  \x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m           \x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m   \x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m \x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;185;191;200m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m   \x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m   \x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m    \x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;42;127;199m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m  '
        printf "%b\033[K\n" '  \x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m           \x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m   \x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;150;159;172m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m         \x1b[38;2;35;96;174m█\x1b[0m\x1b[38;2;35;96;174m█\x1b[0m\x1b[38;2;35;96;174m█\x1b[0m\x1b[38;2;35;96;174m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m   \x1b[38;2;35;96;174m█\x1b[0m\x1b[38;2;35;96;174m█\x1b[0m\x1b[38;2;35;96;174m█\x1b[0m\x1b[38;2;35;96;174m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m\x1b[38;2;35;96;174m█\x1b[0m\x1b[38;2;35;96;174m█\x1b[0m\x1b[38;2;35;96;174m█\x1b[0m\x1b[38;2;35;96;174m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m                \x1b[38;2;35;96;174m█\x1b[0m\x1b[38;2;35;96;174m█\x1b[0m\x1b[38;2;35;96;174m█\x1b[0m\x1b[38;2;35;96;174m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m'
        printf "%b\033[K\n" '  \x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m   \x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;115;128;145m█\x1b[0m\x1b[38;2;200;220;240m▌\x1b[0m    \x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m  \x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m        \x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;28;65;150m█\x1b[0m\x1b[38;2;56;189;248m▌\x1b[0m  '
        printf "%b\033[K\n" '   \x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m \x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m \x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m    \x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m \x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m\x1b[38;2;35;42;55m▀\x1b[0m      \x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m   \x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m         \x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m\x1b[38;2;8;20;50m▀\x1b[0m   '
    else
        printf "  === LINEOPS ===\033[K\n"
    fi
}


draw_credits() {
    local c_rst="\033[0m"
    local c_blue="\033[38;2;76;141;255m"      # #4c8dff

    printf "  %b──[ made by Фастовец Дмитрий ]───────────────────────────────────────────────────────────────────%b\033[K\n" "$c_blue" "$c_rst"
}

draw_compact_logo() {
    printf "  \033[1;38;2;255;255;255m█   █ █▄  █ █▀▀ \033[38;2;56;189;248m█▀█ █▀█ █▀▀\033[0m\033[K\n"
    printf "  \033[1;38;2;185;191;200m█▄▄ █ █ ▀▄█ █▄▄ \033[38;2;42;127;199m█▄█ █▀▀ ▄▄█\033[0m  \033[38;2;76;141;255m──[ made by Фастовец Дмитрий ]─────────────────────────────────\033[0m\033[K\n"
}

is_service_running() {
    if [ -f "$RUN_DIR/web.pid" ] && kill -0 "$(cat "$RUN_DIR/web.pid" 2>/dev/null)" 2>/dev/null; then
        return 0
    fi
    if docker_ready 2>/dev/null; then
        compose_detect 2>/dev/null
        if [ ${#COMPOSE[@]} -gt 0 ]; then
            if "${COMPOSE[@]}" --profile db ps -q 2>/dev/null | grep -q .; then
                return 0
            fi
        fi
    fi
    return 1
}

kill_process_tree() {
    local pid=$1
    [ -z "$pid" ] && return 0
    local cpid
    for cpid in $(pgrep -P "$pid" 2>/dev/null); do
        kill_process_tree "$cpid"
    done
    kill -TERM "$pid" 2>/dev/null || true
    kill -9 "$pid" 2>/dev/null || true
}

menu() {
    USE_RELAY=""; RELAY_ADDR="$RELAY"; [ -n "$RELAY" ] && USE_RELAY=1
    menu_load
    [ -z "$RELAY_ADDR" ] && USE_RELAY=""

    local sel=0
    local total=13
    local airports_label key rest
    local build_pid=""
    local build_log="$RUN_DIR/build.log"
    mkdir -p "$RUN_DIR"
    [ -f "$build_log" ] || echo "[LineOps] Готов к запуску." > "$build_log"

    local need_redraw=1
    local last_state=""
    local last_log_stat=""
    local cur_state=""
    local cur_log_stat=""
    local log_offset=0
    local all_log_lines=("[LineOps] Готов к запуску.")

    local term_lines term_cols max_logs
    term_lines=$(tput lines 2>/dev/null || echo 35)
    term_cols=$(tput cols 2>/dev/null || echo 105)

    # Вход в альтернативный экран, скрытие курсора, включение мыши SGR для плавного скролла
    if [ -t 0 ]; then
        printf "\033[?1049h\033[?7l\033[?25l\033[?1000h\033[?1006h\033[?2004l\033[2J\033[H"
        cleanup_tui() {
            if [ -n "$build_pid" ] && kill -0 "$build_pid" 2>/dev/null; then
                kill_process_tree "$build_pid"
            fi
            printf "\033[?7h\033[?25h\033[?1049l\033[?1000l\033[?1006l\033[?2004l"
        }
        trap cleanup_tui EXIT INT TERM
        trap 'need_redraw=1; term_lines=$(tput lines 2>/dev/null || echo 35); term_cols=$(tput cols 2>/dev/null || echo 105)' WINCH
    fi

    while true; do
        # Обновление состояния сборки/сервиса
        local srv_running=0
        is_service_running && srv_running=1

        if [ -n "$build_pid" ]; then
            if ! kill -0 "$build_pid" 2>/dev/null; then
                wait "$build_pid" 2>/dev/null || true
                build_pid=""
                is_service_running && srv_running=1
                need_redraw=1
            fi
        fi

        # Проверка и кэширование QR-кода LineProxy (только когда LineProxy запущен)
        if lineproxy_running && [ ! -f "$RUN_DIR/lineproxy_qr.txt" ]; then
            local lp_cfg="$RUN_DIR/lineproxy.json"
            if [ -f "$lp_cfg" ]; then
                node dist-proxy/lineproxy.mjs link --raw --config "$lp_cfg" > "$RUN_DIR/lineproxy_link.txt" 2>/dev/null || true
                node dist-proxy/lineproxy.mjs link --config "$lp_cfg" 2>/dev/null | grep -E '[█▀▄]' > "$RUN_DIR/lineproxy_qr.txt" 2>/dev/null || true
                need_redraw=1
            fi
        fi

        # Проверка изменений в журнале по mtime и размеру (без постоянного вызова tail)
        cur_log_stat=""
        if [ -f "$build_log" ]; then
            cur_log_stat="$(stat -c "%Y:%s" "$build_log" 2>/dev/null || true)"
        fi
        if [ "$cur_log_stat" != "$last_log_stat" ]; then
            last_log_stat="$cur_log_stat"
            if [ -f "$build_log" ]; then
                mapfile -t all_log_lines < <(grep -v -E '[█▀▄]|Отсканируйте QR-код' "$build_log" 2>/dev/null || cat "$build_log" 2>/dev/null)
            else
                all_log_lines=()
            fi
            [ ${#all_log_lines[@]} -eq 0 ] && all_log_lines=("[LineOps] Готов к запуску.")
            need_redraw=1
        fi

        case "$AIRPORTS" in cached) airports_label="из public/airports (без сети)" ;; none) airports_label="без каталога (быстрая сборка)" ;; *) airports_label="полный (скачивается)" ;; esac

        cur_state="${sel}:${srv_running}:${build_pid}:${AIRPORTS}:${FORCE_BUILD}:${LINEPRX}:${USE_RELAY}:${STT}:${PG}:${NODE_ONLY}:${log_offset}"
        if [ "$cur_state" != "$last_state" ]; then
            need_redraw=1
            last_state="$cur_state"
        fi

        # Перерисовка ТОЛЬКО при необходимости (0% CPU и 0 flicker в покое)
        if [ "$need_redraw" -eq 1 ]; then
            need_redraw=0

            # Синхронизированный вывод: курсор в 1,1
            printf "\033[?2026h\033[H"

            # 1. Шапка (адаптируется под высоту окна терминала, логотип виден ВСЕГДА)
            local header_lines=2
            if [ "$term_lines" -lt 28 ]; then
                draw_compact_logo
                header_lines=2
            else
                draw_logo
                draw_credits
                header_lines=7
            fi

            # 2. Подготовка строк левой колонки (Действия + Параметры)
            local lines_left=()

            format_action() {
                local idx=$1; local num=$2; local label=$3; local hint=$4; local num_col=$5
                local pointer="  "
                local text_col="\033[38;2;163;175;189m"
                local nc="${num_col:-\033[38;2;138;180;255m}"

                if [ "$sel" -eq "$idx" ]; then
                    pointer="\033[1;38;2;76;141;255m▶ \033[0m"
                    text_col="\033[1;38;2;245;247;250m"
                fi

                if [ -n "$hint" ]; then
                    printf "  %b%b%s\033[0m %b%-25s %b\033[0m" "$pointer" "$nc" "$num" "$text_col" "$label" "$hint"
                else
                    printf "  %b%b%s\033[0m %b%s\033[0m" "$pointer" "$nc" "$num" "$text_col" "$label"
                fi
            }

            format_toggle() {
                local idx=$1; local label=$2; local state=$3
                local pointer="  "
                local text_col="\033[38;2;163;175;189m"
                local chk

                if [ "$sel" -eq "$idx" ]; then
                    pointer="\033[1;38;2;76;141;255m▶ \033[0m"
                    text_col="\033[1;38;2;245;247;250m"
                fi

                if [ -n "$state" ]; then
                    chk="\033[1;38;2;52;199;123m[✓]\033[0m"
                else
                    chk="\033[38;2;111;124;140m[ ]\033[0m"
                fi

                printf "  %b%b %b%s\033[0m" "$pointer" "$chk" "$text_col" "$label"
            }

            format_cycle() {
                local idx=$1; local label=$2; local val=$3
                local pointer="  "
                local text_col="\033[38;2;163;175;189m"
                local chk="\033[38;2;138;180;255m[▾]\033[0m"

                if [ "$sel" -eq "$idx" ]; then
                    pointer="\033[1;38;2;76;141;255m▶ \033[0m"
                    text_col="\033[1;38;2;245;247;250m"
                fi

                printf "  %b%b %b%s \033[38;2;138;180;255m%s\033[0m" "$pointer" "$chk" "$text_col" "$label" "$val"
            }

            lines_left+=( "$(printf "  \033[1;38;2;231;237;244mДЕЙСТВИЯ:\033[0m")" )
            if [ -n "$build_pid" ]; then
                lines_left+=( "$(format_action 0 "1" "Отменить запуск / сборку" "\033[1;38;2;240;164;49m[СБОРКА...]\033[0m" "\033[1;38;2;242;96;92m")" )
            elif [ "$srv_running" -eq 1 ]; then
                lines_left+=( "$(format_action 0 "1" "Остановить стенд LineOps" "\033[1;38;2;52;199;123m[:8080 OK]\033[0m" "\033[1;38;2;242;96;92m")" )
            else
                lines_left+=( "$(format_action 0 "1" "Запустить стенд LineOps" "\033[38;2;111;124;140m(Enter)\033[0m" "\033[1;38;2;76;141;255m")" )
            fi
            lines_left+=( "$(format_action 1 "2" "Остановить все сервисы" "" "\033[38;2;138;180;255m")" )
            lines_left+=( "$(format_action 2 "3" "Состояние сервисов (status)" "" "\033[38;2;138;180;255m")" )
            lines_left+=( "$(format_action 3 "4" "Журналы контейнеров (logs)" "" "\033[38;2;138;180;255m")" )
            lines_left+=( "$(format_action 4 "5" "Проверка здоровья (test/check)" "" "\033[38;2;138;180;255m")" )
            lines_left+=( "$(format_action 5 "6" "Открыть офлайн-версию" "" "\033[38;2;138;180;255m")" )
            lines_left+=( "" )
            lines_left+=( "$(printf "  \033[1;38;2;231;237;244mПАРАМЕТРЫ ЗАПУСКА:\033[0m")" )
            lines_left+=( "$(format_toggle 6 "LineProxy — QR-туннель" "$LINEPRX")" )
            lines_left+=( "$(format_toggle 7 "Через VPS — мобильные извне" "$USE_RELAY")" )
            lines_left+=( "$(format_toggle 8 "Голос без интернета (Whisper)" "$STT")" )
            lines_left+=( "$(format_toggle 9 "PostgreSQL вместо SQLite" "$PG")" )
            lines_left+=( "$(format_toggle 10 "Без Docker: Go-сервер + vite" "$NODE_ONLY")" )
            lines_left+=( "$(format_cycle 11 "Каталог:" "$airports_label")" )
            lines_left+=( "$(format_toggle 12 "Принудительная пересборка (--build)" "$FORCE_BUILD")" )

            # 3. Подготовка строк правой колонки (QR-код узла LineProxy при активности)
            local lines_right=()
            if lineproxy_running && [ -f "$RUN_DIR/lineproxy_qr.txt" ]; then
                local qline
                while IFS= read -r qline; do
                    lines_right+=( "$qline" )
                done < "$RUN_DIR/lineproxy_qr.txt"
            fi

            # 4. Двухколоночный вывод (Лево: Действия/Параметры, Право: QR-код)
            local total_mid_rows=${#lines_left[@]}
            [ ${#lines_right[@]} -gt "$total_mid_rows" ] && total_mid_rows=${#lines_right[@]}

            # Строгий расчет геометрии: сумма строк ВСЕГДА строго равна term_lines (0 скролла и 0 дерганий)
            local avail_mid_and_log=$(( term_lines - header_lines - 3 ))
            [ "$avail_mid_and_log" -lt 10 ] && avail_mid_and_log=10

            max_logs=$(( avail_mid_and_log - total_mid_rows ))
            if [ "$max_logs" -lt 2 ]; then
                max_logs=2
                total_mid_rows=$(( avail_mid_and_log - max_logs ))
                [ "$total_mid_rows" -lt 8 ] && total_mid_rows=8
            fi

            local r
            for ((r=0; r<total_mid_rows; r++)); do
                local ll="${lines_left[r]:-}"
                local rr="${lines_right[r]:-}"
                if [ "$term_cols" -ge 96 ]; then
                    if [ -n "$rr" ]; then
                        printf "\033[2K%b\033[50G%b\033[K\n" "$ll" "$rr"
                    else
                        printf "\033[2K%b\033[K\n" "$ll"
                    fi
                else
                    printf "\033[2K%b\033[K\n" "$ll"
                fi
            done

            # 5. Нижняя панель: Журнал джоб со скроллом (с пустой строкой-отступом сверху)
            printf "\033[2K\n"

            local total_log_lines=${#all_log_lines[@]}

            # Коррекция смещения скролла
            local max_scroll=$(( total_log_lines - max_logs ))
            [ "$max_scroll" -lt 0 ] && max_scroll=0
            [ "$log_offset" -gt "$max_scroll" ] && log_offset=$max_scroll
            [ "$log_offset" -lt 0 ] && log_offset=0

            local start_idx=$(( total_log_lines - max_logs - log_offset ))
            [ "$start_idx" -lt 0 ] && start_idx=0
            local log_slice=("${all_log_lines[@]:start_idx:max_logs}")

            local scroll_info=""
            if [ "$log_offset" -gt 0 ]; then
                scroll_info="\033[1;38;2;240;164;49m[СКРОЛЛ: -${log_offset}]\033[0m \033[38;2;111;124;140m(PgUp/PgDn/Колесо | End: live)\033[0m"
            else
                scroll_info="\033[1;38;2;52;199;123m[LIVE]\033[0m \033[38;2;111;124;140m(PgUp/PgDn/Колесо мыши)\033[0m"
            fi

            printf "\033[2K  \033[38;2;76;141;255m──[ ЖУРНАЛ / ДЖОБЫ ]──\033[0m %b\033[K\n" "$scroll_info"
            local li
            local max_w=$(( term_cols - 4 ))
            [ "$max_w" -lt 10 ] && max_w=10
            for ((li=0; li<max_logs; li++)); do
                local raw_l="${log_slice[li]:-}"
                local clean_l="${raw_l//$'\r'/}"
                clean_l="${clean_l//$'\t'/  }"
                clean_l="${clean_l:0:max_w}"
                printf "\033[2K  \033[38;2;163;175;189m%s\033[0m\033[K\n" "$clean_l"
            done
            # Последняя строка экрана БЕЗ trailing newline: предотвращает паразитный скролл терминала
            printf "\033[2K  \033[38;2;111;124;140m[↑/↓] Навигация   [Пробел] Флажок   [Enter] Выбор   [Скролл мыши/PgUp/PgDn/[]] Журнал   [q] Выход\033[0m\033[K\033[J\033[?2026l"
        fi

        # Неблокирующее чтение клавиш (таймаут 0.15с)
        key=""
        read_code=0
        IFS= read -rsn1 -t 0.15 key 2>/dev/null || read_code=$?

        if [ "$read_code" -ne 0 ]; then
            # Таймаут: если ничего не изменилось, продолжаем без перерисовки
            continue
        fi

        need_redraw=1

        if [ -z "$key" ] || [[ "$key" == $'\n' ]] || [[ "$key" == $'\r' ]]; then
            key="ENTER"
        elif [[ "$key" == $'\x1b' ]]; then
            rest=""
            while IFS= read -rsn1 -t 0.005 c 2>/dev/null; do
                rest+="$c"
                [[ "$c" =~ [A-Za-z~@] ]] && break
            done
            case "$rest" in
                '[A'|'OA') key="UP" ;;
                '[B'|'OB') key="DOWN" ;;
                '[C'|'OC') key="RIGHT" ;;
                '[D'|'OD') key="LEFT" ;;
                '[5~') key="PGUP" ;;
                '[6~') key="PGDN" ;;
                '[H'|'[1~'|'OH') key="HOME" ;;
                '[F'|'[4~'|'OF') key="END" ;;
                '['*'<64;'*|'['*'64;'*) key="WHEEL_UP" ;;
                '['*'<65;'*|'['*'65;'*) key="WHEEL_DOWN" ;;
                '')   key="ESC" ;;
                *)    key="IGNORE" ;;
            esac
        fi

        handle_action_primary() {
            if [ -n "$build_pid" ]; then
                # Отмена активной сборки
                kill_process_tree "$build_pid"
                build_pid=""
                echo "[LineOps] Сборка отменена пользователем." >> "$build_log"
                ( stop_all >/dev/null 2>&1 ) &
            elif [ "$srv_running" -eq 1 ]; then
                # Остановка работающего стенда
                echo "[LineOps] Остановка сервисов стенда..." >> "$build_log"
                ( stop_all >> "$build_log" 2>&1 ) &
            else
                # Запуск стенда в фоне с выводом в лог
                echo "[LineOps] Запуск стенда..." > "$build_log"
                # Применение настроек перед запуском
                export LINEOPS_AIRPORTS="$AIRPORTS"
                if [ -n "$PG" ]; then
                    PROFILES+=(--profile db)
                    export DATABASE_URL="${DATABASE_URL:-postgres://lineops:${POSTGRES_PASSWORD:-lineops_secret}@db:5432/lineops}"
                fi
                ( start_all >> "$build_log" 2>&1 ) &
                build_pid=$!
            fi
            log_offset=0
            need_redraw=1
        }

        case "$key" in
            UP|k|K)
                sel=$(( (sel - 1 + total) % total ))
                ;;
            DOWN|j|J)
                sel=$(( (sel + 1) % total ))
                ;;
            WHEEL_UP|PGUP|u|U|'[')
                log_offset=$(( log_offset + 3 ))
                ;;
            WHEEL_DOWN|PGDN|d|D|']')
                log_offset=$(( log_offset - 3 ))
                [ "$log_offset" -lt 0 ] && log_offset=0
                ;;
            HOME)
                log_offset=9999
                ;;
            END)
                log_offset=0
                ;;
            " ")
                case "$sel" in
                    0) handle_action_primary ;;
                    1) echo "[LineOps] Остановка всех служб..." >> "$build_log"
                       [ -n "$build_pid" ] && kill_process_tree "$build_pid"
                       build_pid=""
                       ( stop_all >> "$build_log" 2>&1 ) & ;;
                    2) echo "[LineOps] Запрос статуса служб..." >> "$build_log"
                       ( status_all >> "$build_log" 2>&1 ) & ;;
                    3) echo "[LineOps] Журналы сервисов:" >> "$build_log"
                       if docker_ready 2>/dev/null && [ ${#COMPOSE[@]} -gt 0 ]; then
                           ( "${COMPOSE[@]}" logs --tail 30 2>&1 >> "$build_log" ) &
                       else
                           ( tail -n 30 "$RUN_DIR"/*.log 2>/dev/null >> "$build_log" ) &
                       fi
                       log_offset=0 ;;
                    4) echo "[LineOps] Запуск проверки здоровья..." >> "$build_log"
                       ( check_all >> "$build_log" 2>&1 ) &
                       log_offset=0 ;;
                    5) ( open_offline >/dev/null 2>&1 ) & ;;
                    6) toggle LINEPRX ;;
                    7) toggle USE_RELAY
                       if [ -n "$USE_RELAY" ] && [ -z "$RELAY_ADDR" ]; then
                            printf "\033[?25h"
                            read -r -p "  Адрес VPS (user@host): " RELAY_ADDR || RELAY_ADDR=""
                            [[ "$RELAY_ADDR" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9._:-]+$ ]] || { warn "Нужен адрес вида root@203.0.113.5"; RELAY_ADDR=""; USE_RELAY=""; }
                            printf "\033[?25l"
                       fi ;;
                    8) toggle STT ;;
                    9) toggle PG ;;
                    10) toggle NODE_ONLY ;;
                    11) case "$AIRPORTS" in all) AIRPORTS=cached ;; cached) AIRPORTS=none ;; *) AIRPORTS=all ;; esac ;;
                    12) toggle FORCE_BUILD ;;
                esac
                menu_save
                ;;
            ENTER)
                case "$sel" in
                    0) handle_action_primary ;;
                    1) echo "[LineOps] Остановка всех служб..." >> "$build_log"
                       [ -n "$build_pid" ] && kill_process_tree "$build_pid"
                       build_pid=""
                       ( stop_all >> "$build_log" 2>&1 ) & ;;
                    2) echo "[LineOps] Запрос статуса служб..." >> "$build_log"
                       ( status_all >> "$build_log" 2>&1 ) & ;;
                    3) echo "[LineOps] Журналы сервисов:" >> "$build_log"
                       if docker_ready 2>/dev/null && [ ${#COMPOSE[@]} -gt 0 ]; then
                           ( "${COMPOSE[@]}" logs --tail 30 2>&1 >> "$build_log" ) &
                       else
                           ( tail -n 30 "$RUN_DIR"/*.log 2>/dev/null >> "$build_log" ) &
                       fi
                       log_offset=0 ;;
                    4) echo "[LineOps] Запуск проверки здоровья..." >> "$build_log"
                       ( check_all >> "$build_log" 2>&1 ) &
                       log_offset=0 ;;
                    5) ( open_offline >/dev/null 2>&1 ) & ;;
                    6) toggle LINEPRX ;;
                    7) toggle USE_RELAY
                       if [ -n "$USE_RELAY" ] && [ -z "$RELAY_ADDR" ]; then
                            printf "\033[?25h"
                            read -r -p "  Адрес VPS (user@host): " RELAY_ADDR || RELAY_ADDR=""
                            [[ "$RELAY_ADDR" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9._:-]+$ ]] || { warn "Нужен адрес вида root@203.0.113.5"; RELAY_ADDR=""; USE_RELAY=""; }
                            printf "\033[?25l"
                       fi ;;
                    8) toggle STT ;;
                    9) toggle PG ;;
                    10) toggle NODE_ONLY ;;
                    11) case "$AIRPORTS" in all) AIRPORTS=cached ;; cached) AIRPORTS=none ;; *) AIRPORTS=all ;; esac ;;
                    12) toggle FORCE_BUILD ;;
                esac
                menu_save
                ;;
            1) handle_action_primary ;;
            2) echo "[LineOps] Остановка всех служб..." >> "$build_log"
               [ -n "$build_pid" ] && kill_process_tree "$build_pid"
               build_pid=""
               ( stop_all >> "$build_log" 2>&1 ) & ;;
            3) echo "[LineOps] Запрос статуса служб..." >> "$build_log"
               ( status_all >> "$build_log" 2>&1 ) & ;;
            4) echo "[LineOps] Журналы сервисов:" >> "$build_log"
               if docker_ready 2>/dev/null && [ ${#COMPOSE[@]} -gt 0 ]; then
                   ( "${COMPOSE[@]}" logs --tail 30 2>&1 >> "$build_log" ) &
               else
                   ( tail -n 30 "$RUN_DIR"/*.log 2>/dev/null >> "$build_log" ) &
               fi
               log_offset=0 ;;
            5) echo "[LineOps] Запуск проверки здоровья..." >> "$build_log"
               ( check_all >> "$build_log" 2>&1 ) &
               log_offset=0 ;;
            6) ( open_offline >/dev/null 2>&1 ) & ;;
            ESC)
                log_offset=0
                ;;
            q|Q)
                if [ -n "$build_pid" ] && kill -0 "$build_pid" 2>/dev/null; then
                    kill_process_tree "$build_pid"
                fi
                printf "\033[?25h\033[?1049l\033[?1000l\033[?1006l\033[?2004l"
                exit 0
                ;;
        esac
    done

    printf "\033[?25h\033[?1049l"
    if [ -n "$USE_RELAY" ]; then RELAY="$RELAY_ADDR"; LINEPRX=1; else RELAY=""; fi
    menu_save
}

if [ -z "$CMD" ]; then
    if [ -t 0 ] && [ -z "$YES" ]; then menu; else CMD=start; fi
fi

# PostgreSQL: профиль compose и адрес базы — и из параметра --pg, и из меню
if [ -n "$PG" ]; then
    PROFILES+=(--profile db)
    export DATABASE_URL="${DATABASE_URL:-postgres://lineops:${POSTGRES_PASSWORD:-lineops_secret}@db:5432/lineops}"
fi
export LINEOPS_AIRPORTS="$AIRPORTS"

case "$CMD" in
    start) start_all ;;
    stop) stop_all ;;
    status) status_all ;;
    logs) logs_all ;;
    check|test) check_all ;;
esac
