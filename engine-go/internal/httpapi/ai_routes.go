package httpapi

// The remaining LineOps Copilot routes from server/app.mjs:1405-1434. The
// migration contract (docs/go-migration-contract.md) replaces server/ai.mjs
// with a thin proxy plus ATA mapping, so these handlers keep Node's
// deterministic fallback answers and read live engine telemetry directly.
// Only /api/ai/parse-call talks to an external LLM today.

import (
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
)

// ── ATA catalog (server/ai.mjs:12-166) ─────────────────────────────────────

type aiAtaEntry struct {
	Chapter           string
	System            string
	Name              string
	MelCategory       string
	DeferralDays      int
	CanDefer          bool
	OpsLimits         string
	PlacardText       string
	MaintenanceAction string
	Specialization    string
}

var aiAtaCatalog = map[string]aiAtaEntry{
	"21": {"21", "Air Conditioning & Pressurization", "Система кондиционирования и наддува (СКВ)", "C", 10, true, "Полёты с одним неисправным паком ограничены эшелоном FL250", "PACK 1 INOP - MEL 21-50-01", "Блокировка клапана регулирования расхода, проверка герметичности", "B1"},
	"24": {"24", "Electrical Power", "Система электроснабжения", "B", 3, true, "Обязательна непрерывная работа генератора ВСУ в полёте", "GEN 1 INOP - MEL 24-20-01", "Отключение привода генератора, изоляция шины", "B2"},
	"25": {"25", "Equipment & Furnishings", "Интерьер и аварийно-спасательное оборудование", "C", 10, true, "Кресло пассажира заблокировано для посадки", "SEAT INOP - DO NOT OCCUPY", "Фиксация кресла в вертикальном положении", "A"},
	"27": {"27", "Flight Controls", "Управление полётом", "", 0, false, "Вылет запрещён (No-Go). Требуется устранение до вылета", "", "Калибровка датчиков положения приводов, проверка гидропитания", "B1"},
	"28": {"28", "Fuel", "Топливная система", "B", 3, true, "Запрет выполнения полётов ETOPS, контроль перекачки топлива", "CTR TK PUMP 1 INOP - MEL 28-22-01", "Обесточивание насоса подкачки, опломбирование АЗС", "B1"},
	"29": {"29", "Hydraulic Power", "Гидравлическая система", "B", 3, true, "Разрешено при исправности смежных контуров, ограничение CAT III", "ELEC HYD PUMP INOP - MEL 29-10-02", "Проверка уровней гидробаков и давления гидроаккумуляторов", "B1"},
	"30": {"30", "Ice & Rain Protection", "Противообледенительная система", "C", 10, true, "Запрет выполнения полётов в прогнозируемых зонах обледенения (Day VMC / no icing)", "DE-ICE HEATER INOP - MEL 30-10-01", "Проверка цепи электрообогрева датчиков и приемников", "B2"},
	"32": {"32", "Landing Gear", "Шасси и тормозная система", "C", 10, true, "Контроль давления колёс манометром перед каждым вылетом", "TPIS SENSOR INOP - MEL 32-45-01", "Визуальный осмотр датчика и проводки стойки шасси", "B1"},
	"33": {"33", "Lights", "Светотехническое оборудование", "C", 10, true, "Полёты только в светлое время суток (Day VMC only)", "TAXI LIGHT INOP - MEL 33-40-01", "Замена лампы/LED-блока или отключение автомата защиты", "B2"},
	"34": {"34", "Navigation", "Навигационное оборудование", "C", 10, true, "Запрет заходов по минимумам RVSM и категории II/III", "TCAS INOP - MEL 34-43-01", "Самотестирование блока BITE, проверка антенного тракта", "B2"},
	"49": {"49", "Airborne Auxiliary Power", "Вспомогательная силовая установка (ВСУ)", "C", 10, true, "Запуск двигателей на перроне только от наземного источника (УВЗ/ASU)", "APU INOP - MEL 49-10-01", "Деактивация топливного клапана ВСУ", "B1"},
	"52": {"52", "Doors", "Двери и люки", "C", 10, true, "Визуальный контроль закрытия замков перед выруливанием", "DOOR SENSOR INOP - MEL 52-10-01", "Регулировка микровыключателя замка гермодвери", "A"},
	"73": {"73", "Engine Fuel and Control", "Топливная система и управление двигателя", "", 0, false, "Вылет запрещён (AOG). Параметры двигателя вне допусков", "", "Считывание дампов FADEC/EEC, бороскопический осмотр", "B1"},
}

