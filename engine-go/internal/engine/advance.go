package engine

import (
	"math"
	"strings"
)

// Advance advances simulation time by dtSec real seconds (capped at 30 s) in
// steps no longer than 0.1 s so movement along graph paths never jumps.
func (e *Engine) Advance(dtSec float64) {
	e.mu.Lock()
	defer e.mu.Unlock()

	const maxCatchUpSec = 30.0
	remaining := math.Min(maxCatchUpSec, math.Max(0, dtSec))
	for remaining > 1e-6 {
		dt := math.Min(0.1, remaining)
		e.step(dt)
		remaining -= dt
	}
}

func (e *Engine) step(dtSec float64) {
	s := &e.snapshot.State
	if !s.IsPaused {
		s.SimClockSec += dtSec * s.SimSpeed
		e.syncDayPart()
		e.moveWorkers(dtSec)
		e.moveCouriers(dtSec)
		e.updateTasks(dtSec)
		e.expireClosures()
		e.updateEmergencyRoll()
		e.checkSlaJournal()
		e.touch()
	}
	// Notifications are reconciled even while paused.
	e.notifyAccumSec += dtSec
	if e.notifyAccumSec >= 0.1 {
		e.notifyAccumSec = 0
		e.syncCrewNotifications()
	}
}

func (e *Engine) moveWorkers(dtSec float64) {
	s := &e.snapshot.State
	if s.Regulation.DisableMovement {
		for i := range s.Workers {
			w := &s.Workers[i]
			switch w.Status {
			case "IN_TRANSIT", "BOARDING_VEHICLE":
				dest := Point{X: w.X, Y: w.Y}
				if w.CurrentTaskID != "" {
					if task := e.findTask(w.CurrentTaskID); task != nil {
						if st, ok := e.findStand(task.StandID); ok {
							dest = Point{X: st.X, Y: st.Y}
						}
					}
				} else if len(w.PathWaypoints) > 0 {
					dest = w.PathWaypoints[len(w.PathWaypoints)-1]
				}
				w.X, w.Y = dest.X, dest.Y
				w.Status = "WORKING_ON_SITE"
				w.PathWaypoints = nil
				w.CurrentSegmentIndex = nil
				w.BoardingSecRemaining = nil
				w.AwaitingAck = nil
			case "RETURNING_TO_BASE", "FREE_PATROLLING":
				if fac, ok := e.findFacility(w.BaseID); ok {
					w.X, w.Y = fac.X, fac.Y
				}
				w.Status = "FREE_STATIONARY"
				w.PathWaypoints = nil
				w.CurrentSegmentIndex = nil
			}
		}
		return
	}

	simSpeed := s.SimSpeed
	mapSpanM := e.mapSpanM()

	for i := range s.Workers {
		w := &s.Workers[i]
		if w.MovementPaused != nil && *w.MovementPaused {
			continue
		}
		if e.followGps(w) {
			continue
		}
		if w.AwaitingAck != nil && *w.AwaitingAck && (w.Status == "BOARDING_VEHICLE" || w.Status == "IN_TRANSIT") {
			continue
		}

		if w.Status == "BOARDING_VEHICLE" {
			rem := 30.0
			if w.BoardingSecRemaining != nil {
				rem = *w.BoardingSecRemaining
			}
			rem -= dtSec * simSpeed
			if rem <= 0 {
				w.Status = "IN_TRANSIT"
				w.BoardingSecRemaining = nil
			} else {
				w.BoardingSecRemaining = &rem
			}
			continue
		}

		if w.Status == "IN_TRANSIT" || w.Status == "RETURNING_TO_BASE" {
			finalStatus := "WORKING_ON_SITE"
			if w.Status == "RETURNING_TO_BASE" {
				if w.IsPatrolPreference != nil && *w.IsPatrolPreference {
					finalStatus = "FREE_PATROLLING"
				} else {
					finalStatus = "FREE_STATIONARY"
				}
			}

			finishLeg := func(nx, ny float64) {
				if w.Status == "RETURNING_TO_BASE" && w.BorrowedVehicleFrom != "" {
					e.returnVehicle(w.BorrowedVehicleFrom, w.BorrowedVehicleKind)
					if w.OwnVehicleParked != nil && *w.OwnVehicleParked {
						w.Vehicle = "APRON_VEHICLE"
					} else {
						w.Vehicle = "WALK"
					}
					w.BorrowedVehicleFrom = ""
					w.BorrowedVehicleKind = ""
					w.BorrowedVehicleNo = nil
					w.OwnVehicleParked = nil
				}
				w.X, w.Y = nx, ny
				w.Status = finalStatus
				w.PathWaypoints = nil
				w.CurrentSegmentIndex = nil
			}

			if len(w.PathWaypoints) <= 1 {
				if w.Status == "IN_TRANSIT" && w.CurrentTaskID != "" {
					if task := e.findTask(w.CurrentTaskID); task != nil {
						if st, ok := e.findStand(task.StandID); ok {
							if math.Hypot(w.X-st.X, w.Y-st.Y) >= 2.0 {
								continue
							}
						}
					}
				}
				nx, ny := w.X, w.Y
				if len(w.PathWaypoints) > 0 {
					nx, ny = w.PathWaypoints[0].X, w.PathWaypoints[0].Y
				}
				finishLeg(nx, ny)
				continue
			}

			currIdx := 0
			if w.CurrentSegmentIndex != nil {
				currIdx = *w.CurrentSegmentIndex
			}
			if currIdx >= len(w.PathWaypoints)-1 {
				last := w.PathWaypoints[len(w.PathWaypoints)-1]
				finishLeg(last.X, last.Y)
				continue
			}

			isWalkingToParking := w.Vehicle == "WALK" && w.BorrowedVehicleFrom != ""
			ws := s.WeatherSpeeds
			fallbackKmH := ws.PedestrianKmH * walkFactorOf(*w, s.Regulation)
			if w.Vehicle == "APRON_VEHICLE" {
				fallbackKmH = ws.VehicleKmH
			}
			accel := 1.0
			if w.Vehicle == "APRON_VEHICLE" {
				accel = vehicleKinematicFactor(w.X, w.Y, w.PathWaypoints, currIdx)
			}
			onTrain := s.AirfieldMode != "CUSTOM" && w.PathSpeedPctPerSimSec == nil &&
				isMtkSegment(w.PathWaypoints[currIdx], w.PathWaypoints[currIdx+1])
			pctPerSec := ((fallbackKmH * 1000.0 / 3600.0) / mapSpanM) * 100.0
			if onTrain {
				pctPerSec = mtkSegmentPctPerSec()
			} else if w.PathSpeedPctPerSimSec != nil && !isWalkingToParking {
				pctPerSec = *w.PathSpeedPctPerSimSec
			}
			if onTrain {
				pctPerSec *= simSpeed
			} else {
				pctPerSec *= accel * simSpeed
			}

			nx, ny, nextIdx, done := followPath(w.X, w.Y, w.PathWaypoints, currIdx, pctPerSec*dtSec)
			if done {
				finishLeg(nx, ny)
				continue
			}

			if isWalkingToParking && w.BorrowedVehicleFrom != "" {
				for _, p := range s.VehiclePool {
					if p.ID == w.BorrowedVehicleFrom && math.Hypot(nx-p.X, ny-p.Y) <= 2.2 {
						w.X, w.Y = p.X, p.Y
						w.Vehicle = "APRON_VEHICLE"
						w.Status = "BOARDING_VEHICLE"
						rem := 3.0
						w.BoardingSecRemaining = &rem
						w.PathSpeedPctPerSimSec = nil
						zero := 0
						w.CurrentSegmentIndex = &zero
						if nextIdx+1 < len(w.PathWaypoints) {
							remWP := make([]Point, 0, len(w.PathWaypoints)-nextIdx)
							remWP = append(remWP, Point{X: p.X, Y: p.Y})
							remWP = append(remWP, w.PathWaypoints[nextIdx+1:]...)
							w.PathWaypoints = remWP
						}
						e.toast(w.Name+" прибыл на "+p.Label+", получает спецмашину и садится за руль.", 5000)
						goto nextWorker
					}
				}
			}

			w.X, w.Y = nx, ny
			w.CurrentSegmentIndex = &nextIdx
		nextWorker:
			continue
		}

		if w.Status == "FREE_PATROLLING" && (w.EmergencyShelter != "" || (w.IsLiveSession != nil && *w.IsLiveSession) || w.GPS != nil) {
			w.Status = "FREE_STATIONARY"
			w.HomingToBase = nil
			w.PathWaypoints = nil
			w.CurrentSegmentIndex = nil
			continue
		}
		if w.Status == "FREE_PATROLLING" {
			patrolPref := w.IsPatrolPreference != nil && *w.IsPatrolPreference
			currIdx := 0
			if w.CurrentSegmentIndex != nil {
				currIdx = *w.CurrentSegmentIndex
			}
			pathDone := len(w.PathWaypoints) < 2 || currIdx >= len(w.PathWaypoints)-1
			if pathDone && w.HomingToBase != nil && *w.HomingToBase && !patrolPref {
				w.Status = "FREE_STATIONARY"
				w.HomingToBase = nil
				w.PathWaypoints = nil
				w.CurrentSegmentIndex = nil
				continue
			}
			if pathDone || len(w.PathWaypoints) == 0 {
				waypoints := e.patrolWaypointsFor(*w)
				if len(waypoints) < 2 {
					w.Status = "FREE_STATIONARY"
					w.HomingToBase = nil
					w.PathWaypoints = nil
					w.CurrentSegmentIndex = nil
					continue
				}
				w.HomingToBase = nil
				w.PathWaypoints = startFromHere(w.X, w.Y, waypoints)
				zero := 0
				w.CurrentSegmentIndex = &zero
				continue
			}
			ws := s.WeatherSpeeds
			speedMps := (ws.PedestrianKmH * walkFactorOf(*w, s.Regulation)) / 3.6
			if w.Vehicle == "APRON_VEHICLE" {
				speedMps = ws.VehicleKmH / 3.6
			}
			nx, ny, nextIdx, _ := followPath(w.X, w.Y, w.PathWaypoints, currIdx, (speedMps/mapSpanM)*100.0*simSpeed*dtSec)
			w.X, w.Y = nx, ny
			w.CurrentSegmentIndex = &nextIdx
		}
	}
}

