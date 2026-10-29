package core

import "math"

// VehicleBoardingMin посадка в машину в автопарке, мин (VEHICLE_BOARDING_MIN в TS)
const VehicleBoardingMin = 1.0

// ETA время в пути до стоянки
type ETA struct {
	Minutes        float64 // +Inf — стоянка недостижима
	DistanceMeters float64 // округлено до метра
	Waypoints      []Point
	ViaParkingID   string // пешеход доехал от автопарка на машине
}

// WorkerETA время, за которое сотрудник доберётся до стоянки, с путевыми точками
func (g *AirfieldGraph) WorkerETA(w *Worker, standID string, weather WeatherMode) ETA {
	e := g.etaFrom(g.originOf(w.Position), w.HasVehicle, standID, weather)
	e.Waypoints = g.routePoints(w.Position, standID, e.ViaParkingID)
	return e
}

// etaFrom — числа calculateWorkerToStandEta из src/services/dijkstra.ts (сверяются тестом
// с выгрузкой из TS). Пеший сотрудник может дойти до автопарка и доехать на машине, если
// так быстрее; в каждом автопарке считается свободная машина (учёт машин — у TS-ядра).
// Путевые точки не строятся: при расчёте плана они нужны только назначенным.
func (g *AirfieldGraph) etaFrom(o origin, hasVehicle bool, standID string, weather WeatherMode) ETA {
	ws := ProfileFor(weather)
	dist, tunnel := g.leg(o, standID)
	speed, penalty := ws.PedestrianKmH, 0.0
	if hasVehicle {
		speed, penalty = ws.VehicleKmH, 0.5
		if tunnel {
			speed, penalty = ws.TunnelVehicleKmH, 1.5
		}
	}
	eta := math.Max(0.2, math.Round((dist/(speed*1000/60)+penalty)*10)/10)
	if math.IsInf(dist, 1) {
		eta = math.Inf(1)
	}

	if !hasVehicle {
		walkMpm := ws.PedestrianKmH * 1000 / 60
		bestEta, bestDist, bestID := 0.0, 0.0, ""
		target := g.resolve(standID)
		for _, p := range g.parkings {
			d1, _ := g.leg(o, p.ID)
			d2, tun2 := g.between(g.index[p.ID], target)
			if math.IsInf(d1, 0) || math.IsInf(d2, 0) {
				continue
			}
			drive, start := ws.VehicleKmH, 0.5
			if tun2 {
				drive, start = ws.TunnelVehicleKmH, 1.5
			}
			e := d1/walkMpm + VehicleBoardingMin + d2/(drive*1000/60) + start
			if bestID == "" || e < bestEta {
				bestEta, bestDist, bestID = e, d1+d2, p.ID
			}
		}
		if bestID != "" {
			if viaEta := math.Max(0.2, math.Round(bestEta*10)/10); viaEta < eta {
				return ETA{Minutes: viaEta, DistanceMeters: math.Round(bestDist), ViaParkingID: bestID}
			}
		}
	}
	return ETA{Minutes: eta, DistanceMeters: math.Round(dist)}
}

// routePoints путевые точки маршрута: напрямую или через автопарк
func (g *AirfieldGraph) routePoints(from Point, standID, viaParkingID string) []Point {
	if viaParkingID == "" {
		return g.RouteFromPoint(from, standID).Waypoints
	}
	leg1 := g.RouteFromPoint(from, viaParkingID).Waypoints
	parking, _ := g.Coord(viaParkingID)
	leg2 := g.waypointsFor(parking, g.RouteBetween(viaParkingID, standID).NodePath)
	return append(append([]Point{}, leg1...), leg2[1:]...)
}
