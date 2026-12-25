package httpapi

import (
	"encoding/hex"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
	"github.com/dimk-charg3d/lineops/engine-go/pkg/core"
)

// registerV1Workers mounts the workers/track/stands/road-blocks group from
// server/integration/api.mjs:1222-1639. POST /api/v1/track stays registered in
// router.go (r.v1Track delegates here) so the legacy route tests keep working.
func (d *deps) registerV1Workers(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/workers", d.v1WorkersList)
	mux.HandleFunc("POST /api/v1/workers", d.v1WorkersCreate)
	mux.HandleFunc("GET /api/v1/workers/{id}", d.v1WorkerGet)
	mux.HandleFunc("PATCH /api/v1/workers/{id}", d.v1WorkerPatch)
	mux.HandleFunc("DELETE /api/v1/workers/{id}", d.v1WorkerDelete)
	mux.HandleFunc("POST /api/v1/workers/positions", d.v1WorkerPositions)
	mux.HandleFunc("GET /api/v1/stands", d.v1StandsList)
	mux.HandleFunc("POST /api/v1/stands/off-stand", d.v1StandOffPost)
	mux.HandleFunc("DELETE /api/v1/stands/off-stand/{id}", d.v1StandOffDelete)
	mux.HandleFunc("GET /api/v1/road-blocks", d.v1RoadBlocksList)
	mux.HandleFunc("POST /api/v1/road-blocks", d.v1RoadBlocksCreate)
	mux.HandleFunc("DELETE /api/v1/road-blocks/{id}", d.v1RoadBlocksDelete)
	mux.HandleFunc("GET /api/v1/road-blocks/telematics", d.v1RoadBlocksTelematicsGet)
	mux.HandleFunc("POST /api/v1/road-blocks/telematics", d.v1RoadBlocksTelematicsPost)
	mux.HandleFunc("GET /api/v1/road_block", d.v1RoadBlocksList)
	mux.HandleFunc("POST /api/v1/road_block", d.v1RoadBlocksCreate)
	mux.HandleFunc("DELETE /api/v1/road_block/{id}", d.v1RoadBlocksDelete)
}

var (
	v1EmployeeNumberRe = regexp.MustCompile(`^[\w./-]{1,30}$`)
	v1WorkerNameRe     = regexp.MustCompile(`^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё' -]{0,39}$`)
	v1WorkerPhoneRe    = regexp.MustCompile(`^\+?[\d\s()-]{6,20}$`)
	v1WorkerDateRe     = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	v1TrackATRe        = regexp.MustCompile(`(?i)^at[-_]?(\d+)$`)
	v1TrackEngRe       = regexp.MustCompile(`(?i)^(?:engineer|tech|worker|eng|w|e|b1|b2|at|a)[-_]?(\d+)$`)
	v1TrackVehRe       = regexp.MustCompile(`(?i)^(?:vehicle|courier|shuttle|veh|car|v)[-_]?(\d+)$`)
	v1TrackRARe        = regexp.MustCompile(`(?i)^ra\d+`)
	v1TrackVehStripRe  = regexp.MustCompile(`^[a-z]+[-_]?`)
)

// v1LastFixRecord mirrors the last GPS point host.positionFix keeps for the
// no-floor API outlier check. Phone/WebSocket fixes only pass through the engine.
type v1LastFixRecord struct {
	X, Y float64
	AtMs int64
}

var v1WorkerStateNames = map[string]string{
	"FREE_STATIONARY":   "AVAILABLE",
	"FREE_PATROLLING":   "AVAILABLE",
	"BOARDING_VEHICLE":  "EN_ROUTE",
	"IN_TRANSIT":        "EN_ROUTE",
	"WORKING_ON_SITE":   "ON_SITE",
	"RETURNING_TO_BASE": "RETURNING",
}

var v1WorkerCategories = map[string]string{
	"B1": "ENGINES_AIRFRAME",
	"B2": "AVIONICS",
	"A":  "GENERAL_MECHANIC",
}

var v1WorkerDefaultPositions = map[string]string{
	"B1": "Инженер по ТО ВС (планер и двигатели)",
	"B2": "Инженер по ТО ВС (авионика)",
	"A":  "Авиатехник линейного ТО",
}

var v1AircraftTypesByGroup = map[string][]string{
	"NARROW":     {"Airbus A320-200", "Airbus A320neo", "Airbus A321-200", "Airbus A321neo", "Boeing 737-800", "МС-21-300", "Airbus A220-300", "Boeing 757-200"},
	"WIDE":       {"Boeing 777-300ER", "Airbus A330-300", "Airbus A350-900", "Boeing 767-300ER", "Boeing 747-400"},
	"REGIONAL":   {"Superjet 100"},
	"HELICOPTER": {"Ми-8АМТ", "Ми-38", "Ансат", "Ка-32"},
}

func v1CleanSpaces(s string) string { return strings.Join(strings.Fields(s), " ") }

// v1WorkerView mirrors workerView() in server/integration/api.mjs:206-221.
func v1WorkerView(st engine.State, w engine.Worker) map[string]any {
	ratings := []any{}
	if w.Ratings != nil {
		for _, r := range *w.Ratings {
			ratings = append(ratings, map[string]any{
				"aircraftTypes": r.AircraftTypes, "validUntil": r.ValidUntil,
			})
		}
	}
	state := w.Status
	if label, ok := v1WorkerStateNames[w.Status]; ok {
		state = label
	}
	if w.OffShift != nil && *w.OffShift {
		state = "OFF_SHIFT"
	} else if w.EmergencyShelter != "" {
		if w.Status == "RETURNING_TO_BASE" {
			state = "SHELTERING"
		} else {
			state = "SHELTERED"
		}
	}
	var current any
	if w.CurrentTaskID != "" {
		current = w.CurrentTaskID
	}
	pos := map[string]any{
		"x": v1Round3(w.X), "y": v1Round3(w.Y),
		"source": "MODEL",
	}
	if geo := v1MapToGeo(st, w.X, w.Y); geo != nil {
		for k, v := range geo {
			pos[k] = v
		}
	}
	if w.GPS != nil && w.GPS.Live {
		pos["source"] = "GPS"
		pos["accuracyM"] = w.GPS.AccuracyM
	}
	out := map[string]any{
		"id":             w.ID,
		"name":           v1FirstNonEmpty(w.FullName, w.Name),
		"category":       w.CategoryCode,
		"ratings":        ratings,
		"state":          state,
		"currentCallId":  current,
		"baseId":         w.BaseID,
		"transport":      w.Vehicle,
		"respondsViaApi": w.ExternalAck != nil && *w.ExternalAck,
		"position":       pos,
	}
	if w.EmployeeNumber != "" {
		out["employeeNumber"] = w.EmployeeNumber
	}
	if w.EmergencyShelter != "" {
		out["shelter"] = w.EmergencyShelter
	}
	return out
}

func v1WorkerIdOf(st engine.State, raw string) string {
	for _, w := range st.Workers {
		if w.ID == raw {
			return w.ID
		}
	}
	for _, w := range st.Workers {
		if w.EmployeeNumber == raw {
			return w.ID
		}
	}
	return ""
}

// v1WorkerBaseExists mirrors validateNewWorker's base rule: the id must be a
// duty station or hangar in this shift's layout, not a parking lot.
func v1WorkerBaseExists(st engine.State, id string) bool {
	for _, el := range st.CustomElements {
		if el.ID != id {
			continue
		}
		switch el.Kind {
		case "DUTY_STATION", "HANGAR_BASE", "HANGAR":
			return true
		}
	}
	if st.AirfieldMode == "SVO" {
		for _, kind := range []string{"DUTY_STATION", "HANGAR_BASE", "HANGAR"} {
			for _, f := range core.SVO.Facilities(kind) {
				if f.ID == id {
					return true
				}
			}
		}
	}
	return false
}

func v1WorkerAfter(room *hub.Room, id string) map[string]any {
	st := room.Host.State()
	for _, w := range st.Workers {
		if w.ID == id {
			return v1WorkerView(st, w)
		}
	}
	return v1WorkerView(st, engine.Worker{ID: id})
}

// GET /api/v1/workers
func (d *deps) v1WorkersList(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	limit, offset, ok := d.v1PageQuery(w, r)
	if !ok {
		return
	}
	st := room.Host.State()
	q := r.URL.Query()
	wantState, wantCategory := q.Get("state"), q.Get("category")
	views := make([]map[string]any, 0, len(st.Workers))
	for _, wk := range st.Workers {
		view := v1WorkerView(st, wk)
		if wantState != "" && v1Str(view["state"]) != wantState {
			continue
		}
		if wantCategory != "" && v1Str(view["category"]) != wantCategory {
			continue
		}
		views = append(views, view)
	}
	items, next := v1PageSlice(views, limit, offset)
	d.v1JSON(w, http.StatusOK, map[string]any{"items": items, "total": len(views), "nextCursor": next})
}

func v1WorkerShortName(last, first, middle string) string {
	initial := func(s string) string {
		s = v1CleanSpaces(s)
		if s == "" {
			return ""
		}
		r := []rune(s)
		return strings.ToUpper(string(r[0])) + "."
	}
	parts := make([]string, 0, 2)
	last = v1CleanSpaces(last)
	if last != "" {
		parts = append(parts, last)
	}
	initials := strings.TrimSpace(initial(first) + " " + initial(middle))
	if initials != "" {
		parts = append(parts, initials)
	}
	return strings.Join(parts, " ")
}

