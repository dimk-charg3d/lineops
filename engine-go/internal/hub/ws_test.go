package hub

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
	"github.com/gorilla/websocket"
)

const (
	testSecret = "lineops-test-secret"
	testRoom   = "K7Q2"
)

// Minimal TS-compatible snapshot: a live worker, one overdue task, one courier
// and a completed task that must not appear in compact tick tuples.
const testSnapshot = `{"v":1,"state":{
  "simClockSec":1000,"simSpeed":1,"isPaused":false,
  "workers":[{"id":"w1","name":"Иван","x":1.23456,"y":2.34567,"currentSegmentIndex":2}],
  "tasks":[
    {"id":"T1","status":"WAITING","createdAtSimSec":0,"elapsedQueueSec":0.4,"elapsedTransitSec":1.6,"elapsedWorkSec":0,"standId":"MS-01"},
    {"id":"T2","status":"COMPLETED","createdAtSimSec":0}
  ],
  "couriers":[{"id":"c1","x":3.11111,"y":4.22222,"currentSegmentIndex":1,"loadSecRemaining":3.25}],
  "notifications":[],"customElements":[]
}}`

func testOptions() Options {
	return Options{
		AuthTimeout: 2 * time.Second,
		Heartbeat:   time.Hour, // no hb frames in tests that do not exercise heartbeat
		TickEvery:   time.Hour, // tests call Tick() explicitly
	}
}

func newTestStore(t *testing.T) store.Store {
	t.Helper()
	st, err := store.OpenSQLite(filepath.Join(t.TempDir(), "hub.db"))
	if err != nil {
		t.Fatalf("OpenSQLite: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func newTestRoom(t *testing.T, opts Options) (*RoomManager, *Room, store.Store) {
	t.Helper()
	st := newTestStore(t)
	rooms := NewRoomManagerWith(opts)
	room, err := rooms.Create(testRoom, []byte(testSnapshot), st)
	if err != nil {
		t.Fatalf("rooms.Create: %v", err)
	}
	return rooms, room, st
}

func newTestServer(t *testing.T, rooms *RoomManager, opts Options) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	RegisterWSWith(mux, rooms, []byte(testSecret), opts)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv
}

func dialWS(t *testing.T, srv *httptest.Server, path string) *websocket.Conn {
	t.Helper()
	u, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	u.Scheme = "ws"
	u.Path = path
	c, _, err := websocket.DefaultDialer.Dial(u.String(), nil)
	if err != nil {
		t.Fatalf("dial %s: %v", u, err)
	}
	t.Cleanup(func() { _ = c.Close() })
	return c
}

func sendJSON(t *testing.T, c *websocket.Conn, v any) {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	if err := c.WriteMessage(websocket.TextMessage, b); err != nil {
		t.Fatalf("WriteMessage: %v", err)
	}
}

func sendRaw(t *testing.T, c *websocket.Conn, b []byte) {
	t.Helper()
	if err := c.WriteMessage(websocket.TextMessage, b); err != nil {
		t.Fatalf("WriteMessage: %v", err)
	}
}

func readJSON(t *testing.T, c *websocket.Conn, timeout time.Duration) map[string]json.RawMessage {
	t.Helper()
	if err := c.SetReadDeadline(time.Now().Add(timeout)); err != nil {
		t.Fatal(err)
	}
	_, raw, err := c.ReadMessage()
	if err != nil {
		t.Fatalf("ReadMessage: %v", err)
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(raw, &m); err != nil {
		t.Fatalf("decode %s: %v", raw, err)
	}
	return m
}

func msgType(m map[string]json.RawMessage) string {
	var s string
	_ = json.Unmarshal(m["t"], &s)
	return s
}

// readUntilType skips queued frames and stops at the wanted type or at close.
func readUntilType(t *testing.T, c *websocket.Conn, want string, limit int) bool {
	t.Helper()
	for i := 0; i < limit; i++ {
		if err := c.SetReadDeadline(time.Now().Add(time.Second)); err != nil {
			t.Fatal(err)
		}
		_, raw, err := c.ReadMessage()
		if err != nil {
			if _, ok := err.(*websocket.CloseError); ok {
				return false
			}
			t.Fatalf("ReadMessage: %v", err)
		}
		var m map[string]json.RawMessage
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatalf("decode %s: %v", raw, err)
		}
		if msgType(m) == want {
			return true
		}
	}
	t.Fatalf("frame %q not seen in %d reads", want, limit)
	return false
}

func fieldString(m map[string]json.RawMessage, name string) string {
	var s string
	_ = json.Unmarshal(m[name], &s)
	return s
}

func fieldArray(t *testing.T, m map[string]json.RawMessage, name string) []any {
	t.Helper()
	var out []any
	if err := json.Unmarshal(m[name], &out); err != nil {
		t.Fatalf("field %q: %v (%s)", name, err, m[name])
	}
	return out
}

func numbersEqual(got []any, want ...float64) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range got {
		v, ok := got[i].(float64)
		if !ok || v != want[i] {
			return false
		}
	}
	return true
}

