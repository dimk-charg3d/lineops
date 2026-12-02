# Go Backend Slice 2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Довести `internal/engine` и `internal/hub` до рабочего паритета с `src/engine/ShiftEngine.ts` и `server/host.mjs`: команды, симуляция, GPS, полуавтомат, чат, CRS/MEL через `/ws`, без заглушек.

**Architecture:** Сначала закрываются долги Среза 1 (accounts в SQLite, разбиение `routes.go`, расширение `Store`). Затем `internal/engine` получает типизированную модель состояния, `Advance(dtSec)` и `Dispatch(Command)`; `internal/hub` подключает реальные WS-входящие, дедуп по `cid`, роли, полные исходящие сообщения. Каждая задача оставляет дерево зелёным; HTTP-ручки вне текущего среза не трогаются.

**Tech Stack:** Go 1.27, `net/http`, `gorilla/websocket`, `modernc.org/sqlite`, `golang.org/x/crypto`; Vitest только точечно.

**Spec:** `docs/superpowers/specs/2026-11-30-go-backend-migration-design.md`; контракт: `docs/go-migration-contract.md`.

## Global Constraints

- Один Go-модуль `engine-go/`, один бинарник `cmd/lineops-server`; никакого второго Go-дерева.
- Никаких кэш-Map поверх БД, `easter_egg`, отдельного `scheduler.mjs` — SLA-аудит остаётся внутри тика `ShiftHost`.
- Крипто: `scrypt$<16B hex salt>$<32B hex hash>` N=16384 r=8 p=1 keylen=32; HS256 JWT; `enc1:` AES-256-GCM с AAD = имя поля.
- `EngineState` JSON 1:1 с `src/engine/types.ts` — фронт делает `ShiftEngine.restore(remote.state)`.
- WS-авторизация только через `auth.ParseAccessToken`; refresh-токены отвергаются.
- Полный `vitest run` запрещён — только `npx vitest run <один файл>`; `go test -race -count=1 ./...` и `go vet ./...` после каждой задачи.
- Не делать `git push`; не удалять `server/`, `src/domain/`, ветку `Rust` без явного подтверждения.
- В коммитах никогда не добавлять `Co-Authored-By`.
- Голосовой помощник — **LineOps Copilot**; никаких упоминаний конкурентов.
- В этом срезе НЕ переносим `/api/shifts*`, `/api/timeline`, `/api/journal`, `/api/v1/*`, `/api/ai/*`, `telegram`.

## Review Focus

- **Два хранилища учётных записей:** после миграции accounts должны читаться из существующей таблицы `users` копии `data/lineops.db`, а ротация `demo` в prod сохраняться → Task 1.
- **CID-дедуп вместо `id`:** повтор `cmd` с тем же `cid` не должен дважды менять состояние; ответ должен содержать original `cid` и исходный `ack` → Task 8.
- **Потеря полей при типизизации `EngineState`:** замена `json.RawMessage` на typed-поля не должна изменить ни одного байта JSON/`restore()` на фронте → Task 4 (golden round-trip) и Task 10 (Go→TS differential).
- **GPS по правилам TS:** `accuracyM > 250`, устаревший `atMs`, скачок >60 м/с при >10 м, удержание при потере сигнала `GPS_LOST_MS` → Task 7.
- **Контракт ошибок команд:** `not_awaiting_close` отсутствует в Node-словаре и должен вернуться сырым кодом; дубли ключей Node не воспроизводим → Task 8 (таблица всех кодов).

---

### Task 1: Accounts в SQLite вместо users.json

**Files:**
- Modify: `engine-go/internal/store/store.go`, `sqlite.go`
- Modify: `engine-go/internal/httpapi/routes.go`, `routes_test.go`
- Modify: `engine-go/cmd/lineops-server/main.go`
- Test: `engine-go/internal/store/sqlite_test.go`, `engine-go/internal/httpapi/routes_test.go`

