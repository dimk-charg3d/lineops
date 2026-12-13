package httpapi

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync/atomic"
	"unicode/utf8"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
)

// registerV1Faults mounts the shift fault catalog and defect-request group
// from server/integration/api.mjs:1648-1737. Every path is explicit.
func (d *deps) registerV1Faults(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/faults", d.v1FaultsList)
	mux.HandleFunc("POST /api/v1/faults", d.v1FaultsCreate)
	mux.HandleFunc("POST /api/v1/faults/import", d.v1FaultsImport)
	mux.HandleFunc("GET /api/v1/faults/{id}", d.v1FaultGet)
	mux.HandleFunc("PATCH /api/v1/faults/{id}", d.v1FaultPatchHandler)
	mux.HandleFunc("DELETE /api/v1/faults/{id}", d.v1FaultDelete)
	mux.HandleFunc("GET /api/v1/requests", d.v1RequestsList)
	mux.HandleFunc("POST /api/v1/requests", d.v1RequestsCreate)
	mux.HandleFunc("GET /api/v1/requests/{id}", d.v1RequestGet)
	mux.HandleFunc("POST /api/v1/requests/{id}/accept", d.v1RequestAccept)
	mux.HandleFunc("POST /api/v1/requests/{id}/reject", d.v1RequestReject)
}

// ─── Fault catalog ───────────────────────────────────────────────────────────

// v1FaultRow is the effective catalog entry: a built-in position with the
// shift's patch applied, or a custom entry. It mirrors FaultCatalogEntry in
// src/constants/faultCatalog.ts after faultsOf().
type v1FaultRow struct {
	ID              string
	Name            string
	ATA             string
	Category        string
	Specialization  string
	Priority        string
	Mel             string
	RequiredVehicle string
	RequiredCrew    []engine.CrewRequirement
	WorkSec         float64
	Part            *engine.TaskPart
	Tool            *engine.TaskPart
	Action          string
	Keywords        string
	Hidden          bool
}

func v1FaultRowFromEntry(f engine.FaultCatalogEntry) v1FaultRow {
	return v1FaultRow{
		ID: f.ID, Name: f.Name, ATA: f.ATA, Category: f.Category,
		Specialization: f.Specialization, Priority: f.Priority, Mel: f.Mel,
		RequiredVehicle: f.RequiredVehicle, RequiredCrew: f.RequiredCrew,
		WorkSec: f.WorkSec, Part: f.Part, Tool: f.Tool, Action: f.Action, Keywords: f.Keywords,
	}
}

// v1FaultRows merges the built-in catalog with the shift's overrides and
// custom entries, like faultsOf(catalog) in src/constants/faultCatalog.ts.
// Overrides apply to base positions and (because the Go command keeps custom
// patches in the same map) to custom positions as well; hidden entries are
// omitted.
func v1FaultRows(st engine.State) []v1FaultRow {
	overrides := st.FaultCatalog.Overrides
	out := make([]v1FaultRow, 0, len(engine.BuiltinFaults())+len(st.FaultCatalog.Custom))
	seen := map[string]bool{}
	for _, f := range engine.BuiltinFaults() {
		row := v1FaultRowFromEntry(f)
		if raw, ok := overrides[f.ID]; ok {
			v1ApplyFaultPatchJSON(&row, raw)
		}
		seen[f.ID] = true
		if row.Hidden {
			continue
		}
		out = append(out, row)
	}
	for _, raw := range st.FaultCatalog.Custom {
		var f engine.FaultCatalogEntry
		if json.Unmarshal(raw, &f) != nil || f.ID == "" || seen[f.ID] {
			continue
		}
		row := v1FaultRowFromEntry(f)
		if patch, ok := overrides[f.ID]; ok {
			v1ApplyFaultPatchJSON(&row, patch)
		}
		if row.Hidden {
			continue
		}
		seen[row.ID] = true
		out = append(out, row)
	}
	return out
}

