package httpapi

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
)

func v1FaultListIDs(t *testing.T, body map[string]any) []string {
	t.Helper()
	raw, _ := body["items"].([]any)
	ids := make([]string, 0, len(raw))
	for _, item := range raw {
		row, _ := item.(map[string]any)
		if id, _ := row["id"].(string); id != "" {
			ids = append(ids, id)
		}
	}
	return ids
}

func v1ContainsString(list []string, want string) bool {
	for _, item := range list {
		if item == want {
			return true
		}
	}
	return false
}

func v1IssueRoomToken(t *testing.T, d Deps, login, role, room string) string {
	t.Helper()
	token, err := auth.IssueJWT(auth.Claims{
		Login: login, Role: role, Room: room, SID: login + "-sid-" + room, Typ: "access",
	}, d.Secret, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return token
}

func TestV1FaultsAndRequests(t *testing.T) {
	d := testDeps(t)
	room, token := v1SVRoom(t, d, "FT10", 10, 10, nil)
	h := NewRouter(d)
	_ = room

	const customFault = "fault_t10_custom"
	faultBody := map[string]any{
		"id": customFault, "name": "Тестовая неисправность T10", "ata": "29",
		"category": "B1", "priority": "AOG",
		"requiredCrew":    []any{map[string]any{"category": "B1", "count": 2}},
		"requiredVehicle": "LIFT", "workSec": 900,
		"part": "Тестовая деталь", "keywords": "тест t10 гидравлика",
	}

	t.Run("create fault", func(t *testing.T) {
		rec := v1Req(t, h, http.MethodPost, "/api/v1/faults", token, nil, faultBody)
		if rec.Code != http.StatusCreated {
			t.Fatalf("create fault = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		if body["id"] != customFault || body["name"] != "Тестовая неисправность T10" {
			t.Fatalf("fault = %v", body)
		}
		if body["oftenAog"] != true || body["priority"] != "URGENT" {
			t.Fatalf("AOG mapping = oftenAog %v priority %v", body["oftenAog"], body["priority"])
		}
		crew, _ := body["requiredCrew"].([]any)
		if len(crew) != 1 {
			t.Fatalf("requiredCrew = %v", body["requiredCrew"])
		}
		row, _ := crew[0].(map[string]any)
		if row["category"] != "B1" || row["count"] != float64(2) {
			t.Fatalf("requiredCrew row = %v", row)
		}
		if body["requiredVehicle"] != "LIFT" || body["part"] != "Тестовая деталь" {
			t.Fatalf("fault fields = %v", body)
		}

		dup := v1Req(t, h, http.MethodPost, "/api/v1/faults", token, nil, faultBody)
		v1WantError(t, dup, http.StatusConflict, "fault_exists")

		empty := v1Req(t, h, http.MethodPost, "/api/v1/faults", token, nil, map[string]any{
			"id": "", "name": "Пустой идентификатор", "ata": "29", "category": "B1",
		})
		v1WantError(t, empty, http.StatusBadRequest, "bad_fault")
	})

	t.Run("list and get fault", func(t *testing.T) {
		rec := v1Req(t, h, http.MethodGet, "/api/v1/faults?q=Тестовая&ata=29&category=B1", token, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("list faults = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		if !v1ContainsString(v1FaultListIDs(t, body), customFault) {
			t.Fatalf("list q=Тестовая = %v", body["items"])
		}
		if body["total"] != float64(1) {
			t.Fatalf("total = %v (items %v)", body["total"], body["items"])
		}

		get := v1Req(t, h, http.MethodGet, "/api/v1/faults/"+customFault, token, nil, nil)
		if get.Code != http.StatusOK || v1Body(t, get)["id"] != customFault {
			t.Fatalf("get fault = %d: %s", get.Code, get.Body.String())
		}
	})

	t.Run("patch fault", func(t *testing.T) {
		rec := v1Req(t, h, http.MethodPatch, "/api/v1/faults/"+customFault, token, nil, map[string]any{
			"name": "Тестовая неисправность T10 обновлённая", "priority": "ROUTINE", "oftenAog": false, "part": nil,
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("patch fault = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		if body["name"] != "Тестовая неисправность T10 обновлённая" || body["priority"] != "ROUTINE" || body["oftenAog"] != false {
			t.Fatalf("patched fault = %v", body)
		}
		if body["part"] != nil {
			t.Fatalf("part = %v, want null", body["part"])
		}
	})

	t.Run("patch merges repeated overrides", func(t *testing.T) {
		first := v1Req(t, h, http.MethodPatch, "/api/v1/faults/fault_hyd_pump", token, nil, map[string]any{
			"priority": "ROUTINE",
		})
		if first.Code != http.StatusOK || v1Body(t, first)["priority"] != "ROUTINE" {
			t.Fatalf("first patch = %d: %s", first.Code, first.Body.String())
		}
		second := v1Req(t, h, http.MethodPatch, "/api/v1/faults/fault_hyd_pump", token, nil, map[string]any{
			"mel": "B",
		})
		if second.Code != http.StatusOK {
			t.Fatalf("second patch = %d: %s", second.Code, second.Body.String())
		}
		body := v1Body(t, second)
		if body["priority"] != "ROUTINE" || body["mel"] != "B" {
			t.Fatalf("merged patch lost earlier fields: %v", body)
		}
		get := v1Req(t, h, http.MethodGet, "/api/v1/faults/fault_hyd_pump", token, nil, nil)
		read := v1Body(t, get)
		if read["priority"] != "ROUTINE" || read["mel"] != "B" {
			t.Fatalf("stored override = %v", read)
		}
	})

	t.Run("fault search synonyms", func(t *testing.T) {
		lift := v1Req(t, h, http.MethodGet, "/api/v1/faults?q=Подъёмник", token, nil, nil)
		if lift.Code != http.StatusOK {
			t.Fatalf("search lift = %d: %s", lift.Code, lift.Body.String())
		}
		if !v1ContainsString(v1FaultListIDs(t, v1Body(t, lift)), "fault_aileron_play") {
			t.Fatalf("Подъёмник did not find LIFT positions: %v", v1Body(t, lift)["items"])
		}
		hyd := v1Req(t, h, http.MethodGet, "/api/v1/faults?q=гидросистем", token, nil, nil)
		if !v1ContainsString(v1FaultListIDs(t, v1Body(t, hyd)), "fault_hyd_pump") {
			t.Fatalf("гидросистем did not find ATA 29 positions: %v", v1Body(t, hyd)["items"])
		}
		leak := v1Req(t, h, http.MethodGet, "/api/v1/faults?q=гидравлика", token, nil, nil)
		if !v1ContainsString(v1FaultListIDs(t, v1Body(t, leak)), "fault_hydraulic_leak_gear") {
			t.Fatalf("гидравлика did not find hydraulic positions: %v", v1Body(t, leak)["items"])
		}
	})

	t.Run("import faults", func(t *testing.T) {
		items := []any{
			map[string]any{"id": "fault_t10_import", "name": "Импортированная неисправность T10", "ata": "32", "category": "B1"},
		}
		rec := v1Req(t, h, http.MethodPost, "/api/v1/faults/import", token, nil, map[string]any{"items": items})
		if rec.Code != http.StatusOK {
			t.Fatalf("import = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		if body["applied"] != float64(1) || body["created"] != float64(1) || body["updated"] != float64(0) {
			t.Fatalf("import result = %v", body)
		}

		items = []any{
			map[string]any{"id": "fault_t10_import", "name": "Импортированная неисправность T10 v2"},
			map[string]any{"name": "Без идентификатора"},
		}
		rec = v1Req(t, h, http.MethodPost, "/api/v1/faults/import", token, nil, map[string]any{"items": items})
		if rec.Code != http.StatusOK {
			t.Fatalf("import update = %d: %s", rec.Code, rec.Body.String())
		}
		body = v1Body(t, rec)
		if body["applied"] != float64(1) || body["created"] != float64(0) || body["updated"] != float64(1) {
			t.Fatalf("import update result = %v", body)
		}
		rejected, _ := body["rejected"].([]any)
		if len(rejected) != 1 {
			t.Fatalf("rejected = %v", body["rejected"])
		}
		row, _ := rejected[0].(map[string]any)
		if row["index"] != float64(1) || row["error"] != "bad_fault" {
			t.Fatalf("rejected row = %v", row)
		}
	})

	t.Run("delete fault", func(t *testing.T) {
		rec := v1Req(t, h, http.MethodDelete, "/api/v1/faults/"+customFault, token, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("delete fault = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		if body["removed"] != true || body["id"] != customFault {
			t.Fatalf("delete = %v", body)
		}
		gone := v1Req(t, h, http.MethodGet, "/api/v1/faults/"+customFault, token, nil, nil)
		v1WantError(t, gone, http.StatusNotFound, "unknown_fault")
	})

	t.Run("delete builtin fault hides it", func(t *testing.T) {
		rec := v1Req(t, h, http.MethodDelete, "/api/v1/faults/fault_wiper", token, nil, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("delete builtin = %d: %s", rec.Code, rec.Body.String())
		}
		gone := v1Req(t, h, http.MethodGet, "/api/v1/faults/fault_wiper", token, nil, nil)
		v1WantError(t, gone, http.StatusNotFound, "unknown_fault")
		readd := v1Req(t, h, http.MethodPost, "/api/v1/faults", token, nil, map[string]any{
			"id": "fault_wiper", "name": "Стеклоочиститель заново", "ata": "30", "category": "B1",
		})
		v1WantError(t, readd, http.StatusBadRequest, "bad_fault")
	})

	t.Run("WS remove fault hides and keeps override", func(t *testing.T) {
		raw, _ := json.Marshal(map[string]any{"type": "REMOVE_FAULT", "faultId": "fault_hyd_pump"})
		if err := room.Host.DispatchJSON(raw); err != nil {
			t.Fatalf("dispatch REMOVE_FAULT: %v", err)
		}
		gone := v1Req(t, h, http.MethodGet, "/api/v1/faults/fault_hyd_pump", token, nil, nil)
		v1WantError(t, gone, http.StatusNotFound, "unknown_fault")
		st := room.Host.State()
		var patch map[string]any
		if err := json.Unmarshal(st.FaultCatalog.Overrides["fault_hyd_pump"], &patch); err != nil {
			t.Fatalf("override not stored: %v", err)
		}
		if patch["hidden"] != true || patch["priority"] != "ROUTINE" || patch["mel"] != "B" {
			t.Fatalf("override = %v, want hidden + earlier patch", patch)
		}
	})

	var requestID, acceptedCallID string
	t.Run("create request and duplicate externalRef", func(t *testing.T) {
		body := map[string]any{
			"source": "PILOT", "stand": "1A", "text": "Течёт гидравлика на стоянке",
			"reporter": "Иван Петров", "tail": "RA-12345", "flight": "SU123",
			"externalRef": "EXT-T10-REQUEST",
		}
		rec := v1Req(t, h, http.MethodPost, "/api/v1/requests", token, nil, body)
		if rec.Code != http.StatusCreated {
			t.Fatalf("create request = %d: %s", rec.Code, rec.Body.String())
		}
		view := v1Body(t, rec)
		requestID, _ = view["id"].(string)
		if requestID == "" || view["state"] != "NEW" || view["stand"] != "1A" || view["standId"] != "STAND_1A" {
			t.Fatalf("request view = %v", view)
		}
		if view["reporter"] != "Иван Петров" || view["tail"] != "RA-12345" || view["flight"] != "SU123" {
			t.Fatalf("request fields = %v", view)
		}
		if view["reportedAt"] == "" {
			t.Fatalf("reportedAt missing: %v", view)
		}

		dup := v1Req(t, h, http.MethodPost, "/api/v1/requests", token, nil, body)
		if dup.Code != http.StatusCreated {
			t.Fatalf("duplicate request = %d: %s", dup.Code, dup.Body.String())
		}
		if id, _ := v1Body(t, dup)["id"].(string); id != requestID {
			t.Fatalf("duplicate externalRef id = %s, want %s", id, requestID)
		}

		list := v1Req(t, h, http.MethodGet, "/api/v1/requests?state=NEW", token, nil, nil)
		if list.Code != http.StatusOK {
			t.Fatalf("list requests = %d: %s", list.Code, list.Body.String())
		}
		if !v1ContainsString(v1FaultListIDs(t, v1Body(t, list)), requestID) {
			t.Fatalf("requests list = %v", v1Body(t, list)["items"])
		}

		get := v1Req(t, h, http.MethodGet, "/api/v1/requests/"+requestID, token, nil, nil)
		if get.Code != http.StatusOK || v1Body(t, get)["id"] != requestID {
			t.Fatalf("get request = %d: %s", get.Code, get.Body.String())
		}
	})

	t.Run("request list is newest first", func(t *testing.T) {
		makeReq := func(ref string) string {
			rec := v1Req(t, h, http.MethodPost, "/api/v1/requests", token, nil, map[string]any{
				"source": "PILOT", "stand": "1A", "text": "Очередь заявок " + ref,
				"externalRef": ref,
			})
			if rec.Code != http.StatusCreated {
				t.Fatalf("create %s = %d: %s", ref, rec.Code, rec.Body.String())
			}
			id, _ := v1Body(t, rec)["id"].(string)
			return id
		}
		older := makeReq("EXT-T10-ORDER-A")
		newer := makeReq("EXT-T10-ORDER-B")
		list := v1Req(t, h, http.MethodGet, "/api/v1/requests?state=NEW", token, nil, nil)
		ids := v1FaultListIDs(t, v1Body(t, list))
		olderAt, newerAt := -1, -1
		for i, id := range ids {
			if id == older {
				olderAt = i
			}
			if id == newer {
				newerAt = i
			}
		}
		if newerAt < 0 || olderAt < 0 || newerAt >= olderAt {
			t.Fatalf("request order = %v (older %d, newer %d)", ids, olderAt, newerAt)
		}
	})

	t.Run("accept request creates call", func(t *testing.T) {
		rec := v1Req(t, h, http.MethodPost, "/api/v1/requests/"+requestID+"/accept", token, nil, map[string]any{
			"faultId": "fault_tire_pressure",
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("accept = %d: %s", rec.Code, rec.Body.String())
		}
		call := v1Body(t, rec)
		acceptedCallID, _ = call["id"].(string)
		if acceptedCallID == "" || call["requestId"] != requestID {
			t.Fatalf("accepted call = %v", call)
		}

		get := v1Req(t, h, http.MethodGet, "/api/v1/requests/"+requestID, token, nil, nil)
		if get.Code != http.StatusOK {
			t.Fatalf("get accepted request = %d: %s", get.Code, get.Body.String())
		}
		view := v1Body(t, get)
		if view["state"] != "ACCEPTED" || view["callId"] != acceptedCallID {
			t.Fatalf("accepted request view = %v", view)
		}
		if view["callState"] == "" {
			t.Fatalf("accepted request callState missing: %v", view)
		}
		// The same engine snapshot must contain both the call and the decided
		// request: acceptance is part of CmdCreateCall, not a later mutation.
		st := room.Host.State()
		decided := false
		for _, req := range st.Requests {
			if req.ID == requestID {
				decided = req.Status == "ACCEPTED" && req.TaskID == acceptedCallID
			}
		}
		if !decided || v1FindTask(st, acceptedCallID) == nil {
			t.Fatalf("post-accept snapshot request=%v call=%v", st.Requests, v1FindTask(st, acceptedCallID) != nil)
		}

		reject := v1Req(t, h, http.MethodPost, "/api/v1/requests/"+requestID+"/reject", token, nil, map[string]any{
			"reason": "поздно",
		})
		v1WantError(t, reject, http.StatusNotFound, "unknown_request")
	})

	t.Run("reject request", func(t *testing.T) {
		created := v1Req(t, h, http.MethodPost, "/api/v1/requests", token, nil, map[string]any{
			"source": "GROUND_STAFF", "stand": "2", "text": "Посторонний предмет у борта",
			"externalRef": "EXT-T10-REJECT",
		})
		if created.Code != http.StatusCreated {
			t.Fatalf("create reject request = %d: %s", created.Code, created.Body.String())
		}
		id, _ := v1Body(t, created)["id"].(string)
		for _, reasonBody := range []map[string]any{{}, {"reason": "   "}} {
			bad := v1Req(t, h, http.MethodPost, "/api/v1/requests/"+id+"/reject", token, nil, reasonBody)
			v1WantError(t, bad, http.StatusBadRequest, "bad_command")
		}
		rec := v1Req(t, h, http.MethodPost, "/api/v1/requests/"+id+"/reject", token, nil, map[string]any{
			"reason": "Не по адресу смены",
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("reject = %d: %s", rec.Code, rec.Body.String())
		}
		view := v1Body(t, rec)
		if view["state"] != "REJECTED" || view["rejectReason"] != "Не по адресу смены" {
			t.Fatalf("rejected request = %v", view)
		}

		again := v1Req(t, h, http.MethodPost, "/api/v1/requests/"+id+"/reject", token, nil, map[string]any{
			"reason": "Повтор",
		})
		v1WantError(t, again, http.StatusNotFound, "unknown_request")

		acceptAgain := v1Req(t, h, http.MethodPost, "/api/v1/requests/"+id+"/accept", token, nil, map[string]any{
			"faultId": "fault_tire_pressure",
		})
		v1WantError(t, acceptAgain, http.StatusNotFound, "unknown_request")
	})

	t.Run("unknown ids", func(t *testing.T) {
		for _, tc := range []struct {
			method, path string
			body         any
			code         string
		}{
			{http.MethodGet, "/api/v1/faults/no-such-fault", nil, "unknown_fault"},
			{http.MethodPatch, "/api/v1/faults/no-such-fault", map[string]any{"name": "Нет"}, "unknown_fault"},
			{http.MethodDelete, "/api/v1/faults/no-such-fault", nil, "unknown_fault"},
			{http.MethodGet, "/api/v1/requests/no-such-request", nil, "unknown_request"},
			{http.MethodPost, "/api/v1/requests/no-such-request/accept", map[string]any{"faultId": "fault_tire_pressure"}, "unknown_request"},
			{http.MethodPost, "/api/v1/requests/no-such-request/reject", map[string]any{"reason": "нет"}, "unknown_request"},
		} {
			rec := v1Req(t, h, tc.method, tc.path, token, nil, tc.body)
			v1WantError(t, rec, http.StatusNotFound, tc.code)
		}
		missing := v1Req(t, h, http.MethodGet, "/api/v1/requests/no-such-request", token, nil, nil)
		if msg := v1WantError(t, missing, http.StatusNotFound, "unknown_request")["message"]; msg != "Такой заявки нет" {
			t.Fatalf("unknown_request message = %v", msg)
		}
	})

	t.Run("request validation", func(t *testing.T) {
		badSource := v1Req(t, h, http.MethodPost, "/api/v1/requests", token, nil, map[string]any{
			"source": "UNKNOWN", "stand": "1A", "text": "Течёт гидравлика",
		})
		v1WantError(t, badSource, http.StatusBadRequest, "bad_source")
		badStand := v1Req(t, h, http.MethodPost, "/api/v1/requests", token, nil, map[string]any{
			"source": "PILOT", "stand": "NO-SUCH-STAND", "text": "Течёт гидравлика",
		})
		v1WantError(t, badStand, http.StatusBadRequest, "unknown_stand")
		badText := v1Req(t, h, http.MethodPost, "/api/v1/requests", token, nil, map[string]any{
			"source": "PILOT", "stand": "1A", "text": "ok",
		})
		v1WantError(t, badText, http.StatusBadRequest, "bad_text")

		long := v1Req(t, h, http.MethodPost, "/api/v1/requests", token, nil, map[string]any{
			"source": "PILOT", "stand": "1A", "text": strings.Repeat("я", 600),
			"externalRef": "EXT-T10-LONG",
		})
		if long.Code != http.StatusCreated {
			t.Fatalf("long text = %d: %s", long.Code, long.Body.String())
		}
		text, _ := v1Body(t, long)["text"].(string)
		if utf8.RuneCountInString(text) != 500 || !utf8.ValidString(text) {
			t.Fatalf("long text runes = %d valid=%v", utf8.RuneCountInString(text), utf8.ValidString(text))
		}
	})

	t.Run("scope failures", func(t *testing.T) {
		dispatcher := v1IssueRoomToken(t, d, "disp-ft10", hub.RoleDispatcher, "FT10")
		rec := v1Req(t, h, http.MethodPost, "/api/v1/faults", dispatcher, nil, faultBody)
		v1WantError(t, rec, http.StatusForbidden, "shift_lead_only")

		dd := &deps{Deps: d}
		if err := dd.saveMetaJSON("integration_keys", []v1KeyRecord{{
			ID: "key-read-ft10", Name: "read-only", Room: "FT10",
			Scopes: []string{"read"}, CreatedAt: d.Now().UnixMilli(),
		}}); err != nil {
			t.Fatal(err)
		}
		keyToken := v1IssueRoomToken(t, d, "key:key-read-ft10", "INTEGRATION", "FT10")
		denied := v1Req(t, h, http.MethodPost, "/api/v1/faults", keyToken, nil, faultBody)
		v1WantError(t, denied, http.StatusForbidden, "insufficient_scope")
		deniedReq := v1Req(t, h, http.MethodPost, "/api/v1/requests", keyToken, nil, map[string]any{
			"source": "PILOT", "stand": "1A", "text": "Течёт гидравлика",
		})
		v1WantError(t, deniedReq, http.StatusForbidden, "insufficient_scope")
	})

}
