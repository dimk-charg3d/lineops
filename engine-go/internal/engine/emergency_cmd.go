package engine

// ЧС (emergency) commands ported from src/engine/ShiftEngine.ts:1349-1552.
// Declaring holds every call whose stand or crew is inside the zone and puts
// people from the zone on the roll; clearing releases the held calls and sends
// the people from the roll back to their bases. The shelter routing itself is
// still simplified — the roll keeps the worker's base as the shelter — but the
// observable state matches Node: labels, phone flags, held call status and the
// working status of the released crews.

import (
	"fmt"
	"math"
	"strings"
)

// emergencyPresetLabels mirrors EMERGENCY_PRESETS from src/services/emergency.ts.
var emergencyPresetLabels = map[string]string{
	"AIR":   "Воздушная опасность",
	"FIRE":  "Пожар или разлив топлива",
	"BOMB":  "Подозрительный предмет",
	"STORM": "Гроза, шквал",
}

// emergencyWaitReason is ShiftEngine.emergencyWaitReason().
func emergencyWaitReason(label string) string {
	return "ЧС: " + label + ". Вызов на паузе до отбоя, норматив не идёт."
}

// pointInZone is inEmergencyZone() from src/services/emergency.ts.
func (e *Engine) pointInZone(x, y float64, z EmergencyZone) bool {
	switch z.Kind {
	case "ALL":
		return true
	case "CIRCLE":
		if z.X == nil || z.Y == nil || z.RadiusM == nil {
			return false
		}
		dM := math.Hypot(x-*z.X, y-*z.Y) / 100.0 * e.mapSpanM()
		return dM <= *z.RadiusM
	case "NORTH":
		return y < 50
	case "SOUTH":
		return y >= 50
	default:
		return strings.EqualFold(z.Kind, "ALL")
	}
}

// standInEmergency is ShiftEngine.standInEmergency().
func (e *Engine) standInEmergency(standID string, z EmergencyZone) bool {
	stand, ok := e.findStand(standID)
	if !ok {
		return false
	}
	return e.pointInZone(stand.X, stand.Y, z)
}

// holdTaskForEmergency is ShiftEngine.holdTaskForEmergency(): the crew is
// removed, the work done so far is kept and the notifications are cancelled.
func (e *Engine) holdTaskForEmergency(t *OtoTask, label, why string) []string {
	s := &e.snapshot.State
	crewIDs := make([]string, 0, len(t.Crew))
	crew := make(map[string]bool, len(t.Crew))
	for _, m := range t.Crew {
		crewIDs = append(crewIDs, m.WorkerID)
		crew[m.WorkerID] = true
	}
	zero := 0.0
	t.Status = "QUEUED"
	t.Crew = []TaskCrewMember{}
	t.ArrivedCount = 0
	t.ElapsedTransitSec = &zero
	t.ReservedWorkerID = ""
	t.PartPlan = nil
	hold := true
	t.EmergencyHold = &hold
	t.WaitingReason = why
	for i := range s.Notifications {
		n := &s.Notifications[i]
		if n.TaskID != t.ID || !crew[n.WorkerID] || (n.Status != "SENT" && n.Status != "ACCEPTED") {
			continue
		}
		n.Status = "CANCELLED"
		if n.RespondedAtSimSec == nil {
			nowSim := s.SimClockSec
			n.RespondedAtSimSec = &nowSim
		}
		n.CloseReason = "ЧС: " + label
	}
	e.partsReleaseCourierOf(t.ID)
	return crewIDs
}

