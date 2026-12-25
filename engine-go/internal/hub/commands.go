package hub

import (
	"encoding/json"
	"math"
	"regexp"
	"strings"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

// CommandErrors mirrors server/host.mjs COMMAND_ERROR_TEXT (JS object
// literal semantics: the last duplicate key wins). GPS-only codes are kept
// for the HTTP integration layer that shares this table.
var CommandErrors = map[string]string{
	"bad_command":        "Команда не распознана сервером",
	"not_awaiting":       "Вызов уже не ждёт одобрения: бригаду назначили или его отменили",
	"not_awaiting_close": "Вызов ещё не ждёт закрытия: принять или отклонить закрытие можно после завершения работ",
	"not_in_work":        "Вызов сейчас не в работе: закрыть можно только начатые работы",
	"stale_fix":          "Точка устарела: старше 5 минут",
	"stale_gps":          "Точка устарела: старше 5 минут",
	"outlier_speed":      "Отброшен скачок координат GPS",
	"bad_position":       "Точка: нужны workerId и координаты x, y или lat, lon",
	"unknown_worker":     "Такого сотрудника на смене нет",
	"no_georeference":    "У этого полигона нет привязки к широте и долготе: передайте x, y",
	"outside_map":        "Точка вне карты аэродрома",
	"outlier_accuracy":   "Слишком низкая точность GPS (> 250 м)",
	"gps_jump":           "Отброшен скачок координат GPS",
	"forbidden":          "Недостаточно прав для этого действия",
	"not_accepted":       "Отказаться можно только от принятого вызова",
	"unknown_command":    "Сервер не знает такой команды",
	"shift_lead_only":    "Действие доступно только начальнику смены",
	"unknown_request":    "Заявка уже разобрана или её нет",
	"bad_task":           "В вызове не хватает данных или они неверны",
	"unknown_stand":      "Такой стоянки нет на аэродроме смены",
	"duplicate_task":     "Вызов с таким номером уже есть",
	"not_yours":          "Этот вызов назначен другому сотруднику",
	"not_pending":        "На этот вызов уже есть ответ",
	"unknown_task":       "Такого вызова нет или он уже завершён",
	"stand_closed":       "Стоянка временно закрыта: вызов на неё создать нельзя",
	"too_many_closures":  "Слишком много действующих закрытий",
	"bad_emergency":      "ЧС: вид (воздушная опасность, пожар, предмет, гроза) и зона — весь аэродром, север, юг или круг 50–3000 м",
	"emergency_active":   "ЧС уже объявлена: сначала отбой",
	"no_emergency":       "Действующей ЧС нет",
	"not_in_roll":        "Вас нет в перекличке этой ЧС",
	"bad_priority":       "Инженер может объявить AOG по своему вызову или вернуть прежний приоритет",
	"bad_speed":          "Скорость — от 0 до 100",
	"bad_weather":        "Неизвестный вид погоды",
	"bad_shift":          "Состав смены: целые числа от 0 до 200",
	"bad_worker_update":  "Это поле сотрудника менять нельзя: диспетчерской доступны ФИО, должность, телефон, категория, база, транспорт и положение",
	"bad_worker":         "Анкета сотрудника заполнена неверно: фамилия и имя буквами, категория B1, B2 или A, база, транспорт",
	"bad_phantom":        "Борт вне стоянки: точка внутри аэродрома, код PH-… и тип ВС",
	"bad_regulation":     "Параметры регламента: имя параметра и число, да/нет или вариант из списка",
	"bad_fault":          "Каталог: неверный id, глава ATA, категория, состав бригады, спецтехника или норматив работ",
	"bad_task_crew":      "Состав бригады вызова: категории B1, B2, A и целое число от 1 до 20",
	"not_inspecting":     "Осмотр по этому вызову не идёт: сообщить находку можно после прибытия к борту",
	"mcc_not_ready":      "Решать рано: осмотр ещё не закончен",
	"mcc_decided":        "По этому дефекту уже есть решение",
	"not_deferrable":     "Отложить нельзя: пункт MEL не допускает отсрочку или борт AOG",
	"mel_due_required":   "Категория MEL A: укажите срок устранения, 1–365 суток",
	"bad_mcc":            "Решение MCC: устранить, отложить по MEL, AOG или «не подтвердился»; пункт MEL до 40 знаков, комментарий до 200",
	"engine_error":       "Сервер не смог выполнить команду",
	"rate_limited":       "Слишком много действий подряд, повторите через секунду",
}

func commandErrorMessage(code string) string {
	if msg, ok := CommandErrors[code]; ok {
		return msg
	}
	return code
}

var deskCommands = map[engine.CommandType]bool{
	engine.CmdSetShiftOperator:          true,
	engine.CmdCreateCall:                true,
	engine.CmdCancelCall:                true,
	engine.CmdPromoteAOG:                true,
	engine.CmdSetPriority:               true,
	engine.CmdRespond:                   true,
	engine.CmdWithdraw:                  true,
	engine.CmdUpdateWorker:              true,
	engine.CmdMoveWorker:                true,
	engine.CmdAddWorker:                 true,
	engine.CmdRemoveWorker:              true,
	engine.CmdRunScenario:               true,
	engine.CmdSetWeather:                true,
	engine.CmdSetSpeed:                  true,
	engine.CmdSetPaused:                 true,
	engine.CmdSetManualAck:              true,
	engine.CmdSetAirfield:               true,
	engine.CmdConfigureShift:            true,
	engine.CmdSetRegulation:             true,
	engine.CmdAddClosure:                true,
	engine.CmdClearClosure:              true,
	engine.CmdDeclareEmergency:          true,
	engine.CmdClearEmergency:            true,
	engine.CmdPlacePhantom:              true,
	engine.CmdRemovePhantom:             true,
	engine.CmdRejectRequest:             true,
	engine.CmdAddFaultType:              true,
	engine.CmdSetPartsStock:             true,
	engine.CmdFinishWork:                true,
	engine.CmdArrivedOnSite:             true,
	engine.CmdApproveCompletion:         true,
	engine.CmdRejectCompletion:          true,
	engine.CmdAdjustTaskTimer:           true,
	engine.CmdToggleWorkerMovementPause: true,
	engine.CmdMCCFinding:                true,
	engine.CmdApproveCrew:               true,
}

var leadOnlyCommands = map[engine.CommandType]bool{
	engine.CmdManualAssign:        true,
	engine.CmdUnassign:            true,
	engine.CmdCascadeDecision:     true,
	engine.CmdSetFaultCatalog:     true,
	engine.CmdAddFault:            true,
	engine.CmdRemoveFault:         true,
	engine.CmdResetFaultCatalog:   true,
	engine.CmdSetTaskRequiredCrew: true,
	engine.CmdSetVehiclePark:      true,
	engine.CmdMCCDecision:         true,
}

var (
	priorities    = map[string]bool{"AOG": true, "URGENT": true, "ROUTINE": true}
	mccFindings   = map[string]bool{"CONFIRMED": true, "AOG": true, "NOT_CONFIRMED": true}
	mccDecisions  = map[string]bool{"RECTIFY": true, "DEFER": true, "AOG": true, "NO_FAULT": true}
	categories    = map[string]bool{"B1": true, "B2": true, "A": true}
	melCategories = map[string]bool{"A": true, "B": true, "C": true, "D": true}
	weatherModes  = map[string]bool{"CLEAR": true, "RAIN": true, "BLIZZARD": true, "ICE": true, "FOG": true}
	vehicleKinds  = map[string]bool{
		"FUEL_TRUCK": true, "OIL_TRUCK": true, "LIFT": true, "AVIONICS_TEST_SET": true,
		"BORESCOPE_CART": true, "GPU": true, "NITROGEN_CART": true, "HYDRAULIC_CART": true,
		"OXYGEN_CART": true, "WHEEL_CHANGE_TRUCK": true, "AIR_START_UNIT": true,
	}
	faultPatchKeys = map[string]bool{
		"name": true, "ata": true, "category": true, "priority": true, "mel": true,
		"requiredCrew": true, "requiredVehicle": true, "workSec": true, "part": true,
		"action": true, "keywords": true, "specialization": true, "hidden": true,
	}
	workerVehicles = map[string]bool{"PEDESTRIAN": true, "APRON_VEHICLE": true, "SHUTTLE": true, "WALK": true}
	workerStatuses = map[string]bool{
		"FREE_STATIONARY": true, "FREE_PATROLLING": true, "BOARDING_VEHICLE": true,
		"IN_TRANSIT": true, "WORKING_ON_SITE": true, "RETURNING_TO_BASE": true,
	}
	addWorkerVehicles = map[string]bool{"WALK": true, "APRON_VEHICLE": true}

	reEmployeeNumber = regexp.MustCompile(`^[\w./-]{1,30}$`)
	rePersonName     = regexp.MustCompile(`^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё' -]{0,39}$`)
	reName60         = regexp.MustCompile(`^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё .'-]{0,59}$`)
	reName120        = regexp.MustCompile(`^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё .'-]{0,119}$`)
	rePhone          = regexp.MustCompile(`^\+?[\d\s()-]{6,20}$`)
	reFaultID        = regexp.MustCompile(`^[A-Za-z0-9_-]{3,64}$`)
	reATA            = regexp.MustCompile(`^\d{2}$`)
	reRegKey         = regexp.MustCompile(`^[a-zA-Z]{1,40}$`)
	reRegChoice      = regexp.MustCompile(`^[A-Z_]{1,20}$`)
	reTail           = regexp.MustCompile(`^[A-Za-zА-Яа-я0-9-]{2,12}$`)
	reDate           = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	rePhantomID      = regexp.MustCompile(`^PH-[A-Z0-9]{2,16}$`)
)

func jsLen(s string) int {
	n := 0
	for _, r := range s {
		if r > 0xFFFF {
			n += 2
		} else {
			n++
		}
	}
	return n
}

func jsSlice(s string, max int) string {
	if max <= 0 {
		return ""
	}
	n := 0
	for i, r := range s {
		w := 1
		if r > 0xFFFF {
			w = 2
		}
		if n+w > max {
			return s[:i]
		}
		n += w
	}
	return s
}

func replaceControl(s string, del bool) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if (r >= 0 && r <= 0x1f) || (del && r == 0x7f) {
			b.WriteByte(' ')
		} else {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func cleanText(v any, max int) string {
	s, ok := v.(string)
	if !ok {
		return ""
	}
	return jsSlice(strings.TrimSpace(replaceControl(s, true)), max)
}

func cleanReason(v any, max int) string {
	s, _ := v.(string)
	return jsSlice(strings.TrimSpace(replaceControl(s, false)), max)
}

func hasNoCtrlOrAngle(s string) bool {
	for _, r := range s {
		if r == '<' || r == '>' || (r >= 0 && r <= 0x1f) {
			return false
		}
	}
	return true
}

func objMap(v any) (map[string]any, bool) {
	m, ok := v.(map[string]any)
	if !ok || m == nil {
		return nil, false
	}
	return m, true
}

func arrVal(v any) ([]any, bool) {
	a, ok := v.([]any)
	return a, ok
}

func strVal(m map[string]any, key string) (string, bool) {
	v, ok := m[key]
	if !ok {
		return "", false
	}
	s, ok := v.(string)
	return s, ok
}

func numVal(v any) (float64, bool) {
	f, ok := v.(float64)
	if !ok || math.IsNaN(f) || math.IsInf(f, 0) {
		return 0, false
	}
	return f, true
}

func isIntVal(v any) (int, bool) {
	f, ok := numVal(v)
	if !ok || math.Trunc(f) != f || f > math.MaxInt32 || f < math.MinInt32 {
		return 0, false
	}
	return int(f), true
}

func truthy(v any) bool {
	switch x := v.(type) {
	case nil:
		return false
	case bool:
		return x
	case float64:
		return x != 0 && !math.IsNaN(x)
	case string:
		return x != ""
	default:
		return true
	}
}

func payloadObject(raw json.RawMessage) (map[string]any, bool) {
	if len(raw) == 0 {
		return nil, false
	}
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		return nil, false
	}
	m, ok := v.(map[string]any)
	return m, ok && m != nil
}

func decodeHostCommand(raw []byte) (engine.Command, map[string]any, string) {
	if len(raw) == 0 {
		return engine.Command{}, nil, "bad_command"
	}
	var v any
	if err := json.Unmarshal(raw, &v); err != nil {
		return engine.Command{}, nil, "bad_command"
	}
	obj, ok := v.(map[string]any)
	if !ok || obj == nil {
		return engine.Command{}, nil, "bad_command"
	}
	tv, ok := obj["type"].(string)
	if !ok {
		return engine.Command{}, obj, "bad_command"
	}
	return engine.Command{Type: engine.CommandType(tv), Payload: append([]byte(nil), raw...)}, obj, ""
}

func syncCommandPayload(cmd *engine.Command, obj map[string]any) {
	if raw, err := json.Marshal(obj); err == nil {
		cmd.Payload = raw
	}
}

// checkCommandPermission is the public-in-package entry used by tests and the
// external integration path. It mirrors ShiftHost.#check().
func checkCommandPermission(c *Client, cmd engine.Command, st engine.State) string {
	obj, ok := payloadObject(cmd.Payload)
	if !ok {
		if cmd.Type == "" {
			return "bad_command"
		}
		obj = map[string]any{"type": string(cmd.Type)}
	}
	if _, hasType := obj["type"].(string); !hasType && cmd.Type != "" {
		obj["type"] = string(cmd.Type)
	}
	return checkCommandWithObject(c, &cmd, obj, st)
}

func checkCommandWithObject(c *Client, cmd *engine.Command, obj map[string]any, st engine.State) string {
	if !objHasStringType(obj) {
		return "bad_command"
	}
	role := c.Role()
	workerID := c.WorkerID()
	if role == "REPORTER" {
		if cmd.Type == engine.CmdSubmitRequest {
			return ""
		}
		return "forbidden"
	}
	if role == RoleEngineer {
		switch cmd.Type {
		case engine.CmdSetPriority:
			return checkEngineerPriority(obj, st, workerID)
		case engine.CmdMCCFinding:
			if bad := checkFindingShape(obj); bad != "" {
				return bad
			}
			taskID, _ := strVal(obj, "taskId")
			accepted := false
			for _, n := range st.Notifications {
				if n.TaskID == taskID && n.WorkerID == workerID && n.Status == "ACCEPTED" {
					accepted = true
					break
				}
			}
			if !accepted {
				return "not_yours"
			}
			return checkMccFindingState(st, taskID, workerID)
		case engine.CmdEmergencyAck:
			if v, exists := obj["sheltered"]; exists {
				if _, ok := v.(bool); !ok {
					return "bad_command"
				}
			}
			if st.Emergency == nil {
				return "no_emergency"
			}
			for _, r := range st.Emergency.Roll {
				if r.WorkerID == workerID {
					return ""
				}
			}
			return "not_in_roll"
		case engine.CmdArrivedOnSite:
			taskID, ok := strVal(obj, "taskId")
			if !ok {
				return "bad_command"
			}
			t := findActiveTask(&st, taskID)
			if t == nil {
				return "unknown_task"
			}
			if !inCrew(t, workerID) {
				return "not_yours"
			}
			obj["workerId"] = workerID
			syncCommandPayload(cmd, obj)
			return ""
		case engine.CmdFinishWork:
			taskID, ok := strVal(obj, "taskId")
			if !ok {
				return "bad_command"
			}
			if v, exists := obj["note"]; exists {
				s, ok := v.(string)
				if !ok || jsLen(s) > 500 {
					return "bad_command"
				}
			}
			t := findActiveTask(&st, taskID)
			if t == nil {
				return "unknown_task"
			}
			if !inCrew(t, workerID) {
				return "not_yours"
			}
			if t.Status == "WORKING" || t.Status == "AWAITING_CLOSE" {
				return ""
			}
			return "not_in_work"
		case engine.CmdRespond, engine.CmdWithdraw:
			nid, ok := strVal(obj, "notificationId")
			if !ok {
				return "bad_command"
			}
			if cmd.Type == engine.CmdRespond {
				if _, ok := obj["accept"].(bool); !ok {
					return "bad_command"
				}
			}
			var n *engine.CrewNotification
			for i := range st.Notifications {
				if st.Notifications[i].ID == nid {
					n = &st.Notifications[i]
					break
				}
			}
			if n == nil || n.WorkerID != workerID {
				return "not_yours"
			}
			if cmd.Type == engine.CmdRespond && n.Status != "SENT" {
				return "not_pending"
			}
			if cmd.Type == engine.CmdWithdraw && n.Status != "ACCEPTED" {
				return "not_accepted"
			}
			return ""
		default:
			return "forbidden"
		}
	}
	if !isDeskRole(role) {
		return "forbidden"
	}
	if leadOnlyCommands[cmd.Type] {
		if role != RoleShiftLead {
			return "shift_lead_only"
		}
		dirty := false
		code := validateCommand(cmd, obj, &st, &dirty)
		if code == "" && dirty {
			syncCommandPayload(cmd, obj)
		}
		return code
	}
	if cmd.Type == engine.CmdCreateCall {
		if task, ok := objMap(obj["task"]); ok {
			if _, exists := task["pinnedWorkerId"]; exists && role != RoleShiftLead {
				return "shift_lead_only"
			}
		}
	}
	if !deskCommands[cmd.Type] {
		return "unknown_command"
	}
	dirty := false
	code := validateCommand(cmd, obj, &st, &dirty)
	if code == "" && dirty {
		syncCommandPayload(cmd, obj)
	}
	return code
}

func objHasStringType(obj map[string]any) bool {
	_, ok := obj["type"].(string)
	return ok
}

func checkEngineerPriority(obj map[string]any, st engine.State, workerID string) string {
	taskID, ok1 := strVal(obj, "taskId")
	priority, ok2 := strVal(obj, "priority")
	if !ok1 || !ok2 || !priorities[priority] {
		return "bad_command"
	}
	t := findActiveTask(&st, taskID)
	if t == nil || t.Status == "COMPLETED" {
		return "unknown_task"
	}
	accepted := false
	for _, n := range st.Notifications {
		if n.TaskID == t.ID && n.WorkerID == workerID && n.Status == "ACCEPTED" {
			accepted = true
			break
		}
	}
	if !accepted {
		if inCrew(t, workerID) {
			return "not_accepted"
		}
		return "not_yours"
	}
	if t.Priority != "AOG" {
		if priority == "AOG" {
			return ""
		}
		return "bad_priority"
	}
	base := t.BasePriority
	if base == "" {
		base = "URGENT"
	}
	if priority == base {
		return ""
	}
	return "bad_priority"
}

func checkFindingShape(obj map[string]any) string {
	taskID, ok := strVal(obj, "taskId")
	_ = taskID
	finding, fok := strVal(obj, "finding")
	if !ok || !fok || !mccFindings[finding] {
		return "bad_command"
	}
	if v, exists := obj["note"]; exists {
		s, ok := v.(string)
		if !ok || jsLen(s) > 500 {
			return "bad_command"
		}
	}
	return ""
}

func checkMccFindingState(st engine.State, taskID, workerID string) string {
	t := findActiveTask(&st, taskID)
	if t == nil || t.Status == "COMPLETED" {
		return "unknown_task"
	}
	if t.Status != "WORKING" || t.Mcc == nil || (t.Mcc.Phase != "INSPECTING" && t.Mcc.Phase != "FINDING") {
		return "not_inspecting"
	}
	if workerID != "" && !inCrew(t, workerID) {
		return "not_yours"
	}
	return ""
}

func mccDecisionErrorState(st engine.State, obj map[string]any) string {
	taskID, ok := strVal(obj, "taskId")
	if !ok {
		return "unknown_task"
	}
	t := findActiveTask(&st, taskID)
	if t == nil || t.Status == "COMPLETED" || t.CancelledAtSimSec != nil {
		return "unknown_task"
	}
	decision, ok := strVal(obj, "decision")
	if !ok || !mccDecisions[decision] {
		return "bad_command"
	}
	r := t.Mcc
	if r == nil || r.Phase == "INSPECTING" || r.Phase == "FINDING" {
		return "mcc_not_ready"
	}
	if r.Phase == "DECIDED" {
		allowed := map[string]bool{}
		switch r.Decision {
		case "RECTIFY":
			allowed = map[string]bool{"DEFER": true, "NO_FAULT": true, "AOG": true}
		case "AOG":
			allowed = map[string]bool{"NO_FAULT": true}
		}
		if !allowed[decision] {
			return "mcc_decided"
		}
	}
	if decision == "DEFER" {
		if t.Mel == "" || t.Priority == "AOG" {
			return "not_deferrable"
		}
		if t.Mel == "A" {
			due, ok := isIntVal(obj["dueDays"])
			if !ok || due < 1 || due > 365 {
				return "mel_due_required"
			}
		}
	}
	return ""
}

func findActiveTask(st *engine.State, taskID string) *engine.OtoTask {
	for i := range st.Tasks {
		if st.Tasks[i].ID == taskID {
			return &st.Tasks[i]
		}
	}
	return nil
}

func findWorkerState(st engine.State, workerID string) *engine.Worker {
	for i := range st.Workers {
		if st.Workers[i].ID == workerID {
			return &st.Workers[i]
		}
	}
	return nil
}

func inCrew(t *engine.OtoTask, workerID string) bool {
	for _, m := range t.Crew {
		if m.WorkerID == workerID {
			return true
		}
	}
	return false
}

func commandStands(st engine.State) []engine.Stand {
	var out []engine.Stand
	if st.AirfieldMode == "CUSTOM" {
		for _, el := range st.CustomElements {
			if el.Kind == "STAND" {
				out = append(out, engine.Stand{
					ID: el.ID, Label: el.Label, Complex: el.Complex,
					X: el.X, Y: el.Y, AircraftType: el.AircraftType,
				})
			}
		}
		if len(out) == 0 {
			out = append(out, engine.BuiltinStands("SVO")...)
		}
	} else {
		out = append(out, engine.BuiltinStands(st.AirfieldMode)...)
		if len(out) == 0 {
			out = append(out, engine.BuiltinStands("SVO")...)
		}
	}
	out = append(out, st.Phantoms...)
	return out
}

func matchCommandStand(st engine.State, raw string) (engine.Stand, bool) {
	for _, s := range commandStands(st) {
		if s.ID == raw || s.Label == raw || strings.EqualFold(s.ID, raw) || strings.EqualFold(s.Label, raw) {
			return s, true
		}
	}
	return engine.Stand{}, false
}

func validCrew(v any) bool {
	arr, ok := v.([]any)
	if !ok || len(arr) < 1 || len(arr) > 10 {
		return false
	}
	for _, item := range arr {
		r, ok := objMap(item)
		if !ok {
			return false
		}
		cat, ok := strVal(r, "categoryCode")
		if !ok || !categories[cat] {
			return false
		}
		count, ok := isIntVal(r["count"])
		if !ok || count < 1 || count > 20 {
			return false
		}
	}
	return true
}

func validateCommand(cmd *engine.Command, obj map[string]any, st *engine.State, dirty *bool) string {
	switch cmd.Type {
	case engine.CmdSetShiftOperator:
		p, ok := objMap(obj["profile"])
		if !ok {
			return "bad_command"
		}
		full, ok := strVal(p, "fullName")
		if !ok || jsLen(full) > 100 {
			return "bad_command"
		}
		short, ok := strVal(p, "shortName")
		if !ok || jsLen(short) > 50 {
			return "bad_command"
		}
		tab, ok := strVal(p, "tabNo")
		if !ok || jsLen(tab) > 20 {
			return "bad_command"
		}
		role, ok := strVal(p, "role")
		if !ok || (role != "SHIFT_LEAD" && role != "DISPATCHER") {
			return "bad_command"
		}
		return ""
	case engine.CmdMCCFinding:
		if bad := checkFindingShape(obj); bad != "" {
			return bad
		}
		taskID, _ := strVal(obj, "taskId")
		return checkMccFindingState(*st, taskID, "")
	case engine.CmdMCCDecision:
		_, ok := strVal(obj, "taskId")
		decision, dok := strVal(obj, "decision")
		if !ok || !dok || !mccDecisions[decision] {
			return "bad_mcc"
		}
		if v, exists := obj["melRef"]; exists {
			s, ok := v.(string)
			if !ok || jsLen(s) > 40 {
				return "bad_mcc"
			}
		}
		if v, exists := obj["comment"]; exists {
			s, ok := v.(string)
			if !ok || jsLen(s) > 200 {
				return "bad_mcc"
			}
		}
		if v, exists := obj["dueDays"]; exists {
			if _, ok := isIntVal(v); !ok {
				return "bad_mcc"
			}
		}
		if v, exists := obj["procedures"]; exists {
			switch v.(type) {
			case map[string]any, []any:
			default:
				return "bad_mcc"
			}
		}
		if v, exists := obj["placard"]; exists {
			if _, ok := v.(bool); !ok {
				return "bad_mcc"
			}
		}
		return mccDecisionErrorState(*st, obj)
	case engine.CmdCreateCall:
		t, ok := objMap(obj["task"])
		if !ok {
			return "bad_task"
		}
		id, ok1 := strVal(t, "id")
		standID, ok2 := strVal(t, "standId")
		if !ok1 || !ok2 {
			return "bad_task"
		}
		_ = id
		matched, ok := matchCommandStand(*st, standID)
		if !ok {
			return "unknown_stand"
		}
		if matched.ID != standID {
			t["standId"] = matched.ID
			*dirty = true
		}
		for _, c := range st.Closures {
			if c.Kind == "STAND" {
				for _, target := range c.Targets {
					if target == matched.ID {
						return "stand_closed"
					}
				}
			}
		}
		pr, okp := strVal(t, "priority")
		cat, okc := strVal(t, "categoryCode")
		if !okp || !okc || !priorities[pr] || !categories[cat] {
			return "bad_task"
		}
		for _, existing := range st.Tasks {
			if existing.ID == id {
				return "duplicate_task"
			}
		}
		if reqIDVal, exists := t["requestId"]; exists {
			reqID, isStr := reqIDVal.(string)
			found := false
			if isStr {
				for _, r := range st.Requests {
					if r.ID == reqID && r.Status == "NEW" {
						found = true
						break
					}
				}
			}
			if !found {
				return "unknown_request"
			}
		}
		if crew, ok := arrVal(t["crew"]); ok && len(crew) > 0 {
			return "bad_task"
		}
		if v, exists := t["status"]; exists {
			s, ok := v.(string)
			if !ok || s != "QUEUED" {
				return "bad_task"
			}
		}
		if v, exists := t["tailNumber"]; exists {
			s, ok := v.(string)
			if !ok || !reTail.MatchString(s) {
				return "bad_task"
			}
		}
		return ""
	case engine.CmdAddClosure:
		kind, ok := strVal(obj, "kind")
		if !ok || (kind != "ROAD" && kind != "STAND") {
			return "bad_command"
		}
		targets, ok := arrVal(obj["targets"])
		if !ok || len(targets) == 0 || len(targets) > 400 {
			return "bad_command"
		}
		for _, t := range targets {
			s, ok := t.(string)
			if !ok || s == "" || jsLen(s) > 120 {
				return "bad_command"
			}
		}
		label, ok := strVal(obj, "label")
		if !ok || strings.TrimSpace(label) == "" || jsLen(label) > 120 {
			return "bad_command"
		}
		reason, ok := strVal(obj, "reason")
		if !ok || strings.TrimSpace(reason) == "" || jsLen(reason) > 200 {
			return "bad_command"
		}
		if v, exists := obj["durationMin"]; exists {
			n, ok := numVal(v)
			if !ok || n <= 0 || n > 7*24*60 {
				return "bad_command"
			}
		}
		forVal, hasFor := obj["for"]
		if hasFor {
			s, ok := forVal.(string)
			if !ok || (s != "ALL" && s != "VEHICLE" && s != "WALK") {
				return "bad_command"
			}
		}
		if kind == "STAND" && hasFor {
			s, _ := forVal.(string)
			if s != "ALL" {
				return "bad_command"
			}
		}
		if v, exists := obj["source"]; exists {
			s, ok := v.(string)
			if !ok || (s != "A_SMGCS" && s != "GLONASS_TELEMATICS" && s != "NOTAM" && s != "MANUAL") {
				return "bad_command"
			}
		}
		if v, exists := obj["sourceDetail"]; exists {
			switch v.(type) {
			case map[string]any, []any:
			default:
				return "bad_command"
			}
		}
		if len(st.Closures) >= 100 {
			return "too_many_closures"
		}
		if kind == "STAND" {
			ids := map[string]bool{}
			for _, s := range commandStands(*st) {
				ids[s.ID] = true
			}
			for _, t := range targets {
				if !ids[t.(string)] {
					return "unknown_stand"
				}
			}
		}
		return ""
	case engine.CmdDeclareEmergency:
		if st.Emergency != nil {
			return "emergency_active"
		}
		kind, ok := strVal(obj, "kind")
		if !ok || (kind != "AIR" && kind != "FIRE" && kind != "BOMB" && kind != "STORM") {
			return "bad_emergency"
		}
		z, ok := objMap(obj["zone"])
		if !ok {
			return "bad_emergency"
		}
		zk, _ := strVal(z, "kind")
		if zk == "ALL" {
			return ""
		}
		if zk == "NORTH" || zk == "SOUTH" {
			if st.AirfieldMode == "SVO" {
				return ""
			}
			return "bad_emergency"
		}
		if zk != "CIRCLE" {
			return "bad_emergency"
		}
		x, okx := numVal(z["x"])
		y, oky := numVal(z["y"])
		rad, okr := numVal(z["radiusM"])
		if !okx || !oky || !okr || x < -10 || x > 110 || y < -10 || y > 110 || rad < 50 || rad > 3000 {
			return "bad_emergency"
		}
		if v, exists := obj["reason"]; exists {
			s, ok := v.(string)
			if !ok || jsLen(s) > 200 {
				return "bad_emergency"
			}
		}
		return ""
	case engine.CmdPromoteAOG:
		taskID, ok := strVal(obj, "taskId")
		if !ok {
			return "bad_command"
		}
		t := findActiveTask(st, taskID)
		if t == nil || t.Status == "COMPLETED" {
			return "unknown_task"
		}
		return ""
	case engine.CmdManualAssign:
		taskID, ok1 := strVal(obj, "taskId")
		workerID, ok2 := strVal(obj, "workerId")
		if !ok1 || !ok2 {
			return "bad_command"
		}
		if v, exists := obj["reason"]; exists {
			s, ok := v.(string)
			if !ok || jsLen(s) > 200 {
				return "bad_command"
			}
		}
		t := findActiveTask(st, taskID)
		if t == nil || t.Status == "COMPLETED" {
			return "unknown_task"
		}
		if findWorkerState(*st, workerID) == nil {
			return "unknown_worker"
		}
		return ""
	case engine.CmdUnassign:
		taskID, ok1 := strVal(obj, "taskId")
		workerID, ok2 := strVal(obj, "workerId")
		if !ok1 || !ok2 {
			return "bad_command"
		}
		if v, exists := obj["reason"]; exists {
			s, ok := v.(string)
			if !ok || jsLen(s) > 200 {
				return "bad_command"
			}
		}
		t := findActiveTask(st, taskID)
		if t == nil || t.Status == "COMPLETED" {
			return "unknown_task"
		}
		if !inCrew(t, workerID) {
			return "not_yours"
		}
		return ""
	case engine.CmdWithdraw:
		nid, ok := strVal(obj, "notificationId")
		if !ok {
			return "bad_command"
		}
		for i := range st.Notifications {
			if st.Notifications[i].ID == nid {
				if st.Notifications[i].Status == "ACCEPTED" {
					return ""
				}
				return "not_accepted"
			}
		}
		return "bad_command"
	case engine.CmdRunScenario:
		id, ok := strVal(obj, "scenarioId")
		if !ok || id == "" || jsLen(id) > 60 {
			return "bad_command"
		}
		return ""
	case engine.CmdClearEmergency:
		if st.Emergency == nil {
			return "no_emergency"
		}
		return ""
	case engine.CmdClearClosure:
		id, ok := strVal(obj, "id")
		if !ok {
			return "bad_command"
		}
		for _, c := range st.Closures {
			if c.ID == id {
				return ""
			}
		}
		return "bad_command"
	case engine.CmdApproveCrew:
		taskID, ok := strVal(obj, "taskId")
		ids, aok := arrVal(obj["workerIds"])
		if !ok || !aok || len(ids) > 20 {
			return "bad_command"
		}
		for _, id := range ids {
			s, ok := id.(string)
			if !ok || s == "" || jsLen(s) > 40 {
				return "bad_command"
			}
		}
		t := findActiveTask(st, taskID)
		if t == nil {
			return "unknown_task"
		}
		if t.Status == "QUEUED" && t.AwaitingApproval != nil && *t.AwaitingApproval {
			return ""
		}
		return "not_awaiting"
	case engine.CmdCascadeDecision:
		_, ok1 := strVal(obj, "taskId")
		_, ok2 := strVal(obj, "workerId")
		_, ok3 := obj["approve"].(bool)
		if !ok1 || !ok2 || !ok3 {
			return "bad_command"
		}
		return ""
	case engine.CmdFinishWork:
		taskID, ok := strVal(obj, "taskId")
		if !ok {
			return "bad_command"
		}
		if v, exists := obj["note"]; exists {
			s, ok := v.(string)
			if !ok || jsLen(s) > 500 {
				return "bad_command"
			}
		}
		t := findActiveTask(st, taskID)
		if t == nil {
			return "unknown_task"
		}
		if t.Status == "WORKING" || t.Status == "AWAITING_CLOSE" {
			return ""
		}
		return "not_in_work"
	case engine.CmdArrivedOnSite:
		taskID, ok := strVal(obj, "taskId")
		if !ok {
			return "bad_command"
		}
		if findActiveTask(st, taskID) == nil {
			return "unknown_task"
		}
		return ""
	case engine.CmdApproveCompletion:
		taskID, ok := strVal(obj, "taskId")
		if !ok {
			return "bad_command"
		}
		t := findActiveTask(st, taskID)
		if t == nil {
			return "unknown_task"
		}
		if t.Status == "AWAITING_CLOSE" || t.Status == "WORKING" {
			return ""
		}
		return "not_awaiting_close"
	case engine.CmdRejectCompletion:
		taskID, ok1 := strVal(obj, "taskId")
		_, ok2 := strVal(obj, "reason")
		if !ok1 || !ok2 {
			return "bad_command"
		}
		t := findActiveTask(st, taskID)
		if t == nil {
			return "unknown_task"
		}
		if t.Status == "AWAITING_CLOSE" {
			return ""
		}
		return "not_awaiting_close"
	case engine.CmdSetPartsStock:
		items, ok := arrVal(obj["items"])
		if !ok || len(items) == 0 || len(items) > 500 {
			return "bad_command"
		}
		for _, item := range items {
			it, ok := objMap(item)
			if !ok {
				return "bad_command"
			}
			storeID, ok := strVal(it, "storeId")
			if !ok || jsLen(storeID) > 40 {
				return "bad_command"
			}
			partName, ok := strVal(it, "partName")
			if !ok || strings.TrimSpace(partName) == "" || jsLen(partName) > 200 {
				return "bad_command"
			}
			qty, ok := isIntVal(it["qty"])
			if !ok || qty < 0 || qty > 100000 {
				return "bad_command"
			}
		}
		return ""
	case engine.CmdAddFaultType:
		name, ok := strVal(obj, "name")
		if !ok || jsLen(strings.TrimSpace(name)) < 3 || jsLen(name) > 200 {
			return "bad_command"
		}
		ata, ok := strVal(obj, "ata")
		cat, cok := strVal(obj, "category")
		if !ok || !reATA.MatchString(ata) || !cok || !categories[cat] {
			return "bad_command"
		}
		return ""
	case engine.CmdRejectRequest:
		reqID, ok1 := strVal(obj, "requestId")
		reason, ok2 := strVal(obj, "reason")
		if !ok1 || !ok2 || strings.TrimSpace(reason) == "" {
			return "bad_command"
		}
		for _, r := range st.Requests {
			if r.ID == reqID && r.Status == "NEW" {
				return ""
			}
		}
		return "unknown_request"
	case engine.CmdCancelCall:
		taskID, ok := strVal(obj, "taskId")
		if !ok {
			return "bad_command"
		}
		if v, exists := obj["reason"]; exists {
			if _, ok := v.(string); !ok {
				return "bad_command"
			}
		}
		if findActiveTask(st, taskID) != nil {
			return ""
		}
		return "unknown_task"
	case engine.CmdSetPriority:
		taskID, ok1 := strVal(obj, "taskId")
		priority, ok2 := strVal(obj, "priority")
		if !ok1 || !ok2 || !priorities[priority] {
			return "bad_command"
		}
		t := findActiveTask(st, taskID)
		if t == nil || t.Status == "COMPLETED" {
			return "unknown_task"
		}
		return ""
	case engine.CmdUpdateWorker:
		workerID, ok := strVal(obj, "workerId")
		u, uok := objMap(obj["updates"])
		if !ok || !uok {
			return "bad_command"
		}
		if findWorkerState(*st, workerID) == nil {
			return "bad_command"
		}
		for k, v := range u {
			validator := workerEditable[k]
			if validator == nil || !validator(v) {
				return "bad_worker_update"
			}
		}
		return ""
	case engine.CmdAdjustTaskTimer:
		taskID, ok := strVal(obj, "taskId")
		if !ok {
			return "bad_command"
		}
		if v, exists := obj["deltaSec"]; exists {
			if _, ok := numVal(v); !ok {
				return "bad_command"
			}
		}
		if v, exists := obj["setRemainingSec"]; exists {
			if _, ok := numVal(v); !ok {
				return "bad_command"
			}
		}
		if findActiveTask(st, taskID) != nil {
			return ""
		}
		return "unknown_task"
	case engine.CmdToggleWorkerMovementPause:
		workerID, ok := strVal(obj, "workerId")
		if !ok {
			return "bad_command"
		}
		if v, exists := obj["paused"]; exists {
			if _, ok := v.(bool); !ok {
				return "bad_command"
			}
		}
		if findWorkerState(*st, workerID) == nil {
			return "bad_command"
		}
		return ""
	case engine.CmdSetAirfield:
		mode, ok := strVal(obj, "mode")
		if !ok || (mode != "SVO" && mode != "CUSTOM") {
			return "bad_command"
		}
		els, ok1 := arrVal(obj["customElements"])
		conns, ok2 := arrVal(obj["customConnections"])
		if !ok1 || !ok2 {
			return "bad_command"
		}
		if len(els) > 3000 || len(conns) > 3000 {
			return "bad_command"
		}
		return ""
	case engine.CmdAddWorker:
		w, ok := objMap(obj["worker"])
		if !ok {
			return "bad_worker"
		}
		lastName, ok1 := strVal(w, "lastName")
		firstName, ok2 := strVal(w, "firstName")
		if !ok1 || !ok2 || !personName(lastName) || !personName(firstName) {
			return "bad_worker"
		}
		if v, exists := w["middleName"]; exists {
			s, ok := v.(string)
			if !ok || (s != "" && !personName(s)) {
				return "bad_worker"
			}
		}
		cat, ok := strVal(w, "categoryCode")
		if !ok || !categories[cat] {
			return "bad_worker"
		}
		baseID, ok := strVal(w, "baseId")
		if !ok || jsLen(baseID) > 40 {
			return "bad_worker"
		}
		veh, ok := strVal(w, "vehicle")
		if !ok || !addWorkerVehicles[veh] {
			return "bad_worker"
		}
		if v, exists := w["phone"]; exists {
			s, ok := v.(string)
			if !ok || (s != "" && !rePhone.MatchString(strings.TrimSpace(s))) {
				return "bad_worker"
			}
		}
		if v, exists := w["position"]; exists {
			s, ok := v.(string)
			if !ok || jsLen(s) > 60 || !hasNoCtrlOrAngle(s) {
				return "bad_worker"
			}
		}
		if v, exists := w["aircraftGroups"]; exists {
			groups, ok := arrVal(v)
			if !ok || len(groups) > 3 {
				return "bad_worker"
			}
			for _, g := range groups {
				s, ok := g.(string)
				if !ok || (s != "NARROW" && s != "WIDE" && s != "REGIONAL") {
					return "bad_worker"
				}
			}
		}
		if v, exists := w["ratingsValidUntil"]; exists {
			s, ok := v.(string)
			if !ok || !reDate.MatchString(s) {
				return "bad_worker"
			}
		}
		return ""
	case engine.CmdSetRegulation:
		r, ok := objMap(obj["regulation"])
		if !ok || len(r) == 0 || len(r) > 40 {
			return "bad_regulation"
		}
		for k, v := range r {
			if !reRegKey.MatchString(k) {
				return "bad_regulation"
			}
			switch x := v.(type) {
			case float64:
				if math.IsNaN(x) || math.IsInf(x, 0) {
					return "bad_regulation"
				}
			case bool:
			case string:
				if !reRegChoice.MatchString(x) {
					return "bad_regulation"
				}
			default:
				return "bad_regulation"
			}
		}
		return ""
	case engine.CmdSetFaultCatalog:
		faultID, ok := strVal(obj, "faultId")
		if !ok || !reFaultID.MatchString(faultID) {
			return "bad_fault"
		}
		p, ok := objMap(obj["patch"])
		if !ok || len(p) == 0 || len(p) > len(faultPatchKeys) {
			return "bad_fault"
		}
		for k, v := range p {
			if !faultPatchKeys[k] {
				return "bad_fault"
			}
			if !validFaultPatchValue(k, v) {
				return "bad_fault"
			}
		}
		return ""
	case engine.CmdAddFault:
		f, ok := objMap(obj["fault"])
		if !ok {
			return "bad_fault"
		}
		id, ok := strVal(f, "id")
		if !ok || !reFaultID.MatchString(id) {
			return "bad_fault"
		}
		name, ok := strVal(f, "name")
		if !ok || jsLen(strings.TrimSpace(name)) < 3 || jsLen(name) > 200 {
			return "bad_fault"
		}
		ata, ok := strVal(f, "ata")
		if !ok || !reATA.MatchString(ata) {
			return "bad_fault"
		}
		cat, ok1 := strVal(f, "category")
		pri, ok2 := strVal(f, "priority")
		if !ok1 || !ok2 || !categories[cat] || !priorities[pri] {
			return "bad_fault"
		}
		if !validCrew(f["requiredCrew"]) {
			return "bad_fault"
		}
		work, ok := isIntVal(f["workSec"])
		if !ok || work < 10 || work > 8*3600 {
			return "bad_fault"
		}
		if v, exists := f["requiredVehicle"]; exists {
			s, ok := v.(string)
			if !ok || !vehicleKinds[s] {
				return "bad_fault"
			}
		}
		if v, exists := f["mel"]; exists {
			s, ok := v.(string)
			if !ok || !melCategories[s] {
				return "bad_fault"
			}
		}
		if v, exists := f["part"]; exists && v != nil {
			p, ok := objMap(v)
			if !ok {
				return "bad_fault"
			}
			n, ok := strVal(p, "name")
			if !ok || jsLen(n) > 200 {
				return "bad_fault"
			}
		}
		if v, exists := f["action"]; exists {
			s, ok := v.(string)
			if !ok || jsLen(s) > 1000 || !hasNoCtrlOrAngle(s) {
				return "bad_fault"
			}
		}
		if v, exists := f["keywords"]; exists {
			s, ok := v.(string)
			if !ok || jsLen(s) > 500 || !hasNoCtrlOrAngle(s) {
				return "bad_fault"
			}
		}
		for _, raw := range st.FaultCatalog.Custom {
			var head struct {
				ID string `json:"id"`
			}
			if json.Unmarshal(raw, &head) == nil && head.ID == id {
				return "bad_fault"
			}
		}
		return ""
	case engine.CmdRemoveFault, engine.CmdResetFaultCatalog:
		v, exists := obj["faultId"]
		if !exists {
			if cmd.Type == engine.CmdResetFaultCatalog {
				return ""
			}
			return "bad_fault"
		}
		s, ok := v.(string)
		if !ok || !reFaultID.MatchString(s) {
			return "bad_fault"
		}
		return ""
	case engine.CmdSetTaskRequiredCrew:
		taskID, ok := strVal(obj, "taskId")
		if !ok {
			return "unknown_task"
		}
		if findActiveTask(st, taskID) == nil {
			return "unknown_task"
		}
		if !validCrew(obj["requiredCrew"]) {
			return "bad_task_crew"
		}
		if v, exists := obj["rebuild"]; exists {
			if _, ok := v.(bool); !ok {
				return "bad_task_crew"
			}
		}
		if v, exists := obj["reason"]; exists {
			s, ok := v.(string)
			if !ok || jsLen(s) > 120 || !hasNoCtrlOrAngle(s) {
				return "bad_task_crew"
			}
		}
		return ""
	case engine.CmdPlacePhantom:
		id, ok := strVal(obj, "id")
		x, okx := numVal(obj["x"])
		y, oky := numVal(obj["y"])
		at, okat := strVal(obj, "aircraftType")
		okAll := ok && rePhantomID.MatchString(id) && okx && oky && x >= 0 && x <= 100 && y >= 0 && y <= 100 &&
			okat && at != "" && jsLen(at) <= 60 && !strings.ContainsAny(at, "<>")
		if !okAll {
			return "bad_phantom"
		}
		if len(st.Phantoms) >= 20 {
			found := false
			for _, p := range st.Phantoms {
				if p.ID == id {
					found = true
					break
				}
			}
			if !found {
				return "bad_phantom"
			}
		}
		return ""
	case engine.CmdRemovePhantom:
		id, ok := strVal(obj, "id")
		if !ok || !rePhantomID.MatchString(id) {
			return "bad_phantom"
		}
		return ""
	case engine.CmdRemoveWorker:
		workerID, ok := strVal(obj, "workerId")
		if !ok {
			return "bad_command"
		}
		if findWorkerState(*st, workerID) == nil {
			return "unknown_worker"
		}
		return ""
	case engine.CmdMoveWorker:
		_, ok := strVal(obj, "workerId")
		_, okx := numVal(obj["x"])
		_, oky := numVal(obj["y"])
		if !ok || !okx || !oky {
			return "bad_command"
		}
		return ""
	case engine.CmdSetSpeed:
		n, ok := numVal(obj["speed"])
		if !ok || n < 0 || n > 100 {
			return "bad_speed"
		}
		return ""
	case engine.CmdSetPaused:
		if _, ok := obj["paused"].(bool); !ok {
			return "bad_command"
		}
		return ""
	case engine.CmdSetManualAck:
		ids, ok := arrVal(obj["workerIds"])
		if !ok {
			return "bad_command"
		}
		for _, id := range ids {
			if _, ok := id.(string); !ok {
				return "bad_command"
			}
		}
		return ""
	case engine.CmdConfigureShift:
		if v, exists := obj["couriers"]; exists {
			n, ok := isIntVal(v)
			if !ok || n < 0 || n > 20 {
				return "bad_shift"
			}
		}
		for _, key := range []string{"b1", "b2", "catA", "vehicles"} {
			n, ok := isIntVal(obj[key])
			if !ok || n < 0 || n > 200 {
				return "bad_shift"
			}
		}
		return ""
	case engine.CmdSetVehiclePark:
		parkings, ok := arrVal(obj["parkings"])
		if !ok || len(parkings) == 0 || len(parkings) > 20 {
			return "bad_shift"
		}
		for _, item := range parkings {
			p, ok := objMap(item)
			if !ok {
				return "bad_shift"
			}
			id, ok := strVal(p, "id")
			if !ok || jsLen(id) > 40 {
				return "bad_shift"
			}
			if v, exists := p["capacity"]; exists {
				n, ok := isIntVal(v)
				if !ok || n < 0 || n > 200 {
					return "bad_shift"
				}
			}
			if v, exists := p["kinds"]; exists {
				kinds, ok := objMap(v)
				if !ok {
					return "bad_shift"
				}
				for k, kv := range kinds {
					n, ok := isIntVal(kv)
					if !vehicleKinds[k] || !ok || n < 0 || n > 100 {
						return "bad_shift"
					}
				}
			}
		}
		return ""
	case engine.CmdRespond:
		_, ok1 := strVal(obj, "notificationId")
		_, ok2 := obj["accept"].(bool)
		if !ok1 || !ok2 {
			return "bad_command"
		}
		return ""
	case engine.CmdSetWeather:
		mode, ok := strVal(obj, "mode")
		if !ok || !weatherModes[mode] {
			return "bad_weather"
		}
		return ""
	default:
		return ""
	}
}

func validFaultPatchValue(k string, v any) bool {
	switch k {
	case "name":
		s, ok := v.(string)
		return ok && jsLen(strings.TrimSpace(s)) >= 3 && jsLen(s) <= 200
	case "ata":
		s, ok := v.(string)
		return ok && reATA.MatchString(s)
	case "category":
		s, ok := v.(string)
		return ok && categories[s]
	case "priority":
		s, ok := v.(string)
		return ok && priorities[s]
	case "mel":
		if v == nil {
			return true
		}
		s, ok := v.(string)
		return ok && melCategories[s]
	case "requiredVehicle":
		if v == nil {
			return true
		}
		s, ok := v.(string)
		return ok && vehicleKinds[s]
	case "workSec":
		n, ok := isIntVal(v)
		return ok && n >= 10 && n <= 8*3600
	case "hidden":
		_, ok := v.(bool)
		return ok
	case "action", "keywords":
		s, ok := v.(string)
		return ok && jsLen(s) <= 1000 && hasNoCtrlOrAngle(s)
	case "specialization":
		s, ok := v.(string)
		return ok && jsLen(s) <= 80 && hasNoCtrlOrAngle(s)
	case "part":
		if v == nil {
			return true
		}
		p, ok := objMap(v)
		if !ok {
			return false
		}
		name, ok := strVal(p, "name")
		return ok && strings.TrimSpace(name) != "" && jsLen(name) <= 200
	case "requiredCrew":
		return validCrew(v)
	default:
		return false
	}
}

func personName(v string) bool {
	return rePersonName.MatchString(strings.TrimSpace(v))
}

func nameText(v any, max int) bool {
	s, ok := v.(string)
	if !ok {
		return false
	}
	trimmed := strings.TrimSpace(s)
	if max == 60 {
		return reName60.MatchString(trimmed)
	}
	return reName120.MatchString(trimmed)
}

func optionalText(max int) func(any) bool {
	return func(v any) bool {
		s, ok := v.(string)
		if !ok {
			return false
		}
		return jsLen(s) <= max && hasNoCtrlOrAngle(s)
	}
}

func finiteNumber(v any) bool {
	_, ok := numVal(v)
	return ok
}

var workerEditable = map[string]func(any) bool{
	"employeeNumber": func(v any) bool {
		s, ok := v.(string)
		return ok && reEmployeeNumber.MatchString(s)
	},
	"name":     func(v any) bool { return nameText(v, 60) },
	"fullName": func(v any) bool { return nameText(v, 120) },
	"position": optionalText(60),
	"phone": func(v any) bool {
		s, ok := v.(string)
		if !ok {
			return false
		}
		if s == "" {
			return true
		}
		return rePhone.MatchString(strings.TrimSpace(s))
	},
	"categoryCode": func(v any) bool {
		s, ok := v.(string)
		return ok && categories[s]
	},
	"category": func(v any) bool {
		s, ok := v.(string)
		return ok && jsLen(s) <= 40
	},
	"baseId": func(v any) bool {
		s, ok := v.(string)
		return ok && jsLen(s) <= 40
	},
	"vehicle": func(v any) bool {
		s, ok := v.(string)
		return ok && workerVehicles[s]
	},
	"status": func(v any) bool {
		s, ok := v.(string)
		return ok && workerStatuses[s]
	},
	"x": finiteNumber,
	"y": finiteNumber,
	"isPatrolPreference": func(v any) bool {
		_, ok := v.(bool)
		return ok
	},
	"offShift": func(v any) bool {
		_, ok := v.(bool)
		return ok
	},
	"externalAck": func(v any) bool {
		_, ok := v.(bool)
		return ok
	},
	"walkKmH": func(v any) bool {
		f, ok := numVal(v)
		if !ok {
			return false
		}
		return f == 0 || (f >= 2 && f <= 8)
	},
	"ratings": func(v any) bool {
		arr, ok := arrVal(v)
		if !ok || len(arr) < 1 || len(arr) > 6 {
			return false
		}
		for _, item := range arr {
			r, ok := objMap(item)
			if !ok {
				return false
			}
			types, ok := arrVal(r["aircraftTypes"])
			if !ok || len(types) > 20 {
				return false
			}
			for _, t := range types {
				s, ok := t.(string)
				if !ok || jsLen(s) > 40 {
					return false
				}
			}
			until, ok := strVal(r, "validUntil")
			if !ok || !reDate.MatchString(until) {
				return false
			}
		}
		return true
	},
	"dutyStandId": func(v any) bool {
		if v == nil {
			return true
		}
		s, ok := v.(string)
		return ok && jsLen(s) <= 40
	},
	"pathWaypoints": func(v any) bool {
		arr, ok := arrVal(v)
		return ok && len(arr) <= 500
	},
	"currentSegmentIndex": func(v any) bool {
		_, ok := isIntVal(v)
		return ok
	},
	"movementPaused": func(v any) bool {
		_, ok := v.(bool)
		return ok
	},
}

// normalizeCommandForNode is kept as the original helper signature; the WS
// pipeline uses normalizeCommandForActor with the client's device fingerprint.
func normalizeCommandForNode(cmd engine.Command, actor, role, workerID string, simSec float64) engine.Command {
	return normalizeCommandForActor(cmd, commandActor{Login: actor, Role: role, WorkerID: workerID}, simSec)
}

type commandActor struct {
	Login    string
	Role     string
	WorkerID string
	Dev      string
	DevName  string
	// External marks host.execute() (HTTP integration) callers. The Go
	// integration call builder relied on the extra CREATE_CALL cleanup below;
	// WS commands keep Node's exact spread behavior.
	External bool
}

func normalizeCommandForActor(cmd engine.Command, a commandActor, simSec float64) engine.Command {
	obj, ok := payloadObject(cmd.Payload)
	if !ok {
		return cmd
	}
	switch cmd.Type {
	case engine.CmdCancelCall:
		taskID := obj["taskId"]
		out := map[string]any{"type": string(cmd.Type), "taskId": taskID}
		if v, exists := obj["reason"]; exists {
			if s, ok := v.(string); ok && s != "" {
				out["reason"] = cleanReason(s, 120)
			}
		}
		if raw, err := json.Marshal(out); err == nil {
			cmd.Payload = raw
		}
	case engine.CmdEmergencyAck:
		out := map[string]any{"type": string(cmd.Type), "sheltered": obj["sheltered"] == true}
		if a.WorkerID != "" {
			out["workerId"] = a.WorkerID
		} else {
			out["workerId"] = nil
		}
		if raw, err := json.Marshal(out); err == nil {
			cmd.Payload = raw
		}
	case engine.CmdDeclareEmergency:
		out := map[string]any{"type": string(cmd.Type), "kind": obj["kind"], "zone": obj["zone"]}
		if s, ok := obj["reason"].(string); ok && strings.TrimSpace(s) != "" {
			out["reason"] = cleanReason(s, 200)
		}
		if raw, err := json.Marshal(out); err == nil {
			cmd.Payload = raw
		}
	case engine.CmdSetShiftOperator:
		if p, ok := objMap(obj["profile"]); ok {
			role := "DISPATCHER"
			if r, _ := strVal(p, "role"); r == "SHIFT_LEAD" {
				role = "SHIFT_LEAD"
			}
			prof := map[string]any{
				"fullName":  cleanText(p["fullName"], 100),
				"shortName": cleanText(p["shortName"], 50),
				"tabNo":     cleanText(p["tabNo"], 20),
				"role":      role,
			}
			if a.Dev != "" {
				prof["deviceId"] = a.Dev
			}
			out := map[string]any{"type": string(cmd.Type), "profile": prof}
			if raw, err := json.Marshal(out); err == nil {
				cmd.Payload = raw
			}
		}
	case engine.CmdApproveCrew:
		out := map[string]any{
			"type":      string(cmd.Type),
			"taskId":    obj["taskId"],
			"workerIds": obj["workerIds"],
			"edited":    obj["edited"] == true,
			"by":        a.Login,
		}
		if a.Dev != "" {
			out["device"] = a.Dev
		}
		if raw, err := json.Marshal(out); err == nil {
			cmd.Payload = raw
		}
	case engine.CmdCreateCall:
		task, hasTask := objMap(obj["task"])
		if !hasTask {
			return cmd
		}
		createdBy := map[string]any{"login": a.Login, "role": a.Role}
		if a.Dev != "" {
			createdBy["device"] = a.Dev
		}
		task["createdBy"] = createdBy
		if a.External {
			if _, ok := task["part"]; !ok {
				task["part"] = nil
			}
			if _, ok := task["tool"]; !ok {
				task["tool"] = nil
			}
			delete(task, "elapsedQueueSec")
			if _, ok := task["createdAtSimSec"]; !ok {
				task["createdAtSimSec"] = simSec
			}
		}
		// Node spreads {...cmd, task:{...}}: preserve top-level keys as sent.
		obj["task"] = task
		if raw, err := json.Marshal(obj); err == nil {
			cmd.Payload = raw
		}
	case engine.CmdSetPriority:
		out := map[string]any{"type": string(cmd.Type), "taskId": obj["taskId"], "priority": obj["priority"]}
		if isDeskRole(a.Role) {
			out["by"] = "DISPATCHER"
		} else {
			out["by"] = "ENGINEER"
		}
		if a.WorkerID != "" {
			out["workerId"] = a.WorkerID
		}
		if raw, err := json.Marshal(out); err == nil {
			cmd.Payload = raw
		}
	case engine.CmdMCCFinding:
		out := map[string]any{"type": string(cmd.Type), "taskId": obj["taskId"], "finding": obj["finding"]}
		if a.Role == RoleEngineer {
			if a.WorkerID != "" {
				out["workerId"] = a.WorkerID
			} else {
				out["workerId"] = nil
			}
		}
		if note := cleanText(obj["note"], 200); note != "" {
			out["note"] = note
		}
		if raw, err := json.Marshal(out); err == nil {
			cmd.Payload = raw
		}
	case engine.CmdFinishWork:
		out := map[string]any{"type": string(cmd.Type), "taskId": obj["taskId"]}
		if v, exists := obj["reference"]; exists && truthy(v) {
			out["reference"] = cleanText(v, 80)
		}
		if note := cleanText(obj["note"], 200); note != "" {
			out["note"] = note
		}
		if raw, err := json.Marshal(out); err == nil {
			cmd.Payload = raw
		}
	case engine.CmdMCCDecision:
		out := map[string]any{"type": string(cmd.Type), "taskId": obj["taskId"], "decision": obj["decision"], "by": a.Login}
		if melRef := cleanText(obj["melRef"], 40); melRef != "" {
			out["melRef"] = melRef
		}
		if comment := cleanText(obj["comment"], 200); comment != "" {
			out["comment"] = comment
		}
		if due, ok := isIntVal(obj["dueDays"]); ok {
			out["dueDays"] = due
		}
		if dec, _ := strVal(obj, "decision"); dec == "DEFER" {
			m, o := false, false
			if proc, ok := objMap(obj["procedures"]); ok {
				m = proc["m"] == true
				o = proc["o"] == true
			}
			out["procedures"] = map[string]any{"m": m, "o": o}
			out["placard"] = obj["placard"] == true
		}
		if raw, err := json.Marshal(out); err == nil {
			cmd.Payload = raw
		}
	}
	return cmd
}