// POST /api/v1/workers
func (d *deps) v1WorkersCreate(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "workers:write") {
		return
	}
	body, ok := d.v1ReadBody(w, r)
	if !ok {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		number := ""
		if raw, exists := body["employeeNumber"]; exists {
			s, isStr := raw.(string)
			if !isStr || !v1EmployeeNumberRe.MatchString(s) {
				d.v1Error(w, r, http.StatusBadRequest, "bad_worker", nil)
				return 0, nil, false
			}
			number = s
		}
		if number != "" {
			if known := v1WorkerIdOf(room.Host.State(), number); known != "" {
				w.Header().Set("idempotency-replayed", "true")
				return http.StatusOK, v1WorkerAfter(room, known), true
			}
		}
		last, okLast := body["lastName"].(string)
		first, okFirst := body["firstName"].(string)
		if !okLast || !okFirst {
			d.v1Error(w, r, http.StatusBadRequest, "bad_worker", nil)
			return 0, nil, false
		}
		middle := ""
		if jsTruthy(body["middleName"]) {
			s, ok := body["middleName"].(string)
			if !ok || !v1WorkerNameRe.MatchString(v1CleanSpaces(s)) {
				d.v1Error(w, r, http.StatusBadRequest, "bad_worker", nil)
				return 0, nil, false
			}
			middle = s
		}
		if !v1WorkerNameRe.MatchString(v1CleanSpaces(last)) || !v1WorkerNameRe.MatchString(v1CleanSpaces(first)) {
			d.v1Error(w, r, http.StatusBadRequest, "bad_worker", nil)
			return 0, nil, false
		}
		category := v1Str(body["category"])
		if _, exists := v1WorkerCategories[category]; !exists {
			d.v1Error(w, r, http.StatusBadRequest, "bad_worker", nil)
			return 0, nil, false
		}
		baseID := v1Str(body["baseId"])
		if baseID == "" || !v1WorkerBaseExists(room.Host.State(), baseID) {
			d.v1Error(w, r, http.StatusBadRequest, "bad_worker", nil)
			return 0, nil, false
		}
		transport := v1Or(body["transport"], "WALK")
		if transport != "WALK" && transport != "APRON_VEHICLE" {
			d.v1Error(w, r, http.StatusBadRequest, "bad_worker", nil)
			return 0, nil, false
		}
		phone := ""
		if raw := body["phone"]; jsTruthy(raw) {
			s, ok := raw.(string)
			if !ok {
				d.v1Error(w, r, http.StatusBadRequest, "bad_worker", nil)
				return 0, nil, false
			}
			phone = v1CleanSpaces(s)
			if !v1WorkerPhoneRe.MatchString(strings.TrimSpace(s)) {
				d.v1Error(w, r, http.StatusBadRequest, "bad_worker", nil)
				return 0, nil, false
			}
		}
		position := ""
		if raw := body["position"]; jsTruthy(raw) {
			s, ok := raw.(string)
			if !ok {
				d.v1Error(w, r, http.StatusBadRequest, "bad_worker", nil)
				return 0, nil, false
			}
			position = v1CleanSpaces(s)
		}
		if len([]rune(position)) > 60 {
			d.v1Error(w, r, http.StatusBadRequest, "bad_worker", nil)
			return 0, nil, false
		}
		validUntil := ""
		if raw := body["ratingsValidUntil"]; jsTruthy(raw) {
			s, ok := raw.(string)
			if !ok || !v1WorkerDateRe.MatchString(s) {
				d.v1Error(w, r, http.StatusBadRequest, "bad_worker", nil)
				return 0, nil, false
			}
			validUntil = s
		}
		if position == "" {
			position = v1WorkerDefaultPositions[category]
		}
		if !v1ValidateWorkerCreateExtras(body) {
			d.v1Error(w, r, http.StatusBadRequest, "bad_worker", nil)
			return 0, nil, false
		}
		prevExternal := v1ExternalAckSet(room.Host.State())
		before := map[string]bool{}
		for _, wk := range room.Host.State().Workers {
			before[wk.ID] = true
		}
		worker := map[string]any{
			"lastName":     v1CleanSpaces(last),
			"firstName":    v1CleanSpaces(first),
			"position":     position,
			"categoryCode": category,
			"baseId":       v1Str(body["baseId"]),
			"vehicle":      transport,
		}
		if mid := v1CleanSpaces(middle); mid != "" {
			worker["middleName"] = mid
		}
		if phone != "" {
			worker["phone"] = phone
		}
		respondsAck, _ := body["respondsViaApi"].(bool)
		if groups, ok := body["aircraftGroups"].([]any); ok {
			for _, group := range groups {
				if _, known := v1AircraftTypesByGroup[v1Str(group)]; !known {
					d.v1Error(w, r, http.StatusBadRequest, "bad_worker", nil)
					return 0, nil, false
				}
			}
			if len(groups) < 3 {
				types := make([]string, 0)
				for _, group := range groups {
					types = append(types, v1AircraftTypesByGroup[v1Str(group)]...)
				}
				until := validUntil
				if until == "" {
					until = "2027-06-30"
				}
				worker["ratings"] = []any{map[string]any{"aircraftTypes": types, "validUntil": until}}
			}
		}
		raw, _ := json.Marshal(map[string]any{"type": string(engine.CmdAddWorker), "worker": worker})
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
		hired := ""
		for _, wk := range room.Host.State().Workers {
			if !before[wk.ID] {
				hired = wk.ID
				break
			}
		}
		if hired == "" {
			d.v1Error(w, r, http.StatusBadRequest, "bad_worker", nil)
			return 0, nil, false
		}
		// Node hires first, then applies the employee number/API flag with a
		// second UPDATE_WORKER command (server/integration/api.mjs:1246-1248).
		if number != "" || respondsAck {
			updates := map[string]any{}
			if number != "" {
				updates["employeeNumber"] = number
			}
			if respondsAck {
				updates["externalAck"] = true
			}
			updRaw, _ := json.Marshal(map[string]any{
				"type": string(engine.CmdUpdateWorker), "workerId": hired, "updates": updates,
			})
			rejected, err := room.Host.ExecuteExternal(actor, role, updRaw)
			if rejected != "" {
				d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
				return 0, nil, false
			}
			if err != nil {
				d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
				return 0, nil, false
			}
		}
		if respondsAck {
			d.v1RefreshManualAck(room, prevExternal)
		}
		return http.StatusCreated, v1WorkerAfter(room, hired), true
	})
}

// GET /api/v1/workers/{id}
func (d *deps) v1WorkerGet(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	id := v1WorkerIdOf(room.Host.State(), r.PathValue("id"))
	if id == "" {
		d.v1Error(w, r, http.StatusNotFound, "unknown_worker", nil)
		return
	}
	d.v1JSON(w, http.StatusOK, v1WorkerAfter(room, id))
}

// DELETE /api/v1/workers/{id}
func (d *deps) v1WorkerDelete(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "workers:write") {
		return
	}
	id := v1WorkerIdOf(room.Host.State(), r.PathValue("id"))
	if id == "" {
		d.v1Error(w, r, http.StatusNotFound, "unknown_worker", nil)
		return
	}
	raw, _ := json.Marshal(map[string]any{"type": string(engine.CmdRemoveWorker), "workerId": id})
	actor, role := d.v1ActorRole(claims, false)
	_, _ = room.Host.ExecuteExternal(actor, role, raw)
	for _, wk := range room.Host.State().Workers {
		if wk.ID == id {
			d.v1Error(w, r, http.StatusConflict, "worker_busy", nil)
			return
		}
	}
	d.v1JSON(w, http.StatusOK, map[string]any{"id": id, "removed": true})
}

// PATCH /api/v1/workers/{id}
func (d *deps) v1WorkerPatch(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "workers:write") {
		return
	}
	body, ok := d.v1ReadBody(w, r)
	if !ok {
		return
	}
	id := v1WorkerIdOf(room.Host.State(), r.PathValue("id"))
	if id == "" {
		d.v1Error(w, r, http.StatusNotFound, "unknown_worker", nil)
		return
	}
	updates := map[string]any{}
	if v, exists := body["employeeNumber"]; exists {
		updates["employeeNumber"] = v
	}
	if v, exists := body["category"]; exists {
		updates["categoryCode"] = v
	}
	if v, exists := body["ratings"]; exists {
		updates["ratings"] = v
	}
	if v, exists := body["baseId"]; exists {
		updates["baseId"] = v
	}
	if v, exists := body["transport"]; exists {
		updates["vehicle"] = v
	}
	if v, exists := body["offShift"]; exists {
		updates["offShift"] = v
	}
	if v, exists := body["phone"]; exists {
		updates["phone"] = v
	}
	if v, exists := body["respondsViaApi"]; exists {
		updates["externalAck"] = v
	}
	if len(updates) == 0 {
		d.v1Error(w, r, http.StatusBadRequest, "bad_worker_update", nil)
		return
	}
	if !v1ValidateWorkerUpdates(updates) {
		d.v1Error(w, r, http.StatusBadRequest, "bad_worker_update", nil)
		return
	}
	// Node's engine refuses to take a worker on a call off the shift and leaves
	// the field as it was; the route then reports worker_busy.
	if off, _ := updates["offShift"].(bool); off {
		for _, wk := range room.Host.State().Workers {
			if wk.ID == id && wk.CurrentTaskID != "" {
				d.v1Error(w, r, http.StatusConflict, "worker_busy", nil)
				return
			}
		}
	}
	prevExternal := v1ExternalAckSet(room.Host.State())
	raw, _ := json.Marshal(map[string]any{"type": string(engine.CmdUpdateWorker), "workerId": id, "updates": updates})
	actor, role := d.v1ActorRole(claims, false)
	rejected, err := room.Host.ExecuteExternal(actor, role, raw)
	if rejected != "" {
		d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
		return
	}
	if err != nil {
		d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
		return
	}
	if off, _ := updates["offShift"].(bool); off {
		for _, wk := range room.Host.State().Workers {
			if wk.ID == id && (wk.OffShift == nil || !*wk.OffShift) {
				d.v1Error(w, r, http.StatusConflict, "worker_busy", nil)
				return
			}
		}
	}
	if _, hasExternalAck := updates["externalAck"]; hasExternalAck {
		d.v1RefreshManualAck(room, prevExternal)
	}
	d.v1JSON(w, http.StatusOK, v1WorkerAfter(room, id))
}

