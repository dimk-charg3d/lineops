package engine

import (
	"encoding/json"
	"math"
	"strconv"
	"strings"
)

func builtinFaultIDSet() map[string]bool {
	out := make(map[string]bool, len(builtinFaults))
	for _, f := range builtinFaults {
		out[f.ID] = true
	}
	return out
}

var faultIDPattern = regexpFaultID()

func regexpFaultID() func(string) bool {
	return func(id string) bool {
		if len(id) < 3 || len(id) > 64 {
			return false
		}
		for i := 0; i < len(id); i++ {
			c := id[i]
			if !((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-') {
				return false
			}
		}
		return true
	}
}

func cleanFaultPatchMap(raw map[string]any) map[string]any {
	out := map[string]any{}
	for key, value := range raw {
		if cleaned, ok := cleanFaultPatchValue(key, value); ok {
			out[key] = cleaned
		}
	}
	return out
}

func parseFaultPatch(raw json.RawMessage) map[string]any {
	out := map[string]any{}
	if len(raw) == 0 {
		return out
	}
	_ = json.Unmarshal(raw, &out)
	return out
}

func faultRawMap(raw json.RawMessage) map[string]any {
	out := map[string]any{}
	_ = json.Unmarshal(raw, &out)
	return out
}

func faultMapRaw(m map[string]any) json.RawMessage {
	raw, err := json.Marshal(m)
	if err != nil {
		return json.RawMessage(`{}`)
	}
	return raw
}

func mergeFaultMaps(base, patch map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range base {
		out[k] = v
	}
	for k, v := range patch {
		out[k] = v
	}
	return out
}

func cleanFaultEntry(raw json.RawMessage) (map[string]any, bool) {
	src := faultRawMap(raw)
	id, _ := src["id"].(string)
	if !faultIDPattern(id) {
		return nil, false
	}
	name, _ := src["name"].(string)
	if len([]rune(strings.TrimSpace(name))) < 3 {
		return nil, false
	}
	ata, _ := src["ata"].(string)
	if len(ata) != 2 || ata[0] < '0' || ata[0] > '9' || ata[1] < '0' || ata[1] > '9' {
		return nil, false
	}
	category, _ := src["category"].(string)
	if category != "B1" && category != "B2" && category != "A" {
		return nil, false
	}
	cleanName := cutRunes(strings.TrimSpace(name), 200)
	out := map[string]any{
		"id":       id,
		"name":     cleanName,
		"ata":      ata,
		"category": category,
	}
	specialization := "авиатехник"
	if s, ok := src["specialization"].(string); ok {
		specialization = cutRunes(s, 80)
	}
	out["specialization"] = specialization
	priority := "URGENT"
	if p, ok := src["priority"].(string); ok && faultPriorities[p] {
		priority = p
	}
	out["priority"] = priority
	if mel, ok := src["mel"].(string); ok && faultMELs[mel] {
		out["mel"] = mel
	}
	crew := []any{}
	if rawCrew, ok := src["requiredCrew"]; ok {
		if cleaned := cleanFaultPatchMap(map[string]any{"requiredCrew": rawCrew}); cleaned["requiredCrew"] != nil {
			if list, ok := cleaned["requiredCrew"].([]map[string]any); ok {
				for _, row := range list {
					crew = append(crew, row)
				}
			}
		}
	}
	if len(crew) == 0 {
		crew = append(crew, map[string]any{"categoryCode": category, "count": 1})
	}
	out["requiredCrew"] = crew
	if v, ok := src["requiredVehicle"].(string); ok && faultVehicleKind[v] {
		out["requiredVehicle"] = v
	}
	workSec := 600.0
	if w, ok := src["workSec"].(float64); ok && !math.IsNaN(w) && !math.IsInf(w, 0) {
		workSec = math.Round(math.Max(10, math.Min(8*3600, w)))
	}
	out["workSec"] = workSec
	part := any(nil)
	if pm, ok := src["part"].(map[string]any); ok {
		if pn, ok := pm["name"].(string); ok {
			copied := map[string]any{}
			for k, v := range pm {
				copied[k] = v
			}
			copied["name"] = cutRunes(pn, 200)
			part = copied
		}
	}
	out["part"] = part
	action := "Проверка по замечанию, неисправность устранена."
	if a, ok := src["action"].(string); ok && strings.TrimSpace(a) != "" {
		action = cutRunes(a, 1000)
	}
	out["action"] = action
	keywords := strings.ToLower(strings.TrimSpace(name))
	if k, ok := src["keywords"].(string); ok && strings.TrimSpace(k) != "" {
		keywords = cutRunes(k, 500)
	}
	out["keywords"] = keywords
	return out, true
}

func normalizeFaultCatalogState(in FaultCatalogState) FaultCatalogState {
	base := builtinFaultIDSet()
	out := FaultCatalogState{Overrides: map[string]json.RawMessage{}, Custom: []json.RawMessage{}}
	for id, raw := range in.Overrides {
		if !base[id] {
			continue
		}
		src := parseFaultPatch(raw)
		clean := cleanFaultPatchMap(src)
		if len(clean) > 0 {
			out.Overrides[id] = faultMapRaw(clean)
		}
	}
	seen := map[string]bool{}
	for _, raw := range in.Custom {
		entry, ok := cleanFaultEntry(raw)
		if !ok {
			continue
		}
		id, _ := entry["id"].(string)
		if base[id] || seen[id] {
			continue
		}
		seen[id] = true
		out.Custom = append(out.Custom, faultMapRaw(entry))
	}
	return out
}

func applyFaultPatchToEntry(entry map[string]any, patch map[string]any) map[string]any {
	out := map[string]any{}
	for k, v := range entry {
		out[k] = v
	}
	for k, v := range patch {
		if v == nil {
			if k == "mel" || k == "requiredVehicle" || k == "requiredAuthorization" || k == "part" {
				delete(out, k)
				continue
			}
		}
		out[k] = v
	}
	return out
}

func patchFaultCatalogState(cat FaultCatalogState, id string, patch map[string]any) FaultCatalogState {
	state := normalizeFaultCatalogState(cat)
	base := builtinFaultIDSet()
	clean := cleanFaultPatchMap(patch)
	if base[id] {
		prev := parseFaultPatch(state.Overrides[id])
		state.Overrides[id] = faultMapRaw(mergeFaultMaps(prev, clean))
	} else {
		for i, raw := range state.Custom {
			entry := faultRawMap(raw)
			if entryID, _ := entry["id"].(string); entryID == id {
				state.Custom[i] = faultMapRaw(applyFaultPatchToEntry(entry, clean))
				break
			}
		}
	}
	return state
}

func (e *Engine) refreshCustomFaults() {
	s := &e.snapshot.State
	out := make([]CustomFaultType, 0, len(s.FaultCatalog.Custom))
	for _, raw := range s.FaultCatalog.Custom {
		var item struct {
			ID       string `json:"id"`
			Name     string `json:"name"`
			ATA      string `json:"ata"`
			Category string `json:"category"`
		}
		if json.Unmarshal(raw, &item) == nil {
			out = append(out, CustomFaultType{ID: item.ID, Name: item.Name, ATA: item.ATA, CategoryCode: item.Category})
		}
	}
	s.CustomFaults = out
}

func (e *Engine) faultKnown(id string) bool {
	s := &e.snapshot.State
	if builtinFaultIDSet()[id] {
		return true
	}
	if _, ok := s.FaultCatalog.Overrides[id]; ok {
		return true
	}
	for _, raw := range s.FaultCatalog.Custom {
		entry := faultRawMap(raw)
		if entryID, _ := entry["id"].(string); entryID == id {
			return true
		}
	}
	return false
}

func (e *Engine) setFaultCatalog(id string, patch json.RawMessage) error {
	s := &e.snapshot.State
	if id == "" || len(patch) == 0 {
		return nil
	}
	if !e.faultKnown(id) {
		return nil
	}
	s.FaultCatalog = patchFaultCatalogState(s.FaultCatalog, id, parseFaultPatch(patch))
	e.refreshCustomFaults()
	e.touch()
	return nil
}

func (e *Engine) addCatalogFault(raw json.RawMessage) bool {
	s := &e.snapshot.State
	if len(raw) == 0 {
		return false
	}
	norm := normalizeFaultCatalogState(FaultCatalogState{Overrides: map[string]json.RawMessage{}, Custom: []json.RawMessage{raw}})
	if len(norm.Custom) == 0 {
		return false
	}
	entry := faultRawMap(norm.Custom[0])
	id, _ := entry["id"].(string)
	name, _ := entry["name"].(string)
	base := builtinFaultIDSet()
	if base[id] {
		return false
	}
	for _, existingRaw := range s.FaultCatalog.Custom {
		existing := faultRawMap(existingRaw)
		if eid, _ := existing["id"].(string); eid == id {
			return false
		}
		if en, _ := existing["name"].(string); strings.EqualFold(strings.TrimSpace(en), strings.TrimSpace(name)) {
			return false
		}
	}
	cat := normalizeFaultCatalogState(s.FaultCatalog)
	cat.Custom = append(cat.Custom, norm.Custom[0])
	s.FaultCatalog = cat
	e.refreshCustomFaults()
	e.touch()
	return true
}

func (e *Engine) removeCatalogFault(id string) {
	s := &e.snapshot.State
	cat := normalizeFaultCatalogState(s.FaultCatalog)
	for _, raw := range cat.Custom {
		entry := faultRawMap(raw)
		if entryID, _ := entry["id"].(string); entryID == id {
			kept := make([]json.RawMessage, 0, len(cat.Custom)-1)
			for _, item := range cat.Custom {
				em := faultRawMap(item)
				if eid, _ := em["id"].(string); eid != id {
					kept = append(kept, item)
				}
			}
			cat.Custom = kept
			s.FaultCatalog = cat
			e.refreshCustomFaults()
			e.touch()
			return
		}
	}
	if builtinFaultIDSet()[id] {
		s.FaultCatalog = patchFaultCatalogState(cat, id, map[string]any{"hidden": true})
		e.refreshCustomFaults()
		e.touch()
	}
}

func (e *Engine) resetFaultCatalog(id string) {
	s := &e.snapshot.State
	cat := normalizeFaultCatalogState(s.FaultCatalog)
	if id == "" {
		s.FaultCatalog = FaultCatalogState{Overrides: map[string]json.RawMessage{}, Custom: []json.RawMessage{}}
		e.refreshCustomFaults()
		e.touch()
		return
	}
	for _, raw := range cat.Custom {
		entry := faultRawMap(raw)
		if entryID, _ := entry["id"].(string); entryID == id {
			kept := make([]json.RawMessage, 0, len(cat.Custom)-1)
			for _, item := range cat.Custom {
				em := faultRawMap(item)
				if eid, _ := em["id"].(string); eid != id {
					kept = append(kept, item)
				}
			}
			cat.Custom = kept
			s.FaultCatalog = cat
			e.refreshCustomFaults()
			e.touch()
			return
		}
	}
	if _, ok := cat.Overrides[id]; ok {
		delete(cat.Overrides, id)
		s.FaultCatalog = cat
		e.refreshCustomFaults()
		e.touch()
	}
}

func (e *Engine) addFaultType(name, ata, category string) {
	s := &e.snapshot.State
	cat := normalizeFaultCatalogState(s.FaultCatalog)
	n := len(cat.Custom) + 1
	for {
		id := "custom_" + strconv.Itoa(n)
		found := false
		for _, raw := range cat.Custom {
			entry := faultRawMap(raw)
			if eid, _ := entry["id"].(string); eid == id {
				found = true
				break
			}
		}
		if !found {
			entry := map[string]any{
				"id": id, "name": name, "ata": ata, "category": category,
				"specialization": "авиатехник", "priority": "URGENT",
				"requiredCrew": []any{map[string]any{"categoryCode": category, "count": 1}},
				"workSec":      600.0, "part": nil,
				"action":   "Проверка по замечанию, неисправность устранена.",
				"keywords": strings.ToLower(name) + ", добавлено начальником смены",
			}
			raw, _ := json.Marshal(entry)
			e.addCatalogFault(raw)
			return
		}
		n++
	}
}
