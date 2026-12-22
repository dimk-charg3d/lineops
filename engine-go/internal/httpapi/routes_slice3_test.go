package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
)

func doJSONReq(t *testing.T, h http.Handler, method, path, token string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestSlice3AuthRefreshLogoutRoleV1AndCopilot(t *testing.T) {
	st, err := store.OpenSQLite(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := BootstrapUsers(st, false, nil); err != nil {
		t.Fatal(err)
	}
	h := NewRouter(Deps{
		Users:   st,
		Store:   st,
		Rooms:   hub.NewRoomManager(),
		Secret:  []byte("test-secret-01234567890123456789"),
		Runtime: RuntimeConfig{Registration: true, Docs: true},
	})

	// Account check
	chk := doJSONReq(t, h, http.MethodPost, "/api/account/check", "", map[string]any{"login": "chief", "password": "demo"})
	if chk.Code != http.StatusOK {
		t.Fatalf("account/check = %d: %s", chk.Code, chk.Body.String())
	}

	// Login
	lg := doJSONReq(t, h, http.MethodPost, "/api/login", "", map[string]any{"login": "chief", "password": "demo"})
	if lg.Code != http.StatusOK {
		t.Fatalf("login = %d: %s", lg.Code, lg.Body.String())
	}
	var tokResp struct {
		Token        string `json:"token"`
		RefreshToken string `json:"refreshToken"`
		Room         string `json:"room"`
	}
	_ = json.Unmarshal(lg.Body.Bytes(), &tokResp)
	if tokResp.Token == "" || tokResp.RefreshToken == "" || tokResp.Room == "" {
		t.Fatalf("incomplete login response: %s", lg.Body.String())
	}

	// /api/v1/keys + /api/v1/webhooks SSRF protection (SHIFT_LEAD: manage is lead-only)
	kr := doJSONReq(t, h, http.MethodPost, "/api/v1/keys", tokResp.Token, map[string]any{"name": "ext", "scopes": []string{"read"}})
	if kr.Code != http.StatusCreated || !strings.Contains(kr.Body.String(), "lops_") {
		t.Fatalf("v1/keys = %d: %s", kr.Code, kr.Body.String())
	}
	ssrf := doJSONReq(t, h, http.MethodPost, "/api/v1/webhooks", tokResp.Token, map[string]any{"url": "http://127.0.0.1:8080/hook"})
	if ssrf.Code != http.StatusBadRequest {
		t.Fatalf("v1/webhooks SSRF = %d, want 400", ssrf.Code)
	}

	// Role switch
	rs := doJSONReq(t, h, http.MethodPost, "/api/role", tokResp.Token, map[string]any{"role": "DISPATCHER"})
	if rs.Code != http.StatusOK {
		t.Fatalf("role = %d: %s", rs.Code, rs.Body.String())
	}
	_ = json.Unmarshal(rs.Body.Bytes(), &tokResp)

	// Refresh
	rf := doJSONReq(t, h, http.MethodPost, "/api/refresh", "", map[string]any{"refreshToken": tokResp.RefreshToken})
	if rf.Code != http.StatusOK {
		t.Fatalf("refresh = %d: %s", rf.Code, rf.Body.String())
	}
	_ = json.Unmarshal(rf.Body.Bytes(), &tokResp)

	// /api/v1/track rejects unauthenticated requests
	unauthTrack := doJSONReq(t, h, http.MethodPost, "/api/v1/track", "", map[string]any{"points": []any{}})
	if unauthTrack.Code != http.StatusUnauthorized {
		t.Fatalf("unauth /api/v1/track = %d, want 401", unauthTrack.Code)
	}
	// Authenticated /api/v1/track from a dispatcher is rejected: Node's track
	// scope is shift-lead-only (engineers use their own phone token).
	authTrack := doJSONReq(t, h, http.MethodPost, "/api/v1/track", tokResp.Token, map[string]any{"points": []any{}})
	if authTrack.Code != http.StatusForbidden {
		t.Fatalf("auth /api/v1/track = %d, want 403: %s", authTrack.Code, authTrack.Body.String())
	}

	// LineOps Copilot without AI_API_URL falls back cleanly to local parser
	ai := doJSONReq(t, h, http.MethodPost, "/api/ai/parse-call", tokResp.Token, map[string]any{"text": "МС-104 отказ"})
	if ai.Code != http.StatusOK {
		t.Fatalf("ai/parse-call = %d, want 200: %s", ai.Code, ai.Body.String())
	}

	// Scene & Timeline & Sessions
	if sc := doJSONReq(t, h, http.MethodGet, "/api/scene", tokResp.Token, nil); sc.Code != http.StatusOK {
		t.Fatalf("scene = %d", sc.Code)
	}
	if tl := doJSONReq(t, h, http.MethodGet, "/api/timeline", tokResp.Token, nil); tl.Code != http.StatusOK {
		t.Fatalf("timeline = %d", tl.Code)
	}
	if ss := doJSONReq(t, h, http.MethodGet, "/api/sessions", tokResp.Token, nil); ss.Code != http.StatusOK {
		t.Fatalf("sessions = %d", ss.Code)
	}

	// Logout revokes token across /api/v1/* as well
	lo := doJSONReq(t, h, http.MethodPost, "/api/logout", tokResp.Token, nil)
	if lo.Code != http.StatusOK {
		t.Fatalf("logout = %d", lo.Code)
	}
	revokedV1 := doJSONReq(t, h, http.MethodGet, "/api/v1/events", tokResp.Token, nil)
	if revokedV1.Code != http.StatusUnauthorized {
		t.Fatalf("revoked token on /api/v1/events = %d, want 401", revokedV1.Code)
	}
}
