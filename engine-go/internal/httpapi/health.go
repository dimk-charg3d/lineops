package httpapi

import (
	"math"
	"net/http"
	"strings"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
)

// healthCounts is rooms.health() from server/rooms.mjs:220-224: engineers are
// unique worker IDs across open shifts, desks are every connected desk client.
func (d *deps) healthCounts() (engineers, desks int) {
	for _, code := range d.Rooms.ListOpenCodes() {
		room, ok := d.Rooms.Get(code)
		if !ok {
			continue
		}
		seen := map[string]struct{}{}
		for _, client := range room.Host.ClientsInfo() {
			switch client["role"] {
			case hub.RoleEngineer:
				id, _ := client["workerId"].(string)
				if id == "" {
					id, _ = client["login"].(string)
				}
				seen[id] = struct{}{}
			case hub.RoleDispatcher, hub.RoleShiftLead:
				desks++
			}
		}
		engineers += len(seen)
	}
	return engineers, desks
}

// healthz is Node's plain liveness probe (server/app.mjs:924).
func (d *deps) healthz(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte("ok\n"))
}

// shiftHealth is host.health().shift from server/host.mjs:848-855.
func shiftHealth(state engine.State) map[string]any {
	active := 0
	for _, task := range state.Tasks {
		if task.Status != "COMPLETED" {
			active++
		}
	}
	return map[string]any{
		"simClockSec": math.Round(state.SimClockSec),
		"workers":     len(state.Workers),
		"activeCalls": active,
	}
}

func (d *deps) health(w http.ResponseWriter, r *http.Request) {
	claims, err := auth.ParseAccessToken(tokenFromRequest(r), d.Secret)
	if err != nil {
		claims = auth.Claims{}
	}
	engineers, desks := d.healthCounts()
	var builtAt any
	if d.Runtime.BuiltAt != "" {
		builtAt = d.Runtime.BuiltAt
	}
	body := map[string]any{
		"ok":           true,
		"openStand":    d.Runtime.OpenStand,
		"registration": d.Runtime.Registration,
		"version":      d.Runtime.Version,
		"builtAt":      builtAt,
		"rooms":        len(d.Rooms.ListOpenCodes()),
		"maxRooms":     d.Runtime.MaxRooms,
		"engineers":    engineers,
		"desks":        desks,
		"uptimeSec":    int64(math.Round(d.metrics.uptime().Seconds())),
	}
	// Room details need a token for that room, of any role (Node uses bearer
	// directly, server/app.mjs:930-935).
	asked := strings.ToUpper(r.URL.Query().Get("room"))
	if asked != "" && asked == claims.Room {
		if room, ok := d.Rooms.Get(claims.Room); ok {
			body["room"] = room.Code
			body["shift"] = shiftHealth(room.Host.State())
		}
	}
	writeJSON(w, r, http.StatusOK, body)
}
