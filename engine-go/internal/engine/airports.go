package engine

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"time"
)

const maxAirports = 12

// AirportKeyOf exposes airportKeyOf() for HTTP routes that need the same key.
func AirportKeyOf(mode string, elements []AirportElement, connections []AirportConnection) string {
	return airportKeyOf(mode, elements, connections)
}

func cloneJSON[T any](v T) T {
	raw, err := json.Marshal(v)
	if err != nil {
		return v
	}
	var out T
	_ = json.Unmarshal(raw, &out)
	return out
}

func (e *Engine) initAirportState() {
	e.roster = emptyRoster()
	if len(e.snapshot.Roster) > 0 && string(e.snapshot.Roster) != "null" {
		var r rosterState
		if json.Unmarshal(e.snapshot.Roster, &r) == nil {
			if r.Added == nil {
				r.Added = []Worker{}
			}
			if r.Removed == nil {
				r.Removed = []string{}
			}
			e.roster = r
		}
	}
	if len(e.snapshot.Airports) > 0 && string(e.snapshot.Airports) != "null" {
		var raw map[string]json.RawMessage
		if json.Unmarshal(e.snapshot.Airports, &raw) == nil {
			for _, k := range sortedKeys(raw) {
				var a AirfieldSnapshot
				if json.Unmarshal(raw[k], &a) == nil {
					e.airports[k] = a
					e.airportOrder = append(e.airportOrder, k)
				}
			}
		}
	} else if len(e.snapshot.ModeSnapshots) > 0 && string(e.snapshot.ModeSnapshots) != "null" {
		var legacy struct {
			SVO    *AirfieldSnapshot `json:"SVO"`
			CUSTOM *AirfieldSnapshot `json:"CUSTOM"`
		}
		if json.Unmarshal(e.snapshot.ModeSnapshots, &legacy) == nil {
			if legacy.SVO != nil {
				e.airports["SVO"] = *legacy.SVO
				e.airportOrder = append(e.airportOrder, "SVO")
			}
			if legacy.CUSTOM != nil {
				key := airportKeyOf("CUSTOM", e.snapshot.State.CustomElements, e.snapshot.State.CustomConnections)
				e.airports[key] = *legacy.CUSTOM
				e.airportOrder = append(e.airportOrder, key)
			}
		}
	}
}

func sortedKeys(m map[string]json.RawMessage) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	// deterministic order; JSON object key order has no semantic meaning
	for i := 1; i < len(out); i++ {
		for j := i; j > 0 && out[j] < out[j-1]; j-- {
			out[j], out[j-1] = out[j-1], out[j]
		}
	}
	return out
}

func (e *Engine) rememberAirport(key string, snap AirfieldSnapshot) {
	order := make([]string, 0, len(e.airportOrder)+1)
	for _, k := range e.airportOrder {
		if k != key {
			order = append(order, k)
		}
	}
	if len(order) > maxAirports-1 {
		for _, dropped := range order[:len(order)-(maxAirports-1)] {
			delete(e.airports, dropped)
		}
		order = order[len(order)-(maxAirports-1):]
	}
	order = append(order, key)
	e.airportOrder = order
	e.airports[key] = snap
	raw, err := json.Marshal(e.airports)
	if err == nil {
		e.snapshot.Airports = raw
	}
}

func sameLayout(a, b any) bool {
	normalize := func(v any) []byte {
		switch list := v.(type) {
		case []AirportElement:
			if list == nil {
				list = []AirportElement{}
			}
			raw, _ := json.Marshal(list)
			return raw
		case []AirportConnection:
			if list == nil {
				list = []AirportConnection{}
			}
			raw, _ := json.Marshal(list)
			return raw
		default:
			raw, _ := json.Marshal(v)
			return raw
		}
	}
	return bytes.Equal(normalize(a), normalize(b))
}

func (e *Engine) captureAirfieldSnapshot() AirfieldSnapshot {
	s := &e.snapshot.State
	r := cloneJSON(e.roster)
	sc := cloneJSON(s.ShiftCounts)
	return AirfieldSnapshot{
		Workers:            cloneJSON(s.Workers),
		Tasks:              cloneJSON(s.Tasks),
		ArchivedTasks:      cloneJSON(s.ArchivedTasks),
		AllHistoricalTasks: cloneJSON(s.AllHistoricalTasks),
		Stats:              cloneJSON(s.DispatchStats),
		RoiMetrics:         s.RoiMetrics,
		SimClockSec:        s.SimClockSec,
		ScenarioName:       s.ActiveScenarioName,
		Roster:             &r,
		ShiftCounts:        &sc,
	}
}