func (e *Engine) moveCouriers(dtSec float64) {
	s := &e.snapshot.State
	e.partsTick()
	if len(s.Couriers) == 0 {
		return
	}
	mapSpanM := e.mapSpanM()
	pctPerSec := ((s.WeatherSpeeds.VehicleKmH * 1000.0 / 3600.0) / mapSpanM) * 100.0
	delivered := false
	for i := range s.Couriers {
		c := &s.Couriers[i]
		if c.Status == "IDLE" || len(c.PathWaypoints) < 2 {
			continue
		}
		idx := 0
		if c.CurrentSegmentIndex != nil {
			idx = *c.CurrentSegmentIndex
		}
		speed := pctPerSec
		if c.SpeedPctPerSimSec != nil && *c.SpeedPctPerSimSec > 0 {
			speed = *c.SpeedPctPerSimSec
		}
		if speed <= 0 {
			continue
		}
		// Node stepCourier(): drive to loadAtIndex while the loading timer runs,
		// spend the rest of the tick loading, then drive to the stand.
		simDt := dtSec * s.SimSpeed
		remaining := simDt
		load := 0.0
		if c.LoadSecRemaining != nil {
			load = *c.LoadSecRemaining
		}
		if load > 0 {
			limit := len(c.PathWaypoints) - 1
			if c.LoadAtIndex != nil && *c.LoadAtIndex < limit {
				limit = *c.LoadAtIndex
			}
			if idx < limit && remaining > 0 {
				nx, ny, nIdx, _ := followPath(c.X, c.Y, c.PathWaypoints[:limit+1], idx, speed*remaining)
				moved := math.Hypot(nx-c.X, ny-c.Y)
				remaining = math.Max(0, remaining-moved/speed)
				c.X, c.Y = nx, ny
				idx = nIdx
				c.CurrentSegmentIndex = &idx
			}
			if idx >= limit && remaining > 0 {
				spent := math.Min(load, remaining)
				load -= spent
				remaining -= spent
			}
			if load <= 1e-9 {
				load = 0
				c.LoadSecRemaining = nil
			} else {
				c.LoadSecRemaining = &load
			}
		}
		if load <= 0 {
			if remaining > 0 {
				nx, ny, nIdx, _ := followPath(c.X, c.Y, c.PathWaypoints, idx, speed*remaining)
				c.X, c.Y = nx, ny
				idx = nIdx
				c.CurrentSegmentIndex = &idx
			}
			if idx >= len(c.PathWaypoints)-1 {
				if c.Status == "DELIVERING" {
					delivered = true
				}
				e.finishPartsCourierTrip(c)
			}
		}
	}
	if delivered {
		e.partsReconsiderQueued()
	}
}

