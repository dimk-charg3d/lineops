package httpapi

import (
	"io"
	"net/http"
	"testing"
)

func TestRuntimeFromEnvDefaults(t *testing.T) {
	for _, key := range []string{
		"LINEOPS_OPEN_STAND", "LINEOPS_REGISTRATION", "LINEOPS_DOCS",
		"LINEOPS_VERSION", "LINEOPS_BUILT_AT",
	} {
		t.Setenv(key, "")
	}
	cfg := RuntimeFromEnv()
	if cfg.OpenStand {
		t.Fatalf("OpenStand = true, want false")
	}
	if !cfg.Registration {
		t.Fatalf("Registration = false, want true")
	}
	if !cfg.Docs {
		t.Fatalf("Docs = false, want true")
	}
	if cfg.Version != "dev" {
		t.Fatalf("Version = %q, want dev", cfg.Version)
	}
	if cfg.BuiltAt != "" {
		t.Fatalf("BuiltAt = %q, want empty", cfg.BuiltAt)
	}
	if cfg.MaxRooms != 5 {
		t.Fatalf("MaxRooms = %d, want 5", cfg.MaxRooms)
	}
}

func TestRuntimeFromEnvValues(t *testing.T) {
	t.Setenv("LINEOPS_OPEN_STAND", "1")
	t.Setenv("LINEOPS_REGISTRATION", "0")
	t.Setenv("LINEOPS_DOCS", "0")
	t.Setenv("LINEOPS_VERSION", "abc1234")
	t.Setenv("LINEOPS_BUILT_AT", "2026-12-01T00:00:00Z")
	cfg := RuntimeFromEnv()
	if !cfg.OpenStand {
		t.Fatalf("OpenStand = false, want true")
	}
	if cfg.Registration {
		t.Fatalf("Registration = true, want false")
	}
	if cfg.Docs {
		t.Fatalf("Docs = true, want false")
	}
	if cfg.Version != "abc1234" {
		t.Fatalf("Version = %q", cfg.Version)
	}
	if cfg.BuiltAt != "2026-12-01T00:00:00Z" {
		t.Fatalf("BuiltAt = %q", cfg.BuiltAt)
	}
	if cfg.MaxRooms != 5 {
		t.Fatalf("MaxRooms = %d, want 5", cfg.MaxRooms)
	}
}

func TestHealthIncludesRuntimeFields(t *testing.T) {
	d := testDeps(t)
	d.Runtime = RuntimeConfig{
		OpenStand: true, Registration: true, Docs: false,
		Version: "abc1234", BuiltAt: "2026-12-01T00:00:00Z", MaxRooms: 5,
	}
	srv := testServer(t, d)
	resp, err := srv.Client().Get(srv.URL + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", resp.StatusCode)
	}
	body := decodeJSON(t, resp)
	if body["ok"] != true {
		t.Fatalf("ok = %v", body["ok"])
	}
	if body["openStand"] != true {
		t.Fatalf("openStand = %v", body["openStand"])
	}
	if body["registration"] != true {
		t.Fatalf("registration = %v", body["registration"])
	}
	if body["version"] != "abc1234" {
		t.Fatalf("version = %v", body["version"])
	}
	if body["builtAt"] != "2026-12-01T00:00:00Z" {
		t.Fatalf("builtAt = %v", body["builtAt"])
	}
	if body["rooms"] != float64(0) {
		t.Fatalf("rooms = %v", body["rooms"])
	}
	if body["maxRooms"] != float64(5) {
		t.Fatalf("maxRooms = %v", body["maxRooms"])
	}
	if body["engineers"] != float64(0) {
		t.Fatalf("engineers = %v", body["engineers"])
	}
	if body["desks"] != float64(0) {
		t.Fatalf("desks = %v", body["desks"])
	}
	if _, ok := body["uptimeSec"].(float64); !ok {
		t.Fatalf("uptimeSec = %v", body["uptimeSec"])
	}
}

func TestDocsDisabled(t *testing.T) {
	d := testDeps(t)
	d.Runtime.Docs = false
	srv := testServer(t, d)

	for _, path := range []string{"/api/docs", "/api/openapi.json"} {
		resp, err := srv.Client().Get(srv.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("%s status = %d, want 404", path, resp.StatusCode)
		}
	}

	// The rest of /api/* must keep working.
	resp, err := srv.Client().Get(srv.URL + "/api/health")
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("health status = %d, want 200", resp.StatusCode)
	}
}

