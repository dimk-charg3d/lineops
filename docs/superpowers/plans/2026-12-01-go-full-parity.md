# LineOps Go Full Parity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Node server with the Go server while preserving the current UI, API/WS behavior, auth, PIN flows, storage and deployment.

**Architecture:** `engine-go/cmd/lineops-server` stays the single production binary. `internal/engine` and `internal/hub` remain the canonical shift state; `internal/httpapi` only maps HTTP/WS contracts; `internal/store` keeps SQLite/PostgreSQL compatibility. Node remains a test oracle until final parity, never a production runtime.

**Tech Stack:** Go 1.26, `net/http`, `gorilla/websocket`, `modernc.org/sqlite`, `pgx/v5`, React/TypeScript UI unchanged, Node 24 only for oracle tests.

**Spec:** `docs/superpowers/specs/2026-12-01-go-full-parity-design.md`

## Global Constraints

- Do not change the React/TypeScript UI, screen layout, or user-facing copy.
- The Go server must be the only production runtime; no Node process and no dual-write.
- Preserve all `/api/*`, all 94 method/path entries in `/api/v1`, `/ws`, static routes, HTTP statuses, error codes, scopes, idempotency and aliases.
- Preserve `LINEOPS_OPEN_STAND`, `LINEOPS_REGISTRATION`, `LINEOPS_DOCS`, `LINEOPS_ENGINEER_PIN`, `LINEOPS_VERSION`, `LINEOPS_BUILT_AT`.
- `LINEOPS_JWT_SECRET` is optional: without it Go must match Node's per-process key behavior.
- Never run tests against the real `data/lineops.db`; copy it to a temporary directory first.
- Keep `server/`, the TS engine and desktop fallback until the final parity gate and a separate deletion approval.
- Every task ends with the focused test passing and a local commit.
- Performance is not an acceptance criterion; measure it after parity.

## Review Focus

- Shift lead registration with `create: true` must return a shift code and PIN; a dispatcher must join with `room + pin` and get `bad_shift_pin` on a wrong PIN.
- Engineer login with `workerId + PIN` must issue an `ENGINEER` token and reject unknown workers without changing the generic login error.
- `/api/account/check` must return `shifts: [{code, lead}]`, not strings; the UI reads `shifts[0].code`.
- `/api/health` must expose `version` and `builtAt`; `deploy/deploy.sh` fails when `version` is absent.
- Every `/api/v1` entry, including `/api/v1/road_block` aliases and repeated idempotency keys, must match Node; missing routes must fail the parity test before deployment.

---

## File Structure

- `scripts/contract/route-inventory.mjs` — extracts Node route inventory from `server/app.mjs` and `server/integration/api.mjs`; writes `scripts/contract/route-inventory.json`.
- `engine-go/internal/httpapi/contract_inventory_test.go` — asserts the inventory contains all Node routes and aliases.
- `engine-go/internal/httpapi/shift_access.go` — persisted `room_access` PIN/member state, PIN generation and validation.
- `engine-go/internal/httpapi/login_flow.go` — `enterShift`, `shiftsOf`, `parseShiftID`, engineer authentication.
- `engine-go/internal/httpapi/runtime.go` — env-backed `RuntimeConfig` and defaults.
- `engine-go/internal/httpapi/health.go` — health response fields and room counters.
- `engine-go/internal/httpapi/v1_helpers.go` — shared v1 auth/room/JSON helpers.
- `engine-go/internal/httpapi/v1_identity.go`, `v1_calls.go`, `v1_workers.go`, `v1_faults.go`, `v1_parts.go`, `v1_vehicles.go`, `v1_admin.go` — route groups.
- `engine-go/internal/store/postgres_migrations.go` — Node-compatible PostgreSQL migrations and ledger.
- `engine-go/internal/store/migrations/*.sql` — SQLite migration parity.
- `LineOps.sh`, `scripts/desktop/build-desktop.mjs`, `electron-builder.json`, `desktop/embeddedServer.cjs` — Go runtime switching.
- `.github/workflows/images.yml`, `Dockerfile`, `docker-compose.yml` — CI, image and env wiring.
- `scripts/contract/check-ci.mjs` — asserts CI builds `cmd/lineops-server` and never packages Node for production.
- `scripts/contract/ui-smoke.mjs` — Playwright smoke for login, shift creation, engineer login and WS against the Go server; skips when Playwright/Chromium is unavailable.

---

### Task 1: Route inventory and contract baseline

**Files:**
- Create: `scripts/contract/route-inventory.mjs`
- Create: `scripts/contract/route-inventory.json`
- Create: `engine-go/internal/httpapi/contract_inventory_test.go`

**Interfaces:**
- Consumes: source files `server/app.mjs` and `server/integration/api.mjs`.
- Produces: `route-inventory.json` with `{ "api": string[], "v1": string[], "ws": string[] }`, where each entry is `"METHOD /path"`.

- [ ] **Step 1: Write the failing inventory test**

```go
func TestRouteInventoryIncludesAllNodeRoutes(t *testing.T) {
	raw, err := os.ReadFile("../../../scripts/contract/route-inventory.json")
	if err != nil { t.Fatal(err) }
	var inv struct {
		API []string `json:"api"`
		V1  []string `json:"v1"`
		WS  []string `json:"ws"`
	}
	if err := json.Unmarshal(raw, &inv); err != nil { t.Fatal(err) }
	if len(inv.V1) != 94 { t.Fatalf("v1 routes = %d, want 94", len(inv.V1)) }
	for _, want := range []string{
		"GET /api/v1/calls",
		"POST /api/v1/calls",
		"POST /api/v1/road_block",
		"DELETE /api/v1/road-blocks/{id}",
		"GET /api/v1/workers/{id}",
	} {
		if !slices.Contains(inv.V1, want) { t.Errorf("missing %s", want) }
	}
	if len(inv.API) == 0 || len(inv.WS) == 0 { t.Fatal("api/ws inventory is empty") }
}
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd engine-go && go test ./internal/httpapi -run TestRouteInventoryIncludesAllNodeRoutes -v`
Expected: FAIL because `route-inventory.json` does not exist.

- [ ] **Step 3: Implement the inventory script**

