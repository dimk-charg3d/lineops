package core

import "math"

// Нормативы СУБП / FRMS и Приказа Минтранса РФ № 139
const (
	// MaxConsecutiveWorkMin максимальное время непрерывной работы до перерыва (4 часа)
	MaxConsecutiveWorkMin = 240.0
	// MandatoryBreakMin продолжительность обязательного перерыва (45 мин)
	MandatoryBreakMin = 45.0
	// MaxShiftWorkMin максимальная продолжительность смены (12 часов)
	MaxShiftWorkMin = 720.0
	// PreExhaustionWorkMin порог блокировки новых назначений (11 часов 30 минут)
	PreExhaustionWorkMin = 690.0
	// FatiguePenaltyWorkMin порог FRMS: после 9 часов сотрудник допускается только на ROUTINE
	FatiguePenaltyWorkMin = 540.0
)

// AccumulateFatigue накапливает усталость инженера по завершении или выполнении работ
func AccumulateFatigue(w *Worker, workDurationMin float64) {
	if workDurationMin < 0 {
		workDurationMin = 0
	}
	w.ConsecutiveWorkMin += workDurationMin
	w.TotalWorkMin += workDurationMin

	// Оценка усталости от 0.0 до 1.0 (комбинация отработанного времени и закрытых вызовов)
	timeRatio := math.Min(1.0, w.TotalWorkMin/MaxShiftWorkMin)
	tasksRatio := math.Min(1.0, float64(w.ShiftTasksDone)/FatigueCap)
	w.FatigueScore = math.Round((timeRatio*0.6+tasksRatio*0.4)*100) / 100

	// Проверка потребности в перерыве
	if w.ConsecutiveWorkMin >= MaxConsecutiveWorkMin || w.TotalWorkMin >= PreExhaustionWorkMin {
		w.NeedsRest = true
	}
}

// StartBreak отправляет инженера на регламентированный перерыв
func StartBreak(w *Worker, durationMin float64) {
	if durationMin <= 0 {
		durationMin = MandatoryBreakMin
	}
	w.Status = StatusOnBreak
	w.BreakRemainingMin = durationMin
}

// AdvanceBreak продвигает время перерыва на elapsedMin минут.
// Возвращает true, если перерыв окончен и сотрудник вернулся в строй.
func AdvanceBreak(w *Worker, elapsedMin float64) bool {
	if w.Status != StatusOnBreak {
		return false
	}
	w.BreakRemainingMin -= elapsedMin
	if w.BreakRemainingMin <= 0 {
		w.BreakRemainingMin = 0
		w.ConsecutiveWorkMin = 0
		w.NeedsRest = false
		w.Status = StatusAvailable
		// Небольшое восстановление индекса усталости после отдыха
		w.FatigueScore = math.Max(0.0, math.Round((w.FatigueScore-0.2)*100)/100)
		return true
	}
	return false
}

// CanAssignWorker проверяет допуск инженера на задачу с учётом ограничений усталости FRMS
func CanAssignWorker(w *Worker, task *OtoTask) (bool, string) {
	if w.Status == StatusOnBreak {
		return false, "Сотрудник находится на перерыве"
	}
	if w.NeedsRest {
		return false, "Сотруднику требуется обязательный регламентированный перерыв (FRMS)"
	}
	if w.TotalWorkMin >= PreExhaustionWorkMin {
		return false, "Превышен лимит смены (11 ч 30 мин) — назначение заблокировано СУБП"
	}
	if w.TotalWorkMin >= FatiguePenaltyWorkMin && task != nil && (task.Priority == PriorityAOG || task.Priority == PriorityURGENT) {
		return false, "Инженер отработал более 9 часов — доступен только для рутинных задач (ROUTINE)"
	}
	return true, ""
}

// FatigueTieBreak вычисляет надбавку усталости для матрицы Hungarian (не превышает TieBudget / rows)
func FatigueTieBreak(tasksDone int, totalRows int) float64 {
	if totalRows <= 0 {
		totalRows = 1
	}
	fatigue := math.Min(float64(tasksDone), FatigueCap) / FatigueCap
	return (fatigue * 0.5 * TieBudget) / float64(totalRows)
}
