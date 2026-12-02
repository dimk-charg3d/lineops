package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
)

func v1Req(t *testing.T, h http.Handler, method, path, token string, headers map[string]string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func v1Body(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %d: %v (%s)", rec.Code, err, rec.Body.String())
	}
	return body
}

func TestV1IdentityRequiresAuthAndReturnsShapes(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 20
	d.Snapshot = []byte(DefaultSnapshot)
	h := NewRouter(d)

	// Every group route rejects an anonymous caller with Node's error envelope.
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/api/v1/me"},
		{http.MethodGet, "/api/v1/reference"},
		{http.MethodGet, "/api/v1/shift"},
		{http.MethodGet, "/api/v1/shift/report"},
		{http.MethodGet, "/api/v1/shift/journal"},
		{http.MethodGet, "/api/v1/shifts"},
		{http.MethodGet, "/api/v1/shifts/ABCD/journal"},
		{http.MethodGet, "/api/v1/regulation"},
		{http.MethodGet, "/api/v1/vehicle-parks"},
	} {
		rec := v1Req(t, h, tc.method, tc.path, "", nil, nil)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s = %d, want 401", tc.method, tc.path, rec.Code)
		}
		body := v1Body(t, rec)
		if body["error"] != "unauthorized" {
			t.Fatalf("%s %s error = %v", tc.method, tc.path, body["error"])
		}
		if body["requestId"] == "" {
			t.Fatalf("%s %s has no requestId", tc.method, tc.path)
		}
	}

	// A real room, created through the same route the desk uses.
	lead := doJSONReq(t, h, http.MethodPost, "/api/register", "", map[string]any{
		"login": "lead", "password": "password1", "role": "SHIFT_LEAD", "create": true, "pin": "2468",
	})
	if lead.Code != http.StatusOK {
		t.Fatalf("register lead = %d: %s", lead.Code, lead.Body.String())
	}
	leadBody := v1Body(t, lead)
	token, _ := leadBody["token"].(string)
	room, _ := leadBody["room"].(string)
	if token == "" || room == "" {
		t.Fatalf("lead registration = %v", leadBody)
	}

	// /me: token identity.
	rec := v1Req(t, h, http.MethodGet, "/api/v1/me", token, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("me = %d: %s", rec.Code, rec.Body.String())
	}
	me := v1Body(t, rec)
	if me["kind"] != "token" || me["shift"] != room || me["name"] != "lead" {
		t.Fatalf("me = %v", me)
	}
	if me["airport"] == "" {
		t.Fatalf("me.airport is empty: %v", me)
	}
	scopes, _ := me["scopes"].([]any)
	if len(scopes) == 0 {
		t.Fatalf("me.scopes = %v", me["scopes"])
	}

	// /reference: Node's reference dictionary shape.
	rec = v1Req(t, h, http.MethodGet, "/api/v1/reference", token, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("reference = %d: %s", rec.Code, rec.Body.String())
	}
	refs := v1Body(t, rec)
	callStates, _ := refs["callStates"].([]any)
	if len(callStates) != 10 {
		t.Fatalf("reference.callStates = %v", refs["callStates"])
	}
	eventTypes, _ := refs["eventTypes"].([]any)
	foundRisk := false
	for _, v := range eventTypes {
		if v == "sla.risk" {
			foundRisk = true
		}
	}
	if !foundRisk {
		t.Fatalf("reference.eventTypes missing sla.risk: %v", eventTypes)
	}
	if systems, _ := refs["faultSystems"].([]any); len(systems) <= 3 {
		t.Fatalf("reference.faultSystems = %v", refs["faultSystems"])
	}
	if stores, _ := refs["stores"].([]any); len(stores) == 0 {
		t.Fatalf("reference.stores is empty")
	}
	if bases, _ := refs["bases"].([]any); len(bases) == 0 {
		t.Fatalf("reference.bases is empty")
	}

	// /shift: summary shape for a room member.
	rec = v1Req(t, h, http.MethodGet, "/api/v1/shift", token, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("shift = %d: %s", rec.Code, rec.Body.String())
	}
	shift := v1Body(t, rec)
	if shift["shift"] != room || shift["airport"] != me["airport"] {
		t.Fatalf("shift = %v", shift)
	}
	if _, ok := shift["calls"].(map[string]any); !ok {
		t.Fatalf("shift.calls = %v", shift["calls"])
	}
	if _, ok := shift["anomalies"].(map[string]any); !ok {
		t.Fatalf("shift.anomalies = %v", shift["anomalies"])
	}
	if _, ok := shift["workers"].(map[string]any); !ok {
		t.Fatalf("shift.workers = %v", shift["workers"])
	}

	rec = v1Req(t, h, http.MethodGet, "/api/v1/shift/report", token, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("shift/report = %d: %s", rec.Code, rec.Body.String())
	}
	report := v1Body(t, rec)
	if report["shift"] != room {
		t.Fatalf("shift/report.shift = %v", report["shift"])
	}
	if calls, ok := report["calls"].(map[string]any); !ok || calls["total"] == nil {
		t.Fatalf("shift/report.calls = %v", report["calls"])
	}
	if _, has := report["closedReason"]; has {
		t.Fatalf("live shift report leaked closedReason: %v", report)
	}

	// A second room makes cross-room access meaningful; the token belongs to
	// the first room, so x-room pointing at the other one is forbidden.
	lead2 := doJSONReq(t, h, http.MethodPost, "/api/register", "", map[string]any{
		"login": "lead2", "password": "password1", "role": "SHIFT_LEAD", "create": true, "pin": "3579",
	})
	if lead2.Code != http.StatusOK {
		t.Fatalf("register lead2 = %d: %s", lead2.Code, lead2.Body.String())
	}
	room2, _ := v1Body(t, lead2)["room"].(string)
	if room2 == "" || room2 == room {
		t.Fatalf("second room = %q, first = %q", room2, room)
	}
	rec = v1Req(t, h, http.MethodGet, "/api/v1/shift", token, map[string]string{"x-room": room2}, nil)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("foreign x-room = %d, want 403", rec.Code)
	}
	if body := v1Body(t, rec); body["error"] != "forbidden" {
		t.Fatalf("foreign x-room error = %v", body["error"])
	}

	// Regulation: values + parameter limits, PATCH clamps like Node.
	rec = v1Req(t, h, http.MethodGet, "/api/v1/regulation", token, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("regulation = %d: %s", rec.Code, rec.Body.String())
	}
	reg := v1Body(t, rec)
	values, _ := reg["values"].(map[string]any)
	if values["slaMinutes"] != float64(15) {
		t.Fatalf("regulation.values.slaMinutes = %v", values["slaMinutes"])
	}
	params, _ := reg["params"].([]any)
	slaParam := findV1Param(params, "slaMinutes")
	if slaParam == nil || slaParam["kind"] != "number" || slaParam["min"] != float64(5) || slaParam["max"] != float64(60) {
		t.Fatalf("regulation slaMinutes param = %v", slaParam)
	}
	rec = v1Req(t, h, http.MethodPatch, "/api/v1/regulation", token, nil, map[string]any{"slaMinutes": 20})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch regulation = %d: %s", rec.Code, rec.Body.String())
	}
	values, _ = v1Body(t, rec)["values"].(map[string]any)
	if values["slaMinutes"] != float64(20) {
		t.Fatalf("patched slaMinutes = %v", values["slaMinutes"])
	}
	rec = v1Req(t, h, http.MethodPatch, "/api/v1/regulation", token, nil, map[string]any{"slaMinutes": 9999})
	values, _ = v1Body(t, rec)["values"].(map[string]any)
	if values["slaMinutes"] != float64(60) {
		t.Fatalf("clamped slaMinutes = %v", values["slaMinutes"])
	}
	rec = v1Req(t, h, http.MethodPatch, "/api/v1/regulation", token, nil, map[string]any{"nope": 1})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("unknown regulation key = %d, want 400", rec.Code)
	}
	detail, _ := v1Body(t, rec)["detail"].(map[string]any)
	unknown, _ := detail["unknown"].([]any)
	if len(unknown) != 1 || unknown[0] != "nope" {
		t.Fatalf("bad_regulation detail = %v", v1Body(t, rec)["detail"])
	}

	// Vehicle parks: list envelope and capacity update.
	rec = v1Req(t, h, http.MethodGet, "/api/v1/vehicle-parks", token, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("vehicle-parks = %d: %s", rec.Code, rec.Body.String())
	}
	parks := v1Body(t, rec)
	items, _ := parks["items"].([]any)
	if len(items) == 0 || parks["nextCursor"] != nil {
		t.Fatalf("vehicle-parks = %v", parks)
	}
	first, _ := items[0].(map[string]any)
	parkID, _ := first["id"].(string)
	capacity, _ := first["capacity"].(float64)
	rec = v1Req(t, h, http.MethodPatch, "/api/v1/vehicle-parks", token, nil, map[string]any{
		"items": []any{map[string]any{"id": parkID, "capacity": capacity + 2}},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch vehicle-parks = %d: %s", rec.Code, rec.Body.String())
	}
	changedItems, _ := v1Body(t, rec)["items"].([]any)
	changed, _ := changedItems[0].(map[string]any)
	if changed["id"] != parkID || changed["capacity"] != capacity+2 {
		t.Fatalf("patched park = %v", changed)
	}
	rec = v1Req(t, h, http.MethodPatch, "/api/v1/vehicle-parks", token, nil, map[string]any{
		"items": []any{map[string]any{"id": "нет", "capacity": 1}},
	})
	if rec.Code != http.StatusBadRequest || v1Body(t, rec)["error"] != "unknown_parking" {
		t.Fatalf("unknown parking = %d: %s", rec.Code, rec.Body.String())
	}

	// Weather round-trip and validation.
	rec = v1Req(t, h, http.MethodPut, "/api/v1/shift/weather", token, nil, map[string]any{"mode": "FOG", "source": "АМСГ"})
	if rec.Code != http.StatusOK {
		t.Fatalf("weather = %d: %s", rec.Code, rec.Body.String())
	}
	weather := v1Body(t, rec)
	if weather["mode"] != "FOG" || weather["source"] != "АМСГ" {
		t.Fatalf("weather response = %v", weather)
	}
	rec = v1Req(t, h, http.MethodGet, "/api/v1/shift", token, nil, nil)
	if v1Body(t, rec)["weather"] != "FOG" {
		t.Fatalf("shift.weather = %v", v1Body(t, rec)["weather"])
	}
	rec = v1Req(t, h, http.MethodPut, "/api/v1/shift/weather", token, nil, map[string]any{"mode": "SUN"})
	if rec.Code != http.StatusBadRequest || v1Body(t, rec)["error"] != "bad_weather" {
		t.Fatalf("bad weather = %d: %s", rec.Code, rec.Body.String())
	}

	// Live journal: shape and command text from the same store the desktop uses.
	cmdPayload, _ := json.Marshal(map[string]any{
		"type": "CREATE_CALL",
		"task": map[string]any{"standLabel": "Стоянка 104", "priority": "URGENT", "categoryCode": "B1"},
	})
	now := time.Now().UnixMilli()
	if err := d.Store.AddCommand(store.Command{
		TS: now, SimSec: 100, Actor: "lead", Role: "SHIFT_LEAD", Type: "CREATE_CALL", Payload: cmdPayload, Room: room,
	}); err != nil {
		t.Fatal(err)
	}
	if err := d.Store.AddEvent(store.Event{
		TS: now, Actor: "lead", Type: "room_opened", Data: json.RawMessage(`{"simSec":1}`), Room: room,
	}); err != nil {
		t.Fatal(err)
	}
	rec = v1Req(t, h, http.MethodGet, "/api/v1/shift/journal", token, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("journal = %d: %s", rec.Code, rec.Body.String())
	}
	journal := v1Body(t, rec)
	if journal["total"].(float64) < 2 {
		t.Fatalf("journal.total = %v", journal["total"])
	}
	rows, _ := journal["items"].([]any)
	if len(rows) < 2 {
		t.Fatalf("journal.items = %v", rows)
	}
	sawCommand, sawAt := false, false
	for _, raw := range rows {
		row, _ := raw.(map[string]any)
		if row["kind"] == "command" && row["text"] == "Вызов: Стоянка 104 · URGENT · B1" {
			sawCommand = true
		}
		if at, ok := row["at"].(string); ok {
			if _, err := time.Parse(time.RFC3339Nano, at); err == nil {
				sawAt = true
			}
		}
		if _, bad := row["simSec"]; bad {
			t.Fatalf("journal leaks simSec: %v", row)
		}
	}
	if !sawCommand || !sawAt {
		t.Fatalf("journal rows = %v", rows)
	}
	rec = v1Req(t, h, http.MethodGet, "/api/v1/shift/journal?since=вчера", token, nil, nil)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("bad since = %d, want 400", rec.Code)
	}
	rec = v1Req(t, h, http.MethodGet, "/api/v1/shift/journal?format=csv", token, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("csv journal = %d: %s", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); ct != "text/csv; charset=utf-8" {
		t.Fatalf("csv journal content type = %q", ct)
	}

	// A key sees the same room through x-room, and its scopes gate writes.
	keyRec := doJSONReq(t, h, http.MethodPost, "/api/v1/keys", token, map[string]any{
		"label": "ЦУП", "scopes": []string{"read", "audit:read"},
	})
	if keyRec.Code != http.StatusOK {
		t.Fatalf("create key = %d: %s", keyRec.Code, keyRec.Body.String())
	}
	keyBody := v1Body(t, keyRec)
	key, _ := keyBody["token"].(string)
	if key == "" {
		t.Fatalf("create key = %v", keyBody)
	}
	rec = v1Req(t, h, http.MethodGet, "/api/v1/me", key, map[string]string{"x-room": room}, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("key me = %d: %s", rec.Code, rec.Body.String())
	}
	keyMe := v1Body(t, rec)
	if keyMe["kind"] != "key" || keyMe["name"] != "ЦУП" || keyMe["shift"] != room {
		t.Fatalf("key me = %v", keyMe)
	}
	rec = v1Req(t, h, http.MethodGet, "/api/v1/shift/journal", key, map[string]string{"x-room": room}, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("key journal = %d: %s", rec.Code, rec.Body.String())
	}
	rec = v1Req(t, h, http.MethodPut, "/api/v1/shift/weather", key, map[string]string{"x-room": room}, map[string]any{"mode": "ICE"})
	if rec.Code != http.StatusForbidden || v1Body(t, rec)["error"] != "insufficient_scope" {
		t.Fatalf("key without shift:write = %d: %s", rec.Code, rec.Body.String())
	}

	// Archive: own closed shift is readable, someone else's is not.
	summary, _ := json.Marshal(map[string]any{
		"version":      1,
		"tasks":        map[string]any{"total": 2, "completed": 1, "cancelled": 0},
		"closedReason": "closed_by_desk",
	})
	closedAt := time.Now().UnixMilli()
	if err := d.Store.UpsertRoom(store.Room{
		Code: "CLOSED1", CreatedAt: closedAt - 60_000, LastDeskAt: closedAt,
		ClosedAt: &closedAt, CloseReason: "closed_by_desk", Owner: "lead", Summary: summary,
	}); err != nil {
		t.Fatal(err)
	}
	if err := d.Store.UpsertRoom(store.Room{
		Code: "CLOSED2", CreatedAt: closedAt - 60_000, LastDeskAt: closedAt,
		ClosedAt: &closedAt, CloseReason: "closed_by_desk", Owner: "someone-else",
	}); err != nil {
		t.Fatal(err)
	}
	if err := d.Store.AddEvent(store.Event{TS: closedAt, Actor: "lead", Type: "room_closed", Data: json.RawMessage(`{}`), Room: "CLOSED1"}); err != nil {
		t.Fatal(err)
	}
	rec = v1Req(t, h, http.MethodGet, "/api/v1/shifts", token, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("shifts = %d: %s", rec.Code, rec.Body.String())
	}
	list := v1Body(t, rec)
	listItems, _ := list["items"].([]any)
	if list["nextCursor"] != nil {
		t.Fatalf("shifts.nextCursor = %v, want null", list["nextCursor"])
	}
	foundClosed := false
	for _, raw := range listItems {
		item, _ := raw.(map[string]any)
		if item["code"] == "CLOSED2" {
			t.Fatalf("foreign closed shift leaked into list: %v", item)
		}
		if item["code"] == "CLOSED1" {
			foundClosed = true
			report, _ := item["report"].(map[string]any)
			calls, _ := report["calls"].(map[string]any)
			if calls["total"] != float64(2) {
				t.Fatalf("closed report calls = %v", report["calls"])
			}
			if _, ok := report["closedReason"]; ok {
				t.Fatalf("report leaked closedReason: %v", report)
			}
		}
	}
	if !foundClosed {
		t.Fatalf("own closed shift missing from list: %v", list)
	}
	rec = v1Req(t, h, http.MethodGet, "/api/v1/shifts/CLOSED1", token, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("shifts/CLOSED1 = %d: %s", rec.Code, rec.Body.String())
	}
	one := v1Body(t, rec)
	if one["code"] != "CLOSED1" {
		t.Fatalf("shifts/CLOSED1 = %v", one)
	}
	if _, ok := one["calls"].([]any); !ok {
		t.Fatalf("shifts/CLOSED1 calls = %v", one["calls"])
	}
	rec = v1Req(t, h, http.MethodGet, "/api/v1/shifts/CLOSED2", token, nil, nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("foreign closed shift = %d, want 404", rec.Code)
	}
	rec = v1Req(t, h, http.MethodGet, "/api/v1/shifts/CLOSED1/journal", token, nil, nil)
	if rec.Code != http.StatusOK || v1Body(t, rec)["total"] != float64(1) {
		t.Fatalf("closed journal = %d: %s", rec.Code, rec.Body.String())
	}
}

func findV1Param(params []any, key string) map[string]any {
	for _, raw := range params {
		param, _ := raw.(map[string]any)
		if param["key"] == key {
			return param
		}
	}
	return nil
}