`scripts/contract/route-inventory.mjs` reads both Node files and extracts:
- `R('METHOD', '/api/v1/...', ...)` entries from `server/integration/api.mjs`;
- `{ method: 'METHOD', path: '/api/...' }` entries from `server/app.mjs`;
- WS frame names from the `docs/go-migration-contract.md` contract or `server/app.mjs` literals.

Write deterministic JSON with sorted entries to `scripts/contract/route-inventory.json`.

- [ ] **Step 4: Generate the fixture and run the test**

Run: `node scripts/contract/route-inventory.mjs > scripts/contract/route-inventory.json`
Run: `cd engine-go && go test ./internal/httpapi -run TestRouteInventoryIncludesAllNodeRoutes -v`
Expected: PASS, with 94 `/api/v1` entries.

- [ ] **Step 5: Commit**

```bash
git add scripts/contract/route-inventory.mjs scripts/contract/route-inventory.json engine-go/internal/httpapi/contract_inventory_test.go
git commit -m "test: add Node route inventory contract baseline"
```

---

### Task 2: Persisted shift access and PINs

**Files:**
- Create: `engine-go/internal/httpapi/shift_access.go`
- Create: `engine-go/internal/httpapi/shift_access_test.go`

**Interfaces:**
- Consumes: `deps.Store.GetMeta/SetMeta`, `store.AADMetaValue`.
- Produces:
  - `const shiftAccessMetaKey = "room_access"`
  - `type shiftAccessEntry struct { Pin string `json:"pin"`; Members []string `json:"members"` }`
  - `func newShiftPin() string`
  - `func validShiftPin(pin string) bool`
  - `func (d *deps) loadShiftAccess() (map[string]shiftAccessEntry, error)`
  - `func (d *deps) saveShiftAccess(map[string]shiftAccessEntry) error`
  - `func (d *deps) openShiftAccess(code, login, pin string) (shiftAccessEntry, error)`
  - `func (d *deps) isShiftMember(code, login string) bool`
  - `func (d *deps) grantShiftMember(code, login string) error`

- [ ] **Step 1: Write the failing test**

```go
func TestShiftAccessRoundTrip(t *testing.T) {
	d := testDeps(t)
	got, err := d.openShiftAccess("K7Q2", "chief", "2468")
	if err != nil || got.Pin != "2468" || len(got.Members) != 1 { t.Fatalf("open = %+v, err=%v", got, err) }
	if !d.isShiftMember("K7Q2", "chief") { t.Fatal("chief must be a member") }
	generated, err := d.openShiftAccess("NEXT", "disp", "")
	if err != nil || !regexp.MustCompile(`^\d{6}$`).MatchString(generated.Pin) { t.Fatalf("generated = %+v, err=%v", generated, err) }
	if _, err := d.openShiftAccess("BAD", "disp", "12"); err == nil { t.Fatal("2-digit PIN must fail") }
}
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd engine-go && go test ./internal/httpapi -run TestShiftAccessRoundTrip -v`
Expected: FAIL because `openShiftAccess` is undefined.

- [ ] **Step 3: Implement shift access storage**

Store JSON under `room_access` using `GetMeta`/`SetMeta`; an empty PIN becomes `newShiftPin()`, a non-empty PIN must match `^\d{4,8}$`. Preserve member lists and deduplicate members.

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd engine-go && go test ./internal/httpapi -run TestShiftAccessRoundTrip -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add engine-go/internal/httpapi/shift_access.go engine-go/internal/httpapi/shift_access_test.go
git commit -m "feat: add persisted shift access and PIN handling"
```

---

### Task 3: Shift creation and room+PIN login

**Files:**
- Create: `engine-go/internal/httpapi/login_flow.go`
- Create: `engine-go/internal/httpapi/login_flow_test.go`
- Modify: `engine-go/internal/httpapi/auth.go:109-203`
- Modify: `engine-go/internal/httpapi/auth.go:280-313`
- Modify: `engine-go/internal/httpapi/routes_test.go:352-389` — replace the old `TestRegisterRejectsShiftLeadAndAllowsDispatcher` with the new contract test.
- Modify: `engine-go/internal/httpapi/rooms.go:156-164` — `/api/shift/access` reads the stored PIN and members from Task 2.
- Test: `engine-go/internal/httpapi/shift_access_test.go` — assert stored PIN/members are exposed by the handler.

**Interfaces:**
- Consumes: Task 2 `openShiftAccess`, `isShiftMember`, `grantShiftMember`.
- Produces:
  - `type enteredShift struct { Room string; Pin string; Resumed string; From string }`
  - `type apiError struct { Status int; Code string }`
  - `func (d *deps) enterShift(login, role string, body credentials) (enteredShift, *apiError)`
  - `func (d *deps) shiftsOf(login string) []map[string]any`

- [ ] **Step 1: Write the failing tests**

```go
func TestRegisterShiftLeadCreatesShiftWithPin(t *testing.T) {
	srv := testServer(t, testDeps(t))
	resp := postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true,"pin":"2468"}`, nil)
	if resp.StatusCode != http.StatusOK { t.Fatalf("status = %d", resp.StatusCode) }
	var body map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&body)
	if body["role"] != "SHIFT_LEAD" || body["pin"] != "2468" || body["room"] == "" { t.Fatalf("body = %v", body) }
}

func TestDispatcherJoinsShiftByPin(t *testing.T) {
	srv := testServer(t, testDeps(t))
	lead := postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true,"pin":"2468"}`, nil)
	var leadBody map[string]any
	_ = json.NewDecoder(lead.Body).Decode(&leadBody)
	room, _ := leadBody["room"].(string)
	if room == "" { t.Fatal("lead room is empty") }

	wrong := postJSON(t, srv, "/api/register", `{"login":"disp","password":"password1","role":"DISPATCHER","room":"`+room+`","pin":"0000"}`, nil)
	if wrong.StatusCode != http.StatusForbidden { t.Fatalf("wrong pin status = %d", wrong.StatusCode) }
	var wrongBody map[string]any
	_ = json.NewDecoder(wrong.Body).Decode(&wrongBody)
	if wrongBody["error"] != "bad_shift_pin" { t.Fatalf("wrong pin error = %v", wrongBody["error"]) }

	ok := postJSON(t, srv, "/api/register", `{"login":"disp","password":"password1","role":"DISPATCHER","room":"`+room+`","pin":"2468"}`, nil)
	if ok.StatusCode != http.StatusOK { t.Fatalf("join status = %d", ok.StatusCode) }
}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd engine-go && go test ./internal/httpapi -run 'TestRegisterShiftLeadCreatesShiftWithPin|TestDispatcherJoinsShiftByPin' -v`
Expected: FAIL because `SHIFT_LEAD` is rejected.

- [ ] **Step 3: Implement `enterShift` and wire register/login**

Replace the unconditional `SHIFT_LEAD` rejection in `auth.go:131-140` with:
- `body.Room != ""`: find the room; if the login is not a member, verify `body.Pin` against `openShiftAccess` and grant membership; return `410 room_closed` or `403 bad_shift_pin`.
- `body.Create == true`: only `SHIFT_LEAD`; create a room, `openShiftAccess(code, login, body.Pin)`, return the PIN.
- `body.Resume` / existing owned room: reuse it.
- Dispatcher with no room and no create: `409 shift_required`.
- Registration with `role: SHIFT_LEAD` and `create: true` must be allowed.
- Replace `TestRegisterRejectsShiftLeadAndAllowsDispatcher` in `routes_test.go` with a test that requires `SHIFT_LEAD` creation to succeed.

`shiftsOf` returns `[]map[string]any{{"code": code, "lead": owner == login}}` for open rooms owned by the login; login `lineops` sees all rooms.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd engine-go && go test ./internal/httpapi -run 'TestRegisterShiftLeadCreatesShiftWithPin|TestDispatcherJoinsShiftByPin' -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add engine-go/internal/httpapi/login_flow.go engine-go/internal/httpapi/login_flow_test.go engine-go/internal/httpapi/auth.go
git commit -m "feat: support shift lead creation and room PIN login"
```

