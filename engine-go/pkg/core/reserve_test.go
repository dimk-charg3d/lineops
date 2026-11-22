package core

import "testing"

func TestReserve_TechnicianPool(t *testing.T) {
	regular := worker("REGULAR", CatB1, "PTO_1")
	reserve := worker("RESERVE", CatB1, "PTO_1")
	reserve.IsReserve = true

	mgr := NewReserveManager()
	mgr.SetReserveStatus(reserve, true)

	if !mgr.IsInReserve("RESERVE") {
		t.Errorf("RESERVE должен быть в пуле резерва")
	}

	routine := &OtoTask{ID: "ROUTINE", StandID: "STAND_104", Priority: PriorityROUTINE, CategoryCode: CatB1, CreatedAt: t0}
	aog := &OtoTask{ID: "AOG", StandID: "STAND_104", Priority: PriorityAOG, CategoryCode: CatB1, CreatedAt: t0}

	// Когда доступен обычный техник, резервный не отправляется на ROUTINE
	if CanDispatchReserveTechnician(reserve, PriorityROUTINE, 1) {
		t.Errorf("резервный техник не должен назначаться на ROUTINE, если есть свободные обычные")
	}

	// На AOG резервный допускается всегда
	if !CanDispatchReserveTechnician(reserve, PriorityAOG, 1) {
		t.Errorf("резервный техник должен допускаться на AOG")
	}

	// Когда обычных нет, резервный привлекается даже на ROUTINE
	if !CanDispatchReserveTechnician(reserve, PriorityROUTINE, 0) {
		t.Errorf("при отсутствии линейного персонала резерв привлекается на ROUTINE")
	}

	// В плане: если есть только обычный и резервный, а задача одна плановая, назначается обычный
	plan := ComputeDispatchPlan([]*OtoTask{routine}, []*Worker{regular, reserve}, PlanOptions{})
	if len(plan.Assignments) != 1 || plan.Assignments[0].AssignedWorker.WorkerID != "REGULAR" {
		t.Fatalf("на плановый вызов должен идти обычный сотрудник: %+v", plan.Assignments)
	}

	// А на AOG оба доступны, но если свободен только резервный, AOG получает его
	planAOG := ComputeDispatchPlan([]*OtoTask{aog}, []*Worker{reserve}, PlanOptions{})
	if len(planAOG.Assignments) != 1 || planAOG.Assignments[0].AssignedWorker.WorkerID != "RESERVE" {
		t.Fatalf("на AOG должен назначаться резервный при отсутствии других: %+v", planAOG.Assignments)
	}
}

func TestReserve_LookaheadReservation(t *testing.T) {
	mgr := NewReserveManager()

	task := &OtoTask{ID: "T_NEXT", StandID: "STAND_104", Priority: PriorityURGENT, CategoryCode: CatB1, CreatedAt: t0}
	w1 := worker("W1", CatB1, "PTO_1")

	ok := mgr.ReserveForTask(task, w1)
	if !ok || task.ReservedWorkerID != "W1" {
		t.Fatalf("не удалось закрепить резервирование: ok=%v, resId=%s", ok, task.ReservedWorkerID)
	}

	resWorker, found := mgr.GetReservedWorker("T_NEXT")
	if !found || resWorker != "W1" {
		t.Errorf("ожидался зарезервированный W1, получили %s", resWorker)
	}

	// Проверяем влияние бонуса lookahead в ComputeDispatchPlan
	// Пусть есть W1 (зарезервирован под T_NEXT) и W2 (свободен, на той же базе)
	w2 := worker("W2", CatB1, "PTO_1")
	plan := ComputeDispatchPlan([]*OtoTask{task}, []*Worker{w2, w1}, PlanOptions{})
	if len(plan.Assignments) != 1 || plan.Assignments[0].AssignedWorker.WorkerID != "W1" {
		t.Fatalf("зарезервированный специалист W1 должен получить приоритет назначения: %+v", plan.Assignments)
	}

	// Снятие резервирования
	mgr.ReleaseReservation(task)
	if task.ReservedWorkerID != "" {
		t.Errorf("резервирование должно было очиститься")
	}
}
