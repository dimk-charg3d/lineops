package core

import "sync"

// ReservationInfo информация о пред-резерве сотрудника за задачей
type ReservationInfo struct {
	TaskID          string  `json:"taskId"`
	WorkerID        string  `json:"workerId"`
	EstimatedEtaMin float64 `json:"estimatedEtaMin"`
}

// ReserveManager управляет оперативным резервом инженеров и lookahead-резервированием
type ReserveManager struct {
	mu           sync.RWMutex
	reservations map[string]string // taskId -> workerId
	workerToTask map[string]string // workerId -> taskId
	reservePool  map[string]bool   // workerId -> isInReservePool
}

// NewReserveManager инициализирует менеджер резерва
func NewReserveManager() *ReserveManager {
	return &ReserveManager{
		reservations: make(map[string]string),
		workerToTask: make(map[string]string),
		reservePool:  make(map[string]bool),
	}
}

// SetReserveStatus включает или отключает статус нахождения инженера в оперативном резерве
func (m *ReserveManager) SetReserveStatus(worker *Worker, isReserve bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	worker.IsReserve = isReserve
	if isReserve {
		m.reservePool[worker.ID] = true
	} else {
		delete(m.reservePool, worker.ID)
	}
}

// IsInReserve проверяет, числится ли инженер в оперативном резерве
func (m *ReserveManager) IsInReserve(workerID string) bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.reservePool[workerID]
}

// ReserveForTask закрепляет инженера за задачей по механизму lookahead (до завершения текущей работы)
func (m *ReserveManager) ReserveForTask(task *OtoTask, worker *Worker) bool {
	m.mu.Lock()
	defer m.mu.Unlock()

	// Если этот сотрудник уже зарезервирован под другую задачу, не перезаписываем
	if existingTask, taken := m.workerToTask[worker.ID]; taken && existingTask != task.ID {
		return false
	}

	task.ReservedWorkerID = worker.ID
	m.reservations[task.ID] = worker.ID
	m.workerToTask[worker.ID] = task.ID
	return true
}

// ReleaseReservation снимает резервирование сотрудника за задачей
func (m *ReserveManager) ReleaseReservation(task *OtoTask) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if task.ReservedWorkerID != "" {
		delete(m.workerToTask, task.ReservedWorkerID)
		delete(m.reservations, task.ID)
		task.ReservedWorkerID = ""
	}
}

// GetReservedWorker возвращает ID зарезервированного за задачей инженера
func (m *ReserveManager) GetReservedWorker(taskID string) (string, bool) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	wID, ok := m.reservations[taskID]
	return wID, ok
}

// CanDispatchReserveTechnician проверяет правила вывода сотрудника из оперативного резерва:
// Резервный инженер выводится только на критические задачи (AOG / URGENT)
// либо при полном исчерпании доступного линейного персонала.
func CanDispatchReserveTechnician(worker *Worker, priority TaskPriority, freeNonReserveCount int) bool {
	if !worker.IsReserve {
		return true // обычный линейный инженер доступен всегда
	}
	// Сотрудник из резерва привлекается на AOG и URGENT, либо если обычных свободных нет
	if priority == PriorityAOG || priority == PriorityURGENT {
		return true
	}
	return freeNonReserveCount == 0
}
