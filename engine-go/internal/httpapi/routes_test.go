package httpapi

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
	"github.com/gorilla/websocket"
)

const testSnapshot = `{"v":1,"state":{
  "simClockSec":1000,"simSpeed":1,"isPaused":false,
  "workers":[{"id":"w1","name":"Иван","x":1.23456,"y":2.34567,"currentSegmentIndex":2}],
  "tasks":[],"couriers":[],"notifications":[],"customElements":[]
}}`

var requestIDPattern = regexp.MustCompile(`^[\w.-]{6,64}$`)

type memUsers struct {
	mu   sync.Mutex
	byID map[string]store.User
}

func newMemUsers() *memUsers { return &memUsers{byID: map[string]store.User{}} }

func (m *memUsers) GetUser(login string) (*store.User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	u, ok := m.byID[strings.ToLower(login)]
	if !ok {
		return nil, nil
	}
	copy := u
	return &copy, nil
}

func (m *memUsers) PutUser(u store.User) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.byID[strings.ToLower(u.Login)] = u
	return nil
}

func testDeps(t *testing.T) Deps {
	t.Helper()
	st, err := store.OpenSQLite(filepath.Join(t.TempDir(), "http.db"))
	if err != nil {
		t.Fatalf("OpenSQLite: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	users := newMemUsers()
	hash, err := auth.HashPassword("pw-chief")
	if err != nil {
		t.Fatal(err)
	}
	if err := users.PutUser(store.User{Login: "chief", PassHash: hash, Role: hub.RoleShiftLead}); err != nil {
		t.Fatal(err)
	}
	static := t.TempDir()
	if err := os.WriteFile(filepath.Join(static, "index.html"), []byte("<html>LineOps</html>"), 0o644); err != nil {
		t.Fatal(err)
	}
	return Deps{
		Users:     users,
		Store:     st,
		Rooms:     hub.NewRoomManager(),
		Secret:    []byte("test-secret"),
		Snapshot:  []byte(testSnapshot),
		StaticDir: static,
		Now:       time.Now,
		Runtime:   RuntimeConfig{Registration: true, Docs: true},
	}
}

func TestTestTickRoute(t *testing.T) {
	plain := testServer(t, testDeps(t))
	res, err := http.Post(plain.URL+"/api/test/tick", "application/json", nil)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusNotFound {
		t.Fatalf("without TestTick route = %d, want 404", res.StatusCode)
	}

	d := testDeps(t)
	d.TestTick = true
	d.Rooms = hub.NewRoomManagerWith(hub.Options{NoClock: true})
	room, err := d.Rooms.Create("TICK1", []byte(testSnapshot), d.Store)
	if err != nil {
		t.Fatal(err)
	}
	before := room.Host.State().SimClockSec
	enabled := testServer(t, d)
	res = postJSON(t, enabled, "/api/test/tick", "{}", nil)
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("with TestTick route = %d, want 200", res.StatusCode)
	}
	var body struct {
		OK    bool `json:"ok"`
		Ticks int  `json:"ticks"`
	}
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if !body.OK || body.Ticks != 1 {
		t.Fatalf("tick body = %#v, want ok=true ticks=1", body)
	}
	if after := room.Host.State().SimClockSec; after <= before {
		t.Fatalf("manual tick did not advance the clock: %v -> %v", before, after)
	}
}

func testServer(t *testing.T, deps Deps) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(NewRouter(deps))
	t.Cleanup(srv.Close)
	return srv
}

func postJSON(t *testing.T, srv *httptest.Server, path, body string, headers map[string]string) *http.Response {
	t.Helper()
	req, err := http.NewRequest(http.MethodPost, srv.URL+path, bytes.NewBufferString(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })
	return resp
}

func decodeEnvelope(t *testing.T, resp *http.Response) (map[string]any, string) {
	t.Helper()
	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatalf("decode error envelope: %v", err)
	}
	headerID := resp.Header.Get("X-Request-Id")
	if headerID == "" || !requestIDPattern.MatchString(headerID) {
		t.Fatalf("X-Request-Id: %q", headerID)
	}
	if body["requestId"] != headerID {
		t.Fatalf("requestId %v != X-Request-Id %q", body["requestId"], headerID)
	}
	return body, headerID
}

