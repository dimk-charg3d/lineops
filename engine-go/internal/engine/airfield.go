package engine

import (
	"encoding/json"
	"math"
	"sort"
	"strings"

	"github.com/dimk-charg3d/lineops/engine-go/pkg/core"
)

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

func (e *Engine) activeClosedTargets(drive bool) map[string]bool {
	s := &e.snapshot.State
	closed := make(map[string]bool)
	for _, c := range s.Closures {
		if c.UntilSimSec != nil && *c.UntilSimSec <= s.SimClockSec {
			continue
		}
		if c.For == "WALK" && drive {
			continue
		}
		if c.For == "VEHICLE" && !drive {
			continue
		}
		for _, t := range c.Targets {
			closed[t] = true
		}
	}
	return closed
}

func (e *Engine) routeToPoint(from Point, to Point, drive bool) ([]Point, float64) {
	s := &e.snapshot.State
	closedTargets := e.activeClosedTargets(drive)

	if s.AirfieldMode == "SVO" && len(s.CustomConnections) == 0 && len(closedTargets) == 0 && len(core.SVO.Data.Nodes) > 0 {
		connected := make(map[string]bool, len(core.SVO.Data.Edges)*2)
		for _, ed := range core.SVO.Data.Edges {
			connected[ed.From] = true
			connected[ed.To] = true
		}
		var bestNode core.GraphNode
		bestD := math.Inf(1)
		for _, n := range core.SVO.Data.Nodes {
			if len(connected) > 0 && !connected[n.ID] {
				continue
			}
			if d := math.Hypot(n.X-to.X, n.Y-to.Y); d < bestD {
				bestD = d
				bestNode = n
			}
		}
		mode := core.Walk
		if drive {
			mode = core.Drive
		}
		r := core.SVO.RouteFromPointMode(core.Point{X: from.X, Y: from.Y}, bestNode.ID, mode)
		if len(r.Waypoints) >= 2 && !math.IsInf(r.DistanceMeters, 0) && !math.IsNaN(r.DistanceMeters) {
			pts := make([]Point, len(r.Waypoints))
			for i, wp := range r.Waypoints {
				pts[i] = Point{X: wp.X, Y: wp.Y}
			}
			distM := r.DistanceMeters
			last := pts[len(pts)-1]
			if rem := math.Hypot(to.X-last.X, to.Y-last.Y); rem > 0.005 {
				pts = append(pts, to)
				distM += rem / 100.0 * e.mapSpanM()
			}
			return pts, distM
		}
	}

	if pts, distM, ok := e.routeCustomDijkstra(from, to, drive, closedTargets); ok {
		return pts, distM
	}

	distPct := math.Hypot(to.X-from.X, to.Y-from.Y)
	distM := distPct / 100.0 * e.mapSpanM()
	return []Point{from, to}, distM
}

