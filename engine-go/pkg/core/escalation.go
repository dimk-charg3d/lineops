package core

import (
	"fmt"
	"math"
)

// EscalationReason причина эскалации начальнику смены (соответствует src/core/escalation.ts)
type EscalationReason string

const (
	EscalationReasonSLABreach       EscalationReason = "SLA_BREACH"
	EscalationReasonNoQualifiedFree EscalationReason = "NO_QUALIFIED_FREE"
	EscalationReasonNoStaff         EscalationReason = "NO_STAFF"
	EscalationReasonNoVehicle       EscalationReason = "NO_VEHICLE"
	EscalationReasonNoRoute         EscalationReason = "NO_ROUTE"
)

// EscalationTitle текстовые заголовки причин эскалации
var EscalationTitle = map[EscalationReason]string{
	EscalationReasonSLABreach:       "Регламент нарушен",
	EscalationReasonNoQualifiedFree: "Все допущенные заняты",
	EscalationReasonNoStaff:         "Нет допущенных сотрудников",
	EscalationReasonNoVehicle:       "Нет требуемого спецтранспорта",
	EscalationReasonNoRoute:         "Проезд заблокирован (нет пути)",
}

// Escalation структура эскалации начальнику смены
type Escalation struct {
	Level           string           `json:"level"` // "SHIFT_LEAD"
	Reason          EscalationReason `json:"reason"`
	SLALimitMinutes float64          `json:"slaLimitMinutes"`
	BestEtaMinutes  *float64         `json:"bestEtaMinutes"`
	MinutesOver     float64          `json:"minutesOver"`
	BusyQualified   int              `json:"busyQualified"`
	NotQualified    int              `json:"notQualified"`
	Message         string           `json:"message"`
}

// EscalationInput входные данные для формирования эскалации
type EscalationInput struct {
	SLALimitMinutes float64
	BestEtaMinutes  *float64
	BusyQualified   int
	NotQualified    int
	NoVehicle       bool
	VehicleLabel    string
	NoRoute         bool
}

func roundTo1(v float64) float64 {
	return math.Round(v*10) / 10
}

// BuildEscalation формирует карточку эскалации при рисках срыва SLA или нехватке ресурсов
func BuildEscalation(input EscalationInput) *Escalation {
	base := Escalation{
		Level:           "SHIFT_LEAD",
		SLALimitMinutes: input.SLALimitMinutes,
		BusyQualified:   input.BusyQualified,
		NotQualified:    input.NotQualified,
	}

	if input.NoRoute {
		base.Reason = EscalationReasonNoRoute
		base.BestEtaMinutes = nil
		base.MinutesOver = 0
		base.Message = "Маршрут к стоянке заблокирован: проезд перекрыт, бригада не может добраться."
		return &base
	}

	if input.NoVehicle {
		vName := input.VehicleLabel
		if vName == "" {
			vName = "спецтранспорт"
		}
		base.Reason = EscalationReasonNoVehicle
		base.BestEtaMinutes = nil
		base.MinutesOver = 0
		base.Message = fmt.Sprintf("В автопарках нет свободного спецтранспорта (%s). Требуется вмешательство начальника смены.", vName)
		return &base
	}

	if input.BestEtaMinutes == nil {
		if input.BusyQualified > 0 {
			base.Reason = EscalationReasonNoQualifiedFree
			base.BestEtaMinutes = nil
			base.MinutesOver = 0
			base.Message = fmt.Sprintf("Свободных допущенных нет, заняты %d. Ждать освобождения или перехватить.", input.BusyQualified)
			return &base
		}
		base.Reason = EscalationReasonNoStaff
		base.BestEtaMinutes = nil
		base.MinutesOver = 0
		base.Message = "Допущенных сотрудников нет: нужна отметка, допуск на тип ВС или действующий срок."
		return &base
	}

	bestEta := *input.BestEtaMinutes
	if bestEta > input.SLALimitMinutes {
		over := roundTo1(bestEta - input.SLALimitMinutes)
		rEta := roundTo1(bestEta)
		base.Reason = EscalationReasonSLABreach
		base.BestEtaMinutes = &rEta
		base.MinutesOver = over
		base.Message = fmt.Sprintf("Быстрейший допущенный прибудет за %.1f мин: регламент нарушен на %.1f мин.", rEta, over)
		return &base
	}

	return nil
}

// EscalationTimer таймер контроля времени нахождения вызова в очереди без назначения
type EscalationTimer struct {
	TaskID          string  `json:"taskId"`
	ElapsedQueueSec float64 `json:"elapsedQueueSec"`
	ThresholdSec    float64 `json:"thresholdSec"` // по умолчанию 300 сек (5 минут)
}

// NewEscalationTimer создаёт новый таймер ожидания для задачи
func NewEscalationTimer(taskID string, thresholdSec float64) *EscalationTimer {
	if thresholdSec <= 0 {
		thresholdSec = 300.0 // 5 минут
	}
	return &EscalationTimer{
		TaskID:       taskID,
		ThresholdSec: thresholdSec,
	}
}

// Tick продвигает таймер и проверяет, превышен ли порог ожидания в очереди
func (t *EscalationTimer) Tick(dtSec float64) (escalated bool, elapsedSec float64) {
	t.ElapsedQueueSec += dtSec
	return t.ElapsedQueueSec >= t.ThresholdSec, t.ElapsedQueueSec
}