type aiKeywordRule struct {
	re   *regexp.Regexp
	ata  string
	name string
}

var aiKeywordRules = []aiKeywordRule{
	{regexp.MustCompile(`(?i)двигател|масло|вибраци|стружк|fad?ec|реверс|мотор|engine|тяг.*двиг|маслосистем|расход.*масл|маслобак`), "73", "Неисправность силовой установки"},
	{regexp.MustCompile(`(?i)шасси|колес|покрышк|тормоз|давлен.*шин|амортизатор|колодк|пневматик|antiskid|антиюз|датчик.*шасси|tpis|gear|brake|tire|wheel|перегрев.*тормоз`), "32", "Дефект шасси или тормозной системы"},
	{regexp.MustCompile(`(?i)топлив|перекачк|подкачк.*насос|утечк.*топлив|заправк|клапан.*топлив|fuel|керосин`), "28", "Сбой топливной перекачки или утечка топлива"},
	{regexp.MustCompile(`(?i)гидравлик|контур|течь|насос|давлен.*гидр|жидкост.*гидр|гидросистем|skydrol|скайдрол|утв|эдп|гидро`), "29", "Течь или падение давления в гидросистеме"},
	{regexp.MustCompile(`(?i)электр|генератор|шин.*питан|аккумул|всу.*генератор|idg|трансформатор|выпрямитель|бп|бат|power|электро|сеть|кз|коротк.*замыкан`), "24", "Сбой системы электроснабжения"},
	{regexp.MustCompile(`(?i)обледен|подогрев|de-ice|anti-ice|дворник|обогрев.*стекл|обогрев.*пвд|обогрев.*датчик`), "30", "Отказ противообледенительной системы"},
	{regexp.MustCompile(`(?i)скв|кондицион|пак|pack|наддув|клапан.*выпуск|температур.*кабин|вентиляц|cabin press|outflow|климат`), "21", "Отказ контура кондиционирования (СКВ)"},
	{regexp.MustCompile(`(?i)рул|закрылк|предкрылк|спойлер|элерон|управлен|интерцептор|стабилизатор|flap|slat|rudder|elevator|aileron|механизац`), "27", "Отказ привода механизации крыла"},
	{regexp.MustCompile(`(?i)навигац|tcas|радио|радар|локатор|vor|высотомер|fmc|fms|gps|глон|airspeed|пвд|speed.*inop|табло.*nav|irs|инерциал`), "34", "Сбой навигационного комплекса"},
	{regexp.MustCompile(`(?i)всу|apu|установка.*вспомогат|вспомогательн.*силов`), "49", "Отказ вспомогательной силовой установки"},
	{regexp.MustCompile(`(?i)фара|строб|огонь|освещен|ламп|маяк|light|фонар|навигационн.*огн|освещени`), "33", "Неисправность внешнего освещения"},
	{regexp.MustCompile(`(?i)дверь|люк|створк|door|трап-дверь|багажн.*двер`), "52", "Неисправность замка или датчика двери"},
	{regexp.MustCompile(`(?i)кресл|салон|замок|трап|кухн|гардероб|буфет|seat|регулировк.*кресл|защелк|кислород`), "25", "Дефект оборудования пассажирской кабины"},
}

// ── routes ─────────────────────────────────────────────────────────────────

func (d *deps) aiMelAdvice(w http.ResponseWriter, r *http.Request) {
	var body map[string]any
	raw, _ := io.ReadAll(io.LimitReader(r.Body, 64*1024))
	_ = jsonUnmarshalObject(raw, &body)

	ata := strings.TrimSpace(v1Str(body["ataChapter"]))
	ata = regexp.MustCompile(`(?i)^ATA[- ]?`).ReplaceAllString(ata, "")
	if ata == "" {
		description := v1Str(body["description"])
		for _, rule := range aiKeywordRules {
			if rule.re.MatchString(description) {
				ata = rule.ata
				break
			}
		}
	}
	entry, ok := aiAtaCatalog[ata]
	if !ok {
		entry = aiAtaCatalog["29"]
	}

	var melCategory any
	if entry.MelCategory != "" {
		melCategory = entry.MelCategory
	}
	deferral := "Не допускается"
	if entry.CanDefer {
		deferral = strconv.Itoa(entry.DeferralDays) + " сут."
	}
	var placardText any
	if entry.PlacardText != "" {
		placardText = entry.PlacardText
	}
	writeJSON(w, r, http.StatusOK, map[string]any{
		"ataChapter":        entry.Chapter,
		"system":            entry.System,
		"name":              entry.Name,
		"melCategory":       melCategory,
		"canDefer":          entry.CanDefer,
		"deferralPeriod":    deferral,
		"opsLimits":         entry.OpsLimits,
		"placardRequired":   entry.PlacardText != "",
		"placardText":       placardText,
		"maintenanceAction": entry.MaintenanceAction,
		"referenceDoc":      "AMM/MEL B737/A320 Chapter " + entry.Chapter,
	})
}

