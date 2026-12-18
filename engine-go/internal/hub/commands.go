package hub

import (
	"encoding/json"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

// CommandErrors mirrors server/host.mjs COMMAND_ERROR_TEXT without duplicate
// keys. Note: not_awaiting_close is intentionally absent so callers receive
// the raw code as message, matching Node's fallback.
var CommandErrors = map[string]string{
	"bad_command":       "Команда не распознана сервером",
	"not_awaiting":      "Вызов уже не ждёт одобрения: бригаду назначили или его отменили",
	"not_in_work":       "Вызов сейчас не в работе: закрыть можно только начатые работы",
	"stale_fix":         "Точка устарела: старше 5 минут",
	"stale_gps":         "Точка устарела: старше 5 минут",
	"outlier_speed":     "Отброшен скачок координат GPS",
	"bad_position":      "Точка: нужны workerId и координаты x, y или lat, lon",
	"unknown_worker":    "Такого сотрудника нет в смене",
	"no_georeference":   "У этого полигона нет привязки к широте и долготе: передайте x, y",
	"outside_map":       "Точка вне карты аэродрома",
	"outlier_accuracy":  "Слишком низкая точность GPS (> 250 м)",
	"gps_jump":          "Отброшен скачок координат GPS",
	"forbidden":         "Недостаточно прав для этого действия",
	"not_accepted":      "Отказаться можно только от принятого вызова",
	"unknown_command":   "Сервер не знает такой команды",
	"shift_lead_only":   "Действие доступно только начальнику смены",
	"unknown_request":   "Заявка уже разобрана или её нет",
	"bad_task":          "В вызове не хватает данных или они неверны",
	"unknown_stand":     "Такой стоянки нет на аэродроме смены",
	"duplicate_task":    "Вызов с таким номером уже есть",
	"not_yours":         "Этот вызов назначен другому сотруднику",
	"not_pending":       "На этот вызов уже есть ответ",
	"unknown_task":      "Такого вызова нет или он уже завершён",
	"stand_closed":      "Стоянка временно закрыта: вызов на неё создать нельзя",
	"too_many_closures": "Слишком много действующих закрытий",
	"bad_emergency":     "ЧС: вид (воздушная опасность, пожар, предмет, гроза) и зона — весь аэродром, север, юг или круг 50–3000 м",
	"emergency_active":  "ЧС уже объявлена: сначала отбой",
	"no_emergency":      "Действующей ЧС нет",
	"not_in_roll":       "Вас нет в перекличке этой ЧС",
	"bad_priority":      "Инженер может объявить AOG по своему вызову или вернуть прежний приоритет",
	"bad_speed":         "Скорость — от 0 до 100",
	"bad_weather":       "Неизвестный вид погоды",
	"bad_shift":         "Состав смены: целые числа от 0 до 200",
	"bad_worker_update": "Это поле сотрудника менять нельзя: диспетчерской доступны ФИО, должность, телефон, категория, база, транспорт и положение",
	"bad_worker":        "Анкета сотрудника заполнена неверно: фамилия и имя буквами, категория B1, B2 или A, база, транспорт",
	"bad_phantom":       "Борт вне стоянки: точка внутри аэродрома, код PH-… и тип ВС",
	"bad_regulation":    "Параметры регламента: имя параметра и число, да/нет или вариант из списка",
	"bad_fault":         "Каталог: неверный id, глава ATA, категория, состав бригады, спецтехника или норматив работ",
	"bad_task_crew":     "Состав бригады вызова: категории B1, B2, A и целое число от 1 до 20",
	"not_inspecting":    "Осмотр по этому вызову не идёт: сообщить находку можно после прибытия к борту",
	"mcc_not_ready":     "Решать рано: осмотр ещё не закончен",
	"mcc_decided":       "По этому дефекту уже есть решение",
	"not_deferrable":    "Отложить нельзя: пункт MEL не допускает отсрочку или борт AOG",
	"mel_due_required":  "Категория MEL A: укажите срок устранения, 1–365 суток",
	"bad_mcc":           "Решение MCC: устранить, отложить по MEL, AOG или «не подтвердился»; пункт MEL до 40 знаков, комментарий до 200",
	"engine_error":      "Сервер не смог выполнить команду",
	"rate_limited":      "Слишком много действий подряд, повторите через секунду",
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
	engine.CmdCloseOnRoute:              true,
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
	engine.CmdGPSFix:                    true,
	engine.CmdGPSClear:                  true,
	engine.CmdSetLiveWorker:             true,
	engine.CmdVehicleGPSFix:             true,
	engine.CmdAircraftGPSFix:            true,
	engine.CmdSubmitRequest:             true,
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

func checkCommandPermission(c *Client, cmd engine.Command, st engine.State) string {
	role := c.Role()
	if role == "REPORTER" {
		if cmd.Type == engine.CmdSubmitRequest {
			return ""
		}
		return "forbidden"
	}
	if role == RoleEngineer {
		switch cmd.Type {
		case engine.CmdRespond, engine.CmdWithdraw, engine.CmdArrivedOnSite,
			engine.CmdFinishWork, engine.CmdEmergencyAck,
			engine.CmdGPSFix, engine.CmdGPSClear:
			return ""
		case engine.CmdMCCFinding:
			// Node #check() checks notification ownership before the inspecting
			// phase (server/host.mjs:1384): a finding is only yours after you
			// accepted this call.
			var p struct {
				TaskID string `json:"taskId"`
			}
			if json.Unmarshal(cmd.Payload, &p) != nil || p.TaskID == "" {
				return "bad_command"
			}
			workerID := c.WorkerID()
			for _, n := range st.Notifications {
				if n.TaskID == p.TaskID && n.WorkerID == workerID && n.Status == "ACCEPTED" {
					return ""
				}
			}
			return "not_yours"
		case engine.CmdSetPriority:
			var p struct {
				TaskID   string `json:"taskId"`
				Priority string `json:"priority"`
			}
			if json.Unmarshal(cmd.Payload, &p) != nil || p.TaskID == "" {
				return "bad_command"
			}
			var task *engine.OtoTask
			for i := range st.Tasks {
				if st.Tasks[i].ID == p.TaskID {
					task = &st.Tasks[i]
					break
				}
			}
			if task == nil || task.Status == "COMPLETED" {
				return "unknown_task"
			}
			wid := c.WorkerID()
			accepted := false
			for _, n := range st.Notifications {
				if n.TaskID == task.ID && n.WorkerID == wid && n.Status == "ACCEPTED" {
					accepted = true
					break
				}
			}
			if !accepted {
				for _, m := range task.Crew {
					if m.WorkerID == wid {
						return "not_accepted"
					}
				}
				return "not_yours"
			}
			if task.Priority != "AOG" && p.Priority != "AOG" {
				return "bad_priority"
			}
			return ""
		default:
			return "forbidden"
		}
	}
	if leadOnlyCommands[cmd.Type] {
		if role != RoleShiftLead {
			return "shift_lead_only"
		}
		return ""
	}
	if !deskCommands[cmd.Type] {
		return "unknown_command"
	}
	return ""
}
