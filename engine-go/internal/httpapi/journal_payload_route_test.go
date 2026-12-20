package httpapi

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
)

// TestJournalRoutePayloadsMatchNode covers the payloads written by HTTP routes
// (not WebSocket commands): track_error must not keep acc/spd, vehicle-park
// items keep the caller's fields only, hired workers keep the three-part name,
// and the engineer login row keeps its IP in storage (reads still redact it).
func TestJournalRoutePayloadsMatchNode(t *testing.T) {
	d := testDeps(t)
	d.LoginLimit = 20
	d.Snapshot = []byte(DefaultSnapshot)
	h := NewRouter(d)

	lead := doJSONReq(t, h, http.MethodPost, "/api/register", "", map[string]any{
		"login": "journallead", "password": "password1", "role": "SHIFT_LEAD", "create": true, "pin": "2468",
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

	parks := v1Req(t, h, http.MethodGet, "/api/v1/vehicle-parks", token, nil, nil)
	if parks.Code != http.StatusOK {
		t.Fatalf("vehicle parks = %d: %s", parks.Code, parks.Body.String())
	}
	parkItems, _ := v1Body(t, parks)["items"].([]any)
	if len(parkItems) == 0 {
		t.Fatalf("no vehicle parks: %s", parks.Body.String())
	}
	parkID, _ := parkItems[0].(map[string]any)["id"].(string)
	patch := v1Req(t, h, http.MethodPatch, "/api/v1/vehicle-parks", token, nil, map[string]any{
		"items": []any{map[string]any{"id": parkID, "capacity": 3}},
	})
	if patch.Code != http.StatusOK {
		t.Fatalf("patch vehicle parks = %d: %s", patch.Code, patch.Body.String())
	}

	track := v1Req(t, h, http.MethodPost, "/api/v1/track", token, nil, map[string]any{
		"obj": "no-such-agent", "lat": 55.972, "lon": 37.415, "t": "2026-12-01T12:00:00Z", "acc": 5, "spd": 7,
	})
	if track.Code != http.StatusOK {
		t.Fatalf("track = %d: %s", track.Code, track.Body.String())
	}

	worker := v1Req(t, h, http.MethodPost, "/api/v1/workers", token, nil, map[string]any{
		"lastName": "Журналов", "firstName": "Пётр", "middleName": "Сергеевич",
		"category": "B1", "baseId": "HANGAR_MAIN", "transport": "WALK",
		"position": "Инженер по ТО ВС",
	})
	if worker.Code != http.StatusCreated {
		t.Fatalf("hire worker = %d: %s", worker.Code, worker.Body.String())
	}

	login := doJSONReq(t, h, http.MethodPost, "/api/login", "", map[string]any{
		"login": "w-b1-01", "password": "2468", "room": room,
	})
	if login.Code != http.StatusOK {
		t.Fatalf("engineer login = %d: %s", login.Code, login.Body.String())
	}

	commands, err := d.Store.ListCommands(room, 50)
	if err != nil {
		t.Fatal(err)
	}
	byType := map[string]map[string]any{}
	for _, row := range commands {
		var payload map[string]any
		if err := json.Unmarshal(row.Payload, &payload); err != nil {
			t.Fatalf("payload %s: %v", row.Type, err)
		}
		byType[row.Type] = payload
	}
	park := byType["SET_VEHICLE_PARK"]
	parkings, _ := park["parkings"].([]any)
	if len(parkings) != 1 {
		t.Fatalf("SET_VEHICLE_PARK = %#v", park)
	}
	if _, ok := parkings[0].(map[string]any)["kinds"]; ok {
		t.Fatalf("SET_VEHICLE_PARK persisted kinds the caller did not send: %#v", parkings[0])
	}

	added := byType["ADD_WORKER"]
	addedWorker, _ := added["worker"].(map[string]any)
	if addedWorker["lastName"] != "Журналов" || addedWorker["firstName"] != "Пётр" || addedWorker["middleName"] != "Сергеевич" || addedWorker["categoryCode"] != "B1" {
		t.Fatalf("ADD_WORKER worker = %#v", addedWorker)
	}
	for _, key := range []string{"name", "fullName", "category"} {
		if _, ok := addedWorker[key]; ok {
			t.Fatalf("ADD_WORKER persisted derived %q: %#v", key, addedWorker)
		}
	}

	events, err := d.Store.ListEvents(room, 50)
	if err != nil {
		t.Fatal(err)
	}
	var sawTrackError, sawLogin bool
	for _, row := range events {
		var data map[string]any
		if json.Unmarshal(row.Data, &data) != nil {
			continue
		}
		switch row.Type {
		case "track_error":
			sawTrackError = true
			if _, ok := data["acc"]; ok {
				t.Fatalf("track_error stored acc: %#v", data)
			}
			if _, ok := data["spd"]; ok {
				t.Fatalf("track_error stored spd: %#v", data)
			}
			if data["obj"] != "no-such-agent" || data["reason"] != "unknown_agent" || data["applied"] != false {
				t.Fatalf("track_error data = %#v", data)
			}
		case "login":
			sawLogin = true
			ip, _ := data["ip"].(string)
			if data["role"] != hub.RoleEngineer || ip == "" {
				t.Fatalf("login data = %#v", data)
			}
		}
	}
	if !sawTrackError {
		t.Fatal("no track_error event")
	}
	if !sawLogin {
		t.Fatal("no login event")
	}
}