// POST /api/v1/workers/positions
func (d *deps) v1WorkerPositions(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "workers:write") {
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, 256*1024))
	if err != nil {
		d.v1Error(w, r, http.StatusBadRequest, "bad_json", nil)
		return
	}
	var body map[string]any
	if json.Unmarshal(raw, &body) != nil {
		d.v1Error(w, r, http.StatusBadRequest, "bad_json", nil)
		return
	}
	positions, ok := body["positions"].([]any)
	if !ok || len(positions) == 0 || len(positions) > 500 {
		d.v1Error(w, r, http.StatusBadRequest, "bad_positions", nil)
		return
	}
	applied := 0
	rejected := make([]map[string]any, 0)
	for index, rawPoint := range positions {
		point, _ := rawPoint.(map[string]any)
		workerRaw := ""
		if point != nil {
			if s, isStr := point["worker"].(string); isStr {
				workerRaw = s
			}
		}
		id := ""
		if workerRaw != "" {
			id = v1WorkerIdOf(room.Host.State(), workerRaw)
		}
		if id == "" {
			var shown any
			if workerRaw != "" {
				shown = workerRaw
			}
			rejected = append(rejected, map[string]any{"index": index, "worker": shown, "error": "unknown_worker"})
			continue
		}
		if code := d.v1WorkerPositionFix(room, id, point, false, false); code != "" {
			rejected = append(rejected, map[string]any{"index": index, "worker": workerRaw, "error": code})
			continue
		}
		applied++
	}
	d.v1JSON(w, http.StatusOK, map[string]any{"applied": applied, "rejected": rejected})
}

// v1TrackUnified is Node's /track contract. router.go owns the path; this is
// the handler it delegates to.
func (d *deps) v1TrackUnified(w http.ResponseWriter, r *http.Request) {
	claims, ok := d.v1Auth(w, r, true)
	if !ok {
		return
	}
	var room *hub.Room
	if claims.Role == hub.RoleEngineer {
		code := strings.ToUpper(strings.TrimSpace(claims.Room))
		if code == "" {
			code = strings.ToUpper(strings.TrimSpace(r.Header.Get("x-room")))
		}
		if code == "" {
			d.v1Error(w, r, http.StatusUnauthorized, "unauthorized", nil)
			return
		}
		var found bool
		room, found = d.Rooms.Get(code)
		if !found {
			d.v1Error(w, r, http.StatusGone, "room_closed", nil)
			return
		}
	} else {
		var ok2 bool
		room, claims, ok2 = d.v1Room(w, r, true)
		if !ok2 {
			return
		}
	}
	// Node's scope check for /track: engineers may write fixes; dispatchers
	// need the shift-lead-only track scope, and API keys need "track".
	if claims.Role != hub.RoleEngineer && !d.v1RequireScope(w, r, claims, "track") {
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, 256*1024))
	if err != nil {
		d.v1Error(w, r, http.StatusBadRequest, "bad_json", nil)
		return
	}
	var parsed any
	if json.Unmarshal(raw, &parsed) != nil {
		d.v1Error(w, r, http.StatusBadRequest, "bad_json", nil)
		return
	}
	body, isObject := parsed.(map[string]any)
	if !isObject {
		d.v1Error(w, r, http.StatusBadRequest, "bad_request", "Body must be a JSON object")
		return
	}
	d.v1TrackNode(w, r, room, claims, body)
}

func (d *deps) v1TrackNode(w http.ResponseWriter, r *http.Request, room *hub.Room, claims auth.Claims, body map[string]any) {
	pointsRaw, isBatch := body["points"].([]any)
	rawPoints := []any{body}
	if isBatch {
		rawPoints = pointsRaw
	}
	if len(rawPoints) == 0 || len(rawPoints) > 1000 {
		d.v1Error(w, r, http.StatusBadRequest, "bad_request", "Empty or excessively large points array")
		return
	}
	for _, raw := range rawPoints {
		point, ok := raw.(map[string]any)
		if !ok {
			d.v1Error(w, r, http.StatusBadRequest, "bad_request", "Point must be an object")
			return
		}
		obj, ok := point["obj"].(string)
		if !ok || strings.TrimSpace(obj) == "" {
			d.v1Error(w, r, http.StatusBadRequest, "bad_request", "obj is required string")
			return
		}
		lat, latOK := v1Num(point["lat"])
		lon, lonOK := v1Num(point["lon"])
		if !latOK || !lonOK {
			d.v1Error(w, r, http.StatusBadRequest, "bad_request", "lat and lon are required finite numbers")
			return
		}
		if math.Abs(lat) < 1e-5 && math.Abs(lon) < 1e-5 {
			d.v1Error(w, r, http.StatusBadRequest, "bad_request", "lat and lon near 0,0 are invalid")
			return
		}
	}
	if isBatch && len(rawPoints) > 1 {
		sort.SliceStable(rawPoints, func(i, j int) bool {
			a, _ := rawPoints[i].(map[string]any)
			b, _ := rawPoints[j].(map[string]any)
			return v1TrackTimeMs(a) < v1TrackTimeMs(b)
		})
	}
	nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	actor, _ := d.v1ActorRole(claims, false)
	results := make([]map[string]any, 0, len(rawPoints))
	for _, raw := range rawPoints {
		point, _ := raw.(map[string]any)
		obj := strings.TrimSpace(v1Str(point["obj"]))
		lat, _ := v1Num(point["lat"])
		lon, _ := v1Num(point["lon"])
		t := nowISO
		if s, ok := point["t"].(string); ok && strings.TrimSpace(s) != "" {
			t = strings.TrimSpace(s)
		}
		acc := 10.0
		if v, ok := v1Num(point["acc"]); ok {
			acc = v
		}
		spd, hasSpd := v1Num(point["spd"])
		if !hasSpd || spd < 0 {
			hasSpd = false
		}
		agent := v1ResolveTrackAgent(room.Host.State(), obj)
		applied := false
		reason := ""
		agentType := ""
		if agent == nil {
			reason = "unknown_agent"
		} else {
			agentType = agent.Type
			point = map[string]any{"lat": lat, "lon": lon, "accuracyM": acc, "at": t}
			switch agent.Type {
			case "WORKER":
				reason = d.v1WorkerPositionFix(room, agent.ID, point, true, claims.Role != hub.RoleEngineer)
			case "VEHICLE":
				reason = d.v1VehiclePositionFix(room, agent.ID, lat, lon, acc)
			case "AIRCRAFT":
				reason = d.v1AircraftPositionFix(room, agent.ID, lat, lon, acc)
			}
			applied = reason == ""
		}
		data := map[string]any{
			"obj": obj, "lat": lat, "lon": lon, "t": t,
			"applied": applied,
		}
		if applied {
			data["acc"] = acc
			if hasSpd {
				data["spd"] = spd
			}
			if agentType == "" {
				data["agentType"] = nil
			} else {
				data["agentType"] = agentType
			}
			d.v1StoreEvent(room, actor, "track_fix", data)
		} else {
			// Node's track_error carries only the rejected fix plus the reason;
			// acc/spd are stored on track_fix, not here (server/integration/api.mjs:1398).
			data["reason"] = reason
			d.v1StoreEvent(room, actor, "track_error", data)
		}
		results = append(results, map[string]any{
			"accepted": true, "applied": applied, "obj": obj, "t": t,
		})
	}
	if isBatch {
		d.v1JSON(w, http.StatusOK, results)
		return
	}
	d.v1JSON(w, http.StatusOK, results[0])
}

type v1TrackAgent struct {
	Type string
	ID   string
}

