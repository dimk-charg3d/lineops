package httpapi

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
)

// registerV1Identity mounts the identity/reference group from
// server/integration/api.mjs. Every path is explicit: the integration contract
// has no wildcard aliases here.
func (d *deps) registerV1Identity(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/me", d.v1Me)
	mux.HandleFunc("GET /api/v1/reference", d.v1Reference)
	mux.HandleFunc("GET /api/v1/shift", d.v1Shift)
	mux.HandleFunc("GET /api/v1/shift/report", d.v1ShiftReport)
	mux.HandleFunc("GET /api/v1/shift/journal", d.v1ShiftJournal)
	mux.HandleFunc("GET /api/v1/shifts", d.v1Shifts)
	mux.HandleFunc("GET /api/v1/shifts/{code}", d.v1ShiftByCode)
	mux.HandleFunc("GET /api/v1/shifts/{code}/journal", d.v1ShiftCodeJournal)
	mux.HandleFunc("PUT /api/v1/shift/weather", d.v1ShiftWeather)
	mux.HandleFunc("GET /api/v1/regulation", d.v1Regulation)
	mux.HandleFunc("PATCH /api/v1/regulation", d.v1Regulation)
	mux.HandleFunc("GET /api/v1/vehicle-parks", d.v1VehicleParks)
	mux.HandleFunc("PATCH /api/v1/vehicle-parks", d.v1VehicleParks)
}

// GET /api/v1/me — who the token/key belongs to, which airport and shift.
func (d *deps) v1Me(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	st := room.Host.State()
	out := map[string]any{
		"name":    claims.Login,
		"kind":    "token",
		"scopes":  d.v1ScopesForClaims(claims),
		"airport": v1Airport(st),
		"shift":   room.Code,
	}
	if claims.Role == "INTEGRATION" {
		out["kind"] = "key"
		if key, found := d.v1KeyForClaims(claims); found {
			out["name"] = key.displayName()
			if key.ExpiresAt > 0 {
				out["expiresAt"] = v1ISO(key.ExpiresAt)
			}
		}
	}
	d.v1JSON(w, http.StatusOK, out)
}

// GET /api/v1/reference — static reference data plus airport stores/bases.
func (d *deps) v1Reference(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	d.v1JSON(w, http.StatusOK, v1Reference(room.Host.State()))
}

// GET /api/v1/shift — live shift summary.
func (d *deps) v1Shift(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	st := room.Host.State()
	open := make([]engine.OtoTask, 0, len(st.Tasks))
	for _, t := range st.Tasks {
		if t.Status != "COMPLETED" {
			open = append(open, t)
		}
	}
	risks := v1SlaRisks(st)
	openAOG := 0
	for _, t := range open {
		if t.Priority == "AOG" {
			openAOG++
		}
	}
	atRisk := 0
	breached := 0
	for _, risk := range risks {
		if risk.SlaLeft < 0 {
			breached++
		} else if risk.Late > 0 {
			atRisk++
		}
	}
	anomalies := v1CountAnomalies(d.v1ShiftAnomalies(room.Code, st))
	available := 0
	offShift := 0
	for _, wk := range st.Workers {
		if wk.OffShift != nil && *wk.OffShift {
			offShift++
			continue
		}
		if wk.Status == "FREE_STATIONARY" || wk.Status == "FREE_PATROLLING" {
			available++
		}
	}
	freeShuttles := 0
	for _, c := range st.Couriers {
		if c.Status == "IDLE" || c.Status == "RETURNING" {
			freeShuttles++
		}
	}

	var emergency any
	if st.Emergency != nil {
		e := st.Emergency
		sheltered := 0
		for _, row := range e.Roll {
			if row.State == "SHELTERED" {
				sheltered++
			}
		}
		emergency = map[string]any{
			"id": e.ID, "kind": e.Kind, "label": e.Label,
			"sheltered": sheltered, "people": len(e.Roll),
			"heldCalls": derefInt(e.HeldTasks),
		}
	}

	d.v1JSON(w, http.StatusOK, map[string]any{
		"airport":    v1Airport(st),
		"shift":      room.Code,
		"time":       v1ISO(d.Now().UnixMilli()),
		"slaMinutes": st.Regulation.SlaMinutes,
		"weather":    st.WeatherMode,
		"simulation": map[string]any{
			"speed": st.SimSpeed, "paused": st.IsPaused, "scenario": st.ActiveScenarioName,
		},
		"calls": map[string]any{
			"open": len(open), "aog": openAOG, "atRisk": atRisk, "breached": breached,
		},
		"anomalies": map[string]any{"total": anomalies.Total, "red": anomalies.Red},
		"workers": map[string]any{
			"total": len(st.Workers), "available": available, "offShift": offShift,
		},
		"shuttles": map[string]any{
			"total": len(st.Couriers), "free": freeShuttles,
		},
		"emergency": emergency,
	})
}

