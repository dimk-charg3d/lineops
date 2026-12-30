#!/usr/bin/env bash
# LineOps — запуск двойным кликом в macOS (Finder). Издатель: charg3d.
# Делает то же, что ./LineOps.sh: Docker → Node.js → офлайн-версия или демо.
cd "$(dirname "$0")" && exec ./LineOps.sh "$@"
