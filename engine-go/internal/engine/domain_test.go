package engine_test

import (
	"testing"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

func TestDomainTypedStateAccess(t *testing.T) {
	golden := loadGolden(t)
	restored, err := engine.Restore(golden.Snapshot)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	st := restored.State()
	if len(st.Workers) == 0 || st.Workers[0].Status == "" {
		t.Fatalf("expected typed workers, got %d", len(st.Workers))
	}
	if len(st.Tasks) == 0 || st.Tasks[0].Crew == nil {
		t.Fatalf("expected typed tasks with non-nil crew, got %d", len(st.Tasks))
	}
	if st.Regulation.SlaMinutes != 15 {
		t.Fatalf("regulation.slaMinutes = %v, want 15", st.Regulation.SlaMinutes)
	}
	if st.DecisionBoard == nil || len(st.DecisionBoard.Rows) == 0 || len(st.DecisionBoard.Rows[0].Options) == 0 {
		t.Fatalf("expected typed decisionBoard rows/options: %+v", st.DecisionBoard)
	}
}
