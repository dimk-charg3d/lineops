package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync/atomic"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
)

type v1PartsTestReservation struct {
	StoreID  string `json:"storeId"`
	PartName string `json:"partName"`
	Tool     bool   `json:"tool"`
}

func v1PartsTestArray(t *testing.T, body map[string]any, key string) []any {
	t.Helper()
	list, ok := body[key].([]any)
	if !ok {
		t.Fatalf("%s is not an array: %v", key, body)
	}
	return list
}

func v1PartsTestStoreQty(t *testing.T, item map[string]any, storeID string) float64 {
	t.Helper()
	for _, raw := range v1PartsTestArray(t, item, "stores") {
		store, _ := raw.(map[string]any)
		if store["id"] == storeID {
			qty, _ := store["qty"].(float64)
			return qty
		}
	}
	t.Fatalf("store %s not found in %v", storeID, item)
	return 0
}

func v1PartsTestFind(t *testing.T, list []any, key, value string) map[string]any {
	t.Helper()
	for _, raw := range list {
		row, _ := raw.(map[string]any)
		if row[key] == value {
			return row
		}
	}
	t.Fatalf("%s=%s not found in %v", key, value, list)
	return nil
}

// v1PartsStockRoom builds a room whose snapshot already holds issued and
// reserved positions, so PUT /parts/stock can be checked for qty + held.
func v1PartsStockRoom(t *testing.T, d Deps, code string) (*hub.Room, string) {
	t.Helper()
	state := map[string]any{
		"airfieldMode": "SVO", "simClockSec": 1000, "simSpeed": 1,
		"weatherMode": "CLEAR", "dayPart": "DAY",
		"workers": []any{map[string]any{
			"id": "w-b1", "name": "Иван", "categoryCode": "B1", "status": "FREE_STATIONARY",
			"x": 10, "y": 10, "vehicle": "WALK", "employeeNumber": "AT-1001",
		}},
		"tasks": []any{}, "customElements": []any{}, "customConnections": []any{}, "couriers": []any{},
		"partsStock": map[string]any{
			"overrides": map[string]any{"AK_4": map[string]any{"деталь с резервом": 3}},
			"issued":    map[string]any{"AK_4": map[string]any{"деталь с резервом": 1}},
			"reserved":  map[string]any{"T-1": map[string]any{"storeId": "AK_4", "partName": "деталь с резервом"}},
		},
	}
	raw, err := json.Marshal(map[string]any{"v": 1, "state": state})
	if err != nil {
		t.Fatal(err)
	}
	room, err := d.Rooms.Create(code, raw, d.Store)
	if err != nil {
		t.Fatalf("create stock room %s: %v", code, err)
	}
	t.Cleanup(func() { d.Rooms.Close(code) })
	token, err := auth.IssueJWT(auth.Claims{
		Login: "stock-" + code, Role: hub.RoleShiftLead, Room: code, SID: code + "-sid", Typ: "access",
	}, d.Secret, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return room, token
}

// v1PartsSpeedRoom creates a room with an in-flight courier whose explicit
// speed is 0.01 % per sim second and a long path, for the double-scaling check.
func v1PartsSpeedRoom(t *testing.T, d Deps, code string) (*hub.Room, string) {
	t.Helper()
	state := map[string]any{
		"airfieldMode": "SVO", "simClockSec": 1000, "simSpeed": 2,
		"weatherMode": "CLEAR", "dayPart": "DAY",
		"workers": []any{}, "tasks": []any{},
		"customElements": []any{}, "customConnections": []any{},
		"couriers": []any{map[string]any{
			"id": "ZIP-1", "label": "шаттл ЗИП-1", "storeId": "AK_4",
			"x": 0, "y": 0, "status": "DELIVERING", "taskId": "CALL-SPEED",
			"speedPctPerSimSec": 0.01, "currentSegmentIndex": 0,
			"pathWaypoints": []any{map[string]any{"x": 0, "y": 0}, map[string]any{"x": 100, "y": 0}},
		}},
	}
	raw, err := json.Marshal(map[string]any{"v": 1, "state": state})
	if err != nil {
		t.Fatal(err)
	}
	room, err := d.Rooms.Create(code, raw, d.Store)
	if err != nil {
		t.Fatalf("create speed room %s: %v", code, err)
	}
	t.Cleanup(func() { d.Rooms.Close(code) })
	token, err := auth.IssueJWT(auth.Claims{
		Login: "speed-" + code, Role: hub.RoleShiftLead, Room: code, SID: code + "-sid", Typ: "access",
	}, d.Secret, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return room, token
}

func TestV1PartsAndStock(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 100
	h := NewRouter(d)

	couriers := []map[string]any{{
		"id": "ZIP-1", "label": "шаттл ЗИП-1", "storeId": "AK_4",
		"x": 10, "y": 20, "status": "IDLE",
	}}
	room, token := v1SVRoom(t, d, "PARTS1", 10, 20, couriers)

	sum := sha256.Sum256([]byte("parts-secret"))
	keyJSON, _ := json.Marshal([]map[string]any{{
		"id": "kparts", "name": "parts-reader", "room": "PARTS1",
		"hash": hex.EncodeToString(sum[:]), "scopes": []string{"read"},
	}})
	if err := d.Store.SetMeta("integration_keys", string(keyJSON)); err != nil {
		t.Fatal(err)
	}
	readKey := "lops_kparts.parts-secret"

	partName := "тестовая деталь"
	partPath := "/api/v1/parts/items/" + url.PathEscape(partName)

	t.Run("anonymous", func(t *testing.T) {
		for _, tc := range []struct{ method, path string }{
			{http.MethodGet, "/api/v1/parts"},
			{http.MethodGet, "/api/v1/parts/stores"},
			{http.MethodGet, "/api/v1/parts/items"},
			{http.MethodGet, partPath},
			{http.MethodPatch, partPath},
			{http.MethodGet, "/api/v1/parts/deliveries"},
			{http.MethodGet, "/api/v1/shuttles"},
			{http.MethodGet, "/api/v1/shuttles/ZIP-1"},
			{http.MethodPut, "/api/v1/parts/stock"},
			{http.MethodPost, "/api/v1/parts/stock/movements"},
		} {
			rec := v1Req(t, h, tc.method, tc.path, "", nil, nil)
			v1WantError(t, rec, http.StatusUnauthorized, "unauthorized")
		}
	})

	t.Run("scopes", func(t *testing.T) {
		rec := v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", readKey, nil, map[string]any{
			"items": []any{map[string]any{"store": "AK_4", "partName": partName, "qty": 1}},
		})
		v1WantError(t, rec, http.StatusForbidden, "insufficient_scope")

		rec = v1Req(t, h, http.MethodPost, "/api/v1/parts/stock/movements", readKey, nil, map[string]any{
			"items": []any{map[string]any{"store": "AK_4", "partName": partName, "delta": 1}},
		})
		v1WantError(t, rec, http.StatusForbidden, "insufficient_scope")

		rec = v1Req(t, h, http.MethodPatch, partPath, readKey, nil, map[string]any{"partNumber": "PN-1"})
		v1WantError(t, rec, http.StatusForbidden, "insufficient_scope")
	})

	t.Run("list shapes", func(t *testing.T) {
		rec := v1Req(t, h, http.MethodGet, "/api/v1/parts", token, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /parts = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		stores := v1PartsTestArray(t, body, "stores")
		if len(stores) != 2 {
			t.Fatalf("parts.stores = %v", stores)
		}
		firstStoreRow := stores[0].(map[string]any)
		if firstStoreRow["id"] != "AK_4" || firstStoreRow["label"] != "АК-СЗ" {
			t.Fatalf("parts.stores[0] must use id/label keys: %v", firstStoreRow)
		}
		items := v1PartsTestArray(t, body, "items")
		if len(items) == 0 {
			t.Fatalf("parts.items is empty: %s", rec.Body.String())
		}
		shuttles := v1PartsTestArray(t, body, "shuttles")
		if len(shuttles) != 1 {
			t.Fatalf("parts.shuttles = %v", shuttles)
		}
		shuttle := v1PartsTestFind(t, shuttles, "id", "ZIP-1")
		if shuttle["state"] != "IDLE" || shuttle["homeStore"] != "АК-СЗ" {
			t.Fatalf("shuttle view = %v", shuttle)
		}
		if _, has := shuttle["lat"]; !has {
			t.Fatalf("SVO shuttle must carry geo: %v", shuttle)
		}
		v1PartsTestArray(t, body, "deliveries")

		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/stores", token, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /parts/stores = %d: %s", rec.Code, rec.Body.String())
		}
		storeBody := v1Body(t, rec)
		storeRows := v1PartsTestArray(t, storeBody, "items")
		if len(storeRows) != 2 || storeBody["total"] != float64(2) {
			t.Fatalf("parts/stores = %v", storeBody)
		}
		firstStore, _ := storeRows[0].(map[string]any)
		for _, key := range []string{"id", "label", "positions", "units", "shuttles"} {
			if _, has := firstStore[key]; !has {
				t.Fatalf("parts/stores row missing %s: %v", key, firstStore)
			}
		}

		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/items?limit=3", token, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /parts/items = %d: %s", rec.Code, rec.Body.String())
		}
		listBody := v1Body(t, rec)
		paged := v1PartsTestArray(t, listBody, "items")
		if len(paged) == 0 || len(paged) > 3 {
			t.Fatalf("parts/items page = %v", paged)
		}
		if listBody["total"].(float64) <= 3 || listBody["nextCursor"] == nil {
			t.Fatalf("parts/items paging = %v", listBody)
		}

		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/items?inStock=maybe", token, nil, nil)
		v1WantError(t, rec, http.StatusBadRequest, "bad_query")

		firstName, _ := paged[0].(map[string]any)["name"].(string)
		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/items/"+url.PathEscape(firstName), token, nil, nil)
		if rec.Code != http.StatusOK || v1Body(t, rec)["name"] != firstName {
			t.Fatalf("GET part %q = %d: %s", firstName, rec.Code, rec.Body.String())
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/items/NOPE", token, nil, nil)
		v1WantError(t, rec, http.StatusNotFound, "unknown_part")

		rec = v1Req(t, h, http.MethodGet, "/api/v1/shuttles", token, nil, nil)
		if rec.Code != http.StatusOK || len(v1PartsTestArray(t, v1Body(t, rec), "items")) != 1 {
			t.Fatalf("GET /shuttles = %d: %s", rec.Code, rec.Body.String())
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/shuttles/ZIP-1", token, nil, nil)
		if rec.Code != http.StatusOK || v1Body(t, rec)["id"] != "ZIP-1" {
			t.Fatalf("GET /shuttles/ZIP-1 = %d: %s", rec.Code, rec.Body.String())
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/shuttles/NOPE", token, nil, nil)
		v1WantError(t, rec, http.StatusNotFound, "unknown_shuttle")

		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/deliveries?state=bad", token, nil, nil)
		v1WantError(t, rec, http.StatusBadRequest, "bad_query")
	})

	t.Run("stock update", func(t *testing.T) {
		rec := v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", token, nil, map[string]any{
			"items": []any{map[string]any{"store": "AK_4", "partName": partName, "qty": 3}},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("PUT stock = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		if body["applied"] != float64(1) || len(v1PartsTestArray(t, body, "rejected")) != 0 {
			t.Fatalf("PUT stock envelope = %v", body)
		}
		notInCatalog, _ := body["notInCatalog"].([]any)
		if len(notInCatalog) != 1 || notInCatalog[0] != partName {
			t.Fatalf("notInCatalog = %v", body["notInCatalog"])
		}

		rec = v1Req(t, h, http.MethodGet, partPath, token, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET updated part = %d: %s", rec.Code, rec.Body.String())
		}
		item := v1Body(t, rec)
		if v1PartsTestStoreQty(t, item, "AK_4") != 3 || item["total"].(float64) < 3 {
			t.Fatalf("updated item = %v", item)
		}

		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/stores", token, nil, nil)
		stores := v1PartsTestArray(t, v1Body(t, rec), "items")
		ak4 := v1PartsTestFind(t, stores, "id", "AK_4")
		if ak4["positions"].(float64) < 1 || ak4["units"].(float64) < 3 {
			t.Fatalf("AK_4 stock counters = %v", ak4)
		}

		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/items?store="+url.QueryEscape("АК-СЗ")+"&inStock=true", token, nil, nil)
		filtered := v1PartsTestArray(t, v1Body(t, rec), "items")
		if v1PartsTestFind(t, filtered, "name", partName) == nil {
			t.Fatalf("store filter lost %s", partName)
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/items?q="+url.QueryEscape(partName), token, nil, nil)
		filtered = v1PartsTestArray(t, v1Body(t, rec), "items")
		if v1PartsTestFind(t, filtered, "name", partName) == nil {
			t.Fatalf("text filter lost %s", partName)
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/items?inStock=false", token, nil, nil)
		for _, raw := range v1PartsTestArray(t, v1Body(t, rec), "items") {
			if raw.(map[string]any)["name"] == partName {
				t.Fatalf("inStock=false returned in-stock item")
			}
		}

		rec = v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", token, nil, map[string]any{
			"items": []any{map[string]any{"store": "NOPE", "partName": partName, "qty": 1}},
		})
		body = v1Body(t, rec)
		rejected := v1PartsTestArray(t, body, "rejected")
		if rec.Code != http.StatusOK || body["applied"] != float64(0) ||
			len(rejected) != 1 || rejected[0].(map[string]any)["error"] != "unknown_store" {
			t.Fatalf("unknown store = %d: %v", rec.Code, body)
		}

		rec = v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", token, nil, map[string]any{
			"items": []any{map[string]any{"store": "AK_4", "partName": partName, "qty": 1.5}},
		})
		body = v1Body(t, rec)
		rejected = v1PartsTestArray(t, body, "rejected")
		if len(rejected) != 1 || rejected[0].(map[string]any)["error"] != "bad_qty" {
			t.Fatalf("bad qty = %v", body)
		}

		rec = v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", token, nil, map[string]any{
			"items": []any{map[string]any{"store": "AK_4", "partName": partName, "qty": 1}},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("restore stock = %d: %s", rec.Code, rec.Body.String())
		}
		// Leave three units for the movement checks below.
		rec = v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", token, nil, map[string]any{
			"items": []any{map[string]any{"store": "AK_4", "partName": partName, "qty": 3}},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("restore stock 3 = %d: %s", rec.Code, rec.Body.String())
		}

		rec = v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", token, nil, map[string]any{"items": []any{}})
		v1WantError(t, rec, http.StatusBadRequest, "bad_stock")
	})

	t.Run("movements", func(t *testing.T) {
		headers := map[string]string{"Idempotency-Key": "move-1"}
		body := map[string]any{"items": []any{map[string]any{"store": "AK_4", "partName": partName, "delta": -1}}}
		rec := v1Req(t, h, http.MethodPost, "/api/v1/parts/stock/movements", token, headers, body)
		if rec.Code != http.StatusOK {
			t.Fatalf("POST movement = %d: %s", rec.Code, rec.Body.String())
		}
		resp := v1Body(t, rec)
		if resp["applied"] != float64(1) || len(v1PartsTestArray(t, resp, "rejected")) != 0 {
			t.Fatalf("movement envelope = %v", resp)
		}
		stock := v1PartsTestArray(t, resp, "stock")
		if len(stock) != 1 {
			t.Fatalf("movement stock = %v", stock)
		}
		moved := stock[0].(map[string]any)
		if moved["store"] != "АК-СЗ" || moved["partName"] != partName || moved["qty"] != float64(2) {
			t.Fatalf("movement stock row = %v", moved)
		}

		// The same Idempotency-Key must replay the first answer and not decrement twice.
		rec = v1Req(t, h, http.MethodPost, "/api/v1/parts/stock/movements", token, headers, body)
		if rec.Header().Get("idempotency-replayed") != "true" {
			t.Fatalf("expected idempotent replay, got %d: %s", rec.Code, rec.Body.String())
		}
		rec = v1Req(t, h, http.MethodGet, partPath, token, nil, nil)
		if v1PartsTestStoreQty(t, v1Body(t, rec), "AK_4") != 2 {
			t.Fatalf("replay changed stock: %s", rec.Body.String())
		}

		rec = v1Req(t, h, http.MethodPost, "/api/v1/parts/stock/movements", token, nil, map[string]any{
			"items": []any{map[string]any{"store": "AK_4", "partName": partName, "delta": -5}},
		})
		resp = v1Body(t, rec)
		rejected := v1PartsTestArray(t, resp, "rejected")
		if rec.Code != http.StatusOK || resp["applied"] != float64(0) ||
			len(rejected) != 1 || rejected[0].(map[string]any)["error"] != "insufficient_stock" {
			t.Fatalf("below zero = %d: %v", rec.Code, resp)
		}
		rec = v1Req(t, h, http.MethodGet, partPath, token, nil, nil)
		if v1PartsTestStoreQty(t, v1Body(t, rec), "AK_4") != 2 {
			t.Fatalf("rejected movement changed stock: %s", rec.Body.String())
		}

		rec = v1Req(t, h, http.MethodPost, "/api/v1/parts/stock/movements", token, nil, map[string]any{
			"items": []any{map[string]any{"store": "AK_4", "partName": partName, "delta": 0}},
		})
		resp = v1Body(t, rec)
		if v1PartsTestArray(t, resp, "rejected")[0].(map[string]any)["error"] != "bad_delta" {
			t.Fatalf("zero delta = %v", resp)
		}

		rec = v1Req(t, h, http.MethodPost, "/api/v1/parts/stock/movements", token, nil, map[string]any{
			"items": []any{map[string]any{"store": "AK_4", "partNumber": "NOPE", "delta": 1}},
		})
		resp = v1Body(t, rec)
		if v1PartsTestArray(t, resp, "rejected")[0].(map[string]any)["error"] != "unknown_part" {
			t.Fatalf("unknown part number = %v", resp)
		}

		rec = v1Req(t, h, http.MethodPost, "/api/v1/parts/stock/movements", token, nil, map[string]any{
			"items": []any{map[string]any{"store": "AK_4", "delta": 1}},
		})
		resp = v1Body(t, rec)
		if v1PartsTestArray(t, resp, "rejected")[0].(map[string]any)["error"] != "bad_part" {
			t.Fatalf("unknown part name = %v", resp)
		}

		rec = v1Req(t, h, http.MethodPost, "/api/v1/parts/stock/movements", token, nil, map[string]any{
			"items": []any{map[string]any{"store": "NOPE", "partName": partName, "delta": 1}},
		})
		resp = v1Body(t, rec)
		if v1PartsTestArray(t, resp, "rejected")[0].(map[string]any)["error"] != "unknown_store" {
			t.Fatalf("unknown store = %v", resp)
		}

		rec = v1Req(t, h, http.MethodPost, "/api/v1/parts/stock/movements", token, nil, map[string]any{"items": []any{}})
		v1WantError(t, rec, http.StatusBadRequest, "bad_movements")
	})

	t.Run("part number", func(t *testing.T) {
		rec := v1Req(t, h, http.MethodPatch, partPath, token, nil, map[string]any{"partNumber": "PN-77"})
		if rec.Code != http.StatusOK {
			t.Fatalf("PATCH part = %d: %s", rec.Code, rec.Body.String())
		}
		item := v1Body(t, rec)
		if item["partNumber"] != "PN-77" || item["name"] != partName {
			t.Fatalf("patched item = %v", item)
		}

		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/items/PN-77", token, nil, nil)
		if rec.Code != http.StatusOK || v1Body(t, rec)["name"] != partName {
			t.Fatalf("lookup by part number = %d: %s", rec.Code, rec.Body.String())
		}

		rec = v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", token, nil, map[string]any{
			"items": []any{map[string]any{"store": "AK_4", "partNumber": "PN-77", "qty": 4}},
		})
		if rec.Code != http.StatusOK || v1Body(t, rec)["applied"] != float64(1) {
			t.Fatalf("PUT stock by partNumber = %d: %s", rec.Code, rec.Body.String())
		}
		rec = v1Req(t, h, http.MethodGet, partPath, token, nil, nil)
		if v1PartsTestStoreQty(t, v1Body(t, rec), "AK_4") != 4 {
			t.Fatalf("partNumber PUT did not update stock: %s", rec.Body.String())
		}

		rec = v1Req(t, h, http.MethodPatch, "/api/v1/parts/items/NOPE", token, nil, map[string]any{"partNumber": "PN-1"})
		v1WantError(t, rec, http.StatusNotFound, "unknown_part")

		rec = v1Req(t, h, http.MethodPatch, partPath, token, nil, map[string]any{"partNumber": "bad number!"})
		v1WantError(t, rec, http.StatusBadRequest, "bad_part_number")

		rec = v1Req(t, h, http.MethodPatch, partPath, token, nil, map[string]any{})
		v1WantError(t, rec, http.StatusBadRequest, "bad_part_number")

		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/items?limit=100", token, nil, nil)
		otherName := ""
		for _, raw := range v1PartsTestArray(t, v1Body(t, rec), "items") {
			name, _ := raw.(map[string]any)["name"].(string)
			if name != "" && name != partName {
				otherName = name
				break
			}
		}
		if otherName == "" {
			t.Fatal("no second part to test part_number_taken")
		}
		rec = v1Req(t, h, http.MethodPatch, "/api/v1/parts/items/"+url.PathEscape(otherName), token, nil, map[string]any{"partNumber": "PN-77"})
		v1WantError(t, rec, http.StatusConflict, "part_number_taken")

		rec = v1Req(t, h, http.MethodPatch, partPath, token, nil, map[string]any{"partNumber": nil})
		if rec.Code != http.StatusOK {
			t.Fatalf("clear part number = %d: %s", rec.Code, rec.Body.String())
		}
		if _, has := v1Body(t, rec)["partNumber"]; has {
			t.Fatalf("partNumber not cleared: %s", rec.Body.String())
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/items/PN-77", token, nil, nil)
		v1WantError(t, rec, http.StatusNotFound, "unknown_part")
	})

	t.Run("deliveries", func(t *testing.T) {
		v1Dispatch(t, room, `{"type":"`+string(engine.CmdCreateCall)+`","task":{
			"id":"CALL-PART-1","standId":"МС-01","standLabel":"Стоянка МС-01",
			"aircraftType":"Airbus A320-200","categoryCode":"B1","categoryLabel":"ATA 32",
			"defectLabel":"Течь","priority":"URGENT","status":"DISPATCHED",
			"part":{"name":"тестовая деталь"},
			"partPlan":{"mode":"COURIER","partName":"тестовая деталь","partEtaMin":5,
				"crewEtaMin":4,"readyEtaMin":5,"delivered":false,
				"explanation":"тест доставки","plannedAtSimSec":900}
		}}`)

		rec := v1Req(t, h, http.MethodGet, "/api/v1/parts/deliveries", token, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET deliveries = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		items := v1PartsTestArray(t, body, "items")
		if len(items) != 1 {
			t.Fatalf("deliveries.items = %v", items)
		}
		delivery := items[0].(map[string]any)
		if delivery["callId"] != "CALL-PART-1" || delivery["delivery"] != "COURIER" ||
			delivery["part"] != "тестовая деталь" || delivery["etaMin"] != float64(5) {
			t.Fatalf("delivery view = %v", delivery)
		}
		if _, has := delivery["etaAt"]; !has {
			t.Fatalf("open delivery must carry etaAt: %v", delivery)
		}

		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/deliveries?state=all&callId=CALL-PART-1", token, nil, nil)
		if rec.Code != http.StatusOK || len(v1PartsTestArray(t, v1Body(t, rec), "items")) != 1 {
			t.Fatalf("filtered deliveries = %d: %s", rec.Code, rec.Body.String())
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/deliveries?callId=NOPE", token, nil, nil)
		if len(v1PartsTestArray(t, v1Body(t, rec), "items")) != 0 {
			t.Fatalf("unknown callId must be empty: %s", rec.Body.String())
		}

		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts", token, nil, nil)
		overview := v1Body(t, rec)
		if len(v1PartsTestArray(t, overview, "deliveries")) != 1 {
			t.Fatalf("parts overview deliveries = %v", overview["deliveries"])
		}

		// A plan restored from an older source may not carry plannedAtSimSec:
		// Node omits etaAt in that case instead of inventing an epoch timestamp.
		v1Dispatch(t, room, `{"type":"`+string(engine.CmdCreateCall)+`","task":{
			"id":"CALL-PART-2","standId":"МС-01","standLabel":"Стоянка МС-01",
			"aircraftType":"Airbus A320-200","categoryCode":"B1","priority":"ROUTINE","status":"DISPATCHED",
			"partPlan":{"mode":"QUEUED","partName":"тестовая деталь","partEtaMin":3,
				"crewEtaMin":4,"readyEtaMin":4,"delivered":false,"explanation":"без времени"}
		}}`)
		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/deliveries?callId=CALL-PART-2", token, nil, nil)
		legacy := v1PartsTestArray(t, v1Body(t, rec), "items")
		if len(legacy) != 1 {
			t.Fatalf("legacy delivery = %v", legacy)
		}
		if _, has := legacy[0].(map[string]any)["etaAt"]; has {
			t.Fatalf("etaAt must be omitted without plannedAtSimSec: %v", legacy[0])
		}
	})

	t.Run("engine planning and shuttles", func(t *testing.T) {
		planRoom, planToken := v1SVRoom(t, d, "PARTS2", 10, 20, []map[string]any{{
			"id": "ZIP-1", "label": "шаттл ЗИП-1", "storeId": "AK_4",
			"x": 21.53, "y": 17.29, "status": "IDLE",
		}})
		zero := []any{
			map[string]any{"store": "AK_4", "partName": partName, "qty": 0},
			map[string]any{"store": "AK_1", "partName": partName, "qty": 0},
		}
		rec := v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", planToken, nil, map[string]any{"items": zero})
		if rec.Code != http.StatusOK {
			t.Fatalf("zero stock = %d: %s", rec.Code, rec.Body.String())
		}
		v1Dispatch(t, planRoom, `{"type":"`+string(engine.CmdCreateCall)+`","task":{
			"id":"CALL-PLAN-1","standId":"STAND_2","standLabel":"Стоянка 2",
			"aircraftType":"Airbus A320-200","categoryCode":"B1","priority":"URGENT","status":"DISPATCHED",
			"part":{"name":"тестовая деталь"},
			"crew":[{"workerId":"w-b1","workerName":"Иван","categoryCode":"B1","etaMinutes":5}],
			"slaLimitMinutes":15,"createdAtSimSec":1000
		}}`)
		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/deliveries?callId=CALL-PLAN-1", planToken, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("plan deliveries = %d: %s", rec.Code, rec.Body.String())
		}
		planned := v1PartsTestArray(t, v1Body(t, rec), "items")
		if len(planned) != 1 || planned[0].(map[string]any)["delivery"] != "ORDER" {
			t.Fatalf("out-of-stock plan = %v", planned)
		}
		rec = v1Req(t, h, http.MethodGet, partPath, planToken, nil, nil)
		waiting, _ := v1Body(t, rec)["waitingCalls"].([]any)
		if len(waiting) != 1 || waiting[0] != "CALL-PLAN-1" {
			t.Fatalf("waitingCalls = %v", v1Body(t, rec)["waitingCalls"])
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/shuttles", planToken, nil, nil)
		beforeShuttles := v1PartsTestArray(t, v1Body(t, rec), "items")
		if len(beforeShuttles) != 1 || beforeShuttles[0].(map[string]any)["state"] != "IDLE" ||
			beforeShuttles[0].(map[string]any)["callId"] != nil {
			t.Fatalf("ORDER must not dispatch a shuttle: %s", rec.Body.String())
		}

		rec = v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", planToken, nil, map[string]any{
			"items": []any{map[string]any{"store": "AK_4", "partName": partName, "qty": 2}},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("restock = %d: %s", rec.Code, rec.Body.String())
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/deliveries?callId=CALL-PLAN-1", planToken, nil, nil)
		planned = v1PartsTestArray(t, v1Body(t, rec), "items")
		if len(planned) != 1 {
			t.Fatalf("replanned delivery = %v", planned)
		}
		replanned := planned[0].(map[string]any)
		if replanned["delivery"] != "COURIER" || replanned["shuttle"] == nil || replanned["shuttle"] == "" {
			t.Fatalf("ORDER did not flip to COURIER: %v", replanned)
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/shuttles", planToken, nil, nil)
		shuttles := v1PartsTestArray(t, v1Body(t, rec), "items")
		if len(shuttles) == 0 {
			t.Fatalf("COURIER plan did not spawn a shuttle")
		}
		first := shuttles[0].(map[string]any)
		cargo, _ := first["cargo"].(map[string]any)
		if first["callId"] != "CALL-PLAN-1" || cargo["part"] != partName || cargo["stand"] != "2" {
			t.Fatalf("dispatched shuttle = %v", first)
		}
		// The shuttle starts at the store it loads at, so the engine-dispatched
		// plan must report LOADING, not TO_STORE.
		if first["state"] != "LOADING" {
			t.Fatalf("engine-dispatched loading shuttle state = %v", first["state"])
		}

		// Let the shuttle drive to the store, load and reach the stand. Node
		// clears taskId and cargo at that point, so the returning shuttle no
		// longer advertises the delivered position.
		for i := 0; i < 12000; i++ {
			planRoom.Host.Tick()
		}
		st := planRoom.Host.State()
		found := false
		for _, c := range st.Couriers {
			if c.TaskID == "CALL-PLAN-1" {
				t.Fatalf("delivered shuttle still holds task: %+v", c)
			}
			if c.Cargo != nil && c.Cargo.PartName == partName {
				t.Fatalf("delivered shuttle still advertises cargo: %+v", c)
			}
			if c.Status == "RETURNING" || c.Status == "IDLE" {
				found = true
			}
		}
		if !found {
			t.Fatalf("no returning shuttle after delivery: %+v", st.Couriers)
		}
		var plan *engine.PartPlan
		for i := range st.Tasks {
			if st.Tasks[i].ID == "CALL-PLAN-1" {
				plan = st.Tasks[i].PartPlan
			}
		}
		if plan == nil || !plan.Delivered {
			t.Fatalf("delivery did not mark the plan delivered: %+v", plan)
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/deliveries?callId=CALL-PLAN-1", planToken, nil, nil)
		if len(v1PartsTestArray(t, v1Body(t, rec), "items")) != 0 {
			t.Fatalf("delivered plan still open: %s", rec.Body.String())
		}
	})

	t.Run("tick logistics", func(t *testing.T) {
		tickRoom, tickToken := v1SVRoom(t, d, "PARTS4", 10, 20, nil)
		rec := v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", tickToken, nil, map[string]any{
			"items": []any{
				map[string]any{"store": "AK_4", "partName": partName, "qty": 0},
				map[string]any{"store": "AK_1", "partName": partName, "qty": 0},
			},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("zero stock = %d: %s", rec.Code, rec.Body.String())
		}
		for i := 0; i < 40000; i++ {
			tickRoom.Host.Tick()
		}
		rec = v1Req(t, h, http.MethodGet, partPath, tickToken, nil, nil)
		if v1Body(t, rec)["total"].(float64) <= 0 {
			t.Fatalf("restock incoming never arrived: %s", rec.Body.String())
		}

		missing := "деталь без склада"
		rec = v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", tickToken, nil, map[string]any{
			"items": []any{
				map[string]any{"store": "AK_4", "partName": missing, "qty": 0},
				map[string]any{"store": "AK_1", "partName": missing, "qty": 0},
			},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("zero missing stock = %d: %s", rec.Code, rec.Body.String())
		}
		v1Dispatch(t, tickRoom, `{"type":"`+string(engine.CmdCreateCall)+`","task":{
			"id":"CALL-ORDER-TIMEOUT","standId":"STAND_2","standLabel":"Стоянка 2",
			"aircraftType":"Airbus A320-200","categoryCode":"B1","priority":"ROUTINE","status":"DISPATCHED",
			"part":{"name":"`+missing+`"},
			"partPlan":{"mode":"ORDER","partName":"`+missing+`","partEtaMin":0.1,
				"crewEtaMin":1,"readyEtaMin":0.1,"delivered":false,
				"explanation":"ожидает поставку","plannedAtSimSec":900}
		}}`)
		tickRoom.Host.Tick()
		st := tickRoom.Host.State()
		var plan *engine.PartPlan
		for i := range st.Tasks {
			if st.Tasks[i].ID == "CALL-ORDER-TIMEOUT" {
				plan = st.Tasks[i].PartPlan
			}
		}
		if plan == nil || !plan.Delivered {
			t.Fatalf("overdue ORDER was not delivered manually: %+v", plan)
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/deliveries?callId=CALL-ORDER-TIMEOUT", tickToken, nil, nil)
		if len(v1PartsTestArray(t, v1Body(t, rec), "items")) != 0 {
			t.Fatalf("delivered ORDER still open: %s", rec.Body.String())
		}
	})

	t.Run("reservation last unit", func(t *testing.T) {
		resRoom, resToken := v1SVRoom(t, d, "PARTS5", 10, 20, []map[string]any{{
			"id": "ZIP-1", "label": "шаттл ЗИП-1", "storeId": "AK_4",
			"x": 21.53, "y": 17.29, "status": "IDLE",
		}})
		rec := v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", resToken, nil, map[string]any{
			"items": []any{
				map[string]any{"store": "AK_4", "partName": partName, "qty": 1},
				map[string]any{"store": "AK_1", "partName": partName, "qty": 0},
			},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("reservation stock = %d: %s", rec.Code, rec.Body.String())
		}
		callJSON := func(id string) string {
			return `{"type":"` + string(engine.CmdCreateCall) + `","task":{
				"id":"` + id + `","standId":"STAND_2","standLabel":"Стоянка 2",
				"aircraftType":"Airbus A320-200","categoryCode":"B1","priority":"URGENT","status":"DISPATCHED",
				"part":{"name":"` + partName + `"},
				"crew":[{"workerId":"w-b1","workerName":"Иван","categoryCode":"B1","etaMinutes":5}],
				"slaLimitMinutes":15,"createdAtSimSec":1000
			}}`
		}
		v1Dispatch(t, resRoom, callJSON("CALL-A"))
		v1Dispatch(t, resRoom, callJSON("CALL-B"))
		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/deliveries?state=all", resToken, nil, nil)
		deliveries := v1PartsTestArray(t, v1Body(t, rec), "items")
		a := v1PartsTestFind(t, deliveries, "callId", "CALL-A")
		b := v1PartsTestFind(t, deliveries, "callId", "CALL-B")
		if a["delivery"] != "COURIER" || b["delivery"] != "ORDER" {
			t.Fatalf("last unit was not serialised: A=%v B=%v", a["delivery"], b["delivery"])
		}
		rec = v1Req(t, h, http.MethodGet, partPath, resToken, nil, nil)
		if v1PartsTestStoreQty(t, v1Body(t, rec), "AK_4") != 0 {
			t.Fatalf("last unit was not reserved: %s", rec.Body.String())
		}
	})

	t.Run("queued retry after shuttle free", func(t *testing.T) {
		retryRoom, retryToken := v1SVRoom(t, d, "PARTS8", 10, 20, []map[string]any{{
			"id": "ZIP-1", "label": "шаттл ЗИП-1", "storeId": "AK_4",
			"x": 21.53, "y": 17.29, "status": "IDLE",
		}})
		rec := v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", retryToken, nil, map[string]any{
			"items": []any{
				map[string]any{"store": "AK_4", "partName": partName, "qty": 5},
				map[string]any{"store": "AK_1", "partName": partName, "qty": 0},
			},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("retry stock = %d: %s", rec.Code, rec.Body.String())
		}
		callJSON := func(id string) string {
			return `{"type":"` + string(engine.CmdCreateCall) + `","task":{
				"id":"` + id + `","standId":"STAND_2","standLabel":"Стоянка 2",
				"aircraftType":"Airbus A320-200","categoryCode":"B1","priority":"URGENT","status":"DISPATCHED",
				"part":{"name":"` + partName + `"},
				"crew":[{"workerId":"w-b1","workerName":"Иван","categoryCode":"B1","etaMinutes":5}],
				"slaLimitMinutes":15,"createdAtSimSec":1000
			}}`
		}
		v1Dispatch(t, retryRoom, callJSON("CALL-Q1"))
		v1Dispatch(t, retryRoom, callJSON("CALL-Q2"))
		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/deliveries?state=all", retryToken, nil, nil)
		deliveries := v1PartsTestArray(t, v1Body(t, rec), "items")
		q1 := v1PartsTestFind(t, deliveries, "callId", "CALL-Q1")
		q2 := v1PartsTestFind(t, deliveries, "callId", "CALL-Q2")
		if q1["delivery"] != "COURIER" || q2["delivery"] != "QUEUED" {
			t.Fatalf("second call did not queue: Q1=%v Q2=%v", q1["delivery"], q2["delivery"])
		}
		for i := 0; i < 20000; i++ {
			retryRoom.Host.Tick()
		}
		st := retryRoom.Host.State()
		var retried *engine.PartPlan
		for i := range st.Tasks {
			if st.Tasks[i].ID == "CALL-Q2" {
				retried = st.Tasks[i].PartPlan
			}
		}
		if retried == nil || retried.Mode != "COURIER" {
			t.Fatalf("QUEUED call was not retried after the shuttle freed: %+v", retried)
		}
	})

	t.Run("cancel releases reservation", func(t *testing.T) {
		cancelRoom, cancelToken := v1SVRoom(t, d, "PARTS6", 10, 20, []map[string]any{{
			"id": "ZIP-1", "label": "шаттл ЗИП-1", "storeId": "AK_4",
			"x": 21.53, "y": 17.29, "status": "IDLE",
		}})
		rec := v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", cancelToken, nil, map[string]any{
			"items": []any{
				map[string]any{"store": "AK_4", "partName": partName, "qty": 1},
				map[string]any{"store": "AK_1", "partName": partName, "qty": 0},
			},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("cancel stock = %d: %s", rec.Code, rec.Body.String())
		}
		v1Dispatch(t, cancelRoom, `{"type":"`+string(engine.CmdCreateCall)+`","task":{
			"id":"CALL-CANCEL","standId":"STAND_2","standLabel":"Стоянка 2",
			"aircraftType":"Airbus A320-200","categoryCode":"B1","priority":"URGENT","status":"DISPATCHED",
			"part":{"name":"`+partName+`"},
			"crew":[{"workerId":"w-b1","workerName":"Иван","categoryCode":"B1","etaMinutes":5}],
			"slaLimitMinutes":15,"createdAtSimSec":1000
		}}`)
		rec = v1Req(t, h, http.MethodGet, partPath, cancelToken, nil, nil)
		if v1PartsTestStoreQty(t, v1Body(t, rec), "AK_4") != 0 {
			t.Fatalf("plan did not reserve the last unit: %s", rec.Body.String())
		}
		v1Dispatch(t, cancelRoom, `{"type":"CANCEL_CALL","taskId":"CALL-CANCEL","reason":"тест"}`)
		rec = v1Req(t, h, http.MethodGet, partPath, cancelToken, nil, nil)
		if v1PartsTestStoreQty(t, v1Body(t, rec), "AK_4") != 1 {
			t.Fatalf("cancel did not release the reservation: %s", rec.Body.String())
		}
	})

	t.Run("complete issues reservation", func(t *testing.T) {
		compRoom, compToken := v1SVRoom(t, d, "PARTS7", 10, 20, []map[string]any{{
			"id": "ZIP-1", "label": "шаттл ЗИП-1", "storeId": "AK_4",
			"x": 21.53, "y": 17.29, "status": "IDLE",
		}})
		rec := v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", compToken, nil, map[string]any{
			"items": []any{
				map[string]any{"store": "AK_4", "partName": partName, "qty": 1},
				map[string]any{"store": "AK_1", "partName": partName, "qty": 0},
			},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("complete stock = %d: %s", rec.Code, rec.Body.String())
		}
		v1Dispatch(t, compRoom, `{"type":"`+string(engine.CmdCreateCall)+`","task":{
			"id":"CALL-COMPLETE","standId":"STAND_2","standLabel":"Стоянка 2",
			"aircraftType":"Airbus A320-200","categoryCode":"B1","priority":"URGENT","status":"AWAITING_CLOSE",
			"part":{"name":"`+partName+`"},
			"crew":[{"workerId":"w-b1","workerName":"Иван","categoryCode":"B1","etaMinutes":5}],
			"slaLimitMinutes":15,"createdAtSimSec":1000
		}}`)
		v1Dispatch(t, compRoom, `{"type":"APPROVE_COMPLETION","taskId":"CALL-COMPLETE","by":"тест"}`)
		st := compRoom.Host.State()
		if st.PartsStock == nil || st.PartsStock.Issued["AK_4"][partName] != 1 {
			t.Fatalf("completion did not issue the part: %+v", st.PartsStock)
		}
		if _, stillReserved := st.PartsStock.Reserved["CALL-COMPLETE"]; stillReserved {
			t.Fatalf("completion left the reservation behind: %+v", st.PartsStock.Reserved)
		}
	})

	t.Run("idempotency panic safety", func(t *testing.T) {
		dd := &deps{Deps: d}
		rec1 := httptest.NewRecorder()
		req1 := httptest.NewRequest(http.MethodPost, "/api/v1/parts/stock/movements", nil)
		req1.Header.Set("Idempotency-Key", "panic-key-1")
		panicked := false
		func() {
			defer func() {
				if recover() != nil {
					panicked = true
				}
			}()
			dd.v1Idempotent(rec1, req1, auth.Claims{Login: "lead"}, func() (int, any, bool) {
				panic("boom")
			})
		}()
		if !panicked {
			t.Fatal("handler panic was swallowed")
		}

		rec2 := httptest.NewRecorder()
		req2 := httptest.NewRequest(http.MethodPost, "/api/v1/parts/stock/movements", nil)
		req2.Header.Set("Idempotency-Key", "panic-key-1")
		done := make(chan struct{})
		var calls int32
		go func() {
			defer close(done)
			dd.v1Idempotent(rec2, req2, auth.Claims{Login: "lead"}, func() (int, any, bool) {
				atomic.AddInt32(&calls, 1)
				return http.StatusOK, map[string]any{"applied": 1}, true
			})
		}()
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Fatal("same-key request blocked after a panic")
		}
		if calls != 1 || rec2.Code != http.StatusOK {
			t.Fatalf("second request after panic = %d calls=%d body=%s", rec2.Code, calls, rec2.Body.String())
		}
	})

	t.Run("planned time roundtrip", func(t *testing.T) {
		valid := engine.PartPlan{Mode: "ORDER", PlannedAtSimSec: 0, PlannedAtValid: true}
		raw, err := json.Marshal(valid)
		if err != nil {
			t.Fatal(err)
		}
		var back engine.PartPlan
		if err := json.Unmarshal(raw, &back); err != nil {
			t.Fatal(err)
		}
		if !back.PlannedAtValid || back.PlannedAtSimSec != 0 {
			t.Fatalf("valid plannedAtSimSec did not survive: %+v", back)
		}
		legacy := engine.PartPlan{Mode: "ORDER"}
		raw, err = json.Marshal(legacy)
		if err != nil {
			t.Fatal(err)
		}
		var legacyBack engine.PartPlan
		if err := json.Unmarshal(raw, &legacyBack); err != nil {
			t.Fatal(err)
		}
		if legacyBack.PlannedAtValid {
			t.Fatalf("missing plannedAtSimSec was invented: %s", raw)
		}
	})

	t.Run("loading approach", func(t *testing.T) {
		approachRoom, approachToken := v1SVRoom(t, d, "PARTS9", 10, 20, []map[string]any{{
			"id": "ZIP-1", "label": "шаттл ЗИП-1", "storeId": "AK_4",
			"x": 10, "y": 20, "status": "IDLE",
		}})
		rec := v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", approachToken, nil, map[string]any{
			"items": []any{
				map[string]any{"store": "AK_4", "partName": partName, "qty": 2},
				map[string]any{"store": "AK_1", "partName": partName, "qty": 0},
			},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("approach stock = %d: %s", rec.Code, rec.Body.String())
		}
		v1Dispatch(t, approachRoom, `{"type":"`+string(engine.CmdCreateCall)+`","task":{
			"id":"CALL-APPROACH","standId":"STAND_2","standLabel":"Стоянка 2",
			"aircraftType":"Airbus A320-200","categoryCode":"B1","priority":"URGENT","status":"DISPATCHED",
			"part":{"name":"`+partName+`"},
			"crew":[{"workerId":"w-b1","workerName":"Иван","categoryCode":"B1","etaMinutes":5}],
			"slaLimitMinutes":15,"createdAtSimSec":1000
		}}`)
		initial := approachRoom.Host.State().Couriers[0]
		if initial.LoadAtIndex == nil || *initial.LoadAtIndex <= 0 {
			t.Fatalf("courier away from its store must load at store waypoint (> 0): %+v", initial)
		}
		if v1CourierPhase(initial) != "TO_STORE" {
			t.Fatalf("initial phase = %s, want TO_STORE", v1CourierPhase(initial))
		}
		loading := false
		for i := 0; i < 12000; i++ {
			approachRoom.Host.Tick()
			state := approachRoom.Host.State()
			if len(state.Couriers) > 0 && v1CourierPhase(state.Couriers[0]) == "LOADING" {
				loading = true
				break
			}
		}
		if !loading {
			t.Fatalf("loading phase never reached while driving to the store")
		}
	})

	t.Run("courier speed not double scaled", func(t *testing.T) {
		speedRoom, _ := v1PartsSpeedRoom(t, d, "PARTS10")
		speedRoom.Host.Tick()
		after := speedRoom.Host.State().Couriers[0].X
		// speed 0.01 %/sim-sec * (0.1 real sec * SimSpeed 2) = 0.002 %.
		// Double scaling would move 0.004 %.
		if math.Abs(after-0.002) > 0.0006 {
			t.Fatalf("courier moved %.6f%%, want ~0.002%% (double SimSpeed scaling)", after)
		}
	})

	t.Run("closure completion releases part", func(t *testing.T) {
		closureRoom, closureToken := v1SVRoom(t, d, "PARTS11", 10, 20, []map[string]any{{
			"id": "ZIP-1", "label": "шаттл ЗИП-1", "storeId": "AK_4",
			"x": 21.53, "y": 17.29, "status": "IDLE",
		}})
		rec := v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", closureToken, nil, map[string]any{
			"items": []any{
				map[string]any{"store": "AK_4", "partName": partName, "qty": 1},
				map[string]any{"store": "AK_1", "partName": partName, "qty": 0},
			},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("closure stock = %d: %s", rec.Code, rec.Body.String())
		}
		v1Dispatch(t, closureRoom, `{"type":"`+string(engine.CmdCreateCall)+`","task":{
			"id":"CALL-CLOSURE","standId":"STAND_2","standLabel":"Стоянка 2",
			"aircraftType":"Airbus A320-200","categoryCode":"B1","priority":"URGENT","status":"WORKING",
			"closure":"NO_FAULT","part":{"name":"`+partName+`"},
			"crew":[{"workerId":"w-b1","workerName":"Иван","categoryCode":"B1","etaMinutes":5}],
			"slaLimitMinutes":15,"createdAtSimSec":1000
		}}`)
		st := closureRoom.Host.State()
		if st.PartsStock == nil || st.PartsStock.Reserved["CALL-CLOSURE"] == nil {
			t.Fatalf("closure plan did not reserve the part: %+v", st.PartsStock)
		}
		closureRoom.Host.Tick()
		st = closureRoom.Host.State()
		if st.PartsStock.Issued["AK_4"][partName] != 0 {
			t.Fatalf("closure completion issued the part: %+v", st.PartsStock.Issued)
		}
		if _, reserved := st.PartsStock.Reserved["CALL-CLOSURE"]; reserved {
			t.Fatalf("closure completion kept the reservation: %+v", st.PartsStock.Reserved)
		}
		rec = v1Req(t, h, http.MethodGet, partPath, closureToken, nil, nil)
		if v1PartsTestStoreQty(t, v1Body(t, rec), "AK_4") != 1 {
			t.Fatalf("closure part was not returned to stock: %s", rec.Body.String())
		}
		for _, c := range st.Couriers {
			if c.TaskID == "CALL-CLOSURE" || c.Cargo != nil {
				t.Fatalf("closure completion did not send the courier home: %+v", c)
			}
		}
	})

	t.Run("tool reservations", func(t *testing.T) {
		toolName := "тестер топливомера"
		toolRoom, toolToken := v1SVRoom(t, d, "PARTS12", 10, 20, []map[string]any{{
			"id": "ZIP-1", "label": "шаттл ЗИП-1", "storeId": "AK_4",
			"x": 21.53, "y": 17.29, "status": "IDLE",
		}})
		rec := v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", toolToken, nil, map[string]any{
			"items": []any{
				map[string]any{"store": "AK_4", "partName": toolName, "qty": 2},
				map[string]any{"store": "AK_1", "partName": toolName, "qty": 0},
			},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("tool stock = %d: %s", rec.Code, rec.Body.String())
		}
		v1Dispatch(t, toolRoom, `{"type":"`+string(engine.CmdCreateCall)+`","task":{
			"id":"CALL-TOOL","standId":"STAND_2","standLabel":"Стоянка 2",
			"aircraftType":"Airbus A320-200","categoryCode":"B2","priority":"ROUTINE","status":"AWAITING_CLOSE",
			"tool":{"name":"`+toolName+`"},
			"crew":[{"workerId":"w-b1","workerName":"Иван","categoryCode":"B2","etaMinutes":5}],
			"slaLimitMinutes":15,"createdAtSimSec":1000
		}}`)
		st := toolRoom.Host.State()
		var reserved v1PartsTestReservation
		if json.Unmarshal(st.PartsStock.Reserved["CALL-TOOL"], &reserved) != nil || !reserved.Tool ||
			reserved.PartName != toolName || st.PartsStock.Reserved["CALL-TOOL#tool"] != nil {
			t.Fatalf("tool-only reservation = %+v / %+v", st.PartsStock.Reserved, reserved)
		}
		v1Dispatch(t, toolRoom, `{"type":"APPROVE_COMPLETION","taskId":"CALL-TOOL","by":"тест"}`)
		st = toolRoom.Host.State()
		if st.PartsStock.Issued["AK_4"][toolName] != 0 {
			t.Fatalf("tool was written off at completion: %+v", st.PartsStock.Issued)
		}
		if _, ok := st.PartsStock.Reserved["CALL-TOOL"]; ok {
			t.Fatalf("tool reservation not released: %+v", st.PartsStock.Reserved)
		}

		partToolRoom, partToolToken := v1SVRoom(t, d, "PARTS13", 10, 20, []map[string]any{{
			"id": "ZIP-1", "label": "шаттл ЗИП-1", "storeId": "AK_4",
			"x": 21.53, "y": 17.29, "status": "IDLE",
		}})
		rec = v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", partToolToken, nil, map[string]any{
			"items": []any{
				map[string]any{"store": "AK_4", "partName": partName, "qty": 2},
				map[string]any{"store": "AK_1", "partName": partName, "qty": 0},
				map[string]any{"store": "AK_4", "partName": toolName, "qty": 2},
				map[string]any{"store": "AK_1", "partName": toolName, "qty": 0},
			},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("part+tool stock = %d: %s", rec.Code, rec.Body.String())
		}
		v1Dispatch(t, partToolRoom, `{"type":"`+string(engine.CmdCreateCall)+`","task":{
			"id":"CALL-PART-TOOL","standId":"STAND_2","standLabel":"Стоянка 2",
			"aircraftType":"Airbus A320-200","categoryCode":"B2","priority":"ROUTINE","status":"AWAITING_CLOSE",
			"part":{"name":"`+partName+`"},"tool":{"name":"`+toolName+`"},
			"crew":[{"workerId":"w-b1","workerName":"Иван","categoryCode":"B2","etaMinutes":5}],
			"slaLimitMinutes":15,"createdAtSimSec":1000
		}}`)
		st = partToolRoom.Host.State()
		var partRes v1PartsTestReservation
		var kitRes v1PartsTestReservation
		if json.Unmarshal(st.PartsStock.Reserved["CALL-PART-TOOL"], &partRes) != nil || partRes.Tool {
			t.Fatalf("part reservation = %+v", partRes)
		}
		if json.Unmarshal(st.PartsStock.Reserved["CALL-PART-TOOL#tool"], &kitRes) != nil || !kitRes.Tool ||
			kitRes.PartName != toolName {
			t.Fatalf("kit reservation = %+v / %+v", st.PartsStock.Reserved, kitRes)
		}
		v1Dispatch(t, partToolRoom, `{"type":"APPROVE_COMPLETION","taskId":"CALL-PART-TOOL","by":"тест"}`)
		st = partToolRoom.Host.State()
		if st.PartsStock.Issued["AK_4"][partName] != 1 {
			t.Fatalf("part was not issued at completion: %+v", st.PartsStock.Issued)
		}
		if st.PartsStock.Issued["AK_4"][toolName] != 0 {
			t.Fatalf("kit was written off at completion: %+v", st.PartsStock.Issued)
		}
	})

	t.Run("missing planned time", func(t *testing.T) {
		legacyRoom, legacyToken := v1SVRoom(t, d, "PARTS14", 10, 20, []map[string]any{{
			"id": "ZIP-1", "label": "шаттл ЗИП-1", "storeId": "AK_4",
			"x": 21.53, "y": 17.29, "status": "DELIVERING", "taskId": "BUSY",
			"pathWaypoints": []any{map[string]any{"x": 21.53, "y": 17.29}},
		}})
		missing := "деталь без времени"
		rec := v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", legacyToken, nil, map[string]any{
			"items": []any{
				map[string]any{"store": "AK_4", "partName": missing, "qty": 0},
				map[string]any{"store": "AK_1", "partName": missing, "qty": 0},
			},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("legacy stock = %d: %s", rec.Code, rec.Body.String())
		}
		v1Dispatch(t, legacyRoom, `{"type":"`+string(engine.CmdCreateCall)+`","task":{
			"id":"CALL-LEGACY-ORDER","standId":"STAND_2","standLabel":"Стоянка 2",
			"aircraftType":"Airbus A320-200","categoryCode":"B1","priority":"ROUTINE","status":"DISPATCHED",
			"part":{"name":"`+missing+`"},
			"partPlan":{"mode":"ORDER","partName":"`+missing+`","partEtaMin":0.1,
				"crewEtaMin":1,"readyEtaMin":0.1,"delivered":false,"explanation":"без времени"}
		}}`)
		v1Dispatch(t, legacyRoom, `{"type":"`+string(engine.CmdCreateCall)+`","task":{
			"id":"CALL-LEGACY-QUEUED","standId":"STAND_2","standLabel":"Стоянка 2",
			"aircraftType":"Airbus A320-200","categoryCode":"B1","priority":"ROUTINE","status":"DISPATCHED",
			"part":{"name":"`+missing+`"},
			"partPlan":{"mode":"QUEUED","partName":"`+missing+`","partEtaMin":0.1,
				"crewEtaMin":1,"readyEtaMin":0.1,"delivered":false,"explanation":"без времени"}
		}}`)
		for i := 0; i < 10; i++ {
			legacyRoom.Host.Tick()
		}
		st := legacyRoom.Host.State()
		for _, id := range []string{"CALL-LEGACY-ORDER", "CALL-LEGACY-QUEUED"} {
			var plan *engine.PartPlan
			for i := range st.Tasks {
				if st.Tasks[i].ID == id {
					plan = st.Tasks[i].PartPlan
				}
			}
			if plan != nil && plan.Delivered {
				t.Fatalf("%s without plannedAtSimSec was treated as overdue", id)
			}
		}
	})

	t.Run("qty plus held", func(t *testing.T) {
		_, stockToken := v1PartsStockRoom(t, d, "PARTS3")
		heldPart := "деталь с резервом"
		rec := v1Req(t, h, http.MethodPut, "/api/v1/parts/stock", stockToken, nil, map[string]any{
			"items": []any{map[string]any{"store": "AK_4", "partName": heldPart, "qty": 5}},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("PUT held stock = %d: %s", rec.Code, rec.Body.String())
		}
		rec = v1Req(t, h, http.MethodGet, "/api/v1/parts/items/"+url.PathEscape(heldPart), stockToken, nil, nil)
		item := v1Body(t, rec)
		if v1PartsTestStoreQty(t, item, "AK_4") != 5 {
			t.Fatalf("qty+held must expose the reported remainder: %s", rec.Body.String())
		}
	})

	t.Run("concurrent idempotency", func(t *testing.T) {
		dd := &deps{Deps: d}
		var calls int32
		entered := make(chan struct{})
		release := make(chan struct{})
		fn := func() (int, any, bool) {
			if atomic.AddInt32(&calls, 1) == 1 {
				close(entered)
				<-release
			}
			return http.StatusOK, map[string]any{"applied": 1}, true
		}
		newReq := func() (*httptest.ResponseRecorder, *http.Request) {
			rec := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodPost, "/api/v1/parts/stock/movements", nil)
			req.Header.Set("Idempotency-Key", "concurrent-move-1")
			return rec, req
		}
		rec1, req1 := newReq()
		rec2, req2 := newReq()
		firstDone := make(chan struct{})
		go func() {
			defer close(firstDone)
			dd.v1Idempotent(rec1, req1, auth.Claims{Login: "lead"}, fn)
		}()
		<-entered
		secondDone := make(chan struct{})
		go func() {
			defer close(secondDone)
			dd.v1Idempotent(rec2, req2, auth.Claims{Login: "lead"}, fn)
		}()
		select {
		case <-secondDone:
			t.Fatal("concurrent retry returned before the first request finished")
		case <-time.After(100 * time.Millisecond):
		}
		close(release)
		<-firstDone
		<-secondDone
		if atomic.LoadInt32(&calls) != 1 {
			t.Fatalf("handler ran %d times, want 1", calls)
		}
		if rec2.Header().Get("idempotency-replayed") != "true" {
			t.Fatalf("concurrent retry was not replayed: %d %s", rec2.Code, rec2.Body.String())
		}
	})
}