**Interfaces:**
- Consumes: `store.Store`, `httpapi.UserStore` (текущие).
- Produces: `store.User` (`Login, PassHash, Role string` с тегами `login`, `passHash`, `role`); `type UserStore interface { GetUser(login string) (*User, error); PutUser(User) error }` в пакете `store`, реализованный `*sqliteStore` через таблицу `users`; `httpapi.Deps.Users` имеет тип `store.UserStore`; `BootstrapUsers(users store.UserStore, prod bool, logger *log.Logger) error` сохраняет ротацию `demo`.

- [ ] **Step 1: Падающий тест на совместимость с реальной БД**

В `store/sqlite_test.go`: скопировать `data/lineops.db` в `t.TempDir()`, открыть через `OpenSQLite`, вызвать `GetUser` для существующего логина из таблицы `users`, сверить `PassHash` и `Role`. Отдельный тест: `PutUser` → `GetUser` на пустой БД. RED: метод отсутствует.

- [ ] **Step 2: Реализация**

Добавить методы в интерфейс `Store` и `*sqliteStore`, SQL по `migrations/001_init.sql:6-10`, пароли хранить как есть (scrypt-строки), без AAD. В `httpapi` удалить `fileUsers`/`OpenUserStore`/`newMemoryUsers`, `User`/`UserStore` заменить алиасами на `store`, `Deps.Users` оставить типом `store.UserStore`-совместимым. В `main.go` убрать флаг `-users`, передавать `st` как хранилище пользователей. Обновить тестовые хелперы `memUsers` под новые типы, сохранив все проверки BootstrapUsers.

- [ ] **Step 3: Прогон**

`cd engine-go && go test -race -count=1 ./internal/store/... ./internal/httpapi/... && go vet ./...`; `SMOKE_PORT=18081 scripts/go-smoke.sh`. Expected: PASS; сервер более не использует `users.json`.

- [ ] **Step 4: Коммит**

`git commit -m "refactor: read accounts from SQLite users table"`

### Task 2: Разбиение routes.go

**Files:**
- Create: `engine-go/internal/httpapi/{router.go,auth.go,rooms.go,ratelimit.go,proxy_ip.go}`
- Modify: `engine-go/internal/httpapi/routes.go` (удалить вынесенные секции)

**Interfaces:**
- Consumes: всё из Task 1.
- Produces: те же экспортные имена (`NewRouter`, `Deps`, `BootstrapUsers`, `DefaultSnapshot`, `clientIP`, `parseTrustedProxies`) в том же пакете `httpapi`; **никаких изменений поведения**.

- [ ] **Step 1: Зафиксировать текущее поведение**

Прогнать `go test -race -count=1 ./internal/httpapi/...` и сохранить вывод как baseline.Не добавлять новые тесты — задача чистого переезда.

- [ ] **Step 2: Разбиение**

Перенести секции по карте: `router.go` — `Deps`/`deps`/`ownerRooms`/`NewRouter`/writeJSON/writeError/methodNotAllowed; `auth.go` — constants/vars/credentials/login/register/loginAttempt/access/tokenFromRequest/issue/devFrom; `rooms.go` — health/createRoom/closeRoom/newRoom/addEvent/randomRoomCode; `ratelimit.go` — `loginLimiter`/`attemptWindow`; `proxy_ip.go` — `parseTrustedProxies`/`clientIP`. Middleware, метрики, static и `randomBytes` оставить в `routes.go`.

- [ ] **Step 3: Прогон**

`go test -race -count=1 ./internal/httpapi/...` — результат идентичен baseline; `go vet ./...`.

- [ ] **Step 4: Коммит**

`git commit -m "refactor: split httpapi routes into focused files"`

### Task 3: Расширение Store: решения, снимки, правки чата

**Files:**
- Modify: `engine-go/internal/store/store.go`, `sqlite.go`, `sqlite_test.go`

