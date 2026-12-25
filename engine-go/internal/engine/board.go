package engine

import (
	"fmt"
	"math"
	"sort"

	"github.com/dimk-charg3d/lineops/engine-go/pkg/core"
)

func r1(v float64) float64 { return math.Round(v*10) / 10 }

func ptrFloat(v float64) *float64 { return &v }

func partAtStand(t *OtoTask) bool {
	p := t.PartPlan
	if (t.Part != nil || t.Tool != nil) && p == nil {
		return false
	}
	if p == nil || p.Mode == "NONE" {
		return true
	}
	if p.Mode == "VIA_STORE" {
		for _, m := range t.Crew {
			if m.WorkerID == p.CarrierWorkerID {
				return true
			}
		}
		return false
	}
	return p.Delivered
}

func repairStarted(t *OtoTask, inspectPct float64) bool {
	if t.Mcc != nil && t.Mcc.Phase != "DECIDED" {
		return false
	}
	target := t.TargetWorkSec
	if target <= 0 {
		target = 120
	}
	inspectSec := (target * inspectPct) / 100
	if t.Mcc != nil {
		inspectSec = t.Mcc.InspectSec
	}
	return t.ElapsedWorkSec > inspectSec
}

func workProgress(t *OtoTask) float64 {
	target := t.TargetWorkSec
	if target <= 0 {
		target = 120
	}
	return math.Min(1, t.ElapsedWorkSec/target)
}

func workStageLabel(t *OtoTask, inspectPct float64) string {
	if t.Status == "QUEUED" {
		return "в очереди"
	}
	if t.Status == "DISPATCHED" {
		if len(t.Crew) > 0 && t.ArrivedCount >= len(t.Crew) {
			return "у борта"
		}
		return "в пути"
	}
	if t.Mcc != nil && t.Mcc.Phase == "INSPECTING" {
		return "осмотр"
	}
	if t.Mcc != nil && t.Mcc.Phase != "DECIDED" {
		return "ждёт решения MCC"
	}
	if !partAtStand(t) {
		return "ждёт деталь"
	}
	pct := math.Round(workProgress(t) * 100)
	if repairStarted(t, inspectPct) {
		return fmt.Sprintf("ремонт начат, %.0f%%", pct)
	}
	return "осмотр"
}

func callStage(t *OtoTask, arrived bool, inspectPct float64, waitingAck bool) string {
	if t.EmergencyHold != nil && *t.EmergencyHold {
		return "пауза ЧС"
	}
	if t.PartHold != nil && *t.PartHold {
		return "ждёт деталь, бригада отпущена"
	}
	if t.AwaitingApproval != nil && *t.AwaitingApproval {
		return "ждёт одобрения бригады"
	}
	if t.Status == "QUEUED" {
		return "ищем бригаду"
	}
	if t.Status == "DISPATCHED" && !arrived {
		if waitingAck {
			return "ждём ответа инженера"
		}
		return "в пути"
	}
	if t.Status == "DISPATCHED" {
		return "у борта, ждут деталь"
	}
	return workStageLabel(t, inspectPct)
}

