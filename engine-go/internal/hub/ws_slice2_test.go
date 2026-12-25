package hub

import (
	"encoding/json"
	"testing"
	"time"
)

func drainTypes(t *testing.T, c interface{ ReadMessage() (int, []byte, error) }, want string) map[string]json.RawMessage {
	t.Helper()
	for i := 0; i < 15; i++ {
		_, b, err := c.ReadMessage()
		if err != nil {
			t.Fatalf("ReadMessage waiting for %s: %v", want, err)
		}
		var m map[string]json.RawMessage
		if err := json.Unmarshal(b, &m); err != nil {
			t.Fatal(err)
		}
		if msgType(m) == want {
			return m
		}
	}
	t.Fatalf("did not receive %s", want)
	return nil
}

func TestWSCIDDedupRolesRawNotAwaitingCloseAndCompactState(t *testing.T) {
	opts := testOptions()
	rooms, room, st := newTestRoom(t, opts)
	srv := newTestServer(t, rooms, opts)

	leadClaims := deskClaims()
	leadClaims.Role = RoleShiftLead
	leadClaims.Login = "chief"
	leadClaims.SID = "sid-lead"
	lead := dialWS(t, srv, "/ws")
	sendJSON(t, lead, map[string]any{"t": "auth", "token": testToken(t, leadClaims)})
	stMsg := drainTypes(t, lead, "state")
	var stateWrap struct {
		RoutesCompact bool `json:"routesCompact"`
	}
	if err := json.Unmarshal(stMsg["state"], &stateWrap); err != nil || !stateWrap.RoutesCompact {
		t.Fatalf("expected routesCompact:true in desk state, got %s", stMsg["state"])
	}

	// (a) CID dedup: two CREATE_CALL with same cid -> only one task created, second ack replays first.
	cmd := map[string]any{
		"t": "cmd", "id": 10, "cid": "cid-create-1",
		"cmd": map[string]any{
			"type": "CREATE_CALL",
			"task": map[string]any{"id": "T-CID-1", "standId": "STAND_1A", "aircraftType": "Airbus A320", "categoryCode": "B1", "priority": "URGENT"},
		},
	}
	sendJSON(t, lead, cmd)
	ack1 := drainTypes(t, lead, "ack")
	var a1 struct {
		OK  bool   `json:"ok"`
		CID string `json:"cid"`
	}
	_ = json.Unmarshal(ack1["ok"], &a1.OK)
	_ = json.Unmarshal(ack1["cid"], &a1.CID)
	if !a1.OK || a1.CID != "cid-create-1" {
		t.Fatalf("ack1 = %v", ack1)
	}

	cmd["id"] = 11
	sendJSON(t, lead, cmd)
	ack2 := drainTypes(t, lead, "ack")
	if string(ack2["cid"]) != `"cid-create-1"` || string(ack2["ok"]) != "true" {
		t.Fatalf("ack2 replay wrong: %v", ack2)
	}
	if len(room.Host.engine.State().Tasks) != 3 { // 2 initial + 1 created
		t.Fatalf("expected 3 tasks after dedup, got %d", len(room.Host.engine.State().Tasks))
	}

	// (c) not_awaiting_close carries the Node Russian error text.
	sendJSON(t, lead, map[string]any{
		"t": "cmd", "id": 12,
		"cmd": map[string]any{"type": "APPROVE_COMPLETION", "taskId": "T-CID-1"},
	})
	ackNAC := drainTypes(t, lead, "ack")
	if string(ackNAC["error"]) != `"not_awaiting_close"` || string(ackNAC["message"]) != `"Вызов ещё не ждёт закрытия: принять или отклонить закрытие можно после завершения работ"` {
		t.Fatalf("not_awaiting_close ack = %s / %s", ackNAC["error"], ackNAC["message"])
	}

	// (b) Role gating: dispatcher gets shift_lead_only on MANUAL_ASSIGN; engineer gets forbidden.
	dispClaims := deskClaims()
	dispClaims.SID = "sid-disp"
	disp := dialWS(t, srv, "/ws")
	sendJSON(t, disp, map[string]any{"t": "auth", "token": testToken(t, dispClaims)})
	drainTypes(t, disp, "state")
	sendJSON(t, disp, map[string]any{
		"t": "cmd", "id": 20,
		"cmd": map[string]any{"type": "MANUAL_ASSIGN", "taskId": "T-CID-1", "workerId": "w1"},
	})
	ackDisp := drainTypes(t, disp, "ack")
	if string(ackDisp["error"]) != `"shift_lead_only"` {
		t.Fatalf("dispatcher MANUAL_ASSIGN error = %s, want shift_lead_only", ackDisp["error"])
	}

	engClaims := deskClaims()
	engClaims.Role = RoleEngineer
	engClaims.WorkerID = "w1"
	engClaims.Login = ""
	engClaims.SID = "sid-eng"
	eng := dialWS(t, srv, "/ws")
	sendJSON(t, eng, map[string]any{"t": "auth", "token": testToken(t, engClaims)})
	snap := drainTypes(t, eng, "snapshot")
	if len(snap["workers"]) == 0 {
		t.Fatalf("expected engineer snapshot with workers, got %v", snap)
	}
	sendJSON(t, eng, map[string]any{
		"t": "cmd", "id": 30,
		"cmd": map[string]any{"type": "MANUAL_ASSIGN", "taskId": "T-CID-1", "workerId": "w1"},
	})
	ackEng := drainTypes(t, eng, "ack")
	if string(ackEng["error"]) != `"forbidden"` {
		t.Fatalf("engineer MANUAL_ASSIGN error = %s, want forbidden", ackEng["error"])
	}

	// Chat msg -> update -> read -> history.
	sendJSON(t, eng, map[string]any{"t": "chat_msg", "id": "c-1", "text": "hello", "recipientId": "desk"})
	cm := drainTypes(t, lead, "chat_msg")
	if len(cm["message"]) == 0 {
		t.Fatal("expected chat_msg broadcast")
	}
	sendJSON(t, eng, map[string]any{"t": "chat_update", "id": "c-1", "text": "edited", "reaction": "👍"})
	cu := drainTypes(t, lead, "chat_updated")
	if len(cu["message"]) == 0 {
		t.Fatal("expected chat_updated broadcast")
	}
	msgs, err := st.ListChatMessages(testRoom, 10)
	if err != nil || len(msgs) != 1 || msgs[0].Text != "edited" || !msgs[0].Edited {
		t.Fatalf("persisted chat update failed: %+v, %v", msgs, err)
	}
	sendJSON(t, lead, map[string]any{"t": "chat_read", "contactId": "w1"})
	_ = drainTypes(t, eng, "chat_read")
	_ = time.Millisecond
}