// TestDefaultSnapshotFixture keeps the checked-in snapshot/state pair in sync
// with what the Go server actually emits. Regenerate with:
//
//	LINEOPS_UPDATE_GO=1 go test -run TestDefaultSnapshotFixture ./internal/httpapi/...
func TestDefaultSnapshotFixture(t *testing.T) {
	canonical := func(raw []byte) string {
		t.Helper()
		var v any
		if err := json.Unmarshal(raw, &v); err != nil {
			t.Fatalf("decode JSON: %v", err)
		}
		out, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return string(out)
	}
	snapshotRaw, err := os.ReadFile("testdata/default_snapshot.json")
	if err != nil {
		t.Fatal(err)
	}
	if canonical(snapshotRaw) != canonical([]byte(DefaultSnapshot)) {
		t.Fatalf("default snapshot differs from testdata/default_snapshot.json:\ngot  %s\nwant %s", DefaultSnapshot, snapshotRaw)
	}
	restored, err := engine.Restore([]byte(DefaultSnapshot))
	if err != nil {
		t.Fatal(err)
	}
	stateRaw, err := json.Marshal(restored.State())
	if err != nil {
		t.Fatal(err)
	}
	if os.Getenv("LINEOPS_UPDATE_GO") == "1" {
		if err := os.WriteFile("testdata/default_state.json", append(stateRaw, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	fixtureState, err := os.ReadFile("testdata/default_state.json")
	if err != nil {
		t.Fatalf("read default_state.json (run with LINEOPS_UPDATE_GO=1): %v", err)
	}
	if canonical(fixtureState) != canonical(stateRaw) {
		t.Fatalf("default state differs from fixture:\ngot  %s\nwant %s", stateRaw, fixtureState)
	}
}

func TestHealthEnvelope(t *testing.T) {
	srv := testServer(t, testDeps(t))
	resp, err := srv.Client().Get(srv.URL + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("health status = %d", resp.StatusCode)
	}
	if !strings.HasPrefix(resp.Header.Get("Content-Type"), "application/json") {
		t.Fatalf("content-type = %q", resp.Header.Get("Content-Type"))
	}
	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body["ok"] != true {
		t.Fatalf("health body = %v", body)
	}
	if !requestIDPattern.MatchString(resp.Header.Get("X-Request-Id")) {
		t.Fatalf("request id = %q", resp.Header.Get("X-Request-Id"))
	}
}

func TestLoginBadCredentialsEnvelope(t *testing.T) {
	srv := testServer(t, testDeps(t))
	resp := postJSON(t, srv, "/api/login", `{"login":"chief","password":"wrong"}`, nil)
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("login status = %d", resp.StatusCode)
	}
	body, _ := decodeEnvelope(t, resp)
	if body["error"] != "invalid_credentials" {
		t.Fatalf("error = %v", body["error"])
	}
	if message, _ := body["message"].(string); message == "" {
		t.Fatalf("message = %v", body["message"])
	}
}

func TestRoomsRequireOpenStand(t *testing.T) {
	srv := testServer(t, testDeps(t))
	resp := postJSON(t, srv, "/api/rooms", `{}`, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("rooms status = %d, want 403", resp.StatusCode)
	}
	body, _ := decodeEnvelope(t, resp)
	if body["error"] != "login_required" {
		t.Fatalf("error = %v", body["error"])
	}
}

func TestRefreshTokenCannotAuthorize(t *testing.T) {
	deps := testDeps(t)
	room, err := deps.Rooms.Create("K7Q2", deps.Snapshot, deps.Store)
	if err != nil {
		t.Fatal(err)
	}
	_ = room
	claims := auth.Claims{Role: hub.RoleDispatcher, Login: "chief", Room: "K7Q2"}
	access, err := auth.IssueJWT(claims, deps.Secret, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	claims.Typ = "refresh"
	refresh, err := auth.IssueJWT(claims, deps.Secret, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	srv := testServer(t, deps)

	resp := postJSON(t, srv, "/api/rooms/close", `{}`, map[string]string{"Authorization": "Bearer " + refresh})
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("refresh token status = %d", resp.StatusCode)
	}
	body, _ := decodeEnvelope(t, resp)
	if body["error"] != "unauthorized" {
		t.Fatalf("error = %v", body["error"])
	}
	if _, ok := deps.Rooms.Get("K7Q2"); !ok {
		t.Fatal("room closed by a refresh token")
	}

	resp = postJSON(t, srv, "/api/rooms/close", `{}`, map[string]string{"Authorization": "Bearer " + access})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("access token status = %d", resp.StatusCode)
	}
	var okBody struct {
		OK bool `json:"ok"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&okBody); err != nil || !okBody.OK {
		t.Fatalf("close body = %+v, err = %v", okBody, err)
	}
	if _, ok := deps.Rooms.Get("K7Q2"); ok {
		t.Fatal("room still open after /api/rooms/close")
	}
}

func TestLoginRateLimit(t *testing.T) {
	deps := testDeps(t)
	deps.LoginLimit = 2
	srv := testServer(t, deps)
	for i := 0; i < 2; i++ {
		resp := postJSON(t, srv, "/api/login", `{"login":"chief","password":"wrong"}`, nil)
		if resp.StatusCode != http.StatusUnauthorized {
			t.Fatalf("attempt %d status = %d", i, resp.StatusCode)
		}
		_ = resp.Body.Close()
	}
	resp := postJSON(t, srv, "/api/login", `{"login":"chief","password":"wrong"}`, nil)
	if resp.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("rate-limited status = %d", resp.StatusCode)
	}
	body, _ := decodeEnvelope(t, resp)
	if body["error"] != "too_many_attempts" {
		t.Fatalf("error = %v", body["error"])
	}
	if resp.Header.Get("Retry-After") == "" {
		t.Fatal("missing Retry-After")
	}
}

func TestLoginRateLimitIgnoresSpoofedForwardedFor(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 2
	srv := testServer(t, d)
	for i, xff := range []string{"203.0.113.1", "198.51.100.2", "192.0.2.3"} {
		resp := postJSON(t, srv, "/api/login", `{"login":"chief","password":"wrong"}`,
			map[string]string{"X-Forwarded-For": xff})
		want := http.StatusUnauthorized
		if i == 2 {
			want = http.StatusTooManyRequests
		}
		if resp.StatusCode != want {
			t.Fatalf("attempt %d (XFF=%s) status = %d, want %d", i, xff, resp.StatusCode, want)
		}
	}
}

func TestLoginRateLimitHonorsTrustedProxy(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 1
	d.TrustedProxies = []string{"127.0.0.0/8"}
	srv := testServer(t, d)
	// httptest peers are 127.0.0.1, so XFF chooses the limiter bucket.
	for i, tc := range []struct {
		xff  string
		want int
	}{
		{"203.0.113.1", http.StatusUnauthorized},
		{"198.51.100.2", http.StatusUnauthorized},
		{"203.0.113.1", http.StatusTooManyRequests},
	} {
		resp := postJSON(t, srv, "/api/login", `{"login":"chief","password":"wrong"}`,
			map[string]string{"X-Forwarded-For": tc.xff})
		if resp.StatusCode != tc.want {
			t.Fatalf("attempt %d (XFF=%s) status = %d, want %d", i, tc.xff, resp.StatusCode, tc.want)
		}
	}
}

func TestClientIPParsesIPv6Remote(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/api/login", nil)
	req.RemoteAddr = "[::1]:54321"
	req.Header.Set("X-Forwarded-For", "203.0.113.9")
	if got := clientIP(req, nil); got != "::1" {
		t.Fatalf("untrusted IPv6 peer = %q", got)
	}
	trusted := parseTrustedProxies([]string{"::1/128"}, nil)
	if got := clientIP(req, trusted); got != "203.0.113.9" {
		t.Fatalf("trusted IPv6 proxy = %q", got)
	}
}

func TestRegisterShiftLeadCreatesShiftAndDispatcherNeedsPin(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 20
	srv := testServer(t, d)

	resp := postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true,"pin":"2468"}`, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("SHIFT_LEAD registration status = %d", resp.StatusCode)
	}
	body := decodeJSON(t, resp)
	room, _ := body["room"].(string)
	if body["role"] != hub.RoleShiftLead || body["pin"] != "2468" || room == "" || body["registered"] != true {
		t.Fatalf("SHIFT_LEAD registration body = %v", body)
	}
	token, _ := body["token"].(string)
	refresh, _ := body["refreshToken"].(string)
	if _, err := auth.ParseAccessToken(token, []byte("test-secret")); err != nil {
		t.Fatalf("issued access token: %v", err)
	}
	if _, err := auth.ParseRefreshToken(refresh, []byte("test-secret")); err != nil {
		t.Fatalf("issued refresh token: %v", err)
	}

	// A dispatcher cannot open a shift: on a closed server they join by room+PIN.
	resp = postJSON(t, srv, "/api/register", `{"login":"disp","password":"password1","role":"DISPATCHER"}`, nil)
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("dispatcher registration without a room status = %d", resp.StatusCode)
	}
	if envelope := decodeJSON(t, resp); envelope["error"] != "shift_required" {
		t.Fatalf("dispatcher registration error = %v", envelope["error"])
	}

	resp = postJSON(t, srv, "/api/register", `{"login":"disp","password":"password1","role":"DISPATCHER","room":"`+room+`","pin":"2468"}`, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("dispatcher join status = %d", resp.StatusCode)
	}

	// Once joined, the dispatcher behaves like a member and logs in without a PIN.
	resp = postJSON(t, srv, "/api/login", `{"login":"disp","password":"password1"}`, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("dispatcher login status = %d", resp.StatusCode)
	}
	issued := decodeJSON(t, resp)
	if issued["role"] != hub.RoleDispatcher || issued["room"] != room {
		t.Fatalf("dispatcher login = %v, want room %s", issued, room)
	}
}

func TestLeaderLoginIssuesLeadToken(t *testing.T) {
	srv := testServer(t, testDeps(t))
	resp := postJSON(t, srv, "/api/login", `{"login":"chief","password":"pw-chief"}`, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("login status = %d", resp.StatusCode)
	}
	var issued struct {
		Token string `json:"token"`
		Role  string `json:"role"`
		Room  string `json:"room"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&issued); err != nil {
		t.Fatal(err)
	}
	if issued.Role != hub.RoleShiftLead || issued.Room == "" || issued.Token == "" {
		t.Fatalf("issued = %+v", issued)
	}
}

func TestLoginReusesOpenRoomForSameAccount(t *testing.T) {
	srv := testServer(t, testDeps(t))
	login := func() (string, string) {
		resp := postJSON(t, srv, "/api/login", `{"login":"chief","password":"pw-chief"}`, nil)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("login status = %d", resp.StatusCode)
		}
		var issued struct {
			Token string `json:"token"`
			Room  string `json:"room"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&issued); err != nil {
			t.Fatal(err)
		}
		if issued.Token == "" || issued.Room == "" {
			t.Fatalf("issued = %+v", issued)
		}
		return issued.Token, issued.Room
	}

	_, firstRoom := login()
	secondToken, secondRoom := login()
	if firstRoom != secondRoom {
		t.Fatalf("two logins opened two rooms: %q != %q", firstRoom, secondRoom)
	}
	resp := postJSON(t, srv, "/api/rooms/close", `{}`,
		map[string]string{"Authorization": "Bearer " + secondToken})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("close status = %d", resp.StatusCode)
	}
	_, thirdRoom := login()
	if thirdRoom == firstRoom {
		t.Fatalf("closed room %q was reused", firstRoom)
	}
}

