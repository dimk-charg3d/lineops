package httpapi

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"
)

type aiCrewNeed struct {
	Category string `json:"category"`
	Count    int    `json:"count"`
}

type aiParsedCall struct {
	Aircraft                  *string      `json:"aircraft"`
	Stand                     *string      `json:"stand"`
	Flight                    *string      `json:"flight"`
	DefectName                string       `json:"defectName"`
	AtaChapter                string       `json:"ataChapter"`
	System                    string       `json:"system"`
	Priority                  string       `json:"priority"`
	RecommendedSpecialization string       `json:"recommendedSpecialization"`
	Crew                      []aiCrewNeed `json:"crew"`
	MelCategory               string       `json:"melCategory"`
	Confidence                float64      `json:"confidence"`
}

func parseCallLocal(text string) aiParsedCall {
	aircraft := extractAircraft(text)
	flight := extractFlight(text)
	stand := extractStand(text, aircraft, flight)

	ata := "29"
	defectName := "Техническая неисправность ВС"
	priority := "URGENT"
	for _, rule := range aiKeywordRules {
		if rule.re.MatchString(text) {
			ata = rule.ata
			defectName = rule.name
			break
		}
	}

	meta, ok := aiAtaCatalog[ata]
	if !ok {
		meta = aiAtaCatalog["29"]
	}
	if !meta.CanDefer {
		priority = "AOG"
	}

	if rePriorityAOG.MatchString(text) {
		priority = "AOG"
	} else if rePriorityUrgent.MatchString(text) {
		priority = "URGENT"
	} else if rePriorityRoutine.MatchString(text) {
		priority = "ROUTINE"
	}

	conf := 0.82
	if aircraft != nil && stand != nil {
		conf = 0.95
	}

	return aiParsedCall{
		Aircraft:                  aircraft,
		Stand:                     stand,
		Flight:                    flight,
		DefectName:                defectName,
		AtaChapter:                ata,
		System:                    meta.Name,
		Priority:                  priority,
		RecommendedSpecialization: meta.Specialization,
		Crew:                      []aiCrewNeed{{Category: meta.Specialization, Count: 1}},
		MelCategory:               meta.MelCategory,
		Confidence:                conf,
	}
}

var (
	reAircraftRA      = regexp.MustCompile(`(?i)(?:^|[^a-zа-я0-9])(?:RA|РА)[- ]?(\d{5})(?:$|[^a-zа-я0-9])`)
	reAircraftForeign = regexp.MustCompile(`(?i)(?:^|[^a-zа-я0-9])(V[PQ]-[A-Z]{3}|EI-[A-Z]{3}|EW-\d{3}[A-Z]{2})(?:$|[^a-zа-я0-9])`)
	reAircraftBoard   = regexp.MustCompile(`(?i)(?:борт|самол[её]т|вс)\s*(?:номер|№)?\s*(\d{5})(?:$|[^a-zа-я0-9])`)
	reFlightPrefix    = regexp.MustCompile(`(?i)(?:рейс|flight|flt)\s*№?\s*([A-Za-zА-Яа-я0-9]{2,3})?[- ]?(\d{3,4})(?:$|[^a-zа-я0-9])`)
	reFlightCode      = regexp.MustCompile(`(?i)(?:^|[^a-zа-я0-9])(SU|СУ|AFL|АФЛ|S7|FV|DP)[- ]?(\d{3,4})(?:$|[^a-zа-я0-9])`)
	reStandExplicit   = regexp.MustCompile(`(?i)(?:стоянк[аеиуй]|на\s+стоянку|м[./]?с|место|гейт|gate|stand|ст\.?|перрон|сектор)\s*№?\s*([0-9]{1,3}[A-Za-zА-Яа-я]?)\b`)
	reStandPrep       = regexp.MustCompile(`(?i)(?:^|\s)(?:на|к|у)\s+№?\s*([0-9]{1,3}[A-Za-zА-Яа-я]?)(?:\b|[,\s])`)
	reStandS          = regexp.MustCompile(`(?i)\bS-?([0-9]{1,3}[A-Za-z]?)\b`)
	reStandFallback   = regexp.MustCompile(`\b([0-9]{2,3}[A-Za-zА-Яа-я]?)\b`)
	rePriorityAOG     = regexp.MustCompile(`(?i)aog|аог|срочно|критич|аварийн|no-go|ногоу|срыв.*вылет|угроз.*вылет|чс`)
	rePriorityUrgent  = regexp.MustCompile(`(?i)urgent|оперативн|быстро|важно|в первую очередь`)
	rePriorityRoutine = regexp.MustCompile(`(?i)routine|план|не влияет|не срочно|транзит|daily`)
)

