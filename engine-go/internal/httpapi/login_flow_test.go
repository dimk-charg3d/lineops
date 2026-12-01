package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
)

func decodeJSON(t *testing.T, resp *http.Response) map[string]any {
	t.Helper()
	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	return body
}

func TestRegisterShiftLeadCreatesShiftWithPin(t *testing.T) {
	srv := testServer(t, testDeps(t))
	resp := postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true,"pin":"2468"}`, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", resp.StatusCode)
	}
	body := decodeJSON(t, resp)
	if body["role"] != hub.RoleShiftLead || body["pin"] != "2468" || body["room"] == "" {
		t.Fatalf("body = %v", body)
	}
}

func TestDispatcherJoinsShiftByPin(t *testing.T) {
	srv := testServer(t, testDeps(t))
	lead := postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true,"pin":"2468"}`, nil)
	leadBody := decodeJSON(t, lead)
	room, _ := leadBody["room"].(string)
	if room == "" {
		t.Fatal("lead room is empty")
	}

	wrong := postJSON(t, srv, "/api/register", `{"login":"disp","password":"password1","role":"DISPATCHER","room":"`+room+`","pin":"0000"}`, nil)
	if wrong.StatusCode != http.StatusForbidden {
		t.Fatalf("wrong pin status = %d", wrong.StatusCode)
	}
	wrongBody := decodeJSON(t, wrong)
	if wrongBody["error"] != "bad_shift_pin" {
		t.Fatalf("wrong pin error = %v", wrongBody["error"])
	}

	ok := postJSON(t, srv, "/api/register", `{"login":"disp","password":"password1","role":"DISPATCHER","room":"`+room+`","pin":"2468"}`, nil)
	if ok.StatusCode != http.StatusOK {
		t.Fatalf("join status = %d", ok.StatusCode)
	}
	okBody := decodeJSON(t, ok)
	if okBody["room"] != room || okBody["role"] != hub.RoleDispatcher {
		t.Fatalf("join body = %v", okBody)
	}
	if _, found := okBody["pin"]; found {
		t.Fatalf("joining dispatcher must not receive the shift PIN: %v", okBody)
	}
}

func TestRegisterDispatcherWithoutRoomNeedsShift(t *testing.T) {
	srv := testServer(t, testDeps(t))
	resp := postJSON(t, srv, "/api/register", `{"login":"disp","password":"password1","role":"DISPATCHER"}`, nil)
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("status = %d, want 409", resp.StatusCode)
	}
	body := decodeJSON(t, resp)
	if body["error"] != "shift_required" {
		t.Fatalf("error = %v", body["error"])
	}
}

func TestEnterShiftUnknownRoomAndCreateGuards(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 20
	srv := testServer(t, d)

	closed := postJSON(t, srv, "/api/register", `{"login":"disp","password":"password1","role":"DISPATCHER","room":"ZZZZ","pin":"2468"}`, nil)
	if closed.StatusCode != http.StatusGone {
		t.Fatalf("unknown room status = %d, want 410", closed.StatusCode)
	}
	if body := decodeJSON(t, closed); body["error"] != "room_closed" {
		t.Fatalf("unknown room error = %v", body["error"])
	}

	dispatchCreate := postJSON(t, srv, "/api/register", `{"login":"disp2","password":"password1","role":"DISPATCHER","create":true,"pin":"2468"}`, nil)
	if dispatchCreate.StatusCode != http.StatusForbidden {
		t.Fatalf("dispatcher create status = %d, want 403", dispatchCreate.StatusCode)
	}
	if body := decodeJSON(t, dispatchCreate); body["error"] != "lead_only" {
		t.Fatalf("dispatcher create error = %v", body["error"])
	}

	badPin := postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true,"pin":"12"}`, nil)
	if badPin.StatusCode != http.StatusBadRequest {
		t.Fatalf("bad pin status = %d, want 400", badPin.StatusCode)
	}
	if body := decodeJSON(t, badPin); body["error"] != "bad_pin" {
		t.Fatalf("bad pin error = %v", body["error"])
	}
}

func TestEnterShiftMemberReentersWithoutPin(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 20
	srv := testServer(t, d)

	leadBody := decodeJSON(t, postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true,"pin":"2468"}`, nil))
	room, _ := leadBody["room"].(string)
	if room == "" {
		t.Fatal("lead room is empty")
	}
	if resp := postJSON(t, srv, "/api/register", `{"login":"disp","password":"password1","role":"DISPATCHER","room":"`+room+`","pin":"2468"}`, nil); resp.StatusCode != http.StatusOK {
		t.Fatalf("join status = %d", resp.StatusCode)
	}

	again := postJSON(t, srv, "/api/login", `{"login":"disp","password":"password1","room":"`+room+`"}`, nil)
	if again.StatusCode != http.StatusOK {
		t.Fatalf("member re-entry status = %d", again.StatusCode)
	}
	body := decodeJSON(t, again)
	if body["room"] != room {
		t.Fatalf("member re-entry room = %v, want %s", body["room"], room)
	}
}