func TestMetricsUseRouteTemplates(t *testing.T) {
	srv := testServer(t, testDeps(t))
	resp, err := srv.Client().Get(srv.URL + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	rawPath := "/api/attacker-controlled-xyz-123"
	resp, err = srv.Client().Get(srv.URL + rawPath)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	resp, err = srv.Client().Get(srv.URL + "/api/metrics")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var buf bytes.Buffer
	_, _ = buf.ReadFrom(resp.Body)
	text := buf.String()
	for _, want := range []string{`route="GET /api/health"`, `route="unmatched"`} {
		if !strings.Contains(text, want) {
			t.Fatalf("metrics missing %q:\n%s", want, text)
		}
	}
	if strings.Contains(text, rawPath) {
		t.Fatalf("raw path used as metric label:\n%s", text)
	}
}

func TestMetricsPrometheusText(t *testing.T) {
	deps := testDeps(t)
	srv := testServer(t, deps)
	resp, err := srv.Client().Get(srv.URL + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	resp, err = srv.Client().Get(srv.URL + "/api/metrics")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("metrics status = %d", resp.StatusCode)
	}
	if got := resp.Header.Get("Content-Type"); got != "text/plain; version=0.0.4; charset=utf-8" {
		t.Fatalf("content-type = %q", got)
	}
	var buf bytes.Buffer
	_, _ = buf.ReadFrom(resp.Body)
	text := buf.String()
	for _, want := range []string{
		"# HELP lineops_http_requests_total",
		"# TYPE lineops_http_requests_total counter",
		`lineops_http_requests_total{method="GET",route="GET /api/health",status="200"} 1`,
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("metrics missing %q:\n%s", want, text)
		}
	}
}