func normalizeStandSuffix(raw string) string {
	s := strings.ToUpper(raw)
	s = strings.ReplaceAll(s, "А", "A")
	s = strings.ReplaceAll(s, "В", "B")
	s = strings.ReplaceAll(s, "С", "C")
	return s
}

func extractAircraft(text string) *string {
	if m := reAircraftRA.FindStringSubmatch(text); len(m) > 1 {
		v := "RA-" + m[1]
		return &v
	}
	if m := reAircraftForeign.FindStringSubmatch(text); len(m) > 1 {
		v := strings.ToUpper(m[1])
		return &v
	}
	if m := reAircraftBoard.FindStringSubmatch(text); len(m) > 1 {
		v := "RA-" + m[1]
		return &v
	}
	return nil
}

func extractFlight(text string) *string {
	m := reFlightPrefix.FindStringSubmatch(text)
	if len(m) == 0 {
		m = reFlightCode.FindStringSubmatch(text)
	}
	if len(m) >= 3 {
		carrier := strings.ToUpper(m[1])
		if carrier == "" || carrier == "СУ" || carrier == "АФЛ" || carrier == "AFL" {
			carrier = "SU"
		}
		num := m[2]
		if num != "" {
			v := carrier + "-" + num
			return &v
		}
	}
	return nil
}

func extractStand(text string, exclude ...*string) *string {
	clean := text
	for _, ex := range exclude {
		if ex != nil && *ex != "" {
			clean = strings.ReplaceAll(clean, *ex, " ")
		}
	}
	for _, re := range []*regexp.Regexp{reStandExplicit, reStandPrep, reStandS, reStandFallback} {
		if m := re.FindStringSubmatch(clean); len(m) > 1 {
			v := normalizeStandSuffix(m[1])
			return &v
		}
	}
	return nil
}

// aiParseCall is the LineOps Copilot parser for POST /api/ai/parse-call.
// It enriches via AI_API_URL / OLLAMA_BASE_URL when configured, and falls back
// deterministically to local regex/ATA rules (matching server/ai.mjs) otherwise.
func (d *deps) aiParseCall(w http.ResponseWriter, r *http.Request) {
	if _, ok := d.access(w, r); !ok {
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
	text := strings.TrimSpace(in.Text)
	base := parseCallLocal(text)

	baseURL := strings.TrimSpace(os.Getenv("AI_API_URL"))
	if baseURL == "" {
		baseURL = strings.TrimSpace(os.Getenv("OLLAMA_BASE_URL"))
	}
	if baseURL == "" {
		writeJSON(w, r, http.StatusOK, map[string]any{
			"ok":        true,
			"assistant": "LineOps Copilot",
			"provider":  "local",
			"rawText":   text,
			"parsed":    base,
		})
		return
	}

	model := strings.TrimSpace(os.Getenv("AI_MODEL"))
	if model == "" {
		model = "gpt-4o-mini"
	}
	payload, _ := json.Marshal(map[string]any{
		"model": model,
		"messages": []map[string]string{
			{"role": "system", "content": "You are LineOps Copilot. Extract aircraft call parameters as JSON: {aircraft, stand, flight, defectName, ataChapter, priority, recommendedSpecialization}."},
			{"role": "user", "content": text},
		},
		"temperature": 0.1,
	})

	endpoint := strings.TrimRight(baseURL, "/") + "/v1/chat/completions"
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		writeJSON(w, r, http.StatusOK, map[string]any{"ok": true, "assistant": "LineOps Copilot", "provider": "local", "rawText": text, "parsed": base})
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
		writeJSON(w, r, http.StatusOK, map[string]any{"ok": true, "assistant": "LineOps Copilot", "provider": "local", "rawText": text, "parsed": base})
		return
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
	var parsed map[string]any
	if json.Unmarshal(body, &parsed) != nil {
		writeJSON(w, r, http.StatusOK, map[string]any{"ok": true, "assistant": "LineOps Copilot", "provider": "local", "rawText": text, "parsed": base})
		return
	}
	writeJSON(w, r, http.StatusOK, map[string]any{
		"ok":        true,
		"assistant": "LineOps Copilot",
		"provider":  "llm",
		"rawText":   text,
		"parsed":    base,
		"raw":       parsed,
	})
}
