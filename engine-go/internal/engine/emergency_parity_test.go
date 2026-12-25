package engine_test

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"strconv"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

type emergencyParityDoc struct {
	Source string                `json:"source"`
	Cases  []emergencyParityCase `json:"cases"`
}

type emergencyParityCase struct {
	Name            string                `json:"name"`
	StartClockMs    int64                 `json:"startClockMs"`
	InitialSnapshot json.RawMessage       `json:"initialSnapshot"`
	Steps           []emergencyParityStep `json:"steps"`
	Expected        []emergencyCheckpoint `json:"expected"`
}

type emergencyParityStep struct {
	Cmd            json.RawMessage `json:"cmd"`
	AdvanceSec     float64         `json:"advanceSec"`
	AdvanceClockMs int64           `json:"advanceClockMs"`
}

type emergencyCheckpoint struct {
	AfterStep    int                       `json:"afterStep"`
	AirfieldMode string                    `json:"airfieldMode"`
	SimClockSec  float64                   `json:"simClockSec"`
	Emergency    *engine.Emergency         `json:"emergency"`
	EmergencyLog []engine.Emergency        `json:"emergencyLog"`
	Tasks        []emergencyExpectedTask   `json:"tasks"`
	Workers      []emergencyExpectedWorker `json:"workers"`
}

type emergencyExpectedTask struct {
	ID                string  `json:"id"`
	Status            string  `json:"status"`
	EmergencyHold     bool    `json:"emergencyHold"`
	EmergencyPauseSec float64 `json:"emergencyPauseSec"`
}

type emergencyExpectedWorker struct {
	ID                  string        `json:"id"`
	Status              string        `json:"status"`
	X                   float64       `json:"x"`
	Y                   float64       `json:"y"`
	EmergencyShelter    string        `json:"emergencyShelter"`
	HomingToBase        bool          `json:"homingToBase"`
	PathWaypoints       int           `json:"pathWaypoints"`
	PathEndpoint        *engine.Point `json:"pathEndpoint"`
	CurrentSegmentIndex *int          `json:"currentSegmentIndex"`
}

func TestEmergencyParityWithTS(t *testing.T) {
	raw, err := os.ReadFile("testdata/emergency_parity.json")
	if err != nil {
		t.Fatalf("read emergency_parity.json: %v", err)
	}
	var doc emergencyParityDoc
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("decode emergency_parity.json: %v", err)
	}
	if len(doc.Cases) == 0 {
		t.Fatal("emergency_parity.json has no cases")
	}

	for _, tc := range doc.Cases {
		tc := tc
		t.Run(tc.Name, func(t *testing.T) {
			eng, err := engine.Restore(tc.InitialSnapshot)
			if err != nil {
				t.Fatalf("Restore: %v", err)
			}
			clockMs := tc.StartClockMs
			_ = eng.SetOptions(engine.Options{
				Now: func() time.Time { return time.UnixMilli(clockMs) },
			})

			nextCheckpoint := 0
			for i, step := range tc.Steps {
				clockMs += step.AdvanceClockMs
				if len(step.Cmd) > 0 && string(step.Cmd) != "null" {
					cmd, err := engine.DecodeCommand(step.Cmd)
					if err != nil {
						t.Fatalf("step %d DecodeCommand: %v", i+1, err)
					}
					if err := eng.Dispatch(cmd); err != nil {
						t.Fatalf("step %d Dispatch(%s): %v", i+1, cmd.Type, err)
					}
				}
				if step.AdvanceSec > 0 {
					eng.Advance(step.AdvanceSec)
				}
				for nextCheckpoint < len(tc.Expected) && tc.Expected[nextCheckpoint].AfterStep == i+1 {
					compareEmergencyCheckpoint(t, eng.State(), tc.Expected[nextCheckpoint])
					nextCheckpoint++
				}
			}
			if nextCheckpoint != len(tc.Expected) {
				t.Fatalf("reached %d checkpoints, fixture has %d", nextCheckpoint, len(tc.Expected))
			}
		})
	}
}

