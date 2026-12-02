package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/url"
	"testing"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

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
		items := v1PartsTestArray(t, body, "items")
		if len(items) == 0 {
			t.Fatalf("parts.items is empty: %s", rec.Body.String())
		}
		shuttles := v1PartsTestArray(t, body, "shuttles")
		if len(shuttles) != 1 {
			t.Fatalf("parts.shuttles = %v", shuttles)
		}
		shuttle, _ := shuttles[0].(map[string]any)
		if shuttle["id"] != "ZIP-1" || shuttle["state"] != "IDLE" || shuttle["homeStore"] != "АК-СЗ" {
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
	})
}
