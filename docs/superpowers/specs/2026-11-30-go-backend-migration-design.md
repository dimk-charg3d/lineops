# Дизайн: полный production backend LineOps на Go (поэтапная миграция)

Дата: 2026-12-01. Статус: draft, ожидает ревью пользователя.

## Контекст и цель

Завершить переход production backend на Go, не меняя внешний вид и поведение интерфейса,
публичных HTTP/WS контрактов, авторизации, хранилища и офлайн-файла. React/TypeScript остаётся
UI-клиентом. Go становится единственным production-сервером и источником истины для смены.
TS-движок временно сохраняется только для прежнего офлайн-режима, пока Go/WASM не сможет
обслужить полный набор его сценариев; после подтверждённого паритета TS-ядро удаляется.

Принцип миграции: не делать big-bang переписывание и не запускать два production backend
с dual-write. Node-сервер сохраняется локально как источник контрактных тестов до завершения
паритета, но не остаётся вторым активным источником состояния.

## Аудит: текущая точка

- Production Docker target `api` уже собирает `engine-go/cmd/lineops-server`; его entrypoint
  подключает `internal/httpapi`, `internal/hub`, `internal/engine` и `internal/store`.
- Go production router покрывает основной `/api/*` и небольшой `/api/v1`-набор (`track`, keys,
  webhooks, events, access), но не весь функционал старого Node API.
- В `server/integration/api.mjs` зарегистрировано **94 метода/пути** публичного B2B API.
  Они описаны в Integrations UI/OpenAPI и проверяются `server/integration.test.mjs`; отсутствие
  прямого вызова из SPA не делает эти маршруты ненужными. Все 94 входят в контракт миграции,
  включая совместимые aliases `/api/v1/road_block*`.
- `engine-go/pkg/server` + `pkg/engine` обслуживают отдельные standalone/desktop targets и не
  подключены к production `cmd/lineops-server`. Первый этап не переписывает эти приложения.
- `cmd/lineops-wasm` сейчас предоставляет только `plan`, `eta`, `stands`; полного API смены для
  замены браузерного `ShiftEngine` там ещё нет.
- `src/engine/ShiftEngine.ts` остаётся источником офлайн-режима и части UI типов/адаптеров.
  Его нельзя удалить до полной Go/WASM-поддержки, паритетных тестов и удаления всех импортов.
- `data/lineops.db` содержит существующие production-данные; SQLite и PostgreSQL должны
  сохранять совместимость, включая шифрование, миграции и формат snapshots.
- Полный Vitest на текущем checkout показал 222 failures в 46 файлах; часть ошибок
  воспроизводится в отдельных TS-тестах. Эти сбои нужно классифицировать отдельно и нельзя
  выдавать за регресс Go-миграции без подтверждения.

## Решения

1. **Базовая директория:** оставить `engine-go/` как единственный модуль; `backend/` не создавать.
2. **Production runtime:** продолжить текущий Go entrypoint `cmd/lineops-server`; не подключать к
   нему параллельно `pkg/server` и не создавать второй HTTP server.
3. **Каноничное production ядро:** `internal/engine` + `internal/hub`; `internal/httpapi` вызывает
   команды того же engine instance. `pkg/engine`/`pkg/server` standalone и desktop остаются вне
   первого production API migration scope.
4. **Полный контракт:** перенести все действующие Node `/api/*`, WS-типы и все 94 route entries
   `/api/v1` из `server/integration/api.mjs`, включая documented external integrations и aliases.
   Сверяться с живым кодом и тестами, не считать `API_DOCS` единственным списком контракта.
5. **Порядок:** инкрементальные вертикальные срезы; каждый сохраняет UI/API поведение и оставляет
   Go checks зелёными. Node используется как тестовый oracle, без production dual-write.
6. **Offline:** существующий TS-движок не менять на первом серверном этапе. После полного server
   parity отдельно расширить Go/WASM до полного offline shift contract; TS core удалять только
   после проверки всех offline сценариев и исчезновения runtime-импортов.
7. **Удаления** `server/`, TS engine, `desktop/embeddedServer.cjs`, `src/domain/`,
   `vite.engine.config.ts`, ветки `Rust`, `git push` — только после отдельного явного подтверждения.

## Архитектура (целевая)

```
engine-go/
  cmd/lineops-server/main.go     # единственный production backend binary
  internal/engine                # состояние и команды смены; production source of truth
  internal/hub                   # RoomManager, ShiftHost, WebSocket, LineTime
  internal/httpapi               # полный Node-compatible /api + /api/v1 contract
  internal/auth                  # Node-compatible credentials/JWT/sealing
  internal/store                 # SQLite + PostgreSQL; совместимые schema/data migrations
  internal/telegram              # Telegram integration
```

React/Vite frontend остаётся на TypeScript и ходит в единый Go API/WS. `server/proxy/lineproxy.mjs`
(`dist-proxy/lineproxy.mjs`) остаётся автономным бандлом; отдельный `cmd/lineproxy` — только по
отдельному запросу. `pkg/engine`/`pkg/server`/`pkg/core` не являются production dependencies этой
схемы и остаются для standalone/desktop вне первого этапа.

