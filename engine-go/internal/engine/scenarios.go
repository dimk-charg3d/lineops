package engine

import "fmt"

func (e *Engine) runScenario(scenarioID string) {
	s := &e.snapshot.State
	// A scenario started on pause would look frozen: Node runScenario() unpauses
	// before switching (src/engine/scenarios.ts:423-425); stopScenario() does not.
	if scenarioID != "stop" {
		s.IsPaused = false
	}
	switch scenarioID {
	case "stop", "reset":
		s.ActiveScenarioName = "Оперативный план"
		s.IsStressTestActive = false
		s.WeatherMode = "CLEAR"
		s.WeatherSpeeds = weatherSpeedsFor(s.WeatherMode, s.DayPart, s.Regulation)
		s.Closures = []Closure{}
		s.Emergency = nil
	case "snow":
		s.ActiveScenarioName = "Снегопад"
		s.WeatherMode = "BLIZZARD"
		s.WeatherSpeeds = weatherSpeedsFor(s.WeatherMode, s.DayPart, s.Regulation)
	case "closure":
		s.ActiveScenarioName = "Закрытие участка"
		e.closureSeq++
		s.Closures = append(s.Closures, Closure{
			ID:         fmt.Sprintf("CL-%d", e.closureSeq),
			Kind:       "ROAD",
			Targets:    []string{"MS-01"},
			Label:      "Перекрытие участка перрона",
			Reason:     "Сценарий закрытия",
			FromSimSec: s.SimClockSec,
		})
	case "airRaid":
		s.ActiveScenarioName = "Воздушная опасность"
		_ = e.dispatchLocked(Command{
			Type:    CmdDeclareEmergency,
			Payload: []byte(`{"kind":"AIR","zone":{"kind":"ALL"},"reason":"Сигнал «Ковёр»"}`),
		})
		return
	case "walkStoreCall", "vehicleStoreCall":
		// В режиме полигона ВДНХ сценарии со складами ЗИП временно отключены (как в TS).
		if s.AirfieldMode == "VDNKH" {
			return
		}
		s.ActiveScenarioName = scenarioID
	case "aogDefect", "aog":
		s.ActiveScenarioName = "AOG-дефект"
		standID := "MS-01"
		if len(s.CustomElements) > 0 {
			for _, el := range s.CustomElements {
				if el.Kind == "STAND" {
					standID = el.ID
					break
				}
			}
		}
		_ = e.createCall(OtoTask{
			ID:            e.nextID("T-SCN"),
			StandID:       standID,
			AircraftType:  "Airbus A321neo",
			CategoryCode:  "B1",
			CategoryLabel: "ОТО · Шасси и тормоза",
			DefectLabel:   "Отказ датчика шасси",
			Priority:      "AOG",
			CreatedAt:     "12:00:00",
		}, true)
	default:
		s.ActiveScenarioName = scenarioID
	}
	e.touch()
}