func TestStaticFallbackAndUnknownAPI(t *testing.T) {
	srv := testServer(t, testDeps(t))
	resp, err := srv.Client().Get(srv.URL + "/some/spa/route")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("SPA status = %d", resp.StatusCode)
	}
	var buf bytes.Buffer
	_, _ = buf.ReadFrom(resp.Body)
	if !strings.Contains(buf.String(), "LineOps") {
		t.Fatalf("SPA body = %q", buf.String())
	}

	resp, err = srv.Client().Get(srv.URL + "/api/unknown")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("unknown API status = %d", resp.StatusCode)
	}
	body, _ := decodeEnvelope(t, resp)
	if body["error"] != "not_found" {
		t.Fatalf("error = %v", body["error"])
	}
}

func TestRequestIDPassThroughAndCORS(t *testing.T) {
	srv := testServer(t, testDeps(t))
	req, err := http.NewRequest(http.MethodOptions, srv.URL+"/api/health", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("X-Request-Id", "client-id-123")
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("OPTIONS status = %d", resp.StatusCode)
	}
	if resp.Header.Get("X-Request-Id") != "client-id-123" {
		t.Fatalf("request id = %q", resp.Header.Get("X-Request-Id"))
	}
	if resp.Header.Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("CORS = %q", resp.Header.Get("Access-Control-Allow-Origin"))
	}
}

