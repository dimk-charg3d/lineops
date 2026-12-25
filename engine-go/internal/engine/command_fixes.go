package engine

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"

	"github.com/dimk-charg3d/lineops/engine-go/pkg/core"
)

func (e *Engine) setWeather(mode, source string) {
	s := &e.snapshot.State
	if _, ok := weatherProfiles[mode]; !ok {
		mode = "CLEAR"
	}
	s.WeatherMode = mode
	e.applyEnvironment()
	p := weatherProfiles[s.WeatherMode]
	prefix := ""
	if strings.TrimSpace(source) != "" {
		prefix = "Погода по " + source + ": "
	}
	e.toast(prefix+p.Label+" — "+p.Effect+". Время прибытия новых вызовов пересчитано.", 6000)
	e.touch()
}

func (e *Engine) setRegulationCommand(raw json.RawMessage) error {
	s := &e.snapshot.State
	if len(raw) == 0 || string(raw) == "null" {
		return CommandError("bad_regulation")
	}
	var incoming map[string]any
	if err := json.Unmarshal(raw, &incoming); err != nil || incoming == nil {
		return CommandError("bad_regulation")
	}
	prevRaw, _ := json.Marshal(s.Regulation)
	src := map[string]any{}
	_ = json.Unmarshal(prevRaw, &src)
	for k, v := range incoming {
		src[k] = v
	}
	next := normalizeRegulationMap(src)
	changes := describeRegulationChanges(s.Regulation, next)
	if len(changes) == 0 {
		s.Regulation = next
		return nil
	}
	prev := s.Regulation
	s.Regulation = next
	if prev.WalkKmH != next.WalkKmH || prev.VehicleKmH != next.VehicleKmH {
		e.applyEnvironment()
	}
	if next.DispatchMode == "AUTO" {
		for i := range s.Tasks {
			t := &s.Tasks[i]
			if t.AwaitingApproval != nil && *t.AwaitingApproval {
				t.AwaitingApproval = nil
				t.WaitingReason = ""
			}
		}
		var awaiting []string
		for i := range s.Tasks {
			if s.Tasks[i].Status == "AWAITING_CLOSE" {
				awaiting = append(awaiting, s.Tasks[i].ID)
			}
		}
		for _, id := range awaiting {
			_ = e.approveCompletion(id, "автомат", "")
		}
	}
	e.toast("Регламент изменён. "+strings.Join(changes, "; ")+".", 6000)
	e.touch()
	e.drainQueue()
	return nil
}

func (e *Engine) finishWork(taskID string) error {
	s := &e.snapshot.State
	t := e.findTask(taskID)
	if t == nil {
		return CommandError("unknown_task")
	}
	if t.Status != "WORKING" && t.Status != "AWAITING_CLOSE" {
		return CommandError("not_in_work")
	}
	if e.needsCloseApproval() {
		now := s.SimClockSec
		t.Status = "AWAITING_CLOSE"
		t.AwaitingCloseAtSimSec = &now
		target := t.TargetWorkSec
		if target <= 0 {
			target = 40
		}
		t.ElapsedWorkSec = target
		if t.Mcc != nil && t.Mcc.Phase != "DECIDED" {
			t.Mcc.Phase = "DECIDED"
			t.Mcc.Decision = "RECTIFY"
			t.Mcc.DecidedBy = "engineer"
			t.Mcc.DecidedAtSimSec = &now
		}
		if t.Mcc != nil && t.PartPlan != nil && !t.PartPlan.Delivered {
			t.PartPlan.Delivered = true
		}
		e.toast("Бригада доложила об окончании работ по вызову "+taskID+". Ожидается подтверждение закрытия диспетчером.", 4000)
		e.touch()
		return nil
	}
	return e.approveCompletion(taskID, "engineer", "")
}

