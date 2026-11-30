package core

import "math"

// VehicleBoardingMin посадка в машину в автопарке, мин (getRegulation().vehicleBoardingMin = VEHICLE_BOARDING_MIN в TS)
const VehicleBoardingMin = 10.0 / 60.0

// Межтерминальный переход Шереметьево (АСПП): линия 2010 м, 13 м/с, интервал 4 мин.
// Пеший переезжает поездом: в среднем половина интервала ожидания и поездка (MTK_TRAIN в TS)
const (
	mtkLengthM     = 2010.0
	mtkSpeedMps    = 13.0
	mtkIntervalMin = 4.0
)

// MtkTrainMinutes переезд поездом МТК, мин (~4.6)
func MtkTrainMinutes() float64 { return mtkIntervalMin/2 + mtkLengthM/mtkSpeedMps/60 }

// ETA время в пути до стоянки
type ETA struct {
	Minutes        float64 // +Inf — стоянка недостижима
	DistanceMeters float64 // округлено до метра
	Waypoints      []Point
	ViaParkingID   string // пешеход доехал от автопарка на машине
	// LeavesCarAtMtk своя машина остаётся у этого портала МТК: дальше поездом
	LeavesCarAtMtk string
}

// origins точка старта, привязанная к дороге пешком и на машине: при расчёте плана один
// сотрудник сверяется с десятками стоянок, и проекцию незачем искать каждый раз
type originPair struct{ walk, drive origin }

func (g *AirfieldGraph) originsOf(p Point) originPair {
	return originPair{walk: g.originOf(p, Walk), drive: g.originOf(p, Drive)}
}

// WorkerETA время, за которое сотрудник доберётся до стоянки, с путевыми точками
func (g *AirfieldGraph) WorkerETA(w *Worker, standID string, weather WeatherMode) ETA {
	return g.WorkerETAWithDayPart(w, standID, weather, DayPartDay)
}

// WorkerETAWithDayPart время в пути с учётом погоды и времени суток (день / ночь)
func (g *AirfieldGraph) WorkerETAWithDayPart(w *Worker, standID string, weather WeatherMode, dayPart DayPart) ETA {
	ws := CombinedWeatherProfile(weather, dayPart)
	e := g.etaFromProfile(g.originsOf(w.Position), w.HasVehicle, standID, ws)
	if !math.IsInf(e.Minutes, 1) {
		e.Waypoints = g.routePoints(w.Position, w.HasVehicle, standID, e)
	}
	return e
}

// plan вариант пути без округления — svoPlan в src/services/dijkstra.ts
type plan struct {
	eta, dist float64
	parkingID string
}

// legMinutes время участка: на машине — со стартом 0.5 мин, пешком — тоннель поездом
func (g *AirfieldGraph) legMinutes(dist float64, drive, tunnel bool, ws WeatherProfile) float64 {
	if drive {
		return dist/(ws.VehicleKmH*1000/60) + 0.5
	}
	return g.walkMinutes(dist, tunnel, ws.PedestrianKmH)
}

func (g *AirfieldGraph) walkMinutes(dist float64, tunnel bool, walkKmH float64) float64 {
	inTunnel := 0.0
	train := 0.0
	if tunnel {
		inTunnel, train = math.Min(g.tunnelM, dist), MtkTrainMinutes()
	}
	return (dist-inTunnel)/(walkKmH*1000/60) + train
}

func round1(x float64) float64 { return math.Max(0.2, math.Round(x*10)/10) }

