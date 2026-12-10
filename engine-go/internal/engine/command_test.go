package engine_test

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
)

func TestAll54CommandTypesHandled(t *testing.T) {
	golden := loadGolden(t)
	eng, err := engine.Restore(golden.Snapshot)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}

	allTypes := []engine.CommandType{
		engine.CmdSetShiftOperator, engine.CmdCreateCall, engine.CmdGPSFix, engine.CmdGPSClear,
		engine.CmdSetLiveWorker, engine.CmdAddFaultType, engine.CmdSubmitRequest, engine.CmdRejectRequest,
		engine.CmdCancelCall, engine.CmdPromoteAOG, engine.CmdSetPriority, engine.CmdRespond,
		engine.CmdWithdraw, engine.CmdUnassign, engine.CmdManualAssign, engine.CmdApproveCrew,
		engine.CmdCascadeDecision, engine.CmdUpdateWorker, engine.CmdMoveWorker,
		engine.CmdToggleWorkerMovementPause, engine.CmdAdjustTaskTimer, engine.CmdVehicleGPSFix,
		engine.CmdAircraftGPSFix, engine.CmdConfigureShift, engine.CmdSetVehiclePark,
		engine.CmdAddWorker, engine.CmdRemoveWorker, engine.CmdPlacePhantom, engine.CmdRemovePhantom,
		engine.CmdSetRegulation, engine.CmdSetFaultCatalog, engine.CmdAddFault, engine.CmdRemoveFault,
		engine.CmdResetFaultCatalog, engine.CmdArrivedOnSite, engine.CmdFinishWork,
		engine.CmdApproveCompletion, engine.CmdRejectCompletion, engine.CmdSetPartsStock,
		engine.CmdSetTaskRequiredCrew, engine.CmdRunScenario, engine.CmdSetWeather,
		engine.CmdAddClosure, engine.CmdClearClosure, engine.CmdCloseOnRoute,
		engine.CmdDeclareEmergency, engine.CmdClearEmergency, engine.CmdEmergencyAck,
		engine.CmdMCCFinding, engine.CmdMCCDecision, engine.CmdSetSpeed, engine.CmdSetPaused,
		engine.CmdSetManualAck, engine.CmdSetAirfield,
	}
	if len(allTypes) != 54 {
		t.Fatalf("got %d command types, want 54", len(allTypes))
	}
	for _, ct := range allTypes {
		err := eng.Dispatch(engine.Command{Type: ct, Payload: []byte(`{}`)})
		if err != nil && err.Error() == "unknown_command" {
			t.Fatalf("command %s returned unknown_command", ct)
		}
	}
	if err := eng.Dispatch(engine.Command{Type: "DOES_NOT_EXIST", Payload: []byte(`{}`)}); err == nil || err.Error() != "unknown_command" {
		t.Fatalf("unknown command returned %v, want unknown_command", err)
	}
}

func TestDispatchCallLifecycleAndCompletion(t *testing.T) {
	golden := loadGolden(t)
	eng, err := engine.Restore(golden.Snapshot)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdCreateCall,
		Payload: []byte(`{"task":{"id":"T-LIFE-1","standId":"MS-01","aircraftType":"Airbus A320","categoryCode":"B1","priority":"URGENT"}}`),
	}); err != nil {
		t.Fatalf("CREATE_CALL: %v", err)
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdApproveCrew,
		Payload: []byte(`{"taskId":"T-LIFE-1","workerIds":["w-b1-01"],"by":"disp"}`),
	}); err != nil {
		t.Fatalf("APPROVE_CREW: %v", err)
	}

	st := eng.State()
	var ntfID string
	for _, n := range st.Notifications {
		if n.TaskID == "T-LIFE-1" {
			ntfID = n.ID
			break
		}
	}
	if ntfID == "" {
		t.Fatal("expected CrewNotification after APPROVE_CREW")
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdRespond,
		Payload: []byte(`{"notificationId":"` + ntfID + `","accept":true}`),
	}); err != nil {
		t.Fatalf("RESPOND: %v", err)
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdArrivedOnSite,
		Payload: []byte(`{"taskId":"T-LIFE-1","workerId":"w-b1-01"}`),
	}); err != nil {
		t.Fatalf("ARRIVED_ON_SITE: %v", err)
	}
	eng.Advance(0.2)
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdFinishWork,
		Payload: []byte(`{"taskId":"T-LIFE-1"}`),
	}); err != nil {
		t.Fatalf("FINISH_WORK: %v", err)
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdRejectCompletion,
		Payload: []byte(`{"taskId":"T-LIFE-1","reason":"Доработать","extraWorkSec":30}`),
	}); err != nil {
		t.Fatalf("REJECT_COMPLETION: %v", err)
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdApproveCompletion,
		Payload: []byte(`{"taskId":"T-LIFE-1"}`),
	}); err == nil || err.Error() != "not_awaiting_close" {
		t.Fatalf("APPROVE_COMPLETION while WORKING: got %v, want not_awaiting_close", err)
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdFinishWork,
		Payload: []byte(`{"taskId":"T-LIFE-1"}`),
	}); err != nil {
		t.Fatalf("FINISH_WORK 2: %v", err)
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdApproveCompletion,
		Payload: []byte(`{"taskId":"T-LIFE-1","by":"lead"}`),
	}); err != nil {
		t.Fatalf("APPROVE_COMPLETION: %v", err)
	}
}