func (e *Engine) updateTasks(dtSec float64) {
	s := &e.snapshot.State
	if len(s.Tasks) == 0 {
		return
	}
	workerByID := make(map[string]*Worker, len(s.Workers))
	for i := range s.Workers {
		workerByID[s.Workers[i].ID] = &s.Workers[i]
	}

	simSpeed := s.SimSpeed
	mccOn := s.Regulation.Mcc
	wf := weatherWorkFactor(s.WeatherMode)
	df := dayPartWorkFactor(s.DayPart)
	rate := (dtSec * simSpeed) / (wf * df)

	completeOrAwait := func(t *OtoTask) {
		if e.needsCloseApproval() && t.Closure == "" {
			if t.Status != "AWAITING_CLOSE" {
				t.Status = "AWAITING_CLOSE"
				nowSim := s.SimClockSec
				t.AwaitingCloseAtSimSec = &nowSim
				e.toast("Работы на стоянке "+t.StandLabel+" завершены бригадой. Ожидается подтверждение закрытия диспетчером.", 4000)
			}
		}
	}

	var completedIDs []string
	for i := range s.Tasks {
		t := &s.Tasks[i]
		if t.Status == "COMPLETED" {
			continue
		}
		if t.Closure != "" {
			if t.TargetWorkSec > t.ElapsedWorkSec {
				t.ElapsedWorkSec = t.TargetWorkSec
			}
			completedIDs = append(completedIDs, t.ID)
			continue
		}

		arrivedCount := 0
		allArrived := len(t.Crew) > 0
		hasLiveWorker := false
		allAccepted := true
		for _, m := range t.Crew {
			w := workerByID[m.WorkerID]
			if w != nil && w.Status == "WORKING_ON_SITE" {
				arrivedCount++
			} else {
				allArrived = false
			}
			if w != nil && w.IsLiveSession != nil && *w.IsLiveSession {
				hasLiveWorker = true
			}
			if !e.isNotificationAccepted(t.ID, m.WorkerID) {
				allAccepted = false
			}
		}
		t.ArrivedCount = arrivedCount

		if t.Status == "QUEUED" && t.Mcc != nil && (t.Mcc.Phase == "INSPECTING" || t.Mcc.Phase == "FINDING") {
			t.Mcc = nil
		}
		if t.Status == "QUEUED" {
			if t.PartHold == nil || !*t.PartHold {
				if t.CreatedAtSimSec != nil {
					q := math.Max(0, s.SimClockSec-*t.CreatedAtSimSec)
					t.ElapsedQueueSec = &q
				}
			}
			zero := 0.0
			t.TransitProgressPct = &zero
			continue
		}

		partReady := e.partsReady(t)
		if t.Status == "DISPATCHED" {
			tr := 0.0
			if t.ElapsedTransitSec != nil {
				tr = *t.ElapsedTransitSec
			}
			tr += dtSec * simSpeed
			t.ElapsedTransitSec = &tr
			if allArrived && allAccepted && (partReady || mccOn) {
				t.Status = "WORKING"
				nowSim := s.SimClockSec
				if t.WorkStartedAtSimSec == nil {
					t.WorkStartedAtSimSec = &nowSim
				}
				if t.ArrivedAtSimSec == nil {
					t.ArrivedAtSimSec = &nowSim
				}
				if mccOn && t.Mcc == nil {
					t.Mcc = e.startInspection(t)
				}
			}
		}

		if t.Status == "WORKING" {
			if t.Mcc != nil {
				closure, done := e.stepMcc(t, rate, dtSec, partReady, mccOn, workerByID)
				if closure != "" {
					t.Closure = closure
				}
				if done {
					if e.needsCloseApproval() && t.Closure == "" {
						completeOrAwait(t)
					} else {
						completedIDs = append(completedIDs, t.ID)
					}
				}
			} else {
				t.ElapsedWorkSec += rate
				target := t.TargetWorkSec
				if target <= 0 {
					target = 40.0
				}
				threshold := target
				if hasLiveWorker {
					threshold *= 1.5
				}
				if t.ElapsedWorkSec >= threshold {
					if e.needsCloseApproval() {
						completeOrAwait(t)
					} else {
						completedIDs = append(completedIDs, t.ID)
					}
				}
			}
		}

		var pct float64
		switch t.Status {
		case "WORKING", "AWAITING_CLOSE":
			pct = 100
			e.transitCache[t.ID] = 100
		case "DISPATCHED":
			pct = e.calculateTaskTransitProgressPct(t, s.Workers, workerByID, true)
		default:
			pct = 0
		}
		t.TransitProgressPct = &pct
	}

	for _, id := range completedIDs {
		e.completeTask(id, "", "")
	}
	if len(completedIDs) > 0 {
		e.drainQueue()
	}
	e.flushAogRaises()
}

