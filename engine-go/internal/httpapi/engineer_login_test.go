package httpapi

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
)

func TestParseShiftID(t *testing.T) {
	cases := []struct {
		raw  string
		want shiftID
	}{
		{"K7Q2-B1-07", shiftID{Room: "K7Q2", WorkerID: "w-b1-07"}},
		{"k7q2 b1 7", shiftID{Room: "K7Q2", WorkerID: "w-b1-07"}},
		{"K7Q2_B1-07", shiftID{Room: "K7Q2", WorkerID: "w-b1-07"}},
		{"K7Q2_LEAD", shiftID{Room: "K7Q2", Lead: true}},
	}
	for _, tc := range cases {
		got, ok := parseShiftID(tc.raw)
		if !ok || got != tc.want {
			t.Errorf("parseShiftID(%q) = %+v, %v; want %+v, true", tc.raw, got, ok, tc.want)
		}
	}
	if got, ok := parseShiftID("not-a-shift-id"); ok {
		t.Errorf("parseShiftID(\"not-a-shift-id\") = %+v, true; want false", got)
	}
}

func TestEngineerLoginWithEngineerPin(t *testing.T) {
	t.Setenv("LINEOPS_ENGINEER_PIN", "demo")
	srv := testServer(t, testDeps(t))
	lead := postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true}`, nil)
	var leadBody map[string]any
	_ = json.NewDecoder(lead.Body).Decode(&leadBody)
	room, _ := leadBody["room"].(string)
	if room == "" {
		t.Fatal("lead room is empty")
	}

	resp := postJSON(t, srv, "/api/login", `{"login":"w1","password":"demo","room":"`+room+`"}`, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("engineer login status = %d", resp.StatusCode)
	}
	var body map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&body)
	if body["role"] != "ENGINEER" || body["workerId"] != "w1" {
		t.Fatalf("body = %v", body)
	}
	if body["login"] != "w1" || body["room"] != room {
		t.Fatalf("engineer identity = login %v room %v, want w1/%s", body["login"], body["room"], room)
	}
	token, _ := body["token"].(string)
	claims, err := auth.ParseAccessToken(token, []byte("test-secret"))
	if err != nil {
		t.Fatalf("engineer token: %v", err)
	}
	if claims.Role != "ENGINEER" || claims.WorkerID != "w1" || claims.Login != "w1" || claims.Room != room {
		t.Fatalf("claims = %+v", claims)
	}
}

func TestEngineerLoginWithShiftPin(t *testing.T) {
	t.Setenv("LINEOPS_ENGINEER_PIN", "engineer-secret")
	srv := testServer(t, testDeps(t))
	lead := postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true,"pin":"2468"}`, nil)
	var leadBody map[string]any
	_ = json.NewDecoder(lead.Body).Decode(&leadBody)
	room, _ := leadBody["room"].(string)
	if room == "" {
		t.Fatal("lead room is empty")
	}

	resp := postJSON(t, srv, "/api/login", `{"login":"w1","password":"2468","room":"`+room+`"}`, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("shift PIN login status = %d", resp.StatusCode)
	}
	var body map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&body)
	if body["role"] != "ENGINEER" || body["workerId"] != "w1" {
		t.Fatalf("body = %v", body)
	}
}

