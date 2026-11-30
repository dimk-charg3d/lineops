# Дизайн: чистый Go-бэкенд LineOps (инкрементальная миграция)

Дата: 2026-11-30. Статус: проект спецификации, ожидает ревью.

## Контекст и цель

Заменить Node-бэкенд (`server/`) и недоработанный `engine-go/` одним компактным Go-бэкендом с
сохранением 1:1 совместимости с живым фронтом `src/`, БД `data/lineops.db` и криптографией.
Принцип: минимум пакетов, никаких кэш-костылей, дублей и мёртвого кода.

## Аудит: что реально найдено

- Один Go-модуль уже есть: `engine-go/`, ~5.7k LOC, `go test ./...` зелёный.
- **`engine-go/pkg/engine` — не порт живого движка.** Его API: `New`, `AddWorker`, `CreateCall`,
  `Tick`, `State{CompletedTasks}`. Живой `src/engine/ShiftEngine.ts` — 3865 строк, 54 команды
  `EngineCommand`; `src/engine/types.ts` — 319 строк `EngineState`/`EngineSnapshot`;
  `server/host.mjs` обрабатывает 46 команд. Фронт делает `ShiftEngine.restore(remote.state)`.
- **Parity-фикстуры устарели и узки.** `npx vitest run src/services/__tests__/engineGoParity.test.ts`
  падает: ETA для ICE разошёлся (17 → 17.8 и т.п.). Покрытие: только ETA и 2 сценария
  назначения; snapshot/restore и command-паритет не покрыты.
- **`/api/v1`: переносим только реально вызываемое.** `API_DOCS` в `IntegrationsTab.tsx:154`
  и `OUTGOING` в `IntegrationModal.tsx` — статические справочники с cURL-примерами, а не
  запросы; комментарий в `partsLogistics.ts:30` тоже не вызов. Через `call()` и `apiFetch`
  фронт использует лишь `keys`, `webhooks`, `events`, `access`, `track`. Остальные ~70
  моковых B2B-роутов `server/integration/api.mjs` в Go не переносим.
- `data/lineops.db` — 55 МБ; миграции написаны в диалекте Postgres.
- Node ~33k LOC, живой TS ~44k LOC: перенос — работа на несколько недель, не одна фаза.

## Решения

1. **Базовая директория:** оставить `engine-go/` как единственный модуль; `backend/` не создавать.
2. **Порядок:** инкрементальные вертикальные срезы, каждое меняет дерево зелёным.
3. **Первичный контракт:** `docs/go-migration-contract.md` (собран по живому коду).
4. **Удаления** (`server/`, `src/domain/`, `vite.engine.config.ts`, ветка `Rust`, `git push`)
   только после отдельного явного подтверждения.

## Архитектура (целевая)

```
engine-go/
  cmd/lineops-server/main.go     # один бинарник: HTTP + WS + engine + store + Telegram
  internal/core                  # граф, Дейкстра, ETA, венгерский, квалификация, эскалация
  internal/engine                # EngineCommand/EngineState 1:1 с src/engine/types.ts
  internal/auth                  # scrypt, HS256 JWT, enc1: AES-256-GCM + AAD
  internal/store                 # интерфейс Store; SQLite (modernc) + Postgres (pgxpool)
  internal/hub                   # RoomManager, ShiftHost (тик 100 мс, SLA в тике), /ws, LineTime
  internal/httpapi               # только живые ручки + /api/metrics + openapi.json
  internal/telegram              # long-poll, включается по TELEGRAM_BOT_TOKEN
  migrations/                    # общие SQL-миграции (SQLite + Postgres диалекты)
```

`server/proxy/lineproxy.mjs` (`dist-proxy/lineproxy.mjs`) остаётся автономным бандлом;
отдельный `cmd/lineproxy` — только по отдельному запросу.

## Вертикальные срезы и criteria готовности

