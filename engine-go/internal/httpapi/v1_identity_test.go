package httpapi

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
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
	dd := &deps{Deps: d}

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
	token2, _ := v1Body(t, lead2)["token"].(string)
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
		"items": []any{map[string]any{"id": parkID, "capacity": capacity + 2, "kinds": map[string]any{"FUEL_TRUCK": 1}}},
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
	rec = v1Req(t, h, http.MethodPatch, "/api/v1/vehicle-parks", token, nil, map[string]any{
		"items": []any{map[string]any{"id": parkID, "capacity": 999}},
	})
	if rec.Code != http.StatusBadRequest || v1Body(t, rec)["error"] != "bad_shift" {
		t.Fatalf("vehicle-park bounds = %d: %s", rec.Code, rec.Body.String())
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
	// Operator IPs must never leave the integration journal (app.mjs:749-751).
	if err := d.Store.AddEvent(store.Event{
		TS: now, Actor: "lead", Type: "login",
		Data: json.RawMessage(`{"ip":"10.1.2.3","role":"DISPATCHER","device":1,"deviceName":"desk"}`), Room: room,
	}); err != nil {
		t.Fatal(err)
	}
	priorityPayload, _ := json.Marshal(map[string]any{
		"type": "SET_PRIORITY", "taskId": "T-1", "priority": "AOG", "by": "ENGINEER",
	})
	if err := d.Store.AddCommand(store.Command{
		TS: now, SimSec: 100, Actor: "lead", Role: "SHIFT_LEAD", Type: "SET_PRIORITY",
		Payload: priorityPayload, Room: room,
	}); err != nil {
		t.Fatal(err)
	}
	if err := d.Store.AddDecision(store.Decision{
		TS: now, SimSec: 100, TaskID: "DEC-1", Stand: "Стоянка 104", Priority: "URGENT",
		EtaMin: 4.5, IntuitiveEtaMin: 6, AuditOK: true,
		Data: json.RawMessage(`{"algoDurationMs":12.3}`), Room: room,
	}); err != nil {
		t.Fatal(err)
	}
	// User-influenced text starting with '=' must be escaped in the CSV export.
	if err := d.Store.AddCommand(store.Command{
		TS: now + 1, SimSec: 100, Actor: "lead", Role: "SHIFT_LEAD", Type: "=SUM(A1)",
		Payload: json.RawMessage(`{"type":"=SUM(A1)"}`), Room: room,
	}); err != nil {
		t.Fatal(err)
	}

	rec = v1Req(t, h, http.MethodGet, "/api/v1/shift/journal", token, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("journal = %d: %s", rec.Code, rec.Body.String())
	}
	journal := v1Body(t, rec)
	if journal["total"].(float64) < 6 {
		t.Fatalf("journal.total = %v", journal["total"])
	}
	rows, _ := journal["items"].([]any)
	sawCommand, sawAt := false, false
	sawWeather, sawRegulation, sawPark, sawRejectWeather, sawRejectPark, sawPriority, sawLogin, sawIP, sawDecision := false, false, false, false, false, false, false, false, false
	for _, raw := range rows {
		row, _ := raw.(map[string]any)
		text, _ := row["text"].(string)
		switch {
		case row["kind"] == "command" && text == "Вызов: Стоянка 104 · URGENT · B1":
			sawCommand = true
			if row["actor"] != "lead" || row["role"] != "SHIFT_LEAD" {
				t.Fatalf("external write journal identity = %v", row)
			}
		case row["kind"] == "command" && row["type"] == "SET_WEATHER":
			sawWeather = true
			if text != "Погода: туман (АМСГ)" {
				t.Fatalf("weather journal text = %q", text)
			}
			if row["actor"] != "lead" || row["role"] != "SHIFT_LEAD" {
				t.Fatalf("weather journal identity = %v", row)
			}
		case row["kind"] == "command" && row["type"] == "SET_REGULATION":
			sawRegulation = true
			if !(strings.Contains(text, "slaMinutes = 60") || strings.Contains(text, "slaMinutes = 20")) || strings.Contains(text, "walkKmH") {
				t.Fatalf("regulation journal text = %q", text)
			}
		case row["kind"] == "command" && row["type"] == "SET_VEHICLE_PARK":
			sawPark = true
			if !strings.Contains(text, parkID) || !strings.Contains(text, "спецтехника FUEL_TRUCK 1") {
				t.Fatalf("vehicle journal text = %q", text)
			}
		case row["kind"] == "command" && row["type"] == "SET_PRIORITY":
			sawPriority = true
			if text != "Приоритет вызова T-1: AOG (инженер)" {
				t.Fatalf("priority journal text = %q", text)
			}
		case row["kind"] == "event" && row["type"] == "command_rejected":
			data, _ := row["data"].(map[string]any)
			switch data["type"] {
			case "SET_WEATHER":
				if data["code"] != "bad_weather" || text != "Команда SET_WEATHER отклонена: bad_weather" {
					t.Fatalf("weather rejection journal = %v / %q", data, text)
				}
				sawRejectWeather = true
			case "SET_VEHICLE_PARK":
				if data["code"] != "bad_shift" || text != "Команда SET_VEHICLE_PARK отклонена: bad_shift" {
					t.Fatalf("park rejection journal = %v / %q", data, text)
				}
				sawRejectPark = true
			}
		case row["kind"] == "event" && row["type"] == "command_failed":
			t.Fatalf("validation failure must be command_rejected, not command_failed: %v", row)
		case row["kind"] == "event" && row["type"] == "login":
			data, _ := row["data"].(map[string]any)
			if _, leaked := data["ip"]; leaked {
				t.Fatalf("journal leaked operator IP: %v", row)
			}
			if text != "Вход (DISPATCHER) с устройства #1 · desk" {
				t.Fatalf("login journal text = %q", text)
			}
			sawLogin = true
			sawIP = true
		case row["kind"] == "decision" && row["type"] == "DECISION":
			sawDecision = true
			if !strings.Contains(text, "алгос: 12.3 мс") || !strings.Contains(text, "аудит пройден") {
				t.Fatalf("decision journal text = %q", text)
			}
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
	if !sawCommand || !sawAt || !sawWeather || !sawRegulation || !sawPark || !sawRejectWeather || !sawRejectPark || !sawPriority || !sawLogin || !sawIP || !sawDecision {
		t.Fatalf("journal coverage command=%v at=%v weather=%v regulation=%v park=%v rejectWeather=%v rejectPark=%v priority=%v login=%v ip=%v decision=%v",
			sawCommand, sawAt, sawWeather, sawRegulation, sawPark, sawRejectWeather, sawRejectPark, sawPriority, sawLogin, sawIP, sawDecision)
	}

	// Every merged row is filtered by actor, including decisions (actor=system).
	rec = v1Req(t, h, http.MethodGet, "/api/v1/shift/journal?actor=lead&kinds=decision", token, nil, nil)
	if rec.Code != http.StatusOK || v1Body(t, rec)["total"] != float64(0) {
		t.Fatalf("actor filter decisions = %d: %s", rec.Code, rec.Body.String())
	}
	rec = v1Req(t, h, http.MethodGet, "/api/v1/shift/journal?actor=system&kinds=decision", token, nil, nil)
	if rec.Code != http.StatusOK || v1Body(t, rec)["total"] != float64(1) {
		t.Fatalf("system decisions = %d: %s", rec.Code, rec.Body.String())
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
	csvText := rec.Body.String()
	header := "Время (UTC с мс);Категория;Инициатор;Роль;Событие;Время смены (сек);Время формирования кандидатов (мс);Описание;Параметры"
	if !strings.Contains(csvText, header) {
		t.Fatalf("csv header = %q", strings.SplitN(csvText, "\r\n", 2)[0])
	}
	if !strings.Contains(csvText, "'=SUM(A1)") {
		t.Fatalf("csv did not escape formula-like text: %s", csvText)
	}
	if strings.Contains(csvText, "<nil>") {
		t.Fatalf("csv contains <nil>: %s", csvText)
	}
	if !strings.Contains(csvText, "Начальник смены") || !strings.Contains(csvText, "Решение назначения") {
		t.Fatalf("csv is not localized: %s", csvText)
	}
	filename := rec.Header().Get("Content-Disposition")
	if !regexp.MustCompile(`^attachment; filename="lineops-` + regexp.QuoteMeta(room) + `-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}\.csv"$`).MatchString(filename) {
		t.Fatalf("csv filename = %q", filename)
	}

	// A key sees the same room through x-room, and its scopes gate writes.
	keyRec := doJSONReq(t, h, http.MethodPost, "/api/v1/keys", token, map[string]any{
		"name": "ЦУП", "scopes": []string{"read", "audit:read"},
	})
	if keyRec.Code != http.StatusCreated {
		t.Fatalf("create key = %d: %s", keyRec.Code, keyRec.Body.String())
	}
	keyBody := v1Body(t, keyRec)
	key, _ := keyBody["key"].(string)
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

	// Archive call views: paused SLA has no deadline and MCC uses Node's enums.
	eng, err := engine.Restore([]byte(DefaultSnapshot))
	if err != nil {
		t.Fatal(err)
	}
	snap := eng.Snapshot()
	due := time.Now().Add(time.Hour).UnixMilli()
	snap.State.SimClockSec = 100
	snap.State.SimSpeed = 1
	snap.State.Workers = []engine.Worker{}
	snap.State.Notifications = []engine.CrewNotification{}
	snap.State.CustomElements = []engine.AirportElement{
		{ID: "S1", Kind: "STAND", Label: "Стоянка 1", AircraftType: "Airbus A320neo"},
	}
	snap.State.Tasks = []engine.OtoTask{
		{
			ID: "T-HOLD", Status: "DISPATCHED", StandID: "S1", StandLabel: "Стоянка 1",
			Priority: "URGENT", CategoryCode: "B1", CategoryLabel: "Плановый",
			CreatedAtSimSec: f64(0), SlaLimitMinutes: 15, PartHold: boolPtr(true), Mel: "C",
			Mcc: &engine.MccReview{
				Phase: "DEFERRED", Finding: "CONFIRMED", FindingBy: "auto",
				Decision: "DEFER", DecidedBy: "lead", MelRef: "MEL-32-1",
				DueAtMs: &due, Procedures: &engine.MccProcedures{M: true, O: false},
				Placard: boolPtr(true),
			},
		},
		{
			ID: "T-MCC", Status: "QUEUED", StandID: "S1", StandLabel: "Стоянка 1",
			Priority: "ROUTINE", CategoryCode: "B2", CategoryLabel: "Плановый",
			CreatedAtSimSec: f64(0), SlaLimitMinutes: 15,
			Mcc: &engine.MccReview{
				Phase: "DECIDED", Finding: "CONFIRMED", FindingBy: "w-1",
				Decision: "RECTIFY", DecidedBy: "engineer",
			},
		},
	}
	snapRaw, err := json.Marshal(snap)
	if err != nil {
		t.Fatal(err)
	}
	if err := d.Store.UpsertRoom(store.Room{
		Code: "CLOSED3", CreatedAt: closedAt - 60_000, LastDeskAt: closedAt,
		ClosedAt: &closedAt, CloseReason: "closed_by_desk", Owner: "lead",
	}); err != nil {
		t.Fatal(err)
	}
	if err := d.Store.SaveSnapshot(store.Snapshot{TS: closedAt, SimSec: 100, Data: snapRaw, Room: "CLOSED3"}); err != nil {
		t.Fatal(err)
	}
	rec = v1Req(t, h, http.MethodGet, "/api/v1/shifts/CLOSED3", token, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("shifts/CLOSED3 = %d: %s", rec.Code, rec.Body.String())
	}
	calls, _ := v1Body(t, rec)["calls"].([]any)
	byCall := map[string]map[string]any{}
	for _, raw := range calls {
		call, _ := raw.(map[string]any)
		byCall[fmt.Sprint(call["id"])] = call
	}
	hold := byCall["T-HOLD"]
	if hold == nil {
		t.Fatalf("T-HOLD not in archive calls: %v", calls)
	}
	sla, _ := hold["sla"].(map[string]any)
	if sla["deadlineAt"] != nil || sla["state"] != "PAUSED" {
		t.Fatalf("partHold sla = %v", sla)
	}
	mcc, _ := hold["mcc"].(map[string]any)
	if mcc["findingBy"] != "MODEL" || mcc["decidedBy"] != "MCC" || mcc["decidedByLogin"] != "lead" {
		t.Fatalf("deferred mcc = %v", mcc)
	}
	if _, has := mcc["findingWorkerId"]; has {
		t.Fatalf("auto finding must not have findingWorkerId: %v", mcc)
	}
	deferral, _ := mcc["deferral"].(map[string]any)
	procedures, _ := deferral["procedures"].(map[string]any)
	if deferral["melRef"] != "MEL-32-1" || deferral["mel"] != "C" || deferral["placard"] != true ||
		procedures["m"] != true || procedures["o"] != false || deferral["dueAt"] == nil {
		t.Fatalf("deferral = %v", deferral)
	}
	engineerCall := byCall["T-MCC"]
	if engineerCall == nil {
		t.Fatalf("T-MCC not in archive calls: %v", calls)
	}
	emcc, _ := engineerCall["mcc"].(map[string]any)
	if emcc["findingBy"] != "ENGINEER" || emcc["findingWorkerId"] != "w-1" || emcc["decidedBy"] != "ENGINEER" {
		t.Fatalf("engineer mcc = %v", emcc)
	}
	if _, has := emcc["decidedByLogin"]; has {
		t.Fatalf("engineer decision must not have decidedByLogin: %v", emcc)
	}

	// Anomalies use the authoritative TS conditions (queue, qualification, GSE).
	anomEng, err := engine.Restore([]byte(DefaultSnapshot))
	if err != nil {
		t.Fatal(err)
	}
	anomSnap := anomEng.Snapshot()
	anomSnap.State.SimClockSec = 2000
	anomSnap.State.SimSpeed = 1
	anomSnap.State.Workers = []engine.Worker{}
	anomSnap.State.Notifications = []engine.CrewNotification{}
	anomSnap.State.Regulation.AnomalyQueueMin = 10
	anomSnap.State.Regulation.SlaMinutes = 15
	standID, standLabel := "", "Стоянка 1"
	for _, el := range anomSnap.State.CustomElements {
		if el.Kind == "STAND" {
			standID, standLabel = el.ID, el.Label
			break
		}
	}
	if standID == "" {
		t.Fatal("default snapshot has no stand")
	}
	anomSnap.State.Tasks = []engine.OtoTask{{
		ID: "ANOM-1", Status: "QUEUED", StandID: standID, StandLabel: standLabel,
		Priority: "ROUTINE", CategoryCode: "B1", CategoryLabel: "Плановый",
		ElapsedQueueSec: f64(1200), CreatedAtSimSec: f64(0), SlaLimitMinutes: 15,
		RequiredVehicle: "FUEL_TRUCK",
	}}
	anomSnap.State.VehiclePool = []engine.VehicleParking{{
		ID: "P-ANOM", Label: "Автопарк", Capacity: 1,
		Kinds:         map[string]float64{"FUEL_TRUCK": 0},
		KindsCapacity: map[string]float64{"FUEL_TRUCK": 1},
	}}
	anomRaw, err := json.Marshal(anomSnap)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.Rooms.Create("ANOM", anomRaw, d.Store); err != nil {
		t.Fatal(err)
	}
	anomIssued, err := dd.issue(auth.Claims{Role: hub.RoleShiftLead, Login: "anom", Room: "ANOM"})
	if err != nil {
		t.Fatal(err)
	}
	anomToken, _ := anomIssued["token"].(string)
	rec = v1Req(t, h, http.MethodGet, "/api/v1/shift", anomToken, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("anomaly shift = %d: %s", rec.Code, rec.Body.String())
	}
	anomCounts, _ := v1Body(t, rec)["anomalies"].(map[string]any)
	if anomCounts["total"] != float64(3) || anomCounts["red"] != float64(3) {
		t.Fatalf("anomaly counts = %v, want total/red 3/3", anomCounts)
	}

	// Closing from the desk persists the final snapshot and archive summary.
	rec = v1Req(t, h, http.MethodPost, "/api/rooms/close", token2, nil, map[string]any{})
	if rec.Code != http.StatusOK {
		t.Fatalf("close room2 = %d: %s", rec.Code, rec.Body.String())
	}
	closedRoom, err := d.Store.GetRoom(room2)
	if err != nil || closedRoom == nil || closedRoom.ClosedAt == nil || len(closedRoom.Summary) == 0 {
		t.Fatalf("closed room2 archive = %v (%v)", closedRoom, err)
	}
	if snap, err := d.Store.LatestSnapshot(room2); err != nil || snap == nil {
		t.Fatalf("closed room2 snapshot = %v (%v)", snap, err)
	}
	rec = v1Req(t, h, http.MethodGet, "/api/v1/shifts/"+room2, token2, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("closed room2 archive read = %d: %s", rec.Code, rec.Body.String())
	}
	closedView := v1Body(t, rec)
	closedReport, _ := closedView["report"].(map[string]any)
	if closedReport == nil || closedReport["calls"] == nil {
		t.Fatalf("closed room2 report = %v", closedView["report"])
	}

	// A key whose stored room was interrupted reopens that same room.
	lead3 := doJSONReq(t, h, http.MethodPost, "/api/register", "", map[string]any{
		"login": "lead3", "password": "password1", "role": "SHIFT_LEAD", "create": true, "pin": "1357",
	})
	if lead3.Code != http.StatusOK {
		t.Fatalf("register lead3 = %d: %s", lead3.Code, lead3.Body.String())
	}
	room3, _ := v1Body(t, lead3)["room"].(string)
	if room3 == "" {
		t.Fatalf("lead3 room = %v", v1Body(t, lead3))
	}
	keyID, _ := keyBody["id"].(string)
	keys := dd.v1LoadKeys()
	for i := range keys {
		if keys[i].ID == keyID {
			keys[i].Room = room3
			keys[i].Airport = "VDNKH"
			keys[i].Owner = "lead3"
		}
	}
	if err := dd.saveMetaJSON("integration_keys", keys); err != nil {
		t.Fatal(err)
	}
	if !d.Rooms.CloseWithReason(room3, "idle") {
		t.Fatal("close room3 failed")
	}
	rec = v1Req(t, h, http.MethodGet, "/api/v1/me", key, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("key room migration = %d: %s", rec.Code, rec.Body.String())
	}
	if migrated := v1Body(t, rec); migrated["shift"] != room3 {
		t.Fatalf("key migrated shift = %v, want %s", migrated["shift"], room3)
	}
	if _, ok := d.Rooms.Get(room3); !ok {
		t.Fatalf("key migration did not reopen room %s", room3)
	}
	if stored, err := d.Store.GetRoom(room3); err != nil || stored == nil || stored.ClosedAt != nil {
		t.Fatalf("reopened room3 store = %v (%v)", stored, err)
	}
	reopenEvents, _ := d.Store.ListEvents(room3, 10)
	sawReopenEvent := false
	for _, ev := range reopenEvents {
		if ev.Type == "room_reopened" && ev.Actor == "system" {
			sawReopenEvent = true
		}
	}
	if !sawReopenEvent {
		t.Fatalf("room_reopened event missing for %s", room3)
	}

	// After a desk close Node does not reopen the old code; it creates a fresh
	// shift of the key's owner (airport UUEE) and moves the key there.
	keys = dd.v1LoadKeys()
	for i := range keys {
		if keys[i].ID == keyID {
			keys[i].Room = room2
			keys[i].Airport = "UUEE"
			keys[i].Owner = "lead2"
		}
	}
	if err := dd.saveMetaJSON("integration_keys", keys); err != nil {
		t.Fatal(err)
	}
	rec = v1Req(t, h, http.MethodGet, "/api/v1/me", key, nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("key new-room migration = %d: %s", rec.Code, rec.Body.String())
	}
	migratedShift, _ := v1Body(t, rec)["shift"].(string)
	if migratedShift == "" || migratedShift == room2 {
		t.Fatalf("key new-room migration shift = %q (old %q)", migratedShift, room2)
	}
	if _, ok := d.Rooms.Get(migratedShift); !ok {
		t.Fatalf("key migration did not create a live room %q", migratedShift)
	}
	keys = dd.v1LoadKeys()
	for _, k := range keys {
		if k.ID == keyID && k.Room != migratedShift {
			t.Fatalf("key record room = %q, want %q", k.Room, migratedShift)
		}
	}
}

func f64(v float64) *float64 { return &v }

func boolPtr(v bool) *bool { return &v }

func findV1Param(params []any, key string) map[string]any {
	for _, raw := range params {
		param, _ := raw.(map[string]any)
		if param["key"] == key {
			return param
		}
	}
	return nil
}