func (e *Engine) setAirfield(mode string, elements []AirportElement, connections []AirportConnection) {
	s := &e.snapshot.State
	if mode == "" {
		mode = "CUSTOM"
	}
	if elements == nil {
		elements = []AirportElement{}
	}
	if connections == nil {
		connections = []AirportConnection{}
	}
	modeChanged := mode != s.AirfieldMode
	layoutChanged := !sameLayout(elements, s.CustomElements) || !sameLayout(connections, s.CustomConnections)
	if !modeChanged && !layoutChanged {
		return
	}
	s.CustomElements = append([]AirportElement(nil), elements...)
	s.CustomConnections = append([]AirportConnection(nil), connections...)
	if raw, err := json.Marshal(s.CustomElements); err == nil {
		e.snapshot.CustomElements = raw
	}
	if raw, err := json.Marshal(s.CustomConnections); err == nil {
		e.snapshot.CustomConnections = raw
	}
	key := airportKeyOf(mode, s.CustomElements, s.CustomConnections)
	if key != e.airportKey {
		s.Closures = []Closure{}
		s.Emergency = nil
	}
	e.closureConnHeld = map[string]bool{}
	if key == e.airportKey {
		s.AirfieldMode = mode
		e.rebuildStandIndex()
		e.touch()
		return
	}
	// Phantoms belong to the airport being left.
	s.Phantoms = []Stand{}
	e.rememberAirport(e.airportKey, e.captureAirfieldSnapshot())
	s.AirfieldMode = mode
	e.airportKey = key
	e.rebuildStandIndex()

	saved, ok := e.airports[key]
	where := "Шереметьево"
	if mode == "CUSTOM" {
		where = "Свой аэропорт"
	}
	if ok {
		s.Workers = cloneJSON(saved.Workers)
		s.Tasks = cloneJSON(saved.Tasks)
		s.ArchivedTasks = cloneJSON(saved.ArchivedTasks)
		s.AllHistoricalTasks = cloneJSON(saved.AllHistoricalTasks)
		s.DispatchStats = cloneJSON(saved.Stats)
		s.RoiMetrics = saved.RoiMetrics
		s.SimClockSec = saved.SimClockSec
		s.ActiveScenarioName = saved.ScenarioName
		if saved.Roster != nil {
			e.roster = cloneJSON(*saved.Roster)
		} else {
			e.roster = emptyRoster()
		}
		if saved.ShiftCounts != nil {
			s.ShiftCounts = cloneJSON(*saved.ShiftCounts)
		}
		e.toast(fmt.Sprintf("%s: смена этого аэропорта на месте — %d чел., вызовов в работе %d.", where, len(s.Workers), len(s.Tasks)), 4000)
	} else {
		e.roster = emptyRoster()
		s.Workers = e.spawnShift()
		s.Tasks = []OtoTask{}
		s.ArchivedTasks = []OtoTask{}
		s.AllHistoricalTasks = []OtoTask{}
		s.DispatchStats = []DispatchStat{}
		s.RoiMetrics = RoiMetrics{}
		e.restartClock()
		s.ActiveScenarioName = "Оперативный план"
		e.toast(fmt.Sprintf("%s: своя смена — %d чел., расставлены по базам.", where, len(s.Workers)), 4000)
	}
	e.syncRosterRaw()
	s.Couriers = e.spawnCouriersForAirfield()
	s.Notifications = []CrewNotification{}
	if raw, err := json.Marshal(s.Tasks); err == nil {
		e.snapshot.LastSeenTasks = raw
	}
	e.touch()
}