func (e *Engine) completeTask(taskID, by, note string) {
	s := &e.snapshot.State
	t := e.findTask(taskID)
	if t == nil || t.Status == "COMPLETED" {
		return
	}
	nowSim := s.SimClockSec
	nowMs := e.now().UnixMilli()
	t.Status = "COMPLETED"
	t.CompletedAtSimSec = &nowSim
	t.CompletedAtMs = &nowMs
	if t.Closure != "" {
		// Closure task (MEL/NO_FAULT): the part was not consumed. Node calls
		// parts.releaseTask() here instead of parts.completeTask().
		e.partsReleaseReservation(taskID, false)
		e.partsReleaseCourierOf(taskID)
	} else {
		e.partsCompleteTask(taskID)
	}
	if by != "" {
		t.CloseApproval = &TaskCloseApproval{By: by, AtSimSec: nowSim, Note: note}
	}
	for i := range s.Workers {
		w := &s.Workers[i]
		if w.CurrentTaskID != taskID {
			continue
		}
		w.CurrentTaskID = ""
		w.Status = "RETURNING_TO_BASE"
		w.PathWaypoints = e.returnToBaseWaypoints(*w)
		zero := 0
		w.CurrentSegmentIndex = &zero
	}
	s.ArchivedTasks = append(s.ArchivedTasks, *t)
	s.AllHistoricalTasks = append(s.AllHistoricalTasks, *t)
	s.RoiMetrics.CompletedCount++
	if t.IntuitiveEtaMinutes != nil {
		s.RoiMetrics.IntuitiveEtaSumMinutes += *t.IntuitiveEtaMinutes
	}
	s.RoiMetrics.SystemEtaSumMinutes += t.MaxEtaMinutes
}

