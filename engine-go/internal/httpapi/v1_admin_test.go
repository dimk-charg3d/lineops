package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

// adminLogin starts a SHIFT_LEAD desk session on an open stand and returns the
// bearer token and its room code.
func adminLogin(t *testing.T, h http.Handler) (string, string) {
	t.Helper()
	rec := doJSONReq(t, h, http.MethodPost, "/api/login", "", map[string]any{
		"login": "chief", "password": "pw-chief",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("login = %d: %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Token string `json:"token"`
		Room  string `json:"room"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode login: %v", err)
	}
	if out.Token == "" || out.Room == "" {
		t.Fatalf("incomplete login: %s", rec.Body.String())
	}
	return out.Token, out.Room
}

func adminDecode(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode %s: %v", rec.Body.String(), err)
	}
	return out
}

func adminKeyHash(t *testing.T, deps Deps, id string) string {
	t.Helper()
	raw, err := deps.Store.GetMeta("integration_keys")
	if err != nil {
		t.Fatalf("read keys meta: %v", err)
	}
	var keys []v1KeyRecord
	if err := json.Unmarshal([]byte(raw), &keys); err != nil {
		t.Fatalf("decode keys meta: %v", err)
	}
	for _, k := range keys {
		if k.ID == id {
			return k.Hash
		}
	}
	t.Fatalf("key %s not stored", id)
	return ""
}

func TestV1AdminRoutes(t *testing.T) {
	deps := testDeps(t)
	deps.Runtime = RuntimeConfig{Registration: true, Docs: true, OpenStand: true}
	h := NewRouter(deps)
	token, _ := adminLogin(t, h)

	t.Run("keys require auth", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodGet, "/api/v1/keys", "", nil)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("unauth keys = %d, want 401: %s", rec.Code, rec.Body.String())
		}
	})

	var keyID, keyToken, firstHash string
	t.Run("create key shows it once", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/keys", token, map[string]any{
			"name": "ЦУП Шереметьево", "scopes": []string{"calls:write", "track"},
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("create key = %d, want 201: %s", rec.Code, rec.Body.String())
		}
		body := adminDecode(t, rec)
		keyID, _ = body["id"].(string)
		keyToken, _ = body["key"].(string)
		if !strings.HasPrefix(keyToken, "lops_"+keyID+".") {
			t.Fatalf("one-time key = %q, want lops_%s.<secret>", keyToken, keyID)
		}
		if body["name"] != "ЦУП Шереметьево" {
			t.Fatalf("name = %v", body["name"])
		}
		scopes, _ := body["scopes"].([]any)
		if len(scopes) != 3 || scopes[0] != "read" || scopes[1] != "calls:write" || scopes[2] != "track" {
			t.Fatalf("scopes = %v, want read first then unique requested scopes", scopes)
		}
		firstHash = adminKeyHash(t, deps, keyID)
		if len(firstHash) != 64 {
			t.Fatalf("stored hash = %q, want sha256 hex", firstHash)
		}

		list := doJSONReq(t, h, http.MethodGet, "/api/v1/keys", token, nil)
		if list.Code != http.StatusOK {
			t.Fatalf("list keys = %d: %s", list.Code, list.Body.String())
		}
		listed := adminDecode(t, list)
		items, _ := listed["items"].([]any)
		if len(items) != 1 {
			t.Fatalf("items = %v, want one key", listed["items"])
		}
		item, _ := items[0].(map[string]any)
		if _, leaked := item["hash"]; leaked {
			t.Fatal("list must not expose the key hash")
		}
		if item["id"] != keyID || item["name"] != "ЦУП Шереметьево" {
			t.Fatalf("listed key = %v", item)
		}
		if _, hasCreated := item["createdAt"]; !hasCreated {
			t.Fatal("createdAt missing from key view")
		}
		allScopes, _ := listed["scopes"].([]any)
		if len(allScopes) != len(v1AllScopes) {
			t.Fatalf("scopes = %v, want the %d integration scopes", listed["scopes"], len(v1AllScopes))
		}

		// A key can never manage keys: Node authorize('manage') rejects it.
		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/keys", keyToken, nil)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("key on manage = %d, want 403: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("rotate replaces the hash", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/keys/"+keyID+"/rotate", token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("rotate = %d: %s", rec.Code, rec.Body.String())
		}
		body := adminDecode(t, rec)
		rotated, _ := body["key"].(string)
		if !strings.HasPrefix(rotated, "lops_"+keyID+".") || rotated == keyToken {
			t.Fatalf("rotated key = %q, want a new one-time secret", rotated)
		}
		if body["id"] != keyID || body["name"] != "ЦУП Шереметьево" {
			t.Fatalf("rotate response = %v", body)
		}
		if adminKeyHash(t, deps, keyID) == firstHash {
			t.Fatal("rotate must replace the stored hash")
		}
		// The previous secret stops working immediately.
		if me := doJSONReq(t, h, http.MethodGet, "/api/v1/me", keyToken, nil); me.Code != http.StatusUnauthorized {
			t.Fatalf("old key after rotate = %d, want 401: %s", me.Code, me.Body.String())
		}
		if me := doJSONReq(t, h, http.MethodGet, "/api/v1/me", rotated, nil); me.Code != http.StatusOK {
			t.Fatalf("rotated key on /me = %d: %s", me.Code, me.Body.String())
		}
		keyToken = rotated
	})

	t.Run("webhook CRUD and test", func(t *testing.T) {
		hookSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodPost {
				t.Errorf("webhook method = %s", r.Method)
			}
			if r.Header.Get("X-LineOps-Signature") == "" || r.Header.Get("X-LineOps-Timestamp") == "" {
				t.Errorf("webhook test missing signature headers")
			}
			w.WriteHeader(http.StatusNoContent)
		}))
		defer hookSrv.Close()
		t.Setenv("LINEOPS_WEBHOOK_ALLOW_PRIVATE", "1")

		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/webhooks", token, map[string]any{
			"url": hookSrv.URL + "/hook",
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("create webhook = %d: %s", rec.Code, rec.Body.String())
		}
		body := adminDecode(t, rec)
		hookID, _ := body["id"].(string)
		secret, _ := body["secret"].(string)
		if hookID == "" || len(secret) != 48 {
			t.Fatalf("webhook response = %v, want id and a 24-byte hex secret", body)
		}
		events, _ := body["events"].([]any)
		if len(events) != 1 || events[0] != "*" {
			t.Fatalf("webhook events = %v, want default *", body["events"])
		}

		list := doJSONReq(t, h, http.MethodGet, "/api/v1/webhooks", token, nil)
		listed := adminDecode(t, list)
		items, _ := listed["items"].([]any)
		if len(items) != 1 {
			t.Fatalf("webhooks = %v", listed["items"])
		}
		item, _ := items[0].(map[string]any)
		if _, leaked := item["secret"]; leaked {
			t.Fatal("webhook list must not expose the signing secret")
		}
		types, _ := listed["eventTypes"].([]any)
		if len(types) != len(v1WebhookEvents) {
			t.Fatalf("eventTypes = %v", listed["eventTypes"])
		}

		test := doJSONReq(t, h, http.MethodPost, "/api/v1/webhooks/"+hookID+"/test", token, nil)
		if test.Code != http.StatusOK {
			t.Fatalf("webhook test = %d: %s", test.Code, test.Body.String())
		}
		tested := adminDecode(t, test)
		if tested["delivered"] != true || tested["status"] != float64(http.StatusNoContent) || tested["error"] != nil {
			t.Fatalf("webhook test response = %v", tested)
		}

		bad := doJSONReq(t, h, http.MethodPost, "/api/v1/webhooks", token, map[string]any{"url": "ftp://example.com/hook"})
		if bad.Code != http.StatusBadRequest {
			t.Fatalf("non-http webhook URL = %d, want 400", bad.Code)
		}

		del := doJSONReq(t, h, http.MethodDelete, "/api/v1/webhooks/"+hookID, token, nil)
		if del.Code != http.StatusOK {
			t.Fatalf("delete webhook = %d: %s", del.Code, del.Body.String())
		}
		deleted := adminDecode(t, del)
		if deleted["id"] != hookID || deleted["removed"] != true {
			t.Fatalf("delete response = %v", deleted)
		}
		if again := doJSONReq(t, h, http.MethodDelete, "/api/v1/webhooks/"+hookID, token, nil); again.Code != http.StatusNotFound {
			t.Fatalf("second delete = %d, want 404", again.Code)
		}
	})

	t.Run("access toggles open access", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodGet, "/api/v1/access", token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("get access = %d: %s", rec.Code, rec.Body.String())
		}
		body := adminDecode(t, rec)
		if body["openAccess"] != false {
			t.Fatalf("openAccess = %v, want false", body["openAccess"])
		}
		if body["activeKeysCount"] != float64(1) {
			t.Fatalf("activeKeysCount = %v, want 1", body["activeKeysCount"])
		}
		scopes, _ := body["allowedScopes"].([]any)
		if len(scopes) != len(v1AllScopes) {
			t.Fatalf("allowedScopes = %v", body["allowedScopes"])
		}

		set := doJSONReq(t, h, http.MethodPost, "/api/v1/access", token, map[string]any{"openAccess": true})
		if set.Code != http.StatusOK {
			t.Fatalf("set access = %d: %s", set.Code, set.Body.String())
		}
		if setBody := adminDecode(t, set); setBody["openAccess"] != true {
			t.Fatalf("set access response = %v, want {openAccess:true}", setBody)
		}
		got := doJSONReq(t, h, http.MethodGet, "/api/v1/access", token, nil)
		if adminDecode(t, got)["openAccess"] != true {
			t.Fatalf("openAccess not persisted: %s", got.Body.String())
		}
	})

	t.Run("sessions summary and revoke", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodGet, "/api/v1/sessions", token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("sessions = %d: %s", rec.Code, rec.Body.String())
		}
		body := adminDecode(t, rec)
		summary, ok := body["summary"].(map[string]any)
		if !ok {
			t.Fatalf("summary missing: %v", body)
		}
		for _, field := range []string{"totalSessions", "onlineSessions", "activeDesks", "activeEngineers", "activeApiClients", "devicesCount"} {
			if _, found := summary[field]; !found {
				t.Fatalf("summary missing %s: %v", field, summary)
			}
		}
		if _, ok := body["sessions"].([]any); !ok {
			t.Fatalf("sessions must be an array: %v", body["sessions"])
		}
		if _, ok := body["devices"].([]any); !ok {
			t.Fatalf("devices must be an array: %v", body["devices"])
		}

		revoke := doJSONReq(t, h, http.MethodPost, "/api/v1/sessions/sid-test/revoke", token, nil)
		if revoke.Code != http.StatusOK {
			t.Fatalf("revoke = %d: %s", revoke.Code, revoke.Body.String())
		}
		revoked := adminDecode(t, revoke)
		if revoked["ok"] != true || revoked["sid"] != "sid-test" {
			t.Fatalf("revoke response = %v", revoked)
		}
	})

	t.Run("delete key", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodDelete, "/api/v1/keys/"+keyID, token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("delete key = %d: %s", rec.Code, rec.Body.String())
		}
		body := adminDecode(t, rec)
		if body["id"] != keyID || body["removed"] != true {
			t.Fatalf("delete response = %v", body)
		}
		list := adminDecode(t, doJSONReq(t, h, http.MethodGet, "/api/v1/keys", token, nil))
		if items, _ := list["items"].([]any); len(items) != 0 {
			t.Fatalf("keys after delete = %v", list["items"])
		}
		// The deleted key is rejected and does not resolve a room.
		if me := doJSONReq(t, h, http.MethodGet, "/api/v1/me", keyToken, nil); me.Code != http.StatusUnauthorized {
			t.Fatalf("deleted key = %d, want 401: %s", me.Code, me.Body.String())
		}
	})

	t.Run("docs match the route inventory", func(t *testing.T) {
		raw, err := os.ReadFile("../../../scripts/contract/route-inventory.json")
		if err != nil {
			t.Fatalf("read route inventory: %v", err)
		}
		if !bytes.Equal(bytes.TrimSpace(raw), bytes.TrimSpace(v1RouteInventoryJSON)) {
			t.Fatal("embedded route-inventory.json drifted from scripts/contract/route-inventory.json")
		}
		var inv v1RouteInventory
		if err := json.Unmarshal(v1RouteInventoryJSON, &inv); err != nil {
			t.Fatal(err)
		}

		rec := doJSONReq(t, h, http.MethodGet, "/api/openapi.json", "", nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("openapi = %d: %s", rec.Code, rec.Body.String())
		}
		var spec struct {
			OpenAPI string                               `json:"openapi"`
			Paths   map[string]map[string]map[string]any `json:"paths"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &spec); err != nil {
			t.Fatalf("decode spec: %v", err)
		}
		if spec.OpenAPI != "3.0.3" {
			t.Fatalf("openapi = %q", spec.OpenAPI)
		}
		ops := 0
		for _, methods := range spec.Paths {
			ops += len(methods)
		}
		if want := len(inv.API) + len(inv.V1); ops != want {
			t.Fatalf("spec operations = %d, want %d (the inventory)", ops, want)
		}
		for _, route := range inv.V1 {
			parts := strings.SplitN(route, " ", 2)
			op := spec.Paths[parts[1]][strings.ToLower(parts[0])]
			if op == nil {
				t.Fatalf("spec missing %s", route)
			}
			if op["security"] == nil {
				t.Fatalf("secured route %s has no security", route)
			}
			responses, _ := op["responses"].(map[string]any)
			if responses["401"] == nil {
				t.Fatalf("secured route %s has no 401 response", route)
			}
		}
		for _, path := range []string{"/api/v1/keys", "/api/v1/webhooks", "/api/v1/access", "/api/v1/sessions", "/api/v1/sessions/{id}/revoke", "/api/docs"} {
			if spec.Paths[path] == nil {
				t.Fatalf("spec missing path %s", path)
			}
		}

		page := doJSONReq(t, h, http.MethodGet, "/api/docs", "", nil)
		if page.Code != http.StatusOK || !strings.Contains(page.Header().Get("Content-Type"), "text/html") {
			t.Fatalf("docs page = %d %q", page.Code, page.Header().Get("Content-Type"))
		}
		if !strings.Contains(page.Body.String(), "swagger-ui") {
			t.Fatal("docs page does not reference swagger-ui")
		}
		css := doJSONReq(t, h, http.MethodGet, "/api/docs/swagger-ui.css", "", nil)
		if css.Code != http.StatusOK || !strings.Contains(css.Header().Get("Content-Type"), "text/css") || !strings.Contains(css.Body.String(), ".swagger-ui") {
			t.Fatalf("docs css = %d %q", css.Code, css.Header().Get("Content-Type"))
		}
		js := doJSONReq(t, h, http.MethodGet, "/api/docs/swagger-ui-bundle.js", "", nil)
		if js.Code != http.StatusOK || !strings.Contains(js.Header().Get("Content-Type"), "application/javascript") || !strings.Contains(js.Body.String(), "SwaggerUIBundle") {
			t.Fatalf("docs js = %d %q", js.Code, js.Header().Get("Content-Type"))
		}
	})

	t.Run("LINEOPS_DOCS=0 closes the spec and assets", func(t *testing.T) {
		closed := testDeps(t)
		closed.Runtime = RuntimeConfig{Registration: true, Docs: false, OpenStand: true}
		closedRouter := NewRouter(closed)
		for _, path := range []string{"/api/openapi.json", "/api/docs", "/api/docs/swagger-ui.css", "/api/docs/swagger-ui-bundle.js"} {
			if rec := doJSONReq(t, closedRouter, http.MethodGet, path, "", nil); rec.Code != http.StatusNotFound {
				t.Fatalf("%s with docs off = %d, want 404", path, rec.Code)
			}
		}
		if rec := doJSONReq(t, closedRouter, http.MethodGet, "/api/health", "", nil); rec.Code != http.StatusOK {
			t.Fatalf("health with docs off = %d", rec.Code)
		}
	})
}
