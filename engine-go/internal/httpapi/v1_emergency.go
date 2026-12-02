package httpapi

// Emergency (ЧС) routes ported from server/integration/api.mjs:907-942:
// GET /api/v1/emergency, POST /api/v1/emergency and
// POST /api/v1/emergency/clear. The engine already owns DECLARE_EMERGENCY /
// CLEAR_EMERGENCY; these handlers only validate the request, execute it and
// project the state in the Node response shape.

import (
	"encoding/json"
	"math"
	"net/http"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

func (d *deps) registerV1Emergency(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/v1/emergency", d.v1EmergencyGet)
	mux.HandleFunc("POST /api/v1/emergency", d.v1EmergencyDeclare)
	mux.HandleFunc("POST /api/v1/emergency/clear", d.v1EmergencyClear)
}

// v1EmergencyView is emergencyView() from server/integration/api.mjs:48-68.
func v1EmergencyView(e *engine.Emergency, clock v1Clock) any {
	if e == nil {
		return nil
	}
	sheltered := 0
	for _, r := range e.Roll {
		if r.State == "SHELTERED" {
			sheltered++
		}
	}
	zone := map[string]any{"kind": e.Zone.Kind}
	if e.Zone.Kind == "CIRCLE" {
		radius := 0.0
		if e.Zone.RadiusM != nil {
			radius = *e.Zone.RadiusM
		}
		zone["x"] = e.Zone.X
		zone["y"] = e.Zone.Y
		zone["radiusM"] = radius
	}
	out := map[string]any{
		"id":         e.ID,
		"kind":       e.Kind,
		"label":      e.Label,
		"zone":       zone,
		"declaredAt": clock.iso(e.DeclaredSimSec),
		"heldCalls":  derefInt(e.HeldTasks),
		"roll": map[string]any{
			"total":     len(e.Roll),
			"sheltered": sheltered,
			"enRoute":   len(e.Roll) - sheltered,
		},
	}
	if e.Reason != "" {
		out["reason"] = e.Reason
	}
	if e.AllShelteredSimSec != nil {
		out["allShelteredAt"] = clock.iso(*e.AllShelteredSimSec)
		out["allShelteredMin"] = v1Round1((*e.AllShelteredSimSec - e.DeclaredSimSec) / 60)
	}
	if e.ClearedSimSec != nil {
		out["clearedAt"] = clock.iso(*e.ClearedSimSec)
		out["durationMin"] = v1Round1((*e.ClearedSimSec - e.DeclaredSimSec) / 60)
	}
	people := make([]map[string]any, 0, len(e.Roll))
	for _, r := range e.Roll {
		p := map[string]any{
			"workerId": r.WorkerID,
			"name":     r.WorkerName,
			"shelter":  r.ShelterLabel,
			"state":    r.State,
			"phone":    r.Phone,
		}
		if r.AckSimSec != nil {
			p["ackAt"] = clock.iso(*r.AckSimSec)
		}
		if r.ShelteredSimSec != nil {
			p["shelteredAt"] = clock.iso(*r.ShelteredSimSec)
		}
		people = append(people, p)
	}
	out["people"] = people
	return out
}

// GET /api/v1/emergency — active declaration plus the completed history.
func (d *deps) v1EmergencyGet(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "read") {
		return
	}
	st := room.Host.State()
	clock := v1NewClock(st, d.Now().UnixMilli())
	history := make([]any, 0, len(st.EmergencyLog))
	for i := range st.EmergencyLog {
		history = append(history, v1EmergencyView(&st.EmergencyLog[i], clock))
	}
	d.v1JSON(w, http.StatusOK, map[string]any{
		"active":  v1EmergencyView(st.Emergency, clock),
		"history": history,
	})
}

// POST /api/v1/emergency — declare AIR/FIRE/BOMB/STORM over a zone.
func (d *deps) v1EmergencyDeclare(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "emergency:write") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		body, ok := d.v1ReadBody(w, r)
		if !ok {
			return 0, nil, false
		}
		kind := v1Str(body["kind"])
		if kind != "AIR" && kind != "FIRE" && kind != "BOMB" && kind != "STORM" {
			d.v1Error(w, r, http.StatusBadRequest, "bad_emergency", "kind: AIR, FIRE, BOMB или STORM")
			return 0, nil, false
		}
		zone, status, code := d.v1EmergencyZone(body["zone"], room.Host.State())
		if code != "" {
			d.v1Error(w, r, status, code, nil)
			return 0, nil, false
		}
		cmd := map[string]any{"type": string(engine.CmdDeclareEmergency), "kind": kind, "zone": zone}
		if reason := v1CleanText(v1Str(body["reason"]), 200); reason != "" {
			cmd["reason"] = reason
		}
		raw, _ := json.Marshal(cmd)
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
		st := room.Host.State()
		return http.StatusCreated, v1EmergencyView(st.Emergency, v1NewClock(st, d.Now().UnixMilli())), true
	})
}

// POST /api/v1/emergency/clear — all-clear, returns the completed declaration.
func (d *deps) v1EmergencyClear(w http.ResponseWriter, r *http.Request) {
	room, claims, ok := d.v1Room(w, r, true)
	if !ok {
		return
	}
	if !d.v1RequireScope(w, r, claims, "emergency:write") {
		return
	}
	d.v1Idempotent(w, r, claims, func() (int, any, bool) {
		raw, _ := json.Marshal(map[string]any{"type": string(engine.CmdClearEmergency)})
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
		st := room.Host.State()
		if len(st.EmergencyLog) == 0 {
			return http.StatusOK, nil, true
		}
		return http.StatusOK, v1EmergencyView(&st.EmergencyLog[len(st.EmergencyLog)-1], v1NewClock(st, d.Now().UnixMilli())), true
	})
}

// v1EmergencyZone parses body.zone exactly like api.mjs:917-926. A string
// selects a named zone; an object becomes a CIRCLE after projecting lat/lon to
// map coordinates or accepting x/y directly.
func (d *deps) v1EmergencyZone(raw any, st engine.State) (map[string]any, int, string) {
	if raw == nil {
		return map[string]any{"kind": "ALL"}, 0, ""
	}
	switch z := raw.(type) {
	case string:
		if z == "ALL" || z == "NORTH" || z == "SOUTH" {
			return map[string]any{"kind": z}, 0, ""
		}
		return nil, http.StatusBadRequest, "bad_emergency"
	case map[string]any:
		radius := 0.0
		if v, ok := z["radiusM"].(float64); ok && !math.IsNaN(v) && !math.IsInf(v, 0) {
			radius = v
		}
		var x, y float64
		havePoint := false
		if lat, ok := z["lat"].(float64); ok {
			if lon, ok := z["lon"].(float64); ok && isFinite(lat) && isFinite(lon) {
				px, py, found := v1WorkersGeoToMap(st, lat, lon)
				if !found {
					return nil, http.StatusBadRequest, "no_georeference"
				}
				x, y, havePoint = px, py, true
			}
		}
		if !havePoint {
			if px, ok := z["x"].(float64); ok {
				if py, ok := z["y"].(float64); ok && isFinite(px) && isFinite(py) {
					x, y, havePoint = px, py, true
				}
			}
		}
		if !havePoint {
			return nil, http.StatusBadRequest, "bad_emergency"
		}
		return map[string]any{"kind": "CIRCLE", "x": x, "y": y, "radiusM": radius}, 0, ""
	default:
		return nil, http.StatusBadRequest, "bad_emergency"
	}
}

func isFinite(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }
