package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
)

func legacyJSONRequest(t *testing.T, h http.Handler, method, path, token, raw string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func legacyJSONBody(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode %s: %v", rec.Body.String(), err)
	}
	return out
}

func TestMetarCacheStaleAndErrors(t *testing.T) {
	nowMs := int64(1_800_000_000_000)
	d := testDeps(t)
	d.LoginLimit = 20
	d.Now = func() time.Time { return time.UnixMilli(nowMs) }
	var calls int32
	var fail atomic.Bool
	d.MetarFetch = func(ctx context.Context) (string, error) {
		atomic.AddInt32(&calls, 1)
		if fail.Load() {
			return "", fmt.Errorf("down")
		}
		return "METAR UUEE 150300Z 05007MPS 2500 -SN BKN030 M03/M05 Q1012", nil
	}
	h := NewRouter(d)
	lead := doJSONReq(t, h, http.MethodPost, "/api/register", "", map[string]any{
		"login": "mlead", "password": "password1", "role": "SHIFT_LEAD", "create": true, "pin": "2468",
	})
	if lead.Code != http.StatusOK {
		t.Fatalf("register = %d: %s", lead.Code, lead.Body.String())
	}
	leadBody := legacyJSONBody(t, lead)
	token, _ := leadBody["token"].(string)
	room, _ := leadBody["room"].(string)
	if token == "" || room == "" {
		t.Fatalf("register body = %v", leadBody)
	}
	metar := func() (int, map[string]any) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/weather/metar", token, nil)
		var body map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &body)
		return rec.Code, body
	}
	status, body := metar()
	if status != http.StatusOK {
		t.Fatalf("metar status = %d: %v", status, body)
	}
	if body["mode"] != "BLIZZARD" || body["tempC"] != float64(-3) || body["visibilityM"] != float64(2500) ||
		body["reason"] == "" || body["cached"] != false || body["stale"] != false || body["ageSec"] != float64(0) {
		t.Fatalf("metar body = %v", body)
	}
	if atomic.LoadInt32(&calls) != 1 {
		t.Fatalf("fetch calls = %d", calls)
	}
	roomObj, ok := d.Rooms.Get(room)
	if !ok || roomObj.Host.State().WeatherMode != "BLIZZARD" {
		t.Fatalf("weather mode not applied")
	}
	nowMs += 4 * 60_000
	status, body = metar()
	if status != http.StatusOK || body["cached"] != true || body["stale"] != false || body["ageSec"] != float64(240) {
		t.Fatalf("cached metar = %d %v", status, body)
	}
	if atomic.LoadInt32(&calls) != 1 {
		t.Fatalf("cache fetch calls = %d", calls)
	}
	nowMs += 2 * 60_000
	status, body = metar()
	if status != http.StatusOK || body["cached"] != false || atomic.LoadInt32(&calls) != 2 {
		t.Fatalf("expired metar = %d %v calls=%d", status, body, calls)
	}
	fail.Store(true)
	nowMs += 10 * 60_000
	status, body = metar()
	if status != http.StatusOK || body["cached"] != true || body["stale"] != true || body["raw"] == "" {
		t.Fatalf("stale metar = %d %v", status, body)
	}
	nowMs += 2 * 3600_000
	status, body = metar()
	if status != http.StatusBadGateway || body["error"] != "metar_unavailable" {
		t.Fatalf("down metar = %d %v", status, body)
	}
	if rec := doJSONReq(t, h, http.MethodPost, "/api/weather/metar", "", nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauth metar = %d", rec.Code)
	}
}

func TestLegacyRoomsOpenStandAndAirport(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 50
	d.Runtime = RuntimeConfig{OpenStand: true, Registration: true, Docs: true}
	h := NewRouter(d)

	closedD := testDeps(t)
	closedH := NewRouter(closedD)
	if rec := doJSONReq(t, closedH, http.MethodPost, "/api/rooms", "", map[string]any{}); rec.Code != http.StatusForbidden {
		t.Fatalf("closed stand /api/rooms = %d", rec.Code)
	}

	created := doJSONReq(t, h, http.MethodPost, "/api/rooms", "", map[string]any{
		"device": map[string]any{"id": "0123456789abcdef01234567", "label": "Chrome · Linux"},
	})
	if created.Code != http.StatusOK {
		t.Fatalf("POST /api/rooms = %d: %s", created.Code, created.Body.String())
	}
	createdBody := legacyJSONBody(t, created)
	room, _ := createdBody["room"].(string)
	token, _ := createdBody["token"].(string)
	if room == "" || token == "" || createdBody["devName"] != "Chrome · Linux" {
		t.Fatalf("rooms body = %v", createdBody)
	}
	evs, _ := d.Store.ListEvents(room, 20)
	foundLogin := false
	for _, ev := range evs {
		if ev.Type == "login" {
			var data map[string]any
			_ = json.Unmarshal(ev.Data, &data)
			if ev.Actor == "dispatcher" && data["open"] == true && data["ip"] != nil {
				foundLogin = true
			}
		}
	}
	if !foundLogin {
		t.Fatalf("room login event missing: %+v", evs)
	}
	again := doJSONReq(t, h, http.MethodPost, "/api/rooms", "", map[string]any{"resume": room})
	if again.Code != http.StatusOK || legacyJSONBody(t, again)["room"] != room || legacyJSONBody(t, again)["resumed"] != "live" {
		t.Fatalf("resume live = %d %s", again.Code, again.Body.String())
	}

	// Airport switching on a closed stand: same key stays, another airport
	// creates a parked shift with inherited PIN, returning reopens the old code.
	closedD.LoginLimit = 50
	closedH = NewRouter(closedD)
	reg := doJSONReq(t, closedH, http.MethodPost, "/api/register", "", map[string]any{
		"login": "ivanov", "password": "password1", "role": "SHIFT_LEAD", "create": true, "pin": "2468",
	})
	if reg.Code != http.StatusOK {
		t.Fatalf("register = %d: %s", reg.Code, reg.Body.String())
	}
	regBody := legacyJSONBody(t, reg)
	leadToken, _ := regBody["token"].(string)
	leadRoom, _ := regBody["room"].(string)
	if leadToken == "" || leadRoom == "" {
		t.Fatalf("register body = %v", regBody)
	}
	postAirport := func(body map[string]any, tok string) (int, map[string]any) {
		rec := doJSONReq(t, closedH, http.MethodPost, "/api/rooms/airport", tok, body)
		return rec.Code, legacyJSONBody(t, rec)
	}
	code, body := postAirport(map[string]any{"key": "SVO"}, leadToken)
	if code != http.StatusOK || body["room"] != leadRoom {
		t.Fatalf("airport same = %d %v", code, body)
	}
	airport, _ := body["airport"].(map[string]any)
	if airport["how"] != "same" || airport["key"] != "SVO" {
		t.Fatalf("airport payload = %v", body["airport"])
	}
	if code, body := postAirport(map[string]any{"key": "bad"}, leadToken); code != http.StatusBadRequest || body["error"] != "bad_airport" {
		t.Fatalf("bad airport = %d %v", code, body)
	}

	// Compute the custom airport fingerprint without applying it to the SVO
	// room yet: switching to another key must create a parked second room.
	customElements := []engine.AirportElement{{ID: "B1", Kind: "BASE", Label: "База", X: 50, Y: 50}}
	customKey := v1AirportKeyOf("CUSTOM", customElements, []engine.AirportConnection{})
	code, body = postAirport(map[string]any{"key": customKey}, leadToken)
	if code != http.StatusOK {
		t.Fatalf("airport switch = %d %v", code, body)
	}
	newRoom, _ := body["room"].(string)
	newToken, _ := body["token"].(string)
	airport, _ = body["airport"].(map[string]any)
	if newRoom == leadRoom || newRoom == "" || airport["how"] != "created" || airport["key"] != customKey {
		t.Fatalf("switch payload = %v", body)
	}
	if stored, _ := closedD.Store.GetRoom(leadRoom); stored == nil || stored.CloseReason != "parked" {
		t.Fatalf("old room not parked: %+v", stored)
	}
	access, _ := (&deps{Deps: closedD}).loadShiftAccess()
	oldEntry, newEntry := access[leadRoom], access[newRoom]
	if oldEntry.Pin == "" || newEntry.Pin != oldEntry.Pin {
		t.Fatalf("access not inherited: old=%+v new=%+v", oldEntry, newEntry)
	}
	foundMember := false
	for _, m := range newEntry.Members {
		if m == "ivanov" {
			foundMember = true
		}
	}
	if !foundMember {
		t.Fatalf("new room access members = %v", newEntry.Members)
	}
	cmdRaw, _ := json.Marshal(map[string]any{
		"type": "SET_AIRFIELD", "mode": "CUSTOM",
		"customElements":    []any{map[string]any{"id": "B1", "kind": "BASE", "label": "База", "x": 50, "y": 50}},
		"customConnections": []any{},
	})
	// Make the new room actually carry the custom scheme, then ask again: same.
	newObj, _ := closedD.Rooms.Get(newRoom)
	if rejected, err := newObj.Host.ExecuteExternal("ivanov", hub.RoleShiftLead, cmdRaw); rejected != "" || err != nil {
		t.Fatalf("set airfield new = %q %v", rejected, err)
	}
	if got := v1AirportKeyOf(newObj.Host.State().AirfieldMode, newObj.Host.State().CustomElements, newObj.Host.State().CustomConnections); got != customKey {
		t.Fatalf("custom key drift = %s want %s", got, customKey)
	}
	code, body = postAirport(map[string]any{"key": customKey}, newToken)
	if code != http.StatusOK {
		t.Fatalf("airport same custom = %d %v", code, body)
	}
	airport, _ = body["airport"].(map[string]any)
	if airport["how"] != "same" || body["room"] != newRoom {
		t.Fatalf("same custom payload = %v", body)
	}
	// Return to SVO by hint: the parked old shift reopens under its code.
	code, body = postAirport(map[string]any{"key": "SVO", "hint": leadRoom}, newToken)
	if code != http.StatusOK || body["room"] != leadRoom {
		t.Fatalf("airport reopen = %d %v", code, body)
	}
	airport, _ = body["airport"].(map[string]any)
	if airport["how"] != "reopened" {
		t.Fatalf("reopen how = %v", airport)
	}
	if _, ok := closedD.Rooms.Get(leadRoom); !ok {
		t.Fatal("reopened room not live")
	}
}