// A parsed shift ID is resolved to its room without body.room. The default
// fixture worker is w1, so this uses a snapshot that names the external worker.
func TestEngineerLoginWithParsedShiftID(t *testing.T) {
	t.Setenv("LINEOPS_ENGINEER_PIN", "demo")
	deps := testDeps(t)
	deps.Snapshot = []byte(strings.Replace(testSnapshot, `"id":"w1"`, `"id":"w-b1-07"`, 1))
	srv := testServer(t, deps)
	lead := postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true}`, nil)
	var leadBody map[string]any
	_ = json.NewDecoder(lead.Body).Decode(&leadBody)
	room, _ := leadBody["room"].(string)
	if room == "" {
		t.Fatal("lead room is empty")
	}

	resp := postJSON(t, srv, "/api/login", `{"login":"`+room+`-b1-07","password":"demo"}`, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("parsed shift ID login status = %d", resp.StatusCode)
	}
	var body map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&body)
	if body["role"] != "ENGINEER" || body["workerId"] != "w-b1-07" || body["room"] != room {
		t.Fatalf("body = %v", body)
	}
}

func TestEngineerUnknownWorker(t *testing.T) {
	t.Setenv("LINEOPS_ENGINEER_PIN", "demo")
	srv := testServer(t, testDeps(t))
	lead := postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true}`, nil)
	var leadBody map[string]any
	_ = json.NewDecoder(lead.Body).Decode(&leadBody)
	room, _ := leadBody["room"].(string)
	if room == "" {
		t.Fatal("lead room is empty")
	}

	// Unknown worker and a known worker with a wrong PIN must look identical.
	for _, login := range []string{"ghost", "w1"} {
		password := "demo"
		if login == "w1" {
			password = "wrong-pin"
		}
		resp := postJSON(t, srv, "/api/login", `{"login":"`+login+`","password":"`+password+`","room":"`+room+`"}`, nil)
		if resp.StatusCode != http.StatusUnauthorized {
			t.Fatalf("%s login status = %d, want 401", login, resp.StatusCode)
		}
		body, _ := decodeEnvelope(t, resp)
		if body["error"] != "invalid_credentials" {
			t.Fatalf("%s error = %v, want invalid_credentials", login, body["error"])
		}
	}
}

func TestRegisterRejectsShiftIDLogin(t *testing.T) {
	t.Setenv("LINEOPS_ENGINEER_PIN", "demo")
	deps := testDeps(t)
	srv := testServer(t, deps)
	resp := postJSON(t, srv, "/api/register", `{"login":"K7Q2-B1-07","password":"password1","role":"SHIFT_LEAD","create":true}`, nil)
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("shift ID registration status = %d, want 400", resp.StatusCode)
	}
	body, _ := decodeEnvelope(t, resp)
	if body["error"] != "bad_login" {
		t.Fatalf("error = %v, want bad_login", body["error"])
	}
	if user, err := deps.Users.GetUser("k7q2-b1-07"); err != nil || user != nil {
		t.Fatalf("shift ID was registered as an account: %+v, %v", user, err)
	}
}

func TestEngineerPinGeneratedAndPersistedOnce(t *testing.T) {
	t.Setenv("LINEOPS_ENGINEER_PIN", "")
	base := testDeps(t)
	d := &deps{Deps: base}

	first := d.engineerPin()
	if first == "" {
		t.Fatal("generated engineer PIN is empty")
	}
	if second := d.engineerPin(); second != first {
		t.Fatalf("engineer PIN changed between calls: %q != %q", second, first)
	}
	stored, err := base.Store.GetMeta("engineer_pin")
	if err != nil || stored != first {
		t.Fatalf("stored engineer_pin = %q, %v; want %q", stored, err, first)
	}
	again := &deps{Deps: base}
	if pin := again.engineerPin(); pin != first {
		t.Fatalf("engineer PIN was regenerated for a new router: %q != %q", pin, first)
	}

	t.Setenv("LINEOPS_ENGINEER_PIN", "explicit")
	if pin := d.engineerPin(); pin != "explicit" {
		t.Fatalf("LINEOPS_ENGINEER_PIN not honoured: %q", pin)
	}
}

