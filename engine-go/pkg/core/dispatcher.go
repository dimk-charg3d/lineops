package core

import (
	"math"
	"sort"
	"time"
)

// Надбавка за приоритет — как PRIORITY_BONUS и SLA_FIRST_BONUS в src/core/dispatcher.ts
var priorityBonus = map[PriorityMode]map[TaskPriority]float64{
	PriorityFirst: {PriorityAOG: 20000, PriorityURGENT: 8000, PriorityROUTINE: 0},
	// Меньше шага яруса (TierGap): вызов, успевающий в норматив, не уступает опаздывающему AOG
	SLAFirst: {PriorityAOG: 300, PriorityURGENT: 120, PriorityROUTINE: 0},
}

// DefaultSLAMin норматив прибытия к борту
const DefaultSLAMin = 15.0

// PlanOptions параметры расчёта
type PlanOptions struct {
	Weather          WeatherMode
	PriorityMode     PriorityMode   // пусто — PriorityFirst
	DayPart          DayPart        // DAY или NIGHT (пусто — DAY или вычисляется из SimTime)
	SimTime          time.Time      // для автоматического расчёта времени суток (день / ночь)
	StandGroupQuotas map[string]int // лимиты одновременно выполняемых задач по группам стоянок (B, C, D, E, F)
	Graph            *AirfieldGraph
}

// TaskSlot свободное место в бригаде вызова
type TaskSlot struct {
	Task        *OtoTask
	SlotIndex   int
	RequiredCat CategoryCode
}

// AuditChoice проверяет назначение слота: выбранный не хуже любого допущенного кандидата
// по шкале «уровень, затем ETA» (с допуском 0,05 мин)
func AuditChoice(reqCat CategoryCode, slaLimit float64, chosen AssignedMember, alternatives []AssignedMember) ChoiceAudit {
	chosenKey := CandidateKey(reqCat, chosen.CategoryCode, chosen.EtaMinutes, slaLimit)
	best, bestKey, pool := chosen, chosenKey, 1
	for _, m := range alternatives {
		if m.WorkerID == chosen.WorkerID || !OverqualAllowed(reqCat, m.CategoryCode) {
			continue
		}
		pool++
		if k := CandidateKey(reqCat, m.CategoryCode, m.EtaMinutes, slaLimit); k < bestKey {
			best, bestKey = m, k
		}
	}
	return ChoiceAudit{
		OK:             chosenKey <= bestKey+0.05,
		ChosenETA:      chosen.EtaMinutes,
		BestETA:        best.EtaMinutes,
		BestWorkerName: best.WorkerName,
		CandidateCount: pool,
	}
}

// ComputeDispatchPlan глобальное назначение: свободные места всех бригад против всех
// свободных сотрудников — одна задача о назначениях, решаемая венгерским алгоритмом.
// Стоимость лексикографическая: −приоритет, уровень кандидата, ETA и tie-break по
// нагрузке (вес меньше 0,1 мин на всю матрицу — не перевешивает реальную разницу ETA).
// Входные данные не меняются; порядок входа на результат не влияет.
func ComputeDispatchPlan(tasks []*OtoTask, workers []*Worker, opts PlanOptions) *DispatchPlan {
	start := time.Now()
	g := opts.Graph
	if g == nil {
		g = SVO
	}
	bonus := priorityBonus[opts.PriorityMode]
	if bonus == nil {
		bonus = priorityBonus[PriorityFirst]
	}

	dp := opts.DayPart
	if dp == "" && !opts.SimTime.IsZero() {
		dp = DayPartAtTime(opts.SimTime)
	}
	if dp == "" {
		dp = DayPartDay
	}
	ws := CombinedWeatherProfile(opts.Weather, dp)

	tasks = append([]*OtoTask(nil), tasks...)
	sort.SliceStable(tasks, func(i, j int) bool {
		if !tasks[i].CreatedAt.Equal(tasks[j].CreatedAt) {
			return tasks[i].CreatedAt.Before(tasks[j].CreatedAt)
		}
		return tasks[i].ID < tasks[j].ID
	})
	workers = append([]*Worker(nil), workers...)
	sort.SliceStable(workers, func(i, j int) bool { return workers[i].ID < workers[j].ID })

	// Подсчёт свободных сотрудников вне оперативного резерва
	freeNonReserve := 0
	for _, w := range workers {
		if !w.IsReserve && (w.Status == StatusAvailable || w.Status == StatusReturning) {
			freeNonReserve++
		}
	}

	// Учёт квот по группам стоянок (B, C, D, E, F)
	allowedTasks := make(map[string]bool)
	groupTaskCount := make(map[string]int)
	for _, t := range tasks {
		if t.Status == TaskDone || t.Status == TaskCancelled {
			continue
		}
		group := StandGroupOf(t.StandID)
		if opts.StandGroupQuotas != nil {
			if maxAllowed, ok := opts.StandGroupQuotas[group]; ok && maxAllowed > 0 {
				if groupTaskCount[group] >= maxAllowed {
					continue // квота на эту группу стоянок исчерпана
				}
			}
		}
		groupTaskCount[group]++
		allowedTasks[t.ID] = true
	}

	var slots []TaskSlot
	for _, t := range tasks {
		if t.Status == TaskDone || t.Status == TaskCancelled {
			continue
		}
		if _, ok := g.Stand(t.StandID); !ok {
			continue // стоянки нет на карте — вызов останется в неназначенных
		}
		if !allowedTasks[t.ID] {
			continue // задача не проходит по квоте группы стоянок
		}
		for i, cat := range t.OpenSlots() {
			slots = append(slots, TaskSlot{Task: t, SlotIndex: len(t.Crew) + i, RequiredCat: cat})
		}
	}

	plan := &DispatchPlan{
		Assignments: []DispatchAssignment{},
		Unassigned:  []string{},
		Escalations: make(map[string]*Escalation),
	}
	rows, cols := len(slots), len(workers)
	if rows > 0 && cols > 0 {
		standIdx := make(map[string]int, 16)
		slotStandIdx := make([]int, rows)
		for i, s := range slots {
			si, ok := standIdx[s.Task.StandID]
			if !ok {
				si = len(standIdx)
				standIdx[s.Task.StandID] = si
			}
			slotStandIdx[i] = si
		}
		numStands := len(standIdx)

		cost := make([]float64, rows*cols)
		etas := make([]ETA, rows*cols)
		origins := make([]originPair, cols)
		originsComputed := make([]bool, cols)
		etaCache := make([]ETA, numStands*cols)
		etaComputed := make([]bool, numStands*cols)

		for i, s := range slots {
			si := slotStandIdx[i]
			sla := slaOf(s.Task)
			rowOffset := i * cols
			sStandID := s.Task.StandID
			sPriorityBonus := bonus[s.Task.Priority]
			sRequiredCat := s.RequiredCat
			sTask := s.Task
			invRows := TieBudget / float64(rows)

			for j, w := range workers {
				idx := rowOffset + j
				if !CanServe(w, sTask, sRequiredCat) {
					cost[idx] = InfCost
					continue
				}
				// Проверка правил усталости (FRMS)
				if canAssign, _ := CanAssignWorker(w, sTask); !canAssign {
					cost[idx] = InfCost
					continue
				}
				// Проверка правил оперативного резерва
				if !CanDispatchReserveTechnician(w, sTask.Priority, freeNonReserve) {
					cost[idx] = InfCost
					continue
				}

				cIdx := si*cols + j
				if !etaComputed[cIdx] {
					if !originsComputed[j] {
						origins[j] = g.originsOf(w.Position)
						originsComputed[j] = true
					}
					etaCache[cIdx] = g.etaFromProfile(origins[j], w.HasVehicle, sStandID, ws)
					etaComputed[cIdx] = true
				}
				eta := etaCache[cIdx]
				etas[idx] = eta
				if math.IsInf(eta.Minutes, 1) {
					cost[idx] = InfCost
					continue
				}
				fatigue := math.Min(float64(w.ShiftTasksDone), FatigueCap) / FatigueCap
				tie := fatigue * 0.5 * invRows

				// Бонус пред-резерва (lookahead reservation)
				reserveBonus := 0.0
				if sTask.ReservedWorkerID != "" && sTask.ReservedWorkerID == w.ID {
					reserveBonus = 50.0 // преимущество закреплённому специалисту
				}

				cost[idx] = CandidateKey(sRequiredCat, w.CategoryCode, eta.Minutes, sla) + tie - sPriorityBonus - reserveBonus
			}
		}

		res := HungarianMinCostFlat(cost, rows, cols)
		plan.TotalCost = res.TotalCost
		for i, j := range res.Assignment {
			cIdx := i*cols + j
			if j < 0 || cost[cIdx] >= InfCost {
				continue
			}
			s, w := slots[i], workers[j]
			chosen := AssignedMember{
				WorkerID: w.ID, WorkerName: w.Name, CategoryCode: w.CategoryCode,
				EtaMinutes: etas[cIdx].Minutes, ViaParkingID: etas[cIdx].ViaParkingID,
				Route: g.routePoints(w.Position, w.HasVehicle, s.Task.StandID, etas[cIdx]),
			}
			var alts []AssignedMember
			rowOffset := i * cols
			for k, a := range workers {
				if cost[rowOffset+k] < InfCost {
					alts = append(alts, AssignedMember{
						WorkerID: a.ID, WorkerName: a.Name, CategoryCode: a.CategoryCode,
						EtaMinutes: etas[rowOffset+k].Minutes,
					})
				}
			}
			plan.Assignments = append(plan.Assignments, DispatchAssignment{
				TaskID: s.Task.ID, SlotIndex: s.SlotIndex, RequiredCat: s.RequiredCat,
				AssignedWorker: chosen,
				Audit:          AuditChoice(s.RequiredCat, slaOf(s.Task), chosen, alts),
			})
		}
	}

	filled := map[string]int{}
	for _, a := range plan.Assignments {
		filled[a.TaskID]++
	}
	for _, t := range tasks {
		if t.Status == TaskDone || t.Status == TaskCancelled {
			continue
		}
		if open := len(t.OpenSlots()); open > 0 && filled[t.ID] < open {
			plan.Unassigned = append(plan.Unassigned, t.ID)

			// Формирование эскалации начальнику смены
			busyQualified := 0
			notQualified := 0
			var bestEta *float64
			for _, w := range workers {
				if !OverqualAllowed(t.CategoryCode, w.CategoryCode) || !HasTypeQualification(w, t.AircraftType) {
					notQualified++
					continue
				}
				if w.Status != StatusAvailable && w.Status != StatusReturning {
					busyQualified++
				} else {
					e := g.WorkerETAWithDayPart(w, t.StandID, opts.Weather, dp)
					if !math.IsInf(e.Minutes, 1) {
						if bestEta == nil || e.Minutes < *bestEta {
							val := e.Minutes
							bestEta = &val
						}
					}
				}
			}

			esc := BuildEscalation(EscalationInput{
				SLALimitMinutes: slaOf(t),
				BestEtaMinutes:  bestEta,
				BusyQualified:   busyQualified,
				NotQualified:    notQualified,
			})
			if esc != nil {
				t.Escalation = esc
				plan.Escalations[t.ID] = esc
			}
		}
	}
	plan.DurationMs = float64(time.Since(start).Microseconds()) / 1000
	return plan
}

func slaOf(t *OtoTask) float64 {
	if t.SLALimitMin > 0 {
		return t.SLALimitMin
	}
	return DefaultSLAMin
}