func TestLegacyArchiveExportTimelineAndResume(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 50
	d.Runtime = RuntimeConfig{OpenStand: true, Registration: true, Docs: true}
	d.Snapshot = []byte(DefaultSnapshot)
	h := NewRouter(d)
	created := doJSONReq(t, h, http.MethodPost, "/api/rooms", "", map[string]any{})
	if created.Code != http.StatusOK {
		t.Fatalf("rooms = %d: %s", created.Code, created.Body.String())
	}
	body := legacyJSONBody(t, created)
	room, _ := body["room"].(string)
	token, _ := body["token"].(string)
	roomObj, ok := d.Rooms.Get(room)
	if !ok {
		t.Fatal("room not open")
	}
	stands := engine.BuiltinStands("SVO")
	stand := stands[0]
	callRaw, _ := json.Marshal(map[string]any{
		"type": "CREATE_CALL",
		"task": map[string]any{
			"id": "T-ARC-1", "standId": stand.ID, "standLabel": "Стоянка " + stand.Label,
			"aircraftType": "Airbus A320neo", "categoryCode": "B1", "categoryLabel": "ОТО",
			"defectLabel": "Шасси", "priority": "URGENT", "status": "QUEUED",
		},
	})
	if rejected, err := roomObj.Host.ExecuteExternal("dispatcher", hub.RoleDispatcher, callRaw); rejected != "" || err != nil {
		t.Fatalf("create call = %q %v", rejected, err)
	}
	weatherRaw, _ := json.Marshal(map[string]any{"type": "SET_WEATHER", "mode": "RAIN", "source": "test"})
	if rejected, err := roomObj.Host.ExecuteExternal("dispatcher", hub.RoleDispatcher, weatherRaw); rejected != "" || err != nil {
		t.Fatalf("set weather = %q %v", rejected, err)
	}
	now := d.Now().UnixMilli()
	_ = d.Store.AddDecision(store.Decision{TS: now - 2, SimSec: 10, TaskID: "T-ARC-1", Stand: "Стоянка " + stand.Label, Priority: "URGENT", EtaMin: 4, IntuitiveEtaMin: 6, AuditOK: true, Data: []byte(`{"crew":[{"workerId":"w"}]}`), Room: room})
	_ = d.Store.AddDecision(store.Decision{TS: now - 1, SimSec: 11, TaskID: "T-ARC-1", Stand: "Стоянка " + stand.Label, Priority: "URGENT", EtaMin: 5, IntuitiveEtaMin: 7, AuditOK: true, Data: []byte(`{}`), Room: room})
	_ = d.Store.AddDecision(store.Decision{TS: now, SimSec: 12, TaskID: "OTHER", Stand: "Стоянка X", Priority: "ROUTINE", EtaMin: 8, IntuitiveEtaMin: 9, AuditOK: false, Data: []byte(`{}`), Room: room})

	closed := doJSONReq(t, h, http.MethodPost, "/api/rooms/close", token, map[string]any{})
	if closed.Code != http.StatusOK {
		t.Fatalf("close = %d: %s", closed.Code, closed.Body.String())
	}

	list := doJSONReq(t, h, http.MethodGet, "/api/shifts", token, nil)
	if list.Code != http.StatusOK {
		t.Fatalf("shifts = %d: %s", list.Code, list.Body.String())
	}
	var shifts []map[string]any
	if err := json.Unmarshal(list.Body.Bytes(), &shifts); err != nil {
		t.Fatalf("shifts decode: %v", err)
	}
	var item map[string]any
	for _, s := range shifts {
		if s["code"] == room {
			item = s
		}
	}
	if item == nil || item["closeReason"] != "closed_by_desk" || item["createdAt"] == nil || item["closedAt"] == nil {
		t.Fatalf("archive item = %v", item)
	}
	summary, _ := item["summary"].(map[string]any)
	tasksSummary, _ := summary["tasks"].(map[string]any)
	if tasksSummary["total"] != float64(1) {
		t.Fatalf("archive summary = %v", item["summary"])
	}
	if _, hasCapital := item["Code"]; hasCapital {
		t.Fatalf("archive leaked Go struct fields: %v", item)
	}

	detail := doJSONReq(t, h, http.MethodGet, "/api/shifts?code="+room, token, nil)
	if detail.Code != http.StatusOK {
		t.Fatalf("shift detail = %d: %s", detail.Code, detail.Body.String())
	}
	detailBody := legacyJSONBody(t, detail)
	if detailBody["resumable"] != true || detailBody["code"] != room {
		t.Fatalf("shift detail = %v", detailBody)
	}
	tasks, _ := detailBody["tasks"].([]any)
	if len(tasks) != 1 {
		t.Fatalf("detail tasks = %v", detailBody["tasks"])
	}
	taskRow, _ := tasks[0].(map[string]any)
	if taskRow["id"] != "T-ARC-1" || taskRow["status"] != "QUEUED" || taskRow["stand"] != stand.Label || taskRow["defect"] != "Шасси" {
		t.Fatalf("task row = %v", taskRow)
	}
	if crew, ok := taskRow["crew"].([]any); !ok || len(crew) != 0 {
		t.Fatalf("task crew = %v", taskRow["crew"])
	}

	exp := doJSONReq(t, h, http.MethodGet, "/api/shifts/export?code="+room, token, nil)
	if exp.Code != http.StatusOK || !strings.Contains(exp.Header().Get("Content-Disposition"), "lineops-shift-"+room+".json") {
		t.Fatalf("export = %d %v", exp.Code, exp.Header())
	}
	bundle := legacyJSONBody(t, exp)
	if bundle["format"] != "lineops-shift-archive" || bundle["version"] != float64(1) {
		t.Fatalf("bundle = %v", bundle)
	}
	shift, _ := bundle["shift"].(map[string]any)
	if shift["code"] != room {
		t.Fatalf("bundle shift = %v", bundle["shift"])
	}
	events, _ := bundle["events"].([]any)
	foundLogin, leakedIP := false, false
	for _, raw := range events {
		ev, _ := raw.(map[string]any)
		if ev["type"] == "login" {
			foundLogin = true
			data, _ := ev["data"].(map[string]any)
			if _, has := data["ip"]; has {
				leakedIP = true
			}
		}
		if _, has := ev["ID"]; has {
			t.Fatalf("event leaked Go field: %v", ev)
		}
	}
	if !foundLogin || leakedIP {
		t.Fatalf("export events = %v", events)
	}
	commands, _ := bundle["commands"].([]any)
	foundCreate, foundWeather := false, false
	for _, raw := range commands {
		c, _ := raw.(map[string]any)
		switch c["type"] {
		case "CREATE_CALL":
			foundCreate = true
		case "SET_WEATHER":
			foundWeather = true
		}
	}
	if !foundCreate || !foundWeather {
		t.Fatalf("export commands = %v", commands)
	}
	decisions, _ := bundle["decisions"].([]any)
	if len(decisions) != 3 {
		t.Fatalf("export decisions = %d", len(decisions))
	}

	// Chief auditor still sees IPs in exports.
	chief := doJSONReq(t, h, http.MethodPost, "/api/login", "", map[string]any{"login": "chief", "password": ""})
	if chief.Code != http.StatusOK {
		t.Fatalf("chief login = %d: %s", chief.Code, chief.Body.String())
	}
	chiefToken, _ := legacyJSONBody(t, chief)["token"].(string)
	chiefExp := doJSONReq(t, h, http.MethodGet, "/api/shifts/export?code="+room, chiefToken, nil)
	chiefBundle := legacyJSONBody(t, chiefExp)
	chiefEvents, _ := chiefBundle["events"].([]any)
	sawChiefIP := false
	for _, raw := range chiefEvents {
		ev, _ := raw.(map[string]any)
		if ev["type"] == "login" {
			if data, _ := ev["data"].(map[string]any); data["ip"] != nil {
				sawChiefIP = true
			}
		}
	}
	if !sawChiefIP {
		t.Fatalf("chief export must keep login IP: %v", chiefEvents)
	}

	// Legacy journal / commands / decisions filters and redaction.
	journal := doJSONReq(t, h, http.MethodGet, "/api/journal?limit=1", token, nil)
	if journal.Code != http.StatusOK {
		t.Fatalf("journal = %d: %s", journal.Code, journal.Body.String())
	}
	var jrows []map[string]any
	_ = json.Unmarshal(journal.Body.Bytes(), &jrows)
	if len(jrows) != 1 || jrows[0]["id"] == nil || jrows[0]["type"] == nil {
		t.Fatalf("journal rows = %v", jrows)
	}
	if data, _ := jrows[0]["data"].(map[string]any); data != nil {
		if _, has := data["ip"]; has {
			t.Fatalf("dispatcher journal leaked ip: %v", jrows[0])
		}
	}
	if bad := doJSONReq(t, h, http.MethodGet, "/api/journal?limit=abc", token, nil); bad.Code != http.StatusBadRequest || legacyJSONBody(t, bad)["error"] != "bad_query" {
		t.Fatalf("journal bad limit = %d %s", bad.Code, bad.Body.String())
	}
	cmds := doJSONReq(t, h, http.MethodGet, "/api/commands?limit=100", token, nil)
	var cmdRows []map[string]any
	_ = json.Unmarshal(cmds.Body.Bytes(), &cmdRows)
	if len(cmdRows) == 0 || cmdRows[0]["simSec"] == nil || cmdRows[0]["role"] == nil {
		t.Fatalf("commands = %v", cmdRows)
	}
	byTask := doJSONReq(t, h, http.MethodGet, "/api/decisions?task=T-ARC-1", token, nil)
	var decRows []map[string]any
	_ = json.Unmarshal(byTask.Body.Bytes(), &decRows)
	if len(decRows) != 2 || decRows[0]["ts"].(float64) > decRows[1]["ts"].(float64) {
		t.Fatalf("decisions by task = %v", decRows)
	}
	if _, hasRoom := decRows[0]["room"]; hasRoom {
		t.Fatalf("decisions projection should not include room: %v", decRows[0])
	}

	// Unified timeline formats and query errors.
	tl := doJSONReq(t, h, http.MethodGet, "/api/timeline?format=json", token, nil)
	if tl.Code != http.StatusOK {
		t.Fatalf("timeline = %d: %s", tl.Code, tl.Body.String())
	}
	tlBody := legacyJSONBody(t, tl)
	if tlBody["room"] != room || tlBody["count"] == nil {
		t.Fatalf("timeline body = %v", tlBody)
	}
	items, _ := tlBody["items"].([]any)
	if len(items) == 0 {
		t.Fatal("timeline items empty")
	}
	first, _ := items[0].(map[string]any)
	if first["kind"] == nil || first["time"] == nil || first["summary"] == nil {
		t.Fatalf("timeline row = %v", first)
	}
	tlCsv := doJSONReq(t, h, http.MethodGet, "/api/timeline?format=csv", token, nil)
	if tlCsv.Code != http.StatusOK || !strings.HasPrefix(tlCsv.Header().Get("Content-Type"), "text/csv") ||
		!strings.HasPrefix(tlCsv.Body.String(), "\uFEFF") || !strings.Contains(tlCsv.Body.String(), "Время (UTC с мс)") {
		t.Fatalf("timeline csv = %d %q", tlCsv.Code, tlCsv.Header().Get("Content-Type"))
	}
	tlNd := doJSONReq(t, h, http.MethodGet, "/api/timeline?format=ndjson", token, nil)
	if tlNd.Code != http.StatusOK || !strings.HasPrefix(tlNd.Header().Get("Content-Type"), "application/x-ndjson") {
		t.Fatalf("timeline ndjson = %d", tlNd.Code)
	}
	line := strings.Split(strings.TrimSpace(tlNd.Body.String()), "\n")[0]
	var ndRow map[string]any
	if err := json.Unmarshal([]byte(line), &ndRow); err != nil || ndRow["kind"] == nil {
		t.Fatalf("ndjson row = %q err=%v", line, err)
	}
	if bad := doJSONReq(t, h, http.MethodGet, "/api/timeline?format=xml", token, nil); bad.Code != http.StatusBadRequest {
		t.Fatalf("timeline bad format = %d", bad.Code)
	}
	if bad := doJSONReq(t, h, http.MethodGet, "/api/timeline?kinds=bad", token, nil); bad.Code != http.StatusBadRequest {
		t.Fatalf("timeline bad kinds = %d", bad.Code)
	}

	// Shift CSV (15 columns) and events CSV.
	csvRec := doJSONReq(t, h, http.MethodGet, "/api/shifts/export?format=csv&code="+room, token, nil)
	if csvRec.Code != http.StatusOK || !strings.HasPrefix(csvRec.Header().Get("Content-Type"), "text/csv") {
		t.Fatalf("shift csv = %d %v", csvRec.Code, csvRec.Header())
	}
	csvBody := csvRec.Body.String()
	if !strings.HasPrefix(csvBody, "\uFEFF") || !strings.Contains(csvBody, `"ID вызова"`) || !strings.Contains(csvBody, `"T-ARC-1"`) {
		t.Fatalf("shift csv body = %q", csvBody)
	}
	headerLine := strings.Split(strings.TrimPrefix(csvBody, "\uFEFF"), "\r\n")[0]
	if strings.Count(headerLine, ";") != 14 {
		t.Fatalf("shift csv columns = %d (%q)", strings.Count(headerLine, ";")+1, headerLine)
	}
	eventsCsv := doJSONReq(t, h, http.MethodGet, "/api/shift/events.csv?code="+room, token, nil)
	if eventsCsv.Code != http.StatusOK || !strings.HasPrefix(eventsCsv.Body.String(), "\uFEFF") ||
		!strings.Contains(eventsCsv.Header().Get("Content-Disposition"), "lineops-events-"+room+".csv") {
		t.Fatalf("events csv = %d %v", eventsCsv.Code, eventsCsv.Header())
	}

	// Resume creates a new live shift from the archived snapshot.
	resumed := doJSONReq(t, h, http.MethodPost, "/api/shifts/resume", token, map[string]any{"code": room})
	if resumed.Code != http.StatusOK {
		t.Fatalf("shifts/resume = %d: %s", resumed.Code, resumed.Body.String())
	}
	resumedBody := legacyJSONBody(t, resumed)
	newRoom, _ := resumedBody["room"].(string)
	if newRoom == "" || newRoom == room || resumedBody["resumed"] != "archive" || resumedBody["resumedFrom"] != room {
		t.Fatalf("resume body = %v", resumedBody)
	}
	newObj, ok := d.Rooms.Get(newRoom)
	if !ok {
		t.Fatal("resumed room not live")
	}
	foundTask := false
	for _, task := range newObj.Host.State().Tasks {
		if task.ID == "T-ARC-1" {
			foundTask = true
		}
	}
	if !foundTask {
		t.Fatalf("resumed state tasks = %+v", newObj.Host.State().Tasks)
	}
	newEvs, _ := d.Store.ListEvents(newRoom, 20)
	foundResumed := false
	for _, ev := range newEvs {
		if ev.Type == "shift_resumed" {
			foundResumed = true
		}
	}
	if !foundResumed {
		t.Fatalf("shift_resumed event missing: %+v", newEvs)
	}
	if rec := doJSONReq(t, h, http.MethodPost, "/api/shifts/resume", token, map[string]any{"code": "ZZZZ"}); rec.Code != http.StatusNotFound {
		t.Fatalf("unknown resume = %d", rec.Code)
	}
}