func TestLoginAsShiftLeadCreatesShiftImplicitly(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 20
	srv := testServer(t, d)

	first := postJSON(t, srv, "/api/login", `{"login":"chief","password":"pw-chief"}`, nil)
	if first.StatusCode != http.StatusOK {
		t.Fatalf("login status = %d", first.StatusCode)
	}
	firstBody := decodeJSON(t, first)
	room, _ := firstBody["room"].(string)
	pin, _ := firstBody["pin"].(string)
	if room == "" || pin == "" {
		t.Fatalf("implicit shift needs room and PIN: %v", firstBody)
	}

	second := postJSON(t, srv, "/api/login", `{"login":"chief","password":"pw-chief"}`, nil)
	if second.StatusCode != http.StatusOK {
		t.Fatalf("second login status = %d", second.StatusCode)
	}
	secondBody := decodeJSON(t, second)
	if secondBody["room"] != room || secondBody["resumed"] != "live" {
		t.Fatalf("second login = %v, want room %s resumed live", secondBody, room)
	}
	if _, found := secondBody["pin"]; found {
		t.Fatalf("re-entry must not re-issue the PIN: %v", secondBody)
	}
}

func TestAccountCheckReturnsMemberShiftsWithLeadFlag(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 20
	srv := testServer(t, d)

	leadBody := decodeJSON(t, postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true,"pin":"2468"}`, nil))
	room, _ := leadBody["room"].(string)
	if room == "" {
		t.Fatal("lead room is empty")
	}
	if resp := postJSON(t, srv, "/api/register", `{"login":"disp","password":"password1","role":"DISPATCHER","room":"`+room+`","pin":"2468"}`, nil); resp.StatusCode != http.StatusOK {
		t.Fatalf("join status = %d", resp.StatusCode)
	}

	dispShifts := shiftsFromAccountCheck(t, srv, "disp", "password1")
	if len(dispShifts) != 1 {
		t.Fatalf("dispatcher shifts = %v", dispShifts)
	}
	if dispShifts[0]["code"] != room || dispShifts[0]["lead"] != false {
		t.Fatalf("dispatcher shift = %v", dispShifts[0])
	}

	leadShifts := shiftsFromAccountCheck(t, srv, "lead", "password1")
	if len(leadShifts) != 1 || leadShifts[0]["lead"] != true {
		t.Fatalf("lead shifts = %v", leadShifts)
	}
}

func TestAccountCheckLineopsSeesAllOpenRooms(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 20
	hash, err := auth.HashPassword("pw-lineops")
	if err != nil {
		t.Fatal(err)
	}
	if err := d.Users.PutUser(store.User{Login: "lineops", PassHash: hash, Role: hub.RoleShiftLead}); err != nil {
		t.Fatal(err)
	}
	srv := testServer(t, d)

	leadBody := decodeJSON(t, postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true,"pin":"2468"}`, nil))
	room, _ := leadBody["room"].(string)
	if room == "" {
		t.Fatal("lead room is empty")
	}

	shifts := shiftsFromAccountCheck(t, srv, "lineops", "pw-lineops")
	if len(shifts) != 1 || shifts[0]["code"] != room || shifts[0]["lead"] != false {
		t.Fatalf("lineops shifts = %v, want the lead room %s", shifts, room)
	}
}

func shiftsFromAccountCheck(t *testing.T, srv *httptest.Server, login, password string) []map[string]any {
	t.Helper()
	resp := postJSON(t, srv, "/api/account/check", `{"login":"`+login+`","password":"`+password+`"}`, nil)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("account check %s status = %d", login, resp.StatusCode)
	}
	body := decodeJSON(t, resp)
	raw, _ := body["shifts"].([]any)
	shifts := make([]map[string]any, 0, len(raw))
	for _, item := range raw {
		entry, ok := item.(map[string]any)
		if !ok {
			t.Fatalf("shift entry = %v", item)
		}
		shifts = append(shifts, entry)
	}
	return shifts
}

