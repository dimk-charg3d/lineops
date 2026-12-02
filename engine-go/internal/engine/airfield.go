package engine

import (
	"encoding/json"
	"math"
	"strings"

	"github.com/dimk-charg3d/lineops/engine-go/pkg/core"
)

// VDNKHGeo constants from src/constants/vdnkh.ts.
const (
	vdnkhLat0     = 55.833005
	vdnkhLon0     = 37.628713
	vdnkhKx       = 62518.0743
	vdnkhKy       = 110540.0
	vdnkhTheta    = -0.829409
	vdnkhCenterRx = -86.4757
	vdnkhCenterRy = 24.1841
	vdnkhMPerPctX = 40.0
	vdnkhMPerPctY = 28.0
)

// LatLonToVDNKHMap projects WGS-84 coordinates onto the VDNKH 0..100 map.
func LatLonToVDNKHMap(lat, lon float64) Point {
	gx := (lon - vdnkhLon0) * vdnkhKx
	gy := (vdnkhLat0 - lat) * vdnkhKy
	cosT := math.Cos(vdnkhTheta)
	sinT := math.Sin(vdnkhTheta)
	rx := gx*cosT - gy*sinT - vdnkhCenterRx
	ry := gx*sinT + gy*cosT - vdnkhCenterRy
	return Point{X: 50 + rx/vdnkhMPerPctX, Y: 50 + ry/vdnkhMPerPctY}
}

// VDNKHMapToLatLon projects VDNKH 0..100 coordinates back to WGS-84.
func VDNKHMapToLatLon(x, y float64) (lat, lon float64) {
	rx := (x-50)*vdnkhMPerPctX + vdnkhCenterRx
	ry := (y-50)*vdnkhMPerPctY + vdnkhCenterRy
	cosT := math.Cos(-vdnkhTheta)
	sinT := math.Sin(-vdnkhTheta)
	gx := rx*cosT - ry*sinT
	gy := rx*sinT + ry*cosT
	return vdnkhLat0 - gy/vdnkhKy, vdnkhLon0 + gx/vdnkhKx
}

func (e *Engine) mapSpanM() float64 {
	if e.snapshot.State.AirfieldMode == "SVO" {
		return 4000.0
	}
	return 1800.0
}

func (e *Engine) rebuildStandIndex() {
	e.standByID = make(map[string]Stand)
	for _, el := range e.snapshot.State.CustomElements {
		if el.Kind == "STAND" {
			e.standByID[el.ID] = Stand{
				ID:           el.ID,
				Label:        el.Label,
				Complex:      el.Complex,
				X:            el.X,
				Y:            el.Y,
				AircraftType: el.AircraftType,
			}
		}
	}
	for _, p := range e.snapshot.State.Phantoms {
		e.standByID[p.ID] = p
	}
	for _, s := range BuiltinStands(e.snapshot.State.AirfieldMode) {
		if _, exists := e.standByID[s.ID]; !exists {
			e.standByID[s.ID] = s
		}
	}
}

func (e *Engine) findStand(id string) (Stand, bool) {
	if s, ok := e.standByID[id]; ok {
		return s, true
	}
	for _, p := range e.snapshot.State.Phantoms {
		if p.ID == id || p.Label == id || p.TailNumber == id {
			return p, true
		}
	}
	for _, el := range e.snapshot.State.CustomElements {
		if el.Kind == "STAND" && (el.ID == id || el.Label == id) {
			return Stand{
				ID: el.ID, Label: el.Label, Complex: el.Complex,
				X: el.X, Y: el.Y, AircraftType: el.AircraftType,
			}, true
		}
	}
	for _, s := range BuiltinStands(e.snapshot.State.AirfieldMode) {
		if s.ID == id || s.Label == id {
			return s, true
		}
	}
	return Stand{}, false
}

func (e *Engine) findFacility(id string) (AirportElement, bool) {
	for _, el := range e.snapshot.State.CustomElements {
		if el.ID == id && (el.Kind == "DUTY_STATION" || el.Kind == "HANGAR_BASE" || el.Kind == "PARKING" || el.Kind == "HANGAR") {
			return el, true
		}
	}
	if e.snapshot.State.AirfieldMode == "SVO" {
		for _, f := range core.SVO.Data.Facilities {
			if f.ID != id {
				continue
			}
			kind := f.Type
			if kind == "HANGAR" {
				kind = "HANGAR_BASE"
			}
			return AirportElement{ID: f.ID, Label: f.Name, Code: f.Code, Kind: kind, X: f.X, Y: f.Y}, true
		}
	}
	return AirportElement{}, false
}

func (e *Engine) setAirfield(mode string, elements []AirportElement, connections []AirportConnection) {
	s := &e.snapshot.State
	if mode == "" {
		mode = "CUSTOM"
	}
	s.AirfieldMode = mode
	if elements != nil {
		s.CustomElements = append([]AirportElement(nil), elements...)
		if raw, err := json.Marshal(elements); err == nil {
			e.snapshot.CustomElements = raw
		}
	}
	if connections != nil {
		s.CustomConnections = append([]AirportConnection(nil), connections...)
		if raw, err := json.Marshal(connections); err == nil {
			e.snapshot.CustomConnections = raw
		}
	}
	e.rebuildStandIndex()
	e.touch()
}