func TestLegacyRequestsAndStatusProjection(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 50
	d.Runtime = RuntimeConfig{OpenStand: true, Registration: true, Docs: true}
	d.Snapshot = []byte(DefaultSnapshot)
	h := NewRouter(d)
	created := doJSONReq(t, h, http.MethodPost, "/api/rooms", "", map[string]any{})
	body := legacyJSONBody(t, created)
	room, _ := body["room"].(string)
	token, _ := body["token"].(string)

	form := doJSONReq(t, h, http.MethodGet, "/api/requests/form?room="+room, "", nil)
	if form.Code != http.StatusOK {
		t.Fatalf("form = %d: %s", form.Code, form.Body.String())
	}
	formBody := legacyJSONBody(t, form)
	if _, hasRoom := formBody["room"]; hasRoom {
		t.Fatalf("form must not carry room: %v", formBody)
	}
	stands, _ := formBody["stands"].([]any)
	if len(stands) == 0 {
		t.Fatalf("form stands empty: %v", formBody)
	}
	stand, _ := stands[0].(map[string]any)
	if len(stand) != 2 || stand["id"] == nil || stand["label"] == nil {
		t.Fatalf("form stand shape = %v", stand)
	}
	if noRoomForm := doJSONReq(t, h, http.MethodGet, "/api/requests/form", "", nil); noRoomForm.Code != http.StatusOK {
		t.Fatalf("form no room = %d: %s", noRoomForm.Code, noRoomForm.Body.String())
	} else if s, _ := legacyJSONBody(t, noRoomForm)["stands"].([]any); len(s) == 0 {
		t.Fatalf("form no room stands = %v", legacyJSONBody(t, noRoomForm))
	}
	if missing := doJSONReq(t, h, http.MethodGet, "/api/requests/form?room=ZZZZ", "", nil); missing.Code != http.StatusNotFound || legacyJSONBody(t, missing)["error"] != "room_closed" {
		t.Fatalf("form closed = %d %s", missing.Code, missing.Body.String())
	}

	submitBody := map[string]any{
		"room": room, "source": "PILOT", "standId": stand["id"], "text": "Запах гари в кабине",
		"tailNumber": "RA-73001", "reporter": "Иван", "flight": "SU123",
		"crew": []any{map[string]any{"workerId": "x"}}, "priority": "AOG",
	}
	submit := doJSONReq(t, h, http.MethodPost, "/api/requests", "", submitBody)
	if submit.Code != http.StatusOK {
		t.Fatalf("submit = %d: %s", submit.Code, submit.Body.String())
	}
	submitted := legacyJSONBody(t, submit)
	if len(submitted) != 1 || !strings.HasPrefix(submitted["id"].(string), "REQ-") {
		t.Fatalf("submit response = %v", submitted)
	}
	reqID := submitted["id"].(string)
	status := doJSONReq(t, h, http.MethodGet, "/api/requests/status?room="+room+"&id="+reqID, "", nil)
	if status.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", status.Code, status.Body.String())
	}
	statusBody := legacyJSONBody(t, status)
	if len(statusBody) != 2 || statusBody["id"] != reqID || statusBody["status"] != "NEW" {
		t.Fatalf("status projection = %v", statusBody)
	}
	noRoomStatus := doJSONReq(t, h, http.MethodGet, "/api/requests/status?id="+reqID, "", nil)
	if noRoomStatus.Code != http.StatusOK || legacyJSONBody(t, noRoomStatus)["id"] != reqID {
		t.Fatalf("no-room status = %d %s", noRoomStatus.Code, noRoomStatus.Body.String())
	}

	// Validation order in host.submitRequest: text, source, stand, tail.
	cases := []struct {
		body map[string]any
		want string
	}{
		{map[string]any{"room": room, "source": "PILOT", "standId": stand["id"], "text": ""}, "bad_text"},
		{map[string]any{"room": room, "source": "BOSS", "standId": stand["id"], "text": "течь"}, "bad_source"},
		{map[string]any{"room": room, "source": "PILOT", "standId": "NOPE", "text": "течь"}, "unknown_stand"},
		{map[string]any{"room": room, "source": "PILOT", "standId": stand["id"], "text": "течь", "tailNumber": "!"}, "bad_tail"},
	}
	for _, tc := range cases {
		rec := doJSONReq(t, h, http.MethodPost, "/api/requests", "", tc.body)
		if rec.Code != http.StatusBadRequest || legacyJSONBody(t, rec)["error"] != tc.want {
			t.Fatalf("validation %s = %d %s", tc.want, rec.Code, rec.Body.String())
		}
	}
	if bad := legacyJSONRequest(t, h, http.MethodPost, "/api/requests", "", "{"); bad.Code != http.StatusBadRequest || legacyJSONBody(t, bad)["error"] != "bad_json" {
		t.Fatalf("bad json = %d %s", bad.Code, bad.Body.String())
	}
	if closed := doJSONReq(t, h, http.MethodPost, "/api/requests", "", map[string]any{"room": "ZZZZ", "source": "PILOT", "standId": stand["id"], "text": "течь"}); closed.Code != http.StatusNotFound || legacyJSONBody(t, closed)["error"] != "room_closed" {
		t.Fatalf("closed room submit = %d %s", closed.Code, closed.Body.String())
	}
	if unknown := doJSONReq(t, h, http.MethodGet, "/api/requests/status?room="+room+"&id=nope", "", nil); unknown.Code != http.StatusNotFound {
		t.Fatalf("unknown status = %d", unknown.Code)
	}

	// Rejected request projects rejectReason.
	roomObj, _ := d.Rooms.Get(room)
	rejectRaw, _ := json.Marshal(map[string]any{"type": "REJECT_REQUEST", "requestId": reqID, "reason": "не по адресу"})
	if rejected, err := roomObj.Host.ExecuteExternal("dispatcher", hub.RoleDispatcher, rejectRaw); rejected != "" || err != nil {
		t.Fatalf("reject = %q %v", rejected, err)
	}
	status = doJSONReq(t, h, http.MethodGet, "/api/requests/status?room="+room+"&id="+reqID, "", nil)
	statusBody = legacyJSONBody(t, status)
	if statusBody["status"] != "REJECTED" || statusBody["rejectReason"] != "не по адресу" {
		t.Fatalf("rejected projection = %v", statusBody)
	}
	_ = token
}