---

### Task 4: Engineer login by worker ID and PIN

**Files:**
- Modify: `engine-go/internal/httpapi/login_flow.go`
- Create: `engine-go/internal/httpapi/engineer_login_test.go`

**Interfaces:**
- Consumes: `hub.RoleEngineer`, `d.Rooms.Get`, `room.Host.HasWorker`, Task 2 `openShiftAccess`.
- Produces:
  - `type shiftID struct { Room string; WorkerID string; Lead bool }`
  - `func parseShiftID(raw string) (shiftID, bool)`
  - `func (d *deps) engineerPin() string`

- [ ] **Step 1: Write the failing tests**

```go
func TestParseShiftID(t *testing.T) {
	got, ok := parseShiftID("K7Q2-B1-07")
	if !ok || got.Room != "K7Q2" || got.WorkerID != "w-b1-07" { t.Fatalf("got = %+v", got) }
	got, ok = parseShiftID("k7q2 b1 7")
	if !ok || got.WorkerID != "w-b1-07" { t.Fatalf("got = %+v", got) }
}

func TestEngineerLoginWithEngineerPin(t *testing.T) {
	t.Setenv("LINEOPS_ENGINEER_PIN", "demo")
	srv := testServer(t, testDeps(t))
	lead := postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true}`, nil)
	var leadBody map[string]any
	_ = json.NewDecoder(lead.Body).Decode(&leadBody)
	room, _ := leadBody["room"].(string)
	if room == "" { t.Fatal("lead room is empty") }

	resp := postJSON(t, srv, "/api/login", `{"login":"w1","password":"demo","room":"`+room+`"}`, nil)
	if resp.StatusCode != http.StatusOK { t.Fatalf("engineer login status = %d", resp.StatusCode) }
	var body map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&body)
	if body["role"] != "ENGINEER" || body["workerId"] != "w1" { t.Fatalf("body = %v", body) }
}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd engine-go && go test ./internal/httpapi -run 'TestParseShiftID|TestEngineerLoginWithEngineerPin' -v`
Expected: FAIL because engineer login is not implemented.

- [ ] **Step 3: Implement engineer authentication**

- Parse `body.Login` as `K7Q2-B1-07` or accept a raw worker ID plus `body.Room`.
- Resolve the room and worker with `room.Host.HasWorker`.
- Accept `LINEOPS_ENGINEER_PIN` or the room PIN.
- Issue claims `{Role: hub.RoleEngineer, Login: workerID, WorkerID: workerID, Room: code, ...device}`.
- Use constant-time comparison and a dummy password hash for unknown workers.
- If `LINEOPS_ENGINEER_PIN` is unset, generate and persist `engineer_pin` under `meta` once.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd engine-go && go test ./internal/httpapi -run 'TestParseShiftID|TestEngineerLoginWithEngineerPin' -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add engine-go/internal/httpapi/login_flow.go engine-go/internal/httpapi/engineer_login_test.go
git commit -m "feat: add engineer PIN authentication"
```

---

### Task 5: Runtime flags, health and account shape

**Files:**
- Create: `engine-go/internal/httpapi/runtime.go`
- Create: `engine-go/internal/httpapi/health.go`
- Modify: `engine-go/internal/httpapi/router.go:30-50,83-208`
- Modify: `engine-go/internal/httpapi/auth.go:280-313`
- Modify: `engine-go/internal/httpapi/rooms.go:21-40,556-581`
- Modify: `engine-go/internal/httpapi/routes_test.go:79-88`
- Modify: `engine-go/internal/httpapi/routes_slice3_test.go:42-50`
- Create: `engine-go/internal/httpapi/runtime_test.go`

**Interfaces:**
- Produces:
  - `type RuntimeConfig struct { OpenStand bool; Registration bool; Docs bool; Version string; BuiltAt string; EngineerPIN string; MaxRooms int }`
  - `func RuntimeFromEnv() RuntimeConfig`
  - `Deps.Runtime RuntimeConfig`
  - `func (d *deps) healthCounts() (engineers, desks int)`

- [ ] **Step 1: Write the failing tests**

