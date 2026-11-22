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

func TestShiftLifecycle_Management(t *testing.T) {
	e := New(nil, start)
	if e.Status() != ShiftCreated {
		t.Fatalf("начальный статус должен быть CREATED, получен: %s", e.Status())
	}

	if err := e.Start(); err != nil {
		t.Fatalf("ошибка запуска: %v", err)
	}
	if !e.IsRunning() || e.Status() != ShiftRunning {
		t.Fatalf("статус после Start() должен быть RUNNING: %s", e.Status())
	}

	e.Pause()
	if !e.IsPaused() || e.Status() != ShiftPaused {
		t.Fatalf("статус после Pause() должен быть PAUSED: %s", e.Status())
	}

	e.Tick(60)
	if !e.Snapshot().SimTime.Equal(start) {
		t.Fatalf("на паузе время не должно идти: %v", e.Snapshot().SimTime)
	}

	e.Resume()
	if !e.IsRunning() || e.Status() != ShiftRunning {
		t.Fatalf("статус после Resume() должен быть RUNNING: %s", e.Status())
	}

	e.Tick(60)
	if e.Snapshot().SimTime.Equal(start) {
		t.Fatalf("после Resume время должно продвинуться: %v", e.Snapshot().SimTime)
	}

	e.Stop()
	if !e.IsStopped() || e.Status() != ShiftStopped {
		t.Fatalf("статус после Stop() должен быть STOPPED: %s", e.Status())
	}

	if err := e.Start(); !errors.Is(err, ErrShiftStopped) {
		t.Fatalf("повторный Start остановленной смены должен возвращать ErrShiftStopped: %v", err)
	}

	stand := core.SVO.StandIDs()[0]
	if _, err := e.CreateCall(core.OtoTask{StandID: stand}); !errors.Is(err, ErrShiftStopped) {
		t.Fatalf("CreateCall в остановленной смене должен возвращать ErrShiftStopped: %v", err)
	}
}

func TestShiftSnapshot_RestoreRoundTrip(t *testing.T) {
	e := newShift(t, core.Worker{ID: "B1-01", Name: "Иванов", CategoryCode: core.CatB1, Position: at(t, "PTO_1"), HasVehicle: true})
	stand := nearStand(t, "PTO_1")
	call, err := e.CreateCall(core.OtoTask{StandID: stand, Priority: core.PriorityURGENT, CategoryCode: core.CatB1, WorkMin: 15})
	if err != nil {
		t.Fatal(err)
	}

	// Продвигаем до выезда
	e.Advance(30)
	snap1 := e.Snapshot()
	if snap1.Status != ShiftRunning || len(snap1.ActiveTasks) != 1 || len(snap1.Workers) != 1 {
		t.Fatalf("снимок некорректен: %+v", snap1)
	}

	// Восстанавливаем в новую смену
	e2, err := NewFromSnapshot(nil, snap1)
	if err != nil {
		t.Fatalf("ошибка восстановления NewFromSnapshot: %v", err)
	}
	snap2 := e2.Snapshot()
	if snap2.SimTime != snap1.SimTime || snap2.Status != snap1.Status || len(snap2.ActiveTasks) != 1 {
		t.Fatalf("восстановленный снимок не совпадает: %+v vs %+v", snap1, snap2)
	}

	// Продолжаем обе симуляции параллельно — они должны дать идентичный результат
	_ = run(e, 35, func(s State) bool { return s.CompletedTasks == 1 })
	_ = run(e2, 35, func(s State) bool { return s.CompletedTasks == 1 })

	res1 := e.Snapshot()
	res2 := e2.Snapshot()
	if res1.CompletedTasks != res2.CompletedTasks || res1.SLAViolations != res2.SLAViolations {
		t.Fatalf("расхождение результатов после продолжения симуляции: %+v vs %+v", res1, res2)
	}

	// Проверяем архивные задачи
	archived := e.ArchivedTasks()
	if len(archived) != 1 || archived[0].ID != call.ID || archived[0].Status != core.TaskDone {
		t.Fatalf("завершённый вызов должен быть в архиве: %+v", archived)
	}
	if tk, ok := e.GetTask(call.ID); !ok || tk.Status != core.TaskDone {
		t.Fatalf("GetTask должен находить архивный вызов: %+v", tk)
	}
}

func TestWorker_Management(t *testing.T) {
	e := New(nil, start)
	w := core.Worker{ID: "A-01", Name: "Техник", CategoryCode: core.CatA, Position: at(t, "AK_1")}
	if err := e.AddWorker(w); err != nil {
		t.Fatal(err)
	}
	if len(e.Workers()) != 1 {
		t.Fatalf("Workers() len = %d", len(e.Workers()))
	}
	wGot, ok := e.GetWorker("A-01")
	if !ok || wGot.Name != "Техник" {
		t.Fatalf("GetWorker не нашёл сотрудника: %+v", wGot)
	}
	if _, ok := e.GetWorker("UNKNOWN"); ok {
		t.Fatalf("GetWorker вернул true для неизвестного")
	}

	if err := e.RemoveWorker("A-01"); err != nil {
		t.Fatalf("RemoveWorker error: %v", err)
	}
	if len(e.Workers()) != 0 {
		t.Fatalf("после удаления пул должен быть пуст")
	}
}
