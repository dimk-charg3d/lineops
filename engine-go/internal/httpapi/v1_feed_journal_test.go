package httpapi

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
)

// TestEventFeedSequence pins the order and data of the state-diff feed for a
// deterministic call lifecycle. Node's feed.mjs emits one event per observed
// transition; the regression protects the conditions that decide whether a
// transition happened (created, assigned, arrived, work, priority, part,
// completed, response).
func TestEventFeedSequence(t *testing.T) {
	nowMs := int64(1_700_000_000_000)
	feed := newV1EventFeed(func() time.Time { return time.UnixMilli(nowMs) })
	observe := func(st engine.State) []v1FeedEvent {
		feed.Observe(st, nil, nil, nil)
		feed.mu.Lock()
		defer feed.mu.Unlock()
		out := make([]v1FeedEvent, len(feed.events))
		copy(out, feed.events)
		feed.events = nil
		return out
	}

	observe(engine.State{}) // first observation only remembers

	task := engine.OtoTask{
		ID: "CALL-1", StandID: "MS-01", StandLabel: "Стоянка МС-01",
		Priority: "URGENT", Status: "QUEUED", CategoryCode: "B1",
		DefectLabel: "течь", ExternalRef: "REF-1", TailNumber: "RA-1", Flight: "SU-1",
	}
	created := observe(engine.State{Tasks: []engine.OtoTask{task}})
	if len(created) != 1 || created[0].Type != "call.created" {
		t.Fatalf("created = %#v", created)
	}
	if created[0].Data["callId"] != "CALL-1" || created[0].Data["fault"] != "течь" {
		t.Fatalf("call.created data = %#v", created[0].Data)
	}

	nowMs += 1500 // let the risk/anomaly cadence run too
	task.Status = "DISPATCHED"
	task.Priority = "AOG"
	task.Crew = []engine.TaskCrewMember{{WorkerID: "W-1", WorkerName: "Иванов И. И.", EtaMinutes: 4}}
	task.ArrivedCount = 1
	task.MaxEtaMinutes = 4
	task.PartPlan = &engine.PartPlan{Mode: "COURIER", PartName: "фильтр", Delivered: true}
	assigned := observe(engine.State{
		Tasks: []engine.OtoTask{task},
		Notifications: []engine.CrewNotification{{
			ID: "N-1", TaskID: "CALL-1", WorkerID: "W-1", WorkerName: "Иванов И. И.",
			StandLabel: "Стоянка МС-01", Status: "ACCEPTED",
		}},
	})
	wantAssigned := []string{
		"call.assigned", "call.crew_arrived", "call.priority_changed",
		"part.planned", "part.delivered", "call.crew_accepted",
	}
	if len(assigned) != len(wantAssigned) {
		t.Fatalf("assigned events = %#v", assigned)
	}
	for i, want := range wantAssigned {
		if assigned[i].Type != want {
			t.Fatalf("assigned[%d] = %s, want %s (%#v)", i, assigned[i].Type, want, assigned)
		}
	}
	if assigned[1].Data["stand"] != "МС-01" {
		t.Fatalf("feed must shorten the stand label: %#v", assigned[1].Data)
	}
	if assigned[4].Data["part"] != "фильтр" {
		t.Fatalf("part.delivered data = %#v", assigned[4].Data)
	}

	task.Status = "WORKING"
	started := observe(engine.State{Tasks: []engine.OtoTask{task}})
	if len(started) != 1 || started[0].Type != "call.work_started" {
		t.Fatalf("started = %#v", started)
	}

	task.Status = "COMPLETED"
	completed := observe(engine.State{Tasks: []engine.OtoTask{task}})
	if len(completed) != 1 || completed[0].Type != "call.completed" {
		t.Fatalf("completed = %#v", completed)
	}
}