func (e *Engine) routeCustomDijkstra(from Point, to Point, drive bool, closedTargets map[string]bool) ([]Point, float64, bool) {
	s := &e.snapshot.State
	if len(s.CustomConnections) == 0 || len(s.CustomElements) == 0 {
		return nil, 0, false
	}

	nodeIdx := make(map[string]int, len(s.CustomElements))
	nodes := make([]Point, 0, len(s.CustomElements))
	for _, el := range s.CustomElements {
		if closedTargets[el.ID] || el.Kind == "RUNWAY" {
			continue
		}
		nodeIdx[el.ID] = len(nodes)
		nodes = append(nodes, Point{X: el.X, Y: el.Y})
	}
	if len(nodes) < 2 {
		return nil, 0, false
	}

	type adjEdge struct {
		to   int
		dist float64
		pts  []Point
	}
	adj := make([][]adjEdge, len(nodes))
	hasTypedAirfield := false
	for _, c := range s.CustomConnections {
		if c.RoadType == "service" || c.RoadType == "taxi" || c.RoadType == "pedestrian" {
			hasTypedAirfield = true
			break
		}
	}

	for _, c := range s.CustomConnections {
		if (c.Closed != nil && *c.Closed) || closedTargets[c.ID] || c.Kind == "RUNWAY" {
			continue
		}
		if hasTypedAirfield {
			if c.RoadType == "runway" || c.RoadType == "taxi" {
				continue
			}
			if drive && c.RoadType == "pedestrian" {
				continue
			}
		} else if c.RoadType == "runway" {
			continue
		}
		u, okU := nodeIdx[c.From]
		v, okV := nodeIdx[c.To]
		if !okU || !okV || u == v {
			continue
		}
		var fwdPts []Point
		fwdPts = append(fwdPts, nodes[u])
		fwdPts = append(fwdPts, c.Points...)
		fwdPts = append(fwdPts, nodes[v])

		distM := emergencyPathMeters(fwdPts)
		if distM <= 0 {
			distM = 1.0
		}

		revPts := make([]Point, len(fwdPts))
		for i := range fwdPts {
			revPts[i] = fwdPts[len(fwdPts)-1-i]
		}
		adj[u] = append(adj[u], adjEdge{to: v, dist: distM, pts: fwdPts[1:]})
		adj[v] = append(adj[v], adjEdge{to: u, dist: distM, pts: revPts[1:]})
	}

	closestConnected := func(p Point) (int, float64) {
		best, bestD := -1, math.Inf(1)
		for i, np := range nodes {
			if len(adj[i]) == 0 {
				continue
			}
			if d := math.Hypot(np.X-p.X, np.Y-p.Y); d < bestD {
				best, bestD = i, d
			}
		}
		return best, bestD
	}

	startNode, startOff := closestConnected(from)
	endNode, endOff := closestConnected(to)
	if startNode < 0 || endNode < 0 {
		return nil, 0, false
	}
	if startNode == endNode {
		// Node's computeCustomAirfieldRoute returns a single vertex when both
		// endpoints snap to the same graph vertex.
		if startOff < 1e-6 && endOff < 1e-6 {
			return []Point{nodes[startNode]}, 0, true
		}
		pts := []Point{from}
		if startOff > 0.05 {
			pts = append(pts, nodes[startNode])
		}
		if emergencyPathMeters([]Point{pts[len(pts)-1], to}) > 0.01 || len(pts) == 0 {
			pts = append(pts, to)
		}
		return pts, metersBetween(from, nodes[startNode]) + metersBetween(to, nodes[endNode]), true
	}

	dist := make([]float64, len(nodes))
	prevNode := make([]int, len(nodes))
	prevEdgePts := make([][]Point, len(nodes))
	visited := make([]bool, len(nodes))
	for i := range dist {
		dist[i] = math.Inf(1)
		prevNode[i] = -1
	}
	dist[startNode] = 0

	for step := 0; step < len(nodes); step++ {
		u := -1
		best := math.Inf(1)
		for i := range nodes {
			if !visited[i] && dist[i] < best {
				best = dist[i]
				u = i
			}
		}
		if u < 0 || u == endNode {
			break
		}
		visited[u] = true
		for _, ed := range adj[u] {
			if nd := dist[u] + ed.dist; nd < dist[ed.to] {
				dist[ed.to] = nd
				prevNode[ed.to] = u
				prevEdgePts[ed.to] = ed.pts
			}
		}
	}
	if math.IsInf(dist[endNode], 0) {
		return nil, 0, false
	}

	var segs [][]Point
	for cur := endNode; cur != startNode && prevNode[cur] >= 0; cur = prevNode[cur] {
		segs = append(segs, prevEdgePts[cur])
	}
	pts := []Point{from}
	if startOff > 0.05 {
		pts = append(pts, nodes[startNode])
	}
	for i := len(segs) - 1; i >= 0; i-- {
		pts = append(pts, segs[i]...)
	}
	if endOff > 0.005 {
		pts = append(pts, to)
	}
	totalM := dist[endNode] + metersBetween(from, nodes[startNode]) + metersBetween(to, nodes[endNode])
	return pts, totalM, true
}