func TestDispatchGPSMCCPhantomEmergencyAndScenarios(t *testing.T) {
	golden := loadGolden(t)
	eng, err := engine.Restore(golden.Snapshot)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	now := time.Unix(1_700_000_000, 0)
	_ = eng.SetOptions(engine.Options{Now: func() time.Time { return now }})

	// GPS outlier_accuracy (> 250 m)
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdGPSFix,
		Payload: []byte(`{"workerId":"w-b1-01","x":50,"y":50,"accuracyM":251}`),
	}); err == nil || err.Error() != "outlier_accuracy" {
		t.Fatalf("expected outlier_accuracy, got %v", err)
	}
	// Valid GPS fix, then stale fix (>30s), then jump (>60 m/s)
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdGPSFix,
		Payload: []byte(`{"workerId":"w-b1-01","x":50,"y":50,"accuracyM":10}`),
	}); err != nil {
		t.Fatalf("valid GPS_FIX: %v", err)
	}
	now = now.Add(1 * time.Second)
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdGPSFix,
		Payload: []byte(`{"workerId":"w-b1-01","x":80,"y":80,"accuracyM":10}`),
	}); err == nil || err.Error() != "outlier_speed" {
		t.Fatalf("expected outlier_speed, got %v", err)
	}
	// Signal loss holds worker stationary
	now = now.Add(35 * time.Second)
	eng.Advance(0.2)
	for _, w := range eng.State().Workers {
		if w.ID == "w-b1-01" && w.Status != "FREE_STATIONARY" {
			t.Fatalf("expected FREE_STATIONARY on GPS loss, got %s", w.Status)
		}
	}

	// Phantom, closure, emergency, scenarios
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdPlacePhantom,
		Payload: []byte(`{"id":"PH-1","x":45,"y":45,"aircraftType":"Superjet 100"}`),
	}); err != nil {
		t.Fatalf("PLACE_PHANTOM: %v", err)
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdRemovePhantom,
		Payload: []byte(`{"id":"PH-1"}`),
	}); err != nil {
		t.Fatalf("REMOVE_PHANTOM: %v", err)
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdRunScenario,
		Payload: []byte(`{"scenarioId":"airRaid"}`),
	}); err != nil {
		t.Fatalf("RUN_SCENARIO airRaid: %v", err)
	}
	if eng.State().Emergency == nil {
		t.Fatal("expected active emergency after airRaid")
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdEmergencyAck,
		Payload: []byte(`{"workerId":"w-b1-01","sheltered":true}`),
	}); err != nil {
		t.Fatalf("EMERGENCY_ACK: %v", err)
	}
	if err := eng.Dispatch(engine.Command{Type: engine.CmdClearEmergency, Payload: []byte(`{}`)}); err != nil {
		t.Fatalf("CLEAR_EMERGENCY: %v", err)
	}

	// MCC DEFER -> DeferredDefect
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdCreateCall,
		Payload: []byte(`{"task":{"id":"T-MEL-1","standId":"MS-01","aircraftType":"Airbus A320","categoryCode":"B1","priority":"ROUTINE","mel":"C","ata":"32"},"auto":true}`),
	}); err != nil {
		t.Fatalf("create MEL task: %v", err)
	}
	_ = eng.Dispatch(engine.Command{Type: engine.CmdManualAssign, Payload: []byte(`{"taskId":"T-MEL-1","workerId":"w-b1-02"}`)})
	for _, n := range eng.State().Notifications {
		if n.TaskID == "T-MEL-1" {
			_ = eng.Dispatch(engine.Command{Type: engine.CmdRespond, Payload: []byte(`{"notificationId":"` + n.ID + `","accept":true}`)})
		}
	}
	_ = eng.Dispatch(engine.Command{Type: engine.CmdArrivedOnSite, Payload: []byte(`{"taskId":"T-MEL-1","workerId":"w-b1-02"}`)})
	eng.Advance(1.0)
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdMCCFinding,
		Payload: []byte(`{"taskId":"T-MEL-1","finding":"CONFIRMED","workerId":"w-b1-02"}`),
	}); err != nil {
		t.Fatalf("MCC_FINDING: %v", err)
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdMCCDecision,
		Payload: []byte(`{"taskId":"T-MEL-1","decision":"DEFER","by":"chief","placard":true}`),
	}); err != nil {
		t.Fatalf("MCC_DECISION DEFER: %v", err)
	}
	if len(eng.State().DeferredDefects) != 1 || eng.State().DeferredDefects[0].Mel != "C" {
		t.Fatalf("expected 1 MEL C deferred defect, got %+v", eng.State().DeferredDefects)
	}
}