func TestRegistrationDisabled(t *testing.T) {
	d := testDeps(t)
	d.Runtime.Registration = false
	srv := testServer(t, d)

	resp := postJSON(t, srv, "/api/register", `{"login":"newuser","password":"password1","role":"DISPATCHER"}`, nil)
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", resp.StatusCode)
	}
	body := decodeJSON(t, resp)
	if body["error"] != "registration_closed" {
		t.Fatalf("error = %v", body["error"])
	}
}

func TestOpenStandRegistrationAndLogin(t *testing.T) {
	d := testDeps(t)
	d.Runtime = RuntimeConfig{OpenStand: true, Registration: true, Docs: true, Version: "dev", MaxRooms: 5}
	srv := testServer(t, d)

	reg := postJSON(t, srv, "/api/register", `{"login":"open1","password":"password1","role":"SHIFT_LEAD"}`, nil)
	regBody := decodeJSON(t, reg)
	if reg.StatusCode != http.StatusOK {
		t.Fatalf("register status = %d: %v", reg.StatusCode, regBody)
	}
	room, _ := regBody["room"].(string)
	if room == "" {
		t.Fatalf("register room = %v", regBody["room"])
	}
	if regBody["role"] != "DISPATCHER" {
		t.Fatalf("register role = %v, want DISPATCHER", regBody["role"])
	}
	if _, ok := regBody["pin"]; ok {
		t.Fatalf("register pin = %v, want none", regBody["pin"])
	}

	chk := postJSON(t, srv, "/api/account/check", `{"login":"open1","password":""}`, nil)
	chkBody := decodeJSON(t, chk)
	if chk.StatusCode != http.StatusOK {
		t.Fatalf("account/check status = %d: %v", chk.StatusCode, chkBody)
	}
	// Node grants no shift membership on an open stand, so a fresh account has
	// an empty (but present) shift list.
	if shifts, ok := chkBody["shifts"].([]any); !ok || len(shifts) != 0 {
		t.Fatalf("shifts = %v, want an empty list", chkBody["shifts"])
	}

	login := postJSON(t, srv, "/api/login", `{"login":"open1","password":""}`, nil)
	loginBody := decodeJSON(t, login)
	if login.StatusCode != http.StatusOK {
		t.Fatalf("login status = %d: %v", login.StatusCode, loginBody)
	}
	if loginBody["room"] != room {
		t.Fatalf("login room = %v, want the account's own room %s", loginBody["room"], room)
	}
	if loginBody["role"] != "DISPATCHER" {
		t.Fatalf("login role = %v, want DISPATCHER", loginBody["role"])
	}
}

func TestHealthzIsPlainText(t *testing.T) {
	srv := testServer(t, testDeps(t))
	resp, err := srv.Client().Get(srv.URL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", resp.StatusCode)
	}
	if ct := resp.Header.Get("Content-Type"); ct != "text/plain; charset=utf-8" {
		t.Fatalf("content-type = %q", ct)
	}
	body, _ := io.ReadAll(resp.Body)
	if string(body) != "ok\n" {
		t.Fatalf("body = %q", body)
	}
}

func TestOpenStandBuiltInGetsANewRoomPerLogin(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 20
	d.Runtime = RuntimeConfig{OpenStand: true, Registration: true, Docs: true, MaxRooms: 5}
	srv := testServer(t, d)

	first := decodeJSON(t, postJSON(t, srv, "/api/login", `{"login":"chief","password":""}`, nil))
	second := decodeJSON(t, postJSON(t, srv, "/api/login", `{"login":"chief","password":""}`, nil))
	firstRoom, _ := first["room"].(string)
	secondRoom, _ := second["room"].(string)
	if firstRoom == "" || secondRoom == "" {
		t.Fatalf("rooms = %q, %q", firstRoom, secondRoom)
	}
	if firstRoom == secondRoom {
		t.Fatalf("built-in open-stand login reused room %s; want a new room per entry", firstRoom)
	}
}

