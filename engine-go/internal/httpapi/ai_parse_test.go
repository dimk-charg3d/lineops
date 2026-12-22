package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
)

func TestAiParseCallLocalFallback(t *testing.T) {
	t.Setenv("AI_API_URL", "")
	t.Setenv("OLLAMA_BASE_URL", "")

	d := testDeps(t)
	token, err := auth.IssueJWT(auth.Claims{
		Login: "ai-desk", Role: hub.RoleShiftLead, Room: "AI1", SID: "ai-sid", Typ: "access",
	}, d.Secret, time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	body, _ := json.Marshal(map[string]string{
		"text": "Борт RA-73001 рейс SU 1234 на стоянке 104, утечка гидросистемы, срочно AOG",
	})
	req := httptest.NewRequest(http.MethodPost, "/api/ai/parse-call", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()

	NewRouter(d).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		OK       bool   `json:"ok"`
		Provider string `json:"provider"`
		Parsed   struct {
			Aircraft   *string `json:"aircraft"`
			Stand      *string `json:"stand"`
			Flight     *string `json:"flight"`
			AtaChapter string  `json:"ataChapter"`
			Priority   string  `json:"priority"`
		} `json:"parsed"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if !resp.OK || resp.Provider != "local" {
		t.Fatalf("unexpected ok/provider: %+v", resp)
	}
	if resp.Parsed.Aircraft == nil || *resp.Parsed.Aircraft != "RA-73001" {
		t.Fatalf("expected RA-73001, got %v", resp.Parsed.Aircraft)
	}
	if resp.Parsed.Stand == nil || *resp.Parsed.Stand != "104" {
		t.Fatalf("expected stand 104, got %v", resp.Parsed.Stand)
	}
	if resp.Parsed.Flight == nil || *resp.Parsed.Flight != "SU-1234" {
		t.Fatalf("expected SU-1234, got %v", resp.Parsed.Flight)
	}
	if resp.Parsed.AtaChapter != "29" || resp.Parsed.Priority != "AOG" {
		t.Fatalf("expected ATA 29 / AOG, got %s / %s", resp.Parsed.AtaChapter, resp.Parsed.Priority)
	}
}
