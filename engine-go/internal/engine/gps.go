package engine

import (
	"fmt"
	"math"
)

const (
	gpsLostMs        = 30_000
	gpsFixMaxAgeMs   = 5 * 60_000
	gpsArrivedM      = 10.0
	gpsMaxAccM       = 250.0
	gpsMaxSpeedS     = 60.0
	gpsOutlierWindow = 300.0
)

func (e *Engine) gpsScale() (float64, float64) {
	if e.snapshot.State.AirfieldMode == "VDNKH" {
		return 22.0, 15.4
	}
	return 40.0, 28.0
}

func (e *Engine) applyGPSFix(workerID string, x, y, accuracyM float64, relative bool, atMs *int64, allowStale bool) error {
	s := &e.snapshot.State
	wIdx := -1
	for i := range s.Workers {
		if s.Workers[i].ID == workerID {
			wIdx = i
			break
		}
	}
	if wIdx < 0 {
		return fmt.Errorf("unknown_worker")
	}
	if !math.IsNaN(accuracyM) && !math.IsInf(accuracyM, 0) && accuracyM > gpsMaxAccM {
		return fmt.Errorf("outlier_accuracy")
	}
	nowMs := e.now().UnixMilli()
	fixAt := nowMs
	if atMs != nil && *atMs > 0 {
		if !allowStale && s.AirfieldMode != "VDNKH" && nowMs-*atMs > gpsFixMaxAgeMs {
			return fmt.Errorf("stale_fix")
		}
		fixAt = *atMs
	}
	if prev, ok := e.gpsFixes[workerID]; ok {
		prevT := prev.AtMs
		if prevT > 0 {
			if fixAt < prevT {
				return fmt.Errorf("stale_fix")
			}
			dtSec := math.Max(0.1, float64(fixAt-prevT)/1000.0)
			if dtSec < gpsOutlierWindow {
				sx, sy := e.gpsScale()
				distM := math.Hypot((x-prev.X)*sx, (y-prev.Y)*sy)
				// Phone/WebSocket fixes keep Node's 10 m floor; the integration
				// API applies its own no-floor check in v1WorkerPositionFix.
				if distM/dtSec > gpsMaxSpeedS && distM > 10.0 {
					return fmt.Errorf("outlier_speed")
				}
			}
		}
	}
	e.gpsFixes[workerID] = gpsFixRecord{
		X:         x,
		Y:         y,
		AccuracyM: accuracyM,
		Relative:  relative,
		AtSimSec:  s.SimClockSec,
		AtMs:      fixAt,
	}
	w := &s.Workers[wIdx]
	w.X = x
	w.Y = y
	tTrue := true
	tFalse := false
	w.IsLiveSession = &tTrue
	w.OffShift = &tFalse
	var relPtr *bool
	if relative {
		relPtr = &tTrue
	}
	w.GPS = &WorkerGPS{
		Live:      true,
		AccuracyM: accuracyM,
		Relative:  relPtr,
		LastAt:    &fixAt,
	}
	w.GPSState = "OK"
	e.touch()
	return nil
}

func (e *Engine) clearGPSFix(workerID string) {
	delete(e.gpsFixes, workerID)
	for i := range e.snapshot.State.Workers {
		if e.snapshot.State.Workers[i].ID == workerID {
			e.snapshot.State.Workers[i].GPS = nil
			e.snapshot.State.Workers[i].GPSState = ""
		}
	}
	e.touch()
}

func (e *Engine) followGps(w *Worker) bool {
	fix, ok := e.gpsFixes[w.ID]
	if !ok {
		return false
	}
	nowMs := e.now().UnixMilli()
	if nowMs-fix.AtMs > gpsLostMs {
		if w.GPS != nil && w.GPS.Live {
			w.GPS.Live = false
		}
		w.GPSState = "LOST"
		// Live GPS worker without an active call stays stationary on signal loss.
		if w.CurrentTaskID == "" {
			w.Status = "FREE_STATIONARY"
			w.HomingToBase = nil
			w.PathWaypoints = nil
			w.CurrentSegmentIndex = nil
			return true
		}
		return false
	}

	w.X, w.Y = fix.X, fix.Y
	tTrue := true
	tFalse := false
	w.IsLiveSession = &tTrue
	w.OffShift = &tFalse
	if w.GPS == nil {
		w.GPS = &WorkerGPS{Live: true, AccuracyM: fix.AccuracyM, LastAt: &fix.AtMs}
	} else {
		w.GPS.Live = true
		w.GPS.AccuracyM = fix.AccuracyM
	}
	w.GPSState = "OK"

	if w.CurrentTaskID == "" {
		if w.Status == "RETURNING_TO_BASE" || w.Status == "WORKING_ON_SITE" || w.Status == "IN_TRANSIT" || w.Status == "BOARDING_VEHICLE" || w.Status == "FREE_PATROLLING" {
			w.Status = "FREE_STATIONARY"
		}
		w.HomingToBase = nil
		w.PathWaypoints = nil
		w.CurrentSegmentIndex = nil
		return true
	}
	if w.Status == "BOARDING_VEHICLE" {
		return false
	}
	if w.Status != "IN_TRANSIT" && w.Status != "RETURNING_TO_BASE" {
		return true
	}
	if len(w.PathWaypoints) >= 2 {
		end := w.PathWaypoints[len(w.PathWaypoints)-1]
		sx, sy := e.gpsScale()
		if math.Hypot((w.X-end.X)*sx, (w.Y-end.Y)*sy) <= gpsArrivedM {
			w.PathWaypoints = []Point{end}
			zero := 0
			w.CurrentSegmentIndex = &zero
			return false
		}
	}
	return true
}

func (e *Engine) vehicleGPSFix(vehicleID string, x, y float64) {
	s := &e.snapshot.State
	for i := range s.Couriers {
		if s.Couriers[i].ID == vehicleID {
			s.Couriers[i].X = x
			s.Couriers[i].Y = y
			e.touch()
			return
		}
	}
	storeID := "AK_4"
	if s.AirfieldMode == "VDNKH" {
		storeID = "STORE_1"
	}
	s.Couriers = append(s.Couriers, Courier{
		ID: vehicleID, Label: vehicleID, StoreID: storeID, X: x, Y: y, Status: "IDLE",
	})
	e.touch()
}

func (e *Engine) aircraftGPSFix(aircraftID string, x, y float64) {
	s := &e.snapshot.State
	for i := range s.Phantoms {
		p := &s.Phantoms[i]
		if p.ID == aircraftID || p.TailNumber == aircraftID {
			p.X, p.Y = x, y
			e.standByID[p.ID] = *p
			e.touch()
			return
		}
	}
	for i := range s.CustomElements {
		el := &s.CustomElements[i]
		if el.Kind == "STAND" && (el.ID == aircraftID || el.Label == aircraftID) {
			el.X, el.Y = x, y
			e.rebuildStandIndex()
			e.touch()
			return
		}
	}
}