// takeVehicle reserves one vehicle from VehiclePool, matching src/services/vehiclePool.ts.
func (e *Engine) takeVehicle(parkingID, kind string) (string, bool) {
	for i := range e.snapshot.State.VehiclePool {
		p := &e.snapshot.State.VehiclePool[i]
		if parkingID != "" && p.ID != parkingID {
			continue
		}
		if p.Available <= 0 {
			continue
		}
		if kind != "" && len(p.Kinds) > 0 {
			if p.Kinds[kind] <= 0 {
				continue
			}
			p.Kinds[kind]--
		}
		p.Available--
		return p.ID, true
	}
	return "", false
}

// returnVehicle returns a borrowed vehicle back to its parking pool.
func (e *Engine) returnVehicle(parkingID, kind string) {
	if parkingID == "" {
		return
	}
	for i := range e.snapshot.State.VehiclePool {
		p := &e.snapshot.State.VehiclePool[i]
		if p.ID != parkingID {
			continue
		}
		if p.Available < p.Capacity {
			p.Available++
		}
		if kind != "" && p.Kinds != nil {
			capVal := p.KindsCapacity[kind]
			if capVal == 0 || p.Kinds[kind] < capVal {
				p.Kinds[kind]++
			}
		}
		return
	}
}

func (e *Engine) closedStandReasons() map[string]string {
	reasons := make(map[string]string)
	for _, c := range e.snapshot.State.Closures {
		if c.Kind != "STAND" {
			continue
		}
		why := "Стоянка закрыта: " + c.Reason + ". Бригада будет назначена после открытия."
		for _, target := range c.Targets {
			reasons[target] = why
		}
	}
	return reasons
}

// reconcileClosureQueue ports the queue effect of applyClosureChange()->drainQueue()
// (src/engine/ShiftEngine.ts:1853-1876) for closures: a call waiting on a closed
// stand is told why, and reopening clears the route-block flags. Node keeps a
// plain "Стоянка закрыта" reason after reopening (only noRoute branches clear),
// so the same asymmetry is reproduced deliberately.
func (e *Engine) reconcileClosureQueue() {
	s := &e.snapshot.State
	closed := e.closedStandReasons()
	for i := range s.Tasks {
		t := &s.Tasks[i]
		if t.Status != "QUEUED" {
			continue
		}
		if why, ok := closed[t.StandID]; ok {
			noRoute := strings.Contains(why, "нет маршрута") || strings.Contains(why, "заблокирован")
			if t.WaitingReason == why && (!noRoute || (t.NoRoute != nil && *t.NoRoute)) {
				continue
			}
			t.WaitingReason = why
			if noRoute {
				v := true
				t.NoRoute = &v
			}
			continue
		}
		if t.NoRoute == nil || !*t.NoRoute {
			continue
		}
		t.NoRoute = nil
		if strings.Contains(t.WaitingReason, "заблокирован") || strings.Contains(t.WaitingReason, "нет маршрута") {
			t.WaitingReason = ""
		}
		if t.Escalation != nil && t.Escalation.Reason == string(core.EscalationReasonNoRoute) {
			t.Escalation = nil
		}
	}
}

func (e *Engine) expireClosures() {
	s := &e.snapshot.State
	if len(s.Closures) == 0 {
		return
	}
	kept := s.Closures[:0]
	changed := false
	for _, c := range s.Closures {
		if c.UntilSimSec != nil && s.SimClockSec >= *c.UntilSimSec {
			changed = true
			continue
		}
		kept = append(kept, c)
	}
	if changed {
		s.Closures = kept
		e.reconcileClosureQueue()
		e.touch()
	}
}

// isOnRunwayOrTaxiway checks if a point (x, y) intersects any RUNWAY element or TAXIWAY connection.
func (e *Engine) isOnRunway(x, y float64) bool {
	for _, el := range e.snapshot.State.CustomElements {
		if el.Kind != "RUNWAY" {
			continue
		}
		if len(el.Points) >= 2 {
			d := pointToSegmentDist(Point{X: x, Y: y}, el.Points[0], el.Points[1])
			if d < 2.0 {
				return true
			}
		} else if el.Width != nil && el.Height != nil {
			if math.Abs(x-el.X) <= *el.Width/2 && math.Abs(y-el.Y) <= *el.Height/2 {
				return true
			}
		}
	}
	return false
}

func pointToSegmentDist(p, a, b Point) float64 {
	dx, dy := b.X-a.X, b.Y-a.Y
	l2 := dx*dx + dy*dy
	if l2 < 1e-9 {
		return math.Hypot(p.X-a.X, p.Y-a.Y)
	}
	t := ((p.X-a.X)*dx + (p.Y-a.Y)*dy) / l2
	if t < 0 {
		t = 0
	} else if t > 1 {
		t = 1
	}
	return math.Hypot(p.X-(a.X+t*dx), p.Y-(a.Y+t*dy))
}

