package engine

// ЧС (emergency) commands ported from src/engine/ShiftEngine.ts:1258-1505.
// Declaring holds every call whose stand or crew is inside the zone and sends
// people from the zone to the nearest reachable shelter; clearing releases the
// held calls and sends the people from the roll back to their bases.

import (
	"fmt"
	"math"
	"sort"
	"strings"
)

const (
	emergencyMetersPerX = 40.0
	emergencyMetersPerY = 28.0
	svoRunwayMidY       = 47.37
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

// metersBetween is metersBetween() from src/services/emergency.ts.
func metersBetween(a, b Point) float64 {
	return math.Hypot((a.X-b.X)*emergencyMetersPerX, (a.Y-b.Y)*emergencyMetersPerY)
}

// emergencyPathMeters is pathMeters() from src/services/emergency.ts.
func emergencyPathMeters(pts []Point) float64 {
	m := 0.0
	for i := 1; i < len(pts); i++ {
		m += metersBetween(pts[i-1], pts[i])
	}
	return m
}

// inEmergencyZone is inEmergencyZone() from src/services/emergency.ts.
func inEmergencyZone(zone EmergencyZone, p Point, midY float64) bool {
	switch zone.Kind {
	case "ALL":
		return true
	case "CIRCLE":
		if zone.X == nil || zone.Y == nil || zone.RadiusM == nil {
			return false
		}
		return metersBetween(p, Point{X: *zone.X, Y: *zone.Y}) <= *zone.RadiusM
	case "NORTH":
		return p.Y < midY
	case "SOUTH":
		return p.Y >= midY
	default:
		return strings.EqualFold(zone.Kind, "ALL")
	}
}

// emergencyZoneOf is ShiftEngine.emergencyZoneOf().
func (e *Engine) emergencyZoneOf(zone EmergencyZone) EmergencyZone {
	if e.snapshot.State.AirfieldMode == "CUSTOM" && (zone.Kind == "NORTH" || zone.Kind == "SOUTH") {
		return EmergencyZone{Kind: "ALL"}
	}
	return zone
}

// pointInZone is ShiftEngine.inEmergency()/inEmergencyZone().
func (e *Engine) pointInZone(x, y float64, z EmergencyZone) bool {
	return inEmergencyZone(z, Point{X: x, Y: y}, svoRunwayMidY)
}

// standInEmergency is ShiftEngine.standInEmergency().
func (e *Engine) standInEmergency(standID string, z EmergencyZone) bool {
	stand, ok := e.findStand(standID)
	if !ok {
		return false
	}
	return e.pointInZone(stand.X, stand.Y, z)
}

// sheltersFor is sheltersFor() from src/services/emergency.ts.
func emergencySheltersFor(zone EmergencyZone, facilities []AirportElement, midY float64) []AirportElement {
	if zone.Kind != "CIRCLE" {
		return facilities
	}
	outside := make([]AirportElement, 0, len(facilities))
	for _, f := range facilities {
		if !inEmergencyZone(zone, Point{X: f.X, Y: f.Y}, midY) {
			outside = append(outside, f)
		}
	}
	if len(outside) > 0 {
		return outside
	}
	return facilities
}

func workerGPSLive(w Worker) bool {
	return w.GPS != nil && w.GPS.Live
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

// shelterRoute is ShiftEngine.shelterRoute(): a borrowed vehicle goes back to
// its parking (which also serves as shelter); everyone else picks the shortest
// road route among the three nearest shelters.
func (e *Engine) shelterRoute(w Worker, shelters []AirportElement) ([]Point, AirportElement) {
	if w.BorrowedVehicleFrom != "" {
		path := e.buildReturnWaypoints(w, w.BaseID)
		facilities := e.activeFacilities()
		var park *AirportElement
		for i := range facilities {
			if facilities[i].ID == w.BorrowedVehicleFrom {
				park = &facilities[i]
				break
			}
		}
		end := Point{X: w.X, Y: w.Y}
		if len(path) > 0 {
			end = path[len(path)-1]
		}
		if park != nil {
			return path, *park
		}
		if len(shelters) > 0 {
			best := shelters[0]
			bestD := metersBetween(Point{X: best.X, Y: best.Y}, end)
			for _, f := range shelters[1:] {
				if d := metersBetween(Point{X: f.X, Y: f.Y}, end); d < bestD {
					best, bestD = f, d
				}
			}
			return path, best
		}
		return path, AirportElement{}
	}

	here := Point{X: w.X, Y: w.Y}
	near := append([]AirportElement(nil), shelters...)
	sort.SliceStable(near, func(i, j int) bool {
		return metersBetween(Point{X: near[i].X, Y: near[i].Y}, here) <
			metersBetween(Point{X: near[j].X, Y: near[j].Y}, here)
	})
	if len(near) > 3 {
		near = near[:3]
	}

	var bestPath []Point
	var bestShelter AirportElement
	bestM := 0.0
	found := false
	for _, f := range near {
		ww := w
		ww.BorrowedVehicleFrom = ""
		path := e.buildReturnWaypoints(ww, f.ID)
		straight := metersBetween(Point{X: f.X, Y: f.Y}, here)
		if len(path) < 2 && straight > 30 {
			continue
		}
		m := 0.0
		if len(path) >= 2 {
			m = emergencyPathMeters(path)
		}
		if !found || m < bestM {
			found = true
			bestPath, bestShelter, bestM = path, f, m
		}
	}
	if found {
		return bestPath, bestShelter
	}
	if len(near) > 0 {
		return nil, near[0]
	}
	if len(shelters) > 0 {
		return nil, shelters[0]
	}
	return nil, AirportElement{}
}

func (e *Engine) declareEmergency(kind string, zoneIn EmergencyZone, reason string) error {
	s := &e.snapshot.State
	if s.Emergency != nil {
		return CommandError("emergency_active")
	}
	label, ok := emergencyPresetLabels[kind]
	if !ok {
		return CommandError("bad_emergency")
	}
	zone := e.emergencyZoneOf(zoneIn)
	reason = strings.TrimSpace(reason)
	if rs := []rune(reason); len(rs) > 200 {
		reason = string(rs[:200])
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
	shelters := emergencySheltersFor(zone, e.activeFacilities(), svoRunwayMidY)
	now := s.SimClockSec
	roll := make([]EmergencyRollEntry, 0)
	for i := range s.Workers {
		w := &s.Workers[i]
		wasOnTask := freed[w.ID]
		if wasOnTask {
			w.CurrentTaskID = ""
			f := false
			w.AwaitingAck = &f
			w.BoardingSecRemaining = nil
		}
		offShift := w.OffShift != nil && *w.OffShift
		if offShift || !e.isWorkerInZone(*w, zone) {
			if !wasOnTask {
				continue
			}
			w.Status = "FREE_STATIONARY"
			w.PathWaypoints = nil
			w.PathSpeedPctPerSimSec = nil
			w.CurrentSegmentIndex = nil
			continue
		}

		path, shelter := e.shelterRoute(*w, shelters)
		phone := manual[w.ID] || (w.ExternalAck != nil && *w.ExternalAck)
		arrived := len(path) < 2
		state := "EN_ROUTE"
		var shelteredSimSec *float64
		if arrived && !phone {
			state = "SHELTERED"
			t := now
			shelteredSimSec = &t
		}
		labelShelter := shelter.Code
		if labelShelter == "" {
			labelShelter = shelter.Label
		}
		roll = append(roll, EmergencyRollEntry{
			WorkerID:        w.ID,
			WorkerName:      w.Name,
			ShelterID:       shelter.ID,
			ShelterLabel:    labelShelter,
			State:           state,
			Phone:           phone,
			ShelteredSimSec: shelteredSimSec,
			FromX:           w.X,
			FromY:           w.Y,
		})

		w.EmergencyShelter = labelShelter
		w.HomingToBase = nil
		if arrived {
			w.Status = "FREE_STATIONARY"
			w.PathWaypoints = nil
		} else {
			w.Status = "RETURNING_TO_BASE"
			w.PathWaypoints = path
		}
		w.PathSpeedPctPerSimSec = nil
		zero := 0
		w.CurrentSegmentIndex = &zero
	}

	heldTasks := held
	s.Emergency = &Emergency{
		ID:             fmt.Sprintf("ЧС-%d", e.emergencySeq),
		Kind:           kind,
		Label:          label,
		Zone:           zone,
		Reason:         reason,
		DeclaredSimSec: now,
		Roll:           roll,
		HeldTasks:      &heldTasks,
	}
	e.updateEmergencyRoll()
	e.drainQueue()
	e.touch()
	return nil
}

// updateEmergencyRoll is ShiftEngine.updateEmergencyRoll(): people who reached
// a shelter are marked SHELTERED, phone holders only by their own ack or live
// GPS near the shelter, and a live GPS signal leaving a shelter puts them back
// EN_ROUTE.
func (e *Engine) updateEmergencyRoll() {
	s := &e.snapshot.State
	em := s.Emergency
	if em == nil {
		return
	}
	byID := make(map[string]*Worker, len(s.Workers))
	for i := range s.Workers {
		byID[s.Workers[i].ID] = &s.Workers[i]
	}
	facilities := e.activeFacilities()
	findFacility := func(id string) *AirportElement {
		for i := range facilities {
			if facilities[i].ID == id {
				return &facilities[i]
			}
		}
		return nil
	}

	changed := false
	for i := range em.Roll {
		r := &em.Roll[i]
		w := byID[r.WorkerID]
		if w == nil {
			continue
		}
		live := workerGPSLive(*w)
		pos := Point{X: w.X, Y: w.Y}
		if r.State == "SHELTERED" {
			if !live {
				continue
			}
			f := findFacility(r.ShelterID)
			if f == nil || metersBetween(pos, Point{X: f.X, Y: f.Y}) <= 300 {
				continue
			}
			changed = true
			r.State = "EN_ROUTE"
			r.ShelteredSimSec = nil
			continue
		}
		arrived := w.Status != "RETURNING_TO_BASE" && len(w.PathWaypoints) == 0
		if !arrived || (r.Phone && !live) {
			continue
		}
		if live {
			if shelter := findFacility(r.ShelterID); shelter != nil && metersBetween(pos, Point{X: shelter.X, Y: shelter.Y}) > 300 {
				continue
			}
		}
		changed = true
		r.State = "SHELTERED"
		now := s.SimClockSec
		r.ShelteredSimSec = &now
	}

	all := len(em.Roll) > 0
	for _, r := range em.Roll {
		if r.State != "SHELTERED" {
			all = false
			break
		}
	}
	if !changed && (em.AllShelteredSimSec != nil || !all) {
		return
	}
	if all && em.AllShelteredSimSec == nil {
		now := s.SimClockSec
		em.AllShelteredSimSec = &now
	}
	if changed {
		e.touch()
	}
}

// emergencyAck is ShiftEngine.emergencyAck(): a phone ack marks the roll entry
// and, when sheltered, puts a non-GPS worker at the end of their route.
func (e *Engine) emergencyAck(workerID string, sheltered bool) error {
	s := &e.snapshot.State
	if s.Emergency == nil {
		return CommandError("no_emergency")
	}
	idx := -1
	for i := range s.Emergency.Roll {
		if s.Emergency.Roll[i].WorkerID == workerID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return CommandError("not_in_roll")
	}
	now := s.SimClockSec
	r := &s.Emergency.Roll[idx]
	if r.AckSimSec == nil {
		t := now
		r.AckSimSec = &t
	}
	if sheltered && r.State != "SHELTERED" {
		r.State = "SHELTERED"
		t := now
		r.ShelteredSimSec = &t
	}
	if sheltered {
		for i := range s.Workers {
			w := &s.Workers[i]
			if w.ID != workerID || workerGPSLive(*w) || w.Status != "RETURNING_TO_BASE" {
				continue
			}
			end := Point{X: w.X, Y: w.Y}
			if len(w.PathWaypoints) > 0 {
				end = w.PathWaypoints[len(w.PathWaypoints)-1]
			}
			w.X, w.Y = end.X, end.Y
			w.Status = "FREE_STATIONARY"
			w.PathWaypoints = nil
			w.CurrentSegmentIndex = nil
		}
	}
	before := s.Emergency.AllShelteredSimSec
	all := len(s.Emergency.Roll) > 0
	for _, entry := range s.Emergency.Roll {
		if entry.State != "SHELTERED" {
			all = false
			break
		}
	}
	if all && before == nil {
		t := now
		s.Emergency.AllShelteredSimSec = &t
	}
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
		if !inRoll[w.ID] {
			continue
		}
		w.EmergencyShelter = ""
		if w.CurrentTaskID != "" {
			continue
		}
		homeID := w.BaseID
		if w.DutyStandID != nil && *w.DutyStandID != "" {
			homeID = *w.DutyStandID
		}
		home := e.buildReturnWaypoints(*w, homeID)
		if len(home) >= 2 {
			w.Status = "FREE_PATROLLING"
			t := true
			w.HomingToBase = &t
			w.PathWaypoints = startFromHere(w.X, w.Y, home)
			w.PathSpeedPctPerSimSec = nil
			zero := 0
			w.CurrentSegmentIndex = &zero
		} else {
			if w.IsPatrolPreference != nil && *w.IsPatrolPreference {
				w.Status = "FREE_PATROLLING"
			} else {
				w.Status = "FREE_STATIONARY"
			}
			w.PathWaypoints = nil
			w.CurrentSegmentIndex = nil
		}
	}

	cleared := e0
	cleared.ClearedSimSec = &nowSim
	held := emergencyDerefInt(cleared.HeldTasks)
	if resumed > held {
		held = resumed
	}
	cleared.HeldTasks = &held
	s.EmergencyLog = append(s.EmergencyLog, cleared)
	if len(s.EmergencyLog) > 20 {
		s.EmergencyLog = s.EmergencyLog[len(s.EmergencyLog)-20:]
	}
	s.Emergency = nil
	e.drainQueue()
	e.touch()
	return nil
}

func emergencyDerefInt(v *int) int {
	if v == nil {
		return 0
	}
	return *v
}