```go
func TestHealthIncludesRuntimeFields(t *testing.T) {
	d := testDeps(t)
	d.Runtime = RuntimeConfig{OpenStand: true, Registration: true, Docs: false, Version: "abc1234", BuiltAt: "2026-12-01T00:00:00Z", MaxRooms: 5}
	srv := testServer(t, d)
	resp, _ := http.Get(srv.URL + "/api/health")
	// decode; assert openStand=true, registration=true, version=abc1234, builtAt non-empty, rooms=0, maxRooms=5.
}

func TestAccountCheckReturnsShiftObjects(t *testing.T) {
	// Create a shift for lineops; POST /api/account/check; assert shifts[0].code and shifts[0].lead.
}

func TestDocsDisabled(t *testing.T) {
	d := testDeps(t); d.Runtime.Docs = false
	resp, _ := http.Get(testServer(t, d).URL + "/api/docs")
	if resp.StatusCode != http.StatusNotFound { t.Fatalf("status = %d", resp.StatusCode) }
}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd engine-go && go test ./internal/httpapi -run 'TestHealthIncludesRuntimeFields|TestAccountCheckReturnsShiftObjects|TestDocsDisabled' -v`
Expected: FAIL because runtime fields are missing.

- [ ] **Step 3: Implement runtime config and response changes**

- `RuntimeFromEnv` reads the exact env names from Global Constraints.
- `NewRouter` uses `Runtime` for `/api/health`, registration gate, docs gate and `MaxRooms`.
- `accountCheck` returns `shiftsOf(login)`.
- `health` returns `ok`, `openStand`, `registration`, `version`, `builtAt`, `rooms`, `maxRooms`, `engineers`, `desks`, `uptimeSec`.
- Set `Runtime: RuntimeConfig{Registration: true, Docs: true}` in existing test helpers so old tests keep working.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd engine-go && go test ./internal/httpapi -run 'TestHealthIncludesRuntimeFields|TestAccountCheckReturnsShiftObjects|TestDocsDisabled' -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add engine-go/internal/httpapi/runtime.go engine-go/internal/httpapi/health.go engine-go/internal/httpapi/router.go engine-go/internal/httpapi/auth.go engine-go/internal/httpapi/rooms.go engine-go/internal/httpapi/routes_test.go engine-go/internal/httpapi/routes_slice3_test.go engine-go/internal/httpapi/runtime_test.go
git commit -m "feat: add runtime flags and parity health contract"
```

---

### Task 6: SQLite and PostgreSQL migration parity

**Files:**
- Modify: `engine-go/internal/store/sqlite.go:16-31,128-178`
- Create: `engine-go/internal/store/postgres_migrations.go`
- Modify: `engine-go/internal/store/postgres.go:58-82`
- Modify: `engine-go/internal/store/store.go:130-162`
- Modify: `engine-go/internal/store/sqlite.go` and `postgres.go` for `ListOpenRooms`
- Modify: `engine-go/internal/hub/ws.go` for `Options.MaxRooms`
- Modify: `engine-go/internal/hub/room.go` for `RestoreAll` and Node-style eviction
- Modify: `engine-go/internal/httpapi/router.go` to pass `Runtime.MaxRooms` into `hub.Options`
- Modify: `engine-go/cmd/lineops-server/main.go:92-104`
- Create: `engine-go/internal/store/postgres_migrations_test.go`
- Create: `engine-go/internal/store/restore_test.go`
- Create: `engine-go/internal/hub/capacity_test.go`

**Interfaces:**
- Consumes: existing `server/migrations/001..006`, existing snapshots, Task 2 `shift_access`.
- Produces:
  - `var postgresMigrationStatements []string`
  - `func (s *postgresStore) migrate() error` applying `CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, and a `schema_migrations` ledger.
  - `ListOpenRooms() ([]Room, error)` on `Store`.
  - `func (m *RoomManager) RestoreAll(st store.Store, fallbackSnapshot []byte) error` restoring every open room from its latest snapshot.

- [ ] **Step 1: Write the failing tests**

```go
func TestSQLiteExistingDBSmoke(t *testing.T) {
	// Copy data/lineops.db to t.TempDir(), open with store.OpenSQLite,
	// assert PRAGMA table_info(chat_messages) has edited, edited_at,
	// deleted_for_everyone, reactions; skip when data/lineops.db is absent.
}

func TestPostgresMigrationLedger(t *testing.T) {
	// Skip unless TEST_DATABASE_URL is set.
	// OpenPostgres, then SELECT version FROM schema_migrations and assert 001..007.
}

func TestRestoreAllOpenRooms(t *testing.T) {
	// Create two rooms in a temp SQLite store: one open with a snapshot,
	// one closed. RestoreAll must restore only the open room.
	// A room+pin login against the restored manager must not return 410.
}

func TestRoomCapacityEvictsIdleRoom(t *testing.T) {
	// MaxRooms: 1. Create room A with no desks, then room B.
	// A must be closed with reason "evicted" and B must be live.
	// With a desk client in A, creating B must return "no free rooms".
}
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd engine-go && go test ./internal/store ./internal/hub -run 'TestSQLiteExistingDBSmoke|TestPostgresMigrationLedger|TestRestoreAllOpenRooms|TestRoomCapacityEvictsIdleRoom' -v`
Expected: FAIL on missing columns/ledger, or fail because `ListOpenRooms`/`RestoreAll`/capacity eviction are undefined; PostgreSQL test skips without `TEST_DATABASE_URL`.

- [ ] **Step 3: Implement PostgreSQL migrations and open-room restore**

Move the SQLite-compatible migration statements into `postgres_migrations.go`:
- create all tables from `server/migrations/001..006`;
- add the Go-only `007` chat update columns (`edited`, `edited_at`, `deleted_for_everyone`, `reactions`);
- use `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` for `rooms.summary`, `rooms.owner`, and the chat update columns;
- insert each version into `schema_migrations` in a transaction;
- keep every statement idempotent for existing Node-created databases.

Add restore parity:
- `Store.ListOpenRooms() ([]Room, error)` returns rooms with `closed_at IS NULL`, newest first;
- `RoomManager.RestoreAll(st, fallbackSnapshot)` calls `Reopen` for each open code, logs a failure for one room and continues the rest;
- `cmd/lineops-server/main.go` calls `rooms.RestoreAll(st, snapshot)` before `NewRouter`;
- add a test that a restored room accepts `room + pin` login instead of `410 room_closed`.