// brokenUsers fails every account lookup so loginAttempt reaches its logged
// error branch. Without deps.log wired in NewRouter this path panics.
type brokenUsers struct {
	UserStore
}

func (brokenUsers) GetUser(string) (*User, error) { return nil, errors.New("boom") }

func TestEnterShiftCreateAlwaysAllocatesFreshRoom(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 20
	srv := testServer(t, d)

	first := decodeJSON(t, postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true,"pin":"2468"}`, nil))
	firstRoom, _ := first["room"].(string)
	if firstRoom == "" {
		t.Fatal("first create room is empty")
	}

	second := postJSON(t, srv, "/api/login", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true,"pin":"9999"}`, nil)
	if second.StatusCode != http.StatusOK {
		t.Fatalf("second create status = %d", second.StatusCode)
	}
	secondBody := decodeJSON(t, second)
	secondRoom, _ := secondBody["room"].(string)
	if secondRoom == "" || secondRoom == firstRoom {
		t.Fatalf("second create room = %q, want a fresh room besides %q", secondRoom, firstRoom)
	}
	if secondBody["pin"] != "9999" {
		t.Fatalf("second create pin = %v", secondBody["pin"])
	}

	// The first room keeps its PIN: a dispatcher can still join it with 2468,
	// and 9999 belongs only to the second shift.
	if resp := postJSON(t, srv, "/api/register", `{"login":"disp","password":"password1","role":"DISPATCHER","room":"`+firstRoom+`","pin":"2468"}`, nil); resp.StatusCode != http.StatusOK {
		t.Fatalf("join first room with its own pin status = %d", resp.StatusCode)
	}
	if resp := postJSON(t, srv, "/api/register", `{"login":"disp2","password":"password1","role":"DISPATCHER","room":"`+firstRoom+`","pin":"9999"}`, nil); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("join first room with the second pin status = %d, want 403", resp.StatusCode)
	}

	for _, tc := range []struct {
		room string
		want int
	}{{firstRoom, 1}, {secondRoom, 1}} {
		events, err := d.Store.ListEvents(tc.room, 100)
		if err != nil {
			t.Fatalf("list events for %s: %v", tc.room, err)
		}
		created := 0
		for _, ev := range events {
			if ev.Type == "shift_created" {
				created++
			}
		}
		if created != tc.want {
			t.Fatalf("shift_created events for %s = %d, want %d", tc.room, created, tc.want)
		}
	}
}

func TestShiftAccessReturnsStoredPinAndMembers(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 20
	srv := testServer(t, d)

	lead := decodeJSON(t, postJSON(t, srv, "/api/register", `{"login":"lead","password":"password1","role":"SHIFT_LEAD","create":true,"pin":"2468"}`, nil))
	room, _ := lead["room"].(string)
	token, _ := lead["token"].(string)
	if room == "" || token == "" {
		t.Fatalf("lead registration = %v", lead)
	}
	if resp := postJSON(t, srv, "/api/register", `{"login":"disp","password":"password1","role":"DISPATCHER","room":"`+room+`","pin":"2468"}`, nil); resp.StatusCode != http.StatusOK {
		t.Fatalf("join status = %d", resp.StatusCode)
	}

	req, err := http.NewRequest(http.MethodGet, srv.URL+"/api/shift/access", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("shift access status = %d", resp.StatusCode)
	}
	body := decodeJSON(t, resp)
	if body["room"] != room || body["pin"] != "2468" {
		t.Fatalf("shift access = %v", body)
	}
	members, _ := body["members"].([]any)
	if len(members) != 2 || members[0] != "disp" || members[1] != "lead" {
		t.Fatalf("shift access members = %v, want sorted [disp lead]", members)
	}
}

func TestNewRouterWiresLoggerForLoggedErrors(t *testing.T) {
	var buf bytes.Buffer
	d := testDeps(t)
	d.Users = brokenUsers{UserStore: d.Users}
	d.Logger = log.New(&buf, "", 0)
	srv := testServer(t, d)

	resp := postJSON(t, srv, "/api/login", `{"login":"chief","password":"pw-chief"}`, nil)
	if resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", resp.StatusCode)
	}
	if !strings.Contains(buf.String(), "get user") {
		t.Fatalf("logger did not receive the error: %q", buf.String())
	}
}