// expectClose reads past queued data frames and asserts the WS close code.
func expectClose(t *testing.T, c *websocket.Conn, timeout time.Duration, want int) {
	t.Helper()
	if err := c.SetReadDeadline(time.Now().Add(timeout)); err != nil {
		t.Fatal(err)
	}
	for {
		_, _, err := c.ReadMessage()
		if err == nil {
			continue
		}
		ce, ok := err.(*websocket.CloseError)
		if !ok {
			t.Fatalf("want close %d, got %v", want, err)
		}
		if ce.Code != want {
			t.Fatalf("want close %d, got %d (%s)", want, ce.Code, ce.Text)
		}
		return
	}
}

func testToken(t *testing.T, claims auth.Claims) string {
	t.Helper()
	token, err := auth.IssueJWT(claims, []byte(testSecret), time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return token
}

func deskClaims() auth.Claims {
	return auth.Claims{Role: RoleDispatcher, Login: "chief", Room: testRoom, SID: "s-1", JTI: "j-1"}
}

// Step 1: handshake. Pre-auth frames must not change anything or expose state;
// a valid access token yields ready; the auth deadline closes with 4001.
func TestHandshakeReadyAndNoStateBeforeAuth(t *testing.T) {
	opts := testOptions()
	rooms, _, _ := newTestRoom(t, opts)
	srv := newTestServer(t, rooms, opts)
	c := dialWS(t, srv, "/ws")

	sendJSON(t, c, map[string]any{"t": "cmd", "id": 1, "cmd": map[string]any{"type": "SET_SPEED"}})
	// A gorilla read deadline is terminal for that connection, so wait instead:
	// any state/ack produced by the pre-auth cmd would be queued ahead of ready.
	time.Sleep(150 * time.Millisecond)
	sendJSON(t, c, map[string]any{"t": "auth", "token": testToken(t, deskClaims())})
	ready := readJSON(t, c, time.Second)
	if got := msgType(ready); got != "ready" {
		t.Fatalf("first frame after auth = %q, want ready", got)
	}
	if got := fieldString(ready, "role"); got != RoleDispatcher {
		t.Fatalf("ready.role = %q, want %q", got, RoleDispatcher)
	}
	if got := fieldString(ready, "room"); got != testRoom {
		t.Fatalf("ready.room = %q, want %q", got, testRoom)
	}
	if _, present := ready["state"]; present {
		t.Fatal("ready frame leaked state")
	}
}

func TestAuthTimeoutCloses4001(t *testing.T) {
	opts := testOptions()
	opts.AuthTimeout = 120 * time.Millisecond
	rooms, _, _ := newTestRoom(t, opts)
	srv := newTestServer(t, rooms, opts)
	c := dialWS(t, srv, "/ws")
	sendJSON(t, c, map[string]any{"t": "cmd", "id": 7, "cmd": map[string]any{"type": "SET_SPEED"}})
	expectClose(t, c, time.Second, CloseAuthTimeout)
}

// Carrying forward the ruling: WS auth uses ParseAccessToken, so a refresh
// token (whatever it carries) is rejected with 4003.
func TestAuthRejectsInvalidRefreshAndForgedTokens(t *testing.T) {
	opts := testOptions()
	rooms, _, _ := newTestRoom(t, opts)
	srv := newTestServer(t, rooms, opts)

	cases := map[string]string{
		"empty":   "",
		"garbage": "not.a.jwt",
		"refresh": testToken(t, auth.Claims{Role: RoleDispatcher, Login: "chief", Room: testRoom, JTI: "j-1", Typ: "refresh"}),
		"forged": func() string {
			token, err := auth.IssueJWT(deskClaims(), []byte("other-secret"), time.Hour)
			if err != nil {
				t.Fatal(err)
			}
			return token
		}(),
	}
	for name, token := range cases {
		t.Run(name, func(t *testing.T) {
			c := dialWS(t, srv, "/ws")
			sendJSON(t, c, map[string]any{"t": "auth", "token": token})
			expectClose(t, c, time.Second, CloseUnauthorized)
		})
	}
}

// Live server/app.mjs:1681-1689 closes pre-auth garbage with 4000. The
// carry-forward ruling keeps this code even though the first version of the
// migration contract did not list it.
func TestMalformedPreAuthJSONCloses4000(t *testing.T) {
	opts := testOptions()
	rooms, _, _ := newTestRoom(t, opts)
	srv := newTestServer(t, rooms, opts)

	for name, raw := range map[string][]byte{
		"bad_json": []byte(`{"t":"auth","token":`),
		"array":    []byte(`[]`),
		"null":     []byte(`null`),
	} {
		t.Run(name, func(t *testing.T) {
			c := dialWS(t, srv, "/ws")
			sendRaw(t, c, raw)
			expectClose(t, c, time.Second, closeBadRequest)
		})
	}
}

func TestUnknownRoomSendsRoomClosedThen4410(t *testing.T) {
	opts := testOptions()
	rooms, _, _ := newTestRoom(t, opts)
	srv := newTestServer(t, rooms, opts)
	c := dialWS(t, srv, "/ws")
	claims := deskClaims()
	claims.Room = "NOPE"
	sendJSON(t, c, map[string]any{"t": "auth", "token": testToken(t, claims)})

	first := readJSON(t, c, time.Second)
	if got := msgType(first); got != "room_closed" {
		t.Fatalf("first frame = %q, want room_closed", got)
	}
	expectClose(t, c, time.Second, CloseRoomClosed)
}

func TestUnknownWorkerCloses4004(t *testing.T) {
	opts := testOptions()
	rooms, _, _ := newTestRoom(t, opts)
	srv := newTestServer(t, rooms, opts)
	c := dialWS(t, srv, "/ws")
	claims := auth.Claims{Role: RoleEngineer, Login: "w1", Room: testRoom, WorkerID: "ghost", SID: "s-e", JTI: "j-e"}
	sendJSON(t, c, map[string]any{"t": "auth", "token": testToken(t, claims)})
	expectClose(t, c, time.Second, CloseUnknownWorker)
}

// Default limits must match server/app.mjs:97 exactly; tests below override
// them with small values to stay fast and deterministic.
func TestContractDefaults(t *testing.T) {
	d := DefaultOptions()
	if d.AuthTimeout != 5*time.Second || d.Heartbeat != 15*time.Second || d.TickEvery != 100*time.Millisecond {
		t.Fatalf("timings: %+v", d)
	}
	if d.DeskRate.PerSec != 30 || d.DeskRate.Burst != 300 {
		t.Fatalf("desk rate: %+v", d.DeskRate)
	}
	if d.EngineerRate.PerSec != 5 || d.EngineerRate.Burst != 60 {
		t.Fatalf("engineer rate: %+v", d.EngineerRate)
	}
	if d.SmallPayload != 64*1024 || d.MaxPayload != 25*1024*1024 || d.FloodClose != 500 {
		t.Fatalf("payload/flood: %+v", d)
	}
}

func TestRateLimitedClose1008(t *testing.T) {
	opts := testOptions()
	opts.DeskRate = RateLimit{PerSec: 0, Burst: 1}
	opts.FloodClose = 3
	rooms, _, _ := newTestRoom(t, opts)
	srv := newTestServer(t, rooms, opts)
	c := dialWS(t, srv, "/ws")
	sendJSON(t, c, map[string]any{"t": "auth", "token": testToken(t, deskClaims())})
	// Drain ready/state/presence before watching for the close frame.
	readJSON(t, c, time.Second)
	readJSON(t, c, time.Second)
	readJSON(t, c, time.Second)
	// Burst 1: first frame passes, the next FloodClose frames are dropped.
	for i := 0; i <= opts.FloodClose; i++ {
		sendJSON(t, c, map[string]any{"t": "cmd", "id": i, "cmd": map[string]any{"type": "SET_SPEED"}})
	}
	expectClose(t, c, time.Second, CloseRateLimited)
}

func TestTooLargeCloses1009(t *testing.T) {
	for _, tc := range []struct {
		name string
		opts func(Options) Options
		raw  []byte
	}{
		{"pre_auth", func(o Options) Options { o.SmallPayload = 64; return o }, []byte(`{"t":"auth","token":"` + testTokenForTooLarge(t) + `"}`)},
		{"post_auth", func(o Options) Options { o.MaxPayload = 128; return o }, []byte(`{"t":"seen","rev":1,"pad":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}`)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			opts := tc.opts(testOptions())
			rooms, _, _ := newTestRoom(t, opts)
			srv := newTestServer(t, rooms, opts)
			c := dialWS(t, srv, "/ws")
			if tc.name == "post_auth" {
				sendJSON(t, c, map[string]any{"t": "auth", "token": testToken(t, deskClaims())})
				readJSON(t, c, time.Second)
			}
			sendRaw(t, c, tc.raw)
			expectClose(t, c, time.Second, CloseTooLarge)
		})
	}
}