func (e *Engine) declareEmergency(kind string, zone EmergencyZone, reason string) error {
	s := &e.snapshot.State
	if s.Emergency != nil {
		return CommandError("emergency_active")
	}
	label, ok := emergencyPresetLabels[kind]
	if !ok {
		return CommandError("bad_emergency")
	}
	why := emergencyWaitReason(label)
	e.emergencySeq++

	workerByID := make(map[string]*Worker, len(s.Workers))
	for i := range s.Workers {
		workerByID[s.Workers[i].ID] = &s.Workers[i]
	}
	freed := make(map[string]bool)
	held := 0
	for i := range s.Tasks {
		t := &s.Tasks[i]
		if t.CancelledAtSimSec != nil || t.Status == "COMPLETED" {
			continue
		}
		if t.Status == "QUEUED" {
			if e.standInEmergency(t.StandID, zone) {
				hold := true
				t.EmergencyHold = &hold
				t.WaitingReason = why
				held++
			}
			continue
		}
		crewInZone := false
		for _, m := range t.Crew {
			if w := workerByID[m.WorkerID]; w != nil && e.isWorkerInZone(*w, zone) {
				crewInZone = true
				break
			}
		}
		if !e.standInEmergency(t.StandID, zone) && !crewInZone {
			continue
		}
		for _, id := range e.holdTaskForEmergency(t, label, why) {
			freed[id] = true
		}
		held++
	}

	manual := make(map[string]bool, len(s.ManualAckWorkerIds))
	for _, id := range s.ManualAckWorkerIds {
		manual[id] = true
	}
	roll := make([]EmergencyRollEntry, 0)
	for i := range s.Workers {
		w := &s.Workers[i]
		if w.OffShift != nil && *w.OffShift {
			continue
		}
		if !e.isWorkerInZone(*w, zone) {
			continue
		}
		shelterID := w.BaseID
		if shelterID == "" {
			shelterID = "DUTY_MAIN"
		}
		w.EmergencyShelter = shelterID
		phone := manual[w.ID] || (w.ExternalAck != nil && *w.ExternalAck)
		roll = append(roll, EmergencyRollEntry{
			WorkerID:     w.ID,
			WorkerName:   w.Name,
			ShelterID:    shelterID,
			ShelterLabel: shelterID,
			State:        "EN_ROUTE",
			Phone:        phone,
			FromX:        w.X,
			FromY:        w.Y,
		})
		if freed[w.ID] {
			// The crew was taken off its call; the worker heads for the shelter
			// (the Go simulation keeps them at their base for the roll).
			f := false
			w.CurrentTaskID = ""
			w.AwaitingAck = &f
			w.BoardingSecRemaining = nil
			w.PathWaypoints = nil
			w.PathSpeedPctPerSimSec = nil
			w.CurrentSegmentIndex = nil
			w.Status = "FREE_STATIONARY"
		}
	}

	heldTasks := held
	s.Emergency = &Emergency{
		ID:             fmt.Sprintf("ЧС-%d", e.emergencySeq),
		Kind:           kind,
		Label:          label,
		Zone:           zone,
		Reason:         reason,
		DeclaredSimSec: s.SimClockSec,
		Roll:           roll,
		HeldTasks:      &heldTasks,
	}
	e.updateEmergencyRoll()
	e.touch()
	return nil
}

func (e *Engine) clearEmergency() error {
	s := &e.snapshot.State
	if s.Emergency == nil {
		return CommandError("no_emergency")
	}
	e0 := *s.Emergency
	nowSim := s.SimClockSec
	label := e0.Label
	resumed := 0
	for i := range s.Tasks {
		t := &s.Tasks[i]
		if t.EmergencyHold == nil || !*t.EmergencyHold {
			continue
		}
		resumed++
		anchor := e0.DeclaredSimSec
		if t.CreatedAtSimSec != nil && *t.CreatedAtSimSec > anchor {
			anchor = *t.CreatedAtSimSec
		}
		pause := math.Max(0, nowSim-anchor)
		t.EmergencyHold = nil
		t.WaitingReason = ""
		pauseSec := pause
		if t.EmergencyPauseSec != nil {
			pauseSec += *t.EmergencyPauseSec
		}
		t.EmergencyPauseSec = &pauseSec
		t.EmergencyPauses = append(t.EmergencyPauses, EmergencyPause{
			FromSimSec: nowSim - pause, ToSimSec: nowSim, Label: label,
		})
		if t.CreatedAtSimSec != nil {
			original := *t.CreatedAtSimSec
			shifted := original + pause
			t.CreatedAtSimSec = &shifted
			if t.ReportedAtSimSec == nil {
				t.ReportedAtSimSec = &original
			}
		}
	}

	inRoll := make(map[string]bool, len(e0.Roll))
	for _, r := range e0.Roll {
		inRoll[r.WorkerID] = true
	}
	for i := range s.Workers {
		w := &s.Workers[i]
		w.EmergencyShelter = ""
		if !inRoll[w.ID] || w.CurrentTaskID != "" {
			continue
		}
		w.Status = "FREE_PATROLLING"
		w.PathWaypoints = nil
		w.PathSpeedPctPerSimSec = nil
		w.CurrentSegmentIndex = nil
	}

	cleared := e0
	cleared.ClearedSimSec = &nowSim
	held := emergencyDerefInt(cleared.HeldTasks)
	if resumed > held {
		held = resumed
	}
	cleared.HeldTasks = &held
	s.EmergencyLog = append(s.EmergencyLog, cleared)
	s.Emergency = nil
	e.touch()
	return nil
}

func emergencyDerefInt(v *int) int {
	if v == nil {
		return 0
	}
	return *v
}