func (d *deps) aiExplainDispatch(w http.ResponseWriter, r *http.Request) {
	room, _, ok := d.aiDeskRoom(w, r)
	if !ok {
		return
	}
	var body map[string]any
	raw, _ := io.ReadAll(io.LimitReader(r.Body, 64*1024))
	_ = jsonUnmarshalObject(raw, &body)

	stand := v1Str(body["stand"])
	if stand == "" {
		stand = "104"
	}
	priority := v1Str(body["priority"])
	if priority == "" {
		priority = "URGENT"
	}
	workerID := v1Str(body["workerId"])
	eta := 6.5
	if v, ok := body["etaMin"].(float64); ok && isFinite(v) {
		eta = v
	}
	workerName := workerID
	if workerName == "" {
		workerName = "Инженер смены"
	}
	category := "B1"
	for _, worker := range room.Host.State().Workers {
		if worker.ID == workerID {
			workerName = v1FirstNonEmpty(worker.FullName, worker.Name)
			if worker.CategoryCode != "" {
				category = worker.CategoryCode
			}
			break
		}
	}

	riskLevel := "LOW"
	if priority == "AOG" && eta > 10 {
		riskLevel = "HIGH"
	} else if eta > 12 {
		riskLevel = "MEDIUM"
	}
	margin := math.Max(0, 15-eta)
	assignedID := workerID
	if assignedID == "" {
		assignedID = "w-b1-auto"
	}
	writeJSON(w, r, http.StatusOK, map[string]any{
		"taskId":   v1FirstNonEmpty(v1Str(body["taskId"]), "call-ai-auto"),
		"stand":    stand,
		"priority": priority,
		"assignedWorker": map[string]any{
			"id": assignedID, "name": workerName, "category": category,
		},
		"metrics": map[string]any{
			"etaMin": v1Round1(eta), "slaLimitMin": 15,
			"slaMarginMin": v1Round1(margin), "riskLevel": riskLevel,
			"algorithm": "Hungarian Global Optimization",
		},
		"explanation": fmt.Sprintf("Назначение выполнено венгерским алгоритмом глобальной минимизации суммарного подлётного времени. Выбран исполнитель категории %s с требуемым допуском. Расчётное время прибытия %.1f мин обеспечивает запас %.1f мин до контрольного норматива SLA. Ближайшие свободные техники без требуемой категории отклонены во избежание повторного переназначения.", category, eta, margin),
	})
}

