# Go Backend First Vertical Slice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Поднять первый вертикальный срез Go-бэкенда: `/api/health`, логин/создание комнаты, `/ws` с handshake и компактным тиком, и `ShiftEngine`-совместимый `EngineState`, который фронт может `restore()`.

**Architecture:** Единственный Go-модуль `engine-go/`. Новый `internal/engine` строится вокруг схемы `EngineCommand`/`EngineState` из `src/engine/types.ts` (а не вокруг старого `OtoTask`-API). `internal/core` чинится под свежую parity-фикстуру. Минимальные `internal/auth`, `internal/store`, `internal/hub`, `internal/httpapi` и `cmd/lineops-server` дают работающий HTTP+WS сервер. Полный перенос 54 команд и B2B-слоя — последующие планы.

**Tech Stack:** Go 1.27, `net/http`, `modernc.org/sqlite`, `golang.org/x/net/websocket` или `gorilla/websocket` (выбрать при реализации, один WS-пакет), Vitest для TS-фикстур.

**Spec:** `docs/superpowers/specs/2026-11-30-go-backend-migration-design.md`; контракт: `docs/go-migration-contract.md`.

## Global Constraints

- Один Go-модуль: `engine-go/`. Второго Go-дерева (`backend/`) не создавать.
- Go 1.22+; минимум зависимостей; SQLite без CGO (`modernc.org/sqlite`).
- Полный `vitest run` не запускать — только точечный `npx vitest run <один файл>`, `npx tsc --noEmit`, `npm run build`, `go test -race ./...`, `go vet ./...`.
- Бренд голосового помощника — **LineOps Copilot**; никаких упоминаний конкурентов.
- В коммитах никогда не добавлять `Co-Authored-By`. Не делать `git push`.
- Не удалять `server/`, `src/domain/`, `vite.engine.config.ts`, ветку `Rust` без явного подтверждения.
- Prod-режим: никакого дефолтного пользователя `lineops/lineops`; тайный генерируется при первом старте с выводом в лог.
- `/api/v1` в этом срезе: только `POST /api/v1/track` (строго авторизованный), `keys`, `webhooks`, `events`, `access`. Строки из `API_DOCS` — не запросы.

## Review Focus

- **Реальный `EngineState` из TS после команд:** несовпадение одного поля ломает `restore()` на фронте, но не ловится go-тестами без golden-фикстуры → Task 1, Task 2.
- **Устаревшая ETA-фикстура:** после обновления `eta_parity.json` Go-расчёт расходится на ~0.8 мин для ICE при том же расстоянии → Task 3.
- **SQLite-диалект миграций:** `--` комментарии и `BIGSERIAL`/`JSONB` из Postgres-скриптов не применяются → Task 5.
- **WS до авторизации:** неавторизованный клиент может слать `cmd` и получить состояние комнаты → Task 6.
- **Отзыв токенов и дедуп `cid`:** повторная команда меняет состояние дважды; отозванный JWT продолжает работать → Task 4, Task 7.

---

### Task 1: Golden-фикстура `EngineState` из живого TS

**Files:**
- Create: `src/services/__tests__/engineGoStateGolden.test.ts`
- Create: `engine-go/internal/engine/testdata/engine_state_golden.json` (генерируется тестом)

**Interfaces:**
- Produces: JSON-файл `{ source, snapshot, state }`, где `state` — объект из `ShiftEngine.getState()`, `snapshot` — из `ShiftEngine.snapshot()`.

- [ ] **Step 1: Написать тест, который генерирует и сверяет фикстуру**

Использовать детерминированный движок как в `src/engine/__tests__/ShiftEngine.test.ts` (`now: () => clock`, `rand: mulberry(42)`, `vi.spyOn(Math,'random')`). Команды: `RUN_SCENARIO aogDefect`, затем 20 вызовов `engine.advance(0.5)` с инкрементом часов. При `LINEOPS_UPDATE_GO=1` записать JSON в `engine-go/internal/engine/testdata/engine_state_golden.json`; иначе сверить `JSON.parse(файл)` с freshly-generated объектом через `toEqual`.

- [ ] **Step 2: Прогнать генерацию**