func (e *Engine) returnToBaseWaypoints(w Worker) []Point {
	if fac, ok := e.findFacility(w.BaseID); ok {
		wp, _ := e.routeToPoint(Point{X: w.X, Y: w.Y}, Point{X: fac.X, Y: fac.Y}, w.Vehicle == "APRON_VEHICLE")
		return wp
	}
	return []Point{{X: w.X, Y: w.Y}}
}

func (e *Engine) isWorkerInZone(w Worker, z EmergencyZone) bool {
	return inEmergencyZone(z, Point{X: w.X, Y: w.Y}, svoRunwayMidY)
}

// svoFacilities mirrors REAL_SVO_FACILITIES from src/constants/index.ts.
func svoFacilities() []AirportElement {
	out := make([]AirportElement, 0, len(core.SVO.Data.Facilities))
	for _, f := range core.SVO.Data.Facilities {
		kind := "DUTY_STATION"
		if f.Type == "HANGAR" {
			kind = "HANGAR_BASE"
		}
		out = append(out, AirportElement{ID: f.ID, Label: f.Name, Code: f.Code, Kind: kind, X: f.X, Y: f.Y})
	}
	return out
}

// extractCustomFacilities mirrors extractCustomFacilities() from
// src/services/airfieldGraph.ts.
func extractCustomFacilities(elements []AirportElement) []AirportElement {
	facs := make([]AirportElement, 0)
	for _, e := range elements {
		if e.Kind != "DUTY_STATION" && e.Kind != "HANGAR" && e.Kind != "PARKING" {
			continue
		}
		code := e.Code
		if code == "" {
			code = e.Label
		}
		if code == "" {
			switch e.Kind {
			case "DUTY_STATION":
				code = "ПТО"
			case "HANGAR":
				code = "АК"
			default:
				code = "Автопарк"
			}
		}
		kind := "DUTY_STATION"
		switch e.Kind {
		case "HANGAR":
			kind = "HANGAR_BASE"
		case "PARKING":
			kind = "PARKING"
		}
		facs = append(facs, AirportElement{
			ID: e.ID, Label: e.Label, Code: code, Kind: kind, X: e.X, Y: e.Y,
		})
	}
	if len(facs) > 0 {
		return facs
	}
	for _, e := range elements {
		if e.Kind == "STAND" {
			return []AirportElement{{
				ID: "BASE_CUSTOM_AUTO", Label: "Дежурный пункт перрона", Code: "ПТО",
				Kind: "DUTY_STATION", X: e.X, Y: e.Y,
			}}
		}
	}
	if len(elements) > 0 {
		first := elements[0]
		return []AirportElement{{
			ID: "BASE_CUSTOM_MAIN", Label: "Главный пункт полигона", Code: "ПТО-1",
			Kind: "DUTY_STATION", X: first.X, Y: first.Y,
		}}
	}
	return svoFacilities()
}

// activeFacilities is ShiftEngine.activeFacilities: extracted facilities on a
// custom airfield with elements, otherwise the SVO facilities.
func (e *Engine) activeFacilities() []AirportElement {
	s := &e.snapshot.State
	if s.AirfieldMode == "CUSTOM" && len(s.CustomElements) > 0 {
		return extractCustomFacilities(s.CustomElements)
	}
	return svoFacilities()
}

func finiteMeters(v float64) bool {
	return !math.IsInf(v, 0) && !math.IsNaN(v)
}

func toCorePoint(p Point) core.Point {
	return core.Point{X: p.X, Y: p.Y}
}

func fromCorePoints(pts []core.Point) []Point {
	out := make([]Point, len(pts))
	for i, p := range pts {
		out[i] = Point{X: p.X, Y: p.Y}
	}
	return out
}

// svoWaypointsFrom mirrors svoWaypointsFrom() from src/services/dijkstra.ts.
func (e *Engine) svoWaypointsFrom(p Point, targetID string, mode core.Mode) []Point {
	r := core.SVO.RouteFromPointMode(toCorePoint(p), targetID, mode)
	if !finiteMeters(r.DistanceMeters) {
		return nil
	}
	return fromCorePoints(r.Waypoints)
}

