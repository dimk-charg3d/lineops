package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/pkg/core"
)

func v1TestIntegrationKey(t *testing.T, d Deps, id, secret, room string, scopes []string) string {
	t.Helper()
	var keys []map[string]any
	if raw, err := d.Store.GetMeta("integration_keys"); err == nil && raw != "" {
		_ = json.Unmarshal([]byte(raw), &keys)
	}
	sum := sha256.Sum256([]byte(secret))
	keys = append(keys, map[string]any{
		"id": id, "name": id, "room": room,
		"hash": hex.EncodeToString(sum[:]), "scopes": scopes,
	})
	raw, err := json.Marshal(keys)
	if err != nil {
		t.Fatal(err)
	}
	if err := d.Store.SetMeta("integration_keys", string(raw)); err != nil {
		t.Fatal(err)
	}
	return "lops_" + id + "." + secret
}

func TestV1WorkersAndRoadBlockAliases(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 100
	d.Snapshot = []byte(DefaultSnapshot)
	h := NewRouter(d)
	dd := &deps{Deps: d}

	room, token := v1SVRoomWithWorker(t, d, "WRK1", 10, 10, nil, nil)
	readKey := v1TestIntegrationKey(t, d, "wread", "secretread", "WRK1", []string{"read"})

	var createdID string

	t.Run("workers list", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodGet, "/api/v1/workers", token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("list = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		total, _ := body["total"].(float64)
		if total < 1 {
			t.Fatalf("total = %v: %s", body["total"], rec.Body.String())
		}
		items, _ := body["items"].([]any)
		if len(items) == 0 {
			t.Fatalf("no items: %s", rec.Body.String())
		}
		first, _ := items[0].(map[string]any)
		if first["id"] != "w-b1" || first["name"] != "Иван" {
			t.Fatalf("first worker = %v", first)
		}
		if first["category"] != "B1" || first["state"] != "AVAILABLE" {
			t.Fatalf("worker view = %v", first)
		}
		if _, ok := first["position"].(map[string]any); !ok {
			t.Fatalf("position missing: %v", first)
		}
	})

	t.Run("workers create", func(t *testing.T) {
		payload := map[string]any{
			"lastName": "Петров", "firstName": "Пётр", "middleName": "Сергеевич",
			"category": "B1", "baseId": "PTO_1", "transport": "WALK",
			"employeeNumber": "AT-2002", "position": "Инженер по ТО ВС",
			"phone": "+7 999 111-22-33", "respondsViaApi": true,
		}
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/workers", token, payload)
		if rec.Code != http.StatusCreated {
			t.Fatalf("create = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		createdID, _ = body["id"].(string)
		if createdID == "" {
			t.Fatalf("no worker id: %s", rec.Body.String())
		}
		if body["employeeNumber"] != "AT-2002" || body["respondsViaApi"] != true {
			t.Fatalf("created worker = %v", body)
		}
		if !strings.Contains(v1Str(body["name"]), "Петров") {
			t.Fatalf("name = %v", body["name"])
		}
		if !strings.HasPrefix(createdID, "w-b1-") {
			t.Fatalf("hired id = %q, want w-b1-51..99", createdID)
		}
		if n, err := strconv.Atoi(strings.TrimPrefix(createdID, "w-b1-")); err != nil || n < 51 || n > 99 {
			t.Fatalf("hired id number = %q", createdID)
		}
		var ptoX, ptoY float64
		for _, f := range core.SVO.Data.Facilities {
			if f.ID == "PTO_1" {
				ptoX, ptoY = f.X, f.Y
			}
		}
		pos, _ := body["position"].(map[string]any)
		if pos["x"] != ptoX || pos["y"] != ptoY {
			t.Fatalf("hired position = %v, want base PTO_1 (%v,%v)", pos, ptoX, ptoY)
		}

		// employeeNumber:null is invalid in Node.
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/workers", token, map[string]any{
			"lastName": "Нулев", "firstName": "Ноль", "category": "B1",
			"baseId": "PTO_1", "employeeNumber": nil,
		})
		v1WantError(t, rec, http.StatusBadRequest, "bad_worker")

		// The same employee number must return the existing worker, like Node.
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/workers", token, payload)
		if rec.Code != http.StatusOK {
			t.Fatalf("replay = %d: %s", rec.Code, rec.Body.String())
		}
		if rec.Header().Get("idempotency-replayed") != "true" {
			t.Fatalf("replay header = %q", rec.Header().Get("idempotency-replayed"))
		}
	})

	t.Run("workers update", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPatch, "/api/v1/workers/"+createdID, token, map[string]any{
			"category": "B2", "transport": "APRON_VEHICLE", "phone": "+7 999 333-44-55",
			"respondsViaApi": true, "employeeNumber": "AT-3003",
			"ratings": []any{map[string]any{"aircraftTypes": []any{"Airbus A320"}, "validUntil": "2027-01-01"}},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("update = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		if body["category"] != "B2" || body["transport"] != "APRON_VEHICLE" {
			t.Fatalf("updated worker = %v", body)
		}
		if body["employeeNumber"] != "AT-3003" || body["respondsViaApi"] != true {
			t.Fatalf("updated extras = %v", body)
		}
		ratings, _ := body["ratings"].([]any)
		if len(ratings) != 1 {
			t.Fatalf("ratings = %v", body["ratings"])
		}
		// Non-array ratings fail the WORKER_EDITABLE.ratings validator.
		rec = doJSONReq(t, h, http.MethodPatch, "/api/v1/workers/"+createdID, token, map[string]any{"ratings": "nope"})
		v1WantError(t, rec, http.StatusBadRequest, "bad_worker_update")
		// The whole profile change is one journaled UPDATE_WORKER command.
		cmds, err := d.Store.ListCommands(room.Code, 5000)
		if err != nil {
			t.Fatal(err)
		}
		journaled := false
		for _, cmd := range cmds {
			if cmd.Type != "UPDATE_WORKER" {
				continue
			}
			var payload map[string]any
			_ = json.Unmarshal(cmd.Payload, &payload)
			if payload["workerId"] != createdID {
				continue
			}
			updates, _ := payload["updates"].(map[string]any)
			if updates["employeeNumber"] == "AT-3003" && updates["externalAck"] == true {
				journaled = true
			}
		}
		if !journaled {
			t.Fatalf("UPDATE_WORKER profile not journaled: %+v", cmds)
		}
		// A rejected mixed PATCH is atomic: employeeNumber must not change.
		rec = doJSONReq(t, h, http.MethodPatch, "/api/v1/workers/"+createdID, token, map[string]any{
			"employeeNumber": "AT-BAD", "ratings": "nope",
		})
		v1WantError(t, rec, http.StatusBadRequest, "bad_worker_update")
		// Missing aircraftTypes is also rejected.
		rec = doJSONReq(t, h, http.MethodPatch, "/api/v1/workers/"+createdID, token, map[string]any{
			"employeeNumber": "AT-BAD", "ratings": []any{map[string]any{"validUntil": "2030-01-01"}},
		})
		v1WantError(t, rec, http.StatusBadRequest, "bad_worker_update")
		get := doJSONReq(t, h, http.MethodGet, "/api/v1/workers/"+createdID, token, nil)
		if get.Code != http.StatusOK || v1Body(t, get)["employeeNumber"] != "AT-3003" {
			t.Fatalf("rejected PATCH changed the worker: %d %s", get.Code, get.Body.String())
		}
		// GET by employee number resolves the same worker.
		get = doJSONReq(t, h, http.MethodGet, "/api/v1/workers/AT-3003", token, nil)
		if get.Code != http.StatusOK || v1Body(t, get)["id"] != createdID {
			t.Fatalf("get by number = %d: %s", get.Code, get.Body.String())
		}
	})

	t.Run("workers delete", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodDelete, "/api/v1/workers/"+createdID, token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("delete = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		if body["id"] != createdID || body["removed"] != true {
			t.Fatalf("delete body = %v", body)
		}
		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/workers/AT-3003", token, nil)
		v1WantError(t, rec, http.StatusNotFound, "unknown_worker")
		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/workers/nope", token, nil)
		v1WantError(t, rec, http.StatusNotFound, "unknown_worker")

		// Node canRemove only takes FREE_STATIONARY/FREE_PATROLLING and not
		// awaiting acknowledgement; a worker on the way back stays in the shift.
		v1Dispatch(t, room, `{"type":"ADD_WORKER","worker":{"id":"w-ret","name":"Возврат","categoryCode":"B1","baseId":"PTO_1","status":"RETURNING_TO_BASE","x":10,"y":10}}`)
		rec = doJSONReq(t, h, http.MethodDelete, "/api/v1/workers/w-ret", token, nil)
		v1WantError(t, rec, http.StatusConflict, "worker_busy")
	})

	t.Run("worker positions", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/workers/positions", token, map[string]any{
			"positions": []any{
				map[string]any{"worker": "AT-1001", "x": 11.0, "y": 11.0},
				map[string]any{"worker": "nope", "x": 1.0, "y": 1.0},
			},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("positions = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		if body["applied"] != float64(1) {
			t.Fatalf("applied = %v", body["applied"])
		}
		rejected, _ := body["rejected"].([]any)
		if len(rejected) != 1 {
			t.Fatalf("rejected = %v", body["rejected"])
		}
		first, _ := rejected[0].(map[string]any)
		if first["error"] != "unknown_worker" {
			t.Fatalf("rejected row = %v", first)
		}
	})

	t.Run("track", func(t *testing.T) {
		// A fresh worker so this GPS write is the first fix for that id.
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/workers", token, map[string]any{
			"lastName": "Сидоров", "firstName": "Семён", "category": "A",
			"baseId": "PTO_1", "employeeNumber": "AT-4004",
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("track worker = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/track", token, map[string]any{
			"obj": "AT-4004", "lat": 55.969, "lon": 37.415,
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("track = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		if body["accepted"] != true || body["applied"] != true || body["obj"] != "AT-4004" {
			t.Fatalf("track body = %v", body)
		}
		// Unknown agent is a valid request with applied=false, not an HTTP error.
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/track", token, map[string]any{
			"obj": "nobody", "lat": 55.97, "lon": 37.42,
		})
		if rec.Code != http.StatusOK || v1Body(t, rec)["applied"] != false {
			t.Fatalf("unknown agent = %d: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("gps backfill and error codes", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/workers", token, map[string]any{
			"lastName": "Бэкфилл", "firstName": "Борис", "category": "B1",
			"baseId": "PTO_1", "employeeNumber": "AT-5005",
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("backfill worker = %d: %s", rec.Code, rec.Body.String())
		}
		old1 := time.Now().Add(-2 * time.Minute).UTC().Format("2006-01-02T15:04:05.000Z")
		old2 := time.Now().Add(-1 * time.Minute).UTC().Format("2006-01-02T15:04:05.000Z")
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/track", token, map[string]any{
			"points": []any{
				map[string]any{"obj": "AT-5005", "lat": 55.969, "lon": 37.415, "t": old1},
				map[string]any{"obj": "AT-5005", "lat": 55.9695, "lon": 37.4155, "t": old2},
			},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("backfill = %d: %s", rec.Code, rec.Body.String())
		}
		var rows []any
		if err := json.Unmarshal(rec.Body.Bytes(), &rows); err != nil {
			t.Fatalf("backfill response: %v (%s)", err, rec.Body.String())
		}
		if len(rows) != 2 {
			t.Fatalf("backfill rows = %d: %s", len(rows), rec.Body.String())
		}
		for i, raw := range rows {
			row, _ := raw.(map[string]any)
			if row["applied"] != true {
				t.Fatalf("backfill row %d = %v", i, row)
			}
		}

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/workers", token, map[string]any{
			"lastName": "Коды", "firstName": "Кирилл", "category": "B1",
			"baseId": "PTO_1", "employeeNumber": "AT-6006",
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("codes worker = %d: %s", rec.Code, rec.Body.String())
		}
		stale := time.Now().Add(-6 * time.Minute).UTC().Format("2006-01-02T15:04:05.000Z")
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/workers/positions", token, map[string]any{
			"positions": []any{map[string]any{"worker": "AT-6006", "x": 10.0, "y": 10.0, "at": stale}},
		})
		body := v1Body(t, rec)
		rejected, _ := body["rejected"].([]any)
		if len(rejected) != 1 || rejected[0].(map[string]any)["error"] != "stale_fix" {
			t.Fatalf("stale positions = %v", body)
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/workers/positions", token, map[string]any{
			"positions": []any{map[string]any{"worker": "AT-6006", "x": 10.0, "y": 10.0}},
		})
		if rec.Code != http.StatusOK || v1Body(t, rec)["applied"] != float64(1) {
			t.Fatalf("first positions = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/workers/positions", token, map[string]any{
			"positions": []any{map[string]any{"worker": "AT-6006", "x": 90.0, "y": 90.0, "at": time.Now().UTC().Format("2006-01-02T15:04:05.000Z")}},
		})
		body = v1Body(t, rec)
		rejected, _ = body["rejected"].([]any)
		if len(rejected) != 1 || rejected[0].(map[string]any)["error"] != "outlier_speed" {
			t.Fatalf("outlier positions = %v", body)
		}

		// The integration API has no 10 m floor: an 8 m jump in 100 ms is
		// rejected here even though the phone/WebSocket engine path allows it.
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/workers", token, map[string]any{
			"lastName": "Дрожь", "firstName": "Дарья", "category": "B1",
			"baseId": "PTO_1", "employeeNumber": "AT-6106",
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("jitter worker = %d: %s", rec.Code, rec.Body.String())
		}
		t1 := time.Now().Add(-1 * time.Second).UTC()
		t2 := t1.Add(100 * time.Millisecond)
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/workers/positions", token, map[string]any{
			"positions": []any{map[string]any{
				"worker": "AT-6106", "x": 10.0, "y": 10.0,
				"at": t1.Format("2006-01-02T15:04:05.000Z"),
			}},
		})
		if rec.Code != http.StatusOK || v1Body(t, rec)["applied"] != float64(1) {
			t.Fatalf("jitter first = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/workers/positions", token, map[string]any{
			"positions": []any{map[string]any{
				"worker": "AT-6106", "x": 10.2, "y": 10.0,
				"at": t2.Format("2006-01-02T15:04:05.000Z"),
			}},
		})
		body = v1Body(t, rec)
		rejected, _ = body["rejected"].([]any)
		if len(rejected) != 1 || rejected[0].(map[string]any)["error"] != "outlier_speed" {
			t.Fatalf("API jitter = %v", body)
		}
	})

	t.Run("gps is not a command row", func(t *testing.T) {
		cmds, err := d.Store.ListCommands(room.Code, 5000)
		if err != nil {
			t.Fatal(err)
		}
		for _, cmd := range cmds {
			if cmd.Type == "GPS_FIX" {
				t.Fatalf("GPS_FIX must not be journaled: %+v", cmd)
			}
		}
	})

	t.Run("vehicle track fallback", func(t *testing.T) {
		agent := v1ResolveTrackAgent(room.Host.State(), "v999")
		if agent == nil || agent.Type != "VEHICLE" || agent.ID != "v999" {
			t.Fatalf("v999 agent = %+v", agent)
		}
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/track", token, map[string]any{
			"obj": "v999", "lat": 55.969, "lon": 37.415,
		})
		if rec.Code != http.StatusOK || v1Body(t, rec)["applied"] != true {
			t.Fatalf("v999 track = %d: %s", rec.Code, rec.Body.String())
		}
		if got := dd.v1VehiclePositionFix(room, "car999", 10, 10, 10); got != "outside_map" {
			t.Fatalf("out-of-map vehicle fix = %q, want outside_map", got)
		}
	})

	t.Run("stands and off-stand", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodGet, "/api/v1/stands?limit=5", token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("stands = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		items, _ := body["items"].([]any)
		if len(items) != 5 {
			t.Fatalf("stands items = %d: %s", len(items), rec.Body.String())
		}
		first, _ := items[0].(map[string]any)
		if first["id"] == "" || first["stand"] == "" {
			t.Fatalf("stand view = %v", first)
		}

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/stands/off-stand", token, map[string]any{
			"x": 50.0, "y": 50.0, "aircraftType": "Airbus A320",
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("off-stand create = %d: %s", rec.Code, rec.Body.String())
		}
		body = v1Body(t, rec)
		offID, _ := body["id"].(string)
		if !strings.HasPrefix(offID, "PH-") || body["offStand"] != true {
			t.Fatalf("off-stand = %v", body)
		}

		rec = doJSONReq(t, h, http.MethodDelete, "/api/v1/stands/off-stand/PH-NOPE", token, nil)
		v1WantError(t, rec, http.StatusNotFound, "unknown_stand")

		// PLACE_PHANTOM requires a non-empty aircraft type (Node host validation).
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/stands/off-stand", token, map[string]any{
			"x": 46.26, "y": 44.7,
		})
		v1WantError(t, rec, http.StatusBadRequest, "bad_phantom")

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/stands/off-stand", token, map[string]any{
			"x": 46.26, "y": 44.7, "aircraftType": "Airbus A320",
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("runway off-stand = %d: %s", rec.Code, rec.Body.String())
		}
		runway := v1Body(t, rec)
		if runway["stand"] != "ВПП 06C/24C" || runway["aircraftType"] != "Airbus A320" {
			t.Fatalf("runway phantom = %v", runway)
		}
		runwayID, _ := runway["id"].(string)
		rec = doJSONReq(t, h, http.MethodDelete, "/api/v1/stands/off-stand/"+runwayID, token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("runway delete = %d: %s", rec.Code, rec.Body.String())
		}

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/stands/off-stand", token, map[string]any{})
		v1WantError(t, rec, http.StatusBadRequest, "outside_map")

		rec = doJSONReq(t, h, http.MethodDelete, "/api/v1/stands/off-stand/"+offID, token, nil)
		if rec.Code != http.StatusOK || v1Body(t, rec)["removed"] != true {
			t.Fatalf("off-stand delete = %d: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("road block aliases", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/road_block", token, map[string]any{
			"targets": []any{"EDGE-A|EDGE-B"}, "kind": "ROAD",
			"label": "Перекрытие", "reason": "Ремонт покрытия", "durationMin": 10,
			"sourceDetail": map[string]any{"protocol": "TEST"},
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("road_block create = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		closure, _ := body["closure"].(map[string]any)
		id, _ := closure["id"].(string)
		if id == "" || closure["kind"] != "ROAD" {
			t.Fatalf("closure = %v", body)
		}
		if !strings.HasPrefix(id, "CL-") || strings.Contains(id, "000") {
			t.Fatalf("closure id = %q, want CL-<seq>", id)
		}
		detail, _ := closure["sourceDetail"].(map[string]any)
		if detail["protocol"] != "TEST" {
			t.Fatalf("sourceDetail = %v", closure["sourceDetail"])
		}
		if body["message"] == "" || body["bypass"] == nil {
			t.Fatalf("create response = %v", body)
		}

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/road-blocks", token, map[string]any{
			"targets": []any{"EDGE-C|EDGE-D"}, "kind": "ROAD",
			"label": "Второе перекрытие", "reason": "Затор", "durationMin": 5,
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("road-blocks create = %d: %s", rec.Code, rec.Body.String())
		}
		second := v1Body(t, rec)
		secondClosure, _ := second["closure"].(map[string]any)
		secondID, _ := secondClosure["id"].(string)
		if secondID == "" {
			t.Fatalf("second closure = %v", second)
		}

		// Re-closing the same target for the same audience is a no-op.
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/road-blocks", token, map[string]any{
			"targets": []any{"EDGE-A|EDGE-B"}, "kind": "ROAD",
			"label": "Дубль", "reason": "Повтор",
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("duplicate create = %d: %s", rec.Code, rec.Body.String())
		}
		all := v1Body(t, doJSONReq(t, h, http.MethodGet, "/api/v1/road-blocks", token, nil))
		if all["total"] != float64(2) {
			t.Fatalf("duplicate changed closure count: %v", all["total"])
		}
		items, _ := all["items"].([]any)
		foundDetail := false
		for _, raw := range items {
			row, _ := raw.(map[string]any)
			if row["id"] != id {
				continue
			}
			detail, _ := row["sourceDetail"].(map[string]any)
			if detail["protocol"] == "TEST" {
				foundDetail = true
			}
		}
		if !foundDetail {
			t.Fatalf("sourceDetail not persisted on GET: %v", items)
		}

		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/road_block?limit=1", token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("road_block list = %d: %s", rec.Code, rec.Body.String())
		}
		list := v1Body(t, rec)
		if list["total"] != float64(2) || list["nextCursor"] != "1" {
			t.Fatalf("list page = %v", list)
		}
		if list["bypassStatus"] == nil {
			t.Fatalf("bypassStatus missing")
		}
		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/road-blocks", token, nil)
		if rec.Code != http.StatusOK || v1Body(t, rec)["total"] != float64(2) {
			t.Fatalf("road-blocks list = %d: %s", rec.Code, rec.Body.String())
		}

		rec = doJSONReq(t, h, http.MethodDelete, "/api/v1/road_block/"+id, token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("alias delete = %d: %s", rec.Code, rec.Body.String())
		}
		if v1Body(t, rec)["activeClosuresCount"] != float64(1) {
			t.Fatalf("alias delete body = %s", rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodDelete, "/api/v1/road-blocks/"+secondID, token, nil)
		if rec.Code != http.StatusOK || v1Body(t, rec)["activeClosuresCount"] != float64(0) {
			t.Fatalf("second delete = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodDelete, "/api/v1/road_block/nope", token, nil)
		v1WantError(t, rec, http.StatusNotFound, "unknown_closure")

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/road-blocks", token, map[string]any{
			"targets": []any{"NOPE"}, "kind": "STAND", "label": "x", "reason": "y",
		})
		v1WantError(t, rec, http.StatusNotFound, "unknown_stand")
	})

	t.Run("road block omitted sourceDetail", func(t *testing.T) {
		// Node's resolveRoadBlock() stores `body?.sourceDetail ?? {}`, so an API
		// closure keeps an empty object instead of the A-SMGCS default.
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/road-blocks", token, map[string]any{
			"targets": []any{"EDGE-NS|EDGE-NT"}, "kind": "ROAD",
			"label": "Без деталей", "reason": "Ремонт покрытия",
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("create = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		closure, _ := body["closure"].(map[string]any)
		detail, ok := closure["sourceDetail"].(map[string]any)
		if !ok || len(detail) != 0 {
			t.Fatalf("sourceDetail = %v, want {}", closure["sourceDetail"])
		}
		if _, has := detail["eventType"]; has {
			t.Fatalf("sourceDetail must not synthesize eventType: %v", detail)
		}
		id, _ := closure["id"].(string)
		rec = doJSONReq(t, h, http.MethodDelete, "/api/v1/road-blocks/"+id, token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("delete = %d: %s", rec.Code, rec.Body.String())
		}

		// A closure created by the core (scenario/desk) has no sourceDetail and
		// must still get the synthesized A-SMGCS view.
		v1Dispatch(t, room, `{"type":"ADD_CLOSURE","kind":"ROAD","targets":["EDGE-CORE"],"label":"Буксировка","reason":"Буксировка борта"}`)
		all := v1Body(t, doJSONReq(t, h, http.MethodGet, "/api/v1/road-blocks", token, nil))
		items, _ := all["items"].([]any)
		found := false
		for _, raw := range items {
			row, _ := raw.(map[string]any)
			if row["label"] != "Буксировка" {
				continue
			}
			coreDetail, _ := row["sourceDetail"].(map[string]any)
			if coreDetail["eventType"] != "AIRCRAFT_TOWING" {
				t.Fatalf("core closure sourceDetail = %v, want synthesized eventType", row["sourceDetail"])
			}
			found = true
		}
		if !found {
			t.Fatalf("core closure not listed: %v", items)
		}
	})

	t.Run("road block closure limit", func(t *testing.T) {
		_, limitToken := v1SVRoomWithWorker(t, d, "WRK3", 10, 10, nil, nil)
		for i := 0; i < 100; i++ {
			rec := doJSONReq(t, h, http.MethodPost, "/api/v1/road-blocks", limitToken, map[string]any{
				"targets": []any{"EDGE-" + strconv.Itoa(i)}, "kind": "ROAD",
				"label": "Блок " + strconv.Itoa(i), "reason": "Проверка предела",
			})
			if rec.Code != http.StatusCreated {
				t.Fatalf("closure %d = %d: %s", i, rec.Code, rec.Body.String())
			}
		}
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/road-blocks", limitToken, map[string]any{
			"targets": []any{"EDGE-999"}, "kind": "ROAD", "label": "Лишний", "reason": "Предел",
		})
		v1WantError(t, rec, http.StatusConflict, "too_many_closures")
	})

	t.Run("road block telematics", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodGet, "/api/v1/road-blocks/telematics", token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("telematics = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		if body["asmgcs"] == nil || body["glonassTelematics"] == nil || body["architecturalBypass"] == nil {
			t.Fatalf("telematics body = %v", body)
		}

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/road-blocks/telematics", token, map[string]any{
			"source": "GLONASS_TELEMATICS", "speedKmH": 20.0,
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("telematics post = %d: %s", rec.Code, rec.Body.String())
		}
		body = v1Body(t, rec)
		if body["congestionDetected"] != false || body["roadBlockCreated"] != nil {
			t.Fatalf("glonass telematics = %v", body)
		}

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/road-blocks/telematics", token, map[string]any{
			"source": "GLONASS_TELEMATICS", "speedKmH": 2.0,
			"targets": []any{"EDGE-E|EDGE-F"}, "durationMin": 5,
		})
		if rec.Code != http.StatusOK || v1Body(t, rec)["congestionDetected"] != true {
			t.Fatalf("congestion telematics = %d: %s", rec.Code, rec.Body.String())
		}
		if v1Body(t, rec)["roadBlockCreated"] == nil {
			t.Fatalf("congestion did not create a block: %s", rec.Body.String())
		}

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/road-blocks/telematics", token, map[string]any{
			"source": "UNKNOWN",
		})
		v1WantError(t, rec, http.StatusBadRequest, "bad_telematics_source")
	})

	t.Run("custom geo anchors", func(t *testing.T) {
		_, customToken := v1CustomGeoRoom(t, d, "CUSTOM1")
		rec := doJSONReq(t, h, http.MethodGet, "/api/v1/workers", customToken, nil)
		body := v1Body(t, rec)
		items, _ := body["items"].([]any)
		if len(items) == 0 {
			t.Fatalf("custom workers = %s", rec.Body.String())
		}
		pos, _ := items[0].(map[string]any)["position"].(map[string]any)
		if _, ok := pos["lat"]; !ok {
			t.Fatalf("custom mapToGeo missing lat/lon: %v", pos)
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/track", customToken, map[string]any{
			"obj": "w-c1", "lat": 55.0001, "lon": 37.0001,
		})
		if rec.Code != http.StatusOK || v1Body(t, rec)["applied"] != true {
			t.Fatalf("custom track = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/workers/positions", customToken, map[string]any{
			"positions": []any{map[string]any{"worker": "w-c2", "lat": 55.0002, "lon": 37.0002}},
		})
		if rec.Code != http.StatusOK || v1Body(t, rec)["applied"] != float64(1) {
			t.Fatalf("custom positions = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/stands/off-stand", customToken, map[string]any{
			"lat": 55.0, "lon": 37.0, "aircraftType": "Airbus A320",
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("custom off-stand = %d: %s", rec.Code, rec.Body.String())
		}
		if v1Body(t, rec)["stand"] != "Вне стоянки" {
			t.Fatalf("custom phantom = %s", rec.Body.String())
		}
	})

	t.Run("scope failures", func(t *testing.T) {
		rec := v1Req(t, h, http.MethodGet, "/api/v1/workers", readKey, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("read key list = %d: %s", rec.Code, rec.Body.String())
		}
		rec = v1Req(t, h, http.MethodPost, "/api/v1/workers", readKey, nil, map[string]any{
			"lastName": "Иванов", "firstName": "Иван", "category": "B1", "baseId": "PTO_1",
		})
		v1WantError(t, rec, http.StatusForbidden, "insufficient_scope")

		rec = v1Req(t, h, http.MethodPost, "/api/v1/track", readKey, nil, map[string]any{
			"obj": "AT-1001", "lat": 55.969, "lon": 37.415,
		})
		v1WantError(t, rec, http.StatusForbidden, "insufficient_scope")

		rec = v1Req(t, h, http.MethodPost, "/api/v1/road-blocks", readKey, nil, map[string]any{
			"targets": []any{"EDGE-X|EDGE-Y"}, "kind": "ROAD", "label": "x", "reason": "y",
		})
		v1WantError(t, rec, http.StatusForbidden, "insufficient_scope")
	})

	t.Run("bad query", func(t *testing.T) {
		for _, path := range []string{
			"/api/v1/workers?limit=abc",
			"/api/v1/stands?cursor=-1",
			"/api/v1/road_block?limit=0",
			"/api/v1/road-blocks?cursor=1.5",
		} {
			rec := doJSONReq(t, h, http.MethodGet, path, token, nil)
			v1WantError(t, rec, http.StatusBadRequest, "bad_query")
		}
	})
}

func v1CustomGeoRoom(t *testing.T, d Deps, code string) (*hub.Room, string) {
	t.Helper()
	worker := map[string]any{
		"id": "w-c1", "name": "Свой", "categoryCode": "B1", "status": "FREE_STATIONARY",
		"x": 50, "y": 50, "vehicle": "WALK", "baseId": "ANCHOR_A",
	}
	worker2 := map[string]any{
		"id": "w-c2", "name": "Свой-2", "categoryCode": "B1", "status": "FREE_STATIONARY",
		"x": 40, "y": 40, "vehicle": "WALK", "baseId": "ANCHOR_A",
	}
	state := map[string]any{
		"airfieldMode": "CUSTOM", "simClockSec": 1000, "simSpeed": 1,
		"weatherMode": "CLEAR", "dayPart": "DAY",
		"workers": []any{worker, worker2}, "tasks": []any{}, "couriers": []any{},
		"customConnections": []any{},
		"customElements": []any{
			map[string]any{"id": "ANCHOR_A", "kind": "GEO_ANCHOR", "label": "A", "x": 40, "y": 40, "lat": 55.0, "lon": 37.0},
			map[string]any{"id": "ANCHOR_B", "kind": "GEO_ANCHOR", "label": "B", "x": 50, "y": 40, "lat": 55.0, "lon": 37.00627},
		},
	}
	raw, err := json.Marshal(map[string]any{"v": 1, "state": state})
	if err != nil {
		t.Fatal(err)
	}
	room, err := d.Rooms.Create(code, raw, d.Store)
	if err != nil {
		t.Fatalf("create custom room %s: %v", code, err)
	}
	t.Cleanup(func() { d.Rooms.Close(code) })
	token, err := auth.IssueJWT(auth.Claims{
		Login: "custom-" + code, Role: hub.RoleShiftLead, Room: code, SID: code + "-sid", Typ: "access",
	}, d.Secret, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return room, token
}