Add Node-style capacity parity:
- `hub.Options.MaxRooms` defaults to 5; `NewRouter` passes `Runtime.MaxRooms` into the room manager.
- Before creating a room, `RoomManager` closes the oldest open room with zero desk clients (`DISPATCHER`/`SHIFT_LEAD`) and reason `evicted`; if every room has a desk client, it returns `no free rooms`.
- Track `Room.LastDeskAt` or read it from the store so the eviction choice is deterministic.
- Add a test with `MaxRooms: 1`: a second idle room evicts the first; with a desk client in the first, the second create returns `no free rooms`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd engine-go && go test ./internal/store ./internal/hub -run 'TestSQLiteExistingDBSmoke|TestPostgresMigrationLedger|TestRestoreAllOpenRooms|TestRoomCapacityEvictsIdleRoom' -v`
Expected: PASS on SQLite; PostgreSQL test skips without `TEST_DATABASE_URL`.

- [ ] **Step 5: Commit**

```bash
git add engine-go/internal/store/sqlite.go engine-go/internal/store/postgres_migrations.go engine-go/internal/store/postgres.go engine-go/internal/store/store.go engine-go/internal/store/postgres_migrations_test.go engine-go/internal/store/restore_test.go engine-go/internal/hub/ws.go engine-go/internal/hub/room.go engine-go/internal/hub/capacity_test.go engine-go/internal/httpapi/router.go engine-go/cmd/lineops-server/main.go engine-go/internal/store/migrations
git commit -m "feat: align storage, restore and room capacity with Node"
```

---

### Task 7: v1 helpers and identity/reference routes

**Files:**
- Create: `engine-go/internal/httpapi/v1_helpers.go`
- Create: `engine-go/internal/httpapi/v1_identity.go`
- Create: `engine-go/internal/httpapi/v1_identity_test.go`
- Modify: `engine-go/internal/httpapi/router.go:167-179`

**Interfaces:**
- Consumes: existing `v1Auth`, `d.Rooms`, `d.Store`, `d.access`.
- Produces:
  - `func (d *deps) v1Room(w http.ResponseWriter, r *http.Request, allowAPIKey bool) (*hub.Room, auth.Claims, bool)`
  - `func (d *deps) v1JSON(w http.ResponseWriter, status int, body any)`
  - `func (d *deps) registerV1Identity(mux *http.ServeMux)`

Register: `GET /api/v1/me`, `GET /api/v1/reference`, `GET /api/v1/shift`, `GET /api/v1/shift/report`, `GET /api/v1/shift/journal`, `GET /api/v1/shifts`, `GET /api/v1/shifts/{code}`, `GET /api/v1/shifts/{code}/journal`, `PUT /api/v1/shift/weather`, `GET/PATCH /api/v1/regulation`, `GET/PATCH /api/v1/vehicle-parks`.

- [ ] **Step 1: Write the failing test table**

```go
func TestV1IdentityRequiresAuthAndReturnsShapes(t *testing.T) {
	// Unauthenticated GET /api/v1/me -> 401.
	// Authenticated GET /api/v1/reference -> 200 with items/total/nextCursor or the Node shape.
	// GET /api/v1/shift -> 200 for a room member; 403/404 for a foreign room.
}
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd engine-go && go test ./internal/httpapi -run TestV1IdentityRequiresAuthAndReturnsShapes -v`
Expected: FAIL because the routes are not registered.

- [ ] **Step 3: Implement the helper and identity handlers**

Use `v1Auth` with API-key support, resolve the room from claims or `x-room`, and call `room.Host.State()`/`room.Host.Engine()` rather than duplicating state. Match Node's `{items,total,nextCursor}` list envelope.

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd engine-go && go test ./internal/httpapi -run TestV1IdentityRequiresAuthAndReturnsShapes -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add engine-go/internal/httpapi/v1_helpers.go engine-go/internal/httpapi/v1_identity.go engine-go/internal/httpapi/v1_identity_test.go engine-go/internal/httpapi/router.go
git commit -m "feat: add v1 identity and reference routes"
```

---

### Task 8: Calls, crew, MCC, CRS and deferred routes

**Files:**
- Create: `engine-go/internal/httpapi/v1_calls.go`
- Create: `engine-go/internal/httpapi/v1_calls_test.go`
- Modify: `engine-go/internal/httpapi/router.go` to call `d.registerV1Calls(mux)`

**Interfaces:**
- Consumes: `v1Room`, `room.Host.DispatchJSON`, `engine.Cmd*` constants.
- Produces: handlers for `GET/POST /api/v1/calls`, `/calls/preview`, `/calls/{id}`, `/calls/{id}/decision`, `/crs`, `/cancel`, `/priority`, `/assign`, `/complete`, `/finding`, `/mcc`, `/required-crew`, `/crew/{worker}/accept|decline|withdraw|aog|remove`, `GET /api/v1/deferred`, `GET /api/v1/crs/{code}`.

- [ ] **Step 1: Write the failing contract tests**

```go
func TestV1CallsContract(t *testing.T) {
	// POST /api/v1/calls with a valid stand -> 201/200 and call object.
	// POST /api/v1/calls/preview -> 200 with crew/ETA.
	// GET /api/v1/calls/{id} -> 200; unknown id -> 404.
	// POST /api/v1/calls/{id}/cancel -> state CANCELLED.
	// Duplicate Idempotency-Key -> same call id.
}
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd engine-go && go test ./internal/httpapi -run TestV1CallsContract -v`
Expected: FAIL because `/api/v1/calls` is not registered.

- [ ] **Step 3: Implement the handlers**

