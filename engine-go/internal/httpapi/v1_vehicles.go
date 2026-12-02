package httpapi

// Vehicles, anomalies, alerts and the event feed, ported from
// server/integration/api.mjs:1862-1928. The vehicle roster mirrors
// src/services/vehicleRoster.ts and the anomaly list is the same
// buildShiftAnomalies() data the shift view already exposes through
// v1ShiftAnomalies (v1_helpers.go); this file only shapes it for the API.

import (
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strconv"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

func (d *deps) registerV1Vehicles(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/vehicles", d.v1VehiclesList)
	mux.HandleFunc("GET /api/v1/vehicles/availability", d.v1VehiclesAvailability)
	mux.HandleFunc("GET /api/v1/vehicles/{callsign}", d.v1VehicleByCallsign)
	mux.HandleFunc("GET /api/v1/anomalies", d.v1Anomalies)
	mux.HandleFunc("GET /api/v1/alerts", d.v1Alerts)
	mux.HandleFunc("GET /api/v1/events", d.v1EventsFeed)
}

// ── машины ─────────────────────────────────────────────────────────────────

// PREFIX from src/services/vehicleRoster.ts:9-12.
var v1VehiclePrefixes = map[string]string{
	"FUEL_TRUCK": "ТЗ", "OIL_TRUCK": "МЗ", "LIFT": "АВ",
	"AVIONICS_TEST_SET": "КПА", "BORESCOPE_CART": "БР", "GPU": "АПА",
	"NITROGEN_CART": "АЗ", "HYDRAULIC_CART": "ГУ", "OXYGEN_CART": "КС",
	"WHEEL_CHANGE_TRUCK": "МК", "AIR_START_UNIT": "УВЗ",
}

const v1ServiceVehicleLabel = "Служебная машина"

var v1OwnVehicleIDRe = regexp.MustCompile(`(?i)([ab])(\d?)-(\d+)$`)

func v1VehicleCallsign(kind string, parkingIndex, no int) string {
	prefix := "С"
	if kind != "" {
		if p, ok := v1VehiclePrefixes[kind]; ok {
			prefix = p
		}
	}
	return prefix + "-" + strconv.Itoa(parkingIndex+1) + strconv.Itoa(no)
}

// v1OwnVehicleCallsign is ownCallsign() from vehicleRoster.ts:44-52.
func v1OwnVehicleCallsign(id string) string {
	if m := v1OwnVehicleIDRe.FindStringSubmatch(id); m != nil {
		mid := m[2]
		if mid == "" {
			mid = "1"
		}
		if m[1] == "a" || m[1] == "A" {
			mid = "3"
		}
		return "М-" + mid + m[3]
	}
	var h uint32
	for _, r := range id {
		h = h*31 + uint32(r)
	}
	return "М-" + strconv.FormatUint(uint64(h%1000), 10)
}

type v1VehicleRow struct {
	Callsign     string
	Kind         string
	Label        string
	ParkingID    string
	ParkingLabel string
	X            float64
	Y            float64
	HolderID     string
	Own          bool
}

// v1VehicleRoster is buildVehicleRoster() from src/services/vehicleRoster.ts:
// parking slots first (service class, then every kind class), then the cars
// individually assigned to workers.
func v1VehicleRoster(st engine.State) []v1VehicleRow {
	rows := make([]v1VehicleRow, 0)
	workers := st.Workers
	for i, p := range st.VehiclePool {
		type slotClass struct {
			kind     string
			capacity float64
		}
		classes := make([]slotClass, 0, 1+len(p.KindsCapacity))
		classes = append(classes, slotClass{capacity: p.Capacity})
		// Object.entries() keeps insertion order in Node; Go maps do not, so
		// sort the kinds to keep callsign order deterministic.
		kinds := make([]string, 0, len(p.KindsCapacity))
		for k := range p.KindsCapacity {
			kinds = append(kinds, k)
		}
		sort.Strings(kinds)
		for _, k := range kinds {
			classes = append(classes, slotClass{kind: k, capacity: p.KindsCapacity[k]})
		}
		for _, c := range classes {
			capacity := int(math.Round(c.capacity))
			for no := 1; no <= capacity; no++ {
				holderID := ""
				for _, w := range workers {
					if w.BorrowedVehicleFrom != p.ID || w.BorrowedVehicleKind != c.kind {
						continue
					}
					borrowed := 1
					if w.BorrowedVehicleNo != nil {
						borrowed = *w.BorrowedVehicleNo
					}
					if borrowed == no {
						holderID = w.ID
						break
					}
				}
				label := v1ServiceVehicleLabel
				if c.kind != "" {
					if l, ok := v1VehicleKindLabels[c.kind]; ok {
						label = l
					} else {
						label = c.kind
					}
				}
				rows = append(rows, v1VehicleRow{
					Callsign: v1VehicleCallsign(c.kind, i, no), Kind: c.kind, Label: label,
					ParkingID: p.ID, ParkingLabel: p.Label, X: p.X, Y: p.Y, HolderID: holderID,
				})
			}
		}
	}
	for _, w := range workers {
		if w.Vehicle == "APRON_VEHICLE" && w.BorrowedVehicleFrom == "" {
			rows = append(rows, v1VehicleRow{
				Callsign: v1OwnVehicleCallsign(w.ID), Label: "Закреплённая машина",
				HolderID: w.ID, Own: true,
			})
		}
	}
	return rows
}

func (d *deps) v1VehicleView(st engine.State, row v1VehicleRow) map[string]any {
	typ := row.Kind
	if typ == "" {
		if row.Own {
			typ = "ASSIGNED"
		} else {
			typ = "SERVICE"
		}
	}
	out := map[string]any{
		"callsign": row.Callsign, "type": typ, "label": row.Label, "state": "FREE",
	}
	if row.ParkingID != "" {
		out["parking"] = map[string]any{"id": row.ParkingID, "label": row.ParkingLabel}
	}
	if row.HolderID == "" {
		if geo := v1MapToGeo(st, row.X, row.Y); geo != nil {
			for k, v := range geo {
				out[k] = v
			}
		}
		return out
	}
	worker, found := v1WorkerByID(st, row.HolderID)
	if !found {
		if geo := v1MapToGeo(st, row.X, row.Y); geo != nil {
			for k, v := range geo {
				out[k] = v
			}
		}
		return out
	}
	out["state"] = "IN_USE"
	holder := map[string]any{"workerId": worker.ID, "name": worker.FullName, "callId": nil}
	if holder["name"] == "" {
		holder["name"] = worker.Name
	}
	if worker.EmployeeNumber != "" {
		holder["employeeNumber"] = worker.EmployeeNumber
	}
	if worker.CurrentTaskID != "" {
		holder["callId"] = worker.CurrentTaskID
	}
	out["holder"] = holder
	if geo := v1MapToGeo(st, worker.X, worker.Y); geo != nil {
		for k, v := range geo {
			out[k] = v
		}
	}
	return out
}

func v1VehiclesPage(items []map[string]any, offset, limit int) map[string]any {
	total := len(items)
	if offset > total {
		offset = total
	}
	end := offset + limit
	if end > total {
		end = total
	}
	var next any
	if end < total {
		next = strconv.Itoa(end)
	}
	return map[string]any{"items": items[offset:end], "total": total, "nextCursor": next}
}

// GET /api/v1/vehicles — the shift vehicle roster with filters and paging.
func (d *deps) v1VehiclesList(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	st := room.Host.State()
	q := r.URL.Query()
	typ, state, parking := q.Get("type"), q.Get("state"), q.Get("parking")
	items := make([]map[string]any, 0, len(st.VehiclePool))
	for _, row := range v1VehicleRoster(st) {
		view := d.v1VehicleView(st, row)
		if typ != "" && view["type"] != typ {
			continue
		}
		if state != "" && view["state"] != state {
			continue
		}
		if parking != "" {
			pm, _ := view["parking"].(map[string]any)
			if pm == nil || pm["id"] != parking {
				continue
			}
		}
		items = append(items, view)
	}
	limit, ok := d.v1QueryInt(w, r, "limit", 200, 1, 1000)
	if !ok {
		return
	}
	offset, ok := d.v1QueryInt(w, r, "cursor", 0, 0, math.MaxInt32)
	if !ok {
		return
	}
	d.v1JSON(w, http.StatusOK, v1VehiclesPage(items, offset, limit))
}

// GET /api/v1/vehicles/availability — free/total per vehicle type.
func (d *deps) v1VehiclesAvailability(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	st := room.Host.State()
	rows := make([]map[string]any, 0)
	index := map[string]int{}
	for _, row := range v1VehicleRoster(st) {
		view := d.v1VehicleView(st, row)
		typ, _ := view["type"].(string)
		i, seen := index[typ]
		if !seen {
			rows = append(rows, map[string]any{
				"type": typ, "label": view["label"], "free": 0, "total": 0,
			})
			i = len(rows) - 1
			index[typ] = i
		}
		rows[i]["total"] = rows[i]["total"].(int) + 1
		if view["state"] == "FREE" {
			rows[i]["free"] = rows[i]["free"].(int) + 1
		}
	}
	d.v1JSON(w, http.StatusOK, map[string]any{"items": rows, "total": len(rows), "nextCursor": nil})
}

// v1VehicleNotFound writes Node's unknown_vehicle envelope. The code is not in
// the shared error map, so the message is supplied here.
func (d *deps) v1VehicleNotFound(w http.ResponseWriter, r *http.Request) {
	d.v1JSON(w, http.StatusNotFound, map[string]any{
		"error":     "unknown_vehicle",
		"message":   "Такой машины нет в смене",
		"requestId": requestID(r),
	})
}

// GET /api/v1/vehicles/{callsign} — one roster car by callsign.
func (d *deps) v1VehicleByCallsign(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	st := room.Host.State()
	callsign := r.PathValue("callsign")
	for _, row := range v1VehicleRoster(st) {
		if row.Callsign == callsign {
			d.v1JSON(w, http.StatusOK, d.v1VehicleView(st, row))
			return
		}
	}
	d.v1VehicleNotFound(w, r)
}

// ── аномалии ───────────────────────────────────────────────────────────────

// v1AnomalyViews shapes v1ShiftAnomalies for the API (anomalyViews() in
// api.mjs:578-592). The feed has no Go equivalent, so `since` is the request
// time, which is also Node's fallback for an anomaly the feed has not seen yet.
func (d *deps) v1AnomalyViews(code string, st engine.State) []map[string]any {
	anomalies := d.v1ShiftAnomalies(code, st)
	since := v1ISO(d.Now().UnixMilli())
	items := make([]map[string]any, 0, len(anomalies))
	for _, a := range anomalies {
		var call *engine.OtoTask
		if a.TaskID != "" {
			call = v1FindTask(st, a.TaskID)
		}
		worker, hasWorker := engine.Worker{}, false
		if a.WorkerID != "" {
			worker, hasWorker = v1WorkerByID(st, a.WorkerID)
		}
		severity := "amber"
		if a.Tone == "danger" {
			severity = "red"
		}
		view := map[string]any{
			"id": a.ID, "kind": a.Kind, "severity": severity,
			"title": a.Title, "message": a.Detail, "action": a.Action, "since": since,
		}
		if a.TaskID != "" {
			view["callId"] = a.TaskID
		}
		if call != nil && call.ExternalRef != "" {
			view["externalRef"] = call.ExternalRef
		}
		if call != nil {
			view["stand"] = shortStandLabel(call.StandLabel)
		}
		if a.WorkerID != "" {
			view["workerId"] = a.WorkerID
		}
		if hasWorker && worker.EmployeeNumber != "" {
			view["employeeNumber"] = worker.EmployeeNumber
		}
		items = append(items, view)
	}
	return items
}

// GET /api/v1/anomalies — the live anomaly list with filters and paging.
func (d *deps) v1Anomalies(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	q := r.URL.Query()
	kind, severity, callID := q.Get("kind"), q.Get("severity"), q.Get("callId")
	if kind != "" && !v1Contains(v1AnomalyKinds, kind) {
		d.v1Error(w, r, http.StatusBadRequest, "bad_query", "kind")
		return
	}
	worker := ""
	if q.Get("worker") != "" {
		worker = v1WorkerIDOf(room.Host.State(), q.Get("worker"))
		if worker == "" {
			worker = "-"
		}
	}
	items := make([]map[string]any, 0)
	for _, view := range d.v1AnomalyViews(room.Code, room.Host.State()) {
		if kind != "" && view["kind"] != kind {
			continue
		}
		if severity != "" && view["severity"] != severity {
			continue
		}
		if callID != "" && view["callId"] != callID {
			continue
		}
		if worker != "" && view["workerId"] != worker {
			continue
		}
		items = append(items, view)
	}
	limit, ok := d.v1QueryInt(w, r, "limit", 200, 1, 1000)
	if !ok {
		return
	}
	offset, ok := d.v1QueryInt(w, r, "cursor", 0, 0, math.MaxInt32)
	if !ok {
		return
	}
	d.v1JSON(w, http.StatusOK, v1VehiclesPage(items, offset, limit))
}

// ── предупреждения ─────────────────────────────────────────────────────────

func v1AlertRound1(v *float64) float64 {
	if v == nil {
		return 0
	}
	return v1Round1(*v)
}

// v1AlertDeadlineAt is clockOf().inMin() from api.mjs:87.
func v1AlertDeadlineAt(st engine.State, nowMs int64, minutes float64) string {
	rate := st.SimSpeed
	if rate <= 0 {
		rate = 1
	}
	return v1ISO(nowMs + int64(minutes*60000/rate))
}

// v1AlertViews ports the /alerts body from api.mjs:1895-1917: emergency,
// SLA risks, then part delivery problems.
func (d *deps) v1AlertViews(st engine.State) []map[string]any {
	nowMs := d.Now().UnixMilli()
	clock := v1NewClock(st, nowMs)
	items := make([]map[string]any, 0)

	if e := st.Emergency; e != nil {
		sheltered := 0
		for _, r := range e.Roll {
			if r.State == "SHELTERED" {
				sheltered++
			}
		}
		reason := ""
		if e.Reason != "" {
			reason = " (" + e.Reason + ")"
		}
		items = append(items, map[string]any{
			"kind": "EMERGENCY", "severity": "red", "emergencyId": e.ID,
			"declaredAt": clock.iso(e.DeclaredSimSec),
			"message": fmt.Sprintf("ЧС: %s%s. В укрытии %d из %d, вызовов на паузе %d",
				e.Label, reason, sheltered, len(e.Roll), derefInt(e.HeldTasks)),
		})
	}

	for _, risk := range v1SlaRisks(st) {
		t := v1FindTask(st, risk.TaskID)
		breached := risk.SlaLeft < 0
		late := risk.Late > 0
		stand := ""
		externalRef := ""
		priority := risk.Priority
		if t != nil {
			stand = shortStandLabel(t.StandLabel)
			externalRef = t.ExternalRef
			priority = t.Priority
		}
		kindName := "SLA_NO_CREW"
		severity := "amber"
		message := fmt.Sprintf("Нет свободного инженера, стоянка %s, осталось %v мин", stand, v1Round1(risk.SlaLeft))
		switch {
		case breached:
			kindName, severity = "SLA_BREACHED", "red"
			message = "Норматив нарушен, стоянка " + stand
		case late:
			kindName, severity = "SLA_RISK", "red"
			message = fmt.Sprintf("Инженер не успевает на %v мин, стоянка %s", v1Round1(risk.Late), stand)
		}
		view := map[string]any{
			"kind": kindName, "severity": severity, "callId": risk.TaskID,
			"stand": stand, "priority": priority,
			"deadlineAt": v1AlertDeadlineAt(st, nowMs, risk.SlaLeft),
			"leftMin":    v1Round1(risk.SlaLeft), "etaLeftMin": v1AlertRound1(risk.EtaLeft),
			"lateMin": v1Round1(risk.Late), "message": message,
		}
		if externalRef != "" {
			view["externalRef"] = externalRef
		}
		items = append(items, view)
	}

	for _, t := range st.Tasks {
		p := t.PartPlan
		if p == nil || p.Delivered || (p.Mode != "ORDER" && p.Mode != "QUEUED") {
			continue
		}
		kindName, severity := "PART_WAITS_SHUTTLE", "amber"
		if p.Mode == "ORDER" {
			kindName = "PART_NOT_IN_STOCK"
		}
		if t.Priority == "AOG" {
			severity = "red"
		}
		view := map[string]any{
			"kind": kindName, "severity": severity, "callId": t.ID,
			"stand": shortStandLabel(t.StandLabel), "priority": t.Priority,
			"part": p.PartName, "etaMin": p.PartEtaMin, "message": p.Explanation,
		}
		if t.ExternalRef != "" {
			view["externalRef"] = t.ExternalRef
		}
		items = append(items, view)
	}
	return items
}

// GET /api/v1/alerts — everything that needs attention right now.
func (d *deps) v1Alerts(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	items := d.v1AlertViews(room.Host.State())
	d.v1JSON(w, http.StatusOK, map[string]any{"items": items, "total": len(items), "nextCursor": nil})
}

// ── лента событий ──────────────────────────────────────────────────────────

// v1EventWindow is how many recent journal rows the feed looks at. Node keeps
// 2000 state-diff events in memory; the Go server has no state-diff feed yet, so
// the room journal is the source and store.ListEvents clamps to 1000 rows.
const v1EventWindow = 1000

// GET /api/v1/events — the room event journal with Node's feed cursor
// semantics: cursor/after, limit, nextCursor, and resync when the cursor fell
// behind the retained window.
func (d *deps) v1EventsFeed(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	afterName := "cursor"
	if r.URL.Query().Get("cursor") == "" && r.URL.Query().Get("after") != "" {
		afterName = "after"
	}
	after, ok := d.v1QueryInt(w, r, afterName, 0, 0, math.MaxInt32)
	if !ok {
		return
	}
	limit, ok := d.v1QueryInt(w, r, "limit", 100, 1, 500)
	if !ok {
		return
	}
	// Long polling is not implemented in the Go server; the parameter is
	// accepted and validated so clients do not have to special-case it.
	if _, ok := d.v1QueryInt(w, r, "wait", 0, 0, 30); !ok {
		return
	}

	events := make([]map[string]any, 0)
	nextCursor := strconv.FormatInt(int64(after), 10)
	resync := false
	if d.Store != nil {
		recent, err := d.Store.ListEvents(room.Code, v1EventWindow)
		if err != nil {
			d.v1Error(w, r, http.StatusInternalServerError, "internal", nil)
			return
		}
		// The store returns newest-first; the feed is oldest-first.
		all := make([]map[string]any, 0, len(recent))
		oldestID := int64(0)
		for i := len(recent) - 1; i >= 0; i-- {
			ev := recent[i]
			if oldestID == 0 {
				oldestID = ev.ID
			}
			var data any
			if len(ev.Data) > 0 {
				_ = json.Unmarshal(ev.Data, &data)
			}
			all = append(all, map[string]any{
				"id": ev.ID, "type": ev.Type, "at": v1ISO(ev.TS), "data": data,
			})
		}
		// Node lost(): the cursor is older than what the feed still retains.
		if after > 0 {
			if len(all) == 0 {
				resync = true
			} else if len(recent) >= v1EventWindow {
				resync = int64(after) < oldestID-1
			}
		}
		for _, ev := range all {
			id, _ := ev["id"].(int64)
			if id <= int64(after) {
				continue
			}
			if len(events) >= limit {
				break
			}
			events = append(events, ev)
			nextCursor = strconv.FormatInt(id, 10)
		}
	}
	body := map[string]any{"items": events, "nextCursor": nextCursor}
	if resync {
		body["resync"] = true
	}
	d.v1JSON(w, http.StatusOK, body)
}