## Этапы и criteria готовности

### Этап 0 — точный контракт и baseline
- Обновить `docs/go-migration-contract.md`: разделить browser-used API и полный внешний API.
- Зафиксировать route inventory из `server/app.mjs`, `server/integration/api.mjs` (94
  method/path entries), `server/host.mjs`, статических/APK routes, метрик, docs, AI и Telegram.
- Сохранить Node integration suite как oracle и сопоставить каждую проверку/route с Go-тестом.
- Отдельно triage текущих 222 Vitest failures; не объявлять их вызванными Go без воспроизведения.

### Этап 1 — единый Go production API
- Довести `internal/httpapi` до parity со всеми live Node `/api/*` routes и всеми 94
  `/api/v1` entries. Группировать handlers по доменам, сохраняя request/response JSON, HTTP status,
  error codes, scopes, idempotency, pagination/cursors, audit/events и aliases.
- Все операции смены выполнять через production `internal/hub`/`internal/engine`, чтобы HTTP и WS
  не имели независимых копий состояния или бизнес-правил.
- Критерий: все routes из inventory зарегистрированы; contract tests для success, validation,
  role/scope denial, missing resources и repeated/idempotent requests проходят на Go.

### Этап 2 — storage, auth и интеграционные проверки
- Сохранить byte compatibility криптографии и backward compatibility существующей SQLite DB;
  проверить PostgreSQL migrations/store на реальном service в CI.
- Покрыть архивы, chat edits, integration keys/scopes, webhook lifecycle, events, externalRef и
  idempotency сохранностью после reopen/restart там, где Node API это обещает.
- Критерий: Go integration suite проходит на SQLite и PostgreSQL; копия существующей базы читается
  и обновляется без потери данных; `go test -race ./...` и `go vet ./...` проходят.

### Этап 3 — deployment parity
- Production API остаётся одним Go binary (`cmd/lineops-server`); Node не обслуживает запросы
  параллельно и не делает dual-write.
- Перед обновлением deployment: route smoke для UI + B2B, auth, SQLite/Postgres, WS, статических
  APK/Range routes, health/readiness. Нужен rollback на предыдущий image/tag.
- Критерий: UI и документированные внешние API-клиенты работают без изменения контрактов;
  в prod не требуется `node server/index.mjs`.

### Этап 4 — полный офлайн-режим на Go/WASM (отдельный срез после server parity)
- Расширить `cmd/lineops-wasm` с текущих `plan`/`eta`/`stands` до полного shift engine contract:
  snapshot/restore, команды, тик/пауза/скорость, сценарии и все функции, нужные однофайловому
  `LineOps.html`.
- Переключать офлайн UI через тот же typed adapter/API, а не создавать новый контракт.
- Критерий: golden/differential tests TS vs Go/WASM и e2e офлайн-файл без сети проходят по основным
  сценариям; все runtime imports TS `ShiftEngine` из production UI удалены.
- Только после этой приёмки удалять TS business engine. React/TypeScript UI сохраняется.

### Вне первого migration scope
- Внешний вид и React UI не переписываются.
- `server/proxy/lineproxy.mjs` остаётся автономным.
- `cmd/lineops-engine`, `cmd/lineops-desktop`, `pkg/engine` и `pkg/server` не переписываются
  в Этапах 1–3; консолидация standalone/desktop обсуждается отдельно.
- Исходники `server/` и TS core не удалять до parity и отдельного подтверждения пользователя.

## Риски

- Полный B2B API — это реальный внешний контракт: удаление маршрутов только потому, что SPA их не
  вызывает, ломает интеграторов. Источники истины — действующий route registry и тесты.
- `EngineState` byte compatibility: без golden fixtures незаметно ломается `restore()` и offline UI.
- Go production (`internal/engine`) и standalone Go (`pkg/engine`) имеют разные API; смешивание
  их в production без отдельной миграции создаст третью вариацию поведения.
- Текущий Go/WASM недостаточен для офлайна; удаление TS core до завершения Этапа 4 нарушит режим
  одного файла без сети.
- 55 МБ SQLite DB и PostgreSQL migrations требуют тестов на копии/CI service, не на оригинале.
- В Vitest зафиксированы failures до изменений frontend; они требуют отдельного baseline triage,
  а не маскировки/широкого переписывания в рамках backend migration.

## Проверка (финальный отчёт)

Результат: 100% route inventory parity (включая все 94 external `/api/v1` entries), Go contract
tests, PostgreSQL integration tests, `go test -race ./...`, `go vet ./...`, `npx tsc --noEmit`,
`npm run build`, live HTTP/WS/B2B smoke, offline Go/WASM e2e после Этапа 4. Отдельно перечислить
оставшиеся TS runtime dependencies и файлы, безопасные к удалению только после подтверждения.