func v1ResolveTrackAgent(st engine.State, obj string) *v1TrackAgent {
	if strings.TrimSpace(obj) == "" {
		return nil
	}
	raw := strings.TrimSpace(obj)
	lower := strings.ToLower(raw)
	workers := st.Workers
	for _, w := range workers {
		if w.ID == raw || w.EmployeeNumber == raw || strings.ToLower(w.ID) == lower || strings.ToLower(w.EmployeeNumber) == lower {
			return &v1TrackAgent{Type: "WORKER", ID: w.ID}
		}
	}
	if m := v1TrackATRe.FindStringSubmatch(lower); m != nil {
		if num, err := strconv.Atoi(m[1]); err == nil && num > 0 {
			pad4, pad2 := padNumber(num, 4), padNumber(num, 2)
			for _, w := range workers {
				en := strings.ToUpper(w.EmployeeNumber)
				id := strings.ToLower(w.ID)
				if en == "AT-"+pad4 || en == "AT-"+pad2 || en == "AT-"+strconv.Itoa(num) ||
					id == "at-"+pad4 || id == "at-"+pad2 || id == "at-"+strconv.Itoa(num) {
					return &v1TrackAgent{Type: "WORKER", ID: w.ID}
				}
			}
			if num <= len(workers) {
				return &v1TrackAgent{Type: "WORKER", ID: workers[num-1].ID}
			}
		}
	}
	if m := v1TrackEngRe.FindStringSubmatch(lower); m != nil {
		if num, err := strconv.Atoi(m[1]); err == nil && num > 0 {
			pad := padNumber(num, 2)
			for _, w := range workers {
				en := strings.ToLower(w.EmployeeNumber)
				id := strings.ToLower(w.ID)
				if en == "e-"+pad || en == "e-"+strconv.Itoa(num) ||
					strings.HasSuffix(id, "-"+pad) || strings.HasSuffix(id, "-"+strconv.Itoa(num)) ||
					id == "w-"+strconv.Itoa(num) || id == "w-"+pad {
					return &v1TrackAgent{Type: "WORKER", ID: w.ID}
				}
			}
			if num <= len(workers) {
				return &v1TrackAgent{Type: "WORKER", ID: workers[num-1].ID}
			}
		}
	} else if strings.HasPrefix(lower, "e-") || strings.HasPrefix(lower, "e_") || strings.HasPrefix(lower, "e") {
		trimmed := strings.TrimPrefix(strings.TrimPrefix(strings.TrimPrefix(lower, "e-"), "e_"), "e")
		if num, err := strconv.Atoi(trimmed); err == nil && num > 0 {
			pad := padNumber(num, 2)
			for _, w := range workers {
				en := strings.ToLower(w.EmployeeNumber)
				id := strings.ToLower(w.ID)
				if en == "e-"+pad || en == "e-"+strconv.Itoa(num) ||
					strings.HasSuffix(id, "-"+pad) || strings.HasSuffix(id, "-"+strconv.Itoa(num)) {
					return &v1TrackAgent{Type: "WORKER", ID: w.ID}
				}
			}
			if num <= len(workers) {
				return &v1TrackAgent{Type: "WORKER", ID: workers[num-1].ID}
			}
		}
	}
	for _, w := range workers {
		name := strings.ToLower(w.Name)
		if name == lower || (lower != "" && strings.Contains(name, lower)) {
			return &v1TrackAgent{Type: "WORKER", ID: w.ID}
		}
	}

	couriers := st.Couriers
	for _, c := range couriers {
		if c.ID == raw || strings.ToLower(c.ID) == lower {
			return &v1TrackAgent{Type: "VEHICLE", ID: c.ID}
		}
	}
	vehMatch := false
	if m := v1TrackVehRe.FindStringSubmatch(lower); m != nil {
		vehMatch = true
		if num, err := strconv.Atoi(m[1]); err == nil && num > 0 && num <= len(couriers) {
			return &v1TrackAgent{Type: "VEHICLE", ID: couriers[num-1].ID}
		}
	} else if strings.HasPrefix(lower, "v-") || strings.HasPrefix(lower, "v_") || strings.HasPrefix(lower, "v") ||
		strings.HasPrefix(lower, "veh") || strings.HasPrefix(lower, "car") {
		trimmed := v1TrackVehStripRe.ReplaceAllString(lower, "")
		if num, err := strconv.Atoi(trimmed); err == nil && num > 0 && num <= len(couriers) {
			return &v1TrackAgent{Type: "VEHICLE", ID: couriers[num-1].ID}
		}
	}
	if vehMatch || strings.HasPrefix(lower, "v-") || strings.HasPrefix(lower, "veh-") || strings.HasPrefix(lower, "car-") {
		return &v1TrackAgent{Type: "VEHICLE", ID: raw}
	}

	tasks := st.Tasks
	for _, t := range tasks {
		if strings.ToLower(t.Flight) == lower || strings.ToLower(t.TailNumber) == lower || strings.ToLower(t.ID) == lower {
			return &v1TrackAgent{Type: "AIRCRAFT", ID: t.ID}
		}
	}
	if strings.HasPrefix(lower, "ra-") || strings.HasPrefix(lower, "ra") || v1TrackRARe.MatchString(lower) ||
		strings.HasPrefix(lower, "plane-") || strings.HasPrefix(lower, "ac-") {
		for _, t := range tasks {
			tail := strings.ToLower(t.TailNumber)
			if tail != "" && (strings.Contains(tail, lower) || strings.Contains(lower, tail)) {
				return &v1TrackAgent{Type: "AIRCRAFT", ID: t.ID}
			}
		}
		if len(tasks) > 0 {
			return &v1TrackAgent{Type: "AIRCRAFT", ID: tasks[0].ID}
		}
		return &v1TrackAgent{Type: "AIRCRAFT", ID: raw}
	}
	return nil
}

func padNumber(n, width int) string {
	s := strconv.Itoa(n)
	for len(s) < width {
		s = "0" + s
	}
	return s
}

// v1WorkerPositionFix ports host.positionFix(). GPS writes go directly to the
// engine (DispatchJSON), exactly like Node's positionFix -> dispatch: only the
// track_fix/track_error events are stored, not a command audit row.
func (d *deps) v1WorkerPositionFix(room *hub.Room, workerID string, p map[string]any, allowStale, fromCloud bool) string {
	st := room.Host.State()
	found := false
	for _, wk := range st.Workers {
		if wk.ID == workerID {
			found = true
			break
		}
	}
	if !found {
		return "unknown_worker"
	}
	if fromCloud && d.v1HasConnectedEngineer(room, workerID) {
		return "phone_connected"
	}
	acc := 10.0
	if v, ok := v1Num(p["accuracyM"]); ok && v >= 0 {
		acc = v
	}
	if acc > 50 {
		return "outlier_accuracy"
	}
	x, y, ok := v1MapPoint(st, p)
	if !ok {
		return "no_georeference"
	}
	if x >= -2 && x <= 102 && y >= -2 && y <= 102 {
		x = math.Max(0, math.Min(100, x))
		y = math.Max(0, math.Min(100, y))
	}
	if x < 0 || x > 100 || y < 0 || y > 100 {
		return "outside_map"
	}
	atMs, hasAt, badAt := v1PointTime(p)
	if badAt {
		return "bad_position"
	}
	if hasAt && !allowStale && d.Now().UnixMilli()-atMs > 5*60*1000 {
		return "stale_fix"
	}
	fixAt := d.Now().UnixMilli()
	if hasAt {
		fixAt = atMs
	}
	key := room.Code + "\x00" + workerID
	d.lastFixMu.Lock()
	prev, hasPrev := d.lastFixes[key]
	d.lastFixMu.Unlock()
	if hasPrev {
		if fixAt < prev.AtMs {
			return "stale_fix"
		}
		dtSec := math.Max(0.1, float64(fixAt-prev.AtMs)/1000.0)
		if dtSec < 300 {
			distM := math.Hypot((x-prev.X)*40.0, (y-prev.Y)*28.0)
			// Node's host positionFix has no 10 m floor (the engine floor is for
			// phone/WebSocket fixes only).
			if distM/dtSec > 60.0 {
				return "outlier_speed"
			}
		}
	}
	cmd := map[string]any{
		"type": engine.CmdGPSFix, "workerId": workerID,
		"x": x, "y": y, "accuracyM": acc,
	}
	if hasAt {
		cmd["atMs"] = atMs
	}
	if allowStale {
		cmd["allowStale"] = true
	}
	raw, _ := json.Marshal(cmd)
	if err := room.Host.DispatchJSON(raw); err != nil {
		return err.Error()
	}
	d.lastFixMu.Lock()
	if d.lastFixes == nil {
		d.lastFixes = map[string]v1LastFixRecord{}
	}
	d.lastFixes[key] = v1LastFixRecord{X: x, Y: y, AtMs: fixAt}
	d.lastFixMu.Unlock()
	return ""
}

func (d *deps) v1VehiclePositionFix(room *hub.Room, id string, lat, lon, acc float64) string {
	if acc > 50 {
		return "outlier_accuracy"
	}
	st := room.Host.State()
	x, y, ok := v1WorkersGeoToMap(st, lat, lon)
	if !ok {
		return "outside_map"
	}
	if x < 0 || x > 100 || y < 0 || y > 100 {
		return "outside_map"
	}
	raw, _ := json.Marshal(map[string]any{"type": engine.CmdVehicleGPSFix, "vehicleId": id, "x": x, "y": y, "accuracyM": acc})
	if err := room.Host.DispatchJSON(raw); err != nil {
		return err.Error()
	}
	return ""
}

func (d *deps) v1AircraftPositionFix(room *hub.Room, id string, lat, lon, acc float64) string {
	if acc > 50 {
		return "outlier_accuracy"
	}
	st := room.Host.State()
	x, y, ok := v1WorkersGeoToMap(st, lat, lon)
	if !ok {
		return "outside_map"
	}
	if x < 0 || x > 100 || y < 0 || y > 100 {
		return "outside_map"
	}
	raw, _ := json.Marshal(map[string]any{"type": engine.CmdAircraftGPSFix, "aircraftId": id, "x": x, "y": y, "accuracyM": acc})
	if err := room.Host.DispatchJSON(raw); err != nil {
		return err.Error()
	}
	return ""
}

func (d *deps) v1HasConnectedEngineer(room *hub.Room, workerID string) bool {
	for _, c := range room.Host.ClientsInfo() {
		if v1Str(c["role"]) == hub.RoleEngineer && v1Str(c["workerId"]) == workerID {
			return true
		}
	}
	return false
}

func (d *deps) v1StoreEvent(room *hub.Room, actor, typ string, data map[string]any) {
	if d.Store == nil {
		return
	}
	raw, err := json.Marshal(data)
	if err != nil {
		return
	}
	_ = d.Store.AddEvent(store.Event{TS: d.Now().UnixMilli(), Actor: actor, Type: typ, Data: raw, Room: room.Code})
}

// GET /api/v1/stands
func (d *deps) v1StandsList(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	limit, offset, ok := d.v1PageQuery(w, r)
	if !ok {
		return
	}
	st := room.Host.State()
	open := map[string]string{}
	for _, task := range st.Tasks {
		if task.Status != "COMPLETED" {
			open[task.StandID] = task.ID
		}
	}
	stands := v1Stands(st)
	views := make([]map[string]any, 0, len(stands))
	for _, s := range stands {
		views = append(views, v1StandView(st, s, open[s.ID]))
	}
	items, next := v1PageSlice(views, limit, offset)
	d.v1JSON(w, http.StatusOK, map[string]any{"items": items, "total": len(views), "nextCursor": next})
}

func v1Stands(st engine.State) []engine.Stand {
	out := make([]engine.Stand, 0)
	if st.AirfieldMode == "SVO" {
		out = append(out, engine.BuiltinStands("SVO")...)
	} else {
		for _, el := range st.CustomElements {
			if el.Kind == "STAND" {
				out = append(out, engine.Stand{
					ID: el.ID, Label: el.Label, Complex: el.Complex,
					X: el.X, Y: el.Y, AircraftType: el.AircraftType,
				})
			}
		}
	}
	out = append(out, st.Phantoms...)
	return out
}

func v1StandView(st engine.State, s engine.Stand, openCallID string) map[string]any {
	var open any
	if openCallID != "" {
		open = openCallID
	}
	var aircraft any
	if s.AircraftType != "" {
		aircraft = s.AircraftType
	}
	out := map[string]any{
		"id": s.ID, "stand": shortStandLabel(s.Label), "aircraftType": aircraft,
		"openCallId": open,
	}
	if geo := v1MapToGeo(st, s.X, s.Y); geo != nil {
		for k, v := range geo {
			out[k] = v
		}
	}
	if s.OffStand != nil {
		out["offStand"] = true
	}
	return out
}

