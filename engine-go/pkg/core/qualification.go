package core

const (
	// TierGap разрыв между уровнями кандидатов: гарантированно больше любого ETA
	TierGap = 1000.0
	// TieBudget максимальный вес tie-break параметров (усталость), строго меньше 0.1 мин
	TieBudget = 0.09
	// FatigueCap максимальное число вызовов для нормирования усталости
	FatigueCap = 5.0
)

// OverqualAllowed проверяет допустимость назначения:
// B1 и B2 строго разделены (механик не чинит авионику и наоборот).
// На слот Cat-A может быть назначен любой инженер (B1, B2 или A).
func OverqualAllowed(reqCat, workerCat CategoryCode) bool {
	return reqCat == workerCat || (reqCat == CatA && workerCat == CatB1)
}

// HasTypeQualification проверяет наличие допуска на тип воздушного судна
func HasTypeQualification(worker *Worker, aircraftType string) bool {
	if len(worker.AircraftTypes) == 0 {
		return true // универсальный допуск, если список пуст
	}
	for _, t := range worker.AircraftTypes {
		if t == aircraftType || t == "ALL" {
			return true
		}
	}
	return false
}

// CanServe проверяет общую допустимость инженера на слот задачи
func CanServe(worker *Worker, task *OtoTask, reqCat CategoryCode) bool {
	if worker.Status != StatusAvailable && worker.Status != StatusReturning {
		return false
	}
	if !OverqualAllowed(reqCat, worker.CategoryCode) {
		return false
	}
	if !HasTypeQualification(worker, task.AircraftType) {
		return false
	}
	return true
}

// CandidateTier уровень кандидата в лексикографической шкале:
// 0 — точная квалификация в пределах SLA 15 минут
// 1 — старшая квалификация (B1/B2 на Cat A) в пределах SLA
// 2 — превышение SLA 15 минут (любой допущенный кандидат)
func CandidateTier(reqCat, workerCat CategoryCode, arrivalMin, slaLimit float64) int {
	if arrivalMin > slaLimit {
		return 2
	}
	if reqCat == workerCat {
		return 0
	}
	return 1
}

// CandidateKey скалярный ключ для упорядочивания кандидатов
func CandidateKey(reqCat, workerCat CategoryCode, arrivalMin, slaLimit float64) float64 {
	tier := float64(CandidateTier(reqCat, workerCat, arrivalMin, slaLimit))
	return tier*TierGap + arrivalMin
}