// testTokenForTooLarge is built once outside the table so every failure is a
// failure of the size guard, never of token issuance.
func testTokenForTooLarge(t *testing.T) string {
	t.Helper()
	return testToken(t, deskClaims())
}

// Compact tick tuples (w/c/k) and the SLA audit live inside Tick(), not in a
// separate scheduler goroutine. A breach is reported once per task.
func TestTickCompactTuplesAndSLAInTick(t *testing.T) {
	opts := testOptions()
	rooms, room, st := newTestRoom(t, opts)
	srv := newTestServer(t, rooms, opts)
	c := dialWS(t, srv, "/ws")
	sendJSON(t, c, map[string]any{"t": "auth", "token": testToken(t, deskClaims())})
	if got := msgType(readJSON(t, c, time.Second)); got != "ready" { // ready, then state, then presence
		t.Fatalf("first frame = %q, want ready", got)
	}
	readJSON(t, c, time.Second)
	readJSON(t, c, time.Second)

	room.Host.Tick()
	var tick map[string]json.RawMessage
	seen := make(map[string]bool)
	for i := 0; i < 5; i++ {
		tick = readJSON(t, c, time.Second)
		seen[msgType(tick)] = true
		if msgType(tick) == "tick" {
			break
		}
	}
	if got := msgType(tick); got != "tick" {
		t.Fatalf("frame = %q, want tick", got)
	}
	// The SLA audit is inside Tick(), so its broadcast is a wire frame, not
	// only a journal row; the type must be exactly sla_breach.
	if !seen["sla_breach"] {
		t.Fatalf("tick broadcast types = %v, want sla_breach among them", seen)
	}
	w := fieldArray(t, tick, "w")
	if len(w) != 1 {
		t.Fatalf("w tuple count = %d, want 1: %s", len(w), tick["w"])
	}
	we, ok := w[0].([]any)
	if !ok || len(we) != 4 || we[0] != "w1" || we[3] != float64(2) {
		t.Fatalf("w[0] = %v, want [w1 x y 2]", w[0])
	}
	if x, y := we[1].(float64), we[2].(float64); x != 1.235 || y != 2.346 {
		t.Fatalf("worker coords = (%v,%v), want (1.235,2.346)", x, y)
	}
	cTuples := fieldArray(t, tick, "c")
	if len(cTuples) != 1 {
		t.Fatalf("c tuple count = %d, want 1", len(cTuples))
	}
	ce := cTuples[0].([]any)
	if ce[0] != "c1" || ce[3] != float64(1) || ce[4] != 3.3 {
		t.Fatalf("c[0] = %v, want [c1 x y 1 3.3]", ce)
	}
	kTuples := fieldArray(t, tick, "k")
	if len(kTuples) != 1 {
		t.Fatalf("k tuple count = %d, want 1 (COMPLETED tasks must be excluded)", len(kTuples))
	}
	ke := kTuples[0].([]any)
	if ke[0] != "T1" || !numbersEqual([]any{ke[1], ke[2], ke[3]}, 0, 2, 0) {
		t.Fatalf("k[0] = %v, want [T1 0 2 0]", ke)
	}
	if _, present := tick["workers"]; present {
		t.Fatal("tick carries full state, want compact tuples only")
	}

	events, err := st.ListEvents(testRoom, 10)
	if err != nil {
		t.Fatal(err)
	}
	breaches := 0
	for _, e := range events {
		if e.Type == "sla_breach" {
			breaches++
			var data struct {
				TaskID     string `json:"taskId"`
				ElapsedSec int    `json:"elapsedSec"`
				LimitSec   int    `json:"limitSec"`
				Reason     string `json:"reason"`
			}
			if err := json.Unmarshal(e.Data, &data); err != nil {
				t.Fatal(err)
			}
			if data.TaskID != "T1" || data.ElapsedSec != 1000 || data.LimitSec != 900 || data.Reason != "elapsed_exceeded" {
				t.Fatalf("sla_breach data = %+v", data)
			}
		}
	}
	if breaches != 1 {
		t.Fatalf("sla_breach events = %d, want 1", breaches)
	}
	room.Host.Tick()
	events, err = st.ListEvents(testRoom, 10)
	if err != nil {
		t.Fatal(err)
	}
	breaches = 0
	for _, e := range events {
		if e.Type == "sla_breach" {
			breaches++
		}
	}
	if breaches != 1 {
		t.Fatalf("sla_breach events after second tick = %d, want 1 (dedupe)", breaches)
	}
}