// v1ApplyFaultPatchJSON ports cleanPatch + applyPatch for the fields the API
// exposes. Unknown or ill-typed values are ignored, null clears optional
// fields, and numbers are clamped exactly like the TS normalizer.
func v1ApplyFaultPatchJSON(row *v1FaultRow, raw json.RawMessage) {
	var patch map[string]any
	if json.Unmarshal(raw, &patch) != nil {
		return
	}
	for key, v := range patch {
		switch key {
		case "name":
			if s, ok := v.(string); ok {
				if s = strings.TrimSpace(v1Cut(s, 200)); s != "" {
					row.Name = s
				}
			}
		case "ata":
			if s, ok := v.(string); ok && v1FaultATA.MatchString(s) {
				row.ATA = s
			}
		case "category":
			if s, ok := v.(string); ok && v1FaultCategories[s] {
				row.Category = s
			}
		case "specialization":
			if s, ok := v.(string); ok {
				row.Specialization = v1Cut(s, 80)
			}
		case "priority":
			if s, ok := v.(string); ok && v1FaultPriorities[s] {
				row.Priority = s
			}
		case "mel":
			if v == nil {
				row.Mel = ""
			} else if s, ok := v.(string); ok {
				if s == "" {
					row.Mel = ""
				} else if v1FaultMELs[s] {
					row.Mel = s
				}
			}
		case "requiredVehicle":
			if v == nil {
				row.RequiredVehicle = ""
			} else if s, ok := v.(string); ok && v1FaultVehicleKinds[s] {
				row.RequiredVehicle = s
			}
		case "requiredCrew":
			if list, ok := v.([]any); ok {
				crew := v1FaultCrewFromJSON(list)
				if len(crew) > 0 {
					row.RequiredCrew = crew
				}
			}
		case "workSec":
			if n, ok := v.(float64); ok && !math.IsNaN(n) && !math.IsInf(n, 0) {
				row.WorkSec = math.Round(math.Max(10, math.Min(8*3600, n)))
			}
		case "part":
			if v == nil {
				row.Part = nil
			} else if s, ok := v.(string); ok {
				if s = strings.TrimSpace(v1Cut(s, 200)); s != "" {
					row.Part = &engine.TaskPart{Name: s}
				}
			} else if m, ok := v.(map[string]any); ok {
				if s := strings.TrimSpace(v1Cut(v1Str(m["name"]), 200)); s != "" {
					row.Part = &engine.TaskPart{Name: s}
				}
			}
		case "action":
			if s, ok := v.(string); ok {
				row.Action = v1Cut(s, 1000)
			}
		case "keywords":
			if s, ok := v.(string); ok {
				row.Keywords = v1Cut(s, 500)
			}
		case "hidden":
			if b, ok := v.(bool); ok {
				row.Hidden = b
			}
		}
	}
}

func v1FaultCrewFromJSON(list []any) []engine.CrewRequirement {
	out := make([]engine.CrewRequirement, 0, len(list))
	for _, raw := range list {
		row, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		cat, _ := row["categoryCode"].(string)
		if cat == "" {
			cat, _ = row["category"].(string)
		}
		n, _ := row["count"].(float64)
		count := int(n)
		if !v1FaultCategories[cat] || count < 1 || count > 20 || n != math.Trunc(n) {
			continue
		}
		out = append(out, engine.CrewRequirement{CategoryCode: cat, Count: count})
	}
	return out
}

var (
	v1FaultATA        = regexp.MustCompile(`^\d{2}$`)
	v1FaultIDPattern  = regexp.MustCompile(`^[A-Za-z0-9_-]{3,64}$`)
	v1RequestTail     = regexp.MustCompile(`^[A-Za-zА-Яа-я0-9-]{2,12}$`)
	v1RequestSeq      atomic.Int64
	v1RequestSource   = map[string]bool{"PILOT": true, "CABIN_CREW": true, "GROUND_STAFF": true, "OCC": true}
	v1FaultCategories = map[string]bool{"B1": true, "B2": true, "A": true}
	v1FaultPriorities = map[string]bool{"AOG": true, "URGENT": true, "ROUTINE": true}
	v1FaultMELs       = map[string]bool{"A": true, "B": true, "C": true, "D": true}
)

// The external vehicle kinds accepted by cleanEntry (VEHICLE_KIND_LABELS).
var v1FaultVehicleKinds = map[string]bool{
	"FUEL_TRUCK": true, "OIL_TRUCK": true, "LIFT": true, "AVIONICS_TEST_SET": true,
	"BORESCOPE_CART": true, "GPU": true, "NITROGEN_CART": true, "HYDRAULIC_CART": true,
	"OXYGEN_CART": true, "WHEEL_CHANGE_TRUCK": true, "AIR_START_UNIT": true,
}

