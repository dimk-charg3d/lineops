package core

import "testing"

func TestEscalation_BuildScenarios(t *testing.T) {
	// 1. Успевает в регламент — эскалация не требуется
	eta12 := 12.0
	escOk := BuildEscalation(EscalationInput{
		SLALimitMinutes: 15.0,
		BestEtaMinutes:  &eta12,
		BusyQualified:   0,
		NotQualified:    4,
	})
	if escOk != nil {
		t.Errorf("при ETA 12 мин эскалации быть не должно")
	}

	// 2. Блокировка пути
	escRoute := BuildEscalation(EscalationInput{
		SLALimitMinutes: 15.0,
		NoRoute:         true,
	})
	if escRoute == nil || escRoute.Reason != EscalationReasonNoRoute {
		t.Fatalf("ожидалась эскалация NO_ROUTE: %+v", escRoute)
	}

	// 3. Нет спецтранспорта
	escVehicle := BuildEscalation(EscalationInput{
		SLALimitMinutes: 15.0,
		NoVehicle:       true,
		VehicleLabel:    "Автовышка",
	})
	if escVehicle == nil || escVehicle.Reason != EscalationReasonNoVehicle {
		t.Fatalf("ожидалась эскалация NO_VEHICLE: %+v", escVehicle)
	}

	// 4. Свободных нет, все допущенные заняты
	escBusy := BuildEscalation(EscalationInput{
		SLALimitMinutes: 15.0,
		BestEtaMinutes:  nil,
		BusyQualified:   3,
		NotQualified:    1,
	})
	if escBusy == nil || escBusy.Reason != EscalationReasonNoQualifiedFree {
		t.Fatalf("ожидалась эскалация NO_QUALIFIED_FREE: %+v", escBusy)
	}

	// 5. Вообще нет допущенных
	escNoStaff := BuildEscalation(EscalationInput{
		SLALimitMinutes: 15.0,
		BestEtaMinutes:  nil,
		BusyQualified:   0,
		NotQualified:    5,
	})
	if escNoStaff == nil || escNoStaff.Reason != EscalationReasonNoStaff {
		t.Fatalf("ожидалась эскалация NO_STAFF: %+v", escNoStaff)
	}

	// 6. Нарушение регламента (SLA_BREACH)
	eta22 := 22.5
	escSLA := BuildEscalation(EscalationInput{
		SLALimitMinutes: 15.0,
		BestEtaMinutes:  &eta22,
		BusyQualified:   1,
		NotQualified:    0,
	})
	if escSLA == nil || escSLA.Reason != EscalationReasonSLABreach {
		t.Fatalf("ожидалась эскалация SLA_BREACH: %+v", escSLA)
	}
	if escSLA.MinutesOver != 7.5 {
		t.Errorf("ожидалось превышение 7.5 мин, получили %.1f", escSLA.MinutesOver)
	}
}

func TestEscalation_Timer(t *testing.T) {
	timer := NewEscalationTimer("CALL-1", 60.0)
	escalated, elapsed := timer.Tick(30.0)
	if escalated || elapsed != 30.0 {
		t.Errorf("через 30 сек эскалация не должна сработать")
	}

	escalated, elapsed = timer.Tick(35.0)
	if !escalated || elapsed != 65.0 {
		t.Errorf("через 65 сек эскалация должна сработать (порог 60 сек)")
	}
}

func TestEscalation_GeneratedInDispatchPlan(t *testing.T) {
	// Создаем задачу, на которую нет свободных специалистов
	task := &OtoTask{
		ID:           "T_SLA",
		StandID:      "STAND_104",
		Priority:     PriorityURGENT,
		CategoryCode: CatB1,
		SLALimitMin:  15.0,
		CreatedAt:    t0,
	}

	// Единственный специалист занят
	w := worker("W1", CatB1, "PTO_1")
	w.Status = StatusOnSite

	plan := ComputeDispatchPlan([]*OtoTask{task}, []*Worker{w}, PlanOptions{})
	if len(plan.Unassigned) != 1 {
		t.Fatalf("задача должна быть в unassigned")
	}

	esc, exists := plan.Escalations["T_SLA"]
	if !exists || esc == nil {
		t.Fatalf("в плане должна быть сформирована эскалация для T_SLA")
	}
	if esc.Reason != EscalationReasonNoQualifiedFree {
		t.Errorf("причина должна быть NO_QUALIFIED_FREE, получили %s", esc.Reason)
	}
	if task.Escalation == nil || task.Escalation.Reason != EscalationReasonNoQualifiedFree {
		t.Errorf("поле task.Escalation также должно быть заполнено")
	}
}
