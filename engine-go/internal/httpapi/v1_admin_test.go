package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/gorilla/websocket"
)

// adminLogin starts a SHIFT_LEAD desk session on an open stand and returns the
// bearer token and its room code.
func adminLogin(t *testing.T, h http.Handler) (string, string) {
	t.Helper()
	token, room, _ := adminLoginAs(t, h, "chief", "pw-chief")
	return token, room
}

func adminLoginAs(t *testing.T, h http.Handler, login, password string) (string, string, string) {
	t.Helper()
	token, _, room, sid := adminLoginDetails(t, h, login, password)
	return token, room, sid
}

func adminLoginDetails(t *testing.T, h http.Handler, login, password string) (string, string, string, string) {
	t.Helper()
	rec := doJSONReq(t, h, http.MethodPost, "/api/login", "", map[string]any{
		"login": login, "password": password,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("login %s = %d: %s", login, rec.Code, rec.Body.String())
	}
	var out struct {
		Token        string `json:"token"`
		RefreshToken string `json:"refreshToken"`
		Room         string `json:"room"`
		SID          string `json:"sid"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode login: %v", err)
	}
	if out.Token == "" || out.RefreshToken == "" || out.Room == "" || out.SID == "" {
		t.Fatalf("incomplete login: %s", rec.Body.String())
	}
	return out.Token, out.RefreshToken, out.Room, out.SID
}

func adminDecode(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode %s: %v", rec.Body.String(), err)
	}
	return out
}

// adminWSDial authenticates a WebSocket like the UI does: upgrade, send auth,
// wait for the ready frame.
func adminWSDial(t *testing.T, srv *httptest.Server, token string) *websocket.Conn {
	t.Helper()
	url := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws"
	conn, _, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		t.Fatalf("ws dial: %v", err)
	}
	if err := conn.WriteJSON(map[string]any{"t": "auth", "token": token}); err != nil {
		conn.Close()
		t.Fatalf("ws auth: %v", err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	_, msg, err := conn.ReadMessage()
	if err != nil || !strings.Contains(string(msg), "ready") {
		conn.Close()
		t.Fatalf("ws ready = %q, err %v", msg, err)
	}
	_ = conn.SetReadDeadline(time.Time{})
	return conn
}

// adminWSExpectClosed reads frames until the server closes and asserts the
// close code, which is what a revoked session must do.
func adminWSExpectClosed(t *testing.T, conn *websocket.Conn, code int) {
	t.Helper()
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	for i := 0; i < 4; i++ {
		if _, _, err := conn.ReadMessage(); err != nil {
			if !websocket.IsCloseError(err, code) {
				t.Fatalf("ws close = %v, want code %d", err, code)
			}
			return
		}
	}
	t.Fatalf("ws was not closed with %d", code)
}

func adminSessionStatus(t *testing.T, body map[string]any, sid string) map[string]any {
	t.Helper()
	sessions, _ := body["sessions"].([]any)
	for _, raw := range sessions {
		item, _ := raw.(map[string]any)
		if item["sid"] == sid {
			return item
		}
	}
	return nil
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
	deps.LoginLimit = 200 // the registry subtests log in many users
	for _, user := range []struct{ login, password, role string }{
		{"disp", "pw-disp", "DISPATCHER"},
		{"alice", "pw-alice", "SHIFT_LEAD"},
		{"bob", "pw-bob", "SHIFT_LEAD"},
	} {
		hash, err := auth.HashPassword(user.password)
		if err != nil {
			t.Fatal(err)
		}
		if err := deps.Users.PutUser(User{Login: user.login, PassHash: hash, Role: user.role}); err != nil {
			t.Fatal(err)
		}
	}
	h := NewRouter(deps)
	token, chiefRoom := adminLogin(t, h)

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

		// After the private-network opt-in is removed the same hook is blocked;
		// Node reports status 0 (deliver writes lastStatus=0), not null.
		t.Setenv("LINEOPS_WEBHOOK_ALLOW_PRIVATE", "0")
		blocked := doJSONReq(t, h, http.MethodPost, "/api/v1/webhooks/"+hookID+"/test", token, nil)
		if blocked.Code != http.StatusOK {
			t.Fatalf("blocked webhook test = %d: %s", blocked.Code, blocked.Body.String())
		}
		blockedBody := adminDecode(t, blocked)
		if blockedBody["delivered"] != false || blockedBody["status"] != float64(0) || blockedBody["error"] != "webhook_private_address" {
			t.Fatalf("blocked webhook response = %v", blockedBody)
		}
		t.Setenv("LINEOPS_WEBHOOK_ALLOW_PRIVATE", "1")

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
		// Leave the stand closed for the following regression checks.
		off := doJSONReq(t, h, http.MethodPost, "/api/v1/access", token, map[string]any{"openAccess": false})
		if off.Code != http.StatusOK || adminDecode(t, off)["openAccess"] != false {
			t.Fatalf("reset access = %d: %s", off.Code, off.Body.String())
		}
	})

	t.Run("open access gates anonymous and dispatcher manage", func(t *testing.T) {
		// Anonymous v1 reads stay closed while the flag is off.
		if rec := doJSONReq(t, h, http.MethodGet, "/api/v1/access", "", nil); rec.Code != http.StatusUnauthorized {
			t.Fatalf("anonymous access with flag off = %d, want 401", rec.Code)
		}
		on := doJSONReq(t, h, http.MethodPost, "/api/v1/access", token, map[string]any{"openAccess": true})
		if on.Code != http.StatusOK {
			t.Fatalf("enable open access = %d: %s", on.Code, on.Body.String())
		}
		defer func() {
			// Re-close so the rest of the suite tests the normal gate.
			doJSONReq(t, h, http.MethodPost, "/api/v1/access", token, map[string]any{"openAccess": false})
		}()

		// Node authorise() synthesises a SHIFT_LEAD identity for anonymous
		// callers while openAccess is on (api.mjs:365-371).
		anon := doJSONReq(t, h, http.MethodGet, "/api/v1/access", "", nil)
		if anon.Code != http.StatusOK {
			t.Fatalf("anonymous access with open flag = %d: %s", anon.Code, anon.Body.String())
		}
		if adminDecode(t, anon)["openAccess"] != true {
			t.Fatalf("anonymous access body = %s", anon.Body.String())
		}
		anonKeys := doJSONReq(t, h, http.MethodGet, "/api/v1/keys", "", nil)
		if anonKeys.Code != http.StatusOK {
			t.Fatalf("anonymous manage with open flag = %d: %s", anonKeys.Code, anonKeys.Body.String())
		}

		// A dispatcher token may use manage while openAccess is on
		// (api.mjs:359).
		dispToken, _, _ := adminLoginAs(t, h, "disp", "pw-disp")
		if rec := doJSONReq(t, h, http.MethodGet, "/api/v1/keys", dispToken, nil); rec.Code != http.StatusOK {
			t.Fatalf("dispatcher manage with open flag = %d: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("key owner follows a closed shift", func(t *testing.T) {
		aliceToken, oldRoom, _ := adminLoginAs(t, h, "alice", "pw-alice")
		created := doJSONReq(t, h, http.MethodPost, "/api/v1/keys", aliceToken, map[string]any{"name": "alice key"})
		if created.Code != http.StatusCreated {
			t.Fatalf("alice key = %d: %s", created.Code, created.Body.String())
		}
		aliceKey, _ := adminDecode(t, created)["key"].(string)
		raw, err := deps.Store.GetMeta("integration_keys")
		if err != nil {
			t.Fatal(err)
		}
		var stored []v1KeyRecord
		if err := json.Unmarshal([]byte(raw), &stored); err != nil {
			t.Fatal(err)
		}
		ownerFound := false
		for _, k := range stored {
			if k.Room == oldRoom && k.Owner == "alice" {
				ownerFound = true
			}
		}
		if !ownerFound {
			t.Fatalf("created key did not persist owner alice: %s", raw)
		}

		// Close the shift from the desk (never reopened) and open a new one for
		// the same owner; the key must follow.
		if !deps.Rooms.CloseWithReason(oldRoom, "closed_by_desk") {
			t.Fatalf("close %s", oldRoom)
		}
		_, newRoom, _ := adminLoginAs(t, h, "alice", "pw-alice")
		if newRoom == oldRoom {
			t.Fatalf("expected a fresh shift, still %s", newRoom)
		}
		me := doJSONReq(t, h, http.MethodGet, "/api/v1/me", aliceKey, nil)
		if me.Code != http.StatusOK {
			t.Fatalf("key after owner shift change = %d: %s", me.Code, me.Body.String())
		}
		if got := adminDecode(t, me)["shift"]; got != newRoom {
			t.Fatalf("key shift = %v, want followed room %s (old %s)", got, newRoom, oldRoom)
		}
	})

	t.Run("key use writes lastUsedAt", func(t *testing.T) {
		if rec := doJSONReq(t, h, http.MethodGet, "/api/v1/me", keyToken, nil); rec.Code != http.StatusOK {
			t.Fatalf("key me = %d: %s", rec.Code, rec.Body.String())
		}
		list := adminDecode(t, doJSONReq(t, h, http.MethodGet, "/api/v1/keys", token, nil))
		items, _ := list["items"].([]any)
		for _, raw := range items {
			item, _ := raw.(map[string]any)
			if item["id"] == keyID {
				last, _ := item["lastUsedAt"].(string)
				if last == "" {
					t.Fatalf("lastUsedAt missing after key use: %v", item)
				}
				return
			}
		}
		t.Fatalf("key %s missing from list: %v", keyID, list["items"])
	})

	t.Run("admin errors are localized", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/keys", token, map[string]any{"name": "x"})
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("short key name = %d: %s", rec.Code, rec.Body.String())
		}
		body := adminDecode(t, rec)
		if body["message"] == "bad_key_name" || body["message"] == "" {
			t.Fatalf("message not localized: %v", body)
		}
		if want := v1NodeErrorText["bad_key_name"]; body["message"] != want {
			t.Fatalf("message = %v, want %q", body["message"], want)
		}

		// expiresInDays:null is an explicit invalid value in Node, not absent.
		nullExpiry := doJSONReq(t, h, http.MethodPost, "/api/v1/keys", token, map[string]any{
			"name": "null expiry", "expiresInDays": nil,
		})
		if nullExpiry.Code != http.StatusBadRequest || adminDecode(t, nullExpiry)["error"] != "bad_key_expiry" {
			t.Fatalf("null expiresInDays = %d: %s", nullExpiry.Code, nullExpiry.Body.String())
		}
	})

	t.Run("sessions registry aggregates rooms and revokes across them", func(t *testing.T) {
		aliceToken, aliceRoom, aliceSID := adminLoginAs(t, h, "alice", "pw-alice")
		if rec := doJSONReq(t, h, http.MethodGet, "/api/v1/me", aliceToken, nil); rec.Code != http.StatusOK {
			t.Fatalf("alice me = %d: %s", rec.Code, rec.Body.String())
		}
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
		sessions, _ := body["sessions"].([]any)
		if len(sessions) < 2 {
			t.Fatalf("sessions = %v, want the registry across rooms", body["sessions"])
		}
		var alice, chief map[string]any
		for _, raw := range sessions {
			item, _ := raw.(map[string]any)
			switch item["sid"] {
			case aliceSID:
				alice = item
			}
			if item["login"] == "chief" {
				chief = item
			}
		}
		if alice == nil || chief == nil {
			t.Fatalf("registry missing chief/alice: %v", body["sessions"])
		}
		if alice["room"] != aliceRoom || alice["status"] != "ONLINE" || alice["isOnline"] != true {
			t.Fatalf("alice session = %v", alice)
		}
		// Node's registry fields that a WebSocket-client projection cannot know.
		for _, field := range []string{"apiCalls", "ip", "userAgent", "deviceKind", "activeSockets", "createdAt", "lastSeenAt"} {
			if _, found := alice[field]; !found {
				t.Fatalf("session missing %s: %v", field, alice)
			}
		}
		if _, ok := body["devices"].([]any); !ok {
			t.Fatalf("devices must be an array: %v", body["devices"])
		}

		// Revoke alice's session from chief's token: sid, sockets and status
		// change across rooms (app.mjs:404-417).
		revoke := doJSONReq(t, h, http.MethodPost, "/api/v1/sessions/"+aliceSID+"/revoke", token, nil)
		if revoke.Code != http.StatusOK {
			t.Fatalf("revoke = %d: %s", revoke.Code, revoke.Body.String())
		}
		revoked := adminDecode(t, revoke)
		if revoked["ok"] != true || revoked["sid"] != aliceSID {
			t.Fatalf("revoke response = %v", revoked)
		}
		if me := doJSONReq(t, h, http.MethodGet, "/api/v1/me", aliceToken, nil); me.Code != http.StatusUnauthorized {
			t.Fatalf("revoked session token = %d, want 401: %s", me.Code, me.Body.String())
		}
		after := adminDecode(t, doJSONReq(t, h, http.MethodGet, "/api/v1/sessions", token, nil))
		revokedState := false
		for _, raw := range after["sessions"].([]any) {
			item, _ := raw.(map[string]any)
			if item["sid"] == aliceSID && item["status"] == "REVOKED" && item["isOnline"] == false {
				revokedState = true
			}
		}
		if !revokedState {
			t.Fatalf("alice session not REVOKED: %v", after["sessions"])
		}
	})

	t.Run("session status transitions ONLINE IDLE REVOKED", func(t *testing.T) {
		now := time.UnixMilli(1_700_000_000_000)
		reg := newV1SessionRegistry(func() time.Time { return now })
		claims := auth.Claims{Role: "DISPATCHER", Login: "disp", Room: "K7Q2", SID: "sid-1", Dev: "AB12", DevName: "Chrome · Windows"}
		reg.register(claims, "10.0.0.5", "Mozilla/5.0 (iPhone)", true)

		data := reg.data(nil)
		first := data["sessions"].([]map[string]any)[0]
		if first["status"] != "ONLINE" || first["isOnline"] != true || first["activeSockets"] != 0 || first["apiCalls"] != 1 {
			t.Fatalf("registered session = %v", first)
		}

		reg.socketOpen("sid-1")
		data = reg.data(nil)
		first = data["sessions"].([]map[string]any)[0]
		if first["activeSockets"] != 1 || first["status"] != "ONLINE" {
			t.Fatalf("open socket session = %v", first)
		}

		reg.socketClose("sid-1")
		now = now.Add(2 * time.Minute)
		data = reg.data(nil)
		first = data["sessions"].([]map[string]any)[0]
		if first["activeSockets"] != 0 || first["status"] != "IDLE" || first["isOnline"] != false {
			t.Fatalf("idle session = %v", first)
		}
		if summary := data["summary"].(map[string]any); summary["onlineSessions"] != 0 || summary["activeDesks"] != 0 {
			t.Fatalf("idle summary = %v", summary)
		}

		reg.revoke("sid-1")
		data = reg.data(nil)
		first = data["sessions"].([]map[string]any)[0]
		if first["status"] != "REVOKED" || first["isOnline"] != false {
			t.Fatalf("revoked session = %v", first)
		}
		devices := data["devices"].([]map[string]any)
		if len(devices) != 1 || devices[0]["isOnline"] != false {
			t.Fatalf("device registry = %v, want one offline device", devices)
		}
	})

	t.Run("refresh and role switch keep one live session", func(t *testing.T) {
		bobToken, bobRefresh, bobRoom, bobSID := adminLoginDetails(t, h, "bob", "pw-bob")

		refreshed := doJSONReq(t, h, http.MethodPost, "/api/refresh", "", map[string]any{"refreshToken": bobRefresh})
		if refreshed.Code != http.StatusOK {
			t.Fatalf("refresh = %d: %s", refreshed.Code, refreshed.Body.String())
		}
		refreshedBody := adminDecode(t, refreshed)
		if refreshedBody["sid"] != bobSID {
			t.Fatalf("refresh sid = %v, want carried %s", refreshedBody["sid"], bobSID)
		}
		bobToken, _ = refreshedBody["token"].(string)
		if bobToken == "" {
			t.Fatalf("refresh token missing: %v", refreshedBody)
		}

		switched := doJSONReq(t, h, http.MethodPost, "/api/role", bobToken, map[string]any{"role": "DISPATCHER"})
		if switched.Code != http.StatusOK {
			t.Fatalf("role switch = %d: %s", switched.Code, switched.Body.String())
		}
		switchedBody := adminDecode(t, switched)
		if switchedBody["sid"] != bobSID {
			t.Fatalf("role-switch sid = %v, want carried %s", switchedBody["sid"], bobSID)
		}

		sessions := adminDecode(t, doJSONReq(t, h, http.MethodGet, "/api/v1/sessions", token, nil))
		count := 0
		var found map[string]any
		for _, raw := range sessions["sessions"].([]any) {
			item, _ := raw.(map[string]any)
			if item["login"] == "bob" {
				count++
				found = item
			}
		}
		if count != 1 {
			t.Fatalf("bob sessions = %d, want one entry after refresh/role switch: %v", count, sessions["sessions"])
		}
		if found["sid"] != bobSID || found["room"] != bobRoom || found["role"] != "DISPATCHER" || found["status"] == "REVOKED" {
			t.Fatalf("bob registry entry = %v", found)
		}
	})

	t.Run("logout marks REVOKED and closes other-room sockets", func(t *testing.T) {
		srv := httptest.NewServer(h)
		defer srv.Close()
		aliceToken, aliceRoom, aliceSID := adminLoginAs(t, h, "alice", "pw-alice")
		if aliceRoom == "" {
			t.Fatal("alice room missing")
		}
		conn := adminWSDial(t, srv, aliceToken)

		// The logout comes from alice's own token, but the registry/status must
		// still end up REVOKED for every /api/v1/sessions reader.
		if rec := doJSONReq(t, h, http.MethodPost, "/api/logout", aliceToken, nil); rec.Code != http.StatusOK {
			t.Fatalf("logout = %d: %s", rec.Code, rec.Body.String())
		}
		if me := doJSONReq(t, h, http.MethodGet, "/api/v1/me", aliceToken, nil); me.Code != http.StatusUnauthorized {
			t.Fatalf("token after logout = %d, want 401", me.Code)
		}
		sessions := adminDecode(t, doJSONReq(t, h, http.MethodGet, "/api/v1/sessions", token, nil))
		entry := adminSessionStatus(t, sessions, aliceSID)
		if entry == nil || entry["status"] != "REVOKED" || entry["isOnline"] != false {
			t.Fatalf("logout session = %v, want REVOKED", entry)
		}
		adminWSExpectClosed(t, conn, 4003)
	})

	t.Run("desk revoke enforces shift scope and closes sockets", func(t *testing.T) {
		srv := httptest.NewServer(h)
		defer srv.Close()
		// A session in another shift is forbidden, like Node's mayRevoke().
		otherToken, _, otherSID := adminLoginAs(t, h, "alice", "pw-alice")
		forbidden := doJSONReq(t, h, http.MethodPost, "/api/sessions/revoke", token, map[string]any{"sid": otherSID})
		if forbidden.Code != http.StatusForbidden {
			t.Fatalf("cross-shift revoke = %d, want 403: %s", forbidden.Code, forbidden.Body.String())
		}
		if me := doJSONReq(t, h, http.MethodGet, "/api/v1/me", otherToken, nil); me.Code != http.StatusOK {
			t.Fatalf("cross-shift revoke must not revoke token: %d", me.Code)
		}
		unknown := doJSONReq(t, h, http.MethodPost, "/api/sessions/revoke", token, map[string]any{"sid": "no-such-sid"})
		if unknown.Code != http.StatusNotFound {
			t.Fatalf("unknown sid revoke = %d, want 404: %s", unknown.Code, unknown.Body.String())
		}

		// Chief sits in the same shift and revokes alice's sid over the desk API.
		login := doJSONReq(t, h, http.MethodPost, "/api/login", "", map[string]any{
			"login": "alice", "password": "pw-alice", "room": chiefRoom,
		})
		if login.Code != http.StatusOK {
			t.Fatalf("alice same-room login = %d: %s", login.Code, login.Body.String())
		}
		loginBody := adminDecode(t, login)
		aliceToken, _ := loginBody["token"].(string)
		aliceSID, _ := loginBody["sid"].(string)
		conn := adminWSDial(t, srv, aliceToken)

		revoke := doJSONReq(t, h, http.MethodPost, "/api/sessions/revoke", token, map[string]any{"sid": aliceSID})
		if revoke.Code != http.StatusOK {
			t.Fatalf("desk revoke = %d: %s", revoke.Code, revoke.Body.String())
		}
		if got := adminDecode(t, revoke)["revokedCount"]; got != float64(1) {
			t.Fatalf("revokedCount = %v", got)
		}
		if me := doJSONReq(t, h, http.MethodGet, "/api/v1/me", aliceToken, nil); me.Code != http.StatusUnauthorized {
			t.Fatalf("token after desk revoke = %d, want 401", me.Code)
		}
		sessions := adminDecode(t, doJSONReq(t, h, http.MethodGet, "/api/v1/sessions", token, nil))
		entry := adminSessionStatus(t, sessions, aliceSID)
		if entry == nil || entry["status"] != "REVOKED" {
			t.Fatalf("desk revoke session = %v, want REVOKED", entry)
		}
		adminWSExpectClosed(t, conn, 4003)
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
			OpenAPI    string                               `json:"openapi"`
			Paths      map[string]map[string]map[string]any `json:"paths"`
			Components struct {
				SecuritySchemes map[string]any `json:"securitySchemes"`
			} `json:"components"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &spec); err != nil {
			t.Fatalf("decode spec: %v", err)
		}
		if spec.OpenAPI != "3.0.3" {
			t.Fatalf("openapi = %q", spec.OpenAPI)
		}
		if spec.Components.SecuritySchemes["bearer"] == nil {
			t.Fatalf("securitySchemes.bearer missing: %v", spec.Components.SecuritySchemes)
		}
		ops := 0
		for _, methods := range spec.Paths {
			ops += len(methods)
		}
		want := len(inv.API) + len(inv.V1)
		if _, documented := spec.Paths["/healthz"]; documented {
			want++ // /healthz is registered outside app.mjs's route table
		}
		if ops != want {
			t.Fatalf("spec operations = %d, want %d (the inventory plus /healthz)", ops, want)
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
		for _, path := range []string{"/api/v1/keys", "/api/v1/webhooks", "/api/v1/access", "/api/v1/sessions", "/api/v1/sessions/{id}/revoke", "/api/docs", "/healthz"} {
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