func (e *Engine) boardEtaToStand(w Worker, stand Stand, reqVehicle string) (TaskCrewMember, bool) {
	s := &e.snapshot.State
	forceVehicle := s.Regulation.ForceVehicle
	drive := w.Vehicle == "APRON_VEHICLE" && w.CarAtMtk == ""
	if forceVehicle {
		drive = true
	}
	vehType := "WALK"
	if w.Vehicle == "APRON_VEHICLE" {
		vehType = "APRON_VEHICLE"
	}
	if forceVehicle {
		vehType = "APRON_VEHICLE"
	}
	if s.AirfieldMode != "SVO" {
		if forceVehicle {
			w.Vehicle = "APRON_VEHICLE"
		}
		return e.estimateCrewMember(w, nil, stand, false)
	}
	ws := s.WeatherSpeeds
	if ws.PedestrianKmH <= 0 {
		ws = weatherSpeedsFor(s.WeatherMode, s.DayPart, s.Regulation)
	}
	walkKmH := ws.PedestrianKmH * walkFactorOf(w, s.Regulation)
	vehKmH := ws.VehicleKmH
	if vehKmH <= 0 {
		vehKmH = 20
	}
	if walkKmH <= 0 {
		walkKmH = 5
	}
	here := core.Point{X: w.X, Y: w.Y}
	trainMin := core.MtkTrainMinutes()
	walkMinutes := func(dist float64, tunnel bool) float64 {
		tun := 0.0
		train := 0.0
		if tunnel {
			tun = math.Min(core.SVO.TunnelEdgeM(), dist)
			train = trainMin
		}
		return (dist-tun)/(walkKmH*1000/60) + train
	}
	legMinutes := func(dist float64, isVeh, tunnel bool) float64 {
		if isVeh {
			return dist/(vehKmH*1000/60) + 0.5
		}
		return walkMinutes(dist, tunnel)
	}
	modeFor := func(isVeh bool) core.Mode {
		if isVeh {
			return core.Drive
		}
		return core.Walk
	}
	type boardPlan struct {
		eta      float64
		dist     float64
		label    string
		parking  string
		waypoint []Point
	}
	toPoints := func(r core.Route) []Point {
		out := make([]Point, 0, len(r.Waypoints))
		for _, p := range r.Waypoints {
			out = append(out, Point{X: p.X, Y: p.Y})
		}
		return out
	}
	var plan *boardPlan
	direct := core.SVO.RouteFromPointMode(here, stand.ID, modeFor(drive))
	if !math.IsInf(direct.DistanceMeters, 0) && !math.IsNaN(direct.DistanceMeters) {
		label := "Пешком"
		if drive {
			label = "Спецавтомобиль"
		}
		plan = &boardPlan{
			eta: legMinutes(direct.DistanceMeters, drive, direct.HasTunnel), dist: direct.DistanceMeters,
			label: label, waypoint: toPoints(direct),
		}
	}
	// Parking option: walk (or drive) to a parking with a free vehicle, then drive to stand.
	hasRequired := reqVehicle != "" && w.BorrowedVehicleFrom != "" && w.BorrowedVehicleKind == reqVehicle
	if !forceVehicle && (!drive || (reqVehicle != "" && !hasRequired)) {
		type parkingDef struct {
			id, label string
			x, y      float64
			available bool
		}
		parkings := make([]parkingDef, 0)
		for _, p := range s.VehiclePool {
			avail := p.Available > 0
			if reqVehicle != "" {
				avail = p.Kinds[reqVehicle] > 0
			}
			parkings = append(parkings, parkingDef{id: p.ID, label: p.Label, x: p.X, y: p.Y, available: avail})
		}
		if len(parkings) == 0 {
			for _, f := range core.SVO.Facilities("PARKING") {
				parkings = append(parkings, parkingDef{id: f.ID, label: f.Code, x: f.X, y: f.Y, available: true})
			}
		}
		var best *boardPlan
		for _, p := range parkings {
			if !p.available {
				continue
			}
			if _, ok := core.SVO.Coord(p.id); !ok {
				continue
			}
			leg1 := core.SVO.RouteFromPointMode(here, p.id, modeFor(drive))
			leg2 := core.SVO.RouteBetweenMode(p.id, stand.ID, core.Drive)
			if math.IsInf(leg1.DistanceMeters, 0) || math.IsInf(leg2.DistanceMeters, 0) {
				continue
			}
			eta := legMinutes(leg1.DistanceMeters, drive, leg1.HasTunnel) + core.VehicleBoardingMin +
				leg2.DistanceMeters/(vehKmH*1000/60) + 0.5
			if best == nil || eta < best.eta {
				wp := toPoints(leg1)
				p2 := toPoints(leg2)
				if len(p2) > 0 {
					wp = append(wp, p2[1:]...)
				}
				best = &boardPlan{eta: eta, dist: leg1.DistanceMeters + leg2.DistanceMeters, label: "На машине через " + p.label, parking: p.id, waypoint: wp}
			}
		}
		if best != nil && (plan == nil || r1(best.eta) < r1(plan.eta)) {
			plan = best
		}
	}
	if plan == nil || math.IsInf(plan.eta, 0) || math.IsNaN(plan.eta) {
		return TaskCrewMember{}, false
	}
	etaMin := math.Max(0.2, math.Round(plan.eta*10)/10)
	if len(plan.waypoint) == 0 {
		plan.waypoint = []Point{{X: w.X, Y: w.Y}, {X: stand.X, Y: stand.Y}}
	}
	return TaskCrewMember{
		WorkerID: w.ID, WorkerName: w.Name, CategoryCode: w.CategoryCode,
		StartLocationText: w.BaseID, DistanceMeters: math.Round(plan.dist),
		Vehicle: vehType, VehicleLabel: plan.label, EtaMinutes: etaMin,
		ViaParkingID: plan.parking, Waypoints: startFromHere(w.X, w.Y, plan.waypoint),
	}, true
}