func (e *Engine) findTask(id string) *OtoTask {
	for i := range e.snapshot.State.Tasks {
		if e.snapshot.State.Tasks[i].ID == id {
			return &e.snapshot.State.Tasks[i]
		}
	}
	return nil
}

func (e *Engine) isNotificationAccepted(taskID, workerID string) bool {
	foundAny := false
	for _, n := range e.snapshot.State.Notifications {
		if n.TaskID == taskID && n.WorkerID == workerID {
			foundAny = true
			if n.Status == "ACCEPTED" {
				return true
			}
		}
	}
	return !foundAny
}

func (e *Engine) syncCrewNotifications() {
	s := &e.snapshot.State
	manual := make(map[string]bool, len(s.ManualAckWorkerIds))
	for _, id := range s.ManualAckWorkerIds {
		manual[id] = true
	}
	workerByID := make(map[string]*Worker, len(s.Workers))
	for i := range s.Workers {
		workerByID[s.Workers[i].ID] = &s.Workers[i]
	}
	changed := false
	for i := range s.Notifications {
		n := &s.Notifications[i]
		if n.Status != "SENT" {
			continue
		}
		w := workerByID[n.WorkerID]
		if w == nil || manual[w.ID] || (w.ExternalAck != nil && *w.ExternalAck) || (w.IsLiveSession != nil && *w.IsLiveSession) {
			continue
		}
		if s.SimClockSec >= n.AutoAckAtSimSec {
			n.Status = "ACCEPTED"
			nowSim := s.SimClockSec
			n.RespondedAtSimSec = &nowSim
			f := false
			w.AwaitingAck = &f
			changed = true
		}
	}
	if changed {
		e.touch()
	}
}