// POST /api/v1/stands/off-stand
func (d *deps) v1StandOffPost(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "calls:write") {
		return
	}
	body, ok := d.v1ReadBody(w, r)
	if !ok {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		st := room.Host.State()
		x, y := 0.0, 0.0
		lat, latOK := v1Num(body["lat"])
		lon, lonOK := v1Num(body["lon"])
		if latOK && lonOK {
			var ok bool
			x, y, ok = v1WorkersGeoToMap(st, lat, lon)
			if !ok {
				d.v1Error(w, r, http.StatusBadRequest, "no_georeference", nil)
				return 0, nil, false
			}
		} else {
			px, xok := v1Num(body["x"])
			py, yok := v1Num(body["y"])
			if !xok || !yok {
				d.v1Error(w, r, http.StatusBadRequest, "outside_map", nil)
				return 0, nil, false
			}
			x, y = px, py
		}
		if x < 0 || x > 100 || y < 0 || y > 100 {
			d.v1Error(w, r, http.StatusBadRequest, "outside_map", nil)
			return 0, nil, false
		}
		id := "PH-" + strings.ToUpper(hex.EncodeToString(randomBytes(4)))
		raw, _ := json.Marshal(map[string]any{
			"type": engine.CmdPlacePhantom, "id": id, "x": x, "y": y,
			"aircraftType": v1CleanText(v1Str(body["aircraftType"]), 60),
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
		st = room.Host.State()
		for _, s := range v1Stands(st) {
			if s.ID == id {
				return http.StatusCreated, v1StandView(st, s, ""), true
			}
		}
		d.v1Error(w, r, http.StatusInternalServerError, "internal", nil)
		return 0, nil, false
	})
}

// DELETE /api/v1/stands/off-stand/{id}
func (d *deps) v1StandOffDelete(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "calls:write") {
		return
	}
	id := r.PathValue("id")
	st := room.Host.State()
	found := false
	for _, s := range v1Stands(st) {
		if s.ID == id && s.OffStand != nil {
			found = true
			break
		}
	}
	if !found {
		d.v1Error(w, r, http.StatusNotFound, "unknown_stand", nil)
		return
	}
	for _, task := range st.Tasks {
		if task.StandID == id && task.Status != "COMPLETED" {
			d.v1Error(w, r, http.StatusConflict, "stand_has_call", nil)
			return
		}
	}
	raw, _ := json.Marshal(map[string]any{"type": engine.CmdRemovePhantom, "id": id})
	actor, role := d.v1ActorRole(claims, false)
	rejected, err := room.Host.ExecuteExternal(actor, role, raw)
	if rejected != "" {
		d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
		return
	}
	if err != nil {
		d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
		return
	}
	d.v1JSON(w, http.StatusOK, map[string]any{"id": id, "removed": true})
}

// GET /api/v1/road-blocks and /api/v1/road_block
func (d *deps) v1RoadBlocksList(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	limit, offset, ok := d.v1PageQuery(w, r)
	if !ok {
		return
	}
	st := room.Host.State()
	clock := v1NewClock(st, d.Now().UnixMilli())
	q := r.URL.Query()
	kind, who, source := q.Get("kind"), q.Get("for"), q.Get("source")
	list := make([]engine.Closure, 0, len(st.Closures))
	for _, c := range st.Closures {
		if kind != "" && c.Kind != kind {
			continue
		}
		if who != "" && v1ClosureFor(c) != who {
			continue
		}
		if source != "" && v1ClosureSourceForFilter(c) != source {
			continue
		}
		list = append(list, c)
	}
	views := make([]map[string]any, 0, len(list))
	for _, c := range list {
		views = append(views, v1RoadBlockView(c, clock, st.SimClockSec))
	}
	items, next := v1PageSlice(views, limit, offset)
	d.v1JSON(w, http.StatusOK, map[string]any{
		"items": items, "total": len(views), "nextCursor": next,
		"bypassStatus": v1BypassStatusView(st),
	})
}

// POST /api/v1/road-blocks and /api/v1/road_block — one handler for both spellings.
func (d *deps) v1RoadBlocksCreate(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "calls:write") {
		return
	}
	body, ok := d.v1ReadBody(w, r)
	if !ok {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		cmd, status, code, detail := v1ResolveRoadBlock(room.Host.State(), body)
		if status != 0 {
			d.v1Error(w, r, status, code, detail)
			return 0, nil, false
		}
		sBefore := room.Host.State()
		payload := map[string]any{
			"type": engine.CmdAddClosure, "kind": cmd.Kind, "targets": cmd.Targets,
			"for": cmd.For, "label": cmd.Label, "reason": cmd.Reason,
			"durationMin": cmd.DurationMin, "source": cmd.Source,
		}
		if len(cmd.SourceDetail) > 0 {
			payload["sourceDetail"] = json.RawMessage(cmd.SourceDetail)
		}
		raw, _ := json.Marshal(payload)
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
		sAfter := room.Host.State()
		clock := v1NewClock(sAfter, d.Now().UnixMilli())
		var created *engine.Closure
		for i := range sAfter.Closures {
			c := sAfter.Closures[i]
			if c.Kind != cmd.Kind {
				continue
			}
			for _, target := range c.Targets {
				if v1ContainsString(cmd.Targets, target) {
					created = &sAfter.Closures[i]
					break
				}
			}
			if created != nil {
				break
			}
		}
		if created == nil && len(sAfter.Closures) > 0 {
			created = &sAfter.Closures[len(sAfter.Closures)-1]
		}
		if created == nil {
			d.v1Error(w, r, http.StatusInternalServerError, "internal", nil)
			return 0, nil, false
		}
		view := v1RoadBlockView(*created, clock, sAfter.SimClockSec)
		if len(cmd.SourceDetail) > 0 {
			var detail any
			if json.Unmarshal(cmd.SourceDetail, &detail) == nil && detail != nil {
				view["sourceDetail"] = detail
			}
		}
		affected := 0
		for _, wk := range sBefore.Workers {
			if wk.Status == "IN_TRANSIT" && len(wk.PathWaypoints) > 0 {
				affected++
			}
		}
		return http.StatusCreated, map[string]any{
			"closure":       view,
			"affectedCrews": affected,
			"bypass":        v1BypassStatusView(sAfter),
			"message":       "Перекрытие перрона зафиксировано. Критичные маршруты инженеров защищены независимыми обходными коридорами.",
		}, true
	})
}

// DELETE /api/v1/road-blocks/{id} and /api/v1/road_block/{id}
func (d *deps) v1RoadBlocksDelete(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "calls:write") {
		return
	}
	id := r.PathValue("id")
	st := room.Host.State()
	found := false
	for _, c := range st.Closures {
		if c.ID == id {
			found = true
			break
		}
	}
	if !found {
		d.v1Error(w, r, http.StatusNotFound, "unknown_closure", nil)
		return
	}
	raw, _ := json.Marshal(map[string]any{"type": engine.CmdClearClosure, "id": id})
	actor, role := d.v1ActorRole(claims, false)
	rejected, err := room.Host.ExecuteExternal(actor, role, raw)
	if rejected != "" {
		d.v1Error(w, r, v1CommandStatus(rejected), rejected, nil)
		return
	}
	if err != nil {
		d.v1Error(w, r, v1CommandStatus(err.Error()), err.Error(), nil)
		return
	}
	after := room.Host.State()
	d.v1JSON(w, http.StatusOK, map[string]any{
		"id": id, "removed": true,
		"activeClosuresCount": len(after.Closures),
		"bypassStatus":        v1BypassStatusView(after),
	})
}

// GET /api/v1/road-blocks/telematics
func (d *deps) v1RoadBlocksTelematicsGet(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	st := room.Host.State()
	asmgcs, glonass := 0, 0
	for _, c := range st.Closures {
		reason := strings.ToLower(c.Reason)
		if c.Source == "A_SMGCS" || strings.Contains(reason, "буксировк") || strings.Contains(reason, "рулен") {
			asmgcs++
		}
		if c.Source == "GLONASS_TELEMATICS" || strings.Contains(reason, "затор") || strings.Contains(reason, "пробк") {
			glonass++
		}
	}
	d.v1JSON(w, http.StatusOK, map[string]any{
		"asmgcs": map[string]any{
			"system":            "A-SMGCS (Advanced Surface Movement Guidance and Control System)",
			"radarProtocol":     "ASTERIX Cat 011/012",
			"status":            "OPERATIONAL",
			"surfaceCoverage":   "Вся летная зона: ВПП 06L/24R, 06R/24L, 06C/24C, РД и перроны Северного и Южного комплексов",
			"activeRadarBlocks": asmgcs,
		},
		"glonassTelematics": map[string]any{
			"system":            "Бортовые ГЛОНАСС-трекеры пула спецтехники",
			"protocol":          "EGTS (Era-Glonass Telematics Standard)",
			"status":            "OPERATIONAL",
			"calibrationMethod": "Агрегация скоростей потока по ребрам графа дорожной сети перрона (модель дорожных пробок)",
			"nominalSpeeds": map[string]any{
				"pedestrianKmH": 4.5, "vehicleKmH": 20.0, "tunnelVehicleKmH": 40.0,
			},
			"speedDropsDetected": glonass,
		},
		"architecturalBypass": v1BypassStatusView(st),
	})
}