// GET /api/v1/shift/report — the same summary the archive stores on close.
func (d *deps) v1ShiftReport(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	meta := d.v1ShiftMetaForRoom(room.Code)
	report, _ := v1ReportOf(v1SummarizeShift(room.Host.State(), meta)).(map[string]any)
	if report == nil {
		report = map[string]any{}
	}
	report["shift"] = room.Code
	d.v1JSON(w, http.StatusOK, report)
}

// GET /api/v1/shift/journal — live shift timeline.
func (d *deps) v1ShiftJournal(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "audit:read") {
		return
	}
	d.v1WriteJournal(w, r, room.Code)
}

// GET /api/v1/shifts — closed shifts visible to this caller.
func (d *deps) v1Shifts(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.v1Auth(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "audit:read") {
		return
	}
	limit := queryInt(r, "limit", 30, 1, 100)
	owner, all := "", false
	if claims.Role == "INTEGRATION" {
		if key, found := d.v1KeyForClaims(claims); found {
			owner = key.Owner
		}
	} else if claims.Login == "chief" {
		all = true
	} else {
		owner = v1OwnerOf(claims.Login)
	}

	var rooms []store.Room
	if d.Store != nil {
		// Fetch a wider window and filter by owner in Go: SQL's owner = ?
		// cannot distinguish "all shifts" from "owner IS NULL".
		rooms, _ = d.Store.ListRooms(true, "", 500)
	}
	items := make([]map[string]any, 0, len(rooms))
	for _, room := range rooms {
		if !all && normalizedRoomOwner(room.Owner) != owner {
			continue
		}
		items = append(items, v1ClosedView(room))
		if len(items) >= limit {
			break
		}
	}
	d.v1JSON(w, http.StatusOK, v1List(items))
}

// GET /api/v1/shifts/{code} — one closed shift with calls from its snapshot.
func (d *deps) v1ShiftByCode(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.v1Auth(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "audit:read") {
		return
	}
	code := strings.ToUpper(strings.TrimSpace(r.PathValue("code")))
	if d.Store == nil {
		d.v1Error(w, r, http.StatusNotFound, "not_found", nil)
		return
	}
	room, err := d.Store.GetRoom(code)
	if err != nil || room == nil || room.ClosedAt == nil || !d.v1CanSeeClosed(claims, *room) {
		d.v1Error(w, r, http.StatusNotFound, "not_found", nil)
		return
	}
	out := v1ClosedView(*room)
	out["calls"] = v1ArchivedCalls(d, code)
	d.v1JSON(w, http.StatusOK, out)
}

// GET /api/v1/shifts/{code}/journal — archived shift timeline.
func (d *deps) v1ShiftCodeJournal(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.v1Auth(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "audit:read") {
		return
	}
	code := strings.ToUpper(strings.TrimSpace(r.PathValue("code")))
	if d.Store == nil {
		d.v1Error(w, r, http.StatusNotFound, "not_found", nil)
		return
	}
	room, err := d.Store.GetRoom(code)
	if err != nil || room == nil || room.ClosedAt == nil || !d.v1CanSeeClosed(claims, *room) {
		d.v1Error(w, r, http.StatusNotFound, "not_found", nil)
		return
	}
	d.v1WriteJournal(w, r, room.Code)
}

