package engine

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/dimk-charg3d/lineops/engine-go/pkg/core"
)

// rosterState mirrors Roster from src/engine/roster.ts.
type rosterState struct {
	Added   []Worker `json:"added"`
	Removed []string `json:"removed"`
}

func emptyRoster() rosterState {
	return rosterState{Added: []Worker{}, Removed: []string{}}
}

// AirfieldSnapshot mirrors AirfieldSnapshot from src/engine/types.ts.
type AirfieldSnapshot struct {
	Workers            []Worker       `json:"workers"`
	Tasks              []OtoTask      `json:"tasks"`
	AllHistoricalTasks []OtoTask      `json:"allHistoricalTasks"`
	Stats              []DispatchStat `json:"stats"`
	RoiMetrics         RoiMetrics     `json:"roiMetrics"`
	SimClockSec        float64        `json:"simClockSec"`
	ScenarioName       string         `json:"scenarioName"`
	ArchivedTasks      []OtoTask      `json:"archivedTasks,omitempty"`
	Roster             *rosterState   `json:"roster,omitempty"`
	ShiftCounts        *ShiftCounts   `json:"shiftCounts,omitempty"`
}

type pendingAogRaise struct {
	TaskID   string
	WorkerID string
	By       string
}

var technicianNames = []string{
	"Иванов А. В.", "Петров С. И.", "Сидоров М. Е.", "Смирнов Д. А.", "Кузнецов В. П.",
	"Попов Е. В.", "Васильев Н. О.", "Соколов И. К.", "Михайлов А. Г.", "Новиков П. Д.",
	"Федоров С. С.", "Морозов А. И.", "Волков В. В.", "Алексеев Д. М.", "Лебедев К. А.",
	"Семенов Р. Ю.", "Егоров Л. Н.", "Павлов Г. С.", "Козлов Т. А.", "Степанов О. В.",
	"Николаев Ю. П.", "Орлов М. Д.", "Андреев В. К.", "Макаров И. С.", "Никитин А. Е.",
	"Захаров Е. Л.", "Зайцев П. А.", "Соловьев Н. В.", "Борисов Д. И.", "Яковлев С. Г.",
	"Григорьев К. М.", "Романов А. Т.", "Воробьев Р. С.", "Сергеев В. Н.", "Кузьмин Ф. А.",
	"Фролов Г. В.", "Александров Б. Е.", "Дмитриев О. И.", "Королев М. П.", "Гусев Л. А.",
	"Киселев В. Р.", "Ильин Д. С.", "Максимов Е. О.", "Поляков А. Н.", "Сорокин И. Ю.",
}

var otherSurnames = []string{
	"Белов", "Голубев", "Тарасов", "Беляев", "Комаров", "Виноградов", "Богданов", "Филиппов", "Марков", "Герасимов",
	"Баранов", "Медведев", "Антонов", "Жуков", "Ковалев", "Ершов", "Мельников", "Щербаков", "Тимофеев", "Осипов",
	"Калинин", "Афанасьев", "Абрамов", "Гаврилов", "Пономарев", "Белоусов", "Медведков", "Титов", "Кудрявцев", "Быков",
	"Шубин", "Карпов", "Власов", "Ефимов", "Логинов", "Широков", "Суботин", "Денисов", "Громов", "Фомин",
	"Давыдов", "Мартынов", "Журавлев", "Панов", "Носков", "Зуев", "Блинов", "Колесников", "Карасев", "Суханов",
	"Миронов", "Ширяев", "Лазарев", "Чернов", "Гордеев", "Рябов", "Жданов", "Третьяков", "Савин", "Котов",
}

var initialsRunes = []rune("АБВГДЕИКЛМНОПРСТФЮЯ")

func seededRand(seed string) func() float64 {
	h := uint32(2166136261)
	for i := 0; i < len(seed); i++ {
		h = (h ^ uint32(seed[i])) * 16777619
	}
	return func() float64 {
		h += 0x6d2b79f5
		t := h
		t = (t ^ (t >> 15)) * (t | 1)
		t ^= t + uint32(int32(t>>7)*int32(t|61))
		return float64((t ^ (t >> 14))) / 4294967296.0
	}
}

