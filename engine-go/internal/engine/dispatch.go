package engine

import (
	"math"
	"sort"

	"github.com/dimk-charg3d/lineops/engine-go/pkg/core"
)

type dispatchSlot struct {
	taskIdx  int
	category string
	aircraft string
	stand    Stand
	slaMin   float64
}

type dispatchCandidate struct {
	workerIdx int
	member    TaskCrewMember
}

// drainQueue dispatches eligible QUEUED calls when DispatchMode is AUTO,
// using Regulation.Algorithm (GLOBAL, GREEDY, DIRECT, ZONE, FIFO).
func (e *Engine) drainQueue() {
	s := &e.snapshot.State
	// ЧС: новый вызов в зоне тоже ждёт отбоя (в любом режиме диспетчеризации).
	if s.Emergency != nil {
		why := emergencyWaitReason(s.Emergency.Label)
		for i := range s.Tasks {
			t := &s.Tasks[i]
			if t.Status != "QUEUED" || (t.EmergencyHold != nil && *t.EmergencyHold) {
				continue
			}
			if e.standInEmergency(t.StandID, s.Emergency.Zone) {
				hold := true
				t.EmergencyHold = &hold
				t.WaitingReason = why
			}
		}
	}
	if s.Regulation.DispatchMode != "AUTO" {
		return
	}

	var taskIndices []int
	for i := range s.Tasks {
		t := &s.Tasks[i]
		if t.Status != "QUEUED" {
			continue
		}
		if t.AwaitingApproval != nil && *t.AwaitingApproval {
			continue
		}
		if t.EmergencyHold != nil && *t.EmergencyHold {
			continue
		}
		taskIndices = append(taskIndices, i)
	}
	if len(taskIndices) == 0 {
		return
	}

	alg := s.Regulation.Algorithm
	if alg == "" {
		alg = "GLOBAL"
	}

	priorityRank := func(p string) int {
		switch p {
		case "AOG":
			return 0
		case "URGENT":
			return 1
		default:
			return 2
		}
	}

	sort.SliceStable(taskIndices, func(a, b int) bool {
		ta, tb := &s.Tasks[taskIndices[a]], &s.Tasks[taskIndices[b]]
		if alg != "FIFO" {
			pa, pb := priorityRank(ta.Priority), priorityRank(tb.Priority)
			if pa != pb {
				return pa < pb
			}
		}
		ca, cb := 0.0, 0.0
		if ta.CreatedAtSimSec != nil {
			ca = *ta.CreatedAtSimSec
		}
		if tb.CreatedAtSimSec != nil {
			cb = *tb.CreatedAtSimSec
		}
		if ca != cb {
			return ca < cb
		}
		return ta.ID < tb.ID
	})

	busy := make(map[string]bool)
	for _, t := range s.Tasks {
		if t.Status == "DISPATCHED" || t.Status == "WORKING" || t.Status == "AWAITING_CLOSE" {
			for _, m := range t.Crew {
				busy[m.WorkerID] = true
			}
		}
	}

	var freeWorkers []int
	for i := range s.Workers {
		w := &s.Workers[i]
		if busy[w.ID] {
			continue
		}
		if w.OffShift != nil && *w.OffShift {
			continue
		}
		if w.UnavailableUntilSimSec != nil && *w.UnavailableUntilSimSec > s.SimClockSec {
			continue
		}
		if w.EmergencyShelter != "" {
			continue
		}
		if w.Status != "FREE_STATIONARY" && w.Status != "FREE_PATROLLING" && w.Status != "RETURNING_TO_BASE" {
			continue
		}
		freeWorkers = append(freeWorkers, i)
	}
	if len(freeWorkers) == 0 {
		return
	}

	var slots []dispatchSlot
	for _, ti := range taskIndices {
		t := &s.Tasks[ti]
		stand, ok := e.findStand(t.StandID)
		if !ok {
			continue
		}
		sla := t.SlaLimitMinutes
		if sla <= 0 {
			sla = s.Regulation.SlaMinutes
			if sla <= 0 {
				sla = 15
			}
		}
		if t.QueueAwareSla() && t.CreatedAtSimSec != nil {
			sla -= (s.SimClockSec - *t.CreatedAtSimSec) / 60.0
		}

		needed := requiredSlotsForTask(t)
		for _, cat := range needed {
			slots = append(slots, dispatchSlot{
				taskIdx:  ti,
				category: cat,
				aircraft: t.AircraftType,
				stand:    stand,
				slaMin:   sla,
			})
		}
	}
	if len(slots) == 0 {
		return
	}

	if alg == "GLOBAL" {
		e.dispatchGlobalHungarian(slots, freeWorkers)
		return
	}
	e.dispatchSequential(alg, slots, freeWorkers)
}

func (t *OtoTask) QueueAwareSla() bool {
	return t != nil && t.ElapsedQueueSec != nil && *t.ElapsedQueueSec > 0
}

func requiredSlotsForTask(t *OtoTask) []string {
	have := make(map[string]int)
	for _, m := range t.Crew {
		have[m.CategoryCode]++
	}
	var out []string
	if t.RequiredCrew != nil && len(*t.RequiredCrew) > 0 {
		for _, req := range *t.RequiredCrew {
			rem := req.Count - have[req.CategoryCode]
			if rem < 0 {
				rem = 0
			}
			have[req.CategoryCode] = max(0, have[req.CategoryCode]-req.Count)
			for i := 0; i < rem; i++ {
				out = append(out, req.CategoryCode)
			}
		}
		return out
	}
	if len(t.Crew) == 0 {
		cat := t.CategoryCode
		if cat == "" {
			cat = "B1"
		}
		out = append(out, cat)
	}
	return out
}

