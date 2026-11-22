package core

import (
	"math"
	"strings"
	"time"
)

// DayPart время суток: DAY (06:00–22:00) или NIGHT (22:00–06:00, ТК РФ ст. 96)
type DayPart string

const (
	DayPartDay   DayPart = "DAY"
	DayPartNight DayPart = "NIGHT"
)

// DayPartProfile коэффициенты скоростей и длительности работ для времени суток
type DayPartProfile struct {
	Label            string  `json:"label"`
	Hours            string  `json:"hours"`
	PedestrianFactor float64 `json:"pedestrianFactor"` // пешком
	VehicleFactor    float64 `json:"vehicleFactor"`    // спецтранспорт
	TunnelFactor     float64 `json:"tunnelFactor"`     // межтерминальный тоннель
	WorkFactor       float64 `json:"workFactor"`       // коэффициент длительности работ
	LaborFactor      float64 `json:"laborFactor"`      // надбавка к тарифу оплаты (ТК РФ ст. 154)
}

// DayPartProfiles профили дня и ночи (соответствуют DAY_PART_PROFILES в src/core/dayPart.ts)
var DayPartProfiles = map[DayPart]DayPartProfile{
	DayPartDay: {
		Label:            "День",
		Hours:            "06:00–22:00",
		PedestrianFactor: 1.0,
		VehicleFactor:    1.0,
		TunnelFactor:     1.0,
		WorkFactor:       1.0,
		LaborFactor:      1.0,
	},
	DayPartNight: {
		Label:            "Ночь",
		Hours:            "22:00–06:00",
		PedestrianFactor: 4.3 / 4.5,   // ~0.9555
		VehicleFactor:    15.0 / 20.0, // 0.75
		TunnelFactor:     35.0 / 40.0, // 0.875
		WorkFactor:       1.15,        // работы на 15% дольше
		LaborFactor:      1.2,         // ночная надбавка +20%
	},
}

const (
	NightStartHour        = 22
	NightEndHour          = 6
	DefaultShiftStartHour = 6
	daySec                = 24 * 3600
)

// DayPartProfileFor возвращает профиль для времени суток
func DayPartProfileFor(dp DayPart) DayPartProfile {
	if p, ok := DayPartProfiles[dp]; ok {
		return p
	}
	return DayPartProfiles[DayPartDay]
}

// DayPartAtHour определяет день или ночь по часу суток (0..23)
func DayPartAtHour(hour int) DayPart {
	h := (hour%24 + 24) % 24
	if h >= NightStartHour || h < NightEndHour {
		return DayPartNight
	}
	return DayPartDay
}

// DayPartAtTime определяет день или ночь по моменту времени
func DayPartAtTime(t time.Time) DayPart {
	return DayPartAtHour(t.Hour())
}

// DayPartAtSimSec вычисляет время суток по часу старта смены и прошедшим секундам симуляции
func DayPartAtSimSec(shiftStartHour int, simClockSec float64) DayPart {
	sec := int(math.Floor(simClockSec))
	totalSec := (((shiftStartHour*3600 + sec) % daySec) + daySec) % daySec
	h := totalSec / 3600
	if h >= NightStartHour || h < NightEndHour {
		return DayPartNight
	}
	return DayPartDay
}

// AdjustSpeed рассчитывает скорость с поправкой, км/ч (округление до сотых)
func AdjustSpeed(kmh float64, factor float64) float64 {
	return math.Round(kmh*factor*100) / 100
}

// CombinedWeatherProfile возвращает погодный профиль с учётом ночных коэффициентов
func CombinedWeatherProfile(weather WeatherMode, dayPart DayPart) WeatherProfile {
	base := ProfileFor(weather)
	dp := DayPartProfileFor(dayPart)
	return WeatherProfile{
		PedestrianKmH:    AdjustSpeed(base.PedestrianKmH, dp.PedestrianFactor),
		VehicleKmH:       AdjustSpeed(base.VehicleKmH, dp.VehicleFactor),
		TunnelVehicleKmH: AdjustSpeed(base.TunnelVehicleKmH, dp.TunnelFactor),
		WorkFactor:       base.WorkFactor * dp.WorkFactor,
	}
}

// StandGroupOf определяет терминальную группу стоянки (Terminal B, C, D, E, F)
func StandGroupOf(standID string) string {
	id := strings.TrimPrefix(standID, "STAND_")
	// Сверяем числовой номер стоянки
	var num int
	for _, ch := range id {
		if ch >= '0' && ch <= '9' {
			num = num*10 + int(ch-'0')
		} else {
			break
		}
	}
	switch {
	case num >= 95 && num <= 131:
		return "B"
	case num >= 132 && num <= 202:
		return "C"
	case num >= 1 && num <= 34:
		return "D"
	case num >= 35 && num <= 42:
		return "E"
	case num >= 44 && num <= 73:
		return "F"
	default:
		// Префиксная эвристика, если формат буквенный
		if strings.HasPrefix(id, "B") {
			return "B"
		}
		if strings.HasPrefix(id, "C") {
			return "C"
		}
		if strings.HasPrefix(id, "D") {
			return "D"
		}
		if strings.HasPrefix(id, "E") {
			return "E"
		}
		if strings.HasPrefix(id, "F") {
			return "F"
		}
		return "OTHER"
	}
}

// StandGroupQuota квота допустимых назначений на группу стоянок
type StandGroupQuota struct {
	GroupID       string `json:"groupId"`
	MaxConcurrent int    `json:"maxConcurrent"`
}

// CheckStandGroupQuota проверяет, не превышена ли квота для группы стоянок
func CheckStandGroupQuota(quotas map[string]int, groupID string, currentCount int) bool {
	if quotas == nil {
		return true
	}
	limit, ok := quotas[groupID]
	if !ok || limit <= 0 {
		return true
	}
	return currentCount < limit
}