func crewNames(seed string, count int) []string {
	if seed == "" || seed == "SVO" {
		out := make([]string, count)
		for i := 0; i < count; i++ {
			name := technicianNames[i%len(technicianNames)]
			if i >= len(technicianNames) {
				name += fmt.Sprintf(" (%d)", i/len(technicianNames)+1)
			}
			out[i] = name
		}
		return out
	}
	rnd := seededRand(seed)
	pickSurname := func() string { return otherSurnames[int(rnd()*float64(len(otherSurnames)))] }
	pickInitial := func() string {
		i := int(rnd() * float64(len(initialsRunes)))
		if i >= len(initialsRunes) {
			i = len(initialsRunes) - 1
		}
		if i < 0 {
			i = 0
		}
		return string(initialsRunes[i])
	}
	names := make([]string, 0, count)
	used := map[string]bool{}
	for i := 0; len(names) < count; i++ {
		name := pickSurname() + " " + pickInitial() + ". " + pickInitial() + "."
		if i > count*20 {
			name += fmt.Sprintf(" (%d)", len(names)+1)
		}
		if used[name] {
			continue
		}
		used[name] = true
		names = append(names, name)
	}
	return names
}

func fnv1a32(input string) uint32 {
	h := uint32(2166136261)
	for i := 0; i < len(input); i++ {
		h ^= uint32(input[i])
		h = uint32(int32(h) * 16777619)
	}
	return h
}

func phoneFor(workerID string) string {
	a := fnv1a32(workerID)
	b := fnv1a32(workerID + "#lineops")
	op := 900 + int(a%100)
	sub := fmt.Sprintf("%07d", b%10000000)
	return fmt.Sprintf("+7 %d %s-%s-%s", op, sub[0:3], sub[3:5], sub[5:7])
}

var (
	aircraftNarrow     = []string{"Airbus A320-200", "Airbus A320neo", "Airbus A321-200", "Airbus A321neo", "Boeing 737-800", "МС-21-300", "Airbus A220-300", "Boeing 757-200"}
	aircraftWide       = []string{"Boeing 777-300ER", "Airbus A330-300", "Airbus A350-900", "Boeing 767-300ER", "Boeing 747-400"}
	aircraftRegional   = []string{"Superjet 100"}
	aircraftHelicopter = []string{"Ми-8АМТ", "Ми-38", "Ансат", "Ка-32"}
)

var aircraftTypesByGroup = map[string][]string{
	"NARROW":     aircraftNarrow,
	"WIDE":       aircraftWide,
	"REGIONAL":   aircraftRegional,
	"HELICOPTER": aircraftHelicopter,
}

func demoRatingsFor(index int) []AircraftRating {
	const valid = "2027-06-30"
	regional := aircraftRegional
	if index%6 == 5 {
		regional = nil
	}
	first := append(append([]string{}, aircraftNarrow...), regional...)
	ratings := []AircraftRating{{AircraftTypes: first, ValidUntil: valid}}
	if index%3 == 0 {
		until := valid
		if index%7 == 0 {
			until = "2026-09-30"
		}
		ratings = append(ratings, AircraftRating{AircraftTypes: append([]string{}, aircraftWide...), ValidUntil: until})
	}
	if index%8 == 0 {
		ratings = append(ratings, AircraftRating{AircraftTypes: append([]string{}, aircraftHelicopter...), ValidUntil: valid})
	}
	return ratings
}

func demoAuthorizationsFor(index int, category string) []string {
	auths := []string{}
	switch category {
	case "B1":
		if index%2 == 0 {
			auths = append(auths, "WHEEL_BRAKE")
		}
		if index%4 == 0 {
			auths = append(auths, "ENGINE_RUN_UP")
		}
		if index%6 == 0 {
			auths = append(auths, "BORESCOPE")
		}
		if index%8 == 0 {
			auths = append(auths, "COMPOSITE_REPAIR")
		}
	case "B2":
		if index%3 == 0 {
			auths = append(auths, "NDT")
		}
	case "A":
		if index%3 == 0 {
			auths = append(auths, "WHEEL_BRAKE")
		}
	}
	return auths
}

var svoBasePosts = map[string][]string{
	"PTO_1":     {"STAND_162A", "STAND_162", "STAND_146", "STAND_147A", "STAND_144", "STAND_145"},
	"PARKING_1": {"STAND_139A", "STAND_141", "STAND_137", "STAND_124", "STAND_142", "STAND_125"},
	"PTO_2":     {"STAND_26", "STAND_25", "STAND_27", "STAND_24", "STAND_28", "STAND_23"},
	"PARKING_2": {"STAND_48", "STAND_49", "STAND_47", "STAND_50", "STAND_46", "STAND_45"},
	"AK_4":      {"STAND_176", "STAND_175", "STAND_174", "STAND_190", "STAND_182", "STAND_173"},
	"AK_1":      {"STAND_104", "STAND_104A", "STAND_111A", "STAND_97", "STAND_109A", "STAND_112B"},
	"AK_5":      {"STAND_4", "STAND_2", "STAND_3", "STAND_5", "STAND_6", "STAND_1A"},
}