func (e *Engine) checkSlaJournal() {
	s := &e.snapshot.State
	for _, t := range s.Tasks {
		if t.CreatedAtSimSec == nil || t.SlaLimitMinutes == 0 {
			continue
		}
		if (t.EmergencyHold != nil && *t.EmergencyHold) || (t.PartHold != nil && *t.PartHold) {
			continue
		}
		if t.Status != "QUEUED" && t.Status != "DISPATCHED" {
			continue
		}
		if t.Status == "DISPATCHED" && len(t.Crew) > 0 && t.ArrivedCount >= len(t.Crew) {
			continue
		}
		leftMin := t.SlaLimitMinutes - (s.SimClockSec-*t.CreatedAtSimSec)/60.0
		queued := t.Status == "QUEUED" || len(t.Crew) == 0
		var etaLeft *float64
		if !queued {
			progress := 0.0
			if t.TransitProgressPct != nil {
				progress = *t.TransitProgressPct
			}
			v := t.MaxEtaMinutes * (1 - progress/100)
			etaLeft = &v
		}
		late := 0.0
		if etaLeft == nil {
			if -leftMin > 0 {
				late = -leftMin
			}
		} else if *etaLeft-leftMin > 0 {
			late = *etaLeft - leftMin
		}
		// Node journals only risks returned by slaRisks(): a late ETA, or a
		// queued AOG / SLA about to expire (src/services/slaRisk.ts:31-56).
		if late <= 0 && !(queued && (t.Priority == "AOG" || leftMin <= s.Regulation.SlaWarnMin)) {
			continue
		}
		if leftMin <= 0 {
			if e.slaBreached[t.ID] {
				continue
			}
			e.slaBreached[t.ID] = true
			e.emit(EngineEvent{
				Type:   "journal",
				Kind:   "sla_breached",
				SimSec: s.SimClockSec,
				Data:   map[string]any{"taskId": t.ID, "standId": t.StandID, "standLabel": t.StandLabel, "slaLeftMin": leftMin},
			})
			continue
		}
		if e.slaWarned[t.ID] {
			continue
		}
		e.slaWarned[t.ID] = true
		data := map[string]any{"taskId": t.ID, "standId": t.StandID, "standLabel": t.StandLabel, "slaLeftMin": leftMin}
		// Node's slaRisks() with no ETA callback scores every free candidate
		// at the default 2.5 min and exposes the best name in the journal
		// (src/services/slaRisk.ts:66-119, ShiftEngine.ts:2253-2269).
		if name := slaAlternativeWorkerName(t, s.Workers, leftMin); name != "" {
			data["alternativeWorkerName"] = name
		}
		e.emit(EngineEvent{
			Type:   "journal",
			Kind:   "sla_risk_warning",
			SimSec: s.SimClockSec,
			Data:   data,
		})
	}
}