func (d *deps) aiShiftSummary(w http.ResponseWriter, r *http.Request) {
	room, _, ok := d.aiDeskRoom(w, r)
	if !ok {
		return
	}
	st := room.Host.State()
	code := room.Code
	if code == "" {
		code = "LIVE"
	}

	totalWorkers := len(st.Workers)
	freeWorkers, b1Free, b2Free, aFree := 0, 0, 0, 0
	for _, worker := range st.Workers {
		if !v1WorkerFree(worker) {
			continue
		}
		freeWorkers++
		switch worker.CategoryCode {
		case "B1":
			b1Free++
		case "B2":
			b2Free++
		case "A":
			aFree++
		}
	}
	activeCalls := 0
	for _, task := range st.Tasks {
		if task.Status != "COMPLETED" {
			activeCalls++
		}
	}
	risks := v1SlaRisks(st)
	deferred := len(st.DeferredDefects)

	slaCompliance := 100.0
	avgResponse := 0.0
	if len(st.DispatchStats) > 0 {
		within := 0
		sumEta := 0.0
		for _, stat := range st.DispatchStats {
			if stat.Within15 {
				within++
			}
			sumEta += stat.SystemEtaMinutes
		}
		slaCompliance = v1Round1(float64(within) / float64(len(st.DispatchStats)) * 100)
		avgResponse = v1Round1(sumEta / float64(len(st.DispatchStats)))
	} else if len(st.AllHistoricalTasks) > 0 {
		within := 0
		count := 0
		sumTime := 0.0
		for _, task := range st.AllHistoricalTasks {
			if task.CreatedAtSimSec == nil || task.ArrivedAtSimSec == nil {
				continue
			}
			count++
			elapsed := (*task.ArrivedAtSimSec - *task.CreatedAtSimSec) / 60
			limit := task.SlaLimitMinutes
			if limit == 0 {
				limit = 15
			}
			if elapsed <= limit {
				within++
			}
			sumTime += elapsed
		}
		if count > 0 {
			slaCompliance = v1Round1(float64(within) / float64(count) * 100)
			avgResponse = v1Round1(sumTime / float64(count))
		}
	}

	status := "NORMAL"
	if st.Emergency != nil {
		status = "EMERGENCY"
	} else if len(risks) > 0 || activeCalls > 8 {
		status = "CRITICAL"
	} else if activeCalls > 4 || freeWorkers == 0 {
		status = "ELEVATED"
	}

	recommendations := make([]string, 0)
	if st.Emergency != nil {
		kind := st.Emergency.Kind
		if kind == "" {
			kind = "аварийная обстановка"
		}
		recommendations = append(recommendations, fmt.Sprintf("Активирован протокол ЧС: %s. Приостановить рутинные регламенты.", kind))
	}
	if totalWorkers > 0 && b1Free == 0 {
		recommendations = append(recommendations, "Дефицит специалистов B1: привлечь резервную смену или перераспределить задачи с плановых осмотров.")
	}
	if totalWorkers > 0 && b2Free == 0 {
		recommendations = append(recommendations, "Отсутствует свободный резерв B2: при поступлении отказов авионики возможна очередь.")
	}
	if len(risks) > 0 {
		stands := make([]string, 0, 3)
		for _, risk := range risks {
			label := risk.TaskID
			if task := v1FindTask(st, risk.TaskID); task != nil {
				label = v1FirstNonEmpty(task.StandLabel, task.StandID)
			}
			stands = append(stands, label)
			if len(stands) == 3 {
				break
			}
		}
		recommendations = append(recommendations, "Ускорить прибытие на стоянки с риском срыва SLA: "+strings.Join(stands, ", ")+".")
	}
	if deferred > 0 {
		recommendations = append(recommendations, fmt.Sprintf("Контроль MEL: %d отложенных дефектов требуют мониторинга сроков устранения.", deferred))
	}
	if activeCalls > 5 {
		recommendations = append(recommendations, "Повышенная загрузка перрона: активировать режим сквозной диспетчеризации и приоритизацию AOG.")
	}
	if len(recommendations) == 0 {
		recommendations = append(recommendations,
			"Сохранять дежурный резерв B1/B2 на ключевых секторах перрона в соответствии с суточным планом полетов.",
			"Проверить готовность запасов расходных материалов и спецтехники на терминальных стоянках.")
	}

	risksText := " Нарушений нормативов реагирования (15 мин) не зафиксировано."
	if len(risks) > 0 {
		stands := make([]string, 0, 3)
		for _, risk := range risks {
			label := risk.TaskID
			if task := v1FindTask(st, risk.TaskID); task != nil {
				label = v1FirstNonEmpty(task.StandLabel, task.StandID)
			}
			stands = append(stands, label)
			if len(stands) == 3 {
				break
			}
		}
		risksText = fmt.Sprintf(" Зафиксировано %d рисков SLA (стоянки: %s).", len(risks), strings.Join(stands, ", "))
	}
	kpiText := fmt.Sprintf(" Соблюдение норматива SLA: %v%%.", slaCompliance)
	if avgResponse > 0 {
		kpiText = fmt.Sprintf(" Соблюдение норматива SLA: %v%%, среднее время подлёта: %v мин.", slaCompliance, avgResponse)
	}

	summary := fmt.Sprintf(
		"Смена %s: статус %s. В работе %d активных вызовов, свободный резерв персонала — %d чел. (B1: %d, B2: %d, A: %d).%s%s",
		code, status, activeCalls, freeWorkers, b1Free, b2Free, aFree, risksText, kpiText,
	)

	writeJSON(w, r, http.StatusOK, map[string]any{
		"room":        code,
		"generatedAt": v1ISO(d.Now().UnixMilli()),
		"kpi": map[string]any{
			"activeCalls": activeCalls, "totalWorkers": totalWorkers,
			"availableWorkers": freeWorkers, "slaCompliancePercent": slaCompliance,
			"avgResponseTimeMin": avgResponse,
		},
		"operationalStatus": status,
		"summaryText":       summary,
		"recommendations":   recommendations,
	})
}

