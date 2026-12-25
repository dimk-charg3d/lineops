package engine

import "math"

func (e *Engine) resetTaskTransitProgress(taskID string) {
	if taskID == "" {
		for k := range e.transitCache {
			delete(e.transitCache, k)
		}
		return
	}
	delete(e.transitCache, taskID)
}

// calculateTaskTransitProgressPct ports calculateTaskTransitProgressPct()
// from src/utils/progress.ts. When allowWrite is true it updates the engine's
// monotonic cache and the task field, matching Node's side effects on ticks.
func (e *Engine) calculateTaskTransitProgressPct(task *OtoTask, workers []Worker, workerByID map[string]*Worker, allowWrite bool) float64 {
	if task.Status == "WORKING" || task.Status == "COMPLETED" || task.Status == "AWAITING_CLOSE" {
		if allowWrite {
			e.transitCache[task.ID] = 100
		}
		return 100
	}
	if task.Status == "QUEUED" || len(task.Crew) == 0 {
		if allowWrite {
			delete(e.transitCache, task.ID)
		}
		return 0
	}
	prev := e.transitCache[task.ID]
	if task.TransitProgressPct != nil && *task.TransitProgressPct > prev {
		prev = *task.TransitProgressPct
	}
	if prev < 0 {
		prev = 0
	}
	if workerByID == nil {
		workerByID = make(map[string]*Worker, len(workers))
		for i := range workers {
			workerByID[workers[i].ID] = &workers[i]
		}
	}
	sumProgress := 0.0
	count := 0
	for _, member := range task.Crew {
		w := workerByID[member.WorkerID]
		if w == nil {
			continue
		}
		count++
		if w.Status == "WORKING_ON_SITE" {
			sumProgress += 1.0
			continue
		}
		var fullPts []Point
		if len(member.Waypoints) >= 2 {
			fullPts = member.Waypoints
		} else if len(w.PathWaypoints) >= 2 {
			fullPts = w.PathWaypoints
		}
		if len(fullPts) < 2 {
			if member.HasArrived != nil && *member.HasArrived {
				sumProgress += 1.0
			} else if prev > 0 {
				sumProgress += prev / 100
			} else {
				sumProgress += 0.05
			}
			continue
		}
		const scaleX = 40.0
		const scaleY = 28.0
		totalDist := 0.0
		cumDist := make([]float64, 1, len(fullPts))
		cumDist[0] = 0
		for i := 0; i < len(fullPts)-1; i++ {
			d := math.Hypot((fullPts[i+1].X-fullPts[i].X)*scaleX, (fullPts[i+1].Y-fullPts[i].Y)*scaleY)
			totalDist += d
			cumDist = append(cumDist, totalDist)
		}
		if totalDist <= 0.001 {
			sumProgress += 1.0
			continue
		}
		destPt := fullPts[len(fullPts)-1]
		distToDest := math.Hypot((destPt.X-w.X)*scaleX, (destPt.Y-w.Y)*scaleY)
		if distToDest <= 3.0 {
			sumProgress += 1.0
			continue
		}
		if !(w.GPS != nil && w.GPS.Live) && len(w.PathWaypoints) >= 2 {
			remTotal := 0.0
			remCum := make([]float64, 1, len(w.PathWaypoints))
			remCum[0] = 0
			for i := 0; i < len(w.PathWaypoints)-1; i++ {
				remTotal += math.Hypot((w.PathWaypoints[i+1].X-w.PathWaypoints[i].X)*scaleX, (w.PathWaypoints[i+1].Y-w.PathWaypoints[i].Y)*scaleY)
				remCum = append(remCum, remTotal)
			}
			idx := 0
			if w.CurrentSegmentIndex != nil {
				idx = *w.CurrentSegmentIndex
			}
			if idx < 0 {
				idx = 0
			}
			if idx > len(w.PathWaypoints)-2 {
				idx = len(w.PathWaypoints) - 2
			}
			ax, ay := w.PathWaypoints[idx].X*scaleX, w.PathWaypoints[idx].Y*scaleY
			bx, by := w.PathWaypoints[idx+1].X*scaleX, w.PathWaypoints[idx+1].Y*scaleY
			dx, dy := bx-ax, by-ay
			segLen2 := dx*dx + dy*dy
			t := 0.0
			if segLen2 >= 1e-6 {
				t = ((w.X*scaleX-ax)*dx + (w.Y*scaleY-ay)*dy) / segLen2
				t = math.Max(0, math.Min(1, t))
			}
			traveledOnPath := remCum[idx] + t*math.Hypot(dx, dy)
			remainingDist := math.Max(0, remTotal-traveledOnPath)
			sumProgress += math.Min(1.0, math.Max(0.0, 1-remainingDist/totalDist))
			continue
		}
		bestDist := math.Inf(1)
		bestS := 0.0
		for i := 0; i < len(fullPts)-1; i++ {
			ax, ay := fullPts[i].X*scaleX, fullPts[i].Y*scaleY
			bx, by := fullPts[i+1].X*scaleX, fullPts[i+1].Y*scaleY
			dx, dy := bx-ax, by-ay
			segLen2 := dx*dx + dy*dy
			wx, wy := w.X*scaleX, w.Y*scaleY
			if segLen2 < 1e-6 {
				d := math.Hypot(wx-ax, wy-ay)
				if d < bestDist {
					bestDist, bestS = d, cumDist[i]
				}
				continue
			}
			t := ((wx-ax)*dx + (wy-ay)*dy) / segLen2
			t = math.Max(0, math.Min(1, t))
			projX, projY := ax+t*dx, ay+t*dy
			d := math.Hypot(wx-projX, wy-projY)
			if d < bestDist {
				bestDist = d
				bestS = cumDist[i] + t*math.Hypot(dx, dy)
			}
		}
		if bestDist <= 40.0 {
			ratio := math.Min(1.0, math.Max(0.0, bestS/totalDist))
			sumProgress += ratio
		} else if prev > 0 {
			sumProgress += prev / 100
		} else {
			sumProgress += 0.05
		}
	}
	if count == 0 {
		return 0
	}
	avg := sumProgress / float64(count)
	rawPct := math.Floor(avg * 100)
	filteredPct := math.Min(99, math.Max(0, rawPct))
	if allowWrite {
		e.transitCache[task.ID] = filteredPct
		if task.TransitProgressPct != nil || filteredPct > 0 {
			v := filteredPct
			task.TransitProgressPct = &v
		}
	}
	return filteredPct
}
