package engine_test

import (
	"testing"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

// TickState is the lightweight per-tick copy: it keeps live workers/tasks for
// the feed, SLA audit and compact tick, but skips the ever-growing archived and
// all-historical task lists (only HTTP snapshots need them).
func TestTickStateOmitsHistory(t *testing.T) {
	snap := `{"v":1,"state":{
		"simClockSec":100,"simSpeed":1,"isPaused":false,
		"workers":[{"id":"w1","name":"Иван","x":1,"y":2}],
		"tasks":[{"id":"T1","status":"QUEUED","standId":"MS-01"}],
		"archivedTasks":[{"id":"A1","status":"COMPLETED"}],
		"allHistoricalTasks":[{"id":"H1","status":"COMPLETED"}]
	}}`
	eng, err := engine.Restore([]byte(snap))
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	tick, ver := eng.TickState()
	if ver != eng.Version() {
		t.Fatalf("TickState version = %d, want %d", ver, eng.Version())
	}
	if len(tick.Workers) != 1 || len(tick.Tasks) != 1 || tick.SimClockSec != 100 {
		t.Fatalf("TickState lost live data: workers=%d tasks=%d sim=%v", len(tick.Workers), len(tick.Tasks), tick.SimClockSec)
	}
	if len(tick.ArchivedTasks) != 0 || len(tick.AllHistoricalTasks) != 0 {
		t.Fatalf("TickState kept history: archived=%d historical=%d", len(tick.ArchivedTasks), len(tick.AllHistoricalTasks))
	}
	full := eng.State()
	if len(full.ArchivedTasks) != 1 || len(full.AllHistoricalTasks) != 1 {
		t.Fatalf("State dropped history: archived=%d historical=%d", len(full.ArchivedTasks), len(full.AllHistoricalTasks))
	}
}
