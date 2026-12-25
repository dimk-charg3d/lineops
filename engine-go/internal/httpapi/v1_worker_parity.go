package httpapi

import (
	"encoding/json"
	"math"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
)

func jsTruthy(v any) bool {
	switch x := v.(type) {
	case nil:
		return false
	case bool:
		return x
	case float64:
		return x != 0 && !math.IsNaN(x)
	case string:
		return x != ""
	default:
		return true
	}
}

// v1ValidateWorkerUpdates mirrors WORKER_EDITABLE for the fields the PATCH
// route maps from API names (server/host.mjs:376-403,1562-1570).
func v1ValidateWorkerUpdates(updates map[string]any) bool {
	for k, v := range updates {
		switch k {
		case "employeeNumber":
			s, ok := v.(string)
			if !ok || !v1EmployeeNumberRe.MatchString(s) {
				return false
			}
		case "categoryCode":
			s, ok := v.(string)
			if !ok || (s != "B1" && s != "B2" && s != "A") {
				return false
			}
		case "ratings":
			if !v1ValidRatings(v) {
				return false
			}
		case "baseId":
			s, ok := v.(string)
			if !ok || utf8.RuneCountInString(s) > 40 {
				return false
			}
		case "vehicle":
			s, ok := v.(string)
			if !ok || (s != "PEDESTRIAN" && s != "APRON_VEHICLE" && s != "SHUTTLE" && s != "WALK") {
				return false
			}
		case "offShift", "externalAck":
			if _, ok := v.(bool); !ok {
				return false
			}
		case "phone":
			s, ok := v.(string)
			if !ok {
				return false
			}
			if s != "" && !v1WorkerPhoneRe.MatchString(strings.TrimSpace(s)) {
				return false
			}
		default:
			return false
		}
	}
	return true
}

func v1ValidRatings(v any) bool {
	arr, ok := v.([]any)
	if !ok || len(arr) < 1 || len(arr) > 6 {
		return false
	}
	for _, item := range arr {
		m, ok := item.(map[string]any)
		if !ok {
			return false
		}
		typesRaw, ok := m["aircraftTypes"].([]any)
		if !ok || len(typesRaw) > 20 {
			return false
		}
		for _, t := range typesRaw {
			s, ok := t.(string)
			if !ok || utf8.RuneCountInString(s) > 40 {
				return false
			}
		}
		valid, ok := m["validUntil"].(string)
		if !ok || !v1WorkerDateRe.MatchString(valid) {
			return false
		}
	}
	return true
}

func v1ExternalAckSet(st engine.State) map[string]bool {
	out := map[string]bool{}
	for _, w := range st.Workers {
		if w.ExternalAck != nil && *w.ExternalAck {
			out[w.ID] = true
		}
	}
	return out
}

// v1RefreshManualAck is the HTTP-side equivalent of Host.refreshManualAck()
// (server/host.mjs:1713-1719): the manual-ack set is the union of desk marks,
// connected engineer workers and workers whose calls are answered via API.
func (d *deps) v1RefreshManualAck(room *hub.Room, prevExternal map[string]bool) {
	if room == nil {
		return
	}
	st := room.Host.State()
	engineers := map[string]bool{}
	for _, c := range room.Host.ClientsInfo() {
		if v1Str(c["role"]) == hub.RoleEngineer {
			if id := v1Str(c["workerId"]); id != "" {
				engineers[id] = true
			}
		}
	}
	external := v1ExternalAckSet(st)
	seen := map[string]bool{}
	ids := make([]string, 0)
	add := func(id string) {
		if id != "" && !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	for _, id := range st.ManualAckWorkerIds {
		if prevExternal[id] && !external[id] && !engineers[id] {
			continue
		}
		add(id)
	}
	for id := range engineers {
		add(id)
	}
	for id := range external {
		add(id)
	}
	sort.Strings(ids)
	raw, _ := json.Marshal(map[string]any{
		"type": string(engine.CmdSetManualAck), "workerIds": ids,
	})
	_ = room.Host.DispatchJSON(raw)
}

// v1ValidateWorkerCreateExtras enforces the host #validate ADD_WORKER rules
// that the API route feeds: typed phone/position, aircraftGroups and
// ratingsValidUntil (server/host.mjs:1587-1599).
func v1ValidateWorkerCreateExtras(body map[string]any) bool {
	if raw, exists := body["phone"]; exists && jsTruthy(raw) {
		s, ok := raw.(string)
		if !ok {
			return false
		}
		if !v1WorkerPhoneRe.MatchString(strings.TrimSpace(s)) {
			return false
		}
	}
	if raw, exists := body["position"]; exists && jsTruthy(raw) {
		s, ok := raw.(string)
		if !ok {
			return false
		}
		if utf8.RuneCountInString(s) > 60 || strings.ContainsAny(s, "<>") {
			return false
		}
		for _, r := range s {
			if r < 0x20 || r == 0x7f {
				return false
			}
		}
	}
	if raw, exists := body["aircraftGroups"]; exists && jsTruthy(raw) {
		arr, ok := raw.([]any)
		if !ok {
			return false
		}
		if len(arr) > 3 {
			return false
		}
		for _, g := range arr {
			name, ok := g.(string)
			if !ok || (name != "NARROW" && name != "WIDE" && name != "REGIONAL") {
				return false
			}
		}
	}
	if raw, exists := body["ratingsValidUntil"]; exists && jsTruthy(raw) {
		s, ok := raw.(string)
		if !ok || !v1WorkerDateRe.MatchString(s) {
			return false
		}
	}
	return true
}