// PUT /api/v1/shift/weather — set the shift weather mode.
func (d *deps) v1ShiftWeather(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "shift:write") {
		return
	}
	var body struct {
		Mode   string `json:"mode"`
		Source string `json:"source"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&body) != nil {
		d.v1Error(w, r, http.StatusBadRequest, "bad_json", nil)
		return
	}
	body.Source = v1CleanText(body.Source, 120)
	cmd := map[string]any{"type": string(engine.CmdSetWeather), "mode": body.Mode}
	if body.Source != "" {
		cmd["source"] = body.Source
	}
	raw, _ := json.Marshal(cmd)
	actor, role := d.v1ActorRole(claims, false)
	rejected, err := room.Host.ExecuteExternal(actor, role, raw)
	if rejected != "" {
		d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
		return
	}
	if err != nil {
		d.v1Error(w, r, http.StatusBadRequest, "engine_error", nil)
		return
	}
	out := map[string]any{"mode": body.Mode}
	if body.Source != "" {
		out["source"] = body.Source
	}
	d.v1JSON(w, http.StatusOK, out)
}

// GET/PATCH /api/v1/regulation — values and parameter registry.
func (d *deps) v1Regulation(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	scope := "read"
	if r.Method == http.MethodPatch {
		scope = "shift:write"
	}
	if !d.v1RequireScope(w, r, claims, scope) {
		return
	}
	if r.Method == http.MethodGet {
		d.v1JSON(w, http.StatusOK, map[string]any{
			"values": room.Host.State().Regulation,
			"params": v1RegulationParams(),
		})
		return
	}

	var body map[string]any
	if json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&body) != nil {
		d.v1Error(w, r, http.StatusBadRequest, "bad_json", nil)
		return
	}
	current := v1RegulationValues(room.Host.State())
	next, unknown := v1ApplyRegulationUpdate(current, body)
	if len(unknown) > 0 {
		d.v1Error(w, r, http.StatusBadRequest, "bad_regulation", map[string]any{"unknown": unknown})
		return
	}
	raw, _ := json.Marshal(map[string]any{"type": string(engine.CmdSetRegulation), "regulation": next})
	actor, role := d.v1ActorRole(claims, false)
	rejected, err := room.Host.ExecuteExternal(actor, role, raw)
	if rejected != "" {
		d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
		return
	}
	if err != nil {
		d.v1Error(w, r, http.StatusBadRequest, "engine_error", nil)
		return
	}
	d.v1JSON(w, http.StatusOK, map[string]any{
		"values": room.Host.State().Regulation,
		"params": v1RegulationParams(),
	})
}

// GET/PATCH /api/v1/vehicle-parks — shift vehicle pool.
func (d *deps) v1VehicleParks(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	scope := "read"
	if r.Method == http.MethodPatch {
		scope = "shift:write"
	}
	if !d.v1RequireScope(w, r, claims, scope) {
		return
	}
	st := room.Host.State()
	if r.Method == http.MethodGet {
		items := make([]map[string]any, 0, len(st.VehiclePool))
		for _, p := range st.VehiclePool {
			items = append(items, v1VehicleParkGetView(st, p))
		}
		d.v1JSON(w, http.StatusOK, v1List(items))
		return
	}

	var body struct {
		Items []struct {
			ID       string             `json:"id"`
			Capacity *float64           `json:"capacity"`
			Kinds    map[string]float64 `json:"kinds,omitempty"`
		} `json:"items"`
	}
	if json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&body) != nil {
		d.v1Error(w, r, http.StatusBadRequest, "bad_json", nil)
		return
	}
	for _, item := range body.Items {
		found := false
		for _, p := range st.VehiclePool {
			if p.ID == item.ID {
				found = true
				break
			}
		}
		if !found {
			d.v1Error(w, r, http.StatusBadRequest, "unknown_parking", item.ID)
			return
		}
	}
	raw, _ := json.Marshal(map[string]any{"type": string(engine.CmdSetVehiclePark), "parkings": body.Items})
	actor, role := d.v1ActorRole(claims, true)
	rejected, err := room.Host.ExecuteExternal(actor, role, raw)
	if rejected != "" {
		d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
		return
	}
	if err != nil {
		d.v1Error(w, r, http.StatusBadRequest, "engine_error", nil)
		return
	}
	next := room.Host.State().VehiclePool
	items := make([]map[string]any, 0, len(next))
	for _, p := range next {
		items = append(items, v1VehicleParkPatchView(p))
	}
	d.v1JSON(w, http.StatusOK, v1List(items))
}

func (d *deps) v1WriteJournal(w http.ResponseWriter, r *http.Request, code string) {
	limit := queryInt(r, "limit", 200, 1, 1000)
	since := int64(0)
	if raw := r.URL.Query().Get("since"); raw != "" {
		if n, err := parseAllDigits(raw); err == nil {
			since = n
		} else if ms, ok := v1ParseISO(raw); ok {
			since = ms
		} else {
			d.v1Error(w, r, http.StatusBadRequest, "bad_query", "since")
			return
		}
	}
	kinds := map[string]bool{}
	rawKinds := r.URL.Query().Get("kinds")
	if rawKinds == "" {
		rawKinds = "command,decision,event"
	}
	for _, part := range strings.Split(rawKinds, ",") {
		part = strings.TrimSpace(part)
		if part != "command" && part != "decision" && part != "event" {
			d.v1Error(w, r, http.StatusBadRequest, "bad_query", "kinds: command, decision, event")
			return
		}
		kinds[part] = true
	}
	format := r.URL.Query().Get("format")
	if format == "" {
		format = "json"
	}
	if format != "json" && format != "csv" && format != "ndjson" {
		d.v1Error(w, r, http.StatusBadRequest, "bad_query", "format: json, csv, ndjson")
		return
	}
	merged := d.v1JournalMerge(code, limit, since, kinds, r.URL.Query().Get("actor"))
	switch format {
	case "csv":
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="`+v1JournalFilename(code, d.Now())+`.csv"`)
		w.WriteHeader(http.StatusOK)
		_, _ = io.WriteString(w, v1JournalCSV(merged))
	case "ndjson":
		w.Header().Set("Content-Type", "application/x-ndjson; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		for _, row := range merged {
			b, _ := json.Marshal(v1TimelineRawJSON(row))
			_, _ = w.Write(append(b, '\n'))
		}
	default:
		rows := d.v1JournalRows(r, code, limit, since, kinds, r.URL.Query().Get("actor"))
		d.v1JSON(w, http.StatusOK, v1List(rows))
	}
}

