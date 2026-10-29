// Package engine — смена ОТО во времени: вызовы, назначение бригад, движение к бортам,
// работы и норматив прибытия. Модель упрощена по сравнению с TS-ядром (src/engine/ShiftEngine.ts):
// нет ЗИП, спецтехники, перерывов и времени суток — только то, что нужно, чтобы план
// назначений исполнялся и норматив 15 минут проверялся.
package engine

import (
	"errors"
	"fmt"
	"math"
	"sort"
	"sync"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/pkg/core"
)

// DefaultWorkMin длительность работ у борта, если в вызове не задана
const DefaultWorkMin = 20.0

// State снимок смены
type State struct {
	SimTime        time.Time          `json:"simTime"`
	SimSpeed       float64            `json:"simSpeed"`
	IsPaused       bool               `json:"isPaused"`
	Weather        core.WeatherMode   `json:"weather"`
	PriorityMode   core.PriorityMode  `json:"priorityMode"`
	Workers        []core.Worker      `json:"workers"`
	ActiveTasks    []core.OtoTask     `json:"activeTasks"`
	CompletedTasks int                `json:"completedTasks"`
	CancelledTasks int                `json:"cancelledTasks"`
	SLAViolations  int                `json:"slaViolations"`
	LastPlan       *core.DispatchPlan `json:"lastPlan,omitempty"`
}

// Ошибки команд
var (
	ErrUnknownStand    = errors.New("стоянки нет на карте")
	ErrUnknownTask     = errors.New("вызова нет")
	ErrBadPriority     = errors.New("приоритет: AOG, URGENT или ROUTINE")
	ErrBadCategory     = errors.New("категория: B1, B2 или A")
	ErrBadWeather      = errors.New("погода: CLEAR, RAIN, BLIZZARD, ICE или FOG")
	ErrBadSpeed        = errors.New("скорость от 0,1 до 100")
	ErrDuplicateTaskID = errors.New("вызов с таким id уже есть")
)

// ShiftEngine смена ОТО; безопасна для вызова из нескольких горутин
type ShiftEngine struct {
	mu           sync.RWMutex
	graph        *core.AirfieldGraph
	simTime      time.Time
	simSpeed     float64
	paused       bool
	weather      core.WeatherMode
	priorityMode core.PriorityMode
	workers      map[string]*core.Worker
	tasks        map[string]*core.OtoTask
	nextID       int
	completed    int
	cancelled    int
	slaBreaches  int
	lastPlan     *core.DispatchPlan
}

// New смена на графе g (nil — Шереметьево) с началом в start
func New(g *core.AirfieldGraph, start time.Time) *ShiftEngine {
	if g == nil {
		g = core.SVO
	}
	return &ShiftEngine{
		graph:        g,
		simTime:      start,
		simSpeed:     1,
		weather:      core.WeatherClear,
		priorityMode: core.PriorityFirst,
		workers:      map[string]*core.Worker{},
		tasks:        map[string]*core.OtoTask{},
	}
}

// Graph граф аэродрома смены
func (e *ShiftEngine) Graph() *core.AirfieldGraph { return e.graph }