// ATA_CHAPTER_NAMES from src/constants/faultCatalog.ts:43-73:
// filterFaults searches the Russian chapter name, not the raw ATA value.
var v1ATANames = map[string]string{
	"05": "Внеплановые осмотры", "21": "Кондиционирование", "22": "Автопилот",
	"23": "Связь", "24": "Электроснабжение", "25": "Оборудование и интерьер",
	"26": "Противопожарная защита", "27": "Управление полётом", "28": "Топливная система",
	"29": "Гидросистема", "30": "Защита от обледенения и дождя",
	"31": "Индикация и регистрация", "32": "Шасси", "33": "Освещение",
	"34": "Навигация", "35": "Кислородная система", "36": "Пневмосистема",
	"38": "Водоснабжение и удаление отходов", "49": "ВСУ", "52": "Двери",
	"56": "Окна", "71": "Силовая установка", "72": "Двигатель",
	"73": "Топливо и управление двигателем", "74": "Зажигание",
	"77": "Индикация двигателя", "78": "Реверс тяги", "79": "Маслосистема двигателя",
	"80": "Запуск двигателя",
}

// The shared error-text map predates the catalog routes; add the Node HTTP
// messages they need without editing the helper file owned by another task.
func init() {
	v1NodeErrorText["fault_exists"] = "Такая позиция каталога уже есть"
	v1NodeErrorText["unknown_request"] = "Такой заявки нет"
}

// v1Cut is v1CleanText with rune-aware truncation: Node slices JS strings by
// UTF-16 code units, and byte slicing would split a Cyrillic code point.
func v1Cut(v string, max int) string {
	cleaned := strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, v)
	cleaned = strings.TrimSpace(cleaned)
	runes := []rune(cleaned)
	if len(runes) > max {
		cleaned = string(runes[:max])
	}
	return cleaned
}

// v1FaultFields maps API names to core field names; only supplied fields are
// present, so PATCH stays partial. It is faultFields() from api.mjs:476-484.
func v1FaultFields(body map[string]any) map[string]any {
	out := map[string]any{}
	for _, key := range []string{
		"name", "ata", "category", "priority", "mel", "requiredVehicle",
		"workSec", "action", "keywords", "specialization",
	} {
		v, ok := body[key]
		if !ok {
			continue
		}
		if v == nil && key != "mel" && key != "requiredVehicle" {
			continue
		}
		out[key] = v
	}
	if oftenAog, _ := body["oftenAog"].(bool); oftenAog {
		out["priority"] = "AOG"
	}
	if raw, ok := body["requiredCrew"]; ok {
		crew := make([]any, 0)
		if list, ok := raw.([]any); ok {
			for _, item := range list {
				row, _ := item.(map[string]any)
				crew = append(crew, map[string]any{
					"categoryCode": v1Str(row["category"]), "count": row["count"],
				})
			}
		}
		out["requiredCrew"] = crew
	}
	if raw, ok := body["part"]; ok {
		if raw == nil {
			out["part"] = nil
		} else {
			out["part"] = map[string]any{"name": v1Str(raw)}
		}
	}
	return out
}

// v1FaultEntryFromFields normalizes a custom entry like cleanEntry: invalid
// input is rejected, missing fields fall back to the same defaults.
func v1FaultEntryFromFields(id string, fields map[string]any) (v1FaultRow, bool) {
	var zero v1FaultRow
	if !v1FaultIDPattern.MatchString(id) {
		return zero, false
	}
	name := strings.TrimSpace(v1Cut(v1Str(fields["name"]), 200))
	if utf8.RuneCountInString(name) < 3 {
		return zero, false
	}
	ata := v1Str(fields["ata"])
	if !v1FaultATA.MatchString(ata) {
		return zero, false
	}
	category := v1Str(fields["category"])
	if !v1FaultCategories[category] {
		return zero, false
	}
	row := v1FaultRow{
		ID: id, Name: name, ATA: ata, Category: category,
		Specialization: "авиатехник", Priority: "URGENT", WorkSec: 600,
		RequiredCrew: []engine.CrewRequirement{{CategoryCode: category, Count: 1}},
		Action:       "Проверка по замечанию, неисправность устранена.",
		Keywords:     strings.ToLower(name),
	}
	if s := v1Cut(v1Str(fields["specialization"]), 80); s != "" {
		row.Specialization = s
	}
	if s := v1Str(fields["priority"]); v1FaultPriorities[s] {
		row.Priority = s
	}
	if s := v1Str(fields["mel"]); v1FaultMELs[s] {
		row.Mel = s
	}
	if s := v1Str(fields["requiredVehicle"]); v1FaultVehicleKinds[s] {
		row.RequiredVehicle = s
	}
	if n, ok := fields["workSec"].(float64); ok && !math.IsNaN(n) && !math.IsInf(n, 0) {
		row.WorkSec = math.Round(math.Max(10, math.Min(8*3600, n)))
	}
	if crew := v1FaultCrewFromJSON(v1AnyList(fields["requiredCrew"])); len(crew) > 0 {
		row.RequiredCrew = crew
	}
	switch part := fields["part"].(type) {
	case nil:
		row.Part = nil
	case string:
		if s := strings.TrimSpace(v1Cut(part, 200)); s != "" {
			row.Part = &engine.TaskPart{Name: s}
		}
	case map[string]any:
		if s := strings.TrimSpace(v1Cut(v1Str(part["name"]), 200)); s != "" {
			row.Part = &engine.TaskPart{Name: s}
		}
	}
	if s := v1Cut(v1Str(fields["action"]), 1000); strings.TrimSpace(s) != "" {
		row.Action = s
	}
	if s := v1Cut(v1Str(fields["keywords"]), 500); strings.TrimSpace(s) != "" {
		row.Keywords = s
	}
	return row, true
}

