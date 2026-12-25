package engine

import (
	"encoding/json"
	"math"
	"reflect"
	"strconv"
	"strings"
)

type regParamKind int

const (
	regNumber regParamKind = iota
	regBool
	regChoice
)

type regParam struct {
	Key     string
	Kind    regParamKind
	Min     float64
	Max     float64
	Step    float64
	Unit    string
	Label   string
	Options map[string]string // id -> label, insertion order kept separately
	Order   []string
}

func defaultRegulation() Regulation {
	return Regulation{
		ReassignGainMin:      3,
		ReassignGainTightMin: 1.5,
		Reassign:             true,
		Cascade:              true,
		CascadeConfirm:       false,
		CascadeDispatched:    true,
		PreemptAogScore:      5,
		PreemptUrgentScore:   3,
		PreemptLowMax:        1.5,
		PreemptAlmostDone:    0.6,
		PreferExactCategory:  true,
		MinDistanceWithinSla: false,
		FatigueTieBreak:      true,
		Lookahead:            true,
		Reposition:           true,
		RepositionGainMin:    6,
		QueueAwareSla:        true,
		OverdueWeight:        0.5,
		SlaMinutes:           15,
		PriorityMode:         "AOG_FIRST",
		Algorithm:            "GLOBAL",
		DispatchMode:         "SEMI",
		RequireCloseApproval: true,
		DisableMovement:      false,
		ForceVehicle:         false,
		SlaWarnMin:           5,
		ReplySec:             180,
		AogReplySec:          60,
		AnomalyQueueMin:      10,
		AnomalyReplySec:      60,
		AnomalyRouteStallSec: 60,
		AnomalyGpsLostSec:    45,
		DeclineCooldownMin:   5,
		AutoAckMinSec:        4,
		AutoAckMaxSec:        12,
		WalkKmH:              5.0,
		VehicleKmH:           20,
		VehicleBoardingMin:   10.0 / 60.0,
		PartPickupMin:        30.0 / 60.0,
		PartOrderMin:         60,
		TaxiClearanceMin:     2,
		RunwayClearanceMin:   5,
		AirsideKmH:           15,
		EscortWaitMin:        6,
		TowKmH:               5,
		RepairSpeedup:        4,
		RateB1Rub:            1100,
		RateB2Rub:            1100,
		RateARub:             800,
		NightSurchargePct:    20,
		DowntimeRubPerMin:    45 * 95,
		Mcc:                  true,
		MccDecisionSec:       90,
		MccInspectPct:        20,
		MccDeferPartMin:      30,
	}
}

func choiceParam(key, label string, ids ...string) regParam {
	p := regParam{Key: key, Kind: regChoice, Label: label, Options: map[string]string{}}
	for _, id := range ids {
		p.Order = append(p.Order, id)
	}
	return p
}