func defaultParkingGSE(parkingID string, index int) map[string]float64 {
	gse := []map[string]float64{
		{"LIFT": 2, "AVIONICS_TEST_SET": 1, "BORESCOPE_CART": 1, "OIL_TRUCK": 1, "GPU": 1, "NITROGEN_CART": 1, "HYDRAULIC_CART": 1, "WHEEL_CHANGE_TRUCK": 1},
		{"LIFT": 1, "AVIONICS_TEST_SET": 1, "FUEL_TRUCK": 1, "OIL_TRUCK": 1, "BORESCOPE_CART": 1, "GPU": 1, "NITROGEN_CART": 1, "OXYGEN_CART": 1, "AIR_START_UNIT": 1},
	}
	var src map[string]float64
	switch parkingID {
	case "PARKING_1":
		src = gse[0]
	case "PARKING_2":
		src = gse[1]
	default:
		src = gse[index%len(gse)]
	}
	out := make(map[string]float64, len(src))
	for k, v := range src {
		out[k] = v
	}
	return out
}

type poolParking struct {
	ID    string
	Label string
	X     float64
	Y     float64
}

func (e *Engine) configureVehiclePool(parkings []poolParking, pooled float64) {
	s := &e.snapshot.State
	n := len(parkings)
	pool := make([]VehicleParking, 0, n)
	for i, p := range parkings {
		count := 0.0
		if n > 0 {
			count = math.Floor(pooled / float64(n))
			if i < int(pooled)%n {
				count++
			}
		}
		if count < 0 {
			count = 0
		}
		kinds := defaultParkingGSE(p.ID, i)
		capKinds := make(map[string]float64, len(kinds))
		for k, v := range kinds {
			capKinds[k] = v
		}
		pool = append(pool, VehicleParking{
			ID: p.ID, Label: p.Label, X: p.X, Y: p.Y,
			Available: count, Capacity: count, Kinds: kinds, KindsCapacity: capKinds,
		})
	}
	s.VehiclePool = pool
	e.snapshot.VehiclePool = cloneSlice(pool)
}

func extractCustomStands(elements []AirportElement) []Stand {
	out := make([]Stand, 0)
	for _, el := range elements {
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
		out = append(out, Stand{
			ID: el.ID, Label: label, Complex: complex, X: el.X, Y: el.Y,
			AircraftType: aircraft, Airline: "Испытательный авиапарк", Status: "IDLE",
		})
	}
	return out
}

func spawnFacilitiesFor(s State) []AirportElement {
	if s.AirfieldMode == "CUSTOM" && len(s.CustomElements) > 0 {
		facs := extractCustomFacilities(s.CustomElements)
		for i := range facs {
			if facs[i].Complex == "" {
				if facs[i].Y < 45 {
					facs[i].Complex = "NORTH"
				} else {
					facs[i].Complex = "SOUTH"
				}
			}
		}
		return facs
	}
	return svoFacilities()
}

func spawnStandsFor(s State) []Stand {
	if s.AirfieldMode == "CUSTOM" && len(s.CustomElements) > 0 {
		stands := extractCustomStands(s.CustomElements)
		if len(stands) > 0 {
			return stands
		}
	}
	return BuiltinStands("SVO")
}

