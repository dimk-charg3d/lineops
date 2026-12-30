# engine-go

Go-версия сервера и ядра LineOps. Это то, что работает в продакшене и локальном запуске (`lineops-server`): HTTP, WebSocket, комнаты смен, движок, SQLite/PostgreSQL, Telegram-бот.

TypeScript-ядро `src/engine/ShiftEngine.ts` остаётся в браузере для демо, офлайна и предпросмотра, а также служит эталоном паритета. Node-версия в `server/` заморожена для контрактных тестов.

## Пакеты

| Пакет | Назначение |
|---|---|
| `cmd/lineops-server` | основной сервер |
| `cmd/lineops-engine` | отдельный движок/демо на порту 8092 |
| `cmd/lineops-wasm` | сборка ядра в WebAssembly |
| `internal/engine` | смена: вызовы, бригады, работы, погода, ЧС, команды, восстановление |
| `internal/hub` | комнаты, WebSocket, чат, события |
| `internal/httpapi` | `/api`, `/api/v1`, OpenAPI, вебхуки, вход |
| `internal/store` | SQLite/PostgreSQL, миграции |
| `internal/auth`, `internal/telegram` | токены/пароли и бот |
| `pkg/core` | граф, ETA, допуски, венгерский алгоритм, ЗИП |
| `pkg/engine`, `pkg/server` | библиотечный движок и отдельный HTTP-сервер |

## Запуск

```bash
# из корня репозитория
npm run server

# напрямую
cd engine-go
go run ./cmd/lineops-server -db ../data/lineops.db -static ../dist
```

Переменные: `LINEOPS_PORT` (8787), `LINEOPS_DB` или `DATABASE_URL`, `LINEOPS_STATIC`, `LINEOPS_ENGINEER_PIN`, пароли ролей, `LINEOPS_DATA_KEY`, `LINEOPS_JWT_SECRET`, `LINEOPS_TELEGRAM_TOKEN`. В продакшене задаётся `LINEOPS_PROD=1`.

## Граф и данные

Граф UUEE хранится в `pkg/core/data/uuee.json`: 142 стоянки, 713 вершин, 803 участка дорог, тоннель МТК. Его обновляет тест `src/services/__tests__/engineGoParity.test.ts` из TS-констант:

```bash
LINEOPS_UPDATE_GO=1 npx vitest run src/services/__tests__/engineGoParity.test.ts
```

## Проверка

```bash
npm run test:go        # из корня: go vet и go test -race ./...
cd engine-go && go test ./...
```

244 теста в 58 файлах. Кроме модульных тестов есть golden-фикстуры состояния, тесты команд и ЧС, проверка регистрации всех маршрутов из `scripts/contract/route-inventory.json` (41 `/api` + 94 `/api/v1`) и live-сверка с Node-оракулом: `node scripts/contract/differential.mjs`.

## Ограничения

- Telegram-бот в Go поддерживает базовые команды (`/start`, `/help`, `/status`); полный сценарий уведомлений остался в Node-версии и ждёт переноса.
- LineProxy остаётся отдельным Node-сервисом (`server/proxy`).
- `server/` и `build:engine` нужны только для контрактных тестов, пока идёт заморозка оракула.