func (e *Engine) dispatchGlobalHungarian(slots []dispatchSlot, freeWorkers []int) {
	s := &e.snapshot.State
	rows, cols := len(slots), len(freeWorkers)
	cost := make([]float64, rows*cols)
	members := make([]TaskCrewMember, rows*cols)
	valid := make([]bool, rows*cols)

	for r, sl := range slots {
		t := &s.Tasks[sl.taskIdx]
		for c, wi := range freeWorkers {
			w := &s.Workers[wi]
			if !workerCanServe(*w, sl.category, sl.aircraft) {
				cost[r*cols+c] = core.InfCost
				continue
			}
			cand, ok := e.estimateCrewMember(*w, t, sl.stand, false)
			if !ok || len(cand.Waypoints) == 0 {
				cost[r*cols+c] = core.InfCost
				continue
			}
			members[r*cols+c] = cand
			valid[r*cols+c] = true
			k := withdrawCandidateKey(sl.category, w.CategoryCode, cand.EtaMinutes, sl.slaMin, cand.DistanceMeters, s.Regulation)
			if s.Regulation.FatigueTieBreak {
				cnt := 0
				if w.DispatchedCount != nil {
					cnt = *w.DispatchedCount
				}
				k += float64(cnt) * 0.01
			}
			cost[r*cols+c] = k
		}
	}

	res := core.HungarianMinCostFlat(cost, rows, cols)
	for r, c := range res.Assignment {
		if c < 0 || c >= cols {
			continue
		}
		idx := r*cols + c
		if !valid[idx] {
			continue
		}
		e.commitAutoAssignment(slots[r].taskIdx, freeWorkers[c], members[idx])
	}
}

func (e *Engine) dispatchSequential(alg string, slots []dispatchSlot, freeWorkers []int) {
	s := &e.snapshot.State
	used := make(map[int]bool, len(freeWorkers))

	for _, sl := range slots {
		t := &s.Tasks[sl.taskIdx]
		var zoneBase string
		if alg == "ZONE" {
			zoneBase = e.nearestFacilityID(sl.stand.X, sl.stand.Y)
		}

		bestIdx := -1
		var bestCand dispatchCandidate
		bestScore := math.Inf(1)

		for _, wi := range freeWorkers {
			if used[wi] {
				continue
			}
			w := &s.Workers[wi]
			if !workerCanServe(*w, sl.category, sl.aircraft) {
				continue
			}
			cand, ok := e.estimateCrewMember(*w, t, sl.stand, false)
			if !ok || len(cand.Waypoints) == 0 {
				continue
			}

			var score float64
			switch alg {
			case "FIFO":
				// First eligible in worker order, preferring those who meet SLA.
				if cand.EtaMinutes <= sl.slaMin {
					score = float64(wi)
				} else {
					score = 100000.0 + float64(wi)
				}
			case "DIRECT":
				// Straight-line Euclidean distance, still respecting SLA tier.
				directPct := math.Hypot(w.X-sl.stand.X, w.Y-sl.stand.Y)
				score = directPct
				if cand.EtaMinutes > sl.slaMin {
					score += 10000.0
				}
			case "ZONE":
				score = cand.EtaMinutes
				if zoneBase != "" && w.BaseID != zoneBase {
					score += 1000.0
				}
				if cand.EtaMinutes > sl.slaMin {
					score += 10000.0
				}
			default: // "GREEDY"
				score = withdrawCandidateKey(sl.category, w.CategoryCode, cand.EtaMinutes, sl.slaMin, cand.DistanceMeters, s.Regulation)
			}

			if score < bestScore {
				bestScore = score
				bestIdx = wi
				bestCand = dispatchCandidate{workerIdx: wi, member: cand}
			}
		}

		if bestIdx >= 0 {
			used[bestIdx] = true
			e.commitAutoAssignment(sl.taskIdx, bestCand.workerIdx, bestCand.member)
		}
	}
}

func (e *Engine) nearestFacilityID(x, y float64) string {
	s := &e.snapshot.State
	bestID := ""
	bestD := math.Inf(1)
	for _, el := range s.CustomElements {
		if el.Kind != "DUTY_STATION" && el.Kind != "HANGAR_BASE" && el.Kind != "PARKING" && el.Kind != "HANGAR" {
			continue
		}
		if d := math.Hypot(el.X-x, el.Y-y); d < bestD {
			bestD = d
			bestID = el.ID
		}
	}
	if s.AirfieldMode == "SVO" {
		for _, f := range core.SVO.Data.Facilities {
			if d := math.Hypot(f.X-x, f.Y-y); d < bestD {
				bestD = d
				bestID = f.ID
			}
		}
	}
	return bestID
}

func (e *Engine) commitAutoAssignment(taskIdx, workerIdx int, member TaskCrewMember) {
	s := &e.snapshot.State
	t := &s.Tasks[taskIdx]
	w := &s.Workers[workerIdx]
	now := s.SimClockSec

	w.Status = "IN_TRANSIT"
	w.CurrentTaskID = t.ID
	w.PathWaypoints = startFromHere(w.X, w.Y, member.Waypoints)
	zero := 0
	w.CurrentSegmentIndex = &zero
	awaiting := true
	w.AwaitingAck = &awaiting
	cnt := 1
	if w.DispatchedCount != nil {
		cnt = *w.DispatchedCount + 1
	}
	w.DispatchedCount = &cnt

	t.Crew = append(t.Crew, member)
	t.Status = "DISPATCHED"
	t.WaitingReason = ""
	if member.EtaMinutes > t.MaxEtaMinutes {
		t.MaxEtaMinutes = member.EtaMinutes
	}
	e.addCrewNotification(t, member, now)
}