func (e *Engine) restartClock() {
	s := &e.snapshot.State
	shift := s.SimClockSec
	if shift > 0 && len(s.Closures) > 0 {
		for i := range s.Closures {
			s.Closures[i].FromSimSec -= shift
			if s.Closures[i].UntilSimSec != nil {
				u := *s.Closures[i].UntilSimSec - shift
				s.Closures[i].UntilSimSec = &u
			}
		}
	}
	if shift > 0 && len(s.EmergencyLog) > 0 {
		for i := range s.EmergencyLog {
			s.EmergencyLog[i].DeclaredSimSec -= shift
			if s.EmergencyLog[i].AllShelteredSimSec != nil {
				u := *s.EmergencyLog[i].AllShelteredSimSec - shift
				s.EmergencyLog[i].AllShelteredSimSec = &u
			}
			if s.EmergencyLog[i].ClearedSimSec != nil {
				u := *s.EmergencyLog[i].ClearedSimSec - shift
				s.EmergencyLog[i].ClearedSimSec = &u
			}
		}
	}
	if shift > 0 && len(s.DeferredDefects) > 0 {
		for i := range s.DeferredDefects {
			s.DeferredDefects[i].OpenedAtSimSec -= shift
		}
	}
	s.SimClockSec = 0
	s.ShiftStartHour = e.baseShiftStartHour
	s.DayPart = dayPartAt(e.baseShiftStartHour, 0)
	e.applyEnvironment()
}

func (e *Engine) applyEnvironment() {
	s := &e.snapshot.State
	s.WeatherSpeeds = weatherSpeedsFor(s.WeatherMode, s.DayPart, s.Regulation)
	e.snapshot.WeatherSpeeds = s.WeatherSpeeds
}

func (e *Engine) rebuildStandIndex() {
	s := &e.snapshot.State
	e.standByID = make(map[string]Stand)
	if s.AirfieldMode == "CUSTOM" && len(s.CustomElements) > 0 {
		for _, el := range s.CustomElements {
			if el.Kind != "STAND" {
				continue
			}
			label := el.Label
			if label == "" {
				label = strings.TrimPrefix(el.ID, "CUST-ST-")
			}
			complex := el.Complex
			if complex == "" {
				if el.Y < 45 {
					complex = "NORTH"
				} else {
					complex = "SOUTH"
				}
			}
			aircraft := el.AircraftType
			if aircraft == "" {
				aircraft = "Airbus A320-200"
			}
			e.standByID[el.ID] = Stand{
				ID: el.ID, Label: label, Complex: complex, X: el.X, Y: el.Y,
				AircraftType: aircraft, Airline: "Испытательный авиапарк", Status: "IDLE",
			}
		}
	} else {
		for _, st := range BuiltinStands("SVO") {
			e.standByID[st.ID] = st
		}
	}
	for _, p := range s.Phantoms {
		e.standByID[p.ID] = p
	}
	if len(e.standByID) == 0 && s.AirfieldMode == "CUSTOM" {
		for _, st := range BuiltinStands("SVO") {
			e.standByID[st.ID] = st
		}
	}
}

func (e *Engine) spawnCouriersForAirfield() []Courier {
	s := &e.snapshot.State
	type slot struct {
		ID, Label string
	}
	var slots []slot
	if s.AirfieldMode != "CUSTOM" {
		slots = []slot{{"AK_4", "АК-СЗ"}, {"AK_1", "АК-СВ"}}
	} else {
		for _, el := range s.CustomElements {
			if el.Kind != "STORE" {
				continue
			}
			n := 1
			if el.Shuttles != nil {
				n = *el.Shuttles
			}
			if n < 0 {
				n = 0
			}
			for i := 0; i < n; i++ {
				slots = append(slots, slot{el.ID, el.Label})
			}
		}
	}
	count := e.courierCount()
	out := make([]Courier, 0, count)
	for i := 0; i < count && len(slots) > 0; i++ {
		sl := slots[i%len(slots)]
		pt, ok := e.partsStorePoint(sl.ID)
		if !ok {
			continue
		}
		out = append(out, Courier{
			ID: fmt.Sprintf("ZIP-%d", i+1), Label: fmt.Sprintf("шаттл ЗИП-%d", i+1),
			StoreID: sl.ID, X: pt.X, Y: pt.Y, Status: "IDLE",
		})
	}
	return out
}

func (e *Engine) courierCount() int {
	raw := bytes.TrimSpace(e.snapshot.State.ShiftCounts.Couriers)
	if len(raw) > 0 && string(raw) != "null" {
		var f float64
		if json.Unmarshal(raw, &f) == nil {
			return int(f)
		}
	}
	return 2
}

// ensure time import used for helper below
var _ = time.Now
var _ = math.Round