// svoPlan своим ходом напрямую или (пеший) пешком до автопарка и на машине из пула
func (g *AirfieldGraph) svoPlan(os originPair, driving bool, standID string, ws WeatherProfile) plan {
	o := os.walk
	if driving {
		o = os.drive
	}
	dist, tunnel := g.leg(o, standID)
	direct := math.Inf(1)
	if !math.IsInf(dist, 1) {
		direct = g.legMinutes(dist, driving, tunnel, ws)
	}
	if !driving {
		target := g.resolve(standID)
		var best *plan
		for _, p := range g.parkings {
			d1, tun1 := g.leg(os.walk, p.ID)
			d2, _ := g.between(g.index[p.ID], target, Drive)
			if math.IsInf(d1, 0) || math.IsInf(d2, 0) {
				continue
			}
			e := g.walkMinutes(d1, tun1, ws.PedestrianKmH) + VehicleBoardingMin + d2/(ws.VehicleKmH*1000/60) + 0.5
			if best == nil || e < best.eta {
				best = &plan{eta: e, dist: d1 + d2, parkingID: p.ID}
			}
		}
		// Сравнение — по округлённому времени, как видит диспетчер
		if best != nil && round1(best.eta) < round1(direct) {
			return *best
		}
	}
	if math.IsInf(direct, 1) {
		return plan{eta: math.Inf(1), dist: math.Inf(1)}
	}
	return plan{eta: direct, dist: dist}
}

// etaFrom — обратная совместимость по погоде
func (g *AirfieldGraph) etaFrom(os originPair, hasVehicle bool, standID string, weather WeatherMode) ETA {
	return g.etaFromProfile(os, hasVehicle, standID, ProfileFor(weather))
}

// etaFromProfile — числа calculateWorkerToStandEta с произвольным профилем погоды и времени суток
func (g *AirfieldGraph) etaFromProfile(os originPair, hasVehicle bool, standID string, ws WeatherProfile) ETA {
	best := g.svoPlan(os, hasVehicle, standID, ws)
	leaves := ""
	if hasVehicle && math.IsInf(best.eta, 1) && g.hasTunnel {
		for _, pair := range [][2]string{{g.tunnelEnds[0], g.tunnelEnds[1]}, {g.tunnelEnds[1], g.tunnelEnds[0]}} {
			a, b := pair[0], pair[1]
			lead, leadTun := g.leg(os.drive, a)
			if math.IsInf(lead, 1) || leadTun {
				continue
			}
			portal := g.coord[g.index[b]]
			rest := g.svoPlan(g.originsOf(portal), false, standID, ws)
			if math.IsInf(rest.eta, 1) {
				continue
			}
			e := g.legMinutes(lead, true, false, ws) + MtkTrainMinutes() + rest.eta
			if leaves != "" && e >= best.eta {
				continue
			}
			best = plan{eta: e, dist: lead + g.tunnelM + rest.dist, parkingID: rest.parkingID}
			leaves = a
		}
	}
	if math.IsInf(best.eta, 1) {
		return ETA{Minutes: math.Inf(1), DistanceMeters: math.Inf(1)}
	}
	return ETA{Minutes: round1(best.eta), DistanceMeters: math.Round(best.dist), ViaParkingID: best.parkingID, LeavesCarAtMtk: leaves}
}

// routePoints путевые точки маршрута: напрямую, через автопарк или через МТК поездом
func (g *AirfieldGraph) routePoints(from Point, hasVehicle bool, standID string, e ETA) []Point {
	if e.LeavesCarAtMtk != "" {
		other := g.tunnelEnds[0]
		if other == e.LeavesCarAtMtk {
			other = g.tunnelEnds[1]
		}
		lead := g.RouteFromPointMode(from, e.LeavesCarAtMtk, Drive).Waypoints
		portal := g.coord[g.index[other]]
		return append(lead, g.walkOrPark(portal, standID, e.ViaParkingID)...)
	}
	if e.ViaParkingID == "" {
		mode := Walk
		if hasVehicle {
			mode = Drive
		}
		return g.RouteFromPointMode(from, standID, mode).Waypoints
	}
	return g.walkOrPark(from, standID, e.ViaParkingID)
}

func (g *AirfieldGraph) walkOrPark(from Point, standID, viaParkingID string) []Point {
	if viaParkingID == "" {
		return g.RouteFromPointMode(from, standID, Walk).Waypoints
	}
	leg1 := g.RouteFromPointMode(from, viaParkingID, Walk).Waypoints
	parking, _ := g.Coord(viaParkingID)
	leg2 := g.waypointsFor(parking, g.RouteBetweenMode(viaParkingID, standID, Drive).NodePath)
	return append(append([]Point{}, leg1...), leg2[1:]...)
}