// waypointsForNodePath mirrors getWaypointsForNodePath() from dijkstra.ts.
func waypointsForNodePath(start Point, nodePath []string) []Point {
	pts := []Point{start}
	for _, id := range nodePath {
		if c, ok := core.SVO.Coord(id); ok {
			pts = append(pts, Point{X: c.X, Y: c.Y})
		}
	}
	if len(pts) == 1 {
		pts = append(pts, Point{X: start.X + 0.001, Y: start.Y + 0.001})
	}
	return pts
}

func joinWaypoints(a, b []Point) []Point {
	out := append([]Point(nil), a...)
	for _, q := range b {
		if len(out) == 0 {
			out = append(out, q)
			continue
		}
		last := out[len(out)-1]
		if math.Hypot(q.X-last.X, q.Y-last.Y) > 0.01 {
			out = append(out, q)
		}
	}
	return out
}

func svoEdgeKey(a, b string) string {
	if a < b {
		return a + "|" + b
	}
	return b + "|" + a
}

// isMtkRunning mirrors isMtkRunning() from dijkstra.ts: the tunnel train runs
// unless a walk closure covers a tunnel edge.
func (e *Engine) isMtkRunning() bool {
	ends, ok := core.SVO.TunnelEnds()
	if !ok {
		return false
	}
	closed := e.activeClosedTargets(false)
	return !closed[svoEdgeKey(ends[0], ends[1])]
}

// svoDriverHomeWaypoints mirrors svoDriverHomeWaypoints() from dijkstra.ts.
func (e *Engine) svoDriverHomeWaypoints(p Point, homeID string) []Point {
	drive := core.SVO.RouteFromPointMode(toCorePoint(p), homeID, core.Drive)
	if finiteMeters(drive.DistanceMeters) {
		return fromCorePoints(drive.Waypoints)
	}
	ends, hasTunnel := core.SVO.TunnelEnds()
	if !hasTunnel {
		return e.svoWaypointsFrom(p, homeID, core.Walk)
	}
	type crossing struct {
		walk  core.Route
		ride  core.Route
		to    string
		total float64
	}
	crossings := make([]crossing, 0, 2)
	for _, pair := range [][2]string{{ends[0], ends[1]}, {ends[1], ends[0]}} {
		walk := core.SVO.RouteFromPointMode(toCorePoint(p), pair[0], core.Walk)
		ride := core.SVO.RouteBetweenMode(pair[1], homeID, core.Drive)
		total := walk.DistanceMeters + ride.DistanceMeters
		if finiteMeters(total) && !walk.HasTunnel {
			crossings = append(crossings, crossing{walk: walk, ride: ride, to: pair[1], total: total})
		}
	}
	sort.SliceStable(crossings, func(i, j int) bool { return crossings[i].total < crossings[j].total })
	if len(crossings) == 0 || !e.isMtkRunning() {
		return e.svoWaypointsFrom(p, homeID, core.Walk)
	}
	c := crossings[0]
	b, _ := core.SVO.Coord(c.to)
	second := waypointsForNodePath(Point{X: b.X, Y: b.Y}, c.ride.NodePath)
	return joinWaypoints(fromCorePoints(c.walk.Waypoints), second)
}

