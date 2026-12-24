package engine_test

import (
	"strings"
	"testing"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

func taskByID(t *testing.T, st engine.State, id string) engine.OtoTask {
	t.Helper()
	for _, task := range st.Tasks {
		if task.ID == id {
			return task
		}
	}
	t.Fatalf("task %s not found", id)
	return engine.OtoTask{}
}

func dispatchJSON(t *testing.T, eng *engine.Engine, raw string) {
	t.Helper()
	cmd, err := engine.DecodeCommand([]byte(raw))
	if err != nil {
		t.Fatalf("decode %s: %v", raw, err)
	}
	if err := eng.Dispatch(cmd); err != nil {
		t.Fatalf("dispatch %s: %v", raw, err)
	}
}

func TestClosureQueuesClosedStandReason(t *testing.T) {
	golden := loadGolden(t)
	eng, err := engine.Restore(golden.Snapshot)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	dispatchJSON(t, eng, `{"type":"CREATE_CALL","auto":true,"task":{"id":"T-CLOSED-STAND","standId":"STAND_1A","standLabel":"Стоянка 1A","aircraftType":"Airbus A320","categoryCode":"B1","priority":"URGENT"}}`)
	if task := taskByID(t, eng.State(), "T-CLOSED-STAND"); task.Status != "QUEUED" || task.WaitingReason != "" {
		t.Fatalf("initial task = %+v", task)
	}

	dispatchJSON(t, eng, `{"type":"ADD_CLOSURE","kind":"STAND","targets":["STAND_1A"],"label":"Стоянка 1A","reason":"Паритетная проверка"}`)
	want := "Стоянка закрыта: Паритетная проверка. Бригада будет назначена после открытия."
	task := taskByID(t, eng.State(), "T-CLOSED-STAND")
	if task.WaitingReason != want {
		t.Fatalf("waitingReason = %q, want %q", task.WaitingReason, want)
	}
	if task.NoRoute != nil {
		t.Fatalf("plain stand closure set noRoute: %v", *task.NoRoute)
	}

	// Node's drainQueue only clears route-block reasons, so a plain stand
	// reason survives reopening exactly as it does in the oracle.
	dispatchJSON(t, eng, `{"type":"CLEAR_CLOSURE","id":"CL-1"}`)
	if task = taskByID(t, eng.State(), "T-CLOSED-STAND"); task.WaitingReason != want {
		t.Fatalf("reopen reason = %q, want unchanged %q", task.WaitingReason, want)
	}
}

func TestClosureReconcileClearsNoRoute(t *testing.T) {
	// A queued call flagged noRoute with a block reason: Node's drainQueue
	// clears the flag and that reason on the next closure change, even when
	// the change belongs to another stand.
	eng, err := engine.Restore([]byte(`{"v":1,"state":{"airfieldMode":"CUSTOM","simClockSec":1000,"simSpeed":1,"closures":[],
		"workers":[],
		"customElements":[{"id":"MS-01","kind":"STAND","label":"МС-01","x":40,"y":40},{"id":"MS-02","kind":"STAND","label":"МС-02","x":45,"y":45}],
		"tasks":[{"id":"T-NO-ROUTE","standId":"MS-02","standLabel":"Стоянка МС-02","status":"QUEUED","priority":"URGENT","crew":[],
			"waitingReason":"Проезд заблокирован: нет маршрута к стоянке из-за перекрытия дорог. Бригада будет назначена после открытия.",
			"noRoute":true,
			"escalation":{"level":"SHIFT_LEAD","reason":"NO_ROUTE","slaLimitMinutes":15,"minutesOver":0,"busyQualified":0,"notQualified":0,"message":"x"}}]}}`))
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	dispatchJSON(t, eng, `{"type":"ADD_CLOSURE","kind":"STAND","targets":["MS-01"],"label":"Стоянка МС-01","reason":"Проверка","durationMin":1}`)
	task := taskByID(t, eng.State(), "T-NO-ROUTE")
	if task.NoRoute != nil {
		t.Fatalf("noRoute survived reconcile: %v", *task.NoRoute)
	}
	if task.WaitingReason != "" {
		t.Fatalf("blocked waitingReason survived reconcile: %q", task.WaitingReason)
	}
	if task.Escalation != nil {
		t.Fatalf("NO_ROUTE escalation survived reconcile: %+v", task.Escalation)
	}
}

func TestClosureExpiryReconcilesQueue(t *testing.T) {
	eng, err := engine.Restore([]byte(`{"v":1,"state":{"airfieldMode":"CUSTOM","simClockSec":1000,"simSpeed":1,"closures":[],
		"workers":[],
		"customElements":[{"id":"MS-01","kind":"STAND","label":"МС-01","x":40,"y":40},{"id":"MS-02","kind":"STAND","label":"МС-02","x":45,"y":45}],
		"tasks":[
			{"id":"T-EXPIRE-ROUTE","standId":"MS-02","standLabel":"Стоянка МС-02","status":"QUEUED","priority":"URGENT","crew":[],
			 "waitingReason":"Проезд заблокирован: нет маршрута к стоянке из-за перекрытия дорог. Бригада будет назначена после открытия.","noRoute":true},
			{"id":"T-EXPIRE-STAND","standId":"MS-01","standLabel":"Стоянка МС-01","status":"QUEUED","priority":"URGENT","crew":[]}
		]}}`))
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	dispatchJSON(t, eng, `{"type":"ADD_CLOSURE","kind":"STAND","targets":["MS-01"],"label":"Стоянка МС-01","reason":"Истекающая","durationMin":1}`)
	if task := taskByID(t, eng.State(), "T-EXPIRE-STAND"); !strings.Contains(task.WaitingReason, "Истекающая") {
		t.Fatalf("expiring closure reason = %q", task.WaitingReason)
	}
	// 1 real second at speed 100 = 100 sim seconds, past the 60 s closure.
	dispatchJSON(t, eng, `{"type":"SET_SPEED","speed":100}`)
	eng.Advance(1)
	if closures := eng.State().Closures; len(closures) != 0 {
		t.Fatalf("closures after expiry = %+v", closures)
	}
	if task := taskByID(t, eng.State(), "T-EXPIRE-ROUTE"); task.NoRoute != nil || task.WaitingReason != "" {
		t.Fatalf("expiry did not clear noRoute path: %+v", task)
	}
	// Node keeps plain stand reasons after the closure disappears.
	if task := taskByID(t, eng.State(), "T-EXPIRE-STAND"); !strings.Contains(task.WaitingReason, "Истекающая") {
		t.Fatalf("expiry dropped plain stand reason: %q", task.WaitingReason)
	}
}