func (e *Engine) approveCompletion(taskID, by, note string) error {
	t := e.findTask(taskID)
	if t == nil {
		return CommandError("unknown_task")
	}
	if t.Status != "AWAITING_CLOSE" && t.Status != "WORKING" {
		return CommandError("not_awaiting_close")
	}
	if strings.TrimSpace(by) == "" {
		by = "диспетчер"
	}
	e.completeTask(taskID, by, note)
	e.touch()
	return nil
}

func (e *Engine) adjustTaskTimer(taskID string, deltaSec, setRemainingSec *float64) error {
	s := &e.snapshot.State
	t := e.findTask(taskID)
	if t == nil {
		return CommandError("unknown_task")
	}
	if t.Status == "COMPLETED" {
		return CommandError("unknown_task")
	}
	if setRemainingSec != nil {
		target := t.TargetWorkSec
		if target <= 0 {
			target = 120
		}
		t.ElapsedWorkSec = math.Max(0, target-*setRemainingSec)
		if *setRemainingSec <= 0 {
			t.ElapsedWorkSec = target
			return e.finishWork(taskID)
		}
	} else if deltaSec != nil {
		t.ElapsedWorkSec = math.Max(0, t.ElapsedWorkSec+*deltaSec)
	}
	label := t.DefectLabel
	if label == "" {
		label = t.ID
	}
	e.toast("Таймер заявки "+label+" изменён.", 3000)
	_ = s
	e.touch()
	return nil
}

func (e *Engine) configureShift(b1, b2, catA, vehicles float64, couriers *float64) error {
	s := &e.snapshot.State
	vals := []float64{b1, b2, catA, vehicles}
	for _, v := range vals {
		if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 || v > 200 {
			return CommandError("bad_shift")
		}
	}
	if couriers != nil && (math.IsNaN(*couriers) || math.IsInf(*couriers, 0) || *couriers < 0 || *couriers > 20) {
		return CommandError("bad_shift")
	}
	courierCount := e.courierCount()
	if couriers != nil {
		courierCount = int(*couriers)
	}
	s.ShiftCounts = ShiftCounts{B1: b1, B2: b2, CatA: catA, Vehicles: vehicles}
	if raw, err := json.Marshal(courierCount); err == nil {
		s.ShiftCounts.Couriers = raw
	}
	s.Workers = e.spawnShift()
	for i := range s.Tasks {
		t := &s.Tasks[i]
		if t.Status == "COMPLETED" {
			continue
		}
		t.Status = "QUEUED"
		t.Crew = []TaskCrewMember{}
		t.ArrivedCount = 0
		zero := 0.0
		t.ElapsedTransitSec = &zero
		t.ElapsedWorkSec = 0
		zeroPaid := 0.0
		t.PaidSec = &zeroPaid
		zeroNight := 0.0
		t.NightPaidSec = &zeroNight
		t.PartPlan = nil
	}
	s.Couriers = e.spawnCouriersForAirfield()
	e.touch()
	e.drainQueue()
	s.RoiMetrics = RoiMetrics{}
	e.restartClock()
	e.toast(fmt.Sprintf("Смена пересчитана! %d инженеров, %d авто и %d шаттла ЗИП распределены по базам.",
		int(b1+b2+catA), int(vehicles), len(s.Couriers)), 4000)
	return nil
}