**Interfaces:**
- Consumes: `Store` из Task 1; таблицы `decisions`, `snapshots`, `chat_messages` из `001_init.sql`.
- Produces: `store.Decision { ID int64; TS int64; SimSec float64; TaskID, Stand, Priority string; EtaMin, IntuitiveEtaMin float64; AuditOK bool; Data json.RawMessage; Room string }`; `AddDecision(Decision) error`; `store.Snapshot { ID int64; TS int64; SimSec float64; Data json.RawMessage; Room string }`; `SaveSnapshot(Snapshot) error`, `LatestSnapshot(room string) (*Snapshot, error)`; `UpdateChatMessage(ChatMessage) error`.

- [ ] **Step 1: Падающие контрактные тесты**

Тесты на: (а) `AddDecision` + sealed `data` с AAD `decisions.data`; (б) `SaveSnapshot` дважды + `LatestSnapshot` возвращает последнюю, AAD `snapshots.data`; (в) `SaveChatMessage` → `UpdateChatMessage` меняет `text`/реакции и переживает reopen. RED: методов нет.

- [ ] **Step 2: Реализация**

SQL по существующим таблицам, `sealJSON`/`openJSON` с уже объявленными AAD-константами. `UpdateChatMessage` — UPDATE по `id` всех редактируемых полей (`text`, media, `transcription`, `edited`, `reactions`), без вставки новых строк.

- [ ] **Step 3: Прогон**

`go test -race -count=1 ./internal/store/... && go vet ./...`. Expected: PASS.

- [ ] **Step 4: Коммит**

`git commit -m "feat(store): decisions, snapshots and chat message updates"`

### Task 4: Типизированная модель EngineState без потери JSON

**Files:**
- Create: `engine-go/internal/engine/domain.go`, `domain_test.go`
- Modify: `engine-go/internal/engine/types.go`

**Interfaces:**
- Consumes: golden `testdata/engine_state_golden.json` из Среза 1.
- Produces: typed `Worker`, `OtoTask`, `CrewMember`, `CrewNotification`, `Closure`, `Emergency`, `DeferredDefect`, `Courier`, `DefectRequest`, `AirportElement`, `AirportConnection`, `FaultCatalogEntry`, `DispatchStat` с точными JSON-тегами из `src/types/index.ts` и `src/engine/types.ts`; `State` использует эти типы вместо `json.RawMessage` для `Workers`, `Tasks`, `ArchivedTasks`, `AllHistoricalTasks`, `Notifications`, `Closures`, `Emergency`, `EmergencyLog`, `DeferredDefects`, `Couriers`, `Requests`, `Phantoms`, `CustomElements`, `CustomConnections`, `CustomFaults`, `DecisionBoard`, `DispatchStats`.

- [ ] **Step 1: Падающий golden round-trip тест**

Прочитать fixture, `json.Unmarshal` в `Snapshot`, `Restore`, `json.Marshal(e.State())`, сравнить через JSONEq с исходным `state`. Также проверить, что ключевые вложенные поля (`workers[0].status`, `tasks[0].crew`, `regulation.slaMinutes`) доступны как typed. RED: поля ещё RawMessage.

- [ ] **Step 2: Реализация типов**

Описать структуры по живым TS-типам; сохранить точные теги и `omitempty`. Не менять имена полей `State` — только их типы.

- [ ] **Step 3: Прогон**

`go test -race -count=1 ./internal/engine/...` + точечный `npx vitest run src/services/__tests__/engineGoStateGolden.test.ts`. Expected: PASS, golden не менялся.

- [ ] **Step 4: Коммит**

`git commit -m "feat(engine): typed domain state with byte-stable JSON round-trip"`

### Task 5: Advance, режимы аэродрома и ресурсы

**Files:**
- Create: `engine-go/internal/engine/advance.go`, `engine.go`, `advance_test.go`
- Modify: `engine-go/internal/engine/types.go` (при необходимости)