func TestGPSPhoneFixKeepsTenMeterFloor(t *testing.T) {
	golden := loadGolden(t)
	eng, err := engine.Restore(golden.Snapshot)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	workers := eng.State().Workers
	if len(workers) == 0 {
		t.Fatal("no workers in golden snapshot")
	}
	workerID := workers[0].ID
	now := time.Now().UnixMilli()
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdGPSFix,
		Payload: []byte(fmt.Sprintf(`{"workerId":%q,"x":50,"y":50,"accuracyM":10,"atMs":%d}`, workerID, now)),
	}); err != nil {
		t.Fatalf("first phone fix: %v", err)
	}
	// 8 m in 100 ms is 80 m/s, but the phone/WebSocket engine path keeps the
	// 10 m floor and must accept this jitter. The API layer rejects it.
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdGPSFix,
		Payload: []byte(fmt.Sprintf(`{"workerId":%q,"x":50.2,"y":50,"accuracyM":10,"atMs":%d}`, workerID, now+100)),
	}); err != nil {
		t.Fatalf("phone jitter must be accepted by the engine: %v", err)
	}
}

func TestClosureIDsUseNodeFormat(t *testing.T) {
	golden := loadGolden(t)
	eng, err := engine.Restore(golden.Snapshot)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdAddClosure,
		Payload: []byte(`{"kind":"ROAD","targets":["EDGE-CL-1"],"label":"x","reason":"y"}`),
	}); err != nil {
		t.Fatalf("ADD_CLOSURE: %v", err)
	}
	closures := eng.State().Closures
	if len(closures) != 1 || closures[0].ID != "CL-1" {
		t.Fatalf("ADD_CLOSURE id = %+v", closures)
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdCreateCall,
		Payload: []byte(`{"task":{"id":"T-CL-ROUTE","standId":"MS-01","aircraftType":"Airbus A320","categoryCode":"B1","priority":"URGENT"}}`),
	}); err != nil {
		t.Fatalf("CREATE_CALL: %v", err)
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdCloseOnRoute,
		Payload: []byte(`{"taskId":"T-CL-ROUTE"}`),
	}); err != nil {
		t.Fatalf("CLOSE_ON_ROUTE: %v", err)
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdRunScenario,
		Payload: []byte(`{"scenarioId":"closure"}`),
	}); err != nil {
		t.Fatalf("RUN_SCENARIO closure: %v", err)
	}
	for _, closure := range eng.State().Closures {
		if !strings.HasPrefix(closure.ID, "CL-") || strings.Contains(closure.ID, "000") {
			t.Fatalf("closure id %q is not CL-<seq>", closure.ID)
		}
	}
}

func TestRestoreInitializesClosureSequence(t *testing.T) {
	raw := []byte(`{"v":1,"state":{"closures":[
		{"id":"CL-1","kind":"ROAD","targets":["A"],"label":"a","reason":"r","fromSimSec":0},
		{"id":"CL-2","kind":"ROAD","targets":["B"],"label":"b","reason":"r","fromSimSec":0},
		{"id":"CL-3","kind":"ROAD","targets":["C"],"label":"c","reason":"r","fromSimSec":0}
	]}}`)
	eng, err := engine.Restore(raw)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdAddClosure,
		Payload: []byte(`{"kind":"ROAD","targets":["NEW"],"label":"new","reason":"test"}`),
	}); err != nil {
		t.Fatalf("ADD_CLOSURE: %v", err)
	}
	closures := eng.State().Closures
	if len(closures) != 4 || closures[3].ID != "CL-4" {
		t.Fatalf("restored closure sequence = %+v", closures)
	}
}

func TestCommandRejectsUnboundedInput(t *testing.T) {
	golden := loadGolden(t)
	eng, err := engine.Restore(golden.Snapshot)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	var taskID string
	for _, task := range eng.State().Tasks {
		if task.Status != "COMPLETED" {
			taskID = task.ID
			break
		}
	}
	if taskID == "" {
		t.Skip("в эталонном снимке нет открытого вызова")
	}
	// Огромный count раньше материализовался в слоты и вешал движок под write-lock
	if err := eng.Dispatch(engine.Command{
		Type:    engine.CmdSetTaskRequiredCrew,
		Payload: []byte(`{"taskId":"` + taskID + `","requiredCrew":[{"categoryCode":"B1","count":1000000000}]}`),
	}); err == nil || err.Error() != "bad_task_crew" {
		t.Fatalf("huge crew count: expected bad_task_crew, got %v", err)
	}
}
