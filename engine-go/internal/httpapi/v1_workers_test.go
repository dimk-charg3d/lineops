package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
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

	_, token := v1SVRoomWithWorker(t, d, "WRK1", 10, 10, nil, nil)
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
		// GET by employee number resolves the same worker.
		get := doJSONReq(t, h, http.MethodGet, "/api/v1/workers/AT-3003", token, nil)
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

		rec = doJSONReq(t, h, http.MethodDelete, "/api/v1/stands/off-stand/"+offID, token, nil)
		if rec.Code != http.StatusOK || v1Body(t, rec)["removed"] != true {
			t.Fatalf("off-stand delete = %d: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("road block aliases", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/road_block", token, map[string]any{
			"targets": []any{"EDGE-A|EDGE-B"}, "kind": "ROAD",
			"label": "Перекрытие", "reason": "Ремонт покрытия", "durationMin": 10,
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