**Interfaces:**
- Consumes: typed `State` из Task 4; `internal/core` ETA/граф.
- Produces: `func (e *Engine) Advance(dtSec float64)`; `func (e *Engine) Events() []EngineEvent`; `func (e *Engine) Snapshot() Snapshot`; `func (e *Engine) SetOptions(opts Options) error`; `type Options struct { Now func() time.Time; Rand func() float64 }`.

- [ ] **Step 1: Падающий тест движения**

Собрать engine из golden `snapshot`, вызвать `Advance(0.5)` и проверить по TS-правилам: `simClockSec` увеличивается на `0.5*simSpeed`; статус инженера из набора `FREE_STATIONARY|FREE_PATROLLING|BOARDING_VEHICLE|IN_TRANSIT|WORKING_ON_SITE|RETURNING_TO_BASE`; при `isPaused` часы не идут, но уведомления синхронизируются. RED: метода нет.

- [ ] **Step 2: Реализация**

Перенести `step()` с шагом `dt = min(0.1, remaining)`; движение по waypoints, boarding 30 с (3 с для GSE), `mapSpanM` 4000/1800, VDNKH 22.0×15.4 и геопроекция из `src/constants/vdnkh.ts`, SVO `uuee.json`, CUSTOM + `SET_AIRFIELD`; 11 `VehicleKind`, `SET_VEHICLE_PARK`, couriers/stock, closures/emergency. Соблюсти константы `walkKmH=5.0`, `vehicleBoardingMin=10/60`, `queueAwareSla`, `overdueWeight`, `minDistanceWithinSla`, `preferExactCategory`, `ratings` + FAP-285 `authorizations`.

- [ ] **Step 3: Прогон**

`go test -race -count=1 ./internal/engine/... && go vet ./...`. Expected: PASS.

- [ ] **Step 4: Коммит**

`git commit -m "feat(engine): advance loop, airfield modes and resources"`

### Task 6: Dispatch — первые 27 команд

**Files:**
- Create: `engine-go/internal/engine/command.go`, `command_test.go`

**Interfaces:**
- Consumes: `Engine` из Task 5.
- Produces: `type Command struct { Type CommandType; Payload json.RawMessage }`; `func DecodeCommand(raw []byte) (Command, error)`; `func (e *Engine) Dispatch(cmd Command) error`; `type CommandError string` с кодами из `server/host.mjs:287-333`.

- [ ] **Step 1: Падающие тесты групп**

Табличные тесты для: `SET_SHIFT_OPERATOR`, `CREATE_CALL`, `CANCEL_CALL`, `PROMOTE_AOG`, `SET_PRIORITY`, `RESPOND`, `WITHDRAW`, `UNASSIGN`, `MANUAL_ASSIGN`, `APPROVE_CREW`, `CASCADE_DECISION`, `UPDATE_WORKER`, `MOVE_WORKER`, `TOGGLE_WORKER_MOVEMENT_PAUSE`, `ADJUST_TASK_TIMER`, `CONFIGURE_SHIFT`, `SET_VEHICLE_PARK`, `ADD_WORKER`, `REMOVE_WORKER`, `SET_REGULATION`, `SET_PARTS_STOCK`, `SET_LIVE_WORKER`, `ARRIVED_ON_SITE`, `FINISH_WORK`, `APPROVE_COMPLETION`, `REJECT_COMPLETION`, `SET_SPEED`/`SET_PAUSED`. Каждый тест проверяет FIELD состояния и `EngineEvent`. RED: Dispatch отсутствует.

- [ ] **Step 2: Реализация**

Декодировать `Payload` по типу команды, вызвать соответствующий метод движка. Полуавтомат SEMI по умолчанию; `AWAITING_CLOSE` + CRS; `CASCADE_DECISION` по `priorityScore`; уведомления и таймеры по живому коду.

- [ ] **Step 3: Прогон**

