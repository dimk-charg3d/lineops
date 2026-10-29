package engine

import (
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/pkg/core"
)

var start = time.Date(2026, 10, 29, 6, 0, 0, 0, time.UTC)

func at(t *testing.T, id string) core.Point {
	t.Helper()
	p, ok := core.SVO.Coord(id)
	if !ok {
		t.Fatalf("нет вершины %s", id)
	}
	return p
}

func newShift(t *testing.T, workers ...core.Worker) *ShiftEngine {
	t.Helper()
	e := New(nil, start)
	for _, w := range workers {
		if err := e.AddWorker(w); err != nil {
			t.Fatal(err)
		}
	}
	return e
}

// run продвигает смену минутами симуляции, пока cond не выполнится (не дольше limit мин)
func run(e *ShiftEngine, limit float64, cond func(State) bool) State {
	for m := 0.0; m < limit; m += 0.1 {
		e.Advance(6) // 0,1 мин при ускорении 1
		if s := e.Snapshot(); cond(s) {
			return s
		}
	}
	return e.Snapshot()
}

func taskOf(s State, id string) *core.OtoTask {
	for i := range s.ActiveTasks {
		if s.ActiveTasks[i].ID == id {
			return &s.ActiveTasks[i]
		}
	}
	return nil
}

func nearStand(t *testing.T, from string) string {
	t.Helper()
	w := &core.Worker{Position: at(t, from), HasVehicle: true}
	for _, id := range core.SVO.StandIDs() {
		if eta := core.SVO.WorkerETA(w, id, core.WeatherClear).Minutes; eta < 6 {
			return id
		}
	}
	t.Fatalf("у %s нет стоянки ближе 6 минут", from)
	return ""
}

func TestCall_Lifecycle(t *testing.T) {
	e := newShift(t, core.Worker{ID: "B1-01", Name: "Механик", CategoryCode: core.CatB1, Position: at(t, "PTO_1"), HasVehicle: true})
	stand := nearStand(t, "PTO_1")
	call, err := e.CreateCall(core.OtoTask{StandID: stand, Priority: core.PriorityURGENT, CategoryCode: core.CatB1, WorkMin: 10})
	if err != nil {
		t.Fatal(err)
	}
	if call.ID == "" || call.Status != core.TaskAssigned || len(call.Crew) != 1 || call.AircraftType == "" {
		t.Fatalf("вызов сразу получает бригаду и тип борта со стоянки: %+v", call)
	}
	s := e.Snapshot()
	if w := s.Workers[0]; w.Status != core.StatusEnRoute || w.CurrentTaskID != call.ID || len(w.Route) < 2 {
		t.Fatalf("механик выехал к борту: %+v", w)
	}

	s = run(e, 30, func(s State) bool { tk := taskOf(s, call.ID); return tk != nil && tk.Status == core.TaskInProgress })
	tk := taskOf(s, call.ID)
	if tk == nil || tk.Status != core.TaskInProgress || tk.ArrivalMin <= 0 || tk.SLABreached {
		t.Fatalf("бригада прибыла в норматив и работает: %+v", tk)
	}
	standPos, _ := core.SVO.Coord(stand)
	if p := s.Workers[0].Position; p != standPos {
		t.Errorf("механик у борта: %v, стоянка %v", p, standPos)
	}

	s = run(e, 30, func(s State) bool { return s.CompletedTasks == 1 })
	if s.CompletedTasks != 1 || len(s.ActiveTasks) != 0 || s.SLAViolations != 0 {
		t.Fatalf("вызов закрыт без нарушений: %+v", s)
	}
	if w := s.Workers[0]; w.Status != core.StatusAvailable || w.ShiftTasksDone != 1 || w.CurrentTaskID != "" {
		t.Fatalf("механик снова свободен: %+v", w)
	}
}

func TestSLA_BreachCountedOnce(t *testing.T) {
	// Пешком с дальнего края аэродрома норматив 1 минута не выполнить
	e := newShift(t, core.Worker{ID: "A-01", CategoryCode: core.CatA, Position: at(t, "AK_1")})
	far := core.SVO.StandIDs()[0]
	call, err := e.CreateCall(core.OtoTask{StandID: far, CategoryCode: core.CatA, SLALimitMin: 1, WorkMin: 5})
	if err != nil {
		t.Fatal(err)
	}
	s := run(e, 120, func(s State) bool { return s.CompletedTasks == 1 })
	if s.CompletedTasks != 1 || s.SLAViolations != 1 {
		t.Fatalf("одно нарушение норматива на вызов %s: %+v", call.ID, s)
	}
}