func v1FaultToJSON(row v1FaultRow) map[string]any {
	crew := make([]any, 0, len(row.RequiredCrew))
	for _, c := range row.RequiredCrew {
		crew = append(crew, map[string]any{"categoryCode": c.CategoryCode, "count": c.Count})
	}
	out := map[string]any{
		"id": row.ID, "name": row.Name, "ata": row.ATA, "category": row.Category,
		"specialization": row.Specialization, "priority": row.Priority,
		"requiredCrew": crew, "workSec": row.WorkSec, "action": row.Action,
		"keywords": row.Keywords, "part": nil,
	}
	if row.Mel != "" {
		out["mel"] = row.Mel
	}
	if row.RequiredVehicle != "" {
		out["requiredVehicle"] = row.RequiredVehicle
	}
	if row.Part != nil {
		out["part"] = map[string]any{"name": row.Part.Name}
	}
	if row.Tool != nil {
		out["tool"] = map[string]any{"name": row.Tool.Name}
	}
	return out
}

// v1FaultCatalogView is faultView(searchFaults(...)): AOG is shown as URGENT with the
// oftenAog flag, crew categories are renamed, absent optionals are null.
func v1FaultCatalogView(row v1FaultRow) map[string]any {
	priority := row.Priority
	oftenAog := priority == "AOG"
	if oftenAog {
		priority = "URGENT"
	}
	crew := make([]map[string]any, 0, len(row.RequiredCrew))
	for _, c := range row.RequiredCrew {
		crew = append(crew, map[string]any{"category": c.CategoryCode, "count": c.Count})
	}
	out := map[string]any{
		"id": row.ID, "name": row.Name, "ata": row.ATA, "category": row.Category,
		"specialization": row.Specialization, "priority": priority, "oftenAog": oftenAog,
		"requiredCrew": crew, "requiredVehicle": nil, "workSec": row.WorkSec, "part": nil,
	}
	if row.RequiredVehicle != "" {
		out["requiredVehicle"] = row.RequiredVehicle
	}
	if row.Part != nil {
		out["part"] = row.Part.Name
	}
	if row.Mel != "" {
		out["mel"] = row.Mel
	}
	return out
}

// v1FaultSearch is filterFaults(): all tokens must match the entry text, and
// matches in the name rank first.
func v1FaultSearch(rows []v1FaultRow, query string) []v1FaultRow {
	tokens := v1FaultTokens(query)
	if len(tokens) == 0 {
		return rows
	}
	type hit struct {
		row    v1FaultRow
		inName int
	}
	hits := make([]hit, 0, len(rows))
	for _, row := range rows {
		name := v1FaultNorm(row.Name)
		text := v1FaultNorm(strings.Join([]string{
			row.Name, "ata", row.ATA, v1ATANames[row.ATA], row.Specialization, row.Keywords,
			row.Action, v1FaultPartName(row.Part), row.RequiredVehicle, v1VehicleKindLabels[row.RequiredVehicle],
		}, " "))
		matched := true
		inName := 0
		for _, token := range tokens {
			if !strings.Contains(text, token) {
				matched = false
				break
			}
			if strings.Contains(name, token) {
				inName++
			}
		}
		if matched {
			hits = append(hits, hit{row: row, inName: inName})
		}
	}
	sort.SliceStable(hits, func(i, j int) bool { return hits[i].inName > hits[j].inName })
	out := make([]v1FaultRow, 0, len(hits))
	for _, h := range hits {
		out = append(out, h.row)
	}
	return out
}

func v1FaultPartName(part *engine.TaskPart) string {
	if part == nil {
		return ""
	}
	return part.Name
}