func TestEngineerTokenLifetimes(t *testing.T) {
	t.Setenv("LINEOPS_ENGINEER_PIN", "demo")
	srv := testServer(t, testDeps(t))
	lead := postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true}`, nil)
	var leadBody map[string]any
	_ = json.NewDecoder(lead.Body).Decode(&leadBody)
	room, _ := leadBody["room"].(string)
	if room == "" {
		t.Fatal("lead room is empty")
	}
	// Desk lifetimes must not change.
	if got := jwtLifetime(t, leadBody["token"].(string)); got != 12*time.Hour {
		t.Fatalf("desk access lifetime = %v, want 12h", got)
	}
	if got := jwtLifetime(t, leadBody["refreshToken"].(string)); got != 30*24*time.Hour {
		t.Fatalf("desk refresh lifetime = %v, want 30d", got)
	}

	resp := postJSON(t, srv, "/api/login", `{"login":"w1","password":"demo","room":"`+room+`"}`, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("engineer login status = %d", resp.StatusCode)
	}
	var body map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&body)
	token, _ := body["token"].(string)
	refreshToken, _ := body["refreshToken"].(string)
	if got := jwtLifetime(t, token); got != 8*time.Hour {
		t.Fatalf("engineer access lifetime = %v, want 8h", got)
	}
	if got := jwtLifetime(t, refreshToken); got != 12*time.Hour {
		t.Fatalf("engineer refresh lifetime = %v, want 12h", got)
	}

	// Refreshing must keep the engineer lifetimes, not fall back to desk ones.
	payload, _ := json.Marshal(map[string]string{"refreshToken": refreshToken})
	refreshed := postJSON(t, srv, "/api/refresh", string(payload), nil)
	if refreshed.StatusCode != http.StatusOK {
		t.Fatalf("engineer refresh status = %d", refreshed.StatusCode)
	}
	var refreshedBody map[string]any
	_ = json.NewDecoder(refreshed.Body).Decode(&refreshedBody)
	if got := jwtLifetime(t, refreshedBody["token"].(string)); got != 8*time.Hour {
		t.Fatalf("refreshed engineer access lifetime = %v, want 8h", got)
	}
	if got := jwtLifetime(t, refreshedBody["refreshToken"].(string)); got != 12*time.Hour {
		t.Fatalf("refreshed engineer refresh lifetime = %v, want 12h", got)
	}
}

func jwtLifetime(t *testing.T, token string) time.Duration {
	t.Helper()
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		t.Fatalf("token has %d parts, want 3", len(parts))
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		t.Fatalf("decode token payload: %v", err)
	}
	var payload struct {
		IAT int64 `json:"iat"`
		EXP int64 `json:"exp"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatalf("parse token payload: %v", err)
	}
	if payload.EXP == 0 {
		t.Fatal("token has no exp")
	}
	return time.Duration(payload.EXP-payload.IAT) * time.Second
}

func TestEngineerPinGeneratedLogsOnce(t *testing.T) {
	t.Setenv("LINEOPS_ENGINEER_PIN", "")
	base := testDeps(t)
	var first bytes.Buffer
	d := &deps{Deps: base, log: log.New(&first, "", 0)}
	pin := d.engineerPin()
	if pin == "" {
		t.Fatal("generated engineer PIN is empty")
	}
	want := "PIN инженеров сгенерирован: " + pin + " (задайте LINEOPS_ENGINEER_PIN, чтобы выбрать свой)"
	if !strings.Contains(first.String(), want) {
		t.Fatalf("log = %q, want %q", first.String(), want)
	}
	// A second call must not repeat the message.
	d.engineerPin()
	if got := strings.Count(first.String(), "PIN инженеров сгенерирован:"); got != 1 {
		t.Fatalf("generated PIN logged %d times, want 1: %q", got, first.String())
	}

	// An already persisted PIN is not a new generation.
	var second bytes.Buffer
	existing := &deps{Deps: base, log: log.New(&second, "", 0)}
	if got := existing.engineerPin(); got != pin {
		t.Fatalf("existing PIN = %q, want %q", got, pin)
	}
	if second.Len() != 0 {
		t.Fatalf("existing PIN was logged: %q", second.String())
	}

	// An explicit environment PIN wins and is never logged.
	t.Setenv("LINEOPS_ENGINEER_PIN", "explicit")
	var third bytes.Buffer
	fromEnv := &deps{Deps: base, log: log.New(&third, "", 0)}
	if got := fromEnv.engineerPin(); got != "explicit" {
		t.Fatalf("environment PIN = %q, want explicit", got)
	}
	if third.Len() != 0 {
		t.Fatalf("environment PIN was logged: %q", third.String())
	}
}
