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
	Weather      WeatherMode
	PriorityMode PriorityMode // пусто — PriorityFirst
	Graph        *AirfieldGraph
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

	tasks = append([]*OtoTask(nil), tasks...)
	sort.SliceStable(tasks, func(i, j int) bool {
		if !tasks[i].CreatedAt.Equal(tasks[j].CreatedAt) {
			return tasks[i].CreatedAt.Before(tasks[j].CreatedAt)
		}
		return tasks[i].ID < tasks[j].ID
	})
	workers = append([]*Worker(nil), workers...)
	sort.SliceStable(workers, func(i, j int) bool { return workers[i].ID < workers[j].ID })

	var slots []TaskSlot
	for _, t := range tasks {
		if t.Status == TaskDone || t.Status == TaskCancelled {
			continue
		}
		if _, ok := g.Stand(t.StandID); !ok {
			continue // стоянки нет на карте — вызов останется в неназначенных
		}
		for i, cat := range t.OpenSlots() {
			slots = append(slots, TaskSlot{Task: t, SlotIndex: len(t.Crew) + i, RequiredCat: cat})
		}
	}

	plan := &DispatchPlan{Assignments: []DispatchAssignment{}, Unassigned: []string{}}
	rows, cols := len(slots), len(workers)
	if rows > 0 && cols > 0 {
		cost := make([][]float64, rows)
		etas := make([][]ETA, rows)
		// Проекция на дорогу — одна на сотрудника; ETA зависит только от сотрудника и стоянки,
		// поэтому на бригаду из нескольких мест считается один раз
		origins := make([]*originPair, cols)
		etaCache := map[[2]int]ETA{}
		standIdx := map[string]int{}
		for i, s := range slots {
			cost[i] = make([]float64, cols)
			etas[i] = make([]ETA, cols)
			si, ok := standIdx[s.Task.StandID]
			if !ok {
				si = len(standIdx)
				standIdx[s.Task.StandID] = si
			}
			sla := slaOf(s.Task)
			for j, w := range workers {
				if !CanServe(w, s.Task, s.RequiredCat) {
					cost[i][j] = InfCost
					continue
				}
				eta, ok := etaCache[[2]int{si, j}]
				if !ok {
					if origins[j] == nil {
						o := g.originsOf(w.Position)
						origins[j] = &o
					}
					eta = g.etaFrom(*origins[j], w.HasVehicle, s.Task.StandID, opts.Weather)
					etaCache[[2]int{si, j}] = eta
				}
				etas[i][j] = eta
				if math.IsInf(eta.Minutes, 1) {
					cost[i][j] = InfCost
					continue
				}
				fatigue := math.Min(float64(w.ShiftTasksDone), FatigueCap) / FatigueCap
				tie := fatigue * 0.5 * TieBudget / float64(rows)
				cost[i][j] = CandidateKey(s.RequiredCat, w.CategoryCode, eta.Minutes, sla) + tie - bonus[s.Task.Priority]
			}
		}

		res := HungarianMinCost(cost)
		plan.TotalCost = res.TotalCost
		for i, j := range res.Assignment {
			if j < 0 || cost[i][j] >= InfCost {
				continue
			}
			s, w := slots[i], workers[j]
			chosen := AssignedMember{
				WorkerID: w.ID, WorkerName: w.Name, CategoryCode: w.CategoryCode,
				EtaMinutes: etas[i][j].Minutes, ViaParkingID: etas[i][j].ViaParkingID,
				Route: g.routePoints(w.Position, w.HasVehicle, s.Task.StandID, etas[i][j]),
			}
			var alts []AssignedMember
			for k, a := range workers {
				if cost[i][k] < InfCost {
					alts = append(alts, AssignedMember{WorkerID: a.ID, WorkerName: a.Name, CategoryCode: a.CategoryCode, EtaMinutes: etas[i][k].Minutes})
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
