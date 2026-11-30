package engine_test

import (
	"testing"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

func TestAdvanceClockAndPausedNotifications(t *testing.T) {
	golden := loadGolden(t)
	eng, err := engine.Restore(golden.Snapshot)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	before := eng.State()
	eng.Advance(0.5)
	after := eng.State()

	wantClock := before.SimClockSec + 0.5*before.SimSpeed
	if after.SimClockSec != wantClock {
		t.Fatalf("simClockSec = %v, want %v", after.SimClockSec, wantClock)
	}
	validStatuses := map[string]bool{
		"FREE_STATIONARY": true, "FREE_PATROLLING": true, "BOARDING_VEHICLE": true,
		"IN_TRANSIT": true, "WORKING_ON_SITE": true, "RETURNING_TO_BASE": true,
	}
	for _, w := range after.Workers {
		if !validStatuses[w.Status] {
			t.Fatalf("unexpected worker status %q", w.Status)
		}
	}

	// Pause must freeze simClockSec while still running the engine step cleanly.
	if err := eng.Dispatch(engine.Command{Type: engine.CmdSetPaused, Payload: []byte(`{"paused":true}`)}); err != nil {
		t.Fatalf("pause: %v", err)
	}
	pausedAt := eng.State().SimClockSec
	eng.Advance(1.0)
	if eng.State().SimClockSec != pausedAt {
		t.Fatalf("simClockSec moved while paused: %v -> %v", pausedAt, eng.State().SimClockSec)
	}
}