func TestBootstrapUsersNeverDefaultsToLineopsLineops(t *testing.T) {
	t.Setenv("NODE_ENV", "production")
	t.Setenv("LINEOPS_PASSWORD", "")
	t.Setenv("LINEOPS_CHIEF_PASSWORD", "")
	t.Setenv("LINEOPS_DISPATCHER_PASSWORD", "")
	users := newMemUsers()
	var logBuf bytes.Buffer
	if err := BootstrapUsers(users, true, log.New(&logBuf, "", 0)); err != nil {
		t.Fatal(err)
	}
	u, err := users.GetUser("lineops")
	if err != nil || u == nil {
		t.Fatalf("lineops user = %+v, err = %v", u, err)
	}
	if u.Role != hub.RoleShiftLead {
		t.Fatalf("role = %q", u.Role)
	}
	if auth.VerifyPassword(u.PassHash, "lineops") || auth.VerifyPassword(u.PassHash, "demo") {
		t.Fatal("bootstrap created a default password")
	}
	if !strings.Contains(logBuf.String(), "LINEOPS_PASSWORD") {
		t.Fatalf("generated password not logged: %s", logBuf.String())
	}

	// Explicit env password is used verbatim and replaces the stored hash.
	t.Setenv("LINEOPS_PASSWORD", "explicit-password")
	users = newMemUsers()
	if err := BootstrapUsers(users, true, log.New(&logBuf, "", 0)); err != nil {
		t.Fatal(err)
	}
	u, err = users.GetUser("lineops")
	if err != nil || u == nil || !auth.VerifyPassword(u.PassHash, "explicit-password") {
		t.Fatalf("explicit password not applied: %+v, err = %v", u, err)
	}
}

// TestWebSocketHandshakeHasSingleHeaderBlock is strict on purpose: gorilla's
// dialer tolerates an extra CRLF after the 101 header block, but Node's `ws`
// does not (it reads the blank line as a WebSocket frame and fails with
// "invalid opcode 13").
func TestBootstrapUsersRotatesDemoPasswordInProd(t *testing.T) {
	t.Setenv("LINEOPS_PASSWORD", "")
	t.Setenv("LINEOPS_CHIEF_PASSWORD", "")
	t.Setenv("LINEOPS_DISPATCHER_PASSWORD", "")
	demoHash, err := auth.HashPassword("demo")
	if err != nil {
		t.Fatal(err)
	}
	strongHash, err := auth.HashPassword("a-strong-password")
	if err != nil {
		t.Fatal(err)
	}
	users := newMemUsers()
	if err := users.PutUser(store.User{Login: "chief", PassHash: demoHash, Role: hub.RoleShiftLead}); err != nil {
		t.Fatal(err)
	}
	if err := users.PutUser(store.User{Login: "lineops", PassHash: demoHash, Role: hub.RoleShiftLead}); err != nil {
		t.Fatal(err)
	}
	if err := users.PutUser(store.User{Login: "dispatcher", PassHash: strongHash, Role: hub.RoleDispatcher}); err != nil {
		t.Fatal(err)
	}
	var logBuf bytes.Buffer
	if err := BootstrapUsers(users, true, log.New(&logBuf, "", 0)); err != nil {
		t.Fatal(err)
	}
	for _, login := range []string{"chief", "lineops"} {
		u, err := users.GetUser(login)
		if err != nil || u == nil {
			t.Fatalf("%s user = %+v, err = %v", login, u, err)
		}
		if auth.VerifyPassword(u.PassHash, "demo") {
			t.Fatalf("%s kept the publicly known demo password", login)
		}
		if u.Role != hub.RoleShiftLead {
			t.Fatalf("%s role = %q", login, u.Role)
		}
		if !strings.Contains(logBuf.String(), login+": сгенерирован пароль") {
			t.Fatalf("no rotation log for %s: %s", login, logBuf.String())
		}
	}
	disp, err := users.GetUser("dispatcher")
	if err != nil || disp == nil || !auth.VerifyPassword(disp.PassHash, "a-strong-password") {
		t.Fatalf("strong password was rotated: %+v, err = %v", disp, err)
	}
}

