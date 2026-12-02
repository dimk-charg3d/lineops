package httpapi

import (
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

func floatPtr(v float64) *float64 { return &v }

func intPtr(v int) *int { return &v }

// TestV1EmergencyViewUsesHumanLabelAndPhone is the projection used by
// POST /api/v1/emergency, /emergency/clear and the report: Node returns the
// preset label and the stored phone flag, not the enum kind or a socket state.
func TestV1EmergencyViewUsesHumanLabelAndPhone(t *testing.T) {
	e := &engine.Emergency{
		ID: "ЧС-1", Kind: "AIR", Label: "Воздушная опасность",
		Zone: engine.EmergencyZone{Kind: "ALL"}, DeclaredSimSec: 0,
		HeldTasks: intPtr(2),
		Roll: []engine.EmergencyRollEntry{{
			WorkerID: "w-b1-01", WorkerName: "Иван", ShelterLabel: "DUTY_MAIN",
			State: "EN_ROUTE", Phone: true,
		}},
	}
	view, ok := v1EmergencyView(e, v1NewClock(engine.State{}, 1_700_000_000_000)).(map[string]any)
	if !ok {
		t.Fatal("emergency view is not an object")
	}
	if view["label"] != "Воздушная опасность" {
		t.Fatalf("label = %v, want the human preset label", view["label"])
	}
	people, ok := view["people"].([]map[string]any)
	if !ok || len(people) != 1 {
		t.Fatalf("people = %#v, want one person", view["people"])
	}
	if people[0]["phone"] != true {
		t.Fatalf("phone = %v, want the stored boolean", people[0]["phone"])
	}
}

// TestV1AlertQueuedAogHasNullEta mirrors the Node alert route: a queued AOG
// call without a crew is always an SLA_NO_CREW alert and etaLeftMin is null.
func TestV1AlertQueuedAogHasNullEta(t *testing.T) {
	st := engine.State{
		SimClockSec: 60,
		Regulation:  engine.Regulation{SlaWarnMin: 5, SlaMinutes: 15},
		Tasks: []engine.OtoTask{{
			ID: "T-AOG", Status: "QUEUED", Priority: "AOG",
			StandLabel: "Стоянка МС-01", CreatedAtSimSec: floatPtr(0), SlaLimitMinutes: 15,
		}},
	}
	risks := v1SlaRisks(st)
	if len(risks) != 1 {
		t.Fatalf("risks = %d, want the queued AOG call", len(risks))
	}
	if risks[0].EtaLeft != nil {
		t.Fatalf("etaLeft = %v, want nil for a queued call", *risks[0].EtaLeft)
	}

	d := &deps{Deps: Deps{Now: func() time.Time { return time.UnixMilli(1_700_000_000_000) }}}
	views := d.v1AlertViews(st)
	if len(views) != 1 {
		t.Fatalf("alerts = %d, want one SLA_NO_CREW", len(views))
	}
	if views[0]["kind"] != "SLA_NO_CREW" || views[0]["severity"] != "amber" {
		t.Fatalf("alert = %v, want amber SLA_NO_CREW", views[0])
	}
	if views[0]["etaLeftMin"] != nil {
		t.Fatalf("etaLeftMin = %v, want nil", views[0]["etaLeftMin"])
	}
}

// TestV1ShiftAnomaliesFreeQualification mirrors buildShiftAnomalies(): a
// patrolling worker counts as free, a worker returning to base does not. The
// difference is the Node condition, not a suppression of the anomaly kind.
func TestV1ShiftAnomaliesFreeQualification(t *testing.T) {
	created := 0.0
	st := engine.State{
		SimClockSec: 60,
		Regulation: engine.Regulation{
			SlaMinutes: 15, SlaWarnMin: 5, AnomalyQueueMin: 1,
			AnomalyReplySec: 60, AnomalyRouteStallSec: 30, AnomalyGpsLostSec: 30,
		},
		Tasks: []engine.OtoTask{{
			ID: "T-QUEUED", StandID: "MS-02", StandLabel: "Стоянка МС-02",
			CategoryCode: "B1", Status: "QUEUED", Priority: "URGENT",
			CreatedAtSimSec: &created, SlaLimitMinutes: 15,
		}},
		Workers: []engine.Worker{{
			ID: "w-b1-01", Name: "Иван", CategoryCode: "B1", Status: "FREE_PATROLLING",
		}},
	}
	d := &deps{Deps: Deps{Now: func() time.Time { return time.UnixMilli(1_700_000_000_000) }}}
	if got := d.v1ShiftAnomalies("free-room", st); len(got) != 0 {
		t.Fatalf("anomalies = %#v, want none while a qualified worker patrols free", got)
	}

	// The same state with the worker on the way to base has no free crew.
	st.Workers[0].Status = "RETURNING_TO_BASE"
	got := d.v1ShiftAnomalies("busy-room", st)
	if len(got) != 1 || got[0].Kind != "NO_FREE_QUALIFIED" {
		t.Fatalf("anomalies = %#v, want one NO_FREE_QUALIFIED", got)
	}
}

// TestV1SummarizeShiftPeopleDesks locks the report shape: ever-seen desk logins
// and the unique engineer count come from meta, as in shiftSummary.mjs.
func TestV1SummarizeShiftPeopleDesks(t *testing.T) {
	summary := v1SummarizeShift(engine.State{SimClockSec: 60}, v1ShiftMeta{
		CreatedAt: 0, ClosedAt: 60_000,
		Desks: []string{"desk1"}, Engineers: 2,
	})
	people, ok := summary["people"].(map[string]any)
	if !ok {
		t.Fatalf("people = %#v, want an object", summary["people"])
	}
	desks, ok := people["desks"].([]string)
	if !ok || len(desks) != 1 || desks[0] != "desk1" {
		t.Fatalf("people.desks = %#v, want [desk1]", people["desks"])
	}
	if people["engineers"] != 2 {
		t.Fatalf("people.engineers = %v, want 2", people["engineers"])
	}
}
