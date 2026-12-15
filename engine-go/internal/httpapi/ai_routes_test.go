package httpapi

import (
	"net/http"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
)

func TestV1EmergencyLifecycle(t *testing.T) {
	d := testDeps(t)
	h := NewRouter(d)
	if _, err := d.Rooms.Create("EM1", []byte(testSnapshot), d.Store); err != nil {
		t.Fatalf("create room: %v", err)
	}
	t.Cleanup(func() { d.Rooms.Close("EM1") })
	token, err := auth.IssueJWT(auth.Claims{
		Login: "em-desk", Role: hub.RoleShiftLead, Room: "EM1", SID: "em-sid", Typ: "access",
	}, d.Secret, time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	if rec := v1Req(t, h, http.MethodGet, "/api/v1/emergency", "", nil, nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated GET = %d, want 401", rec.Code)
	}

	rec := v1Req(t, h, http.MethodGet, "/api/v1/emergency", token, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("initial GET = %d: %s", rec.Code, rec.Body.String())
	}
	if body := v1Body(t, rec); body["active"] != nil || len(v1AnyList(body["history"])) != 0 {
		t.Fatalf("initial state = %v", body)
	}

	rec = v1Req(t, h, http.MethodPost, "/api/v1/emergency", token, nil, map[string]any{"kind": "AIR", "reason": "тест"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("declare = %d: %s", rec.Code, rec.Body.String())
	}
	declared := v1Body(t, rec)
	if declared["kind"] != "AIR" {
		t.Fatalf("declared = %v", declared)
	}
	roll, _ := declared["roll"].(map[string]any)
	if count, _ := roll["total"].(float64); count == 0 {
		t.Fatalf("declared roll is empty: %v", declared)
	}

	rec = v1Req(t, h, http.MethodPost, "/api/v1/emergency/clear", token, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("clear = %d: %s", rec.Code, rec.Body.String())
	}
	if cleared := v1Body(t, rec); cleared["clearedAt"] == nil {
		t.Fatalf("clear response has no clearedAt: %v", cleared)
	}

	rec = v1Req(t, h, http.MethodGet, "/api/v1/emergency", token, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("final GET = %d: %s", rec.Code, rec.Body.String())
	}
	body := v1Body(t, rec)
	if body["active"] != nil || len(v1AnyList(body["history"])) != 1 {
		t.Fatalf("final state = %v", body)
	}

	rec = v1Req(t, h, http.MethodPost, "/api/v1/emergency/clear", token, nil, nil)
	if rec.Code != http.StatusConflict {
		t.Fatalf("double clear = %d, want 409: %s", rec.Code, rec.Body.String())
	}
}

func TestAIAuxiliaryRoutes(t *testing.T) {
	d := testDeps(t)
	h := NewRouter(d)
	if _, err := d.Rooms.Create("AI1", []byte(testSnapshot), d.Store); err != nil {
		t.Fatalf("create room: %v", err)
	}
	t.Cleanup(func() { d.Rooms.Close("AI1") })
	token, err := auth.IssueJWT(auth.Claims{
		Login: "ai-desk", Role: hub.RoleDispatcher, Room: "AI1", SID: "ai-sid", Typ: "access",
	}, d.Secret, time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	// mel-advice is public in Node (server/app.mjs:1405).
	rec := v1Req(t, h, http.MethodPost, "/api/ai/mel-advice", "", nil, map[string]any{"ataChapter": "29"})
	if rec.Code != http.StatusOK {
		t.Fatalf("mel-advice = %d: %s", rec.Code, rec.Body.String())
	}
	if body := v1Body(t, rec); body["ataChapter"] != "29" || body["melCategory"] != "B" {
		t.Fatalf("mel-advice body = %v", body)
	}

	for _, path := range []string{"/api/ai/explain-dispatch", "/api/ai/shift-summary", "/api/ai/copilot"} {
		if rec := v1Req(t, h, http.MethodPost, path, "", nil, map[string]any{}); rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s unauthenticated = %d, want 401", path, rec.Code)
		}
	}

	if rec := v1Req(t, h, http.MethodPost, "/api/ai/explain-dispatch", token, nil, map[string]any{"taskId": "call-1", "stand": "104", "etaMin": 6.2}); rec.Code != http.StatusOK {
		t.Fatalf("explain-dispatch = %d: %s", rec.Code, rec.Body.String())
	}
	if rec := v1Req(t, h, http.MethodPost, "/api/ai/shift-summary", token, nil, nil); rec.Code != http.StatusOK {
		t.Fatalf("shift-summary = %d: %s", rec.Code, rec.Body.String())
	}
	rec = v1Req(t, h, http.MethodPost, "/api/ai/copilot", token, nil, map[string]any{"prompt": "есть ли риск sla?"})
	if rec.Code != http.StatusOK {
		t.Fatalf("copilot = %d: %s", rec.Code, rec.Body.String())
	}
	if body := v1Body(t, rec); body["intent"] != "SLA_RISK" || body["reply"] == "" {
		t.Fatalf("copilot body = %v", body)
	}
}