// TestEventFeedEmergencyLifecycle covers the number-based emergency observer:
// a declaration and a clear that both happen between two ticks still produce
// both events because the cleared record stays in the emergency log.
func TestEventFeedEmergencyLifecycle(t *testing.T) {
	nowMs := int64(1_700_000_000_000)
	feed := newV1EventFeed(func() time.Time { return time.UnixMilli(nowMs) })
	feed.Observe(engine.State{}, nil, nil, nil)

	allSheltered := 10.0
	cleared := 20.0
	feed.Observe(engine.State{EmergencyLog: []engine.Emergency{{
		ID: "EM-1", Kind: "AIR", Label: "AIR", DeclaredSimSec: 0,
		AllShelteredSimSec: &allSheltered, ClearedSimSec: &cleared,
		Roll: []engine.EmergencyRollEntry{{WorkerID: "W-1", State: "SHELTERED"}},
	}}}, nil, nil, nil)

	feed.mu.Lock()
	defer feed.mu.Unlock()
	got := make([]string, 0, len(feed.events))
	for _, e := range feed.events {
		got = append(got, e.Type)
	}
	want := []string{"emergency.declared", "emergency.all_sheltered", "emergency.cleared"}
	if len(got) != len(want) {
		t.Fatalf("emergency events = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("emergency events = %v, want %v", got, want)
		}
	}
}

// TestEventFeedIgnoresNotificationsForAbsentTasks: Node cancels crew notices
// when a call disappears, so the feed must not report an acceptance for a task
// that is no longer in state (the differential saw one extra Go event).
func TestEventFeedIgnoresNotificationsForAbsentTasks(t *testing.T) {
	nowMs := int64(1_700_000_000_000)
	feed := newV1EventFeed(func() time.Time { return time.UnixMilli(nowMs) })
	feed.Observe(engine.State{}, nil, nil, nil) // seed

	st := engine.State{Notifications: []engine.CrewNotification{{
		ID: "N-GONE", TaskID: "CALL-GONE", WorkerID: "w-b1-04", WorkerName: "Комаров В. Е.",
		StandLabel: "Стоянка МС-03", Status: "ACCEPTED",
	}}}
	feed.Observe(st, nil, nil, nil)
	feed.mu.Lock()
	defer feed.mu.Unlock()
	for _, event := range feed.events {
		if event.Type == "call.crew_accepted" {
			t.Fatalf("emitted acceptance for an absent task: %#v", event.Data)
		}
	}
}

// TestJournalCommandRowsMatchNode pins the write paths: a successful command
// produces one command row and no event, while an engine validation error is a
// command_rejected event (not command_failed) with the Node error code.
func TestJournalCommandRowsMatchNode(t *testing.T) {
	d := testDeps(t)
	d.Snapshot = []byte(DefaultSnapshot)
	room, err := d.Rooms.Create("JRN1", []byte(DefaultSnapshot), d.Store)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { room.Host.Stop() })

	exec := func(cmd map[string]any) string {
		raw, _ := json.Marshal(cmd)
		rejected, err := room.Host.ExecuteExternal("api:test", hub.RoleShiftLead, raw)
		if err != nil {
			t.Fatalf("execute %v: rejected=%q err=%v", cmd["type"], rejected, err)
		}
		return rejected
	}
	exec(map[string]any{"type": "SET_PAUSED", "paused": true})
	exec(map[string]any{"type": "SET_WEATHER", "mode": "RAIN"})
	if code := exec(map[string]any{"type": "SET_PRIORITY", "taskId": "NO-SUCH", "priority": "AOG"}); code != "unknown_task" {
		t.Fatalf("SET_PRIORITY rejection = %q, want unknown_task", code)
	}

	kinds := map[string]bool{"command": true, "decision": true, "event": true}
	rows := (&deps{Deps: d}).v1JournalMerge("JRN1", 50, 0, kinds, "")
	commands := map[string]int{}
	rejected := 0
	for _, row := range rows {
		if row.Kind == "command" {
			commands[row.Type]++
		}
		if row.Kind == "event" && row.Type == "command_rejected" {
			rejected++
			if row.Data["type"] != "SET_PRIORITY" || row.Data["code"] != "unknown_task" || row.Data["role"] != hub.RoleShiftLead {
				t.Fatalf("command_rejected data = %#v", row.Data)
			}
		}
		if row.Kind == "event" && row.Type == "command_failed" {
			t.Fatalf("validation failure must be command_rejected: %#v", row)
		}
	}
	if commands["SET_PAUSED"] != 1 || commands["SET_WEATHER"] != 1 {
		t.Fatalf("command rows = %#v", commands)
	}
	if commands["SET_PRIORITY"] != 0 {
		t.Fatalf("rejected command must not get a command row: %#v", commands)
	}
	if rejected != 1 {
		t.Fatalf("command_rejected rows = %d, want 1", rejected)
	}
}