func (e *Engine) setVehiclePark(parkings []struct {
	ID       string             `json:"id"`
	Capacity *float64           `json:"capacity"`
	Kinds    map[string]float64 `json:"kinds"`
}) {
	s := &e.snapshot.State
	if len(parkings) == 0 {
		return
	}
	type shape struct {
		capacity *float64
		kinds    map[string]float64
	}
	byID := make(map[string]shape, len(parkings))
	for _, p := range parkings {
		byID[p.ID] = shape{capacity: p.Capacity, kinds: p.Kinds}
	}
	for i := range s.VehiclePool {
		p := &s.VehiclePool[i]
		want, ok := byID[p.ID]
		if !ok {
			continue
		}
		borrowed := math.Max(0, p.Capacity-p.Available)
		capacity := p.Capacity
		if want.capacity != nil {
			capacity = math.Max(borrowed, math.Min(200, math.Round(*want.capacity)))
		}
		kindsCapacity := map[string]float64{}
		for k, v := range p.KindsCapacity {
			kindsCapacity[k] = v
		}
		kinds := map[string]float64{}
		for k, v := range p.Kinds {
			kinds[k] = v
		}
		for kind, raw := range want.kinds {
			used := math.Max(0, kindsCapacity[kind]-kinds[kind])
			capVal := math.Max(used, math.Min(100, math.Round(raw)))
			kindsCapacity[kind] = capVal
			kinds[kind] = capVal - used
		}
		p.Capacity = capacity
		p.Available = capacity - borrowed
		p.Kinds = kinds
		p.KindsCapacity = kindsCapacity
	}
	e.snapshot.VehiclePool = cloneSlice(s.VehiclePool)
	e.toast("Парк смены обновлён: свободные машины и спецтехника пересчитаны по автопаркам.", 5000)
	e.touch()
}

func canMoveWorker(w *Worker) bool {
	if w.CurrentTaskID != "" || w.EmergencyShelter != "" {
		return false
	}
	if w.Status == "FREE_STATIONARY" || w.Status == "FREE_PATROLLING" {
		return true
	}
	return w.Status == "RETURNING_TO_BASE" && w.BorrowedVehicleFrom == ""
}

func (e *Engine) moveWorker(workerID string, x, y float64) {
	w := e.findWorker(workerID)
	if w == nil || w.CurrentTaskID != "" || !canMoveWorker(w) {
		return
	}
	px := math.Max(0, math.Min(100, x))
	py := math.Max(0, math.Min(100, y))
	placed := *w
	placed.X, placed.Y = px, py
	homeID := placed.BaseID
	if placed.DutyStandID != nil && *placed.DutyStandID != "" {
		homeID = *placed.DutyStandID
	}
	path := e.buildReturnWaypoints(placed, homeID)
	atHome := len(path) < 2
	if !atHome {
		last := path[len(path)-1]
		atHome = math.Hypot(last.X-px, last.Y-py) < 0.3
	}
	patrolPref := placed.IsPatrolPreference != nil && *placed.IsPatrolPreference
	if atHome {
		*w = placed
		if patrolPref {
			w.Status = "FREE_PATROLLING"
		} else {
			w.Status = "FREE_STATIONARY"
		}
		w.HomingToBase = nil
		w.PathWaypoints = nil
		w.PathSpeedPctPerSimSec = nil
		w.CurrentSegmentIndex = nil
	} else {
		*w = placed
		w.Status = "FREE_PATROLLING"
		t := true
		w.HomingToBase = &t
		w.PathWaypoints = startFromHere(px, py, path)
		w.PathSpeedPctPerSimSec = nil
		zero := 0
		w.CurrentSegmentIndex = &zero
	}
	home := "базу"
	if placed.DutyStandID != nil && *placed.DutyStandID != "" {
		if st, ok := e.findStand(*placed.DutyStandID); ok {
			home = "пост у стоянки " + st.Label
		}
	} else if fac, ok := e.findFacility(placed.BaseID); ok {
		if fac.Label != "" {
			home = fac.Label
		} else {
			home = fac.ID
		}
	}
	if atHome {
		e.toast(placed.Name+" на месте.", 3000)
	} else {
		e.toast(placed.Name+" перемещён и идёт на "+home+". По пути может получить вызов.", 3000)
	}
	e.touch()
	e.drainQueue()
}

// --- SVO road sections and closures ---------------------------------------

type svoRoadSection struct {
	Edges          []string
	Points         []Point
	NearStandLabel string
	IsTunnel       bool
}