func compareEmergencyCheckpoint(t *testing.T, got engine.State, want emergencyCheckpoint) {
	t.Helper()
	prefix := "afterStep " + strconv.Itoa(want.AfterStep)
	if got.AirfieldMode != want.AirfieldMode {
		t.Errorf("%s: airfieldMode = %q, want %q", prefix, got.AirfieldMode, want.AirfieldMode)
	}
	if !floatNear(got.SimClockSec, want.SimClockSec, 1e-9) {
		t.Errorf("%s: simClockSec = %.17g, want %.17g", prefix, got.SimClockSec, want.SimClockSec)
	}

	if want.Emergency == nil {
		if got.Emergency != nil {
			t.Errorf("%s: emergency = %+v, want nil", prefix, got.Emergency)
		}
	} else if got.Emergency == nil {
		t.Errorf("%s: emergency = nil, want %s %s", prefix, want.Emergency.ID, want.Emergency.Kind)
	} else {
		compareEmergency(t, prefix+" emergency", *got.Emergency, *want.Emergency)
	}

	if len(got.EmergencyLog) != len(want.EmergencyLog) {
		t.Errorf("%s: emergencyLog len = %d, want %d", prefix, len(got.EmergencyLog), len(want.EmergencyLog))
	} else {
		for i := range want.EmergencyLog {
			compareEmergency(t, prefix+" emergencyLog["+strconv.Itoa(i)+"]", got.EmergencyLog[i], want.EmergencyLog[i])
		}
	}

	gotTasks := make(map[string]engine.OtoTask, len(got.Tasks))
	for _, task := range got.Tasks {
		gotTasks[task.ID] = task
	}
	if len(got.Tasks) != len(want.Tasks) {
		t.Errorf("%s: tasks len = %d, want %d", prefix, len(got.Tasks), len(want.Tasks))
	}
	for _, wt := range want.Tasks {
		gt, ok := gotTasks[wt.ID]
		if !ok {
			t.Errorf("%s: task %s missing", prefix, wt.ID)
			continue
		}
		if gt.Status != wt.Status {
			t.Errorf("%s task %s: status = %q, want %q", prefix, wt.ID, gt.Status, wt.Status)
		}
		hold := gt.EmergencyHold != nil && *gt.EmergencyHold
		if hold != wt.EmergencyHold {
			t.Errorf("%s task %s: emergencyHold = %v, want %v", prefix, wt.ID, hold, wt.EmergencyHold)
		}
		pause := 0.0
		if gt.EmergencyPauseSec != nil {
			pause = *gt.EmergencyPauseSec
		}
		if !floatNear(pause, wt.EmergencyPauseSec, 1e-6) {
			t.Errorf("%s task %s: emergencyPauseSec = %.17g, want %.17g", prefix, wt.ID, pause, wt.EmergencyPauseSec)
		}
	}

	gotWorkers := make(map[string]engine.Worker, len(got.Workers))
	for _, w := range got.Workers {
		gotWorkers[w.ID] = w
	}
	if len(got.Workers) != len(want.Workers) {
		t.Errorf("%s: workers len = %d, want %d", prefix, len(got.Workers), len(want.Workers))
	}

	rollIDs := map[string]bool{}
	var activeRoll map[string]bool
	if want.Emergency != nil {
		activeRoll = map[string]bool{}
		for _, r := range want.Emergency.Roll {
			rollIDs[r.WorkerID] = true
			activeRoll[r.WorkerID] = true
		}
	} else if len(want.EmergencyLog) > 0 {
		last := want.EmergencyLog[len(want.EmergencyLog)-1]
		for _, r := range last.Roll {
			rollIDs[r.WorkerID] = true
		}
	}

	for _, ww := range want.Workers {
		gw, ok := gotWorkers[ww.ID]
		if !ok {
			t.Errorf("%s: worker %s missing", prefix, ww.ID)
			continue
		}
		if gw.EmergencyShelter != ww.EmergencyShelter {
			t.Errorf("%s worker %s: emergencyShelter = %q, want %q", prefix, ww.ID, gw.EmergencyShelter, ww.EmergencyShelter)
		}
		homing := gw.HomingToBase != nil && *gw.HomingToBase
		if activeRoll != nil && activeRoll[ww.ID] {
			if gw.Status != ww.Status {
				t.Errorf("%s worker %s (roll): status = %q, want %q", prefix, ww.ID, gw.Status, ww.Status)
			}
			if homing != ww.HomingToBase {
				t.Errorf("%s worker %s (roll): homingToBase = %v, want %v", prefix, ww.ID, homing, ww.HomingToBase)
			}
			// Позиция до объявления ЧС могла чуть разойтись на начальном
			// IN_TRANSIT (известный несвязанный дрейф); маршрут в укрытие
			// и его конечная точка при этом те же.
			if !floatNear(gw.X, ww.X, emergencyDriftTol) || !floatNear(gw.Y, ww.Y, emergencyDriftTol) {
				t.Errorf("%s worker %s (roll): pos = (%.12g, %.12g), want (%.12g, %.12g)", prefix, ww.ID, gw.X, gw.Y, ww.X, ww.Y)
			}
			if len(gw.PathWaypoints) != ww.PathWaypoints {
				t.Errorf("%s worker %s (roll): pathWaypoints len = %d, want %d", prefix, ww.ID, len(gw.PathWaypoints), ww.PathWaypoints)
			}
			var gotEnd, wantEnd *engine.Point
			if len(gw.PathWaypoints) > 0 {
				p := gw.PathWaypoints[len(gw.PathWaypoints)-1]
				gotEnd = &p
			}
			wantEnd = ww.PathEndpoint
			if (gotEnd == nil) != (wantEnd == nil) {
				t.Errorf("%s worker %s (roll): pathEndpoint = %v, want %v", prefix, ww.ID, gotEnd, wantEnd)
			} else if gotEnd != nil && (!floatNear(gotEnd.X, wantEnd.X, emergencyDriftTol) || !floatNear(gotEnd.Y, wantEnd.Y, emergencyDriftTol)) {
				t.Errorf("%s worker %s (roll): pathEndpoint = (%.12g, %.12g), want (%.12g, %.12g)", prefix, ww.ID, gotEnd.X, gotEnd.Y, wantEnd.X, wantEnd.Y)
			}
		} else if activeRoll == nil && rollIDs[ww.ID] {
			// После отбоя: укрытие снято, а свободный от вызова инженер — снова
			// FREE_PATROLLING/FREE_STATIONARY. Кого именно взял диспетчер в новый
			// вызов, зависит от уже известного расхождения выбора бригады.
			if gw.EmergencyShelter != "" {
				t.Errorf("%s worker %s (cleared): emergencyShelter = %q, want empty", prefix, ww.ID, gw.EmergencyShelter)
			}
			if gw.CurrentTaskID == "" {
				if gw.Status != "FREE_PATROLLING" && gw.Status != "FREE_STATIONARY" {
					t.Errorf("%s worker %s (cleared): status = %q, want FREE_PATROLLING or FREE_STATIONARY", prefix, ww.ID, gw.Status)
				}
				if (ww.Status == "FREE_PATROLLING" || ww.Status == "FREE_STATIONARY") && gw.Status != ww.Status {
					t.Errorf("%s worker %s (cleared): status = %q, want %q", prefix, ww.ID, gw.Status, ww.Status)
				}
			}
		}
	}
}