Run: `LINEOPS_UPDATE_GO=1 npx vitest run src/services/__tests__/engineGoStateGolden.test.ts`
Expected: PASS, файл создан. Повторить без `LINEOPS_UPDATE_GO=1` — PASS.

- [ ] **Step 3: Коммит**

`git add src/services/__tests__/engineGoStateGolden.test.ts engine-go/internal/engine/testdata/engine_state_golden.json && git commit -m "test: capture live TS EngineState golden fixture for Go parity"`

### Task 2: `internal/engine` — схема и Round-trip `Restore`

**Files:**
- Create: `engine-go/internal/engine/types.go`
- Create: `engine-go/internal/engine/restore.go`
- Test: `engine-go/internal/engine/restore_test.go`

**Interfaces:**
- Consumes: `engine_state_golden.json` из Task 1.
- Produces: `type Snapshot struct { V int; State State; ... }` с точными JSON-тегами из `src/engine/types.ts`; `func Restore(raw []byte) (*Engine, error)`; `func (e *Engine) State() State`; `type CommandType string` с константами для всех 54 типов.

- [ ] **Step 1: Написать падающий тест round-trip**

Тест читает `testdata/engine_state_golden.json`, снимает поле `snapshot` → `json.Unmarshal` в `Snapshot`, вызывает `Restore`, затем `json.Marshal(restored.State())` и сравнивает с исходным `state` через `assert.JSONEq` (или `reflect.DeepEqual` после нормализации). Обязательные поля для проверки: `regulation`, `faultCatalog`, `vehiclePool`, `weatherSpeeds`, `shiftOperators`, `partsStock`.

- [ ] **Step 2: Прогнать, убедиться в FAIL**

Run: `cd engine-go && go test ./internal/engine/...`
Expected: FAIL — пакет не существует либо несовпадение полей.

- [ ] **Step 3: Реализовать типы и Restore**

Описать Go-структуры по `src/engine/types.ts` с теми же именами полей и `json` тегами (включая `omitempty` там, где поле опционально в TS). `Restore` валидирует `v == 1`, копирует состояние без мутаций входного JSON и возвращает `*Engine`. Поля, которые пока не используются движком, хранить как `json.RawMessage`, чтобы не терять данные при round-trip.

- [ ] **Step 4: Прогнать тест**

Run: `cd engine-go && go test -race ./internal/engine/...`
Expected: PASS.

- [ ] **Step 5: Коммит**

`git add engine-go/internal/engine && git commit -m "feat(engine): TS-compatible EngineState schema and Restore round-trip"`

### Task 3: Починка ETA в `internal/core` под свежую фикстуру

**Files:**
- Modify: `engine-go/pkg/core/eta.go` (или перенести в `engine-go/internal/core/eta.go` с обновлением импортов)
- Test: `engine-go/pkg/core/dispatcher_test.go:19-49` (уже есть, сейчас красный)

**Interfaces:**
- Consumes: обновлённый `engine-go/pkg/core/testdata/eta_parity.json`.
- Produces: `func (g *AirfieldGraph) WorkerETA(w *Worker, standID string, weather WeatherMode) ETA` — сигнатура не меняется.

- [ ] **Step 1: Зафиксировать расхождение**

Run: `cd engine-go && go test ./pkg/core/... -run TestWorkerETA_MatchesTypeScript`
Expected: FAIL, например «Go 17.8 мин / 1388 м / PARKING_1, TS 17.0 мин / 1388 м / PARKING_1». Расстояние и `viaParkingId` совпадают — ошибка только во времени.

- [ ] **Step 2: Сравнить расчёт с TS**

Прочитать `src/services/dijkstra.ts` (функции расчёта пешего/vehicle leg и boarding) и `engine-go/pkg/core/eta.go:59-77`. Найти источник постоянного сдвига ~0.8 мин; константы погоды в `src/core/weather.ts` и `weather.go` уже совпадают.

- [ ] **Step 3: Исправить расчёт**

Изменить только формулу времени в Go; не менять формат фикстуры и не откатывать её.

- [ ] **Step 4: Прогнать тест**

Run: `cd engine-go && go test -race ./pkg/core/...`
Expected: PASS.

- [ ] **Step 5: Коммит**

`git add engine-go/pkg/core && git commit -m "fix(core): align ETA calculation with refreshed TS parity fixture"`