`go test -race -count=1 ./internal/engine/... && go vet ./...`. Expected: PASS.

- [ ] **Step 4: Коммит**

`git commit -m "feat(engine): dispatch calls, assignment and completion commands"`

### Task 7: Dispatch — оставшиеся команды, GPS, MEL/MCC, сценарии

**Files:**
- Modify: `engine-go/internal/engine/command.go`, `command_test.go`
- Create: `engine-go/internal/engine/gps.go`, `mcc.go`, `scenarios.go`

**Interfaces:**
- Consumes: `Dispatch` из Task 6; `internal/core` qualification.
- Produces: те же `Dispatch`/`DecodeCommand`; все 54 `CommandType` обработаны (неизвестный тип → `unknown_command`).

- [ ] **Step 1: Падающие тесты**

GPS: `accuracyM=251` → ошибка `outlier_accuracy`; устаревший `atMs` (>30 с) не двигает; скачок >60 м/с при >10 м отвергается; потеря сигнала удерживает инженера на месте. MCC: `MCC_DECISION` с `DEFER` создаёт `DeferredDefect` MEL B/C/D; `RECTIFY|AOG|NO_FAULT` меняют статус задачи. `PLACE_PHANTOM` проверяет ВПП/РД и эскорт. `RUN_SCENARIO`: `aogDefect`, `closure`, `airRaid` и VDNKH-исключение для `walkStoreCall|vehicleStoreCall`.

- [ ] **Step 2: Реализация**

Перенести обработку по `src/engine/ShiftEngine.ts:410-463`, `gpsFix/followGps`, `mccFinding/mccDecision`, `setAirfield`, closures/emergency, сценарии из `src/engine/scenarios.ts`.

- [ ] **Step 3: Прогон**

`go test -race -count=1 ./internal/engine/... && go vet ./...`. Expected: PASS; все 54 константы имеют обработчик.

- [ ] **Step 4: Коммит**

`git commit -m "feat(engine): GPS pipeline, MEL/MCC, airfield and scenarios"`

### Task 8: WS: все входящие, cid-дедуп, роли, ack

**Files:**
- Modify: `engine-go/internal/hub/room.go`, `ws.go`, `ws_test.go`

**Interfaces:**
- Consumes: `engine.Dispatch`, `store.HandledCID`/`SaveHandledCID`, `store.AddCommand`.
- Produces: `func (h *ShiftHost) OnMessage(c *Client, msg map[string]json.RawMessage)` расширен; `var CommandErrors map[string]string` (45 уникальных ключей + `not_awaiting_close`); `type CommandResult struct { OK bool; Error, Message string; Data json.RawMessage }`.

- [ ] **Step 1: Падающие тесты**

В `ws_test.go`: (а) два `cmd` с одинаковым `cid` → один `Dispatch`, второй `ack` с исходным body и тем же `cid`; (б) engineer получает `forbidden` на `MANUAL_ASSIGN`, dispatcher — `shift_lead_only` на LEAD_ONLY; (в) `not_awaiting_close` возвращается как сырой код в `message`; (г) `gps`, `respond`, `chat_msg`, `chat_update`, `chat_read`, `gps_clear`, `gps_mode`, `gps_state`, `seen`, `ping` обрабатываются без `unknown_command`.

- [ ] **Step 2: Реализация**

В `OnMessage`: извлечь `cid` (не `id`), проверить `HandledCID(cid, room)`, декодировать `cmd`, проверить роли по `DESK_COMMANDS`/`LEAD_ONLY`/engineer/reporter, вызвать `engine.Dispatch`, записать `AddCommand` и `SaveHandledCID`, отправить `ack{id,cid,ok,error,message}`. Словарь ошибок — 45 уникальных ключей Node без дублей, `not_awaiting_close` без перевода. `easter_egg` не добавлять.

- [ ] **Step 3: Прогон**

`go test -race -count=1 ./internal/hub/... && go vet ./...`. Expected: PASS.