var (
	aiCopilotAOG     = regexp.MustCompile(`(?i)aog|аог|критич|проблем|просто[ея]|на приколе|борта.*стоят|нет вылета|срыв.*вылет`)
	aiCopilotWorkers = regexp.MustCompile(`(?i)инженер|люд|персонал|хватит|бригад|специалист|техник|состав.*смен|свободн|резерв|доступн|кто на смене|рабочи[ех]`)
	aiCopilotSLA     = regexp.MustCompile(`(?i)риск|sla|сла|задержк|норматив|опоздан|успе[еваем|ем|ют]|горит|сроки|время реагирован|превышен`)
	aiCopilotWeather = regexp.MustCompile(`(?i)погод|снег|ветер|метар|metar|метео|видимост|гроза|коэффициент сцеплен|кпс|температур.*воздух`)
	aiCopilotSummary = regexp.MustCompile(`(?i)сводк|обстановк|статус|ситуаци|отч[её]т|итог|как дела|обзор`)
	aiCopilotMEL     = regexp.MustCompile(`(?i)mel|мел|отлож|defer|перенос.*ремонт|допуск к вылету|категори[яи] mel`)
)

func (d *deps) aiCopilot(w http.ResponseWriter, r *http.Request) {
	room, _, ok := d.aiDeskRoom(w, r)
	if !ok {
		return
	}
	var body map[string]any
	raw, _ := io.ReadAll(io.LimitReader(r.Body, 64*1024))
	_ = jsonUnmarshalObject(raw, &body)
	prompt := v1Str(body["prompt"])
	if strings.TrimSpace(prompt) == "" {
		writeError(w, r, http.StatusBadRequest, "missing_prompt")
		return
	}

	st := room.Host.State()
	p := strings.ToLower(strings.TrimSpace(prompt))
	intent := "GENERAL"
	reply := ""
	switch {
	case aiCopilotAOG.MatchString(p):
		intent = "AOG_STATUS"
		details := make([]string, 0)
		for _, task := range st.Tasks {
			if task.Priority == "AOG" && task.Status != "COMPLETED" {
				details = append(details, fmt.Sprintf("Стоянка %s (%s)",
					v1FirstNonEmpty(task.StandLabel, task.StandID), v1FirstNonEmpty(task.DefectLabel, "AOG")))
			}
		}
		if len(details) > 0 {
			reply = fmt.Sprintf("В смене зафиксировано %d критических вызовов AOG: %s. Требуется первоочередной контроль устранения.", len(details), strings.Join(details, "; "))
		} else {
			reply = "На данный момент критических простоев AOG в смене нет. Все активные дефекты находятся в регламентных сроках устранения."
		}
	case aiCopilotWorkers.MatchString(p):
		intent = "WORKER_AVAILABILITY"
		if len(st.Workers) > 0 {
			b1Total, b1Free := 0, 0
			b2Total, b2Free := 0, 0
			aTotal, aFree := 0, 0
			for _, worker := range st.Workers {
				free := v1WorkerFree(worker)
				switch worker.CategoryCode {
				case "B1":
					b1Total++
					if free {
						b1Free++
					}
				case "B2":
					b2Total++
					if free {
						b2Free++
					}
				case "A":
					aTotal++
					if free {
						aFree++
					}
				}
			}
			tail := " Текущий состав смены перекрывает заявленный график вылетов."
			if b1Free == 0 {
				tail = " Внимание: дефицит специалистов B1."
			}
			reply = fmt.Sprintf("В оперативном резерве доступно свободных специалистов: B1 — %d/%d чел., B2 — %d/%d чел., A — %d/%d чел.%s",
				b1Free, b1Total, b2Free, b2Total, aFree, aTotal, tail)
		} else {
			reply = "Оперативный состав смены не инициализирован или не подключен к активному сеансу диспетчеризации."
		}
	case aiCopilotSLA.MatchString(p):
		intent = "SLA_RISK"
		risks := v1SlaRisks(st)
		if len(risks) > 0 {
			worst := risks[0]
			task := v1FindTask(st, worst.TaskID)
			stand := worst.TaskID
			defect := worst.Priority
			if task != nil {
				stand = v1FirstNonEmpty(task.StandLabel, task.StandID)
				defect = v1FirstNonEmpty(task.DefectLabel, worst.Priority)
			}
			timeInfo := fmt.Sprintf("остаток запаса %.1f мин", worst.SlaLeft)
			if worst.Late > 0 {
				timeInfo = fmt.Sprintf("ожидаемое опоздание %.1f мин", worst.Late)
			}
			reply = fmt.Sprintf("Обнаружено %d рисков срыва SLA. Наибольший риск: стоянка %s (%s), %s. Рекомендуется направить дополнительного специалиста или спецтехнику.", len(risks), stand, defect, timeInfo)
		} else {
			reply = "Риск срыва 15-минутного регламента прибытия отсутствует. Все назначенные бригады следуют по оптимальным маршрутам с соблюдением норматива."
		}
	case aiCopilotWeather.MatchString(p):
		intent = "WEATHER_IMPACT"
		if st.WeatherMode != "" && st.WeatherMode != "NORMAL" {
			reply = fmt.Sprintf("Текущий режим метеоусловий: %s. Введены поправочные коэффициенты скорости спецтехники и пеших маршрутов. Расчетное подлётное время скорректировано.", st.WeatherMode)
		} else {
			reply = "Текущие метеоусловия: нормальные (NORMAL). Ограничений для движения спецтехники и проведения открытых видов ТО на перроне нет."
		}
	case aiCopilotSummary.MatchString(p):
		intent = "SHIFT_SUMMARY"
		active := 0
		for _, task := range st.Tasks {
			if task.Status != "COMPLETED" {
				active++
			}
		}
		free := 0
		for _, worker := range st.Workers {
			if v1WorkerFree(worker) {
				free++
			}
		}
		reply = fmt.Sprintf("Смена %s: активных вызовов в работе — %d, свободных специалистов — %d чел. Все процессы под контролем системы.", room.Code, active, free)
	case aiCopilotMEL.MatchString(p):
		intent = "MEL_ADVICE"
		reply = "Для оценки дефекта по MMEL укажите главу ATA (например, ATA 29, 32, 24) или текстовое описание симптома."
	default:
		reply = fmt.Sprintf("Запрос обработан LineOps Copilot. Оперативная обстановка по смене %s стабильна, вызовы распределяются без задержек.", room.Code)
	}

	writeJSON(w, r, http.StatusOK, map[string]any{
		"query":     prompt,
		"intent":    intent,
		"reply":     reply,
		"timestamp": v1ISO(d.Now().UnixMilli()),
	})
}

// aiDeskRoom mirrors auth: 'desk' (server/app.mjs:898): a dispatcher or shift
// lead token bound to an open room.
func (d *deps) aiDeskRoom(w http.ResponseWriter, r *http.Request) (*hub.Room, auth.Claims, bool) {
	claims, ok := d.access(w, r)
	if !ok {
		return nil, claims, false
	}
	code := strings.ToUpper(strings.TrimSpace(claims.Room))
	room, found := d.Rooms.Get(code)
	if !found {
		writeError(w, r, http.StatusGone, "room_closed")
		return nil, claims, false
	}
	return room, claims, true
}

// v1WorkerFree approximates the TS worker.busy flag for shift summaries.
func v1WorkerFree(w engine.Worker) bool {
	if w.OffShift != nil && *w.OffShift {
		return false
	}
	return w.CurrentTaskID == "" && w.Status != "busy" && w.Status != "BUSY"
}

func jsonUnmarshalObject(raw []byte, dst *map[string]any) error {
	var body any
	if err := json.Unmarshal(raw, &body); err != nil {
		*dst = map[string]any{}
		return err
	}
	if m, ok := body.(map[string]any); ok {
		*dst = m
	} else {
		*dst = map[string]any{}
	}
	return nil
}
