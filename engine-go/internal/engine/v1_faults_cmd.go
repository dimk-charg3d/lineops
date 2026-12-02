package engine

import (
	"encoding/json"
	"math"
	"strings"
)

// mergeFaultCatalogPatch mirrors patchFaultCatalog() from
// src/constants/faultCatalog.ts:1848-1861: the cleaned patch is merged into
// the previous override instead of replacing it. Values are cleaned like
// cleanPatch() (invalid types and unknown keys are dropped, null clears the
// three nullable fields).
func mergeFaultCatalogPatch(previous, patch json.RawMessage) json.RawMessage {
	merged := map[string]any{}
	if len(previous) > 0 {
		_ = json.Unmarshal(previous, &merged)
	}
	var incoming map[string]any
	if len(patch) == 0 || json.Unmarshal(patch, &incoming) != nil {
		raw, _ := json.Marshal(merged)
		return raw
	}
	for key, value := range incoming {
		if cleaned, ok := cleanFaultPatchValue(key, value); ok {
			merged[key] = cleaned
		}
	}
	raw, _ := json.Marshal(merged)
	return raw
}

var (
	faultCategories  = map[string]bool{"B1": true, "B2": true, "A": true}
	faultPriorities  = map[string]bool{"AOG": true, "URGENT": true, "ROUTINE": true}
	faultMELs        = map[string]bool{"A": true, "B": true, "C": true, "D": true}
	faultVehicleKind = map[string]bool{
		"FUEL_TRUCK": true, "OIL_TRUCK": true, "LIFT": true, "AVIONICS_TEST_SET": true,
		"BORESCOPE_CART": true, "GPU": true, "NITROGEN_CART": true, "HYDRAULIC_CART": true,
		"OXYGEN_CART": true, "WHEEL_CHANGE_TRUCK": true, "AIR_START_UNIT": true,
	}
)

func cleanFaultPatchValue(key string, value any) (any, bool) {
	switch key {
	case "name":
		if s, ok := value.(string); ok {
			if s = strings.TrimSpace(s); s != "" {
				return cutRunes(s, 200), true
			}
		}
	case "ata":
		if s, ok := value.(string); ok && len(s) == 2 && s[0] >= '0' && s[0] <= '9' && s[1] >= '0' && s[1] <= '9' {
			return s, true
		}
	case "category":
		if s, ok := value.(string); ok && faultCategories[s] {
			return s, true
		}
	case "priority":
		if s, ok := value.(string); ok && faultPriorities[s] {
			return s, true
		}
	case "mel":
		if value == nil {
			return nil, true
		}
		if s, ok := value.(string); ok && faultMELs[s] {
			return s, true
		}
	case "requiredVehicle":
		if value == nil {
			return nil, true
		}
		if s, ok := value.(string); ok && faultVehicleKind[s] {
			return s, true
		}
	case "requiredCrew":
		if list, ok := value.([]any); ok {
			crew := make([]map[string]any, 0, len(list))
			for _, raw := range list {
				row, _ := raw.(map[string]any)
				cat, _ := row["categoryCode"].(string)
				if cat == "" {
					cat, _ = row["category"].(string)
				}
				n, _ := row["count"].(float64)
				if !faultCategories[cat] || n != math.Trunc(n) || n < 1 || n > 20 {
					continue
				}
				crew = append(crew, map[string]any{"categoryCode": cat, "count": int(n)})
			}
			if len(crew) > 0 {
				return crew, true
			}
		}
	case "workSec":
		if n, ok := value.(float64); ok && !math.IsNaN(n) && !math.IsInf(n, 0) {
			return math.Round(math.Max(10, math.Min(8*3600, n))), true
		}
	case "part":
		if value == nil {
			return nil, true
		}
		if m, ok := value.(map[string]any); ok {
			if name, ok := m["name"].(string); ok && strings.TrimSpace(name) != "" {
				out := make(map[string]any, len(m))
				for k, v := range m {
					out[k] = v
				}
				out["name"] = cutRunes(strings.TrimSpace(name), 200)
				return out, true
			}
		}
		if s, ok := value.(string); ok && strings.TrimSpace(s) != "" {
			return map[string]any{"name": cutRunes(strings.TrimSpace(s), 200)}, true
		}
	case "action":
		if s, ok := value.(string); ok {
			return cutRunes(s, 1000), true
		}
	case "keywords":
		if s, ok := value.(string); ok {
			return cutRunes(s, 500), true
		}
	case "specialization":
		if s, ok := value.(string); ok {
			return cutRunes(s, 80), true
		}
	case "hidden":
		if b, ok := value.(bool); ok {
			return b, true
		}
	}
	return nil, false
}

func cutRunes(s string, max int) string {
	runes := []rune(s)
	if len(runes) <= max {
		return s
	}
	return string(runes[:max])
}