// followPath mirrors src/engine/motion.ts followPath.
func followPath(x, y float64, wp []Point, idx int, budget float64) (nx, ny float64, nIdx int, done bool) {
	nx, ny, nIdx = x, y, idx
	for budget > 1e-9 && nIdx < len(wp)-1 {
		t := wp[nIdx+1]
		d := math.Hypot(t.X-nx, t.Y-ny)
		if d <= budget {
			nx, ny = t.X, t.Y
			nIdx++
			budget -= d
		} else {
			nx += (t.X - nx) * (budget / d)
			ny += (t.Y - ny) * (budget / d)
			budget = 0
		}
	}
	return nx, ny, nIdx, nIdx >= len(wp)-1
}

// startFromHere mirrors src/engine/motion.ts startFromHere.
func startFromHere(x, y float64, wp []Point) []Point {
	if len(wp) > 0 && math.Hypot(wp[0].X-x, wp[0].Y-y) > 0.01 {
		out := make([]Point, 0, len(wp)+1)
		out = append(out, Point{X: x, Y: y})
		out = append(out, wp...)
		return out
	}
	return append([]Point(nil), wp...)
}

// vehicleKinematicFactor mirrors src/engine/motion.ts vehicleKinematicFactor.
func vehicleKinematicFactor(x, y float64, wp []Point, idx int) float64 {
	if len(wp) < 2 || idx >= len(wp)-1 {
		return 1.0
	}
	const accelDist = 3.2
	const decelDist = 3.2
	const vMin = 0.45

	distFromStart := 0.0
	for i := 0; i < idx; i++ {
		distFromStart += math.Hypot(wp[i+1].X-wp[i].X, wp[i+1].Y-wp[i].Y)
	}
	distFromStart += math.Hypot(x-wp[idx].X, y-wp[idx].Y)

	distToEnd := math.Hypot(wp[idx+1].X-x, wp[idx+1].Y-y)
	for i := idx + 1; i < len(wp)-1; i++ {
		distToEnd += math.Hypot(wp[i+1].X-wp[i].X, wp[i+1].Y-wp[i].Y)
	}
	totalDist := distFromStart + distToEnd
	if totalDist < 1e-4 {
		return 1.0
	}

	effAccel := math.Min(accelDist, totalDist*0.2)
	effDecel := math.Min(decelDist, totalDist*0.2)
	factor := 1.0

	if effAccel > 0 && distFromStart < effAccel {
		u := math.Max(0, math.Min(1, distFromStart/effAccel))
		smooth := u * u * (3 - 2*u)
		factor = math.Min(factor, vMin+(1-vMin)*smooth)
	}
	if effDecel > 0 && distToEnd < effDecel {
		u := math.Max(0, math.Min(1, distToEnd/effDecel))
		smooth := u * u * (3 - 2*u)
		factor = math.Min(factor, vMin+(1-vMin)*smooth)
	}

	if idx < len(wp)-2 {
		pPrev, pTurn, pNext := wp[idx], wp[idx+1], wp[idx+2]
		distToTurn := math.Hypot(pTurn.X-x, pTurn.Y-y)
		v1x, v1y := pTurn.X-pPrev.X, pTurn.Y-pPrev.Y
		v2x, v2y := pNext.X-pTurn.X, pNext.Y-pTurn.Y
		len1, len2 := math.Hypot(v1x, v1y), math.Hypot(v2x, v2y)
		turnZone := math.Min(0.8, math.Max(0.2, len1*0.6))
		if distToTurn < turnZone && len1 > 0.05 && len2 > 0.05 {
			cosAngle := (v1x*v2x + v1y*v2y) / (len1 * len2)
			if cosAngle < 0.7 {
				severity := math.Max(0, math.Min(1, (0.7-cosAngle)/1.7))
				proximity := 1 - (distToTurn / turnZone)
				turnLimit := 1.0 - 0.25*severity*proximity
				factor = math.Min(factor, turnLimit)
			}
		}
	}
	return math.Max(vMin, math.Min(1.0, factor))
}

func (e *Engine) routeToPoint(from Point, to Point, drive bool) ([]Point, float64) {
	distPct := math.Hypot(to.X-from.X, to.Y-from.Y)
	distM := distPct / 100.0 * e.mapSpanM()
	_ = drive
	return []Point{from, to}, distM
}

func (e *Engine) returnToBaseWaypoints(w Worker) []Point {
	if fac, ok := e.findFacility(w.BaseID); ok {
		return []Point{{X: w.X, Y: w.Y}, {X: fac.X, Y: fac.Y}}
	}
	return []Point{{X: w.X, Y: w.Y}}
}

func (e *Engine) isWorkerInZone(w Worker, z EmergencyZone) bool {
	switch z.Kind {
	case "ALL":
		return true
	case "CIRCLE":
		if z.X == nil || z.Y == nil || z.RadiusM == nil {
			return false
		}
		dM := math.Hypot(w.X-*z.X, w.Y-*z.Y) / 100.0 * e.mapSpanM()
		return dM <= *z.RadiusM
	case "NORTH":
		return w.Y < 50
	case "SOUTH":
		return w.Y >= 50
	default:
		return strings.EqualFold(z.Kind, "ALL")
	}
}