func TestOpenStandResumeFields(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 20
	d.Runtime = RuntimeConfig{OpenStand: true, Registration: true, Docs: true, MaxRooms: 5}
	srv := testServer(t, d)

	reg := decodeJSON(t, postJSON(t, srv, "/api/register", `{"login":"open1","password":"password1"}`, nil))
	room, _ := reg["room"].(string)
	if room == "" {
		t.Fatalf("register room = %v", reg["room"])
	}

	resumed := decodeJSON(t, postJSON(t, srv, "/api/login", `{"login":"open1","password":"","resume":"`+room+`"}`, nil))
	if resumed["room"] != room || resumed["resumed"] != "live" || resumed["resumedFrom"] != room {
		t.Fatalf("resume response = %v", resumed)
	}

	explicit := decodeJSON(t, postJSON(t, srv, "/api/login", `{"login":"open1","password":"","room":"`+room+`"}`, nil))
	if explicit["room"] != room {
		t.Fatalf("explicit room = %v", explicit["room"])
	}
	if _, ok := explicit["resumed"]; ok {
		t.Fatalf("explicit room must not set resumed: %v", explicit)
	}
}

func TestHealthIncludesShiftForEngineerToken(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 20
	srv := testServer(t, d)

	lead := decodeJSON(t, postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true,"pin":"2468"}`, nil))
	room, _ := lead["room"].(string)
	if room == "" {
		t.Fatalf("lead room = %v", lead["room"])
	}
	eng := postJSON(t, srv, "/api/login", `{"login":"w1","password":"2468","room":"`+room+`"}`, nil)
	engBody := decodeJSON(t, eng)
	token, _ := engBody["token"].(string)
	if token == "" {
		t.Fatalf("engineer login = %v", engBody)
	}

	req, err := http.NewRequest(http.MethodGet, srv.URL+"/api/health?room="+room, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body := decodeJSON(t, resp)
	if body["room"] != room {
		t.Fatalf("room = %v, want %s", body["room"], room)
	}
	shift, ok := body["shift"].(map[string]any)
	if !ok {
		t.Fatalf("shift = %v", body["shift"])
	}
	// The room host ticks the engine once a second while the test performs
	// registration and login, so the clock starts at 1000 but may already be
	// 1001 by the time health is read. Assert the fixture's starting point was
	// preserved, not an exact instant.
	if clock, _ := shift["simClockSec"].(float64); clock < 1000 {
		t.Fatalf("simClockSec = %v, want >= 1000", shift["simClockSec"])
	}
	if shift["workers"] != float64(1) {
		t.Fatalf("workers = %v", shift["workers"])
	}
	if shift["activeCalls"] != float64(0) {
		t.Fatalf("activeCalls = %v", shift["activeCalls"])
	}
}

func TestRoomCreationNotHardCappedByMaxRooms(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 20
	d.Runtime = RuntimeConfig{Registration: true, Docs: true, MaxRooms: 1}
	srv := testServer(t, d)

	first := postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true}`, nil)
	if first.StatusCode != http.StatusOK {
		t.Fatalf("first create status = %d", first.StatusCode)
	}
	second := postJSON(t, srv, "/api/login", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true}`, nil)
	if second.StatusCode != http.StatusOK {
		t.Fatalf("second create status = %d: %v", second.StatusCode, decodeJSON(t, second))
	}
	if _, ok := decodeJSON(t, second)["room"].(string); !ok {
		t.Fatal("second create returned no room")
	}
}

func TestOpenStandOwnerMapping(t *testing.T) {
	// Node's ownerOf: built-in desks are shared (empty owner); every other
	// login owns its shifts. Registration uses the same helper as login.
	for login, want := range map[string]string{
		"":           "",
		"dispatcher": "",
		"chief":      "",
		"lineops":    "",
		"open1":      "open1",
	} {
		if got := openStandOwner(login); got != want {
			t.Fatalf("openStandOwner(%q) = %q, want %q", login, got, want)
		}
	}
}

func TestClosedStandStillRequiresPassword(t *testing.T) {
	d := testDeps(t)
	d.Runtime = RuntimeConfig{Registration: true, Docs: true, Version: "dev", MaxRooms: 5}
	srv := testServer(t, d)

	if resp := postJSON(t, srv, "/api/account/check", `{"login":"chief","password":""}`, nil); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("account/check status = %d, want 401", resp.StatusCode)
	}
	if resp := postJSON(t, srv, "/api/login", `{"login":"chief","password":""}`, nil); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("login status = %d, want 401", resp.StatusCode)
	}
}