// POST /api/v1/road-blocks/telematics
func (d *deps) v1RoadBlocksTelematicsPost(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "calls:write") {
		return
	}
	body, ok := d.v1ReadBody(w, r)
	if !ok {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		source := v1FirstNonEmpty(v1Str(body["source"]), "GLONASS_TELEMATICS")
		switch source {
		case "GLONASS_TELEMATICS":
			avgSpeed := 20.0
			if v, ok := v1Num(body["speedKmH"]); ok {
				avgSpeed = v
			} else if v, ok := v1Num(body["avgSpeedKmH"]); ok {
				avgSpeed = v
			}
			nominal := 20.0
			if v, ok := v1Num(body["nominalSpeedKmH"]); ok {
				nominal = v
			}
			congestion := avgSpeed < 6.0
			var block any
			if congestion {
				sample := 10.0
				if v, ok := v1Num(body["sampleCount"]); ok {
					sample = v
				}
				reason := v1CleanText(v1Str(body["reason"]), 200)
				if reason == "" {
					reason = "Затор по телематике ГЛОНАСС (" + strconv.FormatFloat(avgSpeed, 'f', 1, 64) +
						" км/ч при норме " + strconv.FormatFloat(nominal, 'f', 1, 64) + " км/ч)"
				}
				blockBody := map[string]any{
					"stand": body["stand"], "nearStand": body["nearStand"],
					"kind": "ROAD", "for": "VEHICLE", "source": "GLONASS_TELEMATICS",
					"label": body["label"], "reason": reason,
					"sourceDetail": map[string]any{
						"protocol": "GLONASS_EGTS", "avgSpeedKmH": avgSpeed,
						"nominalSpeedKmH": nominal, "sampleCount": sample,
					},
				}
				if raw, exists := body["targets"]; exists && raw != nil {
					blockBody["targets"] = raw
				} else if edge, ok := body["edgeId"].(string); ok && edge != "" {
					blockBody["targets"] = []any{edge}
				}
				if v, ok := v1Num(body["durationMin"]); ok {
					blockBody["durationMin"] = v
				} else {
					blockBody["durationMin"] = 30.0
				}
				cmd, status, code, detail := v1ResolveRoadBlock(room.Host.State(), blockBody)
				if status != 0 {
					d.v1Error(w, r, status, code, detail)
					return 0, nil, false
				}
				payload := map[string]any{
					"type": engine.CmdAddClosure, "kind": cmd.Kind, "targets": cmd.Targets,
					"for": cmd.For, "label": cmd.Label, "reason": cmd.Reason,
					"durationMin": cmd.DurationMin, "source": cmd.Source,
				}
				if len(cmd.SourceDetail) > 0 {
					payload["sourceDetail"] = json.RawMessage(cmd.SourceDetail)
				}
				raw, _ := json.Marshal(payload)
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
				sAfter := room.Host.State()
				if len(sAfter.Closures) > 0 {
					view := v1RoadBlockView(sAfter.Closures[len(sAfter.Closures)-1], v1NewClock(sAfter, d.Now().UnixMilli()), sAfter.SimClockSec)
					view["sourceDetail"] = map[string]any{
						"protocol": "GLONASS_EGTS", "avgSpeedKmH": avgSpeed,
						"nominalSpeedKmH": nominal, "sampleCount": sample,
					}
					block = view
				}
			}
			return http.StatusOK, map[string]any{
				"source": "GLONASS_TELEMATICS", "protocol": "GLONASS EGTS Telematics",
				"calibratedSpeedKmH": avgSpeed, "nominalSpeedKmH": nominal,
				"congestionDetected": congestion, "roadBlockCreated": block,
				"radarEvent": nil, "bypassStatus": v1BypassStatusView(room.Host.State()),
			}, true
		case "A_SMGCS":
			sourceDetail := map[string]any{"protocol": "ASTERIX Cat 011/012"}
			if v, ok := body["radarTrackId"]; ok && v != nil {
				sourceDetail["radarTrackId"] = v
			}
			if v, ok := body["callsign"]; ok && v != nil {
				sourceDetail["callsign"] = v
			}
			if v, ok := body["taxiway"]; ok && v != nil {
				sourceDetail["taxiway"] = v
			}
			reason := v1CleanText(v1Str(body["reason"]), 200)
			if reason == "" {
				if callsign := v1CleanText(v1Str(body["callsign"]), 120); callsign != "" {
					reason = "Буксировка борта " + callsign + " (A-SMGCS ASTERIX Cat 011/012)"
				} else {
					reason = "Буксировка/руление борта (A-SMGCS Cat 011/012)"
				}
			}
			blockBody := map[string]any{
				"stand": body["stand"], "nearStand": body["nearStand"],
				"kind":   v1FirstNonEmpty(v1Str(body["kind"]), "ROAD"),
				"for":    v1FirstNonEmpty(v1Str(body["for"]), "ALL"),
				"source": "A_SMGCS", "label": body["label"], "reason": reason,
				"sourceDetail": sourceDetail,
			}
			if raw, exists := body["targets"]; exists && raw != nil {
				blockBody["targets"] = raw
			}
			if v, ok := v1Num(body["durationMin"]); ok {
				blockBody["durationMin"] = v
			} else {
				blockBody["durationMin"] = 25.0
			}
			cmd, status, code, detail := v1ResolveRoadBlock(room.Host.State(), blockBody)
			if status != 0 {
				d.v1Error(w, r, status, code, detail)
				return 0, nil, false
			}
			payload := map[string]any{
				"type": engine.CmdAddClosure, "kind": cmd.Kind, "targets": cmd.Targets,
				"for": cmd.For, "label": cmd.Label, "reason": cmd.Reason,
				"durationMin": cmd.DurationMin, "source": cmd.Source,
			}
			if len(cmd.SourceDetail) > 0 {
				payload["sourceDetail"] = json.RawMessage(cmd.SourceDetail)
			}
			raw, _ := json.Marshal(payload)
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
			sAfter := room.Host.State()
			var block any
			if len(sAfter.Closures) > 0 {
				view := v1RoadBlockView(sAfter.Closures[len(sAfter.Closures)-1], v1NewClock(sAfter, d.Now().UnixMilli()), sAfter.SimClockSec)
				view["sourceDetail"] = sourceDetail
				block = view
			}
			event := v1FirstNonEmpty(v1Str(body["event"]), "TOWING_CONFLICT")
			return http.StatusOK, map[string]any{
				"source": "A_SMGCS", "protocol": "ASTERIX Cat 011/012",
				"calibratedSpeedKmH": nil, "nominalSpeedKmH": nil,
				"congestionDetected": nil, "radarEvent": event,
				"roadBlockCreated": block, "bypassStatus": v1BypassStatusView(room.Host.State()),
			}, true
		default:
			d.v1Error(w, r, http.StatusBadRequest, "bad_telematics_source", "Поддерживаются A_SMGCS и GLONASS_TELEMATICS")
			return 0, nil, false
		}
	})
}

type v1RoadBlockCmd struct {
	Kind         string
	Targets      []string
	For          string
	Label        string
	Reason       string
	DurationMin  float64
	Source       string
	SourceDetail json.RawMessage
}

func v1ClosureFor(c engine.Closure) string {
	if c.For == "" {
		return "ALL"
	}
	return c.For
}

func v1ClosureSource(c engine.Closure) string {
	if c.Source != "" {
		return c.Source
	}
	reason := strings.ToLower(c.Reason)
	if strings.Contains(reason, "буксировк") || strings.Contains(reason, "рулен") {
		return "A_SMGCS"
	}
	if strings.Contains(reason, "затор") || strings.Contains(reason, "пробк") {
		return "GLONASS_TELEMATICS"
	}
	return "MANUAL"
}

func v1ClosureSourceForFilter(c engine.Closure) string {
	if c.Source != "" {
		return c.Source
	}
	reason := strings.ToLower(c.Reason)
	if strings.Contains(reason, "буксировк") || strings.Contains(reason, "рулен") {
		return "A_SMGCS"
	}
	if strings.Contains(reason, "затор") || strings.Contains(reason, "пробк") || strings.Contains(reason, "глонасс") {
		return "GLONASS_TELEMATICS"
	}
	return "MANUAL"
}

func v1RoadBlockView(c engine.Closure, clock v1Clock, simClockSec float64) map[string]any {
	var leftSec *float64
	if c.UntilSimSec != nil {
		v := math.Max(0, *c.UntilSimSec-simClockSec)
		leftSec = &v
	}
	var leftMin any
	if leftSec != nil {
		leftMin = v1Round1(*leftSec / 60)
	}
	source := v1ClosureSource(c)
	sourceDetail := any(map[string]any{})
	if len(c.SourceDetail) > 0 {
		var detail any
		if json.Unmarshal(c.SourceDetail, &detail) == nil && detail != nil {
			sourceDetail = detail
		}
	} else {
		reason := strings.ToLower(c.Reason)
		switch source {
		case "A_SMGCS":
			event := "AIRCRAFT_TAXIING"
			if strings.Contains(reason, "буксировк") {
				event = "AIRCRAFT_TOWING"
			}
			sourceDetail = map[string]any{
				"protocol": "ASTERIX Cat 011/012", "radarSource": "A-SMGCS SVO Apron/Surface Radar",
				"eventType": event,
			}
		case "GLONASS_TELEMATICS":
			sourceDetail = map[string]any{
				"protocol": "GLONASS EGTS Telematics", "trackerPool": "APRON_GSE_POOL",
				"telemetry": "Edge speed aggregation",
			}
		}
	}
	var expiresAt any
	if c.UntilSimSec != nil {
		expiresAt = clock.iso(*c.UntilSimSec)
	}
	return map[string]any{
		"id": c.ID, "kind": c.Kind, "targets": c.Targets, "for": v1ClosureFor(c),
		"label": c.Label, "reason": c.Reason, "source": source,
		"sourceDetail": sourceDetail,
		"declaredAt":   clock.iso(c.FromSimSec), "expiresAt": expiresAt,
		"leftMin": leftMin,
		"active":  c.UntilSimSec == nil || *c.UntilSimSec > simClockSec,
	}
}

const v1ArchitecturalBypassNote = "Критичные маршруты инженеров страхуются независимыми коридорами: пешеходные переходы через галереи терминалов и межтерминальный поезд МТК под ВПП, движение которого изолировано от наземного трафика перрона"

