package core

import (
	"testing"
	"time"
)

func TestDayPart_ProfilesAndHours(t *testing.T) {
	if DayPartAtHour(6) != DayPartDay || DayPartAtHour(12) != DayPartDay || DayPartAtHour(21) != DayPartDay {
		t.Errorf("часы с 06 до 21 должны быть DAY")
	}
	if DayPartAtHour(22) != DayPartNight || DayPartAtHour(23) != DayPartNight || DayPartAtHour(0) != DayPartNight || DayPartAtHour(5) != DayPartNight {
		t.Errorf("часы с 22 до 06 должны быть NIGHT")
	}

	simNight := DayPartAtSimSec(6, 17*3600) // 06:00 + 17 часов = 23:00 (ночь)
	if simNight != DayPartNight {
		t.Errorf("в 23:00 симуляции должно быть NIGHT, получили %s", simNight)
	}
}

func TestDayPart_NightSpeedSlowdown(t *testing.T) {
	dayProfile := CombinedWeatherProfile(WeatherClear, DayPartDay)
	nightProfile := CombinedWeatherProfile(WeatherClear, DayPartNight)

	if nightProfile.VehicleKmH >= dayProfile.VehicleKmH {
		t.Errorf("скорость спецтранспорта ночью (%.1f) должна быть ниже дневной (%.1f)", nightProfile.VehicleKmH, dayProfile.VehicleKmH)
	}
	if nightProfile.WorkFactor <= dayProfile.WorkFactor {
		t.Errorf("коэффициент длительности работ ночью (%.2f) должен быть выше дневного (%.2f)", nightProfile.WorkFactor, dayProfile.WorkFactor)
	}

	w := worker("W1", CatB1, "PTO_1")
	stand := northStand(t)
	etaDay := SVO.WorkerETAWithDayPart(w, stand, WeatherClear, DayPartDay).Minutes
	etaNight := SVO.WorkerETAWithDayPart(w, stand, WeatherClear, DayPartNight).Minutes

	if etaNight <= etaDay {
		t.Errorf("ночной ETA (%.1f) должен быть больше дневного (%.1f)", etaNight, etaDay)
	}
}

func TestStandGroup_DetectionAndQuotas(t *testing.T) {
	if StandGroupOf("STAND_104") != "B" {
		t.Errorf("STAND_104 должна быть в группе B, получили %s", StandGroupOf("STAND_104"))
	}
	if StandGroupOf("STAND_165") != "C" {
		t.Errorf("STAND_165 должна быть в группе C, получили %s", StandGroupOf("STAND_165"))
	}
	if StandGroupOf("STAND_15") != "D" {
		t.Errorf("STAND_15 должна быть в группе D, получили %s", StandGroupOf("STAND_15"))
	}
	if StandGroupOf("STAND_40") != "E" {
		t.Errorf("STAND_40 должна быть в группе E, получили %s", StandGroupOf("STAND_40"))
	}
	if StandGroupOf("STAND_60") != "F" {
		t.Errorf("STAND_60 должна быть в группе F, получили %s", StandGroupOf("STAND_60"))
	}
}

func TestStandGroup_QuotaLimitsAssignments(t *testing.T) {
	// Создаем две задачи в терминале B (стоянки 104 и 105)
	t1 := &OtoTask{ID: "T_B1", StandID: "STAND_104", Priority: PriorityURGENT, CategoryCode: CatB1, CreatedAt: t0}
	t2 := &OtoTask{ID: "T_B2", StandID: "STAND_105", Priority: PriorityROUTINE, CategoryCode: CatB1, CreatedAt: t0.Add(time.Minute)}

	w1 := worker("W1", CatB1, "PTO_1")
	w2 := worker("W2", CatB1, "PTO_1")

	// Квота на группу B = 1 (разрешено одновременно назначить только 1 вызов)
	quotas := map[string]int{"B": 1}
	plan := ComputeDispatchPlan([]*OtoTask{t1, t2}, []*Worker{w1, w2}, PlanOptions{
		StandGroupQuotas: quotas,
	})

	if len(plan.Assignments) != 1 {
		t.Fatalf("при квоте B=1 должно быть назначено ровно 1 задание, назначено %d", len(plan.Assignments))
	}
	if plan.Assignments[0].TaskID != "T_B1" {
		t.Errorf("более приоритетное задание T_B1 должно было получить слот: %+v", plan.Assignments[0])
	}
	if len(plan.Unassigned) != 1 || plan.Unassigned[0] != "T_B2" {
		t.Errorf("задание T_B2 должно было остаться неназначенным из-за квоты: %v", plan.Unassigned)
	}
}
