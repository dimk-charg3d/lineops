package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
)

// v1VehiclesTestRoom builds a paused SVO shift with a vehicle pool, a borrowed
// lift, an individually assigned car, a long queued call and a call waiting for
// an ordered part.
func v1VehiclesTestRoom(t *testing.T, d Deps, code string) (*hub.Room, string) {
	t.Helper()
	state := map[string]any{
		"airfieldMode": "SVO", "simClockSec": 1000, "simSpeed": 1, "isPaused": true,
		"weatherMode": "CLEAR", "dayPart": "DAY",
		"workers": []any{
			map[string]any{
				"id": "w-b1", "name": "Иван", "categoryCode": "B1", "status": "FREE_STATIONARY",
				"x": 10, "y": 10, "vehicle": "WALK", "employeeNumber": "AT-1001",
			},
			map[string]any{
				"id": "w-lift", "name": "Лев", "fullName": "Лев Толстой", "categoryCode": "B1",
				"status": "IN_TRANSIT", "x": 20, "y": 20, "vehicle": "APRON_VEHICLE",
				"borrowedVehicleFrom": "PARK_APRON", "borrowedVehicleKind": "LIFT",
				"borrowedVehicleNo": 1, "currentTaskId": "T2", "employeeNumber": "AT-1002",
			},
			map[string]any{
				"id": "w-b2", "name": "Борис", "categoryCode": "B2", "status": "FREE_STATIONARY",
				"x": 30, "y": 30, "vehicle": "APRON_VEHICLE", "employeeNumber": "AT-1003",
			},
		},
		"vehiclePool": []any{
			map[string]any{
				"id": "PARK_APRON", "label": "Автопарк", "x": 10, "y": 10,
				"available": 1, "capacity": 1,
				"kinds": map[string]any{"LIFT": 1}, "kindsCapacity": map[string]any{"LIFT": 2},
			},
			map[string]any{
				"id": "PARK_NORTH", "label": "Автопарк-2", "x": 40, "y": 40,
				"available": 1, "capacity": 1,
			},
		},
		"tasks": []any{
			map[string]any{
				"id": "T1", "standId": "A1", "standLabel": "Стоянка A1",
				"aircraftType": "Airbus A320-200", "categoryCode": "B1", "categoryLabel": "ATA 29",
				"status": "QUEUED", "priority": "URGENT", "createdAtSimSec": 0,
				"elapsedQueueSec": 120, "slaLimitMinutes": 15, "crew": []any{}, "arrivedCount": 0,
			},
			map[string]any{
				"id": "T2", "standId": "A2", "standLabel": "Стоянка A2",
				"aircraftType": "Airbus A320-200", "categoryCode": "B1", "categoryLabel": "ATA 29",
				"status": "WORKING", "priority": "AOG", "createdAtSimSec": 900,
				"slaLimitMinutes": 15, "arrivedCount": 1,
				"crew": []any{map[string]any{
					"workerId": "w-lift", "workerName": "Лев", "categoryCode": "B1", "etaMinutes": 1,
				}},
				"partPlan": map[string]any{
					"mode": "ORDER", "partName": "Насос", "partEtaMin": 60,
					"delivered": false, "explanation": "Нет на складах ЗИП",
				},
			},
		},
		"customElements": []any{}, "customConnections": []any{},
		"regulation": map[string]any{
			"slaMinutes": 15, "slaWarnMin": 5, "replySec": 60,
			"anomalyQueueMin": 1, "anomalyReplySec": 60,
			"anomalyRouteStallSec": 30, "anomalyGpsLostSec": 30,
		},
	}
	raw, err := json.Marshal(map[string]any{"v": 1, "state": state})
	if err != nil {
		t.Fatal(err)
	}
	room, err := d.Rooms.Create(code, raw, d.Store)
	if err != nil {
		t.Fatalf("create room %s: %v", code, err)
	}
	t.Cleanup(func() { d.Rooms.Close(code) })
	token, err := auth.IssueJWT(auth.Claims{
		Login: "veh-lead", Role: hub.RoleShiftLead, Room: code, SID: code + "-sid", Typ: "access",
	}, d.Secret, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return room, token
}

func v1VehItems(t *testing.T, body map[string]any) []any {
	t.Helper()
	items, ok := body["items"].([]any)
	if !ok {
		t.Fatalf("items = %v (%T), want array: %v", body["items"], body["items"], body)
	}
	return items
}

func v1VehTotal(t *testing.T, body map[string]any) int {
	t.Helper()
	n, ok := body["total"].(float64)
	if !ok {
		t.Fatalf("total = %v, want number: %v", body["total"], body)
	}
	return int(n)
}

func v1VehFindByKey(t *testing.T, items []any, key, want string) map[string]any {
	t.Helper()
	for _, raw := range items {
		item, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		if item[key] == want {
			return item
		}
	}
	t.Fatalf("no item with %s=%q in %v", key, want, items)
	return nil
}

func v1VehHasKeyValue(items []any, key, want string) bool {
	for _, raw := range items {
		if item, ok := raw.(map[string]any); ok && item[key] == want {
			return true
		}
	}
	return false
}

func v1VehMap(t *testing.T, raw any) map[string]any {
	t.Helper()
	item, ok := raw.(map[string]any)
	if !ok {
		t.Fatalf("item = %v (%T), want object", raw, raw)
	}
	return item
}

func TestV1VehiclesAndEvents(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 100
	d.Snapshot = []byte(DefaultSnapshot)
	h := NewRouter(d)
	room, token := v1VehiclesTestRoom(t, d, "VH12")

	// Read key for the scope checks, plus a key without "read".
	readSum := sha256.Sum256([]byte("vehsecret"))
	noReadSum := sha256.Sum256([]byte("vehnone"))
	keys, _ := json.Marshal([]map[string]any{
		{"id": "kveh", "name": "veh-read", "room": room.Code, "hash": hex.EncodeToString(readSum[:]), "scopes": []string{"read"}},
		{"id": "knone", "name": "veh-none", "room": room.Code, "hash": hex.EncodeToString(noReadSum[:]), "scopes": []string{"calls:write"}},
	})
	if err := d.Store.SetMeta("integration_keys", string(keys)); err != nil {
		t.Fatal(err)
	}
	noReadKey := "lops_knone.vehnone"

	t.Run("scope failures", func(t *testing.T) {
		for _, path := range []string{
			"/api/v1/vehicles", "/api/v1/vehicles/availability", "/api/v1/vehicles/AB-12",
			"/api/v1/anomalies", "/api/v1/alerts", "/api/v1/events",
		} {
			rec := v1Req(t, h, http.MethodGet, path, "", nil, nil)
			if rec.Code != http.StatusUnauthorized {
				t.Fatalf("anonymous %s = %d, want 401: %s", path, rec.Code, rec.Body.String())
			}
			if body := v1Body(t, rec); body["error"] != "unauthorized" {
				t.Fatalf("anonymous %s error = %v", path, body["error"])
			}
		}
		engineerToken, err := auth.IssueJWT(auth.Claims{
			Login: "eng", Role: hub.RoleEngineer, Room: room.Code, SID: "eng-sid", Typ: "access",
		}, d.Secret, time.Hour)
		if err != nil {
			t.Fatal(err)
		}
		rec := v1Req(t, h, http.MethodGet, "/api/v1/vehicles", engineerToken, nil, nil)
		v1WantError(t, rec, http.StatusForbidden, "dispatcher_only")

		rec = v1Req(t, h, http.MethodGet, "/api/v1/vehicles", noReadKey, nil, nil)
		v1WantError(t, rec, http.StatusForbidden, "insufficient_scope")
	})

	t.Run("vehicles list", func(t *testing.T) {
		rec := v1Req(t, h, http.MethodGet, "/api/v1/vehicles", token, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("vehicles = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		items := v1VehItems(t, body)
		if got := v1VehTotal(t, body); got != 5 {
			t.Fatalf("total = %d, want 5: %v", got, items)
		}
		if body["nextCursor"] != nil {
			t.Fatalf("nextCursor = %v, want null", body["nextCursor"])
		}
		lift := v1VehFindByKey(t, items, "callsign", "АВ-11")
		if lift["type"] != "LIFT" || lift["state"] != "IN_USE" {
			t.Fatalf("АВ-11 = %v", lift)
		}
		holder, _ := lift["holder"].(map[string]any)
		if holder["workerId"] != "w-lift" || holder["employeeNumber"] != "AT-1002" || holder["callId"] != "T2" {
			t.Fatalf("АВ-11 holder = %v", holder)
		}
		if _, hasGeo := lift["lat"]; !hasGeo {
			t.Fatalf("АВ-11 has no map coordinates: %v", lift)
		}
		freeLift := v1VehFindByKey(t, items, "callsign", "АВ-12")
		if freeLift["state"] != "FREE" {
			t.Fatalf("АВ-12 = %v", freeLift)
		}
		service := v1VehFindByKey(t, items, "callsign", "С-11")
		if service["type"] != "SERVICE" || service["state"] != "FREE" {
			t.Fatalf("С-11 = %v", service)
		}
		if parking, _ := service["parking"].(map[string]any); parking["id"] != "PARK_APRON" {
			t.Fatalf("С-11 parking = %v", service["parking"])
		}
		if !v1VehHasKeyValue(items, "type", "ASSIGNED") {
			t.Fatalf("no individually assigned vehicle in %v", items)
		}

		rec = v1Req(t, h, http.MethodGet, "/api/v1/vehicles?type=LIFT", token, nil, nil)
		body = v1Body(t, rec)
		if got := v1VehTotal(t, body); got != 2 {
			t.Fatalf("type=LIFT total = %d, want 2", got)
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/vehicles?state=FREE", token, nil, nil)
		body = v1Body(t, rec)
		if got := v1VehTotal(t, body); got != 3 {
			t.Fatalf("state=FREE total = %d, want 3", got)
		}

		// Paging: 5 rows, limit 2.
		rec = v1Req(t, h, http.MethodGet, "/api/v1/vehicles?limit=2", token, nil, nil)
		body = v1Body(t, rec)
		if items := v1VehItems(t, body); len(items) != 2 {
			t.Fatalf("page 1 items = %d", len(items))
		}
		if body["nextCursor"] != "2" {
			t.Fatalf("page 1 nextCursor = %v", body["nextCursor"])
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/vehicles?cursor=4&limit=2", token, nil, nil)
		body = v1Body(t, rec)
		if items := v1VehItems(t, body); len(items) != 1 || body["nextCursor"] != nil {
			t.Fatalf("page 3 = %v (cursor %v)", items, body["nextCursor"])
		}

		rec = v1Req(t, h, http.MethodGet, "/api/v1/vehicles?limit=0", token, nil, nil)
		v1WantError(t, rec, http.StatusBadRequest, "bad_query")
	})

	t.Run("availability grouping", func(t *testing.T) {
		rec := v1Req(t, h, http.MethodGet, "/api/v1/vehicles/availability", token, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("availability = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		items := v1VehItems(t, body)
		lift := v1VehFindByKey(t, items, "type", "LIFT")
		if lift["free"] != float64(1) || lift["total"] != float64(2) {
			t.Fatalf("LIFT availability = %v", lift)
		}
		service := v1VehFindByKey(t, items, "type", "SERVICE")
		if service["free"] != float64(2) || service["total"] != float64(2) {
			t.Fatalf("SERVICE availability = %v", service)
		}
		assigned := v1VehFindByKey(t, items, "type", "ASSIGNED")
		if assigned["free"] != float64(0) || assigned["total"] != float64(1) {
			t.Fatalf("ASSIGNED availability = %v", assigned)
		}
	})

	t.Run("vehicle by callsign", func(t *testing.T) {
		rec := v1Req(t, h, http.MethodGet, "/api/v1/vehicles/АВ-12", token, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("by callsign = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		if body["callsign"] != "АВ-12" || body["state"] != "FREE" {
			t.Fatalf("by callsign body = %v", body)
		}

		rec = v1Req(t, h, http.MethodGet, "/api/v1/vehicles/ZZ-99", token, nil, nil)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("unknown callsign = %d, want 404: %s", rec.Code, rec.Body.String())
		}
		if body := v1Body(t, rec); body["error"] != "unknown_vehicle" {
			t.Fatalf("unknown callsign error = %v", body["error"])
		}
	})

	t.Run("anomalies shape", func(t *testing.T) {
		rec := v1Req(t, h, http.MethodGet, "/api/v1/anomalies", token, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("anomalies = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		items := v1VehItems(t, body)
		if got := v1VehTotal(t, body); got != len(items) {
			t.Fatalf("anomalies total = %d, items = %d", got, len(items))
		}
		queue := v1VehFindByKey(t, items, "kind", "QUEUE_LONG")
		if queue["callId"] != "T1" || queue["severity"] != "amber" || queue["stand"] != "A1" {
			t.Fatalf("QUEUE_LONG = %v", queue)
		}
		for _, field := range []string{"id", "title", "message", "action", "since"} {
			if v, _ := queue[field].(string); v == "" {
				t.Fatalf("QUEUE_LONG %s is empty: %v", field, queue)
			}
		}

		rec = v1Req(t, h, http.MethodGet, "/api/v1/anomalies?kind=QUEUE_LONG", token, nil, nil)
		body = v1Body(t, rec)
		if got := v1VehTotal(t, body); got != 1 {
			t.Fatalf("kind=QUEUE_LONG total = %d, want 1: %v", got, body["items"])
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/anomalies?kind=NO_VEHICLE", token, nil, nil)
		if got := v1VehTotal(t, v1Body(t, rec)); got != 0 {
			t.Fatalf("kind=NO_VEHICLE total = %d, want 0", got)
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/anomalies?kind=NOPE", token, nil, nil)
		v1WantError(t, rec, http.StatusBadRequest, "bad_query")
	})

	t.Run("alerts", func(t *testing.T) {
		rec := v1Req(t, h, http.MethodGet, "/api/v1/alerts", token, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("alerts = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		items := v1VehItems(t, body)
		if got := v1VehTotal(t, body); got != len(items) || got != 2 {
			t.Fatalf("alerts total = %d items = %d, want 2", got, len(items))
		}
		part := v1VehFindByKey(t, items, "kind", "PART_NOT_IN_STOCK")
		if part["callId"] != "T2" || part["severity"] != "red" || part["part"] != "Насос" || part["etaMin"] != float64(60) {
			t.Fatalf("part alert = %v", part)
		}
		sla := v1VehFindByKey(t, items, "kind", "SLA_BREACHED")
		if sla["callId"] != "T1" || sla["severity"] != "red" || sla["stand"] != "A1" {
			t.Fatalf("SLA alert = %v", sla)
		}
		if _, ok := sla["deadlineAt"].(string); !ok {
			t.Fatalf("SLA alert deadlineAt = %v", sla["deadlineAt"])
		}
	})

	t.Run("events limit after nextCursor resync", func(t *testing.T) {
		// The room is fresh, so these are the only journal rows.
		for i := 1; i <= 5; i++ {
			data, _ := json.Marshal(map[string]any{"n": i})
			if err := d.Store.AddEvent(store.Event{
				TS: int64(1000 + i), Actor: "test", Type: "call.created", Data: data, Room: room.Code,
			}); err != nil {
				t.Fatal(err)
			}
		}
		rec := v1Req(t, h, http.MethodGet, "/api/v1/events?limit=2", token, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("events = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		items := v1VehItems(t, body)
		if len(items) != 2 {
			t.Fatalf("events items = %d, want 2: %v", len(items), items)
		}
		first, _ := v1VehMap(t, items[0])["id"].(float64)
		second, _ := v1VehMap(t, items[1])["id"].(float64)
		if first != 1 || second != 2 {
			t.Fatalf("event ids = %v, %v; want 1, 2", first, second)
		}
		firstEvent := v1VehMap(t, items[0])
		if firstEvent["type"] != "call.created" {
			t.Fatalf("event type = %v", firstEvent["type"])
		}
		if _, ok := firstEvent["at"].(string); !ok {
			t.Fatalf("event at = %v", firstEvent["at"])
		}
		if data, _ := firstEvent["data"].(map[string]any); data["n"] != float64(1) {
			t.Fatalf("event data = %v", firstEvent["data"])
		}
		if body["nextCursor"] != "2" {
			t.Fatalf("nextCursor = %v, want 2", body["nextCursor"])
		}

		rec = v1Req(t, h, http.MethodGet, "/api/v1/events?cursor=2&limit=2", token, nil, nil)
		body = v1Body(t, rec)
		items = v1VehItems(t, body)
		if len(items) != 2 {
			t.Fatalf("after cursor items = %d: %v", len(items), items)
		}
		for _, raw := range items {
			if id, _ := raw.(map[string]any)["id"].(float64); id <= 2 {
				t.Fatalf("event %v not after cursor 2", id)
			}
		}

		// after= is an accepted alias for cursor=.
		rec = v1Req(t, h, http.MethodGet, "/api/v1/events?after=4&limit=1", token, nil, nil)
		body = v1Body(t, rec)
		items = v1VehItems(t, body)
		if len(items) != 1 {
			t.Fatalf("after= items = %d", len(items))
		}
		if id, _ := v1VehMap(t, items[0])["id"].(float64); id != 5 {
			t.Fatalf("after=4 id = %v, want 5", id)
		}
		if body["resync"] != nil {
			t.Fatalf("resync on a fresh cursor = %v", body["resync"])
		}

		rec = v1Req(t, h, http.MethodGet, "/api/v1/events?cursor=5&limit=5", token, nil, nil)
		if items := v1VehItems(t, v1Body(t, rec)); len(items) != 0 {
			t.Fatalf("tail items = %d, want 0", len(items))
		}

		rec = v1Req(t, h, http.MethodGet, "/api/v1/events?wait=abc", token, nil, nil)
		v1WantError(t, rec, http.StatusBadRequest, "bad_query")

		// Push the first events out of the 1000-row window and ask from before
		// the window: Node's feed reports resync instead of pretending the gap
		// is the whole history.
		for i := 6; i <= v1EventWindow+2; i++ {
			data, _ := json.Marshal(map[string]any{"n": i})
			if err := d.Store.AddEvent(store.Event{
				TS: int64(1000 + i), Actor: "test", Type: "call.assigned", Data: data, Room: room.Code,
			}); err != nil {
				t.Fatal(err)
			}
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/events?cursor=1&limit=1", token, nil, nil)
		body = v1Body(t, rec)
		if body["resync"] != true {
			t.Fatalf("lost cursor resync = %v, want true: %v", body["resync"], body)
		}
		if items := v1VehItems(t, body); len(items) != 1 {
			t.Fatalf("resync items = %d, want 1", len(items))
		}
	})
}