### Task 4: `internal/auth` — scrypt, JWT, seal

**Files:**
- Create: `engine-go/internal/auth/password.go`, `jwt.go`, `seal.go`
- Test: `engine-go/internal/auth/auth_test.go`

**Interfaces:**
- Produces: `func HashPassword(pass string) (string, error)`; `func VerifyPassword(stored, pass string) bool`; `func IssueJWT(claims Claims, secret []byte, ttl time.Duration) (string, error)`; `func ParseJWT(token string, secret []byte) (Claims, error)`; `func Seal(plain []byte, aad string, key []byte) (string, error)`; `func Open(sealed, aad string, key []byte) ([]byte, error)`.
- `Claims`: `Role, Login, Room, SID, Sub, JTI, Typ, WorkerID, Dev, DevName, DeviceID string`.

- [ ] **Step 1: Векторы совместимости**

Снять векторы из `server/auth.mjs` и `server/seal.mjs`: соль/хэш для пароля, HS256-токен с фиксированными claims, `enc1:`-строка с AAD `events.data`. Записать в тест как константы.

- [ ] **Step 2: Падающий тест**

`TestVerifyPassword_NodeVector`, `TestParseJWT_NodeVector`, `TestOpen_SealVector` — ожидают успешной проверки/разбора Node-векторов.

- [ ] **Step 3: Реализация**

scrypt N=16384 r=8 p=1 keylen=32, формат `scrypt$<16B hex salt>$<32B hex hash>`, constant-time compare; HS256 JWT с проверкой `typ` и времени; `enc1:` AES-256-GCM, AAD = имя поля, ключ из `LINEOPS_DATA_KEY` (64 hex или `scrypt(pass, "lineops-data-key-v1")`).

- [ ] **Step 4: Прогон**

Run: `cd engine-go && go test -race ./internal/auth/...`
Expected: PASS.

- [ ] **Step 5: Коммит**

`git add engine-go/internal/auth && git commit -m "feat(auth): byte-compatible scrypt, HS256 JWT and enc1 sealing"`

### Task 5: `internal/store` — SQLite-диалект и базовый `Store`

**Files:**
- Create: `engine-go/internal/store/store.go`, `sqlite.go`, `migrations/*.sql`
- Test: `engine-go/internal/store/sqlite_test.go`

**Interfaces:**
- Produces: `type Store interface { AddEvent(...); ListEvents(...) ; AddCommand(...); GetRoom(...); UpsertRoom(...); SaveChatMessage(...) }` — минимальный набор для среза; `func OpenSQLite(path string) (Store, error)`; миграции применяются при открытии.

- [ ] **Step 1: Падающий тест на копии БД**

Скопировать `data/lineops.db` в `t.TempDir()`, открыть через `OpenSQLite`, проверить, что все таблицы `001..006` видны и что существующая строка читается. Отдельный тест: пустая БД → миграции создают схему, включая `chat_messages` и `handled_cids`.

- [ ] **Step 2: Реализация**

`modernc.org/sqlite`, `PRAGMA journal_mode=WAL`, диалекты SQL отдельно от Postgres; никаких in-memory кэшей и FIFO с silent drop; каждая ошибка записи возвращается вызывающему.

- [ ] **Step 3: Прогон**

Run: `cd engine-go && go test -race ./internal/store/...`
Expected: PASS.

- [ ] **Step 4: Коммит**

`git add engine-go/internal/store && git commit -m "feat(store): SQLite Store with dialect-aware migrations and no silent drops"`

### Task 6: `internal/hub` — WS handshake, ready, тик

**Files:**
- Create: `engine-go/internal/hub/ws.go`, `room.go`
- Test: `engine-go/internal/hub/ws_test.go`

**Interfaces:**
- Consumes: `auth.ParseJWT`, `engine.Restore`, `store.Store`.
- Produces: `func RegisterWS(mux *http.ServeMux, rooms *RoomManager, secret []byte)`; `type RoomManager struct` с `Create/Get/Close`; `type ShiftHost` с `Tick()` (100 мс) и SLA-аудитом внутри тика.

- [ ] **Step 1: Падающий тест handshake**