var regulationParams = []regParam{
	{Key: "slaMinutes", Kind: regNumber, Min: 5, Max: 60, Step: 1, Unit: "мин", Label: "Норматив прибытия бригады"},
	{Key: "priorityMode", Kind: regChoice, Label: "Что важнее при нехватке людей", Options: map[string]string{"AOG_FIRST": "Сначала AOG", "SLA_FIRST": "Сначала норматив"}, Order: []string{"AOG_FIRST", "SLA_FIRST"}},
	{Key: "slaWarnMin", Kind: regNumber, Min: 1, Max: 15, Step: 1, Unit: "мин", Label: "Предупреждать заранее"},
	{Key: "cascade", Kind: regBool, Label: "Критичный вызов снимает с плановой работы"},
	{Key: "cascadeConfirm", Kind: regBool, Label: "Снимать только с подтверждения начальника смены"},
	{Key: "cascadeDispatched", Kind: regBool, Label: "Разворачивать бригаду в пути при AOG"},
	{Key: "minDistanceWithinSla", Kind: regBool, Label: "Оптимизация пробега техники внутри SLA"},
	{Key: "requireCloseApproval", Kind: regBool, Label: "Подтверждение закрытия работ (CRS)"},
	{Key: "disableMovement", Kind: regBool, Label: "Отключение перемещения"},
	{Key: "preemptAogScore", Kind: regNumber, Min: 1, Max: 20, Step: 0.5, Label: "Порог критичности AOG для снятия"},
	{Key: "preemptUrgentScore", Kind: regNumber, Min: 1, Max: 20, Step: 0.5, Label: "Порог для срочного вызова"},
	{Key: "preemptLowMax", Kind: regNumber, Min: 0.5, Max: 5, Step: 0.5, Label: "Какую работу можно прервать"},
	{Key: "preemptAlmostDone", Kind: regNumber, Min: 0.1, Max: 1, Step: 0.05, Label: "Не прерывать почти законченное"},
	{Key: "replySec", Kind: regNumber, Min: 20, Max: 300, Step: 5, Unit: "с", Label: "Ожидание ответа на обычный вызов"},
	{Key: "aogReplySec", Kind: regNumber, Min: 10, Max: 120, Step: 5, Unit: "с", Label: "Ожидание ответа на AOG"},
	{Key: "anomalyQueueMin", Kind: regNumber, Min: 3, Max: 60, Step: 1, Unit: "мин", Label: "Аномалия: вызов в очереди"},
	{Key: "anomalyReplySec", Kind: regNumber, Min: 20, Max: 300, Step: 10, Unit: "с", Label: "Аномалия: инженер не отвечает"},
	{Key: "anomalyRouteStallSec", Kind: regNumber, Min: 20, Max: 600, Step: 10, Unit: "с", Label: "Аномалия: остаток пути не тает"},
	{Key: "anomalyGpsLostSec", Kind: regNumber, Min: 15, Max: 300, Step: 5, Unit: "с", Label: "Аномалия: GPS потерян"},
	{Key: "declineCooldownMin", Kind: regNumber, Min: 0, Max: 30, Step: 1, Unit: "мин", Label: "Пауза после отказа"},
	{Key: "autoAckMinSec", Kind: regNumber, Min: 1, Max: 120, Step: 1, Unit: "с", Label: "Симуляция: ответ инженера не раньше"},
	{Key: "autoAckMaxSec", Kind: regNumber, Min: 1, Max: 240, Step: 1, Unit: "с", Label: "Симуляция: ответ инженера не позже"},
	{Key: "dispatchMode", Kind: regChoice, Label: "Режим работы", Options: map[string]string{"AUTO": "Автомат", "SEMI": "Полуавтомат"}, Order: []string{"AUTO", "SEMI"}},
	{Key: "algorithm", Kind: regChoice, Label: "Алгоритм назначения", Options: map[string]string{"GLOBAL": "LineOps", "GREEDY": "Жадный по графу", "DIRECT": "Ближайший по прямой", "ZONE": "По зонам", "FIFO": "По очереди"}, Order: []string{"GLOBAL", "GREEDY", "DIRECT", "ZONE", "FIFO"}},
	{Key: "queueAwareSla", Kind: regBool, Label: "Учитывать, сколько вызов уже ждёт"},
	{Key: "overdueWeight", Kind: regNumber, Min: 0, Max: 2, Step: 0.05, Label: "Штраф за опоздание"},
	{Key: "preferExactCategory", Kind: regBool, Label: "Сначала точная квалификация"},
	{Key: "fatigueTieBreak", Kind: regBool, Label: "Ротация при равном времени"},
	{Key: "lookahead", Kind: regBool, Label: "Резерв за заканчивающим рядом"},
	{Key: "reassign", Kind: regBool, Label: "Переброска в пути"},
	{Key: "reassignGainMin", Kind: regNumber, Min: 0.5, Max: 10, Step: 0.5, Unit: "мин", Label: "Выигрыш для переброски"},
	{Key: "reassignGainTightMin", Kind: regNumber, Min: 0.5, Max: 10, Step: 0.5, Unit: "мин", Label: "Выигрыш, когда норматив под угрозой"},
	{Key: "reposition", Kind: regBool, Label: "Перестановка в простое"},
	{Key: "repositionGainMin", Kind: regNumber, Min: 1, Max: 20, Step: 1, Unit: "мин", Label: "Когда переставлять"},
	{Key: "walkKmH", Kind: regNumber, Min: 3, Max: 7, Step: 0.1, Unit: "км/ч", Label: "Скорость пешком"},
	{Key: "vehicleKmH", Kind: regNumber, Min: 10, Max: 40, Step: 1, Unit: "км/ч", Label: "Скорость машины по перрону"},
	{Key: "vehicleBoardingMin", Kind: regNumber, Min: 0, Max: 5, Step: 0.1, Unit: "мин", Label: "Пересадка на машину"},
	{Key: "partPickupMin", Kind: regNumber, Min: 0, Max: 10, Step: 0.1, Unit: "мин", Label: "Получение детали на складе"},
	{Key: "partOrderMin", Kind: regNumber, Min: 5, Max: 720, Step: 5, Unit: "мин", Label: "Поставка детали, которой нет на складах"},
	{Key: "taxiClearanceMin", Kind: regNumber, Min: 0, Max: 15, Step: 0.5, Unit: "мин", Label: "Борт на рулёжке: ждать разрешения"},
	{Key: "runwayClearanceMin", Kind: regNumber, Min: 0, Max: 20, Step: 0.5, Unit: "мин", Label: "Борт на полосе: ждать разрешения"},
	{Key: "airsideKmH", Kind: regNumber, Min: 5, Max: 30, Step: 1, Unit: "км/ч", Label: "Скорость по лётному полю"},
	{Key: "escortWaitMin", Kind: regNumber, Min: 0, Max: 30, Step: 1, Unit: "мин", Label: "Подача машины сопровождения"},
	{Key: "towKmH", Kind: regNumber, Min: 2, Max: 15, Step: 1, Unit: "км/ч", Label: "Скорость буксировки"},
	{Key: "repairSpeedup", Kind: regNumber, Min: 1, Max: 20, Step: 1, Unit: "×", Label: "Скорость ремонта в симуляции"},
	{Key: "forceVehicle", Kind: regBool, Label: "Принудительный спецтранспорт"},
	{Key: "mcc", Kind: regBool, Label: "Осмотр и решение MCC"},
	{Key: "mccDecisionSec", Kind: regNumber, Min: 20, Max: 600, Step: 10, Unit: "с", Label: "Ждать решения MCC"},
	{Key: "mccInspectPct", Kind: regNumber, Min: 5, Max: 50, Step: 5, Unit: "%", Label: "Осмотр — доля работ"},
	{Key: "mccDeferPartMin", Kind: regNumber, Min: 5, Max: 240, Step: 5, Unit: "мин", Label: "Предлагать отсрочку, если деталь позже"},
	{Key: "rateB1Rub", Kind: regNumber, Min: 300, Max: 5000, Step: 50, Unit: "₽/ч", Label: "Ставка инженера B1"},
	{Key: "rateB2Rub", Kind: regNumber, Min: 300, Max: 5000, Step: 50, Unit: "₽/ч", Label: "Ставка инженера B2"},
	{Key: "rateARub", Kind: regNumber, Min: 300, Max: 5000, Step: 50, Unit: "₽/ч", Label: "Ставка техника A"},
	{Key: "nightSurchargePct", Kind: regNumber, Min: 20, Max: 100, Step: 5, Unit: "%", Label: "Ночная надбавка"},
	{Key: "downtimeRubPerMin", Kind: regNumber, Min: 500, Max: 50000, Step: 25, Unit: "₽/мин", Label: "Минута простоя борта"},
}