func svoRoadSectionAt(p Point, maxOffMeters float64) *svoRoadSection {
	type edgeGeo struct {
		from, to       string
		ax, ay, bx, by float64
		len2           float64
		tunnel         bool
	}
	nodes := map[string]core.Point{}
	for _, n := range core.SVO.Data.Nodes {
		nodes[n.ID] = core.Point{X: n.X, Y: n.Y}
	}
	for _, f := range core.SVO.Data.Facilities {
		nodes[f.ID] = core.Point{X: f.X, Y: f.Y}
	}
	geos := make([]edgeGeo, 0)
	for _, e := range core.SVO.Data.Edges {
		a, aok := nodes[e.From]
		b, bok := nodes[e.To]
		if !aok || !bok {
			continue
		}
		ax, ay := a.X*40, a.Y*28
		bx, by := b.X*40, b.Y*28
		geos = append(geos, edgeGeo{
			from: e.From, to: e.To, ax: ax, ay: ay, bx: bx, by: by,
			len2: (bx-ax)*(bx-ax) + (by-ay)*(by-ay), tunnel: e.Type == "TUNNEL",
		})
	}
	isSpur := func(a, b string) bool {
		return strings.HasPrefix(a, "STAND_") || strings.HasPrefix(b, "STAND_")
	}
	px, py := p.X*40, p.Y*28
	best := -1
	bestOff := math.Inf(1)
	for i, g := range geos {
		if isSpur(g.from, g.to) {
			continue
		}
		t := 0.0
		if g.len2 > 0 {
			t = math.Max(0, math.Min(1, ((px-g.ax)*(g.bx-g.ax)+(py-g.ay)*(g.by-g.ay))/g.len2))
		}
		off := math.Hypot(px-(g.ax+t*(g.bx-g.ax)), py-(g.ay+t*(g.by-g.ay)))
		if best < 0 || off < bestOff {
			best, bestOff = i, off
		}
	}
	if best < 0 || bestOff > maxOffMeters {
		return nil
	}
	neighbours := map[string][]string{}
	for _, g := range geos {
		if isSpur(g.from, g.to) {
			continue
		}
		has := false
		for _, n := range neighbours[g.from] {
			if n == g.to {
				has = true
				break
			}
		}
		if !has {
			neighbours[g.from] = append(neighbours[g.from], g.to)
		}
		has = false
		for _, n := range neighbours[g.to] {
			if n == g.from {
				has = true
				break
			}
		}
		if !has {
			neighbours[g.to] = append(neighbours[g.to], g.from)
		}
	}
	seen := map[string]bool{svoEdgeKey(geos[best].from, geos[best].to): true}
	edges := []string{svoEdgeKey(geos[best].from, geos[best].to)}
	chain := []string{geos[best].from, geos[best].to}
	grow := func(from, prev string, prepend bool) {
		cur, last := from, prev
		for {
			all := neighbours[cur]
			next := make([]string, 0, 2)
			for _, n := range all {
				if n != last {
					next = append(next, n)
				}
			}
			if len(all) != 2 || len(next) != 1 || seen[svoEdgeKey(cur, next[0])] {
				return
			}
			key := svoEdgeKey(cur, next[0])
			seen[key] = true
			edges = append(edges, key)
			if prepend {
				chain = append([]string{next[0]}, chain...)
			} else {
				chain = append(chain, next[0])
			}
			last, cur = cur, next[0]
		}
	}
	grow(geos[best].to, geos[best].from, false)
	grow(geos[best].from, geos[best].to, true)
	points := make([]Point, 0, len(chain))
	for _, id := range chain {
		if c, ok := nodes[id]; ok {
			points = append(points, Point{X: c.X, Y: c.Y})
		}
	}
	mid := p
	if len(points) > 0 {
		mid = points[len(points)/2]
	}
	nearLabel := ""
	nearest := math.Inf(1)
	for _, st := range BuiltinStands("SVO") {
		if d := math.Hypot((st.X-mid.X)*40, (st.Y-mid.Y)*28); d < nearest {
			nearest, nearLabel = d, st.Label
		}
	}
	isTunnel := false
	for i := 0; i+1 < len(chain); i++ {
		key := svoEdgeKey(chain[i], chain[i+1])
		for _, g := range geos {
			if g.tunnel && svoEdgeKey(g.from, g.to) == key {
				isTunnel = true
				break
			}
		}
	}
	return &svoRoadSection{Edges: edges, Points: points, NearStandLabel: nearLabel, IsTunnel: isTunnel}
}

