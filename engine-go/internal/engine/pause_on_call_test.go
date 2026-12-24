package engine_test

import (
	"testing"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

func TestCreateCallUnpausesSimulation(t *testing.T) {
	golden := loadGolden(t)
	eng, err := engine.Restore(golden.Snapshot)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	dispatchJSON(t, eng, `{"type":"SET_PAUSED","paused":true}`)
	if !eng.State().IsPaused {
		t.Fatalf("SET_PAUSED did not pause")
	}
	dispatchJSON(t, eng, `{"type":"CREATE_CALL","auto":true,"task":{"id":"T-UNPAUSE","standId":"STAND_1A","standLabel":"Стоянка 1A","aircraftType":"Airbus A320","categoryCode":"B1","priority":"URGENT"}}`)
	if eng.State().IsPaused {
		t.Fatalf("new call must unpause the simulation")
	}
}

func TestRejectedCreateCallKeepsPause(t *testing.T) {
	golden := loadGolden(t)
	eng, err := engine.Restore(golden.Snapshot)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	dispatchJSON(t, eng, `{"type":"ADD_CLOSURE","kind":"STAND","targets":["STAND_1A"],"label":"Стоянка 1A","reason":"Закрыта"}`)
	dispatchJSON(t, eng, `{"type":"SET_PAUSED","paused":true}`)
	err = eng.Dispatch(mustDecode(t, `{"type":"CREATE_CALL","auto":true,"task":{"id":"T-CLOSED-REJECT","standId":"STAND_1A","standLabel":"Стоянка 1A","aircraftType":"Airbus A320","categoryCode":"B1","priority":"URGENT"}}`))
	if err == nil || err.Error() != "stand_closed" {
		t.Fatalf("create on closed stand = %v, want stand_closed", err)
	}
	if !eng.State().IsPaused {
		t.Fatalf("rejected call must not unpause the simulation")
	}
}

func TestRunScenarioUnpausesSimulation(t *testing.T) {
	golden := loadGolden(t)
	eng, err := engine.Restore(golden.Snapshot)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	dispatchJSON(t, eng, `{"type":"SET_PAUSED","paused":true}`)
	dispatchJSON(t, eng, `{"type":"RUN_SCENARIO","scenarioId":"standard"}`)
	if eng.State().IsPaused {
		t.Fatalf("RUN_SCENARIO must unpause the simulation")
	}

	dispatchJSON(t, eng, `{"type":"SET_PAUSED","paused":true}`)
	dispatchJSON(t, eng, `{"type":"RUN_SCENARIO","scenarioId":"stop"}`)
	if !eng.State().IsPaused {
		t.Fatalf("RUN_SCENARIO stop must keep the pause")
	}
}

func mustDecode(t *testing.T, raw string) engine.Command {
	t.Helper()
	cmd, err := engine.DecodeCommand([]byte(raw))
	if err != nil {
		t.Fatalf("decode %s: %v", raw, err)
	}
	return cmd
}