func v1FaultNorm(s string) string {
	return strings.ReplaceAll(strings.ToLower(s), "ё", "е")
}

func v1FaultTokens(query string) []string {
	out := make([]string, 0)
	for _, raw := range strings.Fields(v1FaultNorm(query)) {
		r := []rune(raw)
		if len(r) >= 6 {
			raw = string(r[:len(r)-2])
		} else if len(r) >= 4 {
			raw = string(r[:len(r)-1])
		}
		out = append(out, raw)
	}
	return out
}

func (d *deps) v1FaultsList(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	q := r.URL.Query()
	rows := v1FaultSearch(v1FaultRows(room.Host.State()), v1Cut(q.Get("q"), 200))
	ata, category := q.Get("ata"), q.Get("category")
	filtered := rows[:0]
	for _, row := range rows {
		if ata != "" && row.ATA != ata {
			continue
		}
		if category != "" && row.Category != category {
			continue
		}
		filtered = append(filtered, row)
	}
	rows = filtered
	limit, ok := d.v1QueryInt(w, r, "limit", 200, 1, 1000)
	if !ok {
		return
	}
	offset, ok := d.v1QueryInt(w, r, "cursor", 0, 0, math.MaxInt32)
	if !ok {
		return
	}
	if offset > len(rows) {
		offset = len(rows)
	}
	end := offset + limit
	if end > len(rows) {
		end = len(rows)
	}
	items := make([]map[string]any, 0, end-offset)
	for _, row := range rows[offset:end] {
		items = append(items, v1FaultCatalogView(row))
	}
	var next any
	if end < len(rows) {
		next = strconv.Itoa(end)
	}
	d.v1JSON(w, http.StatusOK, map[string]any{"items": items, "total": len(rows), "nextCursor": next})
}

func (d *deps) v1FaultsCreate(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "catalog:write") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		body, ok := d.v1ReadBody(w, r)
		if !ok {
			return 0, nil, false
		}
		row, code, detail := d.v1FaultAdd(room, claims, body)
		if code != "" {
			d.v1Error(w, r, v1FaultStatus(code), code, detail)
			return 0, nil, false
		}
		return http.StatusCreated, v1FaultCatalogView(row), true
	})
}

func (d *deps) v1FaultGet(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	rows := v1FaultRows(room.Host.State())
	for _, row := range rows {
		if row.ID == r.PathValue("id") {
			d.v1JSON(w, http.StatusOK, v1FaultCatalogView(row))
			return
		}
	}
	d.v1Error(w, r, http.StatusNotFound, "unknown_fault", nil)
}

func (d *deps) v1FaultPatchHandler(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "catalog:write") {
		return
	}
	body, ok := d.v1ReadBody(w, r)
	if !ok {
		return
	}
	row, code, detail := d.v1FaultPatch(room, claims, r.PathValue("id"), body)
	if code != "" {
		d.v1Error(w, r, v1FaultStatus(code), code, detail)
		return
	}
	d.v1JSON(w, http.StatusOK, v1FaultCatalogView(row))
}

func (d *deps) v1FaultDelete(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "catalog:write") {
		return
	}
	id := r.PathValue("id")
	st := room.Host.State()
	found := false
	for _, row := range v1FaultRows(st) {
		if row.ID == id {
			found = true
			break
		}
	}
	if !found {
		d.v1Error(w, r, http.StatusNotFound, "unknown_fault", nil)
		return
	}
	// REMOVE_FAULT now mirrors Node removeCatalogFault(): custom entries are
	// dropped, base positions get a merged {hidden:true} override.
	raw, _ := json.Marshal(map[string]any{"type": string(engine.CmdRemoveFault), "faultId": id})
	actor, role := d.v1ActorRole(claims, true)
	if rejected, err := room.Host.ExecuteExternal(actor, role, raw); rejected != "" || err != nil {
		d.v1CommandFailure(w, r, rejected, err)
		return
	}
	d.v1JSON(w, http.StatusOK, map[string]any{"id": id, "removed": true})
}