func (e *Engine) boardCandidates(task *OtoTask, stand Stand, body map[string]bool, emergency map[string]bool) []TaskCrewMember {
	slots := 1
	if task.RequiredCrew != nil {
		slots = 0
		for _, r := range *task.RequiredCrew {
			slots += r.Count
		}
	}
	if slots != 1 {
		return nil
	}
	aircraft := task.AircraftType
	if aircraft == "" {
		aircraft = stand.AircraftType
	}
	out := make([]TaskCrewMember, 0)
	reg := e.snapshot.State.Regulation
	for _, w := range e.snapshot.State.Workers {
		if w.OffShift != nil && *w.OffShift {
			continue
		}
		if w.UnavailableUntilSimSec != nil && *w.UnavailableUntilSimSec > e.snapshot.State.SimClockSec {
			continue
		}
		if emergency[w.ID] {
			continue
		}
		if w.Status != "FREE_STATIONARY" && w.Status != "FREE_PATROLLING" && w.Status != "RETURNING_TO_BASE" {
			continue
		}
		if _, used := body[w.ID]; used {
			continue
		}
		if !workerCanServe(w, task.CategoryCode, aircraft) {
			continue
		}
		_ = reg
		m, ok := e.boardEtaToStand(w, stand, task.RequiredVehicle)
		if !ok || math.IsNaN(m.EtaMinutes) || math.IsInf(m.EtaMinutes, 0) || len(m.Waypoints) == 0 {
			continue
		}
		out = append(out, m)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].EtaMinutes < out[j].EtaMinutes })
	return out
}