// buildReturnWaypoints mirrors ShiftEngine.buildReturnWaypoints().
func (e *Engine) buildReturnWaypoints(w Worker, homeID string) []Point {
	s := &e.snapshot.State
	var parking *VehicleParking
	if w.BorrowedVehicleFrom != "" {
		for i := range s.VehiclePool {
			if s.VehiclePool[i].ID == w.BorrowedVehicleFrom {
				p := s.VehiclePool[i]
				parking = &p
				break
			}
		}
	}
	here := Point{X: w.X, Y: w.Y}
	if s.AirfieldMode == "CUSTOM" && len(s.CustomElements) > 0 {
		if parking != nil {
			pts, _, ok := e.routeCustomDijkstra(here, Point{X: parking.X, Y: parking.Y}, true, e.activeClosedTargets(true))
			if ok && len(pts) >= 2 {
				return pts
			}
		}
		return e.customReturnToBaseWaypoints(w)
	}
	if parking != nil {
		back := e.svoWaypointsFrom(here, parking.ID, core.Drive)
		if len(back) >= 2 {
			return back
		}
		return e.svoWaypointsFrom(here, parking.ID, core.Walk)
	}
	if w.Vehicle == "APRON_VEHICLE" {
		return e.svoDriverHomeWaypoints(here, homeID)
	}
	return e.svoWaypointsFrom(here, homeID, core.Walk)
}

// customReturnToBaseWaypoints mirrors getCustomReturnToBaseWaypoints().
func (e *Engine) customReturnToBaseWaypoints(w Worker) []Point {
	s := &e.snapshot.State
	target := Point{X: w.X, Y: w.Y}
	if w.DutyStandID != nil && *w.DutyStandID != "" {
		for _, el := range s.CustomElements {
			if el.ID == *w.DutyStandID {
				target = Point{X: el.X, Y: el.Y}
				break
			}
		}
	} else {
		facs := extractCustomFacilities(s.CustomElements)
		var base *AirportElement
		for i := range facs {
			if facs[i].ID == w.BaseID {
				base = &facs[i]
				break
			}
		}
		if base == nil && len(facs) > 0 {
			base = &facs[0]
		}
		if base != nil {
			target = Point{X: base.X, Y: base.Y}
		}
	}
	pts, _, ok := e.routeCustomDijkstra(Point{X: w.X, Y: w.Y}, target, true, e.activeClosedTargets(true))
	if !ok {
		return nil
	}
	return pts
}

// isMtkSegment mirrors isMtkSegment() from dijkstra.ts.
func isMtkSegment(a, b Point) bool {
	ends, ok := core.SVO.TunnelEnds()
	if !ok {
		return false
	}
	n, okN := core.SVO.Coord(ends[0])
	s, okS := core.SVO.Coord(ends[1])
	if !okN || !okS || math.Hypot(a.X-b.X, a.Y-b.Y) < 0.05 {
		return false
	}
	onLine := func(p Point) bool {
		ax, ay := n.X*core.MPerPctX, n.Y*core.MPerPctY
		bx, by := s.X*core.MPerPctX, s.Y*core.MPerPctY
		qx, qy := p.X*core.MPerPctX, p.Y*core.MPerPctY
		l2 := (bx-ax)*(bx-ax) + (by-ay)*(by-ay)
		if l2 == 0 {
			return false
		}
		t := ((qx-ax)*(bx-ax) + (qy-ay)*(by-ay)) / l2
		return t >= -0.001 && t <= 1.001 &&
			math.Hypot(qx-(ax+t*(bx-ax)), qy-(ay+t*(by-ay))) < 3
	}
	return onLine(a) && onLine(b)
}

// mtkSegmentPctPerSec mirrors mtkSegmentPctPerSec() from dijkstra.ts.
func mtkSegmentPctPerSec() float64 {
	ends, ok := core.SVO.TunnelEnds()
	if !ok {
		return 0
	}
	n, okN := core.SVO.Coord(ends[0])
	s, okS := core.SVO.Coord(ends[1])
	if !okN || !okS {
		return 0
	}
	trainMin := 4.0/2.0 + 2010.0/13.0/60.0
	return math.Hypot(n.X-s.X, n.Y-s.Y) / (trainMin * 60.0)
}

// ---------------------------------------------------------------------------
// Патрулирование свободных сотрудников (getSvoPatrolWaypoints / getCustomPatrolWaypoints)
// ---------------------------------------------------------------------------

var (
	svoNorthPatrolTargets = buildSvoPatrolTargets(true)
	svoSouthPatrolTargets = buildSvoPatrolTargets(false)
)

