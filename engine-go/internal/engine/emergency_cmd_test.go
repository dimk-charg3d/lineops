package engine_test

import (
	"strings"
	"testing"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

// TestEmergencyDeclareMatchesNodeView checks the state /api/v1/emergency and
// the shift report project: the human label, the phone flag from automation
// (manual/external ack) rather than a live socket, and held calls.
func TestEmergencyDeclareMatchesNodeView(t *testing.T) {
	golden := loadGolden(t)
	eng, err := engine.Restore(golden.Snapshot)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdSetManualAck,
		Payload: []byte(`{"workerIds":["w-b1-02"]}`),
	}); err != nil {
		t.Fatalf("SetManualAck: %v", err)
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdDeclareEmergency,
		Payload: []byte(`{"kind":"AIR","zone":{"kind":"ALL"},"reason":"проверка"}`),
	}); err != nil {
		t.Fatalf("DeclareEmergency: %v", err)
	}
	s := eng.State()
	if s.Emergency == nil {
		t.Fatal("emergency was not declared")
	}
	if got, want := s.Emergency.Label, "Воздушная опасность"; got != want {
		t.Fatalf("label = %q, want %q", got, want)
	}
	if !strings.HasPrefix(s.Emergency.ID, "ЧС-") {
		t.Fatalf("emergency id = %q, want ЧС-N", s.Emergency.ID)
	}
	if s.Emergency.HeldTasks == nil || *s.Emergency.HeldTasks != 1 {
		t.Fatalf("heldTasks = %v, want 1", s.Emergency.HeldTasks)
	}
	if len(s.Emergency.Roll) != len(s.Workers) {
		t.Fatalf("roll = %d people, want %d for zone ALL", len(s.Emergency.Roll), len(s.Workers))
	}
	for _, r := range s.Emergency.Roll {
		wantPhone := r.WorkerID == "w-b1-02"
		if r.Phone != wantPhone {
			t.Fatalf("%s phone = %v, want %v", r.WorkerID, r.Phone, wantPhone)
		}
	}
	task := findTask(s.Tasks, "T-000000-64")
	if task == nil {
		t.Fatal("golden queued call is missing")
	}
	if task.Status != "QUEUED" || task.EmergencyHold == nil || !*task.EmergencyHold {
		t.Fatalf("queued call status=%s hold=%v, want QUEUED with emergencyHold", task.Status, task.EmergencyHold)
	}
	if !strings.Contains(task.WaitingReason, "Воздушная опасность") {
		t.Fatalf("waitingReason = %q, want the emergency label", task.WaitingReason)
	}
}

// TestEmergencyClearReleasesHeldCallsAndWorkers mirrors clearEmergency(): the
// call goes back to the queue with its pause recorded and the people from the
// roll leave the shelter as free workers.
func TestEmergencyClearReleasesHeldCallsAndWorkers(t *testing.T) {
	golden := loadGolden(t)
	eng, err := engine.Restore(golden.Snapshot)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	declare := engine.Command{
		Type:    engine.CmdDeclareEmergency,
		Payload: []byte(`{"kind":"AIR","zone":{"kind":"ALL"},"reason":"проверка"}`),
	}
	if err := eng.Dispatch(declare); err != nil {
		t.Fatalf("DeclareEmergency: %v", err)
	}
	// Someone else is inside the zone when the all-clear comes.
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdClearEmergency,
		Payload: []byte(`{}`),
	}); err != nil {
		t.Fatalf("ClearEmergency: %v", err)
	}
	s := eng.State()
	if s.Emergency != nil {
		t.Fatal("emergency is still active after clear")
	}
	if len(s.EmergencyLog) == 0 {
		t.Fatal("emergency log is empty")
	}
	last := s.EmergencyLog[len(s.EmergencyLog)-1]
	if last.Label != "Воздушная опасность" || last.ClearedSimSec == nil {
		t.Fatalf("log entry label=%q cleared=%v, want label and clearedAt", last.Label, last.ClearedSimSec)
	}
	task := findTask(s.Tasks, "T-000000-64")
	if task == nil {
		t.Fatal("golden queued call is missing")
	}
	if task.EmergencyHold != nil {
		t.Fatal("emergencyHold is still set after clear")
	}
	if task.Status != "QUEUED" {
		t.Fatalf("status = %s, want QUEUED", task.Status)
	}
	if task.EmergencyPauseSec == nil {
		t.Fatal("emergencyPauseSec was not recorded")
	}
	for _, w := range s.Workers {
		if w.EmergencyShelter != "" {
			t.Fatalf("%s still has shelter %q", w.ID, w.EmergencyShelter)
		}
		if w.Status != "FREE_PATROLLING" {
			t.Fatalf("%s status = %s, want FREE_PATROLLING after clear", w.ID, w.Status)
		}
	}
}

func findTask(tasks []engine.OtoTask, id string) *engine.OtoTask {
	for i := range tasks {
		if tasks[i].ID == id {
			return &tasks[i]
		}
	}
	return nil
}
