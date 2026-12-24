package hub

import (
	"encoding/json"
	"testing"
)

// The browser client sends {t:'chat_msg', message:{...}} and expects
// simTime/read on delivered messages, recipient filtering, and read receipts.
func TestChatNestedProtocolRecipientAndReadReceipt(t *testing.T) {
	opts := testOptions()
	rooms, _, _ := newTestRoom(t, opts)
	srv := newTestServer(t, rooms, opts)

	leadClaims := deskClaims()
	leadClaims.Role = RoleShiftLead
	leadClaims.Login = "chief"
	leadClaims.SID = "sid-chat-lead"
	lead := dialWS(t, srv, "/ws")
	sendJSON(t, lead, map[string]any{"t": "auth", "token": testToken(t, leadClaims)})
	drainTypes(t, lead, "state")

	engClaims := deskClaims()
	engClaims.Role = RoleEngineer
	engClaims.WorkerID = "w1"
	engClaims.Login = ""
	engClaims.SID = "sid-chat-eng"
	eng := dialWS(t, srv, "/ws")
	sendJSON(t, eng, map[string]any{"t": "auth", "token": testToken(t, engClaims)})
	drainTypes(t, eng, "snapshot")

	sendJSON(t, lead, map[string]any{
		"t": "chat_msg",
		"message": map[string]any{
			"id": "chat-1", "recipientId": "all", "text": "общий эфир", "senderId": "desk", "senderName": "Диспетчер",
		},
	})
	env := drainTypes(t, eng, "chat_msg")
	var wire struct {
		ID        string  `json:"id"`
		Recipient string  `json:"recipientId"`
		Text      string  `json:"text"`
		SimTime   float64 `json:"simTime"`
		Read      bool    `json:"read"`
		SenderID  string  `json:"senderId"`
	}
	if err := json.Unmarshal(env["message"], &wire); err != nil {
		t.Fatal(err)
	}
	if wire.ID != "chat-1" || wire.Recipient != "all" || wire.Text != "общий эфир" || wire.SenderID != "desk" || wire.Read {
		t.Fatalf("wire message = %+v", wire)
	}

	// Read receipt from the engineer must list the message id and persist read=true in history.
	sendJSON(t, eng, map[string]any{"t": "chat_read", "contactId": "all"})
	receipt := drainTypes(t, lead, "chat_read")
	var rr struct {
		IDs      []string `json:"ids"`
		ReaderID string   `json:"readerId"`
	}
	if err := json.Unmarshal(receipt["ids"], &rr.IDs); err != nil {
		t.Fatal(err)
	}
	_ = json.Unmarshal(receipt["readerId"], &rr.ReaderID)
	if len(rr.IDs) != 1 || rr.IDs[0] != "chat-1" || rr.ReaderID != "w1" {
		t.Fatalf("chat_read = %+v", rr)
	}
	sendJSON(t, lead, map[string]any{"t": "chat_history", "limit": 20})
	hist := drainTypes(t, lead, "chat_history")
	var messages []map[string]any
	if err := json.Unmarshal(hist["messages"], &messages); err != nil {
		t.Fatal(err)
	}
	if len(messages) == 0 || messages[0]["id"] != "chat-1" || messages[0]["read"] != true {
		t.Fatalf("history = %v", messages)
	}

	// Foreign brigade message must not leak to this engineer.
	sendJSON(t, lead, map[string]any{
		"t": "chat_msg",
		"message": map[string]any{
			"id": "chat-foreign", "recipientId": "stand_99_foreign_worker", "text": "чужая стоянка",
		},
	})
	sendJSON(t, lead, map[string]any{
		"t": "chat_msg",
		"message": map[string]any{
			"id": "chat-mine", "recipientId": "stand_14_w1", "text": "своя стоянка",
		},
	})
	got := drainTypes(t, eng, "chat_msg")
	var mine struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(got["message"], &mine)
	if mine.ID != "chat-mine" {
		t.Fatalf("engineer received %q, want chat-mine (foreign leaked or mine lost)", mine.ID)
	}
}