func TestCrew_FillsInPartsAndWorksWhenAllArrive(t *testing.T) {
	stand := nearStand(t, "PTO_1")
	e := newShift(t, core.Worker{ID: "B1-01", CategoryCode: core.CatB1, Position: at(t, "PTO_1"), HasVehicle: true})
	call, err := e.CreateCall(core.OtoTask{StandID: stand, Priority: core.PriorityAOG, RequiredCrew: []core.CrewRequirement{{CategoryCode: core.CatB1, Count: 1}, {CategoryCode: core.CatB2, Count: 1}}, WorkMin: 5})
	if err != nil {
		t.Fatal(err)
	}
	if call.Status != core.TaskWaiting || len(call.Crew) != 1 {
		t.Fatalf("без авионика бригада неполная: %+v", call)
	}
	// Механик доехал, но без авионика работы не начинаются
	s := run(e, 15, func(s State) bool { return s.Workers[0].Status == core.StatusOnSite })
	if tk := taskOf(s, call.ID); tk.Status != core.TaskWaiting {
		t.Fatalf("работы без полной бригады не начинаются: %+v", tk)
	}
	if err := e.AddWorker(core.Worker{ID: "B2-01", CategoryCode: core.CatB2, Position: at(t, "PTO_1"), HasVehicle: true}); err != nil {
		t.Fatal(err)
	}
	if tk := taskOf(e.Snapshot(), call.ID); tk.Status != core.TaskAssigned || len(tk.Crew) != 2 {
		t.Fatalf("авионик добран в бригаду: %+v", tk)
	}
	s = run(e, 30, func(s State) bool { return s.CompletedTasks == 1 })
	if s.CompletedTasks != 1 {
		t.Fatalf("вызов закрыт: %+v", s)
	}
}

func TestCancel_ReleasesCrew(t *testing.T) {
	e := newShift(t, core.Worker{ID: "B1-01", CategoryCode: core.CatB1, Position: at(t, "PTO_2"), HasVehicle: true})
	call, err := e.CreateCall(core.OtoTask{StandID: core.SVO.StandIDs()[0], CategoryCode: core.CatB1})
	if err != nil {
		t.Fatal(err)
	}
	if err := e.CancelCall(call.ID); err != nil {
		t.Fatal(err)
	}
	s := e.Snapshot()
	if len(s.ActiveTasks) != 0 || s.CancelledTasks != 1 || s.Workers[0].Status != core.StatusAvailable {
		t.Fatalf("отмена освобождает бригаду: %+v", s)
	}
	if err := e.CancelCall(call.ID); !errors.Is(err, ErrUnknownTask) {
		t.Errorf("повторная отмена: %v", err)
	}
}

func TestCommands_Validate(t *testing.T) {
	e := newShift(t)
	if _, err := e.CreateCall(core.OtoTask{StandID: "STAND_NOPE"}); !errors.Is(err, ErrUnknownStand) {
		t.Errorf("неизвестная стоянка: %v", err)
	}
	stand := core.SVO.StandIDs()[0]
	if _, err := e.CreateCall(core.OtoTask{StandID: stand, Priority: "LOW"}); !errors.Is(err, ErrBadPriority) {
		t.Errorf("неизвестный приоритет: %v", err)
	}
	if _, err := e.CreateCall(core.OtoTask{StandID: stand, CategoryCode: "C"}); !errors.Is(err, ErrBadCategory) {
		t.Errorf("неизвестная категория: %v", err)
	}
	if _, err := e.CreateCall(core.OtoTask{ID: "X", StandID: stand}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.CreateCall(core.OtoTask{ID: "X", StandID: stand}); !errors.Is(err, ErrDuplicateTaskID) {
		t.Errorf("повтор id: %v", err)
	}
	if err := e.SetWeather("SUNNY"); !errors.Is(err, ErrBadWeather) {
		t.Errorf("неизвестная погода: %v", err)
	}
	if err := e.SetSpeed(0); !errors.Is(err, ErrBadSpeed) {
		t.Errorf("скорость 0: %v", err)
	}
}

func TestPause_StopsTime(t *testing.T) {
	e := newShift(t)
	e.SetPaused(true)
	e.Advance(60)
	if s := e.Snapshot(); !s.SimTime.Equal(start) {
		t.Fatalf("на паузе время стоит: %v", s.SimTime)
	}
}

// Параллельные команды и чтение снимков — без гонок (go test -race)
func TestConcurrentAccess(t *testing.T) {
	e := newShift(t, core.Worker{ID: "B1-01", CategoryCode: core.CatB1, Position: at(t, "PTO_1"), HasVehicle: true})
	stands := core.SVO.StandIDs()
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			for k := 0; k < 20; k++ {
				_, _ = e.CreateCall(core.OtoTask{StandID: stands[(i*20+k)%len(stands)], CategoryCode: core.CatB1})
				e.Advance(1)
				_ = e.Snapshot()
			}
		}(i)
	}
	wg.Wait()
	if s := e.Snapshot(); len(s.ActiveTasks)+s.CompletedTasks != 80 {
		t.Fatalf("все 80 вызовов учтены: активных %d, закрыто %d", len(s.ActiveTasks), s.CompletedTasks)
	}
}
