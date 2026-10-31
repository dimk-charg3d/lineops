#!/usr/bin/env bash
# Локальное распознавание речи для копилота: whisper.cpp + модель, без облака.
# Ставится один раз на машину, где идёт показ (вне репозитория, в ~/.local/share/lineops-stt).
#
#   scripts/stt/setup.sh                        # собрать whisper.cpp и скачать модель (small, ~190 МБ)
#   STT_MODEL=base-q5_1 scripts/stt/setup.sh    # модель поменьше и побыстрее, хуже по-русски
#   scripts/stt/run.sh                          # запустить распознавание на 127.0.0.1:8178
#
# Нужны git, cmake, компилятор C++ и ffmpeg: копилот присылает запись в webm,
# whisper-server переводит её в wav через ffmpeg (--convert).
set -euo pipefail
DIR="${STT_DIR:-$HOME/.local/share/lineops-stt}"
TAG="${STT_TAG:-v1.9.5}"
MODEL="${STT_MODEL:-small-q5_1}"

for bin in git cmake c++ ffmpeg; do
  command -v "$bin" >/dev/null || { echo "Нужен $bin" >&2; exit 1; }
done
mkdir -p "$DIR"
if [ ! -d "$DIR/whisper.cpp" ]; then
  git clone --depth 1 --branch "$TAG" https://github.com/ggml-org/whisper.cpp "$DIR/whisper.cpp"
fi
cd "$DIR/whisper.cpp"
cmake -B build -DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=ON -DWHISPER_BUILD_TESTS=OFF >/dev/null
cmake --build build -j"$(nproc)" --target whisper-server >/dev/null
[ -f "models/ggml-$MODEL.bin" ] || sh ./models/download-ggml-model.sh "$MODEL"
echo "Готово: $DIR/whisper.cpp/build/bin/whisper-server, модель $MODEL"
echo "Запуск: scripts/stt/run.sh"