func TestLegacySessionsShapeAndRevokeScope(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 100
	d.Runtime = RuntimeConfig{OpenStand: true, Registration: true, Docs: true}
	if err := d.Users.PutUser(store.User{Login: "dispatcher", PassHash: "x", Role: hub.RoleDispatcher}); err != nil {
		t.Fatal(err)
	}
	h := NewRouter(d)
	chiefLogin := doJSONReq(t, h, http.MethodPost, "/api/login", "", map[string]any{
		"login": "chief", "password": "",
		"device": map[string]any{"id": "0123456789abcdef01234567", "label": "Chrome · Linux"},
	})
	if chiefLogin.Code != http.StatusOK {
		t.Fatalf("chief login = %d: %s", chiefLogin.Code, chiefLogin.Body.String())
	}
	chiefBody := legacyJSONBody(t, chiefLogin)
	chiefToken, _ := chiefBody["token"].(string)
	chiefSID, _ := chiefBody["sid"].(string)
	chiefRoom, _ := chiefBody["room"].(string)
	dispLogin := doJSONReq(t, h, http.MethodPost, "/api/login", "", map[string]any{
		"login": "dispatcher", "password": "", "room": chiefRoom,
		"device": map[string]any{"id": "abcdef0123456789abcdef01", "label": "Desk Disp"},
	})
	if dispLogin.Code != http.StatusOK {
		t.Fatalf("dispatcher login = %d: %s", dispLogin.Code, dispLogin.Body.String())
	}
	dispBody := legacyJSONBody(t, dispLogin)
	dispToken, _ := dispBody["token"].(string)
	dispSID, _ := dispBody["sid"].(string)
	dispDev, _ := dispBody["dev"].(string)
	if chiefSID == "" || dispSID == "" || dispDev == "" {
		t.Fatalf("login bodies = %v / %v", chiefBody, dispBody)
	}

	sessions := doJSONReq(t, h, http.MethodGet, "/api/sessions", chiefToken, nil)
	if sessions.Code != http.StatusOK {
		t.Fatalf("sessions = %d: %s", sessions.Code, sessions.Body.String())
	}
	sBody := legacyJSONBody(t, sessions)
	summary, _ := sBody["summary"].(map[string]any)
	if summary["totalSessions"].(float64) < 2 || summary["devicesCount"].(float64) < 2 {
		t.Fatalf("summary = %v", summary)
	}
	sList, _ := sBody["sessions"].([]any)
	foundChief, foundDisp := false, false
	for _, raw := range sList {
		s, _ := raw.(map[string]any)
		switch s["sid"] {
		case chiefSID:
			foundChief = true
			if s["isCurrent"] != true || s["role"] != hub.RoleShiftLead || s["devName"] != "Chrome · Linux" {
				t.Fatalf("chief session = %v", s)
			}
		case dispSID:
			foundDisp = true
		}
	}
	if !foundChief || !foundDisp {
		t.Fatalf("sessions list = %v", sList)
	}
	audit, _ := sBody["auditEvents"].([]any)
	if len(audit) < 2 {
		t.Fatalf("auditEvents = %v", audit)
	}
	firstAudit, _ := audit[0].(map[string]any)
	if firstAudit["ip"] == nil || firstAudit["role"] == nil {
		t.Fatalf("audit login fields = %v", firstAudit)
	}

	if rec := doJSONReq(t, h, http.MethodPost, "/api/sessions/revoke", chiefToken, map[string]any{}); rec.Code != http.StatusBadRequest || legacyJSONBody(t, rec)["error"] != "missing_target" {
		t.Fatalf("missing target = %d %s", rec.Code, rec.Body.String())
	}
	if rec := doJSONReq(t, h, http.MethodPost, "/api/sessions/revoke", chiefToken, map[string]any{"sid": "nope"}); rec.Code != http.StatusNotFound || legacyJSONBody(t, rec)["error"] != "not_found" {
		t.Fatalf("unknown sid = %d %s", rec.Code, rec.Body.String())
	}
	if rec := doJSONReq(t, h, http.MethodPost, "/api/sessions/revoke", dispToken, map[string]any{"sid": chiefSID}); rec.Code != http.StatusForbidden || legacyJSONBody(t, rec)["error"] != "forbidden" {
		t.Fatalf("dispatcher revoking chief = %d %s", rec.Code, rec.Body.String())
	}
	revoke := doJSONReq(t, h, http.MethodPost, "/api/sessions/revoke", chiefToken, map[string]any{"sid": dispSID})
	if revoke.Code != http.StatusOK {
		t.Fatalf("revoke = %d: %s", revoke.Code, revoke.Body.String())
	}
	revBody := legacyJSONBody(t, revoke)
	if revBody["revokedCount"] != float64(1) || revBody["sid"] != dispSID || revBody["dev"] != nil {
		t.Fatalf("revoke body = %v", revBody)
	}
	if me := doJSONReq(t, h, http.MethodGet, "/api/v1/me", dispToken, nil); me.Code != http.StatusUnauthorized {
		t.Fatalf("revoked token = %d", me.Code)
	}

	// Device revoke removes all sessions of that device.
	disp2 := doJSONReq(t, h, http.MethodPost, "/api/login", "", map[string]any{
		"login": "dispatcher", "password": "", "room": chiefRoom,
		"device": map[string]any{"id": "111122223333444455556666", "label": "Shared Terminal"},
	})
	disp2Body := legacyJSONBody(t, disp2)
	disp2Token, _ := disp2Body["token"].(string)
	disp2Dev, _ := disp2Body["dev"].(string)
	if disp2Token == "" || disp2Dev == "" {
		t.Fatalf("disp2 login = %v", disp2Body)
	}
	devRevoke := doJSONReq(t, h, http.MethodPost, "/api/sessions/revoke", chiefToken, map[string]any{"dev": disp2Dev})
	if devRevoke.Code != http.StatusOK || legacyJSONBody(t, devRevoke)["revokedCount"].(float64) < 1 {
		t.Fatalf("device revoke = %d %s", devRevoke.Code, devRevoke.Body.String())
	}
	if me := doJSONReq(t, h, http.MethodGet, "/api/v1/me", disp2Token, nil); me.Code != http.StatusUnauthorized {
		t.Fatalf("device revoked token = %d", me.Code)
	}
}

