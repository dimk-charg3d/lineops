package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/pkg/core"
)

func v1CallID(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	body := v1Body(t, rec)
	id, _ := body["id"].(string)
	if id == "" {
		t.Fatalf("no call id in %s", rec.Body.String())
	}
	return id
}

func v1WantError(t *testing.T, rec *httptest.ResponseRecorder, status int, code string) map[string]any {
	t.Helper()
	if rec.Code != status {
		t.Fatalf("status = %d, want %d: %s", rec.Code, status, rec.Body.String())
	}
	body := v1Body(t, rec)
	if body["error"] != code {
		t.Fatalf("error = %v, want %s (%s)", body["error"], code, rec.Body.String())
	}
	return body
}

func v1Dispatch(t *testing.T, room *hub.Room, raw string) {
	t.Helper()
	if err := room.Host.DispatchJSON([]byte(raw)); err != nil {
		t.Fatalf("dispatch %s: %v", raw, err)
	}
}

func v1Ticks(t *testing.T, room *hub.Room, n int) {
	t.Helper()
	for i := 0; i < n; i++ {
		room.Host.Tick()
	}
}

func v1CallBody(stand, text, ref string) map[string]any {
	body := map[string]any{
		"stand": stand, "faultText": text, "ata": "29", "category": "B1",
		"aircraftType": "Airbus A320-200", "tail": "RA-12345",
	}
	if ref != "" {
		body["externalRef"] = ref
	}
	return body
}

func v1Assign(t *testing.T, h http.Handler, token, id, worker string) *httptest.ResponseRecorder {
	t.Helper()
	return doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/assign", token,
		map[string]any{"worker": worker, "reason": "проверка назначения"})
}

func v1SVRoom(t *testing.T, d Deps, code string, wx, wy float64, couriers []map[string]any) (*hub.Room, string) {
	t.Helper()
	return v1SVRoomWithWorker(t, d, code, wx, wy, nil, couriers)
}

