#!/usr/bin/env bash
# Каталог аэропортов России — на сервер, рядом с compose: его отдаёт nginx (location /lineops/airports/).
# В образ каталог не входит (CI собирает с LINEOPS_AIRPORTS=none), поэтому сборка не ходит в Overpass,
# а аэропорт на сайте открывается сразу — из этого каталога, без запроса к OpenStreetMap.
#
#   npm run airports:fetch                  # выкачать в public/airports (один раз, можно продолжать)
#   scripts/airports/publish.sh [хост]      # по умолчанию charg3d.ru
set -euo pipefail
HOST="${1:-charg3d.ru}"
SRC="public/airports"
DEST="/srv/apps/lineops/static/airports"

[ -f "$SRC/index.json" ] || { echo "Нет $SRC/index.json — сначала npm run airports:fetch" >&2; exit 1; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# list.json — служебный список для выкачивания, сайту не нужен
find "$SRC" -maxdepth 1 -name '*.json' ! -name 'list.json' -exec cp {} "$tmp/" \;
# Сжатые копии рядом: nginx отдаёт их сам (gzip_static), 19 МБ превращаются в ~3 МБ
gzip -k -9 "$tmp"/*.json

ssh "root@$HOST" "mkdir -p '$DEST'"
rsync -a --delete --chmod=D755,F644 "$tmp/" "root@$HOST:$DEST/"
echo "Каталог на $HOST: $(ls "$tmp"/*.json | wc -l) файлов, $(du -sh "$tmp" | cut -f1) с gzip-копиями"