func regFieldIndex() map[string][]int {
	out := map[string][]int{}
	t := reflect.TypeOf(Regulation{})
	for i := 0; i < t.NumField(); i++ {
		tag := strings.Split(t.Field(i).Tag.Get("json"), ",")[0]
		if tag != "" && tag != "-" {
			out[tag] = []int{i}
		}
	}
	return out
}

var regulationFieldIndex = regFieldIndex()

func regGet(r Regulation, key string) any {
	idx, ok := regulationFieldIndex[key]
	if !ok {
		return nil
	}
	v := reflect.ValueOf(r).Field(idx[0])
	return v.Interface()
}

func regSet(r *Regulation, key string, value any) {
	idx, ok := regulationFieldIndex[key]
	if !ok {
		return
	}
	v := reflect.ValueOf(r).Elem().Field(idx[0])
	switch v.Kind() {
	case reflect.Float64:
		if f, ok := value.(float64); ok {
			v.SetFloat(f)
		}
	case reflect.Bool:
		if b, ok := value.(bool); ok {
			v.SetBool(b)
		}
	case reflect.String:
		if s, ok := value.(string); ok {
			v.SetString(s)
		}
	}
}

func snapRegNumber(v float64, p regParam, def float64) float64 {
	if math.Abs(v-def) < 1e-6 {
		return def
	}
	v = math.Max(p.Min, math.Min(p.Max, v))
	steps := math.Round(v / p.Step)
	out := steps * p.Step
	return math.Round(out*1000) / 1000
}