func v1SVRoomWithWorker(t *testing.T, d Deps, code string, wx, wy float64, extra map[string]any, couriers []map[string]any) (*hub.Room, string) {
	t.Helper()
	worker := map[string]any{
		"id": "w-b1", "name": "Иван", "categoryCode": "B1", "status": "FREE_STATIONARY",
		"x": wx, "y": wy, "vehicle": "WALK", "employeeNumber": "AT-1001",
	}
	for k, v := range extra {
		worker[k] = v
	}
	state := map[string]any{
		"airfieldMode": "SVO", "simClockSec": 1000, "simSpeed": 1,
		"weatherMode": "CLEAR", "dayPart": "DAY",
		"workers": []any{worker},
		"tasks":   []any{}, "customElements": []any{}, "customConnections": []any{},
		"couriers": couriers,
	}
	raw, err := json.Marshal(map[string]any{"v": 1, "state": state})
	if err != nil {
		t.Fatal(err)
	}
	room, err := d.Rooms.Create(code, raw, d.Store)
	if err != nil {
		t.Fatalf("create SVO room %s: %v", code, err)
	}
	t.Cleanup(func() { d.Rooms.Close(code) })
	token, err := auth.IssueJWT(auth.Claims{
		Login: "svo-" + code, Role: hub.RoleShiftLead, Room: code, SID: code + "-sid", Typ: "access",
	}, d.Secret, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	return room, token
}

func v1SetStock(t *testing.T, room *hub.Room, partName string, qty map[string]float64) {
	t.Helper()
	items := make([]map[string]any, 0, len(qty))
	for storeID, n := range qty {
		items = append(items, map[string]any{"storeId": storeID, "partName": partName, "qty": n})
	}
	raw, _ := json.Marshal(map[string]any{"type": "SET_PARTS_STOCK", "items": items})
	if err := room.Host.DispatchJSON(raw); err != nil {
		t.Fatalf("set stock: %v", err)
	}
}

func TestV1CallsContract(t *testing.T) {
	d := testDeps(t)
	d.Rooms = hub.NewRoomManagerWith(hub.Options{NoClock: true})
	d.LoginLimit = 100
	d.Snapshot = []byte(DefaultSnapshot)
	h := NewRouter(d)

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
		t.Fatalf("register = %v", leadBody)
	}
	roomObj, ok := d.Rooms.Get(room)
	if !ok {
		t.Fatalf("room %s not found", room)
	}

	// Dispatcher token for scope checks: same desk, role DISPATCHER. Issuing it
	// directly avoids /api/role revoking the lead token.
	dispatcherToken, err := auth.IssueJWT(auth.Claims{
		Login: "disp", Role: hub.RoleDispatcher, Room: room, SID: "disp-sid", Typ: "access",
	}, d.Secret, time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	// Read-only integration key.
	sum := sha256.Sum256([]byte("secret1"))
	keyJSON, _ := json.Marshal([]map[string]any{{
		"id": "kread", "name": "read-only", "room": room,
		"hash": hex.EncodeToString(sum[:]), "scopes": []string{"read"},
	}})
	if err := d.Store.SetMeta("integration_keys", string(keyJSON)); err != nil {
		t.Fatal(err)
	}
	readKey := "lops_kread.secret1"

	t.Run("anonymous", func(t *testing.T) {
		for _, tc := range []struct{ method, path string }{
			{http.MethodGet, "/api/v1/calls"},
			{http.MethodPost, "/api/v1/calls"},
			{http.MethodPost, "/api/v1/calls/preview"},
			{http.MethodGet, "/api/v1/calls/x"},
			{http.MethodGet, "/api/v1/calls/x/decision"},
			{http.MethodGet, "/api/v1/calls/x/crs"},
			{http.MethodPost, "/api/v1/calls/x/cancel"},
			{http.MethodPost, "/api/v1/calls/x/priority"},
			{http.MethodPost, "/api/v1/calls/x/assign"},
			{http.MethodPost, "/api/v1/calls/x/complete"},
			{http.MethodPost, "/api/v1/calls/x/finding"},
			{http.MethodPost, "/api/v1/calls/x/mcc"},
			{http.MethodPut, "/api/v1/calls/x/required-crew"},
			{http.MethodPost, "/api/v1/calls/x/crew/w/accept"},
			{http.MethodPost, "/api/v1/calls/x/crew/w/decline"},
			{http.MethodPost, "/api/v1/calls/x/crew/w/withdraw"},
			{http.MethodPost, "/api/v1/calls/x/crew/w/finding"},
			{http.MethodPost, "/api/v1/calls/x/crew/w/aog"},
			{http.MethodPost, "/api/v1/calls/x/crew/w/remove"},
			{http.MethodGet, "/api/v1/deferred"},
			{http.MethodGet, "/api/v1/crs/CRS-X"},
		} {
			rec := v1Req(t, h, tc.method, tc.path, "", nil, nil)
			v1WantError(t, rec, http.StatusUnauthorized, "unauthorized")
		}
	})

	t.Run("scopes", func(t *testing.T) {
		rec := v1Req(t, h, http.MethodPost, "/api/v1/calls", readKey, nil, v1CallBody("1A", "Течь гидросистемы", ""))
		v1WantError(t, rec, http.StatusForbidden, "insufficient_scope")

		rec = v1Req(t, h, http.MethodPost, "/api/v1/calls/x/assign", readKey, nil, map[string]any{"worker": "w-b1-01", "reason": "test"})
		v1WantError(t, rec, http.StatusForbidden, "insufficient_scope")

		// A dispatcher token has calls:write but not crew:write/override.
		rec = v1Req(t, h, http.MethodPost, "/api/v1/calls/x/crew/w-b1-01/accept", dispatcherToken, nil, nil)
		v1WantError(t, rec, http.StatusForbidden, "shift_lead_only")
		rec = v1Req(t, h, http.MethodPost, "/api/v1/calls/x/assign", dispatcherToken, nil, map[string]any{"worker": "w-b1-01", "reason": "test"})
		v1WantError(t, rec, http.StatusForbidden, "shift_lead_only")
	})

	t.Run("preview", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls/preview", token, v1CallBody("1A", "Течь гидросистемы", ""))
		if rec.Code != http.StatusOK {
			t.Fatalf("preview = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		crew, _ := body["crew"].([]any)
		if len(crew) == 0 {
			t.Fatalf("preview.crew is empty: %s", rec.Body.String())
		}
		first, _ := crew[0].(map[string]any)
		for _, key := range []string{"workerId", "name", "category", "etaMin", "transport"} {
			if _, has := first[key]; !has {
				t.Fatalf("preview crew member missing %s: %v", key, first)
			}
		}
		sla, _ := body["sla"].(map[string]any)
		if sla["limitMin"] != float64(15) {
			t.Fatalf("preview.sla = %v", sla)
		}
		fault, _ := body["fault"].(map[string]any)
		if fault["name"] != "Течь гидросистемы" || fault["category"] != "B1" {
			t.Fatalf("preview.fault = %v", fault)
		}

		// Draft diagnostics.
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/preview", token, map[string]any{"stand": "НЕТ-ТАКОЙ", "faultText": "x"})
		v1WantError(t, rec, http.StatusBadRequest, "unknown_stand")
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/preview", token, map[string]any{"stand": "1A"})
		v1WantError(t, rec, http.StatusUnprocessableEntity, "fault_required")
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/preview", token, map[string]any{"stand": "1A", "faultText": "непонятное", "ata": ""})
		body = v1WantError(t, rec, http.StatusUnprocessableEntity, "fault_unresolved")
		detail, _ := body["detail"].(map[string]any)
		if _, has := detail["suggestions"]; !has {
			t.Fatalf("fault_unresolved detail = %v", body)
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/preview", token, map[string]any{"stand": "1A", "faultText": "x", "aog": true})
		v1WantError(t, rec, http.StatusBadRequest, "aog_by_engineer")
	})

	var createdID string
	t.Run("create", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls", token, v1CallBody("1A", "Течь гидросистемы", "EXT-REF-1"))
		if rec.Code != http.StatusCreated {
			t.Fatalf("create = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		createdID, _ = body["id"].(string)
		if !strings.HasPrefix(createdID, "EXT-") {
			t.Fatalf("id = %q", createdID)
		}
		if body["externalRef"] != "EXT-REF-1" || body["state"] != "NEW" || body["priority"] != "URGENT" {
			t.Fatalf("created = %v", body)
		}
		if body["stand"] != "1A" {
			t.Fatalf("stand = %v", body["stand"])
		}
		times, _ := body["times"].(map[string]any)
		if times["reportedAt"] == "" || times["reportedAt"] == nil {
			t.Fatalf("times = %v", times)
		}

		// Same Idempotency-Key returns the first call id.
		headers := map[string]string{"Idempotency-Key": "idem-create-1"}
		rec1 := v1Req(t, h, http.MethodPost, "/api/v1/calls", token, headers, v1CallBody("1A", "Течь гидросистемы", "EXT-REF-IDEM"))
		if rec1.Code != http.StatusCreated {
			t.Fatalf("idem create = %d: %s", rec1.Code, rec1.Body.String())
		}
		id1 := v1CallID(t, rec1)
		rec2 := v1Req(t, h, http.MethodPost, "/api/v1/calls", token, map[string]string{"Idempotency-Key": "idem-create-1"}, v1CallBody("1A", "Течь гидросистемы", "EXT-REF-IDEM"))
		if rec2.Code != http.StatusCreated {
			t.Fatalf("idem replay = %d: %s", rec2.Code, rec2.Body.String())
		}
		if id2 := v1CallID(t, rec2); id2 != id1 {
			t.Fatalf("idempotent replay made %s, want %s", id2, id1)
		}
		if rec2.Header().Get("idempotency-replayed") != "true" {
			t.Fatalf("idempotency-replayed header missing")
		}

		// externalRef is a natural duplicate guard.
		rec3 := doJSONReq(t, h, http.MethodPost, "/api/v1/calls", token, v1CallBody("1A", "Другое описание", "EXT-REF-1"))
		if rec3.Code != http.StatusOK {
			t.Fatalf("externalRef replay = %d: %s", rec3.Code, rec3.Body.String())
		}
		if id3 := v1CallID(t, rec3); id3 != createdID {
			t.Fatalf("externalRef replay made %s, want %s", id3, createdID)
		}
		if rec3.Header().Get("idempotency-replayed") != "true" {
			t.Fatalf("externalRef replay header missing")
		}

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls", token, map[string]any{"stand": "1A", "faultText": "x", "faultId": "no-such-fault"})
		v1WantError(t, rec, http.StatusUnprocessableEntity, "unknown_fault")
	})

	t.Run("list and get", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodGet, "/api/v1/calls?externalRef=EXT-REF-1", token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("list = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		if body["total"] != float64(1) {
			t.Fatalf("list total = %v (%s)", body["total"], rec.Body.String())
		}
		items, _ := body["items"].([]any)
		if len(items) != 1 || items[0].(map[string]any)["id"] != createdID {
			t.Fatalf("list items = %v", items)
		}

		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/calls?state=all&tail=RA-12345", token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("list all = %d: %s", rec.Code, rec.Body.String())
		}
		if v1Body(t, rec)["total"] == float64(0) {
			t.Fatalf("state=all returned nothing")
		}

		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/calls?state=NOPE", token, nil)
		v1WantError(t, rec, http.StatusBadRequest, "bad_query")

		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/calls/"+createdID, token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("get call = %d: %s", rec.Code, rec.Body.String())
		}
		if v1Body(t, rec)["id"] != createdID {
			t.Fatalf("get call body = %s", rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/calls/no-such", token, nil)
		v1WantError(t, rec, http.StatusNotFound, "unknown_task")

		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/calls/"+createdID+"/decision", token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("decision = %d: %s", rec.Code, rec.Body.String())
		}
		decision := v1Body(t, rec)
		if decision["callId"] != createdID || decision["priority"] != "URGENT" {
			t.Fatalf("decision = %v", decision)
		}
		if _, has := decision["availableNow"].([]any); !has {
			t.Fatalf("decision.availableNow missing: %v", decision)
		}
		if removed, _ := decision["removed"].([]any); len(removed) != 0 {
			t.Fatalf("decision.removed = %v", removed)
		}

		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/calls/"+createdID+"/crs", token, nil)
		v1WantError(t, rec, http.StatusNotFound, "crs_not_issued")
	})

	t.Run("priority", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+createdID+"/priority", token, map[string]any{"priority": "AOG"})
		if rec.Code != http.StatusOK || v1Body(t, rec)["priority"] != "AOG" {
			t.Fatalf("priority AOG = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+createdID+"/priority", dispatcherToken, map[string]any{"priority": "AOG"})
		v1WantError(t, rec, http.StatusForbidden, "aog_by_engineer")
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+createdID+"/priority", token, map[string]any{"priority": "NOPE"})
		v1WantError(t, rec, http.StatusBadRequest, "bad_command")
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+createdID+"/priority", token, map[string]any{"priority": "URGENT"})
		if rec.Code != http.StatusOK || v1Body(t, rec)["priority"] != "URGENT" {
			t.Fatalf("priority reset = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/no-such/priority", token, map[string]any{"priority": "AOG"})
		v1WantError(t, rec, http.StatusNotFound, "unknown_task")
	})

	t.Run("assign and crew", func(t *testing.T) {
		rec := v1Assign(t, h, token, createdID, "NO-WORKER")
		v1WantError(t, rec, http.StatusBadRequest, "bad_assignment")

		rec = v1Assign(t, h, token, createdID, "w-b1-01")
		if rec.Code != http.StatusOK {
			t.Fatalf("assign = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		crew, _ := body["crew"].([]any)
		if len(crew) != 1 || body["state"] != "AWAITING_ACCEPT" {
			t.Fatalf("assigned call = %v", body)
		}
		if crew[0].(map[string]any)["workerId"] != "w-b1-01" {
			t.Fatalf("crew = %v", crew)
		}

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+createdID+"/crew/w-b1-02/accept", token, nil)
		v1WantError(t, rec, http.StatusConflict, "not_yours")
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+createdID+"/crew/w-b1-01/accept", token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("accept = %d: %s", rec.Code, rec.Body.String())
		}
		crew, _ = v1Body(t, rec)["crew"].([]any)
		if len(crew) != 1 || crew[0].(map[string]any)["response"] != "ACCEPTED" {
			t.Fatalf("accepted crew = %v", crew)
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+createdID+"/crew/w-b1-01/accept", token, nil)
		v1WantError(t, rec, http.StatusConflict, "not_pending")

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+createdID+"/crew/w-b1-01/withdraw", token, map[string]any{"reason": "передумал"})
		if rec.Code != http.StatusOK {
			t.Fatalf("withdraw = %d: %s", rec.Code, rec.Body.String())
		}
		// Node withdrawFromCall() keeps the crew and replaces the decliner with
		// the best free qualified candidate (ShiftEngine.ts:2069+).
		body = v1Body(t, rec)
		crew, _ = body["crew"].([]any)
		if len(crew) != 1 {
			t.Fatalf("withdraw crew = %v", crew)
		}
		if got := crew[0].(map[string]any)["workerId"]; got == "w-b1-01" {
			t.Fatalf("withdraw kept the decliner: %v", crew)
		}
		if body["state"] != "AWAITING_ACCEPT" {
			t.Fatalf("withdraw state = %v", body["state"])
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+createdID+"/crew/w-b1-01/withdraw", token, map[string]any{"reason": "ещё раз"})
		v1WantError(t, rec, http.StatusConflict, "not_accepted")
	})

	t.Run("cancel", func(t *testing.T) {
		headers := map[string]string{"Idempotency-Key": "cancel-key-1"}
		rec1 := v1Req(t, h, http.MethodPost, "/api/v1/calls/"+createdID+"/cancel", token, headers, map[string]any{"reason": "проверка"})
		if rec1.Code != http.StatusOK || v1Body(t, rec1)["state"] != "CANCELLED" {
			t.Fatalf("cancel = %d: %s", rec1.Code, rec1.Body.String())
		}
		rec2 := v1Req(t, h, http.MethodPost, "/api/v1/calls/"+createdID+"/cancel", token, map[string]string{"Idempotency-Key": "cancel-key-1"}, map[string]any{"reason": "проверка"})
		if rec2.Code != http.StatusOK || v1Body(t, rec2)["state"] != "CANCELLED" {
			t.Fatalf("cancel replay = %d: %s", rec2.Code, rec2.Body.String())
		}
		if rec2.Header().Get("idempotency-replayed") != "true" {
			t.Fatalf("cancel replay header missing")
		}
		// Repeated cancel without a key is not an error either.
		rec3 := doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+createdID+"/cancel", token, nil)
		if rec3.Code != http.StatusOK {
			t.Fatalf("second cancel = %d: %s", rec3.Code, rec3.Body.String())
		}
		rec4 := doJSONReq(t, h, http.MethodPost, "/api/v1/calls/no-such/cancel", token, nil)
		v1WantError(t, rec4, http.StatusNotFound, "unknown_task")
		rec5 := v1Req(t, h, http.MethodPost, "/api/v1/calls/"+createdID+"/cancel", token, map[string]string{"Idempotency-Key": "short"}, nil)
		v1WantError(t, rec5, http.StatusBadRequest, "bad_idempotency_key")
	})

	t.Run("crew decline aog remove", func(t *testing.T) {
		mk := func(ref string) string {
			rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls", token, v1CallBody("3", "Течь гидросистемы", ref))
			if rec.Code != http.StatusCreated {
				t.Fatalf("create %s = %d: %s", ref, rec.Code, rec.Body.String())
			}
			return v1CallID(t, rec)
		}

		declineID := mk("DECLINE-1")
		rec := v1Assign(t, h, token, declineID, "w-a-01")
		if rec.Code != http.StatusOK {
			t.Fatalf("assign decline = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+declineID+"/crew/w-a-01/decline", token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("decline = %d: %s", rec.Code, rec.Body.String())
		}
		if crew, _ := v1Body(t, rec)["crew"].([]any); len(crew) != 0 {
			t.Fatalf("declined crew = %v", crew)
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+declineID+"/crew/w-a-01/decline", token, nil)
		v1WantError(t, rec, http.StatusConflict, "not_pending")

		aogID := mk("AOG-1")
		rec = v1Assign(t, h, token, aogID, "w-b1-03")
		if rec.Code != http.StatusOK {
			t.Fatalf("assign aog = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+aogID+"/crew/w-b1-03/accept", token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("accept aog = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+aogID+"/crew/w-b1-03/aog", token, map[string]any{"aog": true})
		if rec.Code != http.StatusOK || v1Body(t, rec)["priority"] != "AOG" {
			t.Fatalf("aog = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+aogID+"/crew/w-b1-03/aog", token, map[string]any{"aog": "yes"})
		v1WantError(t, rec, http.StatusBadRequest, "bad_aog")
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+aogID+"/crew/w-b1-03/aog", token, map[string]any{"aog": false})
		if rec.Code != http.StatusOK || v1Body(t, rec)["priority"] != "URGENT" {
			t.Fatalf("aog off = %d: %s", rec.Code, rec.Body.String())
		}

		removeID := mk("REMOVE-1")
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+removeID+"/crew/w-b1-04/remove", token, map[string]any{"reason": "проверка"})
		v1WantError(t, rec, http.StatusConflict, "crew_not_removable")
		rec = v1Assign(t, h, token, removeID, "w-b1-04")
		if rec.Code != http.StatusOK {
			t.Fatalf("assign remove = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+removeID+"/crew/w-b1-04/remove", token, map[string]any{"reason": "проверка"})
		if rec.Code != http.StatusOK {
			t.Fatalf("remove = %d: %s", rec.Code, rec.Body.String())
		}
		if crew, _ := v1Body(t, rec)["crew"].([]any); len(crew) != 0 {
			t.Fatalf("removed crew = %v", crew)
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+removeID+"/crew/w-b1-04/remove", token, map[string]any{"reason": "x"})
		v1WantError(t, rec, http.StatusBadRequest, "bad_assignment")
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/no-such/crew/w-b1-04/remove", token, map[string]any{"reason": "проверка"})
		v1WantError(t, rec, http.StatusNotFound, "unknown_task")
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+removeID+"/crew/NO-WORKER/remove", token, map[string]any{"reason": "проверка"})
		v1WantError(t, rec, http.StatusNotFound, "unknown_worker")
	})

	t.Run("complete crs", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls", token, v1CallBody("4", "Течь гидросистемы", "CRS-CALL-1"))
		if rec.Code != http.StatusCreated {
			t.Fatalf("create crs = %d: %s", rec.Code, rec.Body.String())
		}
		id := v1CallID(t, rec)

		if rec = v1Assign(t, h, token, id, "w-b2-01"); rec.Code != http.StatusOK {
			t.Fatalf("assign crs = %d: %s", rec.Code, rec.Body.String())
		}
		if rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/crew/w-b2-01/accept", token, nil); rec.Code != http.StatusOK {
			t.Fatalf("accept crs = %d: %s", rec.Code, rec.Body.String())
		}
		v1Dispatch(t, roomObj, `{"type":"ARRIVED_ON_SITE","taskId":"`+id+`","workerId":"w-b2-01"}`)
		v1Ticks(t, roomObj, 2)

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/complete", token, map[string]any{})
		if rec.Code != http.StatusAccepted {
			t.Fatalf("complete = %d: %s", rec.Code, rec.Body.String())
		}
		if times, _ := v1Body(t, rec)["times"].(map[string]any); times["workStartedAt"] == nil {
			t.Fatalf("complete times = %v", times)
		}

		v1Dispatch(t, roomObj, `{"type":"APPROVE_COMPLETION","taskId":"`+id+`","by":"диспетчер"}`)
		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/calls/"+id, token, nil)
		if rec.Code != http.StatusOK || v1Body(t, rec)["state"] != "COMPLETED" {
			t.Fatalf("completed call = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/calls/"+id+"/crs", token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("crs = %d: %s", rec.Code, rec.Body.String())
		}
		crs := v1Body(t, rec)
		code, _ := crs["code"].(string)
		if !strings.HasPrefix(code, "CRS-SVO-4-"+id+"-") {
			t.Fatalf("crs.code = %v", crs["code"])
		}
		certifier, _ := crs["certifier"].(map[string]any)
		if certifier["workerId"] != "w-b2-01" {
			t.Fatalf("crs.certifier = %v", certifier)
		}
		if lead, _ := crs["shiftLead"].(map[string]any); lead["tabNo"] == "" {
			t.Fatalf("crs.shiftLead = %v", lead)
		}

		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/crs/"+code, token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("crs by code = %d: %s", rec.Code, rec.Body.String())
		}
		verified := v1Body(t, rec)
		if verified["valid"] != true || verified["callId"] != id || verified["stand"] != "4" {
			t.Fatalf("crs by code body = %v", verified)
		}
		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/crs/CRS-SVO-NOPE", token, nil)
		v1WantError(t, rec, http.StatusNotFound, "crs_not_found")

		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/calls/"+id+"/decision", token, nil)
		decision := v1Body(t, rec)
		if available, _ := decision["availableNow"].([]any); len(available) != 0 {
			t.Fatalf("completed decision.availableNow = %v", available)
		}
	})

	t.Run("mcc and deferred", func(t *testing.T) {
		v1Dispatch(t, roomObj, `{"type":"ADD_FAULT","fault":{"id":"fault_mcc","name":"Течь гидросистемы шасси","ata":"29","category":"B1","mel":"C","requiredCrew":[{"categoryCode":"B1","count":1}],"workSec":600}}`)

		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls", token, map[string]any{
			"stand": "2", "faultId": "fault_mcc", "externalRef": "MCC-CALL-1",
			"aircraftType": "Airbus A320-200", "tail": "RA-99999",
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("create mcc = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		id := v1CallID(t, rec)
		if body["fault"].(map[string]any)["id"] != "fault_mcc" || body["fault"].(map[string]any)["ata"] != "29" {
			t.Fatalf("mcc call fault = %v", body["fault"])
		}
		if body["aircraft"].(map[string]any)["tail"] != "RA-99999" {
			t.Fatalf("mcc call aircraft = %v", body["aircraft"])
		}

		if rec = v1Assign(t, h, token, id, "w-b1-02"); rec.Code != http.StatusOK {
			t.Fatalf("assign mcc = %d: %s", rec.Code, rec.Body.String())
		}
		if rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/crew/w-b1-02/accept", token, nil); rec.Code != http.StatusOK {
			t.Fatalf("accept mcc = %d: %s", rec.Code, rec.Body.String())
		}
		v1Dispatch(t, roomObj, `{"type":"ARRIVED_ON_SITE","taskId":"`+id+`","workerId":"w-b1-02"}`)
		v1Ticks(t, roomObj, 2)

		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/calls/"+id, token, nil)
		if rec.Code != http.StatusOK || v1Body(t, rec)["state"] != "INSPECTING" {
			t.Fatalf("inspection state = %d: %s", rec.Code, rec.Body.String())
		}

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/crew/w-b1-02/finding", token, map[string]any{"finding": "CONFIRMED", "note": "течь"})
		if rec.Code != http.StatusOK {
			t.Fatalf("crew finding = %d: %s", rec.Code, rec.Body.String())
		}
		body = v1Body(t, rec)
		mcc, _ := body["mcc"].(map[string]any)
		if body["state"] != "MCC_DECISION" || mcc["finding"] != "CONFIRMED" || mcc["phase"] != "PENDING" {
			t.Fatalf("after finding = %v", body)
		}

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/mcc", token, map[string]any{"decision": "NOPE"})
		v1WantError(t, rec, http.StatusBadRequest, "bad_mcc")

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/mcc", token, map[string]any{
			"decision": "DEFER", "melRef": "MEL-29-01", "comment": "допустимо",
			"procedures": map[string]any{"m": true, "o": false}, "placard": true,
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("mcc defer = %d: %s", rec.Code, rec.Body.String())
		}
		body = v1Body(t, rec)
		mcc, _ = body["mcc"].(map[string]any)
		if mcc["decision"] != "DEFER" || body["closure"] != "DEFERRED" {
			t.Fatalf("mcc decision = %v", body)
		}
		deferral, _ := mcc["deferral"].(map[string]any)
		if deferral["melRef"] != "MEL-29-01" || deferral["placard"] != true {
			t.Fatalf("deferral = %v", deferral)
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/mcc", token, map[string]any{"decision": "RECTIFY"})
		v1WantError(t, rec, http.StatusConflict, "mcc_decided")

		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/deferred", token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("deferred = %d: %s", rec.Code, rec.Body.String())
		}
		deferred := v1Body(t, rec)
		items, _ := deferred["items"].([]any)
		if len(items) != 1 {
			t.Fatalf("deferred items = %v", deferred)
		}
		item := items[0].(map[string]any)
		if item["callId"] != id || item["mel"] != "C" || item["melRef"] != "MEL-29-01" || item["overdue"] != false {
			t.Fatalf("deferred item = %v", item)
		}
		if item["stand"] != "2" || item["decidedBy"] != "lead" {
			t.Fatalf("deferred item = %v", item)
		}
	})

	t.Run("finding and required crew", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls", token, v1CallBody("5", "Течь гидросистемы", "REQ-CREW-1"))
		if rec.Code != http.StatusCreated {
			t.Fatalf("create req = %d: %s", rec.Code, rec.Body.String())
		}
		id := v1CallID(t, rec)

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/finding", token, map[string]any{"finding": "CONFIRMED"})
		v1WantError(t, rec, http.StatusConflict, "not_inspecting")
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/finding", token, map[string]any{"finding": "NOPE"})
		v1WantError(t, rec, http.StatusBadRequest, "bad_command")

		rec = doJSONReq(t, h, http.MethodPut, "/api/v1/calls/"+id+"/required-crew", token, map[string]any{
			"requiredCrew": []map[string]any{{"category": "B2", "count": 2}}, "reason": "нужен B2",
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("required crew = %d: %s", rec.Code, rec.Body.String())
		}
		required, _ := v1Body(t, rec)["requiredCrew"].([]any)
		if len(required) != 1 || required[0].(map[string]any)["category"] != "B2" || required[0].(map[string]any)["count"] != float64(2) {
			t.Fatalf("requiredCrew = %v", required)
		}
		rec = doJSONReq(t, h, http.MethodPut, "/api/v1/calls/"+id+"/required-crew", token, map[string]any{"requiredCrew": []any{}})
		v1WantError(t, rec, http.StatusBadRequest, "bad_task_crew")
		rec = doJSONReq(t, h, http.MethodPut, "/api/v1/calls/no-such/required-crew", token, map[string]any{
			"requiredCrew": []map[string]any{{"category": "B1", "count": 1}},
		})
		v1WantError(t, rec, http.StatusNotFound, "unknown_task")
	})

	// ── fix-round regressions ──────────────────────────────────────────────

	regRoom, err := d.Rooms.Create("REG1", []byte(DefaultSnapshot), d.Store)
	if err != nil {
		t.Fatalf("create regression room: %v", err)
	}
	regToken, err := auth.IssueJWT(auth.Claims{
		Login: "reg", Role: hub.RoleShiftLead, Room: "REG1", SID: "reg-sid", Typ: "access",
	}, d.Secret, time.Hour)
	if err != nil {
		t.Fatal(err)
	}

	t.Run("reportedAt drives SLA", func(t *testing.T) {
		// The default snapshot runs at 5x, so 2 real minutes ago is 10 model
		// minutes: SLA 15 leaves about 5 minutes and the deadline is 3 real
		// minutes after the report.
		reported := time.Now().Add(-2 * time.Minute).Truncate(time.Second).UTC()
		body := v1CallBody("1A", "Течь гидросистемы", "REPORTED-AT-1")
		body["reportedAt"] = reported.Format(time.RFC3339)
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls", regToken, body)
		if rec.Code != http.StatusCreated {
			t.Fatalf("create reportedAt = %d: %s", rec.Code, rec.Body.String())
		}
		call := v1Body(t, rec)
		times, _ := call["times"].(map[string]any)
		got, ok := v1ParseISO(v1Str(times["reportedAt"]))
		if !ok {
			t.Fatalf("reportedAt missing: %v", times)
		}
		if delta := got - reported.UnixMilli(); delta < -2000 || delta > 2000 {
			t.Fatalf("reportedAt = %s, want %s", times["reportedAt"], reported.Format(time.RFC3339))
		}
		sla, _ := call["sla"].(map[string]any)
		dea, ok := v1ParseISO(v1Str(sla["deadlineAt"]))
		if !ok {
			t.Fatalf("deadlineAt missing: %v", sla)
		}
		if want := reported.UnixMilli() + 3*60*1000; dea < want-2000 || dea > want+2000 {
			t.Fatalf("deadlineAt = %d, want about %d", dea, want)
		}
		left, _ := sla["leftMin"].(float64)
		if left < 4 || left > 6 {
			t.Fatalf("sla.leftMin = %v, want about 5", left)
		}
	})

	t.Run("preview whole crew, slots and part", func(t *testing.T) {
		// B1 + A: both slots must be filled, not just the call's own category.
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls/preview", regToken, map[string]any{
			"stand": "1A", "faultId": "fault_chip_detector", "needPart": true,
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("preview B1+A = %d: %s", rec.Code, rec.Body.String())
		}
		out := v1Body(t, rec)
		crew, _ := out["crew"].([]any)
		if len(crew) != 2 {
			t.Fatalf("B1+A preview crew = %v", crew)
		}
		cats := map[string]bool{}
		ids := map[string]bool{}
		for _, m := range crew {
			cats[m.(map[string]any)["category"].(string)] = true
			ids[m.(map[string]any)["workerId"].(string)] = true
		}
		if len(ids) != 2 || !cats["B1"] {
			t.Fatalf("B1+A preview crew = %v (categories %v)", crew, cats)
		}
		part, _ := out["part"].(map[string]any)
		if part == nil || part["name"] == "" || part["delivery"] == "" || part["etaMin"] == nil {
			t.Fatalf("preview part = %v", part)
		}

		// B1 + B2.
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/preview", regToken, map[string]any{
			"stand": "1A", "faultId": "fault_egt_overlimit",
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("preview B1+B2 = %d: %s", rec.Code, rec.Body.String())
		}
		crew, _ = v1Body(t, rec)["crew"].([]any)
		cats = map[string]bool{}
		for _, m := range crew {
			cats[m.(map[string]any)["category"].(string)] = true
		}
		if len(crew) != 2 || !cats["B1"] || !cats["B2"] {
			t.Fatalf("B1+B2 preview = %v", crew)
		}

		// Not enough B2 workers: the whole crew is empty with a waiting reason.
		v1Dispatch(t, regRoom, `{"type":"ADD_FAULT","fault":{"id":"fault_reg_short","name":"Нужны два B2","ata":"34","category":"B2","requiredCrew":[{"categoryCode":"B2","count":9}],"workSec":600}}`)
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/preview", regToken, map[string]any{
			"stand": "1A", "faultId": "fault_reg_short",
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("preview short = %d: %s", rec.Code, rec.Body.String())
		}
		out = v1Body(t, rec)
		if crew, _ := out["crew"].([]any); len(crew) != 0 {
			t.Fatalf("short preview crew = %v, want empty", crew)
		}
		if out["waitingReason"] == "" || out["waitingReason"] == nil {
			t.Fatalf("short preview waitingReason = %v", out)
		}
	})

	t.Run("preview part logistics", func(t *testing.T) {
		partBody := map[string]any{"stand": "1A", "faultId": "fault_chip_detector", "needPart": true}
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls/preview", regToken, partBody)
		if rec.Code != http.StatusOK {
			t.Fatalf("in-stock preview = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		part, _ := body["part"].(map[string]any)
		if part == nil {
			t.Fatalf("in-stock preview has no part: %v", body)
		}
		delivery, _ := part["delivery"].(string)
		if delivery != "COURIER" {
			t.Fatalf("in-stock delivery = %v, want COURIER", part["delivery"])
		}
		if part["store"] != "АК-СЗ" {
			t.Fatalf("in-stock store = %v, want АК-СЗ", part["store"])
		}
		eta, _ := part["etaMin"].(float64)
		if eta <= 0 {
			t.Fatalf("in-stock part.etaMin = %v, want positive", part["etaMin"])
		}
		if part["name"] == "" || part["explanation"] == "" {
			t.Fatalf("in-stock part shape = %v", part)
		}
		if eta, _ := body["etaMin"].(float64); eta <= 0 || body["sla"].(map[string]any)["willMeet"] != true {
			t.Fatalf("in-stock preview eta/willMeet = %v / %v", body["etaMin"], body["sla"])
		}
		partName, _ := part["name"].(string)

		// Zero every active store: the same part becomes an ORDER.
		zeroItems := make([]map[string]any, 0)
		for _, store := range v1PartsStores(regRoom.Host.State()) {
			zeroItems = append(zeroItems, map[string]any{"storeId": store.ID, "partName": partName, "qty": 0})
		}
		rawStock, _ := json.Marshal(map[string]any{"type": "SET_PARTS_STOCK", "items": zeroItems})
		v1Dispatch(t, regRoom, string(rawStock))
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/preview", regToken, partBody)
		if rec.Code != http.StatusOK {
			t.Fatalf("out-of-stock preview = %d: %s", rec.Code, rec.Body.String())
		}
		body = v1Body(t, rec)
		part, _ = body["part"].(map[string]any)
		if part == nil || part["delivery"] != "ORDER" {
			t.Fatalf("out-of-stock part = %v", part)
		}
		if part["etaMin"] != float64(60) {
			t.Fatalf("out-of-stock part.etaMin = %v, want 60", part["etaMin"])
		}
		if _, has := part["store"]; has {
			t.Fatalf("out-of-stock part must not carry a store: %v", part)
		}
		if body["sla"].(map[string]any)["willMeet"] != true {
			t.Fatalf("out-of-stock willMeet = %v", body["sla"])
		}

		// Tool-only: the tool name is the plan key and must not force ORDER.
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/preview", regToken, map[string]any{
			"stand": "1A", "faultId": "fault_fuel_quantity",
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("tool preview = %d: %s", rec.Code, rec.Body.String())
		}
		body = v1Body(t, rec)
		part, _ = body["part"].(map[string]any)
		if part == nil || part["name"] != "тестер топливомера" {
			t.Fatalf("tool-only part = %v", part)
		}
		if part["delivery"] != "COURIER" || part["store"] != "АК-СЗ" {
			t.Fatalf("tool-only part = %v", part)
		}
		if eta, _ := part["etaMin"].(float64); eta <= 0 {
			t.Fatalf("tool-only part etaMin = %v", part["etaMin"])
		}
		if eta, _ := body["etaMin"].(float64); eta <= 0 || body["sla"].(map[string]any)["willMeet"] != true {
			t.Fatalf("tool-only preview eta/willMeet = %v / %v", body["etaMin"], body["sla"])
		}
	})

	t.Run("cancel releases courier", func(t *testing.T) {
		var snap map[string]any
		if err := json.Unmarshal([]byte(DefaultSnapshot), &snap); err != nil {
			t.Fatal(err)
		}
		state := snap["state"].(map[string]any)
		state["tasks"] = []any{map[string]any{
			"id": "C-COUR", "standId": "STAND_1A", "standLabel": "Стоянка 1A",
			"aircraftType": "Airbus A320-200", "categoryCode": "B1", "categoryLabel": "ATA 32",
			"defectLabel": "Течь", "priority": "URGENT", "status": "DISPATCHED",
			"crew": []any{}, "requiredCrew": []any{map[string]any{"categoryCode": "B1", "count": 1}},
			"slaLimitMinutes": 15, "createdAtSimSec": 1000,
		}}
		state["couriers"] = []any{map[string]any{
			"id": "ZIP-1", "label": "шаттл ЗИП-1", "storeId": "STORE_1",
			"x": 53.16, "y": 39.92, "status": "DELIVERING", "taskId": "C-COUR",
			"pathWaypoints": []any{map[string]any{"x": 53.16, "y": 39.92}, map[string]any{"x": 63.34, "y": 41.53}},
		}}
		rawSnap, _ := json.Marshal(snap)
		courRoom, err := d.Rooms.Create("COUR1", rawSnap, d.Store)
		if err != nil {
			t.Fatalf("create courier room: %v", err)
		}
		courToken, err := auth.IssueJWT(auth.Claims{
			Login: "cour", Role: hub.RoleShiftLead, Room: "COUR1", SID: "cour-sid", Typ: "access",
		}, d.Secret, time.Hour)
		if err != nil {
			t.Fatal(err)
		}
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls/C-COUR/cancel", courToken, map[string]any{"reason": "courier test"})
		if rec.Code != http.StatusOK {
			t.Fatalf("cancel courier call = %d: %s", rec.Code, rec.Body.String())
		}
		courState := courRoom.Host.State()
		if len(courState.Couriers) != 1 {
			t.Fatalf("couriers = %v", courState.Couriers)
		}
		c := courState.Couriers[0]
		if c.TaskID != "" || c.Status == "DELIVERING" {
			t.Fatalf("courier after cancel = %+v", c)
		}
		// The host tick runs while the request is processed: the courier may
		// still be RETURNING with a store route, or already have reached the
		// store and become IDLE. Both mean the call released it; only a
		// lingering taskId/delivering state is a failure.
		if c.Status != "RETURNING" && c.Status != "IDLE" {
			t.Fatalf("courier status = %s, want RETURNING or IDLE", c.Status)
		}
	})

	t.Run("preview SVO part logistics", func(t *testing.T) {
		couriers := []map[string]any{
			{"id": "ZIP-1", "label": "шаттл ЗИП-1", "storeId": "AK_4", "x": 21.53, "y": 17.29, "status": "IDLE"},
			{"id": "ZIP-2", "label": "шаттл ЗИП-2", "storeId": "AK_1", "x": 65.87, "y": 19.1, "status": "IDLE"},
		}
		room, svoToken := v1SVRoom(t, d, "SVO2", 67.21, 20.5, couriers)
		partName := "фильтроэлемент топливного фильтра"
		v1SetStock(t, room, partName, map[string]float64{"AK_4": 1, "AK_1": 1})
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls/preview", svoToken, map[string]any{
			"stand": "104", "faultId": "fault_fuel_filter_clog",
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("SVO preview = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		part, _ := body["part"].(map[string]any)
		if part == nil || part["delivery"] != "COURIER" {
			t.Fatalf("SVO in-stock part = %v, want COURIER with real store geometry", part)
		}
		if part["store"] != "АК-СВ" || part["etaMin"] != float64(5.6) {
			t.Fatalf("SVO in-stock store/eta = %v / %v, want АК-СВ / 5.6", part["store"], part["etaMin"])
		}
		if body["etaMin"] != float64(0.2) || body["sla"].(map[string]any)["willMeet"] != true {
			t.Fatalf("SVO in-stock preview eta/willMeet = %v / %v", body["etaMin"], body["sla"])
		}
	})

	t.Run("preview QUEUED eta", func(t *testing.T) {
		busy := []map[string]any{{
			"id": "ZIP-1", "label": "шаттл ЗИП-1", "storeId": "AK_4",
			"x": 0.0, "y": 0.0, "status": "DELIVERING",
			"pathWaypoints":       []any{map[string]any{"x": 0.0, "y": 0.0}, map[string]any{"x": 10.0, "y": 0.0}},
			"currentSegmentIndex": 0, "speedPctPerSimSec": 0.05, "loadSecRemaining": 60.0,
		}}
		room, svoToken := v1SVRoom(t, d, "SVO3", 19.76, 32.06, busy)
		partName := "фильтроэлемент топливного фильтра"
		v1SetStock(t, room, partName, map[string]float64{"AK_4": 0, "AK_1": 1})
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls/preview", svoToken, map[string]any{
			"stand": "202", "faultId": "fault_fuel_filter_clog",
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("QUEUED preview = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		part, _ := body["part"].(map[string]any)
		if part == nil || part["delivery"] != "QUEUED" {
			t.Fatalf("QUEUED part = %v", part)
		}
		if part["store"] != "АК-СВ" {
			t.Fatalf("QUEUED store = %v, want АК-СВ", part["store"])
		}
		// 7.2 (store drive) + 0.5 (pickup) + 4.33 (busy shuttle path/load).
		if part["etaMin"] != float64(12) {
			t.Fatalf("QUEUED eta = %v, want 12.0 from nearest store + courier-free terms", part["etaMin"])
		}
	})

	t.Run("preview VIA carrier eta", func(t *testing.T) {
		room, svoToken := v1SVRoom(t, d, "SVO4", 19.76, 32.06, nil)
		partName := "фильтроэлемент топливного фильтра"
		v1SetStock(t, room, partName, map[string]float64{"AK_4": 0, "AK_1": 1})
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls/preview", svoToken, map[string]any{
			"stand": "202", "faultId": "fault_fuel_filter_clog",
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("VIA preview = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		part, _ := body["part"].(map[string]any)
		if part == nil || part["delivery"] != "VIA_STORE" {
			t.Fatalf("VIA part = %v", part)
		}
		if part["store"] != "АК-СВ" || part["etaMin"] != float64(54.1) {
			t.Fatalf("VIA store/eta = %v / %v, want АК-СВ / 54.1", part["store"], part["etaMin"])
		}
		if body["etaMin"] != part["etaMin"] {
			t.Fatalf("preview etaMin = %v, carrier detour = %v", body["etaMin"], part["etaMin"])
		}
		if body["sla"].(map[string]any)["willMeet"] != false {
			t.Fatalf("willMeet = %v, want false for a detour over SLA", body["sla"])
		}
	})

	t.Run("courier across SVO tunnel", func(t *testing.T) {
		couriers := []map[string]any{
			{"id": "ZIP-1", "label": "шаттл ЗИП-1", "storeId": "AK_4", "x": 21.53, "y": 17.29, "status": "IDLE"},
		}
		room, svoToken := v1SVRoom(t, d, "SVO5", 16.18, 65.2, couriers)
		partName := "фильтроэлемент топливного фильтра"
		v1SetStock(t, room, partName, map[string]float64{"AK_4": 1, "AK_1": 0})
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls/preview", svoToken, map[string]any{
			"stand": "1A", "faultId": "fault_fuel_filter_clog",
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("tunnel courier preview = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		part, _ := body["part"].(map[string]any)
		if part == nil || part["delivery"] != "COURIER" {
			t.Fatalf("tunnel courier part = %v, want COURIER not NONE", part)
		}
		if part["store"] != "АК-СЗ" || part["etaMin"] != float64(17) {
			t.Fatalf("tunnel courier store/eta = %v / %v, want АК-СЗ / 17", part["store"], part["etaMin"])
		}
		st := room.Host.State()
		from := engine.Point{X: 21.53, Y: 17.29}
		dist, minutes, ok := v1DriveVia(st, &from, "", "AK_4", "1A")
		if !ok {
			t.Fatalf("courier drive via across tunnel has no route")
		}
		if dist != 4983 {
			t.Fatalf("courier relay distance = %v, want 4983 (drive legs + 1987 m tunnel)", dist)
		}
		if math.Abs(minutes-17.06492307692308) > 1e-9 {
			t.Fatalf("courier relay minutes = %v, want 17.0649", minutes)
		}
	})

	t.Run("apron vehicle across SVO tunnel", func(t *testing.T) {
		room, svoToken := v1SVRoomWithWorker(t, d, "SVO6", 16.18, 65.2,
			map[string]any{"vehicle": "APRON_VEHICLE"}, nil)
		partName := "фильтроэлемент топливного фильтра"
		v1SetStock(t, room, partName, map[string]float64{"AK_4": 1, "AK_1": 0})
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls/preview", svoToken, map[string]any{
			"stand": "1A", "faultId": "fault_fuel_filter_clog",
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("apron tunnel preview = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		part, _ := body["part"].(map[string]any)
		if part == nil || part["delivery"] != "VIA_STORE" {
			t.Fatalf("apron tunnel part = %v, want VIA_STORE not NONE", part)
		}
		if part["store"] != "АК-СЗ" || part["etaMin"] != float64(58.7) {
			t.Fatalf("apron tunnel store/eta = %v / %v, want АК-СЗ / 58.7", part["store"], part["etaMin"])
		}
		st := room.Host.State()
		stand, ok := v1StandOf(st, "1A")
		if !ok {
			t.Fatalf("stand 1A not found")
		}
		eta, ok := v1ViaEta(st, st.Workers[0], v1PartsStore{ID: "AK_4", Label: "АК-СЗ"}, stand)
		if !ok || eta != 58.7 {
			t.Fatalf("apron driver via across eta = %v / %v, want 58.7", eta, ok)
		}
	})

	t.Run("tunnel walk uses graph edge length", func(t *testing.T) {
		room, _ := v1SVRoom(t, d, "SVO7", 16.18, 65.2, nil)
		st := room.Host.State()
		w := st.Workers[0]
		if core.SVO.TunnelEdgeM() != 1987 {
			t.Fatalf("graph tunnel length = %v, want 1987", core.SVO.TunnelEdgeM())
		}
		got := v1WalkLegMinutes(st, w, 5000, true)
		want := (5000-core.SVO.TunnelEdgeM())/(v1WalkKmH(st, w)*1000.0/60.0) + core.MtkTrainMinutes()
		if math.Abs(got-want) > 1e-9 {
			t.Fatalf("tunnel walk = %v, want %v using TUNNEL_EDGE_M", got, want)
		}
		legacy := (5000-2010.0)/(v1WalkKmH(st, w)*1000.0/60.0) + core.MtkTrainMinutes()
		if math.Abs(got-legacy) < 1e-9 {
			t.Fatalf("tunnel walk still uses 2010 m: %v", got)
		}
	})

	t.Run("via SLA penalty", func(t *testing.T) {
		breaking := v1ViaCost(10, true)
		safe := v1ViaCost(12, false)
		if breaking <= safe {
			t.Fatalf("breaking via cost %v <= safe via cost %v", breaking, safe)
		}
	})

	t.Run("preview closed stand", func(t *testing.T) {
		v1Dispatch(t, regRoom, `{"type":"ADD_CLOSURE","kind":"STAND","targets":["STAND_2"],"reason":"Стоянка закрыта для проверки"}`)
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls/preview", regToken, v1CallBody("2", "Течь гидросистемы", ""))
		if rec.Code != http.StatusOK {
			t.Fatalf("preview closed = %d: %s", rec.Code, rec.Body.String())
		}
		out := v1Body(t, rec)
		if crew, _ := out["crew"].([]any); len(crew) != 0 {
			t.Fatalf("closed preview crew = %v", crew)
		}
		if out["waitingReason"] != "Стоянка закрыта для проверки" {
			t.Fatalf("closed preview reason = %v", out["waitingReason"])
		}
		v1Dispatch(t, regRoom, `{"type":"CLEAR_CLOSURE","id":"CL-1"}`)
	})

	t.Run("assign guards", func(t *testing.T) {
		mk := func(ref string) string {
			rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls", regToken, v1CallBody("3", "Течь гидросистемы", ref))
			if rec.Code != http.StatusCreated {
				t.Fatalf("create %s = %d: %s", ref, rec.Code, rec.Body.String())
			}
			return v1CallID(t, rec)
		}
		first := mk("GUARD-1")
		second := mk("GUARD-2")

		rec := v1Assign(t, h, regToken, first, "w-b1-01")
		if rec.Code != http.StatusOK {
			t.Fatalf("first assign = %d: %s", rec.Code, rec.Body.String())
		}
		// Busy worker cannot be double-booked; the route still answers 200.
		rec = v1Assign(t, h, regToken, second, "w-b1-01")
		if rec.Code != http.StatusOK {
			t.Fatalf("busy assign = %d: %s", rec.Code, rec.Body.String())
		}
		if crew, _ := v1Body(t, rec)["crew"].([]any); len(crew) != 0 {
			t.Fatalf("busy assign booked crew = %v", crew)
		}
		// Repeat assign is a no-op, not a second slot.
		rec = v1Assign(t, h, regToken, first, "w-b1-01")
		if rec.Code != http.StatusOK {
			t.Fatalf("repeat assign = %d: %s", rec.Code, rec.Body.String())
		}
		if crew, _ := v1Body(t, rec)["crew"].([]any); len(crew) != 1 {
			t.Fatalf("repeat assign crew = %v", crew)
		}

		// Off-shift worker.
		v1Dispatch(t, regRoom, `{"type":"UPDATE_WORKER","workerId":"w-b1-02","updates":{"offShift":true}}`)
		rec = v1Assign(t, h, regToken, second, "w-b1-02")
		if rec.Code != http.StatusOK {
			t.Fatalf("off-shift assign = %d: %s", rec.Code, rec.Body.String())
		}
		if crew, _ := v1Body(t, rec)["crew"].([]any); len(crew) != 0 {
			t.Fatalf("off-shift assign crew = %v", crew)
		}
		v1Dispatch(t, regRoom, `{"type":"UPDATE_WORKER","workerId":"w-b1-02","updates":{"offShift":false}}`)

		// Emergency shelter: nobody is dispatched.
		v1Dispatch(t, regRoom, `{"type":"DECLARE_EMERGENCY","kind":"FIRE","zone":{"kind":"ALL"}}`)
		rec = v1Assign(t, h, regToken, second, "w-b1-03")
		if rec.Code != http.StatusOK {
			t.Fatalf("emergency assign = %d: %s", rec.Code, rec.Body.String())
		}
		if crew, _ := v1Body(t, rec)["crew"].([]any); len(crew) != 0 {
			t.Fatalf("emergency assign crew = %v", crew)
		}
		v1Dispatch(t, regRoom, `{"type":"CLEAR_EMERGENCY"}`)
	})

	t.Run("cancelled call compensation", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls", regToken, v1CallBody("4", "Течь гидросистемы", "CANCEL-COMP-1"))
		if rec.Code != http.StatusCreated {
			t.Fatalf("create cancelled = %d: %s", rec.Code, rec.Body.String())
		}
		id := v1CallID(t, rec)
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/cancel", regToken, map[string]any{"reason": "проверка"})
		if rec.Code != http.StatusOK || v1Body(t, rec)["state"] != "CANCELLED" {
			t.Fatalf("cancel = %d: %s", rec.Code, rec.Body.String())
		}

		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/calls/"+id+"/decision", regToken, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("cancelled decision = %d: %s", rec.Code, rec.Body.String())
		}
		decision := v1Body(t, rec)
		if available, _ := decision["availableNow"].([]any); len(available) == 0 {
			t.Fatalf("cancelled decision.availableNow = %v, want candidates", decision["availableNow"])
		}

		rec = v1Assign(t, h, regToken, id, "w-a-01")
		if rec.Code != http.StatusOK || v1Body(t, rec)["state"] != "CANCELLED" {
			t.Fatalf("cancelled assign = %d: %s", rec.Code, rec.Body.String())
		}
		if crew, _ := v1Body(t, rec)["crew"].([]any); len(crew) != 0 {
			t.Fatalf("cancelled assign crew = %v", crew)
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/finding", regToken, map[string]any{"finding": "CONFIRMED"})
		if rec.Code != http.StatusOK || v1Body(t, rec)["state"] != "CANCELLED" {
			t.Fatalf("cancelled finding = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/mcc", regToken, map[string]any{"decision": "RECTIFY"})
		if rec.Code != http.StatusOK || v1Body(t, rec)["state"] != "CANCELLED" {
			t.Fatalf("cancelled mcc = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPut, "/api/v1/calls/"+id+"/required-crew", regToken, map[string]any{
			"requiredCrew": []map[string]any{{"category": "B2", "count": 1}},
		})
		if rec.Code != http.StatusOK || v1Body(t, rec)["state"] != "CANCELLED" {
			t.Fatalf("cancelled required-crew = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/priority", regToken, map[string]any{"priority": "AOG"})
		if rec.Code != http.StatusOK || v1Body(t, rec)["state"] != "CANCELLED" {
			t.Fatalf("cancelled priority = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/complete", regToken, map[string]any{})
		if rec.Code != http.StatusAccepted || v1Body(t, rec)["state"] != "CANCELLED" {
			t.Fatalf("cancelled complete = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/calls/"+id+"/crs", regToken, nil)
		v1WantError(t, rec, http.StatusNotFound, "crs_not_issued")
	})

	t.Run("cancelled crew does not issue CRS", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls", regToken, v1CallBody("5", "Течь гидросистемы", "CANCEL-CRS-1"))
		if rec.Code != http.StatusCreated {
			t.Fatalf("create = %d: %s", rec.Code, rec.Body.String())
		}
		id := v1CallID(t, rec)
		if rec = v1Assign(t, h, regToken, id, "w-b1-04"); rec.Code != http.StatusOK {
			t.Fatalf("assign = %d: %s", rec.Code, rec.Body.String())
		}
		if rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/crew/w-b1-04/accept", regToken, nil); rec.Code != http.StatusOK {
			t.Fatalf("accept = %d: %s", rec.Code, rec.Body.String())
		}
		v1Dispatch(t, regRoom, `{"type":"ARRIVED_ON_SITE","taskId":"`+id+`","workerId":"w-b1-04"}`)
		v1Ticks(t, regRoom, 2)
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/cancel", regToken, map[string]any{"reason": "отмена в работе"})
		if rec.Code != http.StatusOK {
			t.Fatalf("cancel working = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		if body["state"] != "CANCELLED" {
			t.Fatalf("cancelled working state = %v", body["state"])
		}
		if _, has := body["crs"]; has {
			t.Fatalf("cancelled working call has crs: %v", body)
		}
		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/calls/"+id+"/crs", regToken, nil)
		v1WantError(t, rec, http.StatusNotFound, "crs_not_issued")
		rec = doJSONReq(t, h, http.MethodGet, "/api/v1/crs/CRS-SVO-5-"+id, regToken, nil)
		v1WantError(t, rec, http.StatusNotFound, "crs_not_found")
	})

	t.Run("strict list query params", func(t *testing.T) {
		for _, tc := range []struct {
			query  string
			detail string
		}{
			{"limit=0", "limit: целое не меньше 1"},
			{"limit=abc", "limit: целое не меньше 1"},
			{"limit=1.5", "limit: целое не меньше 1"},
			{"cursor=-1", "cursor: целое не меньше 0"},
		} {
			rec := doJSONReq(t, h, http.MethodGet, "/api/v1/calls?"+tc.query, regToken, nil)
			body := v1WantError(t, rec, http.StatusBadRequest, "bad_query")
			if body["detail"] != tc.detail {
				t.Fatalf("%s detail = %v, want %s", tc.query, body["detail"], tc.detail)
			}
		}
		rec := doJSONReq(t, h, http.MethodGet, "/api/v1/calls?limit=99999", regToken, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("large limit = %d: %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("built-in catalog and SVO stand", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls", regToken, map[string]any{
			"stand": "1A", "faultId": "fault_engine_oil_low",
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("built-in fault = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		fault, _ := body["fault"].(map[string]any)
		if fault["id"] != "fault_engine_oil_low" || fault["ata"] != "79" || fault["category"] != "A" {
			t.Fatalf("built-in fault view = %v", fault)
		}

		svoSnap := `{"v":1,"state":{"airfieldMode":"SVO","simClockSec":1000,"simSpeed":1,"workers":[],"tasks":[],"customElements":[],"customConnections":[]}}`
		if _, err := d.Rooms.Create("SVO1", []byte(svoSnap), d.Store); err != nil {
			t.Fatalf("create SVO room: %v", err)
		}
		svoToken, err := auth.IssueJWT(auth.Claims{
			Login: "svo", Role: hub.RoleShiftLead, Room: "SVO1", SID: "svo-sid", Typ: "access",
		}, d.Secret, time.Hour)
		if err != nil {
			t.Fatal(err)
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls", svoToken, map[string]any{
			"stand": "1A", "faultId": "fault_engine_oil_low",
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("SVO stand create = %d: %s", rec.Code, rec.Body.String())
		}
		body = v1Body(t, rec)
		if body["standId"] != "STAND_1A" || body["stand"] != "1A" {
			t.Fatalf("SVO stand = %v / %v", body["standId"], body["stand"])
		}
	})
}

func TestCallsCrewParityRegressions(t *testing.T) {
	d := testDeps(t)
	d.Rooms = hub.NewRoomManagerWith(hub.Options{NoClock: true})
	d.LoginLimit = 100
	d.Snapshot = []byte(DefaultSnapshot)
	h := NewRouter(d)

	lead := doJSONReq(t, h, http.MethodPost, "/api/register", "", map[string]any{
		"login": "crewparity", "password": "password1", "role": "SHIFT_LEAD", "create": true, "pin": "2468",
	})
	if lead.Code != http.StatusOK {
		t.Fatalf("register = %d: %s", lead.Code, lead.Body.String())
	}
	leadBody := v1Body(t, lead)
	token, _ := leadBody["token"].(string)
	room, _ := leadBody["room"].(string)
	if token == "" || room == "" {
		t.Fatalf("register = %v", leadBody)
	}
	roomObj, ok := d.Rooms.Get(room)
	if !ok {
		t.Fatalf("room %s not found", room)
	}

	waiting := func(body map[string]any) bool {
		_, ok := body["waitingReason"]
		return ok
	}

	t.Run("waitingReason cleared on assign accept aog cancel", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls", token, v1CallBody("1A", "Течь гидросистемы", "WAIT-1"))
		if rec.Code != http.StatusCreated {
			t.Fatalf("create = %d: %s", rec.Code, rec.Body.String())
		}
		if body := v1Body(t, rec); !waiting(body) {
			t.Fatalf("new SEMI call has no waitingReason: %v", body)
		}
		id := v1CallID(t, rec)

		rec = v1Assign(t, h, token, id, "w-b1-01")
		if rec.Code != http.StatusOK {
			t.Fatalf("assign = %d: %s", rec.Code, rec.Body.String())
		}
		if body := v1Body(t, rec); waiting(body) {
			t.Fatalf("waitingReason survived assign: %v", body["waitingReason"])
		}

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/crew/w-b1-01/accept", token, nil)
		if rec.Code != http.StatusOK {
			t.Fatalf("accept = %d: %s", rec.Code, rec.Body.String())
		}
		if body := v1Body(t, rec); waiting(body) {
			t.Fatalf("waitingReason survived accept: %v", body["waitingReason"])
		}

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/crew/w-b1-01/aog", token, map[string]any{"aog": true})
		if rec.Code != http.StatusOK {
			t.Fatalf("aog = %d: %s", rec.Code, rec.Body.String())
		}
		if body := v1Body(t, rec); waiting(body) {
			t.Fatalf("waitingReason survived aog: %v", body["waitingReason"])
		}

		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/cancel", token, map[string]any{"reason": "проверка"})
		if rec.Code != http.StatusOK {
			t.Fatalf("cancel = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		if body["state"] != "CANCELLED" || waiting(body) {
			t.Fatalf("cancelled call = %v", body)
		}
	})

	t.Run("complete before work is not_in_work", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls", token, v1CallBody("2", "Течь гидросистемы", "COMPLETE-409"))
		if rec.Code != http.StatusCreated {
			t.Fatalf("create = %d: %s", rec.Code, rec.Body.String())
		}
		id := v1CallID(t, rec)
		if rec = v1Assign(t, h, token, id, "w-b1-02"); rec.Code != http.StatusOK {
			t.Fatalf("assign = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/complete", token, map[string]any{})
		body := v1WantError(t, rec, http.StatusConflict, "not_in_work")
		if msg, _ := body["message"].(string); msg == "" {
			t.Fatalf("rejected complete lost its message: %v", body)
		}
		// Node validates FINISH_WORK inside #command, so the rejection is a
		// journaled command_rejected event rather than a silent route pre-check.
		events, err := d.Store.ListEvents(room, 200)
		if err != nil {
			t.Fatalf("list events: %v", err)
		}
		found := false
		for _, ev := range events {
			if ev.Type != "command_rejected" {
				continue
			}
			var data map[string]any
			if json.Unmarshal(ev.Data, &data) != nil {
				continue
			}
			if data["type"] == "FINISH_WORK" && data["code"] == "not_in_work" {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("complete rejection not journaled as FINISH_WORK/not_in_work: %+v", events)
		}
	})

	t.Run("crew finding checks ownership before inspection", func(t *testing.T) {
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls", token, v1CallBody("3", "Течь гидросистемы", "FINDING-OWNER"))
		if rec.Code != http.StatusCreated {
			t.Fatalf("create = %d: %s", rec.Code, rec.Body.String())
		}
		id := v1CallID(t, rec)
		if rec = v1Assign(t, h, token, id, "w-b1-03"); rec.Code != http.StatusOK {
			t.Fatalf("assign = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/crew/w-b1-03/finding", token, map[string]any{"finding": "CONFIRMED"})
		v1WantError(t, rec, http.StatusConflict, "not_yours")

		if rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/crew/w-b1-03/accept", token, nil); rec.Code != http.StatusOK {
			t.Fatalf("accept = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/crew/w-b1-03/finding", token, map[string]any{"finding": "CONFIRMED"})
		v1WantError(t, rec, http.StatusConflict, "not_inspecting")
	})

	t.Run("withdraw without a candidate requeues the call", func(t *testing.T) {
		svoRoom, svoToken := v1SVRoom(t, d, "CREWP1", 67.21, 20.5, nil)
		_ = svoRoom
		rec := doJSONReq(t, h, http.MethodPost, "/api/v1/calls", svoToken, map[string]any{
			"stand": "104", "faultId": "fault_engine_cowling_latch",
		})
		if rec.Code != http.StatusCreated {
			t.Fatalf("SVO create = %d: %s", rec.Code, rec.Body.String())
		}
		id := v1CallID(t, rec)
		if rec = v1Assign(t, h, svoToken, id, "AT-1001"); rec.Code != http.StatusOK {
			t.Fatalf("SVO assign = %d: %s", rec.Code, rec.Body.String())
		}
		if rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/crew/AT-1001/accept", svoToken, nil); rec.Code != http.StatusOK {
			t.Fatalf("SVO accept = %d: %s", rec.Code, rec.Body.String())
		}
		rec = doJSONReq(t, h, http.MethodPost, "/api/v1/calls/"+id+"/crew/AT-1001/withdraw", svoToken, map[string]any{"reason": "передумал"})
		if rec.Code != http.StatusOK {
			t.Fatalf("SVO withdraw = %d: %s", rec.Code, rec.Body.String())
		}
		body := v1Body(t, rec)
		if crew, _ := body["crew"].([]any); len(crew) != 0 {
			t.Fatalf("withdraw without candidate crew = %v", crew)
		}
		if body["state"] != "NEW" || !waiting(body) {
			t.Fatalf("withdraw without candidate = %v", body)
		}
	})

	_ = roomObj
}