func (d *deps) v1FaultsImport(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "catalog:write") {
		return
	}
	body, ok := d.v1ReadBody(w, r)
	if !ok {
		return
	}
	items, ok := body["items"].([]any)
	if !ok || len(items) == 0 || len(items) > 500 {
		d.v1Error(w, r, http.StatusBadRequest, "bad_fault", nil)
		return
	}
	created, updated := 0, 0
	rejected := make([]map[string]any, 0)
	for index, raw := range items {
		item, _ := raw.(map[string]any)
		id, hasID := item["id"].(string)
		if !hasID {
			rejected = append(rejected, map[string]any{"index": index, "id": nil, "error": "bad_fault"})
			continue
		}
		exists := false
		for _, row := range v1FaultRows(room.Host.State()) {
			if row.ID == id {
				exists = true
				break
			}
		}
		var code string
		if exists {
			fields := make(map[string]any, len(item))
			for k, v := range item {
				if k != "id" {
					fields[k] = v
				}
			}
			_, code, _ = d.v1FaultPatch(room, claims, id, fields)
		} else {
			_, code, _ = d.v1FaultAdd(room, claims, item)
		}
		if code != "" {
			rejected = append(rejected, map[string]any{"index": index, "id": id, "error": code})
			continue
		}
		if exists {
			updated++
		} else {
			created++
		}
	}
	d.v1JSON(w, http.StatusOK, map[string]any{
		"applied": created + updated, "created": created, "updated": updated, "rejected": rejected,
	})
}

// v1FaultAdd mirrors addFault(): conflict check first, then the ADD_FAULT
// command executed with a shift-lead identity (Node's asLead).
func (d *deps) v1FaultAdd(room *hub.Room, claims auth.Claims, body map[string]any) (v1FaultRow, string, any) {
	var zero v1FaultRow
	id := ""
	provided := false
	if raw, ok := body["id"]; ok && raw != nil {
		s, isString := raw.(string)
		if !isString {
			return zero, "bad_fault", nil
		}
		id = s
		provided = true
	}
	if !provided {
		buf := make([]byte, 4)
		_, _ = rand.Read(buf)
		id = fmt.Sprintf("ext-%x", buf)
	}
	fields := v1FaultFields(body)
	name := strings.ToLower(strings.TrimSpace(v1Str(fields["name"])))
	for _, row := range v1FaultRows(room.Host.State()) {
		if row.ID == id || strings.ToLower(strings.TrimSpace(row.Name)) == name {
			return zero, "fault_exists", id
		}
	}
	// A hidden base position is absent from faultsOf, but Node's
	// addCatalogFault still refuses an entry whose id belongs to the built-in
	// catalog. The route reports that as bad_fault.
	for _, f := range engine.BuiltinFaults() {
		if f.ID == id {
			return zero, "bad_fault", nil
		}
	}
	row, ok := v1FaultEntryFromFields(id, fields)
	if !ok {
		return zero, "bad_fault", nil
	}
	raw, _ := json.Marshal(map[string]any{"type": string(engine.CmdAddFault), "fault": v1FaultToJSON(row)})
	actor, role := d.v1ActorRole(claims, true)
	if rejected, err := room.Host.ExecuteExternal(actor, role, raw); rejected != "" || err != nil {
		if rejected != "" {
			return zero, rejected, nil
		}
		return zero, err.Error(), nil
	}
	for _, added := range v1FaultRows(room.Host.State()) {
		if added.ID == id {
			return added, "", nil
		}
	}
	return zero, "bad_fault", nil
}

// v1FaultPatch mirrors patchFault(): the position must exist in the effective
// catalog, the patch goes through SET_FAULT_CATALOG, and the result is re-read.
func (d *deps) v1FaultPatch(room *hub.Room, claims auth.Claims, id string, body map[string]any) (v1FaultRow, string, any) {
	var zero v1FaultRow
	found := false
	for _, row := range v1FaultRows(room.Host.State()) {
		if row.ID == id {
			found = true
			break
		}
	}
	if !found {
		return zero, "unknown_fault", nil
	}
	patch := v1FaultFields(body)
	raw, _ := json.Marshal(map[string]any{
		"type": string(engine.CmdSetFaultCatalog), "faultId": id, "patch": patch,
	})
	actor, role := d.v1ActorRole(claims, true)
	if rejected, err := room.Host.ExecuteExternal(actor, role, raw); rejected != "" || err != nil {
		if rejected != "" {
			return zero, rejected, nil
		}
		return zero, err.Error(), nil
	}
	for _, row := range v1FaultRows(room.Host.State()) {
		if row.ID == id {
			return row, "", nil
		}
	}
	return zero, "bad_fault", nil
}

func (d *deps) v1CommandFailure(w http.ResponseWriter, r *http.Request, rejected string, err error) {
	if rejected != "" {
		d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
		return
	}
	d.v1Error(w, r, http.StatusBadRequest, "engine_error", nil)
}