Поднять `httptest.Server` с `RegisterWS`, подключиться как клиент, отправить `{"t":"auth","token":...}`, ожидать `{"t":"ready",...}`; затем проверить, что до auth сообщение `cmd` ничего не меняет и соединение закрывается с 4003 по таймауту.

- [ ] **Step 2: Реализация**

WS-апгрейд только на `/ws`; таймаут авторизации; role-based лимиты (desk 30/s burst 300, engineer 5/s burst 60); исходящий канал с backpressure; тик 100 мс с компактными кортежами `w,c,k`; SLA-аудит внутри тика; коды закрытия 4001/4003/4004/4009/4410/1008/1009. `easter_egg` не реализовывать.

- [ ] **Step 3: Прогон**

Run: `cd engine-go && go test -race ./internal/hub/...`
Expected: PASS.

- [ ] **Step 4: Коммит**

`git add engine-go/internal/hub && git commit -m "feat(hub): WS handshake, room manager and 100ms tick with in-tick SLA audit"`

### Task 7: `internal/httpapi` + `cmd/lineops-server` — живой сервер

**Files:**
- Create: `engine-go/cmd/lineops-server/main.go`, `engine-go/internal/httpapi/routes.go`
- Test: `engine-go/internal/httpapi/routes_test.go`

**Interfaces:**
- Consumes: `hub.RegisterWS`, `auth.HashPassword`, `store.OpenSQLite`.
- Produces: `func NewRouter(deps Deps) http.Handler` с путями `/api/health`, `/api/login`, `/api/register`, `/api/rooms`, `/api/rooms/close`, `/api/metrics`, `/ws`, static SPA fallback.

- [ ] **Step 1: Падающий HTTP-тест**

`httptest`: GET `/api/health` → 200 `{"ok":true,...}`; POST `/api/login` с неверными данными → 401 и конверт `{error, message, requestId}` с заголовком `X-Request-Id`; POST `/api/rooms` без авторизации → 401; GET `/api/metrics` → Prometheus text.

- [ ] **Step 2: Реализация**

`net/http` ServeMux (Go 1.22+ pattern matching), единый конверт ошибок, `X-Request-Id`, rate limit на логин/PIN, graceful shutdown по SIGTERM, статический SPA fallback на `dist/`. В prod при отсутствии `LINEOPS_PASSWORD` — сгенерировать пароль и вывести в лог, не создавая `lineops/lineops`.

- [ ] **Step 3: Прогон**

Run: `cd engine-go && go test -race ./... && go vet ./...`
Expected: PASS.

- [ ] **Step 4: Коммит**

`git add engine-go && git commit -m "feat(server): runnable Go binary with health, login, rooms, metrics and WS"`

### Task 8: Живой smoke и отчёт

**Files:**
- Create: `scripts/go-smoke.sh`

**Interfaces:**
- Consumes: собранный `cmd/lineops-server`.

- [ ] **Step 1: Сборка и запуск**

`cd engine-go && go build -o /tmp/opencode/lineops-server ./cmd/lineops-server`, запустить с тестовой БД в `/tmp/opencode`, port 18080.

- [ ] **Step 2: HTTP/WS проверка**

`curl` health/login/rooms; WS-клиент (небольшой Go test или `node -e` с `ws`) → `ready` + минимум один `tick`. Проверить, что фронт открывается (`curl /` → index.html) и `npx tsc --noEmit` проходит.

- [ ] **Step 3: Финальные команды**

Run: `cd engine-go && go test -race ./...`, `npx tsc --noEmit`, `npm run build`, точечный `npx vitest run src/services/__tests__/engineGoStateGolden.test.ts`.
Expected: всё PASS; отчёт содержит LOC по пакетам и список файлов, готовых к удалению после подтверждения.

- [ ] **Step 4: Коммит**

`git add scripts/go-smoke.sh && git commit -m "test: live HTTP/WS smoke script for Go server"`

---

## After This Plan

Следующие планы (по одному на подсистему): полный перенос 54 команд `EngineCommand`; `internal/store` + Postgres; `internal/hub` LineTime/роли/дедуп; HTTP-ручки `/api/shifts*`, `/api/timeline`, `/api/journal`; `internal/telegram`; зачистка инфраструктуры после подтверждения.
