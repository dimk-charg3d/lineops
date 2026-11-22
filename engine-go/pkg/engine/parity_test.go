package engine

import (
	"encoding/json"
	"math"
	"os"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/pkg/core"
)

type ParityFixture struct {
	Source  string `json:"source"`
	Workers []struct {
		ID           string            `json:"id"`
		Name         string            `json:"name"`
		CategoryCode core.CategoryCode `json:"categoryCode"`
		X            float64           `json:"x"`
		Y            float64           `json:"y"`
		BaseID       string            `json:"baseId"`
		HasVehicle   bool              `json:"hasVehicle"`
	} `json:"workers"`
	Scenarios []struct {
		Name                string            `json:"name"`
		StandID             string            `json:"standId"`
		CategoryCode        core.CategoryCode `json:"categoryCode"`
		Priority            core.TaskPriority `json:"priority"`
		WorkMin             float64           `json:"workMin"`
		SLALimitMin         float64           `json:"slaLimitMin"`
		ExpectedWorkerID    string            `json:"expectedWorkerId"`
		ExpectedEta         float64           `json:"expectedEta"`
		ExpectedDistance    float64           `json:"expectedDistance"`
		ExpectedSlaBreached bool              `json:"expectedSlaBreached"`
	} `json:"scenarios"`
}

// TestShiftEngine_ParityWithTypeScript проверяет строгое совпадение логики назначений,
// расчёта ETA, движения к борту, фиксации норматива SLA и завершения вызовов
// между Go ShiftEngine и TypeScript ShiftEngine.
func TestShiftEngine_ParityWithTypeScript(t *testing.T) {
	data, err := os.ReadFile("testdata/shift_parity.json")
	if err != nil {
		t.Fatalf("не удалось прочитать testdata/shift_parity.json: %v", err)
	}

	var fixture ParityFixture
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatalf("ошибка разбора JSON эталона: %v", err)
	}

	if len(fixture.Scenarios) == 0 {
		t.Fatalf("в эталоне нет сценариев")
	}

	shiftStart := time.Date(2026, 10, 29, 6, 0, 0, 0, time.UTC)

	for _, sc := range fixture.Scenarios {
		t.Run(sc.Name, func(t *testing.T) {
			eng := New(core.SVO, shiftStart)
			if err := eng.Start(); err != nil {
				t.Fatalf("ошибка старта смены: %v", err)
			}

			// Выводим сотрудников из эталона TS
			for _, w := range fixture.Workers {
				err := eng.AddWorker(core.Worker{
					ID:           w.ID,
					Name:         w.Name,
					CategoryCode: w.CategoryCode,
					Position:     core.Point{X: w.X, Y: w.Y},
					BaseID:       w.BaseID,
					HasVehicle:   w.HasVehicle,
					Status:       core.StatusAvailable,
				})
				if err != nil {
					t.Fatalf("ошибка AddWorker: %v", err)
				}
			}

			// Создаём вызов
			call, err := eng.CreateCall(core.OtoTask{
				StandID:      sc.StandID,
				CategoryCode: sc.CategoryCode,
				Priority:     sc.Priority,
				WorkMin:      sc.WorkMin,
				SLALimitMin:  sc.SLALimitMin,
			})
			if err != nil {
				t.Fatalf("ошибка CreateCall: %v", err)
			}

			// 1. Проверяем выбор сотрудника венгерским алгоритмом: совпадает с TS
			if len(call.Crew) != 1 {
				t.Fatalf("вызов должен иметь 1 назначенного специалиста, получено %d", len(call.Crew))
			}
			assignedWorkerID := call.Crew[0].WorkerID
			if assignedWorkerID != sc.ExpectedWorkerID {
				t.Errorf("назначен сотрудник %s, ожидался по TS: %s", assignedWorkerID, sc.ExpectedWorkerID)
			}

			// 2. Проверяем расчетное время в пути (ETA)
			assignedWorker, ok := eng.GetWorker(assignedWorkerID)
			if !ok {
				t.Fatalf("назначенный сотрудник %s не найден", assignedWorkerID)
			}
			if math.Abs(assignedWorker.RouteMin-sc.ExpectedEta) > 0.15 {
				t.Errorf("ETA Go = %.2f мин, ожидался по TS = %.2f мин", assignedWorker.RouteMin, sc.ExpectedEta)
			}

			// 3. Продвигаем смену до момента прибытия
			arrivalSec := (assignedWorker.RouteMin + 0.1) * 60
			eng.Advance(arrivalSec)

			state := eng.Snapshot()
			tk := taskOf(state, call.ID)
			if tk == nil {
				t.Fatalf("вызов %s пропал из активных", call.ID)
			}
			if tk.Status != core.TaskInProgress {
				t.Errorf("после %.1f с статус вызова должен быть IN_PROGRESS, получен: %s", arrivalSec, tk.Status)
			}
			if tk.SLABreached != sc.ExpectedSlaBreached {
				t.Errorf("SLA breach = %v, ожидался по TS: %v", tk.SLABreached, sc.ExpectedSlaBreached)
			}

			// 4. Проверяем снимок смены и восстановление
			snap := eng.Snapshot()
			restoredEng, err := NewFromSnapshot(core.SVO, snap)
			if err != nil {
				t.Fatalf("ошибка NewFromSnapshot: %v", err)
			}

			// 5. Завершаем работы на обоих экземплярах
			workSec := (sc.WorkMin + 0.5) * 60
			eng.Advance(workSec)
			restoredEng.Advance(workSec)

			finalState := eng.Snapshot()
			restoredState := restoredEng.Snapshot()

			if finalState.CompletedTasks != 1 || restoredState.CompletedTasks != 1 {
				t.Errorf("вызов должен быть завершён (completedTasks = 1), Go=%d, Restored=%d",
					finalState.CompletedTasks, restoredState.CompletedTasks)
			}

			releasedWorker, _ := eng.GetWorker(assignedWorkerID)
			if releasedWorker.Status != core.StatusAvailable || releasedWorker.CurrentTaskID != "" {
				t.Errorf("сотрудник после завершения должен быть свободен: %+v", releasedWorker)
			}
		})
	}
}