// v1BypassStatusView mirrors bypassStatusView() in server/integration/api.mjs:251-278.
func v1BypassStatusView(st engine.State) map[string]any {
	mtkBlocked := false
	vehicleRoadsBlocked := false
	for _, c := range st.Closures {
		if c.Kind != "ROAD" {
			continue
		}
		isMtk := false
		for _, target := range c.Targets {
			t := strings.ToLower(target)
			if strings.Contains(t, "tun") || strings.Contains(t, "mtk") {
				isMtk = true
				break
			}
		}
		if !isMtk && strings.Contains(strings.ToLower(c.Label), "мтк") {
			isMtk = true
		}
		if isMtk && (c.For == "" || c.For == "ALL" || c.For == "WALK") {
			mtkBlocked = true
		}
		if v1ClosureFor(c) != "WALK" {
			vehicleRoadsBlocked = true
		}
	}
	mtkStatus := "OPERATIONAL"
	if mtkBlocked {
		mtkStatus = "SUSPENDED"
	}
	return map[string]any{
		"independentCorridors": []map[string]any{
			{
				"name": "Межтерминальный поезд МТК под ВПП", "mode": "UNDERGROUND_RAIL",
				"status":      mtkStatus,
				"isolation":   "Полная изоляция от наземного перронного трафика (проходит под ВПП)",
				"description": "Связывает Северный (B, C) и Южный (D, E, F) терминальные комплексы",
			},
			{
				"name": "Пешеходные галереи терминалов", "mode": "TERMINAL_GALLERIES",
				"status":      "OPERATIONAL",
				"isolation":   "Надземные галереи и коридоры терминалов, изолированные от перрона",
				"description": "Прямые защищённые переходы между терминальными секциями и телетрапами",
			},
		},
		"mtkRunning":              !mtkBlocked,
		"bypassEngaged":           vehicleRoadsBlocked,
		"architecturalBypassNote": v1ArchitecturalBypassNote,
	}
}

func v1ResolveRoadBlock(st engine.State, body map[string]any) (*v1RoadBlockCmd, int, string, any) {
	kind := v1Str(body["kind"])
	standRaw := v1Str(body["stand"])
	nearStandRaw := v1Str(body["nearStand"])
	hasTargets := false
	if raw, exists := body["targets"]; exists && raw != nil {
		hasTargets = true
	}
	if kind == "" {
		if standRaw != "" && nearStandRaw == "" && !hasTargets {
			kind = "STAND"
		} else {
			kind = "ROAD"
		}
	}
	if kind != "ROAD" && kind != "STAND" {
		return nil, http.StatusBadRequest, "bad_command", "kind должен быть ROAD или STAND"
	}
	targets := make([]string, 0)
	if raw, ok := body["targets"].([]any); ok {
		for _, item := range raw {
			if text := v1CleanText(v1Str(item), 120); text != "" {
				targets = append(targets, text)
			}
		}
	}
	label := v1CleanText(v1Str(body["label"]), 120)
	reason := v1CleanText(v1Str(body["reason"]), 200)
	source := v1Str(body["source"])
	if source != "" && source != "A_SMGCS" && source != "GLONASS_TELEMATICS" && source != "NOTAM" && source != "MANUAL" {
		return nil, http.StatusBadRequest, "bad_command", nil
	}
	if source == "" {
		lowerReason := strings.ToLower(reason)
		switch {
		case strings.Contains(lowerReason, "буксировк") || strings.Contains(lowerReason, "рулен"):
			source = "A_SMGCS"
		case strings.Contains(lowerReason, "затор") || strings.Contains(lowerReason, "пробк") || strings.Contains(lowerReason, "глонасс"):
			source = "GLONASS_TELEMATICS"
		default:
			source = "A_SMGCS"
		}
	}
	short := func(s engine.Stand) string { return shortStandLabel(s.Label) }
	if standRaw != "" {
		stand, ok := v1StandOf(st, standRaw)
		if !ok {
			return nil, http.StatusBadRequest, "unknown_stand", standRaw
		}
		if kind == "STAND" {
			targets = []string{stand.ID}
			if label == "" {
				label = "Стоянка " + short(stand)
			}
			if reason == "" {
				if source == "A_SMGCS" {
					reason = "Буксировка борта (A-SMGCS ASTERIX Cat 011/012)"
				} else {
					reason = "Ограничение стоянки"
				}
			}
		} else {
			edges, isTunnel, _ := v1RoadSectionNearStand(st, stand.ID, 120)
			if len(edges) > 0 {
				targets = edges
			}
			if label == "" {
				if isTunnel {
					label = "Поезд МТК"
				} else {
					label = "Участок у стоянки " + short(stand)
				}
			}
			if reason == "" {
				if source == "A_SMGCS" {
					reason = "Буксировка борта (A-SMGCS ASTERIX Cat 011/012)"
				} else {
					reason = "Затор спецтехники по телематике ГЛОНАСС"
				}
			}
		}
	} else if nearStandRaw != "" {
		stand, ok := v1StandOf(st, nearStandRaw)
		if !ok {
			return nil, http.StatusBadRequest, "unknown_stand", nearStandRaw
		}
		kind = "ROAD"
		edges, isTunnel, _ := v1RoadSectionNearStand(st, stand.ID, 120)
		if len(edges) > 0 {
			targets = edges
		}
		if label == "" {
			if isTunnel {
				label = "Поезд МТК"
			} else {
				label = "Участок у стоянки " + short(stand)
			}
		}
		if reason == "" {
			if source == "A_SMGCS" {
				reason = "Буксировка борта (A-SMGCS ASTERIX Cat 011/012)"
			} else {
				reason = "Затор спецтехники по телематике ГЛОНАСС"
			}
		}
	}
	if len(targets) == 0 {
		if kind == "ROAD" {
			lowLabel, lowReason := strings.ToLower(label), strings.ToLower(reason)
			hasMTK := false
			if raw, ok := body["targets"].([]any); ok {
				for _, item := range raw {
					if v1Str(item) == "MTK" {
						hasMTK = true
						break
					}
				}
			}
			if hasMTK || strings.Contains(lowLabel, "мтк") || strings.Contains(lowReason, "мтк") {
				targets = v1MtkTunnelKeys()
				if label == "" {
					label = "Поезд МТК"
				}
			} else {
				return nil, http.StatusBadRequest, "bad_closure_targets", "Укажите targets, stand или nearStand"
			}
		} else {
			return nil, http.StatusBadRequest, "bad_closure_targets", "Укажите targets или stand"
		}
	}
	if len(targets) == 0 {
		return nil, http.StatusBadRequest, "bad_closure_targets", "Укажите targets, stand или nearStand"
	}
	if label == "" {
		if kind == "STAND" {
			label = "Стоянка " + targets[0]
		} else {
			label = "Участок дороги " + targets[0]
		}
	}
	if reason == "" {
		switch source {
		case "A_SMGCS":
			reason = "Буксировка борта (A-SMGCS ASTERIX Cat 011/012)"
		case "GLONASS_TELEMATICS":
			reason = "Затор спецтехники по телематике ГЛОНАСС"
		default:
			reason = "Ремонт покрытия"
		}
	}
	who := "ALL"
	if kind == "ROAD" {
		who = v1Str(body["for"])
		if who == "" {
			if source == "GLONASS_TELEMATICS" {
				who = "VEHICLE"
			} else {
				who = "ALL"
			}
		}
	}
	duration := 30.0
	if v, ok := v1Num(body["durationMin"]); ok && v > 0 {
		duration = v
	}
	if len(targets) > 400 || duration > 7*24*60 {
		return nil, http.StatusBadRequest, "bad_command", nil
	}
	if kind == "STAND" && who != "ALL" {
		return nil, http.StatusBadRequest, "bad_command", nil
	}
	if kind == "ROAD" && who != "ALL" && who != "VEHICLE" && who != "WALK" {
		return nil, http.StatusBadRequest, "bad_command", nil
	}
	// resolveRoadBlock() in server/integration/api.mjs stores `body?.sourceDetail ?? {}`:
	// an omitted detail becomes an empty object, not nil, so roadBlockView keeps {}
	// instead of synthesizing the A-SMGCS default. Core-created closures still omit
	// the field and keep the synthesized default.
	sourceDetailRaw := json.RawMessage("{}")
	if detail, exists := body["sourceDetail"]; exists && detail != nil {
		switch detail.(type) {
		case map[string]any, []any:
		default:
			return nil, http.StatusBadRequest, "bad_command", nil
		}
		if raw, err := json.Marshal(detail); err == nil {
			sourceDetailRaw = raw
		}
	}
	cmd := &v1RoadBlockCmd{
		Kind: kind, Targets: targets, For: who, Label: label,
		Reason: reason, DurationMin: duration, Source: source,
	}
	cmd.SourceDetail = sourceDetailRaw
	return cmd, 0, "", nil
}