Map each route to the existing engine commands; return `409` for invalid state transitions and `403` for missing scopes. Reuse `commandStatus`-equivalent error mapping from Node `api.mjs`. Implement idempotency using the existing `handled_cids` store or a `v1_idempotency` meta index with a 24-hour TTL.

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd engine-go && go test ./internal/httpapi -run TestV1CallsContract -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add engine-go/internal/httpapi/v1_calls.go engine-go/internal/httpapi/v1_calls_test.go engine-go/internal/httpapi/router.go
git commit -m "feat: add v1 calls and crew routes"
```

---

### Task 9: Workers, track, stands and road blocks

**Files:**
- Create: `engine-go/internal/httpapi/v1_workers.go`
- Create: `engine-go/internal/httpapi/v1_workers_test.go`
- Modify: `engine-go/internal/httpapi/router.go` to call `d.registerV1Workers(mux)`

**Interfaces:**
- Consumes: `v1Room`, `engine.CmdGPSFix`, `room.Host.State`, `room.Host.DispatchJSON`.
- Produces: `GET/POST /api/v1/workers`, `GET/PATCH/DELETE /api/v1/workers/{id}`, `POST /api/v1/workers/positions`, `POST /api/v1/track`, `GET /api/v1/stands`, `POST /api/v1/stands/off-stand`, `DELETE /api/v1/stands/off-stand/{id}`, `GET/POST/DELETE /api/v1/road-blocks`, `GET/POST /api/v1/road-blocks/telematics`, aliases `GET/POST /api/v1/road_block`, `DELETE /api/v1/road_block/{id}`.

- [ ] **Step 1: Write the failing tests**

```go
func TestV1WorkersAndRoadBlockAliases(t *testing.T) {
	// GET /api/v1/workers -> items contain worker id/name.
	// POST /api/v1/track with a GPS point -> applied >= 1.
	// POST /api/v1/road_block and POST /api/v1/road-blocks both create a block.
	// DELETE /api/v1/road_block/{id} removes it.
}
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd engine-go && go test ./internal/httpapi -run TestV1WorkersAndRoadBlockAliases -v`
Expected: FAIL because the routes are missing.

- [ ] **Step 3: Implement the handlers and aliases**

Both road-block spellings must use one handler. Preserve Node's status codes for unknown workers, stands and closures. GPS writes must go through `DispatchJSON`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd engine-go && go test ./internal/httpapi -run TestV1WorkersAndRoadBlockAliases -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add engine-go/internal/httpapi/v1_workers.go engine-go/internal/httpapi/v1_workers_test.go engine-go/internal/httpapi/router.go
git commit -m "feat: add v1 workers, track and road blocks"
```

---

### Task 10: Faults and requests

**Files:**
- Create: `engine-go/internal/httpapi/v1_faults.go`
- Create: `engine-go/internal/httpapi/v1_faults_test.go`
- Modify: `engine-go/internal/httpapi/router.go` to call `d.registerV1Faults(mux)`

**Interfaces:**
- Consumes: `v1Room`, `engine.CmdSubmitRequest`, `room.Host.State().Requests`.
- Produces: `GET/POST /api/v1/faults`, `POST /api/v1/faults/import`, `GET/PATCH/DELETE /api/v1/faults/{id}`, `GET/POST /api/v1/requests`, `GET /api/v1/requests/{id}`, `POST /api/v1/requests/{id}/accept|reject`.

- [ ] **Step 1: Write the failing tests**

```go
func TestV1FaultsAndRequests(t *testing.T) {
	// POST /api/v1/faults with a valid fault -> 201/200.
	// GET /api/v1/faults -> items include the new fault.
	// POST /api/v1/requests with externalRef -> 201; duplicate externalRef -> same id.
	// POST /api/v1/requests/{id}/accept -> call created.
}
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd engine-go && go test ./internal/httpapi -run TestV1FaultsAndRequests -v`
Expected: FAIL because routes are missing.

- [ ] **Step 3: Implement fault and request handlers**

Preserve Node's idempotency and `unknown_request`/`unknown_task` statuses; request acceptance must create a call through the engine, not directly mutate a list.

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd engine-go && go test ./internal/httpapi -run TestV1FaultsAndRequests -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add engine-go/internal/httpapi/v1_faults.go engine-go/internal/httpapi/v1_faults_test.go engine-go/internal/httpapi/router.go
git commit -m "feat: add v1 faults and requests"
```

---

### Task 11: Parts, stock, deliveries and shuttles

**Files:**
- Create: `engine-go/internal/httpapi/v1_parts.go`
- Create: `engine-go/internal/httpapi/v1_parts_test.go`
- Modify: `engine-go/internal/httpapi/router.go` to call `d.registerV1Parts(mux)`

**Interfaces:**
- Consumes: `v1Room`, `room.Host.State()`, `engine` parts/store views.
- Produces: `GET /api/v1/parts`, `/parts/stores`, `/parts/items`, `/parts/items/{part}`, `PATCH /api/v1/parts/items/{part}`, `GET /api/v1/parts/deliveries`, `GET /api/v1/shuttles`, `/shuttles/{id}`, `PUT /api/v1/parts/stock`, `POST /api/v1/parts/stock/movements`.

- [ ] **Step 1: Write the failing tests**

```go
func TestV1PartsAndStock(t *testing.T) {
	// GET /api/v1/parts -> stores/items shape.
	// PUT /api/v1/parts/stock -> 200 and updated quantity.
	// POST /api/v1/parts/stock/movements with a negative delta below zero -> rejected item.
	// GET /api/v1/shuttles -> items array.
}
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd engine-go && go test ./internal/httpapi -run TestV1PartsAndStock -v`
Expected: FAIL because routes are missing.

- [ ] **Step 3: Implement parts and shuttle handlers**

Preserve Node's `applied/rejected` batch envelope, `insufficient_stock`, `unknown_store`, `unknown_part` and `bad_delta` errors. Do not invent a separate stock model if the engine already exposes one.

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd engine-go && go test ./internal/httpapi -run TestV1PartsAndStock -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add engine-go/internal/httpapi/v1_parts.go engine-go/internal/httpapi/v1_parts_test.go engine-go/internal/httpapi/router.go
git commit -m "feat: add v1 parts and stock routes"
```

---

### Task 12: Vehicles, anomalies, alerts and events

**Files:**
- Create: `engine-go/internal/httpapi/v1_vehicles.go`
- Create: `engine-go/internal/httpapi/v1_vehicles_test.go`
- Modify: `engine-go/internal/httpapi/router.go` to call `d.registerV1Vehicles(mux)`

**Interfaces:**
- Consumes: `v1Room`, `room.Host.State()`, `d.Store.ListEvents`.
- Produces: `GET /api/v1/vehicles`, `/vehicles/availability`, `/vehicles/{callsign}`, `/anomalies`, `/alerts`, `/events`.

- [ ] **Step 1: Write the failing tests**

```go
func TestV1VehiclesAndEvents(t *testing.T) {
	// GET /api/v1/vehicles -> items array.
	// GET /api/v1/vehicles/availability -> grouped list.
	// GET /api/v1/alerts -> items array.
	// GET /api/v1/events?limit=5 -> items + nextCursor.
}
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd engine-go && go test ./internal/httpapi -run TestV1VehiclesAndEvents -v`
Expected: FAIL because routes are missing.

- [ ] **Step 3: Implement the handlers**