func buildSvoPatrolTargets(north bool) []string {
	var chosen []core.Point
	out := make([]string, 0)
	for _, n := range core.SVO.Data.Nodes {
		if n.Type != "STAND" || (n.Y < svoRunwayMidY) != north {
			continue
		}
		ok := true
		for _, c := range chosen {
			if math.Hypot((c.X-n.X)*40, (c.Y-n.Y)*28) < 220 {
				ok = false
				break
			}
		}
		if ok {
			chosen = append(chosen, core.Point{X: n.X, Y: n.Y})
			out = append(out, n.ID)
		}
	}
	return out
}

func graphCoord(id string) (core.Point, bool) {
	for _, n := range core.SVO.Data.Nodes {
		if n.ID == id {
			return core.Point{X: n.X, Y: n.Y}, true
		}
	}
	for _, f := range core.SVO.Data.Facilities {
		if f.ID == id {
			return core.Point{X: f.X, Y: f.Y}, true
		}
	}
	return core.Point{}, false
}

// nearestRoadStartNode повторяет выбор ближайшего конца ребра из attachToSvoGraph().
func nearestRoadStartNode(p Point, drive bool) string {
	px, py := p.X*core.MPerPctX, p.Y*core.MPerPctY
	best := ""
	bestOff := math.Inf(1)
	bestMeters := math.Inf(1)
	for _, e := range core.SVO.Data.Edges {
		if drive && e.Type == "TUNNEL" {
			continue
		}
		a, okA := graphCoord(e.From)
		b, okB := graphCoord(e.To)
		if !okA || !okB {
			continue
		}
		ax, ay := a.X*core.MPerPctX, a.Y*core.MPerPctY
		bx, by := b.X*core.MPerPctX, b.Y*core.MPerPctY
		l2 := (bx-ax)*(bx-ax) + (by-ay)*(by-ay)
		t := 0.0
		if l2 > 0 {
			t = math.Max(0, math.Min(1, ((px-ax)*(bx-ax)+(py-ay)*(by-ay))/l2))
		}
		off := math.Hypot(px-(ax+t*(bx-ax)), py-(ay+t*(by-ay)))
		if off > bestOff {
			continue
		}
		if off == bestOff && best != "" {
			continue
		}
		fromM := e.Distance * t
		toM := e.Distance * (1 - t)
		if fromM <= toM {
			best, bestOff, bestMeters = e.From, off, fromM
		} else {
			best, bestOff, bestMeters = e.To, off, toM
		}
		_ = bestMeters
	}
	if best == "" {
		// fallback: ближайший узел графа
		bestD := math.Inf(1)
		for _, n := range core.SVO.Data.Nodes {
			if d := math.Hypot(n.X-p.X, n.Y-p.Y); d < bestD {
				bestD, best = d, n.ID
			}
		}
	}
	return best
}

func (e *Engine) pickNearbyPatrolTargetID(baseID, fromNodeID string) string {
	var pool []string
	switch baseID {
	case "PTO_1", "PARKING_1", "AK_4", "AK_1":
		pool = svoNorthPatrolTargets
	case "PTO_2", "PARKING_2":
		pool = svoSouthPatrolTargets
	}
	from, okFrom := graphCoord(fromNodeID)
	if len(pool) == 0 || !okFrom {
		if len(pool) > 0 {
			return pool[int(e.rand()*float64(len(pool)))]
		}
		return "STAND_B12"
	}
	type nearRow struct {
		id string
		d  float64
	}
	near := make([]nearRow, 0, len(pool))
	for _, id := range pool {
		if id == fromNodeID {
			continue
		}
		c, ok := graphCoord(id)
		if !ok {
			continue
		}
		near = append(near, nearRow{id: id, d: math.Hypot((c.X-from.X)*40, (c.Y-from.Y)*28)})
	}
	sort.SliceStable(near, func(i, j int) bool { return near[i].d < near[j].d })
	if len(near) > 3 {
		near = near[:3]
	}
	if len(near) == 0 {
		if len(pool) > 0 {
			return pool[int(e.rand()*float64(len(pool)))]
		}
		return "STAND_B12"
	}
	return near[int(e.rand()*float64(len(near)))].id
}