func TestLegacyWorkersValidationAndManualAck(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 50
	d.Snapshot = []byte(DefaultSnapshot)
	h := NewRouter(d)
	reg := doJSONReq(t, h, http.MethodPost, "/api/register", "", map[string]any{
		"login": "wlead", "password": "password1", "role": "SHIFT_LEAD", "create": true, "pin": "2468",
	})
	if reg.Code != http.StatusOK {
		t.Fatalf("register = %d: %s", reg.Code, reg.Body.String())
	}
	regBody := legacyJSONBody(t, reg)
	token, _ := regBody["token"].(string)
	room, _ := regBody["room"].(string)
	roomObj, _ := d.Rooms.Get(room)

	create := doJSONReq(t, h, http.MethodPost, "/api/v1/workers", token, map[string]any{
		"lastName": "Паритетов", "firstName": "Иван", "category": "B1", "baseId": "PTO_1",
		"transport": "WALK", "employeeNumber": "AT-9001", "respondsViaApi": true,
	})
	if create.Code != http.StatusCreated {
		t.Fatalf("create worker = %d: %s", create.Code, create.Body.String())
	}
	id, _ := legacyJSONBody(t, create)["id"].(string)
	if id == "" {
		t.Fatalf("worker id missing: %s", create.Body.String())
	}
	manualAck := func() map[string]bool {
		out := map[string]bool{}
		for _, wid := range roomObj.Host.State().ManualAckWorkerIds {
			out[wid] = true
		}
		return out
	}
	if !manualAck()[id] {
		t.Fatalf("externalAck worker not added to manualAck: %v", roomObj.Host.State().ManualAckWorkerIds)
	}

	badCreate := []map[string]any{
		{"lastName": "Иванов", "firstName": "Иван", "category": "B1", "baseId": "PTO_1", "aircraftGroups": []any{"HELICOPTER"}},
		{"lastName": "Иванов", "firstName": "Иван", "category": "B1", "baseId": "PTO_1", "aircraftGroups": []any{"NARROW", "WIDE", "REGIONAL", "NARROW"}},
		{"lastName": "Иванов", "firstName": "Иван", "category": "B1", "baseId": "PTO_1", "aircraftGroups": "NARROW"},
		{"lastName": "Иванов", "firstName": "Иван", "category": "B1", "baseId": "PTO_1", "phone": 1234567},
		{"lastName": "Иванов", "firstName": "Иван", "category": "B1", "baseId": "PTO_1", "position": "инженер <b>"},
	}
	for i, payload := range badCreate {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/workers", token, payload)
		if rec.Code != http.StatusBadRequest || legacyJSONBody(t, rec)["error"] != "bad_worker" {
			t.Fatalf("bad create %d = %d %s", i, rec.Code, rec.Body.String())
		}
	}

	// RespondsViaApi false removes the worker from the manual-ack set again.
	patch := doJSONReq(t, h, http.MethodPatch, "/api/v1/workers/"+id, token, map[string]any{"respondsViaApi": false})
	if patch.Code != http.StatusOK || legacyJSONBody(t, patch)["respondsViaApi"] != false {
		t.Fatalf("patch respondsViaApi = %d: %s", patch.Code, patch.Body.String())
	}
	if manualAck()[id] {
		t.Fatalf("worker still in manualAck after false: %v", roomObj.Host.State().ManualAckWorkerIds)
	}

	badPatch := []map[string]any{
		{"category": "X"},
		{"transport": "BICYCLE"},
		{"baseId": strings.Repeat("A", 41)},
		{"employeeNumber": "bad number"},
		{"ratings": []any{
			map[string]any{"aircraftTypes": []any{"A"}, "validUntil": "2030-01-01"},
			map[string]any{"aircraftTypes": []any{"A"}, "validUntil": "2030-01-01"},
			map[string]any{"aircraftTypes": []any{"A"}, "validUntil": "2030-01-01"},
			map[string]any{"aircraftTypes": []any{"A"}, "validUntil": "2030-01-01"},
			map[string]any{"aircraftTypes": []any{"A"}, "validUntil": "2030-01-01"},
			map[string]any{"aircraftTypes": []any{"A"}, "validUntil": "2030-01-01"},
			map[string]any{"aircraftTypes": []any{"A"}, "validUntil": "2030-01-01"},
		}},
		{"phone": "+7 999"},
	}
	for i, payload := range badPatch {
		rec := doJSONReq(t, h, http.MethodPatch, "/api/v1/workers/"+id, token, payload)
		if rec.Code != http.StatusBadRequest || legacyJSONBody(t, rec)["error"] != "bad_worker_update" {
			t.Fatalf("bad patch %d = %d %s", i, rec.Code, rec.Body.String())
		}
	}
	get := doJSONReq(t, h, http.MethodGet, "/api/v1/workers/"+id, token, nil)
	worker := legacyJSONBody(t, get)
	if worker["employeeNumber"] != "AT-9001" || worker["category"] != "B1" || worker["transport"] != "WALK" {
		t.Fatalf("rejected patches changed worker: %v", worker)
	}
}