Use the same `EventFeed` semantics as Node for `/events`: `limit`, `after`, `nextCursor`, `resync` on lost events. Preserve `unknown_vehicle` for unknown callsigns.

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd engine-go && go test ./internal/httpapi -run TestV1VehiclesAndEvents -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add engine-go/internal/httpapi/v1_vehicles.go engine-go/internal/httpapi/v1_vehicles_test.go engine-go/internal/httpapi/router.go
git commit -m "feat: add v1 vehicles and event feed"
```

---

### Task 13: Keys, webhooks, access, sessions and OpenAPI

**Files:**
- Create: `engine-go/internal/httpapi/v1_admin.go`
- Create: `engine-go/internal/httpapi/v1_admin_test.go`
- Modify: `engine-go/internal/httpapi/v1.go`
- Modify: `engine-go/internal/httpapi/router.go`
- Modify: `engine-go/internal/httpapi/rooms.go` for OpenAPI generation

**Interfaces:**
- Consumes: existing `apiKeyRecord`, `webhookRecord`, `v1Auth`.
- Produces: `GET/POST /api/v1/keys`, `POST /keys/{id}/rotate`, `DELETE /keys/{id}`, `GET/POST /api/v1/webhooks`, `POST /webhooks/{id}/test`, `DELETE /webhooks/{id}`, `GET/POST /api/v1/access`, `GET /api/v1/sessions`, `POST /api/v1/sessions/{id}/revoke`.

- [ ] **Step 1: Write the failing tests**

```go
func TestV1AdminRoutes(t *testing.T) {
	// GET /api/v1/keys before auth -> 401.
	// POST /api/v1/keys as SHIFT_LEAD -> 201 with `lops_` key shown once.
	// POST /api/v1/keys/{id}/rotate -> new key, old hash replaced.
	// DELETE /api/v1/keys/{id} -> removed true.
	// GET /api/v1/sessions -> summary/sessions/devices.
}
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd engine-go && go test ./internal/httpapi -run TestV1AdminRoutes -v`
Expected: FAIL for the missing sessions/rotate shapes.

- [ ] **Step 3: Implement admin handlers and full OpenAPI**

Align key/webhook/access response shapes with Node, add sessions routes, and replace the 12-path OpenAPI stub with a generated spec from the registered route inventory. `LINEOPS_DOCS=0` must return 404.

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd engine-go && go test ./internal/httpapi -run TestV1AdminRoutes -v`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add engine-go/internal/httpapi/v1_admin.go engine-go/internal/httpapi/v1_admin_test.go engine-go/internal/httpapi/v1.go engine-go/internal/httpapi/router.go engine-go/internal/httpapi/rooms.go
git commit -m "feat: complete v1 admin and OpenAPI routes"
```

---

### Task 14: Route completeness gate

**Files:**
- Create: `engine-go/internal/httpapi/route_parity_test.go`
- Modify: `scripts/contract/route-inventory.mjs`

**Interfaces:**
- Consumes: Task 1 inventory, Task 7-13 route registrations.
- Produces: a test that fails when a Node route has no Go registration.

- [ ] **Step 1: Write the failing test**

```go
func TestEveryInventoryRouteIsRegistered(t *testing.T) {
	// Read route-inventory.json; for each "METHOD /path" call the Go router
	// with a dummy request and assert the response is not 404/405 for a known route.
	// Treat auth-required routes as "registered" when they return 401, not 404.
}
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd engine-go && go test ./internal/httpapi -run TestEveryInventoryRouteIsRegistered -v`
Expected: FAIL listing the first missing route.

- [ ] **Step 3: Fix missing routes**

Add the missing registration or alias. Do not add a catch-all `/api/v1/` handler; each entry must be explicit.

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd engine-go && go test ./internal/httpapi -run TestEveryInventoryRouteIsRegistered -v`
Expected: PASS with 94/94 v1 entries.

- [ ] **Step 5: Commit**

```bash
git add engine-go/internal/httpapi/route_parity_test.go scripts/contract/route-inventory.mjs
git commit -m "test: enforce complete v1 route parity"
```

---

### Task 15: Switch local zero-Docker runtime to Go

**Files:**
- Modify: `LineOps.sh:474-533`
- Modify: `scripts/go-smoke.sh`

**Interfaces:**
- Consumes: `engine-go/cmd/lineops-server`, `dist/` static files.
- Produces: `LineOps.sh` builds `.lineops-run/bin/lineops-server` and starts it; no `node server/index.mjs`.

- [ ] **Step 1: Write the failing smoke check**

Add to `scripts/go-smoke.sh`:
```bash
if grep -q 'node server/index.mjs' "$ROOT/LineOps.sh"; then
  echo "LineOps.sh still starts Node" >&2
  exit 1
fi
```

- [ ] **Step 2: Run the smoke check to verify it fails**

Run: `bash scripts/go-smoke.sh`
Expected: FAIL because `LineOps.sh` still contains `node server/index.mjs`.

- [ ] **Step 3: Implement the Go launch path**

In `LineOps.sh`:
- build `engine-go/cmd/lineops-server` into `.lineops-run/bin/lineops-server`;
- replace the Node start line with the Go binary, passing `LINEOPS_PORT=8787`, `LINEOPS_OPEN_STAND`, `LINEOPS_ENGINEER_PIN`, `LINEOPS_DISPATCHER_PASSWORD`, `LINEOPS_CHIEF_PASSWORD`, `LINEOPS_DATA_KEY`;
- update `node_stop` to stop the Go PID and still clean stale Node PIDs during migration;
- keep `vite preview` as the static web server.

- [ ] **Step 4: Run the smoke check to verify it passes**

Run: `bash scripts/go-smoke.sh`
Expected: PASS; health, login, room, metrics, SPA and WS checks succeed against the Go binary.

- [ ] **Step 5: Commit**

```bash
git add LineOps.sh scripts/go-smoke.sh
git commit -m "feat: run local LineOps stack on the Go server"
```

---

### Task 16: Desktop packaging on Go

**Files:**
- Modify: `scripts/desktop/build-desktop.mjs:79-95,104-120`
- Modify: `electron-builder.json:14-26`
- Modify: `desktop/embeddedServer.cjs:137-199`

**Interfaces:**
- Consumes: `engine-go/cmd/lineops-server`.
- Produces: `bin/lineops-server` (Linux) and `bin/lineops-server.exe` (Windows) inside the desktop package; `embeddedServer` resolves the packaged binary first and has no Node server fallback.