// v1JournalFilename mirrors app.mjs:768-769:
// lineops-<room>-YYYY-MM-DD-HH-MM.
func v1JournalFilename(code string, now time.Time) string {
	stamp := now.UTC().Format("2006-01-02T15:04")
	stamp = strings.ReplaceAll(stamp, "T", "-")
	stamp = strings.ReplaceAll(stamp, ":", "-")
	return "lineops-" + code + "-" + stamp
}

func parseAllDigits(s string) (int64, error) {
	var n int64
	if s == "" {
		return 0, io.ErrUnexpectedEOF
	}
	for _, ch := range s {
		if ch < '0' || ch > '9' {
			return 0, io.ErrUnexpectedEOF
		}
		n = n*10 + int64(ch-'0')
	}
	return n, nil
}

func v1CommandStatus(code string) int {
	switch code {
	case "forbidden", "shift_lead_only":
		return http.StatusForbidden
	case "unknown_task", "unknown_request", "unknown_worker", "unknown_stand", "unknown_closure":
		return http.StatusNotFound
	case "mcc_not_ready", "mcc_decided", "not_deferrable", "not_inspecting", "emergency_active",
		"no_emergency", "not_in_work", "not_pending", "not_accepted", "not_yours",
		"bad_priority", "too_many_closures":
		return http.StatusConflict
	default:
		return http.StatusBadRequest
	}
}

func v1CleanText(v string, max int) string {
	cleaned := strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, v)
	cleaned = strings.TrimSpace(cleaned)
	if len(cleaned) > max {
		cleaned = cleaned[:max]
	}
	return cleaned
}

// v1ArchivedCalls reconstructs the archived call list from the latest
// snapshot, mirroring the union in server/integration/api.mjs:986-988.
func v1ArchivedCalls(d *deps, code string) []map[string]any {
	if d.Store == nil {
		return []map[string]any{}
	}
	snap, err := d.Store.LatestSnapshot(code)
	if err != nil || snap == nil || len(snap.Data) == 0 {
		return []map[string]any{}
	}
	st, ok := v1SnapshotState(snap.Data)
	if !ok {
		return []map[string]any{}
	}
	clock := v1NewClock(st, snap.TS)
	order := make([]string, 0)
	byID := map[string]engine.OtoTask{}
	for _, list := range [][]engine.OtoTask{st.ArchivedTasks, st.AllHistoricalTasks, st.Tasks} {
		for _, t := range list {
			if _, seen := byID[t.ID]; !seen {
				order = append(order, t.ID)
			}
			byID[t.ID] = t
		}
	}
	if len(order) > 500 {
		order = order[:500]
	}
	out := make([]map[string]any, 0, len(order))
	for _, id := range order {
		out = append(out, v1CallView(byID[id], st, clock, nil))
	}
	return out
}

func v1SnapshotState(raw json.RawMessage) (engine.State, bool) {
	var head map[string]json.RawMessage
	if err := json.Unmarshal(raw, &head); err != nil {
		return engine.State{}, false
	}
	if _, hasState := head["state"]; hasState {
		var snap engine.Snapshot
		if err := json.Unmarshal(raw, &snap); err == nil {
			return snap.State, true
		}
		return engine.State{}, false
	}
	var st engine.State
	if err := json.Unmarshal(raw, &st); err != nil {
		return engine.State{}, false
	}
	return st, true
}

// v1ShiftMetaFor builds the meta passed to summarizeShift for a live room.
func (d *deps) v1ShiftMetaForRoom(code string) v1ShiftMeta {
	meta := v1ShiftMeta{ClosedAt: d.Now().UnixMilli()}
	if d.Store != nil {
		if room, err := d.Store.GetRoom(code); err == nil && room != nil {
			meta.CreatedAt = room.CreatedAt
		}
	}
	if room, ok := d.Rooms.Get(code); ok {
		meta.Desks, meta.Engineers = v1HostArchiveInfo(room.Host)
	}
	return meta
}
