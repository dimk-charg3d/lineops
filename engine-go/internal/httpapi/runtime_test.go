package httpapi

import (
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