// v1RoadSectionNearStand ports findRoadSectionNearStand/svoRoadSectionAt from
// src/services/dijkstra.ts:648-685 for the built-in SVO graph.
func v1RoadSectionNearStand(st engine.State, standID string, maxOffMeters float64) ([]string, bool, string) {
	if st.AirfieldMode != "SVO" {
		return nil, false, ""
	}
	stand, ok := v1StandOf(st, standID)
	if !ok {
		return nil, false, ""
	}
	nodes := map[string]core.Point{}
	for _, n := range core.SVO.Data.Nodes {
		nodes[n.ID] = core.Point{X: n.X, Y: n.Y}
	}
	type edgeGeo struct {
		from, to       string
		ax, ay, bx, by float64
		len2           float64
		tunnel         bool
	}
	geos := make([]edgeGeo, 0, len(core.SVO.Data.Edges))
	for _, e := range core.SVO.Data.Edges {
		a, aok := nodes[e.From]
		b, bok := nodes[e.To]
		if !aok || !bok {
			continue
		}
		ax, ay := a.X*core.MPerPctX, a.Y*core.MPerPctY
		bx, by := b.X*core.MPerPctX, b.Y*core.MPerPctY
		geos = append(geos, edgeGeo{
			from: e.From, to: e.To, ax: ax, ay: ay, bx: bx, by: by,
			len2: (bx-ax)*(bx-ax) + (by-ay)*(by-ay), tunnel: e.Type == "TUNNEL",
		})
	}
	px, py := stand.X*core.MPerPctX, stand.Y*core.MPerPctY
	best := -1
	bestOff := math.Inf(1)
	for i, g := range geos {
		if strings.HasPrefix(g.from, "STAND_") || strings.HasPrefix(g.to, "STAND_") {
			continue
		}
		t := 0.0
		if g.len2 > 0 {
			t = math.Max(0, math.Min(1, ((px-g.ax)*(g.bx-g.ax)+(py-g.ay)*(g.by-g.ay))/g.len2))
		}
		off := math.Hypot(px-(g.ax+t*(g.bx-g.ax)), py-(g.ay+t*(g.by-g.ay)))
		if best < 0 || off < bestOff {
			best, bestOff = i, off
		}
	}
	if best < 0 || bestOff > maxOffMeters {
		return nil, false, ""
	}
	edgeKey := func(a, b string) string {
		if a < b {
			return a + "|" + b
		}
		return b + "|" + a
	}
	neighbours := map[string][]string{}
	for _, g := range geos {
		if strings.HasPrefix(g.from, "STAND_") || strings.HasPrefix(g.to, "STAND_") {
			continue
		}
		neighbours[g.from] = appendUnique(neighbours[g.from], g.to)
		neighbours[g.to] = appendUnique(neighbours[g.to], g.from)
	}
	seen := map[string]bool{edgeKey(geos[best].from, geos[best].to): true}
	edges := []string{edgeKey(geos[best].from, geos[best].to)}
	chain := []string{geos[best].from, geos[best].to}
	grow := func(from, prev string, prepend bool) {
		cur, last := from, prev
		for {
			all := neighbours[cur]
			next := make([]string, 0, 2)
			for _, n := range all {
				if n != last {
					next = append(next, n)
				}
			}
			if len(all) != 2 || len(next) != 1 || seen[edgeKey(cur, next[0])] {
				return
			}
			key := edgeKey(cur, next[0])
			seen[key] = true
			edges = append(edges, key)
			if prepend {
				chain = append([]string{next[0]}, chain...)
			} else {
				chain = append(chain, next[0])
			}
			last, cur = cur, next[0]
		}
	}
	grow(geos[best].to, geos[best].from, false)
	grow(geos[best].from, geos[best].to, true)
	isTunnel := false
	for i := 0; i+1 < len(chain); i++ {
		key := edgeKey(chain[i], chain[i+1])
		for _, g := range geos {
			if g.tunnel && edgeKey(g.from, g.to) == key {
				isTunnel = true
				break
			}
		}
	}
	mid := core.Point{X: stand.X, Y: stand.Y}
	if len(chain) > 0 {
		if p, ok := nodes[chain[len(chain)/2]]; ok {
			mid = p
		}
	}
	nearLabel := ""
	nearest := math.Inf(1)
	for _, s := range engine.BuiltinStands("SVO") {
		d := math.Hypot((s.X-mid.X)*core.MPerPctX, (s.Y-mid.Y)*core.MPerPctY)
		if d < nearest {
			nearest, nearLabel = d, s.Label
		}
	}
	return edges, isTunnel, nearLabel
}

func appendUnique(list []string, item string) []string {
	for _, v := range list {
		if v == item {
			return list
		}
	}
	return append(list, item)
}

func v1MtkTunnelKeys() []string {
	keys := make([]string, 0)
	for _, e := range core.SVO.Data.Edges {
		if e.Type != "TUNNEL" {
			continue
		}
		a, b := e.From, e.To
		if a < b {
			keys = append(keys, a+"|"+b)
		} else {
			keys = append(keys, b+"|"+a)
		}
	}
	return keys
}

// v1PageQuery parses limit/cursor with Node's intParam rules.
func (d *deps) v1PageQuery(w http.ResponseWriter, r *http.Request) (int, int, bool) {
	limit, ok := d.v1QueryInt(w, r, "limit", 200, 1, 1000)
	if !ok {
		return 0, 0, false
	}
	offset, ok := d.v1QueryInt(w, r, "cursor", 0, 0, int(^uint(0)>>1))
	if !ok {
		return 0, 0, false
	}
	return limit, offset, true
}

func v1PageSlice[T any](list []T, limit, offset int) ([]T, any) {
	if offset > len(list) {
		offset = len(list)
	}
	end := offset + limit
	if end > len(list) {
		end = len(list)
	}
	items := list[offset:end]
	var next any
	if end < len(list) {
		next = strconv.Itoa(end)
	}
	return items, next
}

func v1Num(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return 0, false
		}
		return x, true
	case float32:
		f := float64(x)
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, false
		}
		return f, true
	case int:
		return float64(x), true
	case int64:
		return float64(x), true
	case json.Number:
		f, err := x.Float64()
		if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, false
		}
		return f, true
	default:
		return 0, false
	}
}

func v1OrNum(v any, fallback float64) float64 {
	if n, ok := v1Num(v); ok {
		return n
	}
	return fallback
}

// v1PointTime parses p.at (ISO) or p.atMs. bad is true when p.at is present
// but not a parseable timestamp (Node's bad_position).
func v1PointTime(p map[string]any) (int64, bool, bool) {
	if raw, exists := p["at"]; exists && raw != nil {
		s, ok := raw.(string)
		if !ok {
			return 0, false, true
		}
		ms, ok := v1ParseISO(s)
		if !ok {
			return 0, false, true
		}
		return ms, true, false
	}
	if raw, exists := p["atMs"]; exists && raw != nil {
		if n, ok := v1Num(raw); ok {
			return int64(n), true, false
		}
		return 0, false, true
	}
	return 0, false, false
}

func v1TrackTimeMs(p map[string]any) int64 {
	if p == nil {
		return 0
	}
	if s, ok := p["t"].(string); ok {
		if ms, ok := v1ParseISO(s); ok {
			return ms
		}
	}
	return 0
}

func v1MapPoint(st engine.State, p map[string]any) (float64, float64, bool) {
	lat, latOK := v1Num(p["lat"])
	lon, lonOK := v1Num(p["lon"])
	if latOK && lonOK {
		return v1WorkersGeoToMap(st, lat, lon)
	}
	x, xOK := v1Num(p["x"])
	y, yOK := v1Num(p["y"])
	if xOK && yOK {
		return x, y, true
	}
	return 0, 0, false
}

// v1WorkersGeoToMap is ShiftEngine.geoToMap for the built-in airfields and
// custom layouts with two GEO_ANCHOR elements. Like Node it returns ok=false
// when the projection falls outside 0..100.
func v1WorkersGeoToMap(st engine.State, lat, lon float64) (float64, float64, bool) {
	var x, y float64
	switch st.AirfieldMode {
	case "SVO":
		x, y = v1SVOGeoToMap(lat, lon)
	default:
		geo := v1CustomGeoOf(st)
		if geo == nil {
			return 0, 0, false
		}
		x, y = geo.toMap(lat, lon)
	}
	if x < 0 || x > 100 || y < 0 || y > 100 {
		return 0, 0, false
	}
	return x, y, true
}

// v1CustomGeo mirrors customGeoOf() from src/services/customGeo.ts.
type v1CustomGeo struct {
	lat0, lon0 float64
	kx         float64
	gaX, gaY   float64
	maX, maY   float64
	kre, kim   float64
	k2         float64
}

func v1CustomGeoOf(st engine.State) *v1CustomGeo {
	const minAnchorM = 50.0
	const ky = 110540.0
	anchors := make([]engine.AirportElement, 0, 2)
	for _, el := range st.CustomElements {
		if el.Kind == "GEO_ANCHOR" && el.Lat != nil && el.Lon != nil {
			anchors = append(anchors, el)
		}
	}
	if len(anchors) < 2 {
		return nil
	}
	a, b := anchors[0], anchors[1]
	lat0, lon0 := *a.Lat, *a.Lon
	kx := math.Cos(lat0*math.Pi/180) * 111320
	geo := func(lat, lon float64) (float64, float64) {
		return (lon - lon0) * kx, (lat0 - lat) * ky
	}
	gaX, gaY := geo(*a.Lat, *a.Lon)
	gbX, gbY := geo(*b.Lat, *b.Lon)
	maX, maY := a.X*40, a.Y*28
	mbX, mbY := b.X*40, b.Y*28
	dgX, dgY := gbX-gaX, gbY-gaY
	dmX, dmY := mbX-maX, mbY-maY
	len2 := dgX*dgX + dgY*dgY
	if math.Sqrt(len2) < minAnchorM || math.Hypot(dmX, dmY) < minAnchorM {
		return nil
	}
	kre := (dmX*dgX + dmY*dgY) / len2
	kim := (dmY*dgX - dmX*dgY) / len2
	return &v1CustomGeo{
		lat0: lat0, lon0: lon0, kx: kx,
		gaX: gaX, gaY: gaY, maX: maX, maY: maY,
		kre: kre, kim: kim, k2: kre*kre + kim*kim,
	}
}

func (g *v1CustomGeo) toMap(lat, lon float64) (float64, float64) {
	gx := (lon - g.lon0) * g.kx
	gy := (g.lat0 - lat) * 110540
	dx, dy := gx-g.gaX, gy-g.gaY
	return (g.maX + g.kre*dx - g.kim*dy) / 40, (g.maY + g.kim*dx + g.kre*dy) / 28
}

func (g *v1CustomGeo) toLatLon(x, y float64) (float64, float64) {
	dx, dy := x*40-g.maX, y*28-g.maY
	gx := g.gaX + (g.kre*dx+g.kim*dy)/g.k2
	gy := g.gaY + (g.kre*dy-g.kim*dx)/g.k2
	return g.lat0 - gy/110540, g.lon0 + gx/g.kx
}

// v1SVOGeoToMap is the inverse of v1SVOToLatLon (src/constants/svo/geo.ts).
func v1SVOGeoToMap(lat, lon float64) (float64, float64) {
	const (
		lat0 = 55.969
		lon0 = 37.415
		k0   = 0.9709077822247146
		k1   = 0.2608451492240822
		c0   = 6191.64639750391
		c1   = -2678.1555098551266
		cx   = 6445.0
		cy   = -3065.0
	)
	gx := (lon - lon0) * math.Cos(lat0*math.Pi/180) * 111320
	gy := (lat0 - lat) * 110540
	mx := k0*gx - k1*gy + c0
	my := k1*gx + k0*gy + c1
	return 50 + (mx-cx)/40, 50 + (my-cy)/28
}
