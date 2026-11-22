package core

import "testing"

func TestFatigue_Accumulation(t *testing.T) {
	w := &Worker{
		ID:             "W1",
		Name:           "Иванов И.И.",
		CategoryCode:   CatB1,
		Status:         StatusAvailable,
		ShiftTasksDone: 0,
	}

	AccumulateFatigue(w, 120.0)
	if w.ConsecutiveWorkMin != 120.0 || w.TotalWorkMin != 120.0 {
		t.Fatalf("неверное накопление времени: consecutive=%.1f, total=%.1f", w.ConsecutiveWorkMin, w.TotalWorkMin)
	}
	if w.NeedsRest {
		t.Errorf("после 2 часов работы отдых ещё не требуется")
	}

	// Накопление до 240 минут (4 часа) непрерывной работы
	AccumulateFatigue(w, 120.0)
	if !w.NeedsRest {
		t.Errorf("после 4 часов непрерывной работы должен быть флаг NeedsRest")
	}
}

func TestFatigue_Breaks(t *testing.T) {
	w := &Worker{
		ID:                 "W1",
		Status:             StatusAvailable,
		ConsecutiveWorkMin: 240.0,
		TotalWorkMin:       240.0,
		NeedsRest:          true,
	}

	StartBreak(w, 45.0)
	if w.Status != StatusOnBreak || w.BreakRemainingMin != 45.0 {
		t.Fatalf("не переведён в статус перерыва: status=%s, remaining=%.1f", w.Status, w.BreakRemainingMin)
	}

	// Не завершён
	done := AdvanceBreak(w, 20.0)
	if done || w.Status != StatusOnBreak || w.BreakRemainingMin != 25.0 {
		t.Fatalf("перерыв не должен закончиться: done=%v, remaining=%.1f", done, w.BreakRemainingMin)
	}

	// Завершение перерыва
	done = AdvanceBreak(w, 25.0)
	if !done || w.Status != StatusAvailable || w.NeedsRest || w.ConsecutiveWorkMin != 0 {
		t.Fatalf("перерыв должен завершиться: done=%v, status=%s, needsRest=%v, consecutive=%.1f",
			done, w.Status, w.NeedsRest, w.ConsecutiveWorkMin)
	}
}

func TestFatigue_FRMSAssignmentRestrictions(t *testing.T) {
	w := &Worker{
		ID:           "W1",
		CategoryCode: CatB1,
		Status:       StatusAvailable,
	}
	aog := &OtoTask{ID: "T_AOG", Priority: PriorityAOG}
	routine := &OtoTask{ID: "T_ROUTINE", Priority: PriorityROUTINE}

	// Нормальное состояние
	if ok, _ := CanAssignWorker(w, aog); !ok {
		t.Errorf("свежий инженер должен допускаться на AOG")
	}

	// На перерыве
	w.Status = StatusOnBreak
	if ok, _ := CanAssignWorker(w, aog); ok {
		t.Errorf("инженер на перерыве не должен допускаться")
	}
	w.Status = StatusAvailable

	// Требуется отдых
	w.NeedsRest = true
	if ok, _ := CanAssignWorker(w, aog); ok {
		t.Errorf("инженер с NeedsRest не должен допускаться")
	}
	w.NeedsRest = false

	// Свыше 9 часов работы (540 мин) — только ROUTINE
	w.TotalWorkMin = 550.0
	if ok, _ := CanAssignWorker(w, aog); ok {
		t.Errorf("инженер после 9 ч работы не должен допускаться на AOG")
	}
	if ok, _ := CanAssignWorker(w, routine); !ok {
		t.Errorf("инженер после 9 ч работы должен допускаться на плановый ROUTINE")
	}

	// Свыше 11 ч 30 мин (690 мин) — полная блокировка
	w.TotalWorkMin = 700.0
	if ok, _ := CanAssignWorker(w, routine); ok {
		t.Errorf("инженер после 11:30 работы должен быть полностью заблокирован")
	}
}