- [ ] **Step 1: Write the failing packaging test**

Add `scripts/desktop/check-go-package.mjs`:
```js
// Assert package config includes bin/lineops-server and
// embeddedServer.cjs contains no `server/index.mjs` fallback.
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node scripts/desktop/check-go-package.mjs`
Expected: FAIL because desktop still packages Node.

- [ ] **Step 3: Implement cross-platform Go packaging**

Use `GOOS=linux GOARCH=amd64` and `GOOS=windows GOARCH=amd64` builds into `bin/`. Add `bin/**/*` to `electron-builder.json` `files` or `extraResources`. Make `embeddedServer.resolveBackendExec()` return an error if the Go binary is absent instead of falling back to `server/index.mjs`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `node scripts/desktop/check-go-package.mjs`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/desktop/build-desktop.mjs scripts/desktop/check-go-package.mjs electron-builder.json desktop/embeddedServer.cjs
git commit -m "feat: package the desktop backend as a Go binary"
```

---

### Task 17: CI and deploy parity

**Files:**
- Create: `scripts/contract/check-ci.mjs`
- Modify: `.github/workflows/images.yml:57-74`
- Modify: `Dockerfile:23-44`
- Modify: `docker-compose.yml:60-100`
- Modify: `deploy/docker-compose.prod.yml:20-60`

**Interfaces:**
- Consumes: Task 5 health contract, Task 15 local smoke.
- Produces: CI builds `cmd/lineops-server`, runs `go test -race`, and deploy `version` is present.

- [ ] **Step 1: Write the failing CI assertion**

`scripts/contract/check-ci.mjs` reads `.github/workflows/images.yml` and asserts the Go job contains `./cmd/lineops-server`, not only `./cmd/lineops-engine`. It also asserts the production image does not run `node server/index.mjs`.

- [ ] **Step 2: Run the check to verify it fails**

Run: `node scripts/contract/check-ci.mjs`
Expected: FAIL because the workflow builds only `cmd/lineops-engine`.

- [ ] **Step 3: Wire env and deploy fields**

- Keep `LINEOPS_VERSION`/`LINEOPS_BUILT_AT` build args and pass them to `RuntimeConfig`.
- Add optional `LINEOPS_JWT_SECRET` to compose comments/env.
- Ensure `/api/health` returns `version` so `deploy/deploy.sh:239` passes.
- Add Compose healthcheck for the Go API.

- [ ] **Step 4: Run the deploy-facing checks**

Run: `node scripts/contract/check-ci.mjs`
Run: `cd engine-go && go test ./internal/httpapi -run TestHealthIncludesRuntimeFields -v`
Run: `bash -n deploy/deploy.sh`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/contract/check-ci.mjs .github/workflows/images.yml Dockerfile docker-compose.yml deploy/docker-compose.prod.yml
git commit -m "ci: build and verify the Go production server"
```

---

### Task 18: Full parity verification and Node retirement gate

**Files:**
- Create: `scripts/contract/differential.mjs`
- Create: `scripts/contract/ui-smoke.mjs`
- Create: `scripts/contract/final-parity.md`
- Modify: `scripts/go-smoke.sh`

**Interfaces:**
- Consumes: all previous tasks and the route inventory.
- Produces: a report with 94/94 v1 route coverage, SQLite/PostgreSQL results, WS results, and remaining Node dependencies.

- [ ] **Step 1: Write the failing parity checklist**

`scripts/contract/final-parity.md` starts with unchecked items:
```md
- [ ] 94/94 /api/v1 entries covered
- [ ] /api/register SHIFT_LEAD + PIN
- [ ] /api/login engineer PIN
- [ ] /api/account/check shifts objects
- [ ] /api/health version
- [ ] SQLite existing DB
- [ ] PostgreSQL migrations
- [ ] LineOps.sh starts Go
- [ ] desktop package contains Go binary
- [ ] UI login, shift creation and engineer login against Go
```

- [ ] **Step 2: Run the full checks to establish the gap list**

Run: `cd engine-go && go test -race -count=1 ./...`
Run: `npx tsc --noEmit`
Run: `npm run build`
Run: `bash scripts/go-smoke.sh`
Expected: failures identify remaining gaps; do not check items manually.

- [ ] **Step 3: Implement the differential and UI runners**

`scripts/contract/differential.mjs` starts Node and Go with temporary databases, sends the same requests from `route-inventory.json`, normalizes `requestId`, tokens, timestamps and ids, and writes a pass/fail table. It must skip only read-only routes it cannot seed deterministically, and list skipped routes explicitly.

`scripts/contract/ui-smoke.mjs` uses the existing `PLAYWRIGHT`/`CHROMIUM` convention:
- open the Go-served SPA;
- complete login and create a shift as `SHIFT_LEAD`;
- open `#/engineer`, enter `workerId` and PIN;
- assert the engineer sees the shift and the desk sees the engineer;
- skip with a clear message when Playwright is unavailable.

- [ ] **Step 4: Run the final parity gate**

Run: `node scripts/contract/differential.mjs`
Run: `node scripts/contract/ui-smoke.mjs`
Run: `cd engine-go && go test -race -count=1 ./...`
Run: `npx vitest run server/integration.test.mjs` (Node oracle only)
Expected: 94/94 v1 entries covered; UI smoke passes or skips only for missing Playwright; all Go and Node integration tests pass.

- [ ] **Step 5: Commit the report, not the deletion**

```bash
git add scripts/contract/differential.mjs scripts/contract/ui-smoke.mjs scripts/contract/final-parity.md scripts/go-smoke.sh
git commit -m "test: add full Go parity verification gate"
```

Node deletion, TS engine removal and `server/` removal remain blocked until a separate explicit approval after this report.

---

## Self-Review Notes

- Spec coverage: every design section maps to a task. Auth/PIN → Tasks 2-4; health/account → Task 5; storage → Task 6; v1 groups → Tasks 7-13; completeness → Task 14; runtime/desktop/CI → Tasks 15-17; final parity → Task 18.
- No UI files are modified by any task.
- No task requires running against the real `data/lineops.db`; tests copy it.
- The JWT secret is optional; the plan matches Node's per-process behavior instead of inventing a new requirement.
- Node is never removed automatically; it remains an oracle until the final report and a separate approval.