func normalizeRegulationMap(src map[string]any) Regulation {
	def := defaultRegulation()
	out := def
	if src == nil {
		return out
	}
	for _, p := range regulationParams {
		v, ok := src[p.Key]
		if !ok {
			continue
		}
		switch p.Kind {
		case regNumber:
			f, ok := v.(float64)
			if !ok || math.IsNaN(f) || math.IsInf(f, 0) {
				// JSON numbers decoded with UseNumber may be json.Number.
				if n, ok2 := v.(json.Number); ok2 {
					if parsed, err := n.Float64(); err == nil {
						f, ok = parsed, true
					}
				}
			}
			if ok {
				regSet(&out, p.Key, snapRegNumber(f, p, regGet(def, p.Key).(float64)))
			}
		case regBool:
			if b, ok := v.(bool); ok {
				regSet(&out, p.Key, b)
			}
		case regChoice:
			s, ok := v.(string)
			if ok {
				if _, valid := p.Options[s]; valid {
					regSet(&out, p.Key, s)
				}
			}
		}
	}
	if out.AutoAckMaxSec < out.AutoAckMinSec {
		out.AutoAckMaxSec = out.AutoAckMinSec
	}
	return out
}

func normalizeRegulation(r Regulation) Regulation {
	raw, err := json.Marshal(r)
	if err != nil {
		return defaultRegulation()
	}
	var src map[string]any
	if err := json.Unmarshal(raw, &src); err != nil {
		return defaultRegulation()
	}
	return normalizeRegulationMap(src)
}

func describeRegulationChanges(prev, next Regulation) []string {
	show := func(p regParam, v any) string {
		switch p.Kind {
		case regBool:
			if b, _ := v.(bool); b {
				return "вкл."
			}
			return "выкл."
		case regChoice:
			if s, _ := v.(string); s != "" {
				if label, ok := p.Options[s]; ok {
					return label
				}
				return s
			}
			return ""
		default:
			f, _ := v.(float64)
			s := strconv.FormatFloat(f, 'f', -1, 64)
			return strings.ReplaceAll(s, ".", ",")
		}
	}
	var out []string
	for _, p := range regulationParams {
		a, b := regGet(prev, p.Key), regGet(next, p.Key)
		if !reflect.DeepEqual(a, b) {
			line := p.Label + ": " + show(p, a) + " → " + show(p, b)
			if p.Kind == regNumber && p.Unit != "" {
				line += " " + p.Unit
			}
			out = append(out, line)
		}
	}
	return out
}

type weatherProfile struct {
	Label            string
	Effect           string
	PedestrianKmH    float64
	VehicleKmH       float64
	TunnelVehicleKmH float64
	WorkFactor       float64
}

var weatherProfiles = map[string]weatherProfile{
	"CLEAR":    {"Ясно", "обычные скорости", 4.5, 20, 40, 1.0},
	"RAIN":     {"Дождь", "скорости ниже на 7–15 %, работы на 10 % дольше", 4.2, 17, 35, 1.1},
	"BLIZZARD": {"Снегопад", "пешком 3.5 км/ч, на машине 12 км/ч, работы на 30 % дольше", 3.5, 12, 25, 1.3},
	"ICE":      {"Гололёд", "пешком 3 км/ч, на машине 10 км/ч, работы на 20 % дольше", 3.0, 10, 20, 1.2},
	"FOG":      {"Туман", "видимость ниже 1 км: машины 10 км/ч, пешком почти без изменений", 4.3, 10, 25, 1.0},
}

func weatherProfileFor(mode string) weatherProfile {
	if p, ok := weatherProfiles[mode]; ok {
		return p
	}
	return weatherProfiles["CLEAR"]
}

func weatherSpeedsFor(weather, dayPart string, reg Regulation) WeatherSpeeds {
	wp := weatherProfileFor(weather)
	walkKmH := reg.WalkKmH
	if walkKmH <= 0 {
		walkKmH = 5.0
	}
	vehicleKmH := reg.VehicleKmH
	if vehicleKmH <= 0 {
		vehicleKmH = 20.0
	}
	walk := walkKmH / 4.5
	drive := vehicleKmH / 20.0
	pedFactor, vehFactor, tunFactor := 1.0, 1.0, 1.0
	if dayPart == "NIGHT" {
		pedFactor = 4.3 / 4.5
		vehFactor = 15.0 / 20.0
		tunFactor = 35.0 / 40.0
	}
	return WeatherSpeeds{
		PedestrianKmH:    math.Round(wp.PedestrianKmH*pedFactor*walk*100) / 100,
		VehicleKmH:       math.Round(wp.VehicleKmH*vehFactor*drive*100) / 100,
		TunnelVehicleKmH: math.Round(wp.TunnelVehicleKmH*tunFactor*drive*100) / 100,
	}
}

func weatherWorkFactor(weather string) float64 {
	return weatherProfileFor(weather).WorkFactor
}