// decisionBoard recomputes buildDecisionBoard() from src/services/decisionBoard.ts.
func (e *Engine) decisionBoard() *DecisionBoard {
	s := &e.snapshot.State
	workers := s.Workers
	workerByID := make(map[string]*Worker, len(workers))
	for i := range workers {
		workerByID[workers[i].ID] = &workers[i]
	}
	taskByID := make(map[string]*OtoTask, len(s.Tasks))
	for i := range s.Tasks {
		taskByID[s.Tasks[i].ID] = &s.Tasks[i]
	}
	emergency := map[string]bool{}
	if s.Emergency != nil {
		for _, r := range s.Emergency.Roll {
			emergency[r.WorkerID] = true
		}
	}
	inspectPct := s.Regulation.MccInspectPct
	if inspectPct <= 0 {
		inspectPct = 20
	}
	almostDone := s.Regulation.PreemptAlmostDone
	if almostDone <= 0 {
		almostDone = 0.6
	}
	slaWarnMin := s.Regulation.SlaWarnMin
	rows := make([]BoardRow, 0)
	for ti := range s.Tasks {
		t := &s.Tasks[ti]
		if t.Status == "COMPLETED" || t.Closure != "" {
			continue
		}
		paused := (t.EmergencyHold != nil && *t.EmergencyHold) || (t.PartHold != nil && *t.PartHold)
		arrived := t.Status == "WORKING" || (len(t.Crew) > 0 && t.ArrivedCount >= len(t.Crew))
		queued := t.Status == "QUEUED" || len(t.Crew) == 0
		waitingAck := false
		crewIDs := make(map[string]bool, len(t.Crew))
		for _, m := range t.Crew {
			crewIDs[m.WorkerID] = true
			if w := workerByID[m.WorkerID]; w != nil && w.AwaitingAck != nil && *w.AwaitingAck {
				waitingAck = true
			}
		}
		var slaLeft *float64
		if !arrived && !paused && t.CreatedAtSimSec != nil && t.SlaLimitMinutes != 0 {
			v := t.SlaLimitMinutes - (s.SimClockSec-*t.CreatedAtSimSec)/60.0
			slaLeft = &v
		}
		var etaMin *float64
		if !arrived && !queued {
			progress := 0.0
			if t.TransitProgressPct != nil {
				progress = *t.TransitProgressPct
			}
			v := t.MaxEtaMinutes * (1 - progress/100.0)
			etaMin = &v
		}
		risk := "OK"
		lateMin := 0.0
		if paused {
			risk = "PAUSED"
		} else if arrived {
			risk = "ON_SITE"
		} else if slaLeft == nil {
			risk = "OK"
		} else if etaMin == nil {
			lateMin = math.Max(0, -*slaLeft)
			if *slaLeft <= 0 {
				risk = "LATE"
			} else if t.Priority == "AOG" || *slaLeft <= slaWarnMin {
				risk = "TIGHT"
			}
		} else {
			lateMin = math.Max(0, *etaMin-*slaLeft)
			if lateMin > 0 {
				risk = "LATE"
			} else if *slaLeft-*etaMin < slaWarnMin {
				risk = "TIGHT"
			}
		}
		options := make([]BoardOption, 0, len(t.Crew))
		for _, m := range t.Crew {
			var eta *float64
			if etaMin != nil {
				eta = ptrFloat(r1(*etaMin))
			}
			note := "в пути"
			if arrived {
				note = workStageLabel(t, inspectPct)
			} else if w := workerByID[m.WorkerID]; w != nil && w.AwaitingAck != nil && *w.AwaitingAck {
				note = "ждём ответа"
			}
			options = append(options, BoardOption{
				WorkerID: m.WorkerID, Name: m.WorkerName, Category: m.CategoryCode,
				EtaMin: eta, Kind: "ASSIGNED", Usable: true, Note: note,
			})
		}
		var backup *BoardOption
		stand, hasStand := e.standByID[t.StandID]
		if !arrived && !paused && hasStand {
			free := e.boardCandidates(t, stand, crewIDs, emergency)
			if len(free) > 4 {
				free = free[:4]
			}
			freeFits := false
			for _, c := range free {
				fits := slaLeft == nil || c.EtaMinutes <= *slaLeft
				if fits {
					freeFits = true
				}
				note := "свободен, успевает"
				if !fits {
					sla := 0.0
					if slaLeft != nil {
						sla = *slaLeft
					}
					note = fmt.Sprintf("свободен, не успеет на %.1f мин", r1(c.EtaMinutes-sla))
				}
				options = append(options, BoardOption{
					WorkerID: c.WorkerID, Name: c.WorkerName, Category: c.CategoryCode,
					EtaMin: ptrFloat(r1(c.EtaMinutes)), Kind: "FREE", Usable: true, Note: note,
				})
			}
			if !freeFits && t.Priority != "ROUTINE" {
				aircraft := t.AircraftType
				if aircraft == "" {
					aircraft = stand.AircraftType
				}
				busy := make([]BoardOption, 0)
				for wi := range workers {
					w := &workers[wi]
					if (w.OffShift != nil && *w.OffShift) || crewIDs[w.ID] || w.Status != "WORKING_ON_SITE" || w.CurrentTaskID == "" {
						continue
					}
					low := taskByID[w.CurrentTaskID]
					if low == nil || low.Status != "WORKING" || !workerCanServe(*w, t.CategoryCode, aircraft) {
						continue
					}
					m, ok := e.boardEtaToStand(*w, stand, t.RequiredVehicle)
					if !ok || math.IsNaN(m.EtaMinutes) || math.IsInf(m.EtaMinutes, 0) || len(m.Waypoints) == 0 {
						continue
					}
					stage := workStageLabel(low, inspectPct)
					note := ""
					usable := false
					if low.Priority == "AOG" {
						note = fmt.Sprintf("на AOG %s — не снимают", low.ID)
					} else if len(low.Crew) != 1 {
						note = fmt.Sprintf("в бригаде на %s — бригады не разбивают", low.ID)
					} else if workProgress(low) > almostDone {
						note = fmt.Sprintf("%s на %s — почти закончил, не снимают", stage, low.ID)
					} else if repairStarted(low, inspectPct) {
						note = fmt.Sprintf("%s на %s — снять только решением начальника", stage, low.ID)
						usable = true
					} else {
						note = fmt.Sprintf("%s на %s — можно снять", stage, low.ID)
						usable = true
					}
					busy = append(busy, BoardOption{
						WorkerID: w.ID, Name: w.Name, Category: w.CategoryCode,
						EtaMin: ptrFloat(r1(m.EtaMinutes)), Kind: "BUSY", Usable: usable, Note: note,
					})
				}
				sort.SliceStable(busy, func(i, j int) bool {
					bi, bj := 0, 0
					if busy[i].Usable {
						bi = 1
					}
					if busy[j].Usable {
						bj = 1
					}
					if bi != bj {
						return bi > bj
					}
					ai, aj := math.Inf(1), math.Inf(1)
					if busy[i].EtaMin != nil {
						ai = *busy[i].EtaMin
					}
					if busy[j].EtaMin != nil {
						aj = *busy[j].EtaMin
					}
					return ai < aj
				})
				if len(busy) > 3 {
					busy = busy[:3]
				}
				options = append(options, busy...)
			}
			for i := range options {
				o := &options[i]
				if o.Kind == "ASSIGNED" || !o.Usable {
					continue
				}
				if o.Kind == "BUSY" || slaLeft == nil || (o.EtaMin != nil && *o.EtaMin <= *slaLeft) {
					cp := *o
					backup = &cp
					break
				}
			}
			if backup == nil {
				for i := range options {
					if options[i].Kind == "FREE" {
						cp := options[i]
						backup = &cp
						break
					}
				}
			}
		}
		why := ""
		if t.CascadeProposal != nil {
			why = fmt.Sprintf("Предложено снять %s с %s: нужно решение", t.CascadeProposal.WorkerName, t.CascadeProposal.LowTaskID)
		} else if paused || (t.AwaitingApproval != nil && *t.AwaitingApproval) {
			why = t.WaitingReason
			if why == "" {
				why = callStage(t, arrived, inspectPct, waitingAck)
			}
		} else if arrived {
			why = "Бригада у борта: норматив прибытия выполнен"
		} else if queued {
			why = t.WaitingReason
			if why == "" {
				if backup != nil && backup.EtaMin != nil {
					why = fmt.Sprintf("Ближайший с допуском %s: %s, %v мин", t.CategoryCode, backup.Name, *backup.EtaMin)
				} else {
					why = fmt.Sprintf("Нет свободных с допуском %s", t.CategoryCode)
				}
			}
		} else if risk == "LATE" && backup != nil && backup.EtaMin != nil && etaMin != nil && *backup.EtaMin < *etaMin {
			why = fmt.Sprintf("Не успевает; %s был бы у борта раньше — %v мин", backup.Name, *backup.EtaMin)
		} else if risk == "LATE" {
			why = "Не успевает, и быстрее никто не доедет: предупредите MCC"
		} else {
			why = fmt.Sprintf("Едет ближайший с допуском %s", t.CategoryCode)
		}
		var slaOut, etaOut *float64
		if slaLeft != nil {
			slaOut = ptrFloat(r1(*slaLeft))
		}
		if etaMin != nil {
			etaOut = ptrFloat(r1(*etaMin))
		}
		crewNames := make([]string, len(t.Crew))
		for i, m := range t.Crew {
			crewNames[i] = m.WorkerName
		}
		defect := t.DefectLabel
		if defect == "" {
			defect = t.CategoryLabel
		}
		rows = append(rows, BoardRow{
			TaskID: t.ID, StandID: t.StandID, StandLabel: t.StandLabel, AircraftType: t.AircraftType, DefectLabel: defect,
			Priority: t.Priority, Stage: callStage(t, arrived, inspectPct, waitingAck),
			SlaLeftMin: slaOut, EtaMin: etaOut, Crew: crewNames, Risk: risk, LateMin: r1(lateMin),
			Backup: backup, Why: why, Options: options, Cascade: t.CascadeProposal,
		})
	}
	riskRank := map[string]int{"LATE": 0, "TIGHT": 1, "OK": 2, "ON_SITE": 3, "PAUSED": 4}
	prioRank := map[string]int{"AOG": 0, "URGENT": 1, "ROUTINE": 2}
	sort.SliceStable(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if riskRank[a.Risk] != riskRank[b.Risk] {
			return riskRank[a.Risk] < riskRank[b.Risk]
		}
		if prioRank[a.Priority] != prioRank[b.Priority] {
			return prioRank[a.Priority] < prioRank[b.Priority]
		}
		as, bs := math.Inf(1), math.Inf(1)
		if a.SlaLeftMin != nil {
			as = *a.SlaLeftMin
		}
		if b.SlaLeftMin != nil {
			bs = *b.SlaLeftMin
		}
		if as != bs {
			return as < bs
		}
		return a.TaskID < b.TaskID
	})
	late, tight, pausedCount := 0, 0, 0
	for i := range rows {
		rows[i].Rank = i + 1
		switch rows[i].Risk {
		case "LATE":
			late++
		case "TIGHT":
			tight++
		case "PAUSED":
			pausedCount++
		}
	}
	return &DecisionBoard{AtSimSec: s.SimClockSec, Rows: rows, Late: late, Tight: tight, Paused: pausedCount}
}
