#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> Сборка Go-ядра LineOps в WebAssembly (WASM)..."
mkdir -p public/wasm
GOOS=js GOARCH=wasm go build -C engine-go -trimpath -ldflags="-s -w" -o ../public/wasm/lineops-engine.wasm ./cmd/lineops-wasm

# Копируем стандартный рантайм wasm_exec.js от установленного Go
GOROOT="$(go env GOROOT)"
if [ -f "$GOROOT/lib/wasm/wasm_exec.js" ]; then
    cp "$GOROOT/lib/wasm/wasm_exec.js" public/wasm/wasm_exec.js
elif [ -f "$GOROOT/misc/wasm/wasm_exec.js" ]; then
    cp "$GOROOT/misc/wasm/wasm_exec.js" public/wasm/wasm_exec.js
fi

echo "==> Готово: public/wasm/lineops-engine.wasm ($(du -h public/wasm/lineops-engine.wasm | cut -f1))"