func v1FaultStatus(code string) int {
	switch code {
	case "fault_exists":
		return http.StatusConflict
	case "unknown_fault":
		return http.StatusNotFound
	default:
		return v1CommandStatus(code)
	}
}

// ─── Defect requests ─────────────────────────────────────────────────────────

// v1RequestView mirrors requestView() in api.mjs:835-844.
func v1RequestView(req engine.DefectRequest, st engine.State, clock v1Clock) map[string]any {
	out := map[string]any{
		"id": req.ID, "state": req.Status, "source": req.Source,
		"stand": shortStandLabel(req.StandLabel), "standId": req.StandID, "text": req.Text,
		"reportedAt": clock.iso(req.ReportedAtSimSec),
	}
	if req.TailNumber != "" {
		out["tail"] = req.TailNumber
	}
	if req.Flight != "" {
		out["flight"] = req.Flight
	}
	if req.Reporter != "" {
		out["reporter"] = req.Reporter
	}
	if req.RejectReason != "" {
		out["rejectReason"] = req.RejectReason
	}
	if req.TaskID != "" {
		out["callId"] = req.TaskID
		if call := v1FindTask(st, req.TaskID); call != nil {
			out["callState"] = v1CallState(*call, st.Notifications)
		}
	}
	return out
}

func (d *deps) v1RequestsList(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	st := room.Host.State()
	state := r.URL.Query().Get("state")
	rows := make([]engine.DefectRequest, 0, len(st.Requests))
	for _, req := range st.Requests {
		if state == "" || req.Status == state {
			rows = append(rows, req)
		}
	}
	limit, ok := d.v1QueryInt(w, r, "limit", 200, 1, 1000)
	if !ok {
		return
	}
	offset, ok := d.v1QueryInt(w, r, "cursor", 0, 0, math.MaxInt32)
	if !ok {
		return
	}
	if offset > len(rows) {
		offset = len(rows)
	}
	end := offset + limit
	if end > len(rows) {
		end = len(rows)
	}
	clock := v1NewClock(st, d.Now().UnixMilli())
	items := make([]map[string]any, 0, end-offset)
	for _, req := range rows[offset:end] {
		items = append(items, v1RequestView(req, st, clock))
	}
	var next any
	if end < len(rows) {
		next = strconv.Itoa(end)
	}
	d.v1JSON(w, http.StatusOK, map[string]any{"items": items, "total": len(rows), "nextCursor": next})
}

func (d *deps) v1RequestsCreate(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "requests:write") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		body, ok := d.v1ReadBody(w, r)
		if !ok {
			return 0, nil, false
		}
		st := room.Host.State()
		// Route standOf() runs before submitRequest(), then submitRequest checks
		// text, source and tail in that order (server/integration/api.mjs:1708,
		// server/host.mjs:705-712).
		stand, ok := v1StandOf(st, v1Str(body["stand"]))
		if !ok {
			d.v1Error(w, r, http.StatusBadRequest, "unknown_stand", nil)
			return 0, nil, false
		}
		text := v1Cut(v1Str(body["text"]), 500)
		if utf8.RuneCountInString(text) < 3 {
			d.v1Error(w, r, http.StatusBadRequest, "bad_text", nil)
			return 0, nil, false
		}
		source := v1Str(body["source"])
		if !v1RequestSource[source] {
			d.v1Error(w, r, http.StatusBadRequest, "bad_source", nil)
			return 0, nil, false
		}
		tail := v1Cut(v1Str(body["tail"]), 12)
		if tail != "" && !v1RequestTail.MatchString(tail) {
			d.v1Error(w, r, http.StatusBadRequest, "bad_tail", nil)
			return 0, nil, false
		}
		reporter := v1Cut(v1Str(body["reporter"]), 60)
		flight := v1Cut(v1Str(body["flight"]), 12)

		// externalRef is the caller's own request id: deriving the LineOps id
		// from it makes a retry return the same request without server memory.
		ref := v1Cut(v1Str(body["externalRef"]), 80)
		id := ""
		if ref != "" {
			sum := sha256.Sum256([]byte(ref))
			id = fmt.Sprintf("REQ-EXT-%X", sum[:8])
		} else {
			id = fmt.Sprintf("REQ-%s-%d", strconv.FormatInt(d.Now().UnixMilli(), 36), v1RequestSeq.Add(1))
		}
		for _, req := range st.Requests {
			if req.ID == id {
				clock := v1NewClock(st, d.Now().UnixMilli())
				return http.StatusCreated, v1RequestView(req, st, clock), true
			}
		}

		request := map[string]any{
			"id": id, "source": source, "standId": stand.ID, "standLabel": stand.Label, "text": text,
		}
		if reporter != "" {
			request["reporter"] = reporter
		}
		if tail != "" {
			request["tailNumber"] = tail
		}
		if flight != "" {
			request["flight"] = flight
		}
		raw, _ := json.Marshal(map[string]any{"type": string(engine.CmdSubmitRequest), "request": request})
		actor := reporter
		if actor == "" {
			actor = source
		}
		rejected, err := room.Host.ExecuteExternal(actor, "REPORTER", raw)
		if rejected != "" || err != nil {
			code := rejected
			if code == "" {
				code = "engine_error"
			}
			d.v1Error(w, r, http.StatusBadRequest, code, nil)
			return 0, nil, false
		}
		next := room.Host.State()
		for _, req := range next.Requests {
			if req.ID == id {
				return http.StatusCreated, v1RequestView(req, next, v1NewClock(next, d.Now().UnixMilli())), true
			}
		}
		d.v1Error(w, r, http.StatusInternalServerError, "internal", nil)
		return 0, nil, false
	})
}