func (e *Engine) svoPatrolWaypoints(w Worker) []Point {
	mode := core.Walk
	if w.Vehicle == "APRON_VEHICLE" && w.CarAtMtk == "" {
		mode = core.Drive
	}
	here := Point{X: w.X, Y: w.Y}
	fromNode := nearestRoadStartNode(here, mode == core.Drive)
	targetID := e.pickNearbyPatrolTargetID(w.BaseID, fromNode)
	r := core.SVO.RouteFromPointMode(toCorePoint(here), targetID, mode)
	if !finiteMeters(r.DistanceMeters) || r.HasTunnel {
		return nil
	}
	return fromCorePoints(r.Waypoints)
}

func (e *Engine) customPatrolWaypoints(w Worker) []Point {
	s := &e.snapshot.State
	elements := s.CustomElements
	connections := s.CustomConnections
	var stands []AirportElement
	for _, el := range elements {
		if el.Kind == "STAND" {
			stands = append(stands, el)
		}
	}
	roads := make([]AirportConnection, 0, len(connections))
	for _, c := range connections {
		if c.Closed != nil && *c.Closed {
			continue
		}
		if c.Kind == "ROAD" || c.RoadType == "service" || c.RoadType == "pedestrian" {
			roads = append(roads, c)
		}
	}
	if len(stands) == 0 || len(roads) == 0 {
		return nil
	}
	base := AirportElement{X: w.X, Y: w.Y}
	for _, el := range elements {
		if el.ID == w.BaseID {
			base = el
			break
		}
	}
	maxBaseDist := 22.0
	isCustomAirfield := len(elements) > 50 || len(connections) > 100
	if !isCustomAirfield {
		for _, e := range elements {
			if e.ID == "TERM_MAIN" {
				isCustomAirfield = true
				break
			}
		}
	}
	if isCustomAirfield {
		maxBaseDist = 60
	}
	type row struct {
		el           AirportElement
		distFromBase float64
		distFromW    float64
	}
	var local, fallback []row
	for _, st := range stands {
		dBase := math.Hypot(st.X-base.X, st.Y-base.Y)
		dWork := math.Hypot(st.X-w.X, st.Y-w.Y)
		if dWork <= 1.5 {
			continue
		}
		r := row{el: st, distFromBase: dBase, distFromW: dWork}
		fallback = append(fallback, r)
		if dBase <= maxBaseDist {
			local = append(local, r)
		}
	}
	sort.SliceStable(local, func(i, j int) bool { return local[i].distFromW < local[j].distFromW })
	sort.SliceStable(fallback, func(i, j int) bool { return fallback[i].distFromBase < fallback[j].distFromBase })
	preferred := local
	if len(preferred) == 0 {
		preferred = fallback
	}
	// Патрульные связи передаём как отдельный срез, чтобы routeCustomDijkstra
	// не отфильтровал пешеходные участки по типу связи.
	saved := s.CustomConnections
	s.CustomConnections = roads
	defer func() { s.CustomConnections = saved }()
	type cand struct {
		pts []Point
	}
	cands := make([]cand, 0, 3)
	for _, target := range preferred {
		if len(cands) >= 3 {
			break
		}
		pts, _, ok := e.routeCustomDijkstra(Point{X: w.X, Y: w.Y}, Point{X: target.el.X, Y: target.el.Y}, true, map[string]bool{})
		if ok && len(pts) >= 2 {
			cands = append(cands, cand{pts: pts})
		}
	}
	if len(cands) == 0 {
		return nil
	}
	return cands[int(e.rand()*float64(len(cands)))].pts
}

func (e *Engine) patrolWaypointsFor(w Worker) []Point {
	s := &e.snapshot.State
	if s.AirfieldMode == "CUSTOM" && len(s.CustomElements) > 0 {
		return e.customPatrolWaypoints(w)
	}
	return e.svoPatrolWaypoints(w)
}