func TestAnomaliesUseBuiltinSVOStands(t *testing.T) {
	d := testDeps(t)
	dd := &deps{Deps: d}
	stand := engine.BuiltinStands("SVO")[0]
	reg := engine.Regulation{AnomalyQueueMin: 10, SlaMinutes: 15, AnomalyReplySec: 60, AnomalyRouteStallSec: 60, AnomalyGpsLostSec: 45}
	st := engine.State{AirfieldMode: "SVO", SimClockSec: 100, Regulation: reg}
	st.Tasks = []engine.OtoTask{{
		ID: "A1", Status: "QUEUED", StandID: stand.ID, StandLabel: "Стоянка " + stand.Label,
		Priority: "ROUTINE", CategoryCode: "B1", CreatedAtSimSec: floatPtr(0), SlaLimitMinutes: 15,
	}}
	anomalies := dd.v1ShiftAnomalies("AN1", st)
	detail := ""
	for _, a := range anomalies {
		if a.Kind == "NO_QUALIFIED" {
			detail = a.Detail
		}
	}
	if stand.AircraftType == "" || !strings.Contains(detail, stand.AircraftType) {
		t.Fatalf("anomaly detail = %q, want built-in aircraft type %q", detail, stand.AircraftType)
	}
	st.Tasks[0].AircraftType = "Boeing 777-300ER"
	anomalies = dd.v1ShiftAnomalies("AN2", st)
	for _, a := range anomalies {
		if a.Kind == "NO_QUALIFIED" && !strings.Contains(a.Detail, "Boeing 777-300ER") {
			t.Fatalf("task aircraftType not preserved: %q", a.Detail)
		}
	}
}

func TestLegacyLoginFailedEventsAndPinMisses(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 1000
	h := NewRouter(d)
	reg := doJSONReq(t, h, http.MethodPost, "/api/register", "", map[string]any{
		"login": "plead", "password": "password1", "role": "SHIFT_LEAD", "create": true, "pin": "2468",
	})
	if reg.Code != http.StatusOK {
		t.Fatalf("register = %d: %s", reg.Code, reg.Body.String())
	}
	room, _ := legacyJSONBody(t, reg)["room"].(string)

	if rec := doJSONReq(t, h, http.MethodPost, "/api/login", "", map[string]any{"login": "chief", "password": "wrong"}); rec.Code != http.StatusUnauthorized {
		t.Fatalf("wrong password login = %d", rec.Code)
	}
	if rec := doJSONReq(t, h, http.MethodPost, "/api/account/check", "", map[string]any{"login": "chief", "password": "wrong"}); rec.Code != http.StatusUnauthorized {
		t.Fatalf("wrong password account check = %d", rec.Code)
	}
	events, _ := d.Store.ListEvents("", 50)
	failed := 0
	for _, ev := range events {
		if ev.Type == "login_failed" && ev.Room == "" {
			var data map[string]any
			_ = json.Unmarshal(ev.Data, &data)
			if data["reason"] == "password" && data["ip"] != nil {
				failed++
			}
		}
	}
	if failed < 2 {
		t.Fatalf("password login_failed events = %d (%+v)", failed, events)
	}

	for i := 0; i < 30; i++ {
		rec := doJSONReq(t, h, http.MethodPost, "/api/login", "", map[string]any{
			"login": "w1", "password": "0000", "room": room,
		})
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("wrong pin attempt %d = %d: %s", i+1, rec.Code, rec.Body.String())
		}
	}
	blocked := doJSONReq(t, h, http.MethodPost, "/api/login", "", map[string]any{
		"login": "w1", "password": "2468", "room": room,
	})
	if blocked.Code != http.StatusTooManyRequests || legacyJSONBody(t, blocked)["error"] != "too_many_attempts" {
		t.Fatalf("pin misses not limited: %d %s", blocked.Code, blocked.Body.String())
	}
	events, _ = d.Store.ListEvents("", 200)
	workerFailed := 0
	for _, ev := range events {
		if ev.Type == "login_failed" {
			var data map[string]any
			_ = json.Unmarshal(ev.Data, &data)
			if data["reason"] == "worker_or_pin" {
				workerFailed++
			}
		}
	}
	if workerFailed < 30 {
		t.Fatalf("worker_or_pin login_failed events = %d", workerFailed)
	}

	// Malformed refresh is bad_json; an empty object is unauthorized.
	if rec := legacyJSONRequest(t, h, http.MethodPost, "/api/refresh", "", "{"); rec.Code != http.StatusBadRequest || legacyJSONBody(t, rec)["error"] != "bad_json" {
		t.Fatalf("refresh bad json = %d %s", rec.Code, rec.Body.String())
	}
	if rec := doJSONReq(t, h, http.MethodPost, "/api/refresh", "", map[string]any{}); rec.Code != http.StatusUnauthorized {
		t.Fatalf("refresh empty = %d", rec.Code)
	}
	if rec := doJSONReq(t, h, http.MethodPost, "/api/role", "", map[string]any{}); rec.Code != http.StatusUnauthorized {
		t.Fatalf("role unauth = %d", rec.Code)
	}
}

