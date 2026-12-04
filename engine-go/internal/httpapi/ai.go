package httpapi

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

// aiParseCall is the thin LineOps Copilot proxy for POST /api/ai/parse-call.
// Without AI_API_URL / OLLAMA_BASE_URL it returns 503 so VoiceDispatchWidget
// falls back cleanly without carrying 700 lines of hardcoded stubs.
func (d *deps) aiParseCall(w http.ResponseWriter, r *http.Request) {
	if _, ok := d.access(w, r); !ok {
		return
	}
	baseURL := strings.TrimSpace(os.Getenv("AI_API_URL"))
	if baseURL == "" {
		baseURL = strings.TrimSpace(os.Getenv("OLLAMA_BASE_URL"))
	}
	if baseURL == "" {
		writeError(w, r, http.StatusServiceUnavailable, "ai_not_configured")
		return
	}

	raw, err := io.ReadAll(io.LimitReader(r.Body, 16*1024))
	if err != nil {
		writeError(w, r, http.StatusBadRequest, "bad_json")
		return
	}
	var in struct {
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &in) != nil || strings.TrimSpace(in.Text) == "" {
		writeError(w, r, http.StatusBadRequest, "bad_json")
		return
	}

	model := strings.TrimSpace(os.Getenv("AI_MODEL"))
	if model == "" {
		model = "gpt-4o-mini"
	}
	payload, _ := json.Marshal(map[string]any{
		"model": model,
		"messages": []map[string]string{
			{"role": "system", "content": "You are LineOps Copilot. Extract aircraft call parameters as JSON: {standId, defectLabel, categoryCode, priority}."},
			{"role": "user", "content": in.Text},
		},
		"temperature": 0.1,
	})

	endpoint := strings.TrimRight(baseURL, "/") + "/v1/chat/completions"
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		writeError(w, r, http.StatusBadGateway, "ai_unavailable")
		return
	}
	req.Header.Set("Content-Type", "application/json")
	if key := strings.TrimSpace(os.Getenv("AI_API_KEY")); key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil || resp.StatusCode >= 400 {
		if resp != nil {
			resp.Body.Close()
		}
		writeError(w, r, http.StatusBadGateway, "ai_unavailable")
		return
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	var parsed map[string]any
	if json.Unmarshal(body, &parsed) != nil {
		writeError(w, r, http.StatusBadGateway, "ai_unavailable")
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{"ok": true, "assistant": "LineOps Copilot", "raw": parsed})
}
