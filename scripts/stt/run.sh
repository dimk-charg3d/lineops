#!/usr/bin/env bash
# Распознавание речи копилота на этой машине: http://127.0.0.1:8178 (сначала setup.sh).
# Копилот сам находит его при открытии сайта; если его нет — работает распознавание браузера.
set -euo pipefail
DIR="${STT_DIR:-$HOME/.local/share/lineops-stt}"
MODEL="${STT_MODEL:-small-q5_1}"
PORT="${STT_PORT:-8178}"
THREADS="${STT_THREADS:-$(( $(nproc) > 8 ? 8 : $(nproc) ))}"
BIN="$DIR/whisper.cpp/build/bin/whisper-server"
[ -x "$BIN" ] || { echo "Сначала scripts/stt/setup.sh" >&2; exit 1; }
cd "$DIR/whisper.cpp"
exec "$BIN" --host 127.0.0.1 --port "$PORT" -m "models/ggml-$MODEL.bin" -l ru -t "$THREADS" --convert --no-timestamps
