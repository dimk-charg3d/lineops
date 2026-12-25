package hub

import (
	"encoding/json"
	"testing"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

// TestJournalCommandPayloadsMatchNode pins the audit payloads Node's #command
// writes for the commands touched by the external API parity work. The stored
// JSON — not just the engine effect — is part of the closed-shift contract.
func TestJournalCommandPayloadsMatchNode(t *testing.T) {
	opts := testOptions()
	_, room, st := newTestRoom(t, opts)

	exec := func(actor, role, workerID string, cmd map[string]any) {
		t.Helper()
		raw, _ := json.Marshal(cmd)
		var (
			rejected string
			err      error
		)
		if workerID == "" {
			rejected, err = room.Host.ExecuteExternal(actor, role, raw)
		} else {
			rejected, err = room.Host.ExecuteExternalAs(actor, role, workerID, raw)
		}
		if rejected != "" || err != nil {
			t.Fatalf("execute %v: rejected=%q err=%v", cmd["type"], rejected, err)
		}
	}

	exec("api:test", RoleShiftLead, "", map[string]any{
		"type": "CREATE_CALL",
		"task": map[string]any{
			"id": "T-PAY", "standId": "STAND_1A", "standLabel": "Стоянка МС-01",
			"aircraftType": "Airbus A320", "categoryCode": "B1", "priority": "URGENT",
			"status": "QUEUED", "elapsedQueueSec": 0.25,
		},
	})
	exec("api:test", RoleShiftLead, "", map[string]any{
		"type": "SET_PRIORITY", "taskId": "T-PAY", "priority": "AOG",
	})
	exec("api:test", RoleShiftLead, "", map[string]any{
		"type": "ADD_WORKER",
		"worker": map[string]any{
			"lastName": "Паритетов", "firstName": "Иван", "middleName": "Сергеевич",
			"categoryCode": "B1", "baseId": "HANGAR_MAIN", "vehicle": "WALK",
			"phone": "+7 999 111-22-33", "position": "Инженер по ТО ВС",
		},
	})
	exec("api:test", RoleShiftLead, "", map[string]any{
		"type": "SET_VEHICLE_PARK", "parkings": []any{map[string]any{"id": "PARK_APRON", "capacity": 3}},
	})

	rows, err := st.ListCommands(testRoom, 50)
	if err != nil {
		t.Fatal(err)
	}
	byType := map[string]map[string]any{}
	for _, row := range rows {
		var payload map[string]any
		if err := json.Unmarshal(row.Payload, &payload); err != nil {
			t.Fatalf("payload %s: %v", row.Type, err)
		}
		byType[row.Type] = payload
	}

	created := byType["CREATE_CALL"]
	if created == nil {
		t.Fatalf("no CREATE_CALL row: %v", byType)
	}
	task, _ := created["task"].(map[string]any)
	if task == nil {
		t.Fatalf("CREATE_CALL task = %#v", created["task"])
	}
	if _, ok := task["elapsedQueueSec"]; ok {
		t.Fatalf("CREATE_CALL must not persist elapsedQueueSec: %#v", task)
	}
	if part, ok := task["part"]; !ok || part != nil {
		t.Fatalf("CREATE_CALL part = %#v (present=%v), want null", part, ok)
	}
	if tool, ok := task["tool"]; !ok || tool != nil {
		t.Fatalf("CREATE_CALL tool = %#v (present=%v), want null", tool, ok)
	}
	by, _ := task["createdBy"].(map[string]any)
	if by["login"] != "api:test" || by["role"] != RoleShiftLead {
		t.Fatalf("CREATE_CALL createdBy = %#v", task["createdBy"])
	}

	priority := byType["SET_PRIORITY"]
	if priority["by"] != "DISPATCHER" {
		t.Fatalf("SET_PRIORITY by = %#v, want DISPATCHER", priority["by"])
	}
	if _, ok := priority["workerId"]; ok {
		t.Fatalf("desk SET_PRIORITY must not carry workerId: %#v", priority)
	}

	// Engineer context: by/workerId are derived from the authenticated caller,
	// never from the command body, exactly like Node's #command.
	raw := []byte(`{"type":"SET_PRIORITY","taskId":"T-PAY","priority":"URGENT","by":"DISPATCHER"}`)
	cmd := normalizeCommandForNode(engine.Command{Type: engine.CmdSetPriority, Payload: raw}, "api:test", RoleEngineer, "w1", 0)
	var norm map[string]any
	if err := json.Unmarshal(cmd.Payload, &norm); err != nil {
		t.Fatal(err)
	}
	if norm["by"] != "ENGINEER" || norm["workerId"] != "w1" {
		t.Fatalf("engineer SET_PRIORITY payload = %#v", norm)
	}

	added := byType["ADD_WORKER"]
	worker, _ := added["worker"].(map[string]any)
	if worker == nil {
		t.Fatalf("ADD_WORKER worker = %#v", added["worker"])
	}
	if worker["lastName"] != "Паритетов" || worker["firstName"] != "Иван" || worker["middleName"] != "Сергеевич" || worker["categoryCode"] != "B1" {
		t.Fatalf("ADD_WORKER worker = %#v", worker)
	}
	for _, key := range []string{"name", "fullName", "category"} {
		if _, ok := worker[key]; ok {
			t.Fatalf("ADD_WORKER must not persist derived %q: %#v", key, worker)
		}
	}

	// The route's parking patch body has no kinds; Node stores the body as-is.
	park := byType["SET_VEHICLE_PARK"]
	parkings, _ := park["parkings"].([]any)
	if len(parkings) != 1 {
		t.Fatalf("SET_VEHICLE_PARK = %#v", park)
	}
	if _, ok := parkings[0].(map[string]any)["kinds"]; ok {
		t.Fatalf("SET_VEHICLE_PARK must not persist kinds when the caller omitted it: %#v", parkings[0])
	}
}