func (e *Engine) appendClosure(kind string, targets []string, label, reason string, durationMin *float64, forWhom, source string, sourceDetail json.RawMessage) bool {
	s := &e.snapshot.State
	if len(targets) == 0 {
		return false
	}
	who := forWhom
	if kind == "STAND" || who == "" {
		who = "ALL"
	}
	held := map[string]bool{}
	for _, existing := range s.Closures {
		if existing.Kind != kind {
			continue
		}
		existingFor := existing.For
		if existingFor == "" {
			existingFor = "ALL"
		}
		if existingFor != "ALL" && existingFor != who {
			continue
		}
		for _, target := range existing.Targets {
			held[target] = true
		}
	}
	kept := make([]string, 0, len(targets))
	for _, target := range targets {
		if !held[target] {
			kept = append(kept, target)
		}
	}
	if len(kept) == 0 {
		return false
	}
	e.closureSeq++
	var until *float64
	if durationMin != nil && *durationMin > 0 {
		u := s.SimClockSec + *durationMin*60
		until = &u
	}
	closure := Closure{
		ID: fmt.Sprintf("CL-%d", e.closureSeq), Kind: kind, Targets: kept,
		Label: label, Reason: reason, FromSimSec: s.SimClockSec, UntilSimSec: until,
		Source: source,
	}
	if who != "ALL" {
		closure.For = who
	}
	if len(sourceDetail) > 0 && string(sourceDetail) != "null" {
		closure.SourceDetail = append(json.RawMessage(nil), sourceDetail...)
	}
	s.Closures = append(s.Closures, closure)
	e.reconcileClosureQueue()
	whom := ""
	if closure.For == "VEHICLE" {
		whom = " для транспорта"
	} else if closure.For == "WALK" {
		whom = " для пеших"
	}
	e.toast("Закрыто"+whom+": "+closure.Label+" ("+closure.Reason+").", 7000)
	e.touch()
	return true
}

func (e *Engine) closeOnRoute(taskID string) error {
	s := &e.snapshot.State
	t := e.findTask(taskID)
	if t == nil {
		return CommandError("unknown_task")
	}
	var worker *Worker
	for _, m := range t.Crew {
		w := e.findWorker(m.WorkerID)
		if w != nil && w.Status == "IN_TRANSIT" && len(w.PathWaypoints) > 0 {
			worker = w
			break
		}
	}
	if worker == nil || len(worker.PathWaypoints) == 0 || s.AirfieldMode != "SVO" {
		return nil
	}
	from := 0
	if worker.CurrentSegmentIndex != nil {
		from = *worker.CurrentSegmentIndex
	}
	if from < 0 {
		from = 0
	}
	if from > len(worker.PathWaypoints) {
		from = len(worker.PathWaypoints)
	}
	left := worker.PathWaypoints[from:]
	for i := len(left) / 2; i+1 < len(left); i++ {
		mid := Point{X: (left[i].X + left[i+1].X) / 2, Y: (left[i].Y + left[i+1].Y) / 2}
		section := svoRoadSectionAt(mid, 20)
		if section == nil {
			continue
		}
		dur := 30.0
		if section.IsTunnel {
			forWhom := "WALK"
			e.appendClosure("ROAD", section.Edges, "Поезд МТК", "Технический сбой поезда", &dur, forWhom, "", nil)
		} else {
			label := "Участок дороги"
			if section.NearStandLabel != "" {
				label = "Участок у стоянки " + section.NearStandLabel
			}
			e.appendClosure("ROAD", section.Edges, label, "Посторонний предмет (FOD)", &dur, "", "", nil)
		}
		return nil
	}
	return nil
}