- [ ] **Step 4: Коммит**

`git commit -m "feat(hub): full WS inbound, cid dedup and role gating"`

### Task 9: WS: полные исходящие и чат

**Files:**
- Modify: `engine-go/internal/hub/room.go`, `ws.go`, `ws_test.go`

**Interfaces:**
- Consumes: `engine.State`, `store.ListChatMessages`/`UpdateChatMessage`/`SaveChatMessage`.
- Produces: `state` (с `routesCompact`), `snapshot` (BridgeSnapshot), `host`, `presence`, `chat_msg`, `chat_updated`, `chat_read`, `toast`, `alert` на основе `Engine.Events()`.

- [ ] **Step 1: Падающие тесты**

Проверить: (а) desks получают `state` с `routesCompact:true` после `seen{rev}`; (б) engineer по `ping` получает `snapshot` с полями `sentAtMs`, `simClockSec`, `airfield`, массивами `workers/notifications/tasks`; (в) `chat_msg` → `chat_updated` → `chat_read` сохраняются и рассылаются; (г) `sla_breach` остаётся единственным типом.

- [ ] **Step 2: Реализация**

Собрать `state` по `server/host.mjs:598-683`, `compactRoutes` по `:155-192`; BridgeSnapshot по `:1780-1827`; чат по `:1066-1203` (включая `UpdateChatMessage` для правок/реакций); события движка → `toast`/`alert`.

- [ ] **Step 3: Прогон**

`go test -race -count=1 ./internal/hub/... ./internal/store/... && go vet ./...`. Expected: PASS.

- [ ] **Step 4: Коммит**

`git commit -m "feat(hub): full state, engineer snapshot and chat fan-out"`

### Task 10: Golden-паритет из TS и расширенный smoke

**Files:**
- Create: `src/services/__tests__/engineGoCommandParity.test.ts`
- Modify: `scripts/go-smoke.sh`
- Test: `engine-go/internal/engine/parity_commands_test.go`

**Interfaces:**
- Consumes: `engine.Dispatch`, `engine.Advance`, `engine.Engine.State`.
- Produces: детерминированные golden-сценарии в `engine-go/internal/engine/testdata/command_parity.json`.

- [ ] **Step 1: Падающий parity-тест**

В TS: сделать движок с фиксированными `now`/`rand`, выполнить сценарии `VDNKH+PLACE_PHANTOM`, `SEMI+APPROVE_CREW+AWAITING_CLOSE+APPROVE_COMPLETION`, `MCC_DECISION/DEFER`, `GPS_FIX` с потерей сигнала, записать `{commands, advances, state}`. При `LINEOPS_UPDATE_GO=1` записать JSON; Go-тест проигрывает те же команды и сравнивает `State` поле-в-поле. RED: расхождения/отсутствие файла.

- [ ] **Step 2: Расширить smoke**

Добавить отправку WS `cmd` (`SET_PAUSED` или `CREATE_CALL`) с проверкой `ack`, `gps` и `chat_msg` с проверкой рассылки и изменения состояния.

- [ ] **Step 3: Финальная верификация**

`cd engine-go && go test -count=1 -race ./... && go vet ./...`; `npx tsc --noEmit`; точечные `npx vitest run` для `engineGoCommandParity.test.ts` и `engineGoStateGolden.test.ts`; `SMOKE_PORT=18081 scripts/go-smoke.sh`. Expected: всё PASS.

- [ ] **Step 4: Коммит**

`git commit -m "test: TS/Go command parity and live WS command smoke"`

---

## Execution notes

- Задачи строго последовательны: каждая следующая consuming-интерфейсы предыдущей.
- После каждой задачи — task review (spec + quality) по SDD; финальный whole-branch review после Task 10.
- Полный `vitest run` не запускать ни на каком этапе.
- Удаление файлов, веток и `git push` — только после отдельного подтверждения пользователя.