func (d *deps) v1RequestGet(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	st := room.Host.State()
	for _, req := range st.Requests {
		if req.ID == r.PathValue("id") {
			d.v1JSON(w, http.StatusOK, v1RequestView(req, st, v1NewClock(st, d.Now().UnixMilli())))
			return
		}
	}
	d.v1Error(w, r, http.StatusNotFound, "unknown_request", nil)
}

func (d *deps) v1RequestAccept(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "calls:write") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		body, ok := d.v1ReadBody(w, r)
		if !ok {
			return 0, nil, false
		}
		st := room.Host.State()
		var req engine.DefectRequest
		found := false
		for _, item := range st.Requests {
			if item.ID == r.PathValue("id") {
				req, found = item, true
				break
			}
		}
		if !found || req.Status != "NEW" {
			d.v1Error(w, r, http.StatusNotFound, "unknown_request", nil)
			return 0, nil, false
		}

		clock := v1NewClock(st, d.Now().UnixMilli())
		merged := map[string]any{
			"stand": req.StandID, "tail": req.TailNumber, "flight": req.Flight,
			"reportedAt": clock.iso(req.ReportedAtSimSec),
		}
		for k, v := range body {
			merged[k] = v
		}
		task, status, code, detail := d.v1DraftCall(room, merged, d.v1NewCallID())
		if status != 0 {
			d.v1Error(w, r, status, code, detail)
			return 0, nil, false
		}
		task.RequestID = req.ID
		if ref := v1Cut(v1Str(body["externalRef"]), 80); ref != "" {
			task.ExternalRef = ref
		}
		raw, _ := json.Marshal(map[string]any{"type": string(engine.CmdCreateCall), "task": task})
		actor, role := d.v1ActorRole(claims, false)
		rejected, err := room.Host.ExecuteExternal(actor, role, raw)
		if rejected != "" || err != nil {
			if rejected != "" {
				d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
			} else {
				d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
			}
			return 0, nil, false
		}
		// CmdCreateCall marks task.RequestID ACCEPTED inside the same engine
		// dispatch, so this snapshot already has both the call and the decision.
		next := room.Host.State()
		created := v1FindTask(next, task.ID)
		if created == nil {
			d.v1Error(w, r, http.StatusInternalServerError, "internal", nil)
			return 0, nil, false
		}
		return http.StatusCreated, v1CallViewWithCrs(*created, next, v1NewClock(next, d.Now().UnixMilli()), nil), true
	})
}

func (d *deps) v1RequestReject(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "requests:write") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		body, ok := d.v1ReadBody(w, r)
		if !ok {
			return 0, nil, false
		}
		id := r.PathValue("id")
		raw, _ := json.Marshal(map[string]any{
			"type": string(engine.CmdRejectRequest), "requestId": id,
			"reason": v1Cut(v1Str(body["reason"]), 200),
		})
		actor, role := d.v1ActorRole(claims, false)
		rejected, err := room.Host.ExecuteExternal(actor, role, raw)
		if rejected != "" {
			d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
			return 0, nil, false
		}
		if err != nil {
			d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
			return 0, nil, false
		}
		next := room.Host.State()
		for _, req := range next.Requests {
			if req.ID == id {
				return http.StatusOK, v1RequestView(req, next, v1NewClock(next, d.Now().UnixMilli())), true
			}
		}
		d.v1Error(w, r, http.StatusNotFound, "unknown_request", nil)
		return 0, nil, false
	})
}