func airportKeyOf(mode string, elements []AirportElement, connections []AirportConnection) string {
	if mode == "SVO" {
		return "SVO"
	}
	type elShape struct {
		ID   string `json:"-"`
		Kind string `json:"-"`
		X    int    `json:"-"`
		Y    int    `json:"-"`
	}
	els := make([]any, 0, len(elements))
	for _, e := range elements {
		els = append(els, []any{e.ID, e.Kind, int(math.Round(e.X * 100)), int(math.Round(e.Y * 100))})
	}
	conns := make([]any, 0, len(connections))
	for _, c := range connections {
		conns = append(conns, []any{c.ID, c.Kind, c.From, c.To})
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode([]any{els, conns}); err != nil {
		return "CUSTOM"
	}
	shape := strings.TrimSuffix(buf.String(), "\n")
	return "CUSTOM:" + fnvBase36(shape)
}

func fnvBase36(s string) string {
	h := uint32(2166136261)
	for _, r := range s {
		// JS charCodeAt works on UTF-16 code units; the airport fingerprint is
		// only meaningful for ASCII ids/kinds, but handle BMP runes too.
		if r > 0xffff {
			for _, u := range []uint16{uint16(0xD800 + (r-0x10000)/0x400), uint16(0xDC00 + (r-0x10000)%0x400)} {
				h = uint32(int32(h^uint32(u)) * 16777619)
			}
		} else {
			h = uint32(int32(h^uint32(r)) * 16777619)
		}
	}
	return strconv.FormatUint(uint64(h), 36)
}

func (e *Engine) spawnShift() []Worker {
	s := &e.snapshot.State
	counts := s.ShiftCounts
	facilities := spawnFacilitiesFor(*s)
	standsList := spawnStandsFor(*s)
	if len(facilities) == 0 {
		facilities = []AirportElement{{ID: "BASE_DEFAULT", Label: "Главная база полигона", Code: "ПТО-1", Complex: "NORTH", Kind: "DUTY_STATION", X: 50, Y: 50}}
	}
	ptoBases := make([]AirportElement, 0)
	parkBases := make([]AirportElement, 0)
	hangarBases := make([]AirportElement, 0)
	for _, b := range facilities {
		switch b.Kind {
		case "PARKING":
			parkBases = append(parkBases, b)
		case "HANGAR", "HANGAR_BASE":
			hangarBases = append(hangarBases, b)
		default:
			ptoBases = append(ptoBases, b)
		}
	}
	isCustom := s.AirfieldMode == "CUSTOM"
	crewSeed := e.airportKey
	if crewSeed == "" {
		crewSeed = airportKeyOf(s.AirfieldMode, s.CustomElements, s.CustomConnections)
	}
	baseComplex := func(b AirportElement) string {
		if b.Complex != "" {
			return b.Complex
		}
		if b.Y < 47.37 {
			return "NORTH"
		}
		return "SOUTH"
	}
	minDist := func(a, b AirportElement) float64 {
		return math.Hypot((a.X-b.X)*40, (a.Y-b.Y)*28)
	}
	nearestOf := func(pool []AirportElement, p AirportElement) AirportElement {
		best := pool[0]
		for _, b := range pool[1:] {
			if minDist(b, p) < minDist(best, p) {
				best = b
			}
		}
		return best
	}
	zoneOf := func(pool []AirportElement, base AirportElement) []Stand {
		out := make([]Stand, 0)
		for _, st := range standsList {
			sp := AirportElement{X: st.X, Y: st.Y}
			if nearestOf(pool, sp).ID == base.ID {
				out = append(out, st)
			}
		}
		return out
	}
	standIDs := map[string]bool{}
	for _, st := range standsList {
		standIDs[st.ID] = true
	}
	postsOf := func(base AirportElement) []string {
		if !isCustom {
			if posts, ok := svoBasePosts[base.ID]; ok {
				all := len(posts) > 0
				for _, id := range posts {
					if !standIDs[id] {
						all = false
						break
					}
				}
				if all {
					return posts
				}
			}
		}
		pool := ptoBases
		if base.Kind == "PARKING" {
			pool = parkBases
		} else if !containsFacility(ptoBases, base.ID) {
			pool = []AirportElement{base}
		}
		zone := zoneOf(pool, base)
		picked := make([]Stand, 0)
		for len(picked) < 6 && len(picked) < len(zone) {
			bestIdx := -1
			bestGap := -1.0
			for i, st := range zone {
				used := false
				for _, p := range picked {
					if p.ID == st.ID {
						used = true
						break
					}
				}
				if used {
					continue
				}
				gap := minDist(AirportElement{X: st.X, Y: st.Y}, base)
				for _, p := range picked {
					if d := math.Hypot((p.X-st.X)*40, (p.Y-st.Y)*28); d < gap {
						gap = d
					}
				}
				if gap > bestGap {
					bestGap, bestIdx = gap, i
				}
			}
			if bestIdx < 0 {
				break
			}
			picked = append(picked, zone[bestIdx])
		}
		out := make([]string, len(picked))
		for i, st := range picked {
			out[i] = st.ID
		}
		return out
	}

	personalVehicles := 0.0
	hasParkings := len(parkBases) > 0 || (!isCustom && len(s.CustomElements) == 0)
	if !hasParkings {
		personalVehicles = counts.Vehicles
	} else if isCustom && len(parkBases) == 0 && len(s.CustomElements) > 0 {
		// bases != REAL_SVO_FACILITIES on a custom polygon without parking:
		// personalVehicleShare gives all vehicles to workers.
		personalVehicles = counts.Vehicles
	}
	// SVO uses REAL_SVO_FACILITIES identity: hasParkings is true -> 0 shared.
	if !isCustom {
		personalVehicles = 0
	}

	customPlan := isCustom && len(ptoBases) > 0
	roundRobin := func(pool []AirportElement) func() AirportElement {
		weight := make(map[string]float64, len(pool))
		total := 0.0
		for _, b := range pool {
			w := 0.0
			if len(standsList) > 0 {
				w = float64(len(zoneOf(pool, b)))
			} else {
				w = 1
			}
			weight[b.ID] = w
			total += w
		}
		if total == 0 {
			total = 1
		}
		current := make(map[string]float64, len(pool))
		return func() AirportElement {
			pick := pool[0]
			for _, b := range pool {
				current[b.ID] += weight[b.ID]
				if current[b.ID] > current[pick.ID] {
					pick = b
				}
			}
			current[pick.ID] -= total
			return pick
		}
	}
	nextBase := map[string]func() AirportElement{}
	pairBase := map[string]AirportElement{}
	if customPlan {
		nextBase["B1"] = roundRobin(ptoBases)
		nextBase["B2"] = roundRobin(ptoBases)
		if len(parkBases) > 0 {
			nextBase["A"] = roundRobin(parkBases)
		} else {
			nextBase["A"] = roundRobin(ptoBases)
		}
	}
	customBaseFor := func(catCode string, num int) AirportElement {
		pairIdx := (num - 1) / 2
		if num%2 == 1 || pairBase[catCode].ID == "" {
			if catCode != "A" && len(hangarBases) > 0 && pairIdx%6 == 5 {
				pairBase[catCode] = hangarBases[(pairIdx/6)%len(hangarBases)]
			} else {
				pairBase[catCode] = nextBase[catCode]()
			}
		}
		return pairBase[catCode]
	}
	getBaseForRole := func(catCode string, roleIdx int) AirportElement {
		if catCode == "A" && len(parkBases) > 0 {
			return parkBases[roleIdx%len(parkBases)]
		}
		if catCode == "A" && len(ptoBases) > 1 {
			north := make([]AirportElement, 0)
			south := make([]AirportElement, 0)
			for _, b := range ptoBases {
				if baseComplex(b) == "NORTH" {
					north = append(north, b)
				} else {
					south = append(south, b)
				}
			}
			if len(north) > 0 && len(south) > 0 {
				half := south
				if roleIdx%2 == 0 {
					half = north
				}
				return half[(roleIdx/2)%len(half)]
			}
		}
		if (catCode == "B1" || catCode == "B2") && len(hangarBases) > 0 && roleIdx%3 == 2 {
			return hangarBases[roleIdx%len(hangarBases)]
		}
		if len(ptoBases) > 0 {
			return ptoBases[roleIdx%len(ptoBases)]
		}
		return facilities[roleIdx%len(facilities)]
	}

	total := int(counts.B1 + counts.B2 + counts.CatA)
	names := crewNames(crewSeed, total)
	workers := make([]Worker, 0, total)
	nameIdx := 0
	patrolIdx := 0
	stationIdx := 0
	stationPerBase := map[string]int{}
	patrolsAtBase := map[string]int{}
	vehicleAllocated := 0.0

	createWorker := func(catCode, category, prefix string, num int) Worker {
		isPatrol := num%2 == 1
		if isPatrol {
			patrolIdx++
		} else {
			stationIdx++
		}
		roleIdx := stationIdx
		if isPatrol {
			roleIdx = patrolIdx
		}
		var baseObj AirportElement
		if customPlan {
			baseObj = customBaseFor(catCode, num)
		} else {
			arg := roleIdx
			if catCode == "A" {
				arg = num
			}
			baseObj = getBaseForRole(catCode, arg)
		}
		patrolNo := 0
		if isPatrol {
			if customPlan {
				patrolsAtBase[baseObj.ID]++
				patrolNo = patrolsAtBase[baseObj.ID]
			} else {
				patrolNo = patrolIdx
			}
		}
		hasVehicle := (len(parkBases) == 0 || (isPatrol && patrolNo%2 == 1)) && vehicleAllocated < personalVehicles
		if hasVehicle {
			vehicleAllocated++
		}
		posts := postsOf(baseObj)
		dutyStandID := ""
		if !isPatrol {
			stationPerBase[baseObj.ID]++
			atBase := stationPerBase[baseObj.ID]
			if atBase%3 == 0 && len(posts) > 0 {
				dutyStandID = posts[(atBase/3)%len(posts)]
			}
		}
		x, y := baseObj.X, baseObj.Y
		if dutyStandID != "" {
			for _, st := range standsList {
				if st.ID == dutyStandID {
					x, y = st.X, st.Y
					break
				}
			}
		}
		name := names[nameIdx%len(names)]
		nameIdx++
		vehicle := "WALK"
		if hasVehicle {
			vehicle = "APRON_VEHICLE"
		}
		status := "FREE_STATIONARY"
		if isPatrol {
			status = "FREE_PATROLLING"
		}
		patrolPref := isPatrol
		dispatched := 0
		w := Worker{
			ID:                 fmt.Sprintf("w-%s-%02d", prefix, num),
			Name:               name,
			Category:           category,
			CategoryCode:       catCode,
			Status:             status,
			X:                  x,
			Y:                  y,
			BaseID:             baseObj.ID,
			Vehicle:            vehicle,
			IsPatrolPreference: &patrolPref,
			DispatchedCount:    &dispatched,
		}
		if dutyStandID != "" {
			ds := dutyStandID
			w.DutyStandID = &ds
		}
		if crewSeed != "" && crewSeed != "SVO" {
			w.Phone = phoneFor(fmt.Sprintf("%s:%s-%d", crewSeed, prefix, num))
		}
		if isPatrol {
			var path []Point
			if isCustom && len(s.CustomElements) > 0 {
				path = e.customPatrolWaypoints(w)
				if len(path) >= 2 {
					w.PathWaypoints = path
					w.X, w.Y = path[0].X, path[0].Y
				} else {
					w.Status = "FREE_STATIONARY"
					patrolPref = false
					w.IsPatrolPreference = &patrolPref
					w.PathWaypoints = nil
				}
			} else {
				path = e.svoPatrolWaypoints(w)
				if len(path) > 0 {
					w.PathWaypoints = path
					w.X, w.Y = path[0].X, path[0].Y
				}
			}
			zero := 0
			w.CurrentSegmentIndex = &zero
		}
		return w
	}

	for i := 1; i <= int(counts.B1); i++ {
		workers = append(workers, createWorker("B1", "ENGINES_AIRFRAME", "b1", i))
	}
	for i := 1; i <= int(counts.B2); i++ {
		workers = append(workers, createWorker("B2", "AVIONICS", "b2", i))
	}
	for i := 1; i <= int(counts.CatA); i++ {
		workers = append(workers, createWorker("A", "GENERAL_MECHANIC", "a", i))
	}
	for i := range workers {
		ratings := demoRatingsFor(i)
		auths := demoAuthorizationsFor(i, workers[i].CategoryCode)
		workers[i].Ratings = &ratings
		workers[i].Authorizations = &auths
	}

	svoGseOnly := len(parkBases) == 0 && !isCustom && len(s.CustomElements) == 0
	poolParkings := make([]poolParking, 0)
	if svoGseOnly {
		for _, f := range core.SVO.Data.Facilities {
			if f.Type == "PARKING" {
				poolParkings = append(poolParkings, poolParking{ID: f.ID, Label: f.Code, X: f.X, Y: f.Y})
			}
		}
	} else {
		for _, b := range parkBases {
			label := b.Code
			if label == "" {
				label = b.Label
			}
			poolParkings = append(poolParkings, poolParking{ID: b.ID, Label: label, X: b.X, Y: b.Y})
		}
	}
	e.configureVehiclePool(poolParkings, counts.Vehicles-vehicleAllocated)

	return e.applyRoster(workers, e.roster, facilities)
}

func containsFacility(list []AirportElement, id string) bool {
	for _, f := range list {
		if f.ID == id {
			return true
		}
	}
	return false
}

func (e *Engine) applyRoster(generated []Worker, roster rosterState, facilities []AirportElement) []Worker {
	removed := map[string]bool{}
	for _, id := range roster.Removed {
		removed[id] = true
	}
	for _, w := range roster.Added {
		removed[w.ID] = true
	}
	out := make([]Worker, 0, len(generated)+len(roster.Added))
	for _, w := range generated {
		if !removed[w.ID] {
			out = append(out, w)
		}
	}
	for _, saved := range roster.Added {
		w := saved
		var base *AirportElement
		for i := range facilities {
			if facilities[i].ID == w.BaseID {
				base = &facilities[i]
				break
			}
		}
		if base == nil {
			for i := range facilities {
				if facilities[i].Kind != "PARKING" {
					base = &facilities[i]
					break
				}
			}
		}
		if base == nil && len(facilities) > 0 {
			base = &facilities[0]
		}
		w.Status = "FREE_STATIONARY"
		if base != nil {
			w.BaseID = base.ID
			w.X, w.Y = base.X, base.Y
		}
		w.CurrentTaskID = ""
		w.PathWaypoints = nil
		w.CurrentSegmentIndex = nil
		zero := 0
		w.DispatchedCount = &zero
		out = append(out, w)
	}
	return out
}

// --- New worker validation / hiring (src/engine/roster.ts) -----------------

type newWorkerInput struct {
	LastName          string           `json:"lastName"`
	FirstName         string           `json:"firstName"`
	MiddleName        string           `json:"middleName"`
	Position          string           `json:"position"`
	Phone             string           `json:"phone"`
	CategoryCode      string           `json:"categoryCode"`
	BaseID            string           `json:"baseId"`
	Vehicle           string           `json:"vehicle"`
	AircraftGroups    []string         `json:"aircraftGroups"`
	RatingsValidUntil string           `json:"ratingsValidUntil"`
	Authorizations    []string         `json:"authorizations"`
	Ratings           []AircraftRating `json:"ratings"`
	// Legacy direct-worker payload fields.
	ID             string   `json:"id"`
	Name           string   `json:"name"`
	Category       string   `json:"category"`
	Status         string   `json:"status"`
	X              *float64 `json:"x"`
	Y              *float64 `json:"y"`
	EmployeeNumber string   `json:"employeeNumber"`
	ExternalAck    *bool    `json:"externalAck"`
}

var (
	workerNamePersonRe = regexp.MustCompile(`^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё' -]{0,39}$`)
	workerPhoneRe      = regexp.MustCompile(`^\+?[\d\s()-]{6,20}$`)
	workerDateRe       = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
)

var (
	defaultPositions = map[string]string{
		"B1": "Инженер по ТО ВС (планер и двигатели)",
		"B2": "Инженер по ТО ВС (авионика)",
		"A":  "Авиатехник линейного ТО",
	}
	categoryByCode = map[string]string{
		"B1": "ENGINES_AIRFRAME",
		"B2": "AVIONICS",
		"A":  "GENERAL_MECHANIC",
	}
)

func cleanSpaces(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

func validateNewWorker(in newWorkerInput, facilities []AirportElement) string {
	if !workerNamePersonRe.MatchString(cleanSpaces(in.LastName)) {
		return "Фамилия: буквы, дефис, до 40 знаков"
	}
	if !workerNamePersonRe.MatchString(cleanSpaces(in.FirstName)) {
		return "Имя: буквы, дефис, до 40 знаков"
	}
	if cleanSpaces(in.MiddleName) != "" && !workerNamePersonRe.MatchString(cleanSpaces(in.MiddleName)) {
		return "Отчество: буквы, дефис, до 40 знаков"
	}
	if in.CategoryCode != "B1" && in.CategoryCode != "B2" && in.CategoryCode != "A" {
		return "Категория допуска: B1, B2 или A"
	}
	foundBase := false
	for _, f := range facilities {
		if f.ID == in.BaseID && f.Kind != "PARKING" {
			foundBase = true
			break
		}
	}
	if !foundBase {
		return "База: выберите пункт ПТО или ангар"
	}
	if in.Vehicle != "WALK" && in.Vehicle != "APRON_VEHICLE" {
		return "Транспорт: пешком или служебная машина"
	}
	if cleanSpaces(in.Phone) != "" && !workerPhoneRe.MatchString(cleanSpaces(in.Phone)) {
		return "Телефон: цифры, «+», пробелы и скобки, 6–20 знаков"
	}
	if len([]rune(cleanSpaces(in.Position))) > 60 {
		return "Должность: не длиннее 60 знаков"
	}
	if in.RatingsValidUntil != "" && !workerDateRe.MatchString(in.RatingsValidUntil) {
		return "Срок допуска: дата ГГГГ-ММ-ДД"
	}
	return ""
}

func (e *Engine) buildHire(in newWorkerInput, facilities []AirportElement) (Worker, error) {
	id, err := e.nextHireID(in.CategoryCode)
	if err != nil {
		return Worker{}, err
	}
	var base AirportElement
	for _, f := range facilities {
		if f.ID == in.BaseID {
			base = f
			break
		}
	}
	if base.ID == "" {
		for _, f := range facilities {
			if f.Kind != "PARKING" {
				base = f
				break
			}
		}
	}
	last, first, middle := cleanSpaces(in.LastName), cleanSpaces(in.FirstName), cleanSpaces(in.MiddleName)
	fullName := strings.Join([]string{last, first, middle}, " ")
	fullName = strings.Join(strings.Fields(fullName), " ")
	position := cleanSpaces(in.Position)
	if position == "" {
		position = defaultPositions[in.CategoryCode]
	}
	w := Worker{
		ID:           id,
		Name:         workerShortName(last, first, middle),
		FullName:     fullName,
		Position:     position,
		Phone:        cleanSpaces(in.Phone),
		Category:     categoryByCode[in.CategoryCode],
		CategoryCode: in.CategoryCode,
		Status:       "FREE_STATIONARY",
		BaseID:       base.ID,
		X:            base.X,
		Y:            base.Y,
		Vehicle:      in.Vehicle,
	}
	patrolPref := false
	w.IsPatrolPreference = &patrolPref
	dispatched := 0
	w.DispatchedCount = &dispatched
	if len(in.Ratings) > 0 {
		ratings := in.Ratings
		w.Ratings = &ratings
	} else if in.AircraftGroups != nil && len(in.AircraftGroups) < 3 {
		types := make([]string, 0)
		for _, g := range in.AircraftGroups {
			types = append(types, aircraftTypesByGroup[g]...)
		}
		until := in.RatingsValidUntil
		if until == "" {
			until = "2027-06-30"
		}
		ratings := []AircraftRating{{AircraftTypes: types, ValidUntil: until}}
		w.Ratings = &ratings
	}
	if len(in.Authorizations) > 0 {
		auths := append([]string(nil), in.Authorizations...)
		w.Authorizations = &auths
	}
	if in.EmployeeNumber != "" {
		w.EmployeeNumber = in.EmployeeNumber
	}
	if in.ExternalAck != nil {
		v := *in.ExternalAck
		w.ExternalAck = &v
	}
	return w, nil
}

func (e *Engine) syncRosterRaw() {
	raw, err := json.Marshal(e.roster)
	if err != nil {
		return
	}
	e.snapshot.Roster = raw
}

func (e *Engine) rosterAdd(w Worker) {
	// remove any existing removed marker for this id, then append to added
	removed := make([]string, 0, len(e.roster.Removed))
	for _, id := range e.roster.Removed {
		if id != w.ID {
			removed = append(removed, id)
		}
	}
	e.roster.Removed = removed
	e.roster.Added = append(e.roster.Added, w)
	e.syncRosterRaw()
}

func (e *Engine) rosterUpdateProfile(workerID string, profile map[string]any) {
	if len(profile) == 0 {
		return
	}
	for i := range e.roster.Added {
		if e.roster.Added[i].ID != workerID {
			continue
		}
		w := &e.roster.Added[i]
		if v, ok := profile["name"].(string); ok {
			w.Name = v
		}
		if v, ok := profile["fullName"].(string); ok {
			w.FullName = v
		}
		if v, ok := profile["position"].(string); ok {
			w.Position = v
		}
		if v, ok := profile["phone"].(string); ok {
			w.Phone = v
		}
		if v, ok := profile["categoryCode"].(string); ok {
			w.CategoryCode = v
		}
		if v, ok := profile["category"].(string); ok {
			w.Category = v
		}
		if v, ok := profile["baseId"].(string); ok {
			w.BaseID = v
		}
		if v, ok := profile["vehicle"].(string); ok {
			w.Vehicle = v
		}
		if v, ok := profile["ratings"].(*[]AircraftRating); ok {
			w.Ratings = v
		}
		if v, ok := profile["walkKmH"].(*float64); ok {
			w.WalkKmH = v
		}
	}
	e.syncRosterRaw()
}

func (e *Engine) rosterRemove(workerID string) {
	found := false
	kept := e.roster.Added[:0]
	for _, w := range e.roster.Added {
		if w.ID == workerID {
			found = true
			continue
		}
		kept = append(kept, w)
	}
	e.roster.Added = kept
	if !found {
		e.roster.Removed = append(e.roster.Removed, workerID)
	}
	e.syncRosterRaw()
}

// keep sort imported for custom spot helpers used elsewhere
var _ = sort.Strings