// slaAlternativeWorkerName mirrors the candidate scoring in slaRisks() when it
// is called without calculateEta/standById: every candidate gets eta 2.5 min.
func slaAlternativeWorkerName(t OtoTask, workers []Worker, slaLeft float64) string {
	assigned := make(map[string]bool, len(t.Crew))
	for _, m := range t.Crew {
		assigned[m.WorkerID] = true
	}
	bestName := ""
	bestScore := math.Inf(-1)
	for _, w := range workers {
		if assigned[w.ID] || (w.OffShift != nil && *w.OffShift) {
			continue
		}
		switch w.Status {
		case "FREE_STATIONARY", "FREE_PATROLLING", "RETURNING_TO_BASE":
		default:
			continue
		}
		if !slaCanServe(w, t.CategoryCode, t.AircraftType) {
			continue
		}
		score := (slaLeft - 2.5)
		if w.CategoryCode == t.CategoryCode {
			score += 50
		}
		if bestName == "" || score > bestScore {
			bestName = w.Name
			bestScore = score
		}
	}
	return bestName
}

func slaCanServe(w Worker, category, aircraftType string) bool {
	if category != w.CategoryCode && !(category == "A" && w.CategoryCode == "B1") {
		return false
	}
	if w.Ratings == nil || len(*w.Ratings) == 0 || aircraftType == "" {
		return true
	}
	want := slaNormalizeAircraftType(aircraftType)
	for _, rating := range *w.Ratings {
		for _, typ := range rating.AircraftTypes {
			if slaNormalizeAircraftType(typ) == want && rating.ValidUntil >= "2026-10-12" {
				return true
			}
		}
	}
	return false
}

func slaNormalizeAircraftType(aircraftType string) string {
	t := strings.TrimSpace(aircraftType)
	if i := strings.Index(t, "("); i >= 0 {
		t = strings.TrimSpace(t[:i])
	}
	lower := strings.ToLower(t)
	switch {
	case strings.Contains(lower, "superjet") || strings.Contains(lower, "ssj"):
		return "Superjet 100"
	case strings.HasPrefix(lower, "boeing 747") || strings.HasPrefix(lower, "boeing-747"):
		return "Boeing 747-400"
	case strings.HasPrefix(lower, "мс-21") || strings.HasPrefix(lower, "mc-21"):
		return "МС-21-300"
	case strings.HasPrefix(lower, "ми-8") || strings.HasPrefix(lower, "mi-8"):
		return "Ми-8АМТ"
	case strings.HasPrefix(lower, "ми-38") || strings.HasPrefix(lower, "mi-38"):
		return "Ми-38"
	case strings.HasPrefix(lower, "ансат") || strings.HasPrefix(lower, "ansat"):
		return "Ансат"
	case strings.HasPrefix(lower, "ка-32") || strings.HasPrefix(lower, "ka-32"):
		return "Ка-32"
	}
	return t
}