func TestRoomManagerCloseBroadcasts4410(t *testing.T) {
	opts := testOptions()
	rooms, _, _ := newTestRoom(t, opts)
	srv := newTestServer(t, rooms, opts)
	c := dialWS(t, srv, "/ws")
	sendJSON(t, c, map[string]any{"t": "auth", "token": testToken(t, deskClaims())})
	readJSON(t, c, time.Second) // ready
	if !rooms.Close(testRoom) {
		t.Fatal("rooms.Close returned false")
	}
	if !readUntilType(t, c, "room_closed", 8) {
		t.Fatal("room_closed frame was not published")
	}
	expectClose(t, c, time.Second, CloseRoomClosed)
	if _, ok := rooms.Get(testRoom); ok {
		t.Fatal("closed room is still returned by Get")
	}
	if _, err := rooms.Create(testRoom, []byte(testSnapshot), newTestStore(t)); err == nil {
		t.Fatal("duplicate room code was accepted")
	}
}

func TestSessionPreemptedClosesOldSocket4009(t *testing.T) {
	opts := testOptions()
	rooms, _, _ := newTestRoom(t, opts)
	srv := newTestServer(t, rooms, opts)
	claims := auth.Claims{Role: RoleEngineer, Login: "w1", Room: testRoom, WorkerID: "w1", SID: "s-dev", Dev: "A1B2", JTI: "j-1"}
	first := dialWS(t, srv, "/ws")
	sendJSON(t, first, map[string]any{"t": "auth", "token": testToken(t, claims)})
	if got := msgType(readJSON(t, first, time.Second)); got != "ready" {
		t.Fatalf("first frame = %q, want ready", got)
	}
	readJSON(t, first, time.Second) // host

	claims.JTI = "j-2"
	second := dialWS(t, srv, "/ws")
	sendJSON(t, second, map[string]any{"t": "auth", "token": testToken(t, claims)})
	if !readUntilType(t, first, "session_preempted", 8) {
		t.Fatal("session_preempted frame was not published")
	}
	expectClose(t, first, time.Second, CloseSessionPreempted)
	if msgType(readJSON(t, second, time.Second)) != "ready" {
		t.Fatal("new socket did not get ready")
	}
}

// easter_egg exists in server/host.mjs:954 but is explicitly not ported.
func TestEasterEggIsNotPorted(t *testing.T) {
	opts := testOptions()
	rooms, _, _ := newTestRoom(t, opts)
	srv := newTestServer(t, rooms, opts)
	c := dialWS(t, srv, "/ws")
	sendJSON(t, c, map[string]any{"t": "auth", "token": testToken(t, deskClaims())})
	readJSON(t, c, time.Second)
	readJSON(t, c, time.Second)
	readJSON(t, c, time.Second)
	sendJSON(t, c, map[string]any{"t": "easter_egg"})
	if err := c.SetReadDeadline(time.Now().Add(150 * time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	if _, _, err := c.ReadMessage(); err == nil {
		t.Fatal("easter_egg produced a broadcast")
	}
}

// Backpressure: non-critical frames are dropped instead of blocking the hub.
func TestBackpressureDropsNonCritical(t *testing.T) {
	c := &Client{send: make(chan []byte)}
	if c.enqueue(map[string]any{"t": "tick"}, false) {
		t.Fatal("non-critical frame was queued into a full channel")
	}
	if c.dropped != 1 {
		t.Fatalf("dropped = %d, want 1", c.dropped)
	}
}