func TestVehicleRosterDefaultCallsignOrder(t *testing.T) {
	eng, err := engine.Restore([]byte(DefaultSnapshot))
	if err != nil {
		t.Fatal(err)
	}
	rows := v1VehicleRoster(eng.State())
	kindsOf := func(parking string) []string {
		out := []string{}
		seen := map[string]bool{}
		for _, row := range rows {
			if row.ParkingID != parking || row.Kind == "" {
				continue
			}
			if !seen[row.Kind] {
				seen[row.Kind] = true
				out = append(out, row.Kind)
			}
		}
		return out
	}
	want1 := []string{"LIFT", "AVIONICS_TEST_SET", "BORESCOPE_CART", "OIL_TRUCK", "GPU", "NITROGEN_CART", "HYDRAULIC_CART", "WHEEL_CHANGE_TRUCK"}
	want2 := []string{"LIFT", "AVIONICS_TEST_SET", "FUEL_TRUCK", "OIL_TRUCK", "BORESCOPE_CART", "GPU", "NITROGEN_CART", "OXYGEN_CART", "AIR_START_UNIT"}
	got1, got2 := kindsOf("PARKING_1"), kindsOf("PARKING_2")
	if fmt.Sprint(got1) != fmt.Sprint(want1) || fmt.Sprint(got2) != fmt.Sprint(want2) {
		t.Fatalf("default kind order P1=%v P2=%v", got1, got2)
	}
	// The first specialized callsign on PARKING_1 follows the service class and LIFT.
	foundLift := false
	for _, row := range rows {
		if row.ParkingID == "PARKING_1" && row.Kind == "LIFT" {
			if row.Callsign != "АВ-11" {
				t.Fatalf("LIFT callsign = %q, want АВ-11", row.Callsign)
			}
			foundLift = true
			break
		}
	}
	if !foundLift {
		t.Fatal("no LIFT row on PARKING_1")
	}
}

func TestLegacyRoleAndLogoutRevokeRefreshTokens(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 20
	d.Runtime = RuntimeConfig{OpenStand: true, Registration: true, Docs: true}
	h := NewRouter(d)
	reg := doJSONReq(t, h, http.MethodPost, "/api/register", "", map[string]any{
		"login": "ruser", "password": "password1", "role": "DISPATCHER",
	})
	if reg.Code != http.StatusOK {
		t.Fatalf("register = %d: %s", reg.Code, reg.Body.String())
	}
	body := legacyJSONBody(t, reg)
	token, _ := body["token"].(string)
	refresh, _ := body["refreshToken"].(string)
	switched := doJSONReq(t, h, http.MethodPost, "/api/role", token, map[string]any{
		"role": "SHIFT_LEAD", "refreshToken": refresh,
	})
	if switched.Code != http.StatusOK {
		t.Fatalf("role = %d: %s", switched.Code, switched.Body.String())
	}
	if me := doJSONReq(t, h, http.MethodGet, "/api/v1/me", token, nil); me.Code != http.StatusUnauthorized {
		t.Fatalf("old access after role = %d", me.Code)
	}
	if rec := doJSONReq(t, h, http.MethodPost, "/api/refresh", "", map[string]any{"refreshToken": refresh}); rec.Code != http.StatusUnauthorized {
		t.Fatalf("old refresh after role = %d", rec.Code)
	}
	// Empty role body is bad_role, malformed JSON is bad_json.
	newBody := legacyJSONBody(t, switched)
	newToken, _ := newBody["token"].(string)
	newRefresh, _ := newBody["refreshToken"].(string)
	if newToken == "" || newRefresh == "" {
		t.Fatalf("switched body = %v", newBody)
	}
	if rec := legacyJSONRequest(t, h, http.MethodPost, "/api/role", newToken, ""); rec.Code != http.StatusBadRequest || legacyJSONBody(t, rec)["error"] != "bad_role" {
		t.Fatalf("role empty body = %d %s", rec.Code, rec.Body.String())
	}
	if rec := legacyJSONRequest(t, h, http.MethodPost, "/api/role", newToken, "{"); rec.Code != http.StatusBadRequest || legacyJSONBody(t, rec)["error"] != "bad_json" {
		t.Fatalf("role bad json = %d %s", rec.Code, rec.Body.String())
	}
	logout := doJSONReq(t, h, http.MethodPost, "/api/logout", newToken, map[string]any{"refreshToken": newRefresh})
	if logout.Code != http.StatusOK {
		t.Fatalf("logout = %d: %s", logout.Code, logout.Body.String())
	}
	if me := doJSONReq(t, h, http.MethodGet, "/api/v1/me", newToken, nil); me.Code != http.StatusUnauthorized {
		t.Fatalf("token after logout = %d", me.Code)
	}
	if rec := doJSONReq(t, h, http.MethodPost, "/api/refresh", "", map[string]any{"refreshToken": newRefresh}); rec.Code != http.StatusUnauthorized {
		t.Fatalf("refresh after logout = %d", rec.Code)
	}
}

func TestLegacyRoomsClosedStandDeviceFields(t *testing.T) {
	// A shift created on the open stand keeps device info in the issued tokens.
	d := testDeps(t)
	d.LoginLimit = 20
	d.Runtime = RuntimeConfig{OpenStand: true, Registration: true, Docs: true}
	h := NewRouter(d)
	rec := doJSONReq(t, h, http.MethodPost, "/api/rooms", "", map[string]any{
		"device": map[string]any{"id": "abcdef0123456789abcdef01", "label": "Desk"},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("rooms = %d: %s", rec.Code, rec.Body.String())
	}
	body := legacyJSONBody(t, rec)
	if body["dev"] == nil || body["deviceId"] != "abcdef0123456789abcdef01" || body["devName"] != "Desk" {
		t.Fatalf("device fields = %v", body)
	}
	if rec := legacyJSONRequest(t, h, http.MethodPost, "/api/rooms", "", "{"); rec.Code != http.StatusOK {
		t.Fatalf("malformed optional body = %d: %s", rec.Code, rec.Body.String())
	}
}
