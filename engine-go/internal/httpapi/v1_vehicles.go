package httpapi

// Vehicles, anomalies, alerts and the event feed, ported from
// server/integration/api.mjs:1862-1928. The vehicle roster mirrors
// src/services/vehicleRoster.ts and the anomaly list is the same
// buildShiftAnomalies() data the shift view already exposes through
// v1ShiftAnomalies (v1_helpers.go); this file only shapes it for the API.

import (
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

var v1DefaultParkingKindsOrder = map[string][]string{
	"PARKING_1": {"LIFT", "AVIONICS_TEST_SET", "BORESCOPE_CART", "OIL_TRUCK", "GPU", "NITROGEN_CART", "HYDRAULIC_CART", "WHEEL_CHANGE_TRUCK"},
	"PARKING_2": {"LIFT", "AVIONICS_TEST_SET", "FUEL_TRUCK", "OIL_TRUCK", "BORESCOPE_CART", "GPU", "NITROGEN_CART", "OXYGEN_CART", "AIR_START_UNIT"},
}

var v1VehicleKindOrder = map[string]int{}

func init() {
	order := []string{
		"LIFT", "AVIONICS_TEST_SET", "FUEL_TRUCK", "OIL_TRUCK", "BORESCOPE_CART",
		"GPU", "NITROGEN_CART", "HYDRAULIC_CART", "OXYGEN_CART", "WHEEL_CHANGE_TRUCK", "AIR_START_UNIT",
	}
	for i, kind := range order {
		v1VehicleKindOrder[kind] = i
	}
}

func v1VehicleKindsOrdered(parkingID string, kinds map[string]float64) []string {
	if len(kinds) == 0 {
		return nil
	}
	if canonical, ok := v1DefaultParkingKindsOrder[parkingID]; ok && len(canonical) == len(kinds) {
		match := true
		for _, k := range canonical {
			if _, ok := kinds[k]; !ok {
				match = false
				break
			}
		}
		if match {
			return canonical
		}
	}
	out := make([]string, 0, len(kinds))
	for k := range kinds {
		out = append(out, k)
	}
	sort.SliceStable(out, func(i, j int) bool {
		oi, oki := v1VehicleKindOrder[out[i]]
		oj, okj := v1VehicleKindOrder[out[j]]
		if oki && okj && oi != oj {
			return oi < oj
		}
		return out[i] < out[j]
	})
	return out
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
		// Node's Object.entries() keeps the insertion order of the snapshot.
		// Go maps do not preserve it; use the exact default GSE order for the
		// built-in parkings and a stable kind order otherwise.
		kinds := v1VehicleKindsOrdered(p.ID, p.KindsCapacity)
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
	feed := d.eventFeed(code)
	now := v1ISO(d.Now().UnixMilli())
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
		since := now
		if at, seen := feed.AnomalySince(a.ID); seen {
			since = v1ISO(at)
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

// v1AlertNullableRound1 is round1() from api.mjs: null stays null.
func v1AlertNullableRound1(v *float64) any {
	if v == nil {
		return nil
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
			"leftMin":    v1Round1(risk.SlaLeft), "etaLeftMin": v1AlertNullableRound1(risk.EtaLeft),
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

// GET /api/v1/events — Node's state-diff event feed (server/integration/feed.mjs)
// with cursor/after, limit, nextCursor, resync and long polling.
func (d *deps) v1EventsFeed(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	after, ok := d.v1FeedCursor(w, r)
	if !ok {
		return
	}
	limit, ok := d.v1QueryInt(w, r, "limit", 100, 1, 500)
	if !ok {
		return
	}
	wait, ok := d.v1QueryInt(w, r, "wait", 0, 0, 30)
	if !ok {
		return
	}

	feed := d.eventFeed(room.Code)
	lost := feed.Lost(after)
	var events []v1FeedEvent
	if lost || wait == 0 {
		events = feed.Since(after, limit)
	} else {
		events = d.waitV1FeedEvents(r, feed, after, limit, wait)
	}
	nextCursor := after
	if len(events) > 0 {
		nextCursor = events[len(events)-1].ID
	}
	if events == nil {
		events = []v1FeedEvent{}
	}
	body := map[string]any{
		"items": events, "nextCursor": strconv.FormatInt(nextCursor, 10),
	}
	if lost {
		body["resync"] = true
	}
	d.v1JSON(w, http.StatusOK, body)
}