func TestWebSocketHandshakeHasSingleHeaderBlock(t *testing.T) {
	srv := testServer(t, testDeps(t))
	conn, err := net.Dial("tcp", srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := conn.SetDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatal(err)
	}
	handshake := "GET /ws HTTP/1.1\r\n" +
		"Host: " + srv.Listener.Addr().String() + "\r\n" +
		"Upgrade: websocket\r\n" +
		"Connection: Upgrade\r\n" +
		"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
		"Sec-WebSocket-Version: 13\r\n\r\n"
	if _, err := io.WriteString(conn, handshake); err != nil {
		t.Fatal(err)
	}

	reader := bufio.NewReader(conn)
	var head []byte
	for {
		b, err := reader.ReadByte()
		if err != nil {
			t.Fatalf("read handshake: %v (raw=%q)", err, head)
		}
		head = append(head, b)
		if bytes.HasSuffix(head, []byte("\r\n\r\n")) {
			break
		}
	}
	resp, err := http.ReadResponse(bufio.NewReader(bytes.NewReader(head)), nil)
	if err != nil {
		t.Fatalf("strict 101 parse failed: %v (raw=%q)", err, head)
	}
	if resp.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("status = %s, want 101", resp.Status)
	}
	if id := resp.Header.Get("X-Request-Id"); !requestIDPattern.MatchString(id) {
		t.Fatalf("X-Request-Id = %q (raw=%q)", id, head)
	}
	if bytes.Count(head, []byte("\r\n\r\n")) != 1 {
		t.Fatalf("header block not terminated exactly once: raw=%q", head)
	}

	// Nothing may follow the terminating blank line: an extra CRLF breaks
	// strict clients. A timeout here is success (no extra bytes).
	_ = conn.SetReadDeadline(time.Now().Add(200 * time.Millisecond))
	extra := make([]byte, 4)
	n, _ := io.ReadFull(reader, extra)
	if n > 0 {
		t.Fatalf("extra bytes after 101 header block: %q (raw=%q)", extra[:n], head)
	}
}

func TestWebSocketHandshakeCarriesRequestID(t *testing.T) {
	srv := testServer(t, testDeps(t))
	url := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws"
	conn, resp, err := (&websocket.Dialer{}).Dial(url, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if resp == nil || !requestIDPattern.MatchString(resp.Header.Get("X-Request-Id")) {
		t.Fatalf("upgrade headers = %v", resp)
	}
}

func TestUserStorePersistsHashes(t *testing.T) {
	// The router's account store is the same SQLite store as Deps.Store: a
	// restart must keep the scrypt string byte-for-byte.
	path := filepath.Join(t.TempDir(), "users.db")
	users, err := store.OpenSQLite(path)
	if err != nil {
		t.Fatal(err)
	}
	hash, err := auth.HashPassword("password1")
	if err != nil {
		t.Fatal(err)
	}
	if err := users.PutUser(store.User{Login: "Ivanov", PassHash: hash, Role: hub.RoleDispatcher}); err != nil {
		t.Fatal(err)
	}
	if err := users.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := store.OpenSQLite(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	u, err := reopened.GetUser("ivanov")
	if err != nil || u == nil || u.PassHash != hash || u.Role != hub.RoleDispatcher {
		t.Fatalf("reloaded user = %+v, err = %v", u, err)
	}
}
