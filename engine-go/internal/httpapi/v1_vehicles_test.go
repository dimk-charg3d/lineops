package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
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
				"elapsedQueueSec": 240, "slaLimitMinutes": 15, "crew": []any{}, "arrivedCount": 0,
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

// v1FeedTestRoom builds a paused SVO shift with a stand, one free engineer and
// one GPS-lost engineer. It is used to drive real engine state changes through
// the feed.
func v1FeedTestRoom(t *testing.T, d Deps, code string) (*hub.Room, string) {
	t.Helper()
	state := map[string]any{
		"airfieldMode": "CUSTOM", "simClockSec": 1000, "simSpeed": 1, "isPaused": true,
		"weatherMode": "CLEAR", "dayPart": "DAY",
		"workers": []any{
			map[string]any{
				"id": "w-free", "name": "Фёдор", "categoryCode": "B1", "status": "FREE_STATIONARY",
				"x": 10, "y": 10, "vehicle": "WALK", "employeeNumber": "AT-2001",
			},
			map[string]any{
				"id": "w-gps", "name": "Глеб", "categoryCode": "B1", "status": "IN_TRANSIT",
				"x": 15, "y": 15, "vehicle": "WALK", "employeeNumber": "AT-2002",
				"gps": map[string]any{"live": false},
			},
		},
		"tasks": []any{},
		"customElements": []any{
			map[string]any{
				"id": "A1", "kind": "STAND", "label": "Стоянка A1",
				"x": 20, "y": 20, "aircraftType": "Airbus A320-200",
			},
		},
		"customConnections": []any{},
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
		t.Fatalf("create feed room %s: %v", code, err)
	}
	t.Cleanup(func() { d.Rooms.Close(code) })
	token, err := auth.IssueJWT(auth.Claims{
		Login: "feed-lead", Role: hub.RoleShiftLead, Room: code, SID: code + "-sid", Typ: "access",
	}, d.Secret, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return room, token
}

// v1EventsAsync starts a GET /api/v1/events request in a goroutine. Long-poll
// responses must be awaited with a timeout, so the test cannot use v1Req.
func v1EventsAsync(h http.Handler, path, token string) <-chan *httptest.ResponseRecorder {
	ch := make(chan *httptest.ResponseRecorder, 1)
	req := httptest.NewRequest(http.MethodGet, path, nil)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	go func() {
		h.ServeHTTP(rec, req)
		ch <- rec
	}()
	return ch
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

	t.Run("state-diff event feed", func(t *testing.T) {
		feedRoom, feedToken := v1FeedTestRoom(t, d, "EV12")
		// The first observation only remembers the past.
		feedRoom.Host.Tick()

		rec := v1Req(t, h, http.MethodPost, "/api/v1/calls", feedToken, nil,
			v1CallBody("A1", "Течь гидросистемы", "R-1"))
		if rec.Code != http.StatusCreated {
			t.Fatalf("create feed call = %d: %s", rec.Code, rec.Body.String())
		}
		callID := v1CallID(t, rec)
		feedRoom.Host.Tick()

		rec = v1Req(t, h, http.MethodGet, "/api/v1/events?limit=100", feedToken, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("events = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		items := v1VehItems(t, body)
		created := v1VehFindByKey(t, items, "type", "call.created")
		createdData, _ := created["data"].(map[string]any)
		if createdData["callId"] != callID || createdData["externalRef"] != "R-1" || createdData["standId"] != "A1" {
			t.Fatalf("call.created data = %v", created["data"])
		}
		if createdData["fault"] != "Течь гидросистемы" {
			t.Fatalf("call.created fault = %v", createdData["fault"])
		}

		// Assign through the real command; the next tick emits call.assigned.
		rec = v1Assign(t, h, feedToken, callID, "w-free")
		if rec.Code != http.StatusOK {
			t.Fatalf("assign feed call = %d: %s", rec.Code, rec.Body.String())
		}
		feedRoom.Host.Tick()
		rec = v1Req(t, h, http.MethodGet, "/api/v1/events?limit=100", feedToken, nil, nil)
		body = v1Body(t, rec)
		items = v1VehItems(t, body)
		assigned := v1VehFindByKey(t, items, "type", "call.assigned")
		assignedData, _ := assigned["data"].(map[string]any)
		crew, _ := assignedData["crew"].([]any)
		if len(crew) != 1 {
			t.Fatalf("call.assigned crew = %v", assignedData["crew"])
		}
		member, _ := crew[0].(map[string]any)
		if member["workerId"] != "w-free" {
			t.Fatalf("call.assigned worker = %v", member)
		}

		// Long poll wakes up when a real state change emits an event.
		cursor, _ := body["nextCursor"].(string)
		pending := v1EventsAsync(h, "/api/v1/events?cursor="+cursor+"&wait=5", feedToken)
		time.Sleep(300 * time.Millisecond)
		start := time.Now()
		rec = v1Req(t, h, http.MethodPost, "/api/v1/calls/"+callID+"/cancel", feedToken, nil,
			map[string]any{"reason": "с пульта"})
		if rec.Code != http.StatusOK {
			t.Fatalf("cancel feed call = %d: %s", rec.Code, rec.Body.String())
		}
		feedRoom.Host.Tick()
		var woke *httptest.ResponseRecorder
		select {
		case woke = <-pending:
		case <-time.After(3 * time.Second):
			t.Fatal("long poll did not wake within 3s")
		}
		if elapsed := time.Since(start); elapsed >= 3*time.Second {
			t.Fatalf("long poll woke after %s, want < 3s", elapsed)
		}
		wokeBody := v1Body(t, woke)
		cancelled := v1VehFindByKey(t, v1VehItems(t, wokeBody), "type", "call.cancelled")
		cancelledData, _ := cancelled["data"].(map[string]any)
		if cancelledData["callId"] != callID || cancelledData["externalRef"] != "R-1" {
			t.Fatalf("call.cancelled data = %v", cancelled["data"])
		}

		// Long poll times out when nothing changes.
		tail, _ := wokeBody["nextCursor"].(string)
		start = time.Now()
		rec = v1Req(t, h, http.MethodGet, "/api/v1/events?cursor="+tail+"&wait=1", feedToken, nil, nil)
		if elapsed := time.Since(start); elapsed < 900*time.Millisecond {
			t.Fatalf("wait=1 returned after %s, want >= 900ms", elapsed)
		}
		if tailItems := v1VehItems(t, v1Body(t, rec)); len(tailItems) != 0 {
			t.Fatalf("wait=1 items = %d, want 0", len(tailItems))
		}

		// Enough real events for the lost-cursor predicate (>= 6).
		for i := 2; i <= 6; i++ {
			rec = v1Req(t, h, http.MethodPost, "/api/v1/calls", feedToken, nil,
				v1CallBody("A1", "Течь гидросистемы", "R-"+strconv.Itoa(i)))
			if rec.Code != http.StatusCreated {
				t.Fatalf("create feed call %d = %d: %s", i, rec.Code, rec.Body.String())
			}
			feedRoom.Host.Tick()
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/events?cursor=5", feedToken, nil, nil)
		body = v1Body(t, rec)
		if body["resync"] != true {
			t.Fatalf("cursor=5 resync = %v, want true: %v", body["resync"], body)
		}
		if lostItems := v1VehItems(t, body); len(lostItems) == 0 {
			t.Fatal("resync should still return the retained window")
		}

		// wait is clamped (Node returns 200 for wait=99), and existing events
		// answer immediately.
		rec = v1Req(t, h, http.MethodGet, "/api/v1/events?wait=99&limit=1", feedToken, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("wait=99 = %d: %s", rec.Code, rec.Body.String())
		}

		// A real anomaly is first seen once, and `since` is stable across polls.
		call := v1CallBody("A1", "Течь гидросистемы", "RX")
		call["reportedAt"] = time.Now().Add(-2 * time.Hour).UTC().Format("2006-01-02T15:04:05.000Z")
		rec = v1Req(t, h, http.MethodPost, "/api/v1/calls", feedToken, nil, call)
		if rec.Code != http.StatusCreated {
			t.Fatalf("create anomalous call = %d: %s", rec.Code, rec.Body.String())
		}
		anomalyCallID := v1CallID(t, rec)
		feedRoom.Host.Tick()
		time.Sleep(1100 * time.Millisecond)
		feedRoom.Host.Tick()
		rec = v1Req(t, h, http.MethodGet, "/api/v1/events?limit=100", feedToken, nil, nil)
		raised := v1VehFindByKey(t, v1VehItems(t, v1Body(t, rec)), "type", "anomaly.raised")
		raisedData, _ := raised["data"].(map[string]any)
		if raisedData["kind"] != "QUEUE_LONG" || raisedData["callId"] != anomalyCallID {
			t.Fatalf("anomaly.raised data = %v", raised["data"])
		}

		rec = v1Req(t, h, http.MethodGet, "/api/v1/anomalies?kind=QUEUE_LONG", feedToken, nil, nil)
		first := v1VehFindByKey(t, v1VehItems(t, v1Body(t, rec)), "callId", anomalyCallID)
		since, _ := first["since"].(string)
		if since == "" {
			t.Fatalf("anomaly since is empty: %v", first)
		}
		time.Sleep(50 * time.Millisecond)
		rec = v1Req(t, h, http.MethodGet, "/api/v1/anomalies?kind=QUEUE_LONG", feedToken, nil, nil)
		second := v1VehFindByKey(t, v1VehItems(t, v1Body(t, rec)), "callId", anomalyCallID)
		if second["since"] != since {
			t.Fatalf("anomaly since changed from %v to %v", since, second["since"])
		}
	})

	t.Run("feed keeps 2000 events", func(t *testing.T) {
		feed := newV1EventFeed(d.Now)
		feed.mu.Lock()
		for i := 0; i < v1FeedKeep+25; i++ {
			feed.emitLocked(d.Now().UnixMilli(), "ping", map[string]any{"n": i})
		}
		feed.mu.Unlock()
		if len(feed.events) != v1FeedKeep {
			t.Fatalf("retained %d events, want %d", len(feed.events), v1FeedKeep)
		}
		oldest := feed.events[0].ID
		if !feed.Lost(oldest - 2) {
			t.Fatalf("cursor before the window (id %d) should resync", oldest-2)
		}
		if feed.Lost(oldest - 1) {
			t.Fatalf("cursor at the window edge (id %d) should not resync", oldest-1)
		}
		if feed.Lost(feed.seq) {
			t.Fatal("cursor equal to seq must not resync")
		}
	})
}