// AddWorker выводит сотрудника на смену
func (e *ShiftEngine) AddWorker(w core.Worker) error {
	if !core.ValidCategory(w.CategoryCode) {
		return ErrBadCategory
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if w.Status == "" {
		w.Status = core.StatusAvailable
	}
	e.workers[w.ID] = &w
	e.replanLocked()
	return nil
}

// CreateCall принимает вызов: проверяет его, дополняет значения по умолчанию и сразу
// пересчитывает назначения. Возвращает вызов в том виде, как он записан в смену.
func (e *ShiftEngine) CreateCall(t core.OtoTask) (core.OtoTask, error) {
	stand, ok := e.graph.Stand(t.StandID)
	if !ok {
		return core.OtoTask{}, fmt.Errorf("%w: %q", ErrUnknownStand, t.StandID)
	}
	if t.Priority == "" {
		t.Priority = core.PriorityROUTINE
	}
	if !core.ValidPriority(t.Priority) {
		return core.OtoTask{}, ErrBadPriority
	}
	if t.CategoryCode == "" && len(t.RequiredCrew) == 0 {
		t.CategoryCode = core.CatB1
	}
	if t.CategoryCode != "" && !core.ValidCategory(t.CategoryCode) {
		return core.OtoTask{}, ErrBadCategory
	}
	for _, r := range t.RequiredCrew {
		if !core.ValidCategory(r.CategoryCode) || r.Count < 1 || r.Count > 10 {
			return core.OtoTask{}, ErrBadCategory
		}
	}
	if t.AircraftType == "" {
		t.AircraftType = stand.AircraftType
	}
	if t.SLALimitMin <= 0 {
		t.SLALimitMin = core.DefaultSLAMin
	}
	if t.WorkMin <= 0 {
		t.WorkMin = DefaultWorkMin
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	if t.ID == "" {
		e.nextID++
		t.ID = fmt.Sprintf("CALL-%04d", e.nextID)
	} else if _, dup := e.tasks[t.ID]; dup {
		return core.OtoTask{}, ErrDuplicateTaskID
	}
	t.CreatedAt = e.simTime
	t.Status = core.TaskWaiting
	t.Crew, t.ArrivedAt, t.CompletedAt, t.SLABreached, t.ArrivalMin, t.WorkLeftMin = nil, nil, nil, false, 0, 0
	e.tasks[t.ID] = &t
	e.replanLocked()
	return copyTask(e.tasks[t.ID]), nil
}

// CancelCall снимает вызов; бригада освобождается там, где её застала отмена
func (e *ShiftEngine) CancelCall(id string) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	t, ok := e.tasks[id]
	if !ok {
		return ErrUnknownTask
	}
	for _, m := range t.Crew {
		if w := e.workers[m.WorkerID]; w != nil {
			e.release(w)
		}
	}
	t.Status = core.TaskCancelled
	delete(e.tasks, id)
	e.cancelled++
	e.replanLocked()
	return nil
}

// SetWeather меняет погоду: скорости и длительность работ
func (e *ShiftEngine) SetWeather(w core.WeatherMode) error {
	if !core.ValidWeather(w) {
		return ErrBadWeather
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.weather = w
	e.replanLocked()
	return nil
}

// SetSpeed ускорение времени смены
func (e *ShiftEngine) SetSpeed(x float64) error {
	if x < 0.1 || x > 100 || math.IsNaN(x) {
		return ErrBadSpeed
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.simSpeed = x
	return nil
}

// SetPaused пауза
func (e *ShiftEngine) SetPaused(p bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.paused = p
}

// SetPriorityMode режим приоритета (как в регламенте TS)
func (e *ShiftEngine) SetPriorityMode(m core.PriorityMode) error {
	if m != core.PriorityFirst && m != core.SLAFirst {
		return errors.New("режим: PRIORITY или SLA_FIRST")
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	e.priorityMode = m
	e.replanLocked()
	return nil
}

// Advance продвигает смену на dtSec реальных секунд (с учётом ускорения)
func (e *ShiftEngine) Advance(dtSec float64) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.paused || dtSec <= 0 {
		return
	}
	simSec := dtSec * e.simSpeed
	e.simTime = e.simTime.Add(time.Duration(simSec * float64(time.Second)))
	dtMin := simSec / 60

	for _, w := range e.sortedWorkers() {
		if w.Status != core.StatusEnRoute {
			continue
		}
		w.ProgressMin += dtMin
		if w.ProgressMin >= w.RouteMin {
			w.Status = core.StatusOnSite
			if n := len(w.Route); n > 0 {
				w.Position = w.Route[n-1]
			}
			w.Route, w.RouteMin, w.ProgressMin = nil, 0, 0
			if t := e.tasks[w.CurrentTaskID]; t != nil {
				for i := range t.Crew {
					if t.Crew[i].WorkerID == w.ID {
						t.Crew[i].Arrived = true
					}
				}
			}
		} else {
			w.Position = alongRoute(w.Route, w.ProgressMin/w.RouteMin)
		}
	}

	factor := core.ProfileFor(e.weather).WorkFactor
	for _, t := range e.sortedTasks() {
		switch t.Status {
		case core.TaskAssigned:
			if !allArrived(t) {
				continue
			}
			now := e.simTime
			t.ArrivedAt = &now
			t.ArrivalMin = now.Sub(t.CreatedAt).Minutes()
			if t.ArrivalMin > t.SLALimitMin {
				t.SLABreached = true
				e.slaBreaches++
			}
			t.Status = core.TaskInProgress
			t.WorkLeftMin = t.WorkMin * factor
		case core.TaskInProgress:
			t.WorkLeftMin -= dtMin
			if t.WorkLeftMin > 0 {
				continue
			}
			now := e.simTime
			t.CompletedAt, t.WorkLeftMin, t.Status = &now, 0, core.TaskDone
			for _, m := range t.Crew {
				if w := e.workers[m.WorkerID]; w != nil {
					w.ShiftTasksDone++
					e.release(w)
				}
			}
			delete(e.tasks, t.ID)
			e.completed++
		}
	}
	e.replanLocked()
}

// replanLocked считает план для незанятых мест и сразу его исполняет: назначенный
// выезжает к борту. Бригада может набираться по частям — вызов ждёт остальных.
func (e *ShiftEngine) replanLocked() {
	var tasks []*core.OtoTask
	for _, t := range e.tasks {
		if len(t.OpenSlots()) > 0 {
			tasks = append(tasks, t)
		}
	}
	var free []*core.Worker
	for _, w := range e.workers {
		if w.Status == core.StatusAvailable || w.Status == core.StatusReturning {
			free = append(free, w)
		}
	}
	plan := core.ComputeDispatchPlan(tasks, free, core.PlanOptions{Weather: e.weather, PriorityMode: e.priorityMode, Graph: e.graph})
	for _, a := range plan.Assignments {
		t, w := e.tasks[a.TaskID], e.workers[a.AssignedWorker.WorkerID]
		if t == nil || w == nil {
			continue
		}
		t.Crew = append(t.Crew, core.CrewMember{WorkerID: w.ID, CategoryCode: a.RequiredCat})
		w.Status, w.CurrentTaskID = core.StatusEnRoute, t.ID
		w.Route, w.RouteMin, w.ProgressMin = a.AssignedWorker.Route, a.AssignedWorker.EtaMinutes, 0
		if len(t.OpenSlots()) == 0 {
			t.Status = core.TaskAssigned
		}
	}
	e.lastPlan = plan
}

func (e *ShiftEngine) release(w *core.Worker) {
	w.Status, w.CurrentTaskID = core.StatusAvailable, ""
	w.Route, w.RouteMin, w.ProgressMin = nil, 0, 0
}

func allArrived(t *core.OtoTask) bool {
	if len(t.OpenSlots()) > 0 {
		return false
	}
	for _, m := range t.Crew {
		if !m.Arrived {
			return false
		}
	}
	return true
}

// alongRoute точка на ломаной, пройденной на долю f (по длине в метрах)
func alongRoute(route []core.Point, f float64) core.Point {
	if len(route) == 0 {
		return core.Point{}
	}
	seg := func(a, b core.Point) float64 {
		return math.Hypot((b.X-a.X)*core.MPerPctX, (b.Y-a.Y)*core.MPerPctY)
	}
	total := 0.0
	for i := 1; i < len(route); i++ {
		total += seg(route[i-1], route[i])
	}
	left := math.Max(0, math.Min(1, f)) * total
	for i := 1; i < len(route); i++ {
		l := seg(route[i-1], route[i])
		if left <= l && l > 0 {
			k := left / l
			a, b := route[i-1], route[i]
			return core.Point{X: a.X + k*(b.X-a.X), Y: a.Y + k*(b.Y-a.Y)}
		}
		left -= l
	}
	return route[len(route)-1]
}

func (e *ShiftEngine) sortedWorkers() []*core.Worker {
	out := make([]*core.Worker, 0, len(e.workers))
	for _, w := range e.workers {
		out = append(out, w)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func (e *ShiftEngine) sortedTasks() []*core.OtoTask {
	out := make([]*core.OtoTask, 0, len(e.tasks))
	for _, t := range e.tasks {
		out = append(out, t)
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].CreatedAt.Equal(out[j].CreatedAt) {
			return out[i].CreatedAt.Before(out[j].CreatedAt)
		}
		return out[i].ID < out[j].ID
	})
	return out
}

func copyTask(t *core.OtoTask) core.OtoTask {
	c := *t
	c.Crew = append([]core.CrewMember(nil), t.Crew...)
	c.RequiredCrew = append([]core.CrewRequirement(nil), t.RequiredCrew...)
	return c
}

// Snapshot снимок смены: копии, их можно отдавать наружу без блокировки
func (e *ShiftEngine) Snapshot() State {
	e.mu.RLock()
	defer e.mu.RUnlock()
	st := State{
		SimTime: e.simTime, SimSpeed: e.simSpeed, IsPaused: e.paused, Weather: e.weather, PriorityMode: e.priorityMode,
		Workers: []core.Worker{}, ActiveTasks: []core.OtoTask{},
		CompletedTasks: e.completed, CancelledTasks: e.cancelled, SLAViolations: e.slaBreaches, LastPlan: e.lastPlan,
	}
	for _, w := range e.sortedWorkers() {
		c := *w
		c.AircraftTypes = append([]string(nil), w.AircraftTypes...)
		c.Route = append([]core.Point(nil), w.Route...)
		st.Workers = append(st.Workers, c)
	}
	for _, t := range e.sortedTasks() {
		st.ActiveTasks = append(st.ActiveTasks, copyTask(t))
	}
	return st
}