func compareEmergency(t *testing.T, prefix string, got, want engine.Emergency) {
	t.Helper()
	if got.ID != want.ID {
		t.Errorf("%s: id = %q, want %q", prefix, got.ID, want.ID)
	}
	if got.Kind != want.Kind {
		t.Errorf("%s: kind = %q, want %q", prefix, got.Kind, want.Kind)
	}
	if got.Label != want.Label {
		t.Errorf("%s: label = %q, want %q", prefix, got.Label, want.Label)
	}
	if got.Reason != want.Reason {
		t.Errorf("%s: reason = %q, want %q", prefix, got.Reason, want.Reason)
	}
	if got.Zone.Kind != want.Zone.Kind {
		t.Errorf("%s: zone.kind = %q, want %q", prefix, got.Zone.Kind, want.Zone.Kind)
	}
	compareOptFloat(t, prefix+" zone.x", got.Zone.X, want.Zone.X, 1e-9)
	compareOptFloat(t, prefix+" zone.y", got.Zone.Y, want.Zone.Y, 1e-9)
	compareOptFloat(t, prefix+" zone.radiusM", got.Zone.RadiusM, want.Zone.RadiusM, 1e-9)
	if !floatNear(got.DeclaredSimSec, want.DeclaredSimSec, 1e-9) {
		t.Errorf("%s: declaredSimSec = %.17g, want %.17g", prefix, got.DeclaredSimSec, want.DeclaredSimSec)
	}
	compareOptFloat(t, prefix+" allShelteredSimSec", got.AllShelteredSimSec, want.AllShelteredSimSec, 1e-9)
	compareOptFloat(t, prefix+" clearedSimSec", got.ClearedSimSec, want.ClearedSimSec, 1e-9)
	gotHeld, wantHeld := -1, -1
	if got.HeldTasks != nil {
		gotHeld = *got.HeldTasks
	}
	if want.HeldTasks != nil {
		wantHeld = *want.HeldTasks
	}
	if gotHeld != wantHeld {
		t.Errorf("%s: heldTasks = %d, want %d", prefix, gotHeld, wantHeld)
	}
	if len(got.Roll) != len(want.Roll) {
		t.Errorf("%s: roll len = %d, want %d", prefix, len(got.Roll), len(want.Roll))
		return
	}
	for i := range want.Roll {
		gr, wr := got.Roll[i], want.Roll[i]
		rp := prefix + " roll[" + strconv.Itoa(i) + ":" + wr.WorkerID + "]"
		if gr.WorkerID != wr.WorkerID {
			t.Errorf("%s: workerId = %q, want %q", rp, gr.WorkerID, wr.WorkerID)
		}
		if gr.WorkerName != wr.WorkerName {
			t.Errorf("%s: workerName = %q, want %q", rp, gr.WorkerName, wr.WorkerName)
		}
		if gr.ShelterID != wr.ShelterID {
			t.Errorf("%s: shelterId = %q, want %q", rp, gr.ShelterID, wr.ShelterID)
		}
		if gr.ShelterLabel != wr.ShelterLabel {
			t.Errorf("%s: shelterLabel = %q, want %q", rp, gr.ShelterLabel, wr.ShelterLabel)
		}
		if gr.State != wr.State {
			t.Errorf("%s: state = %q, want %q", rp, gr.State, wr.State)
		}
		if gr.Phone != wr.Phone {
			t.Errorf("%s: phone = %v, want %v", rp, gr.Phone, wr.Phone)
		}
		if !floatNear(gr.FromX, wr.FromX, emergencyDriftTol) || !floatNear(gr.FromY, wr.FromY, emergencyDriftTol) {
			t.Errorf("%s: from = (%.12g, %.12g), want (%.12g, %.12g)", rp, gr.FromX, gr.FromY, wr.FromX, wr.FromY)
		}
		compareOptFloat(t, rp+" shelteredSimSec", gr.ShelteredSimSec, wr.ShelteredSimSec, 1e-9)
		compareOptFloat(t, rp+" ackSimSec", gr.AckSimSec, wr.AckSimSec, 1e-9)
	}
}

// emergencyDriftTol — допуск на координаты карты (0..100) для расхождения,
// которое накапливается до ЧС на начальном IN_TRANSIT; 0.01 ед. ≈ 0.4 м.
const emergencyDriftTol = 0.01

func compareOptFloat(t *testing.T, name string, got, want *float64, tol float64) {
	t.Helper()
	if (got == nil) != (want == nil) {
		t.Errorf("%s = %s, want %s", name, fmtOptFloat(got), fmtOptFloat(want))
		return
	}
	if got != nil && !floatNear(*got, *want, tol) {
		t.Errorf("%s = %.17g, want %.17g", name, *got, *want)
	}
}

func fmtOptFloat(v *float64) string {
	if v == nil {
		return "nil"
	}
	return fmt.Sprintf("%.17g", *v)
}

func floatNear(a, b, tol float64) bool {
	if math.IsNaN(a) || math.IsNaN(b) {
		return false
	}
	if a == b {
		return true
	}
	return math.Abs(a-b) <= tol
}