### Срез 0 — фикстуры и контракт (текущий)
- Обновить `eta_parity.json` / `shift_parity.json` из живого TS.
- Добавить **новый** golden-фикстурный тест: сериализовать `EngineState` из реального TS
  `ShiftEngine` после набора команд и требовать байтового совпадения при `restore` в Go.
- Документ контракта готов. Ожидаемый красный `go test ./pkg/core` после обновления ETA —
  это TDD-сигнал для среза 1, не повод откатывать фикстуры.

### Срез 1 — ядро и JSON-совместимость
- Новый `internal/engine` строится вокруг `EngineCommand`/`EngineState`/`EngineSnapshot`,
  а не вокруг `OtoTask`. Перенести 54 команды, режимы `SVO`/`VDNKH`/`CUSTOM`, GPS-пайплайн,
  FSM полуавтомата, MEL/HIL/MCC, ресурсы и инциденты.
- Починить ETA в `internal/core` под свежий `eta_parity.json`.
- Приёмка: `go test -race ./internal/core/... ./internal/engine/...`, зелёные точечные
  parity-тесты, round-trip `Snapshot → Restore` на JSON из TS.

### Срез 2 — крипто и хранение
- Байт-совместимые `scrypt`, JWT, `enc1:`; векторы из Node `auth.mjs`/`seal.mjs`.
- Единый `Store` без кэшей и silent drop; SQLite + Postgres; диалекты миграций;
  запись `updateChatMessage`.
- Приёмка: `go test -race ./internal/auth/... ./internal/store/...`, read-only smoke на копии
  `data/lineops.db`.

### Срез 3 — transports (WS + HTTP)
- `internal/hub`: RoomManager, ShiftHost 100 мс, SLA в тике, дедуп по `cid`, роли, rate limits,
  все живые WS-типы из контракта (без `easter_egg`).
- `internal/httpapi` + `cmd/lineops-server`: сначала `/api/health`, логин/регистрация,
  `/api/rooms`, `/ws`; затем остальные ручки по группам; `/api/v1`-слой — по списку контракта.
- Безопасность: никакого дефолтного `lineops/lineops` в prod, никакого автосоздания комнаты
  с ролью `SHIFT_LEAD` на `/api/v1/track`.
- Приёмка: `go test -race ./...`, differential HTTP/WS сценарий Node vs Go.

### Срез 4 — Telegram и интеграции
- Тонкий long-poll клиент; привязка к комнате/инженеру; QR/PIN; уведомления.
- `POST /api/ai/parse-call` — прокси к OpenAI-compatible/Ollama, 503 без конфига, бренд
  **LineOps Copilot**, компактный маппинг ATA.

### Срез 5 — инфраструктура и зачистка (после зелёного прогона и подтверждения)
- Dockerfile multi-stage, один `docker-compose.yml`, короткий `LineOps.sh`, Makefile,
  `desktop/embeddedServer.cjs` → Go-бинарник, workflow с `go test -race`/`go vet`.
- Только после подтверждения: удалить `server/` (кроме proxy), `src/domain/`,
  `vite.engine.config.ts`, `server/build/engine.mjs`, ветку `Rust`.

## Риски

- Байтовая совместимость `EngineState` — главный риск; без golden-фикстуры из TS падение
  `restore()` на фронте будет незаметным для Go-тестов.
- 55 МБ БД с диалектными особенностями: непроверенный smoke на копии может скрыть потери записей.
- `/api/v1`: не принимать строки из `API_DOCS` за реальные вызовы — сверяться только с
  `call()` и `apiFetch`.
- Ограничение правил: полный `vitest run` не запускать; только `tsc --noEmit`, `npm run build`,
  точечные `vitest run <файл>` и `go test -race ./...`.

## Проверка (финальный отчёт)

`go test -race ./...`, `go vet ./...`, `npx tsc --noEmit`, `npm run build`, live HTTP/WS smoke,
список LOC по пакетам и список файлов, готовых к удалению после подтверждения.
