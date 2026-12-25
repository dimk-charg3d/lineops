package engine_test

import (
	"encoding/json"
	"math"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/pkg/core"
)

func mustRestore(t *testing.T, snap engine.Snapshot) *engine.Engine {
	t.Helper()
	snap.V = 1
	raw, err := json.Marshal(snap)
	if err != nil {
		t.Fatalf("marshal snapshot: %v", err)
	}
	eng, err := engine.Restore(raw)
	if err != nil {
		t.Fatalf("Restore: %v", err)
	}
	return eng
}

func mustDispatch(t *testing.T, eng *engine.Engine, raw string) error {
	t.Helper()
	cmd, err := engine.DecodeCommand([]byte(raw))
	if err != nil {
		t.Fatalf("DecodeCommand(%s): %v", raw, err)
	}
	return eng.Dispatch(cmd)
}

func TestDecisionBoardRecomputesAfterMutation(t *testing.T) {
	eng := mustRestore(t, engine.Snapshot{State: engine.State{
		AirfieldMode: "SVO",
		SimClockSec:  10,
		Workers: []engine.Worker{
			{ID: "W-1", Name: "Иванов А. В.", CategoryCode: "B1", Status: "FREE_STATIONARY", BaseID: "PTO_1", X: 38.53, Y: 25.75, Vehicle: "WALK"},
		},
		Tasks: []engine.OtoTask{},
	}})
	st := eng.State()
	if st.DecisionBoard == nil || len(st.DecisionBoard.Rows) != 0 {
		t.Fatalf("expected empty live board, got %+v", st.DecisionBoard)
	}
	if err := mustDispatch(t, eng, `{"type":"CREATE_CALL","auto":true,"task":{"id":"T-BOARD","standId":"STAND_1A","standLabel":"Стоянка 1A","aircraftType":"Airbus A320-200","categoryCode":"B1","priority":"URGENT"}}`); err != nil {
		t.Fatalf("CREATE_CALL: %v", err)
	}
	st = eng.State()
	if st.DecisionBoard == nil || len(st.DecisionBoard.Rows) != 1 {
		t.Fatalf("board was not recomputed: %+v", st.DecisionBoard)
	}
	row := st.DecisionBoard.Rows[0]
	if row.TaskID != "T-BOARD" || row.Rank != 1 || row.Backup == nil || row.Backup.Kind != "FREE" {
		t.Fatalf("unexpected board row: %+v", row)
	}
}

func TestTransitProgressPctUpdatedEachTick(t *testing.T) {
	eng := mustRestore(t, engine.Snapshot{State: engine.State{
		AirfieldMode: "SVO",
		SimSpeed:     5,
		Regulation:   engine.Regulation{DispatchMode: "AUTO", Algorithm: "GLOBAL", SlaMinutes: 15, WalkKmH: 5, VehicleKmH: 20, Mcc: false},
		Workers: []engine.Worker{
			{ID: "W-1", Name: "Иванов А. В.", CategoryCode: "B1", Status: "FREE_STATIONARY", BaseID: "PTO_1", X: 10, Y: 68.37, Vehicle: "WALK"},
		},
		Tasks: []engine.OtoTask{},
	}})
	if err := mustDispatch(t, eng, `{"type":"CREATE_CALL","auto":true,"task":{"id":"T-PROG","standId":"STAND_31","standLabel":"Стоянка 31","aircraftType":"Airbus A320-200","categoryCode":"B1","priority":"URGENT"}}`); err != nil {
		t.Fatalf("CREATE_CALL: %v", err)
	}
	st := eng.State()
	task := taskByID(t, st, "T-PROG")
	if task.Status != "DISPATCHED" {
		t.Fatalf("status = %s, want DISPATCHED", task.Status)
	}
	eng.Advance(4.0)
	st = eng.State()
	task = taskByID(t, st, "T-PROG")
	if task.Status == "DISPATCHED" {
		if task.TransitProgressPct == nil || *task.TransitProgressPct <= 0 {
			t.Fatalf("transitProgressPct = %v, want > 0 while in transit", task.TransitProgressPct)
		}
		// Board eta uses the live progress field.
		if st.DecisionBoard != nil && len(st.DecisionBoard.Rows) > 0 {
			row := st.DecisionBoard.Rows[0]
			if row.EtaMin == nil || *row.EtaMin >= task.MaxEtaMinutes {
				t.Fatalf("board etaMin = %v, maxEta = %v", row.EtaMin, task.MaxEtaMinutes)
			}
		}
	}
}

func TestMccDecisionRules(t *testing.T) {
	baseTask := func(id, mel, priority, phase, decision string) engine.OtoTask {
		task := engine.OtoTask{
			ID: id, StandID: "STAND_1A", StandLabel: "Стоянка 1A", AircraftType: "Airbus A320-200",
			CategoryCode: "B1", Priority: priority, Mel: mel, Status: "WORKING", ATA: "32",
			Mcc: &engine.MccReview{Phase: phase, InspectSec: 8, Decision: decision},
		}
		return task
	}
	eng := mustRestore(t, engine.Snapshot{State: engine.State{
		AirfieldMode: "SVO", SimClockSec: 100,
		Tasks: []engine.OtoTask{
			baseTask("T-INSPECT", "C", "URGENT", "INSPECTING", ""),
			baseTask("T-AOG-DEFER", "C", "AOG", "PENDING", ""),
			baseTask("T-MEL-A", "A", "URGENT", "PENDING", ""),
			baseTask("T-DECIDED-RECT", "C", "URGENT", "DECIDED", "RECTIFY"),
			baseTask("T-DECIDED-AOG", "C", "AOG", "DECIDED", "AOG"),
			baseTask("T-DECIDED-NOFAULT", "C", "URGENT", "DECIDED", "NO_FAULT"),
		},
	}})
	if err := mustDispatch(t, eng, `{"type":"MCC_DECISION","taskId":"T-INSPECT","decision":"RECTIFY"}`); err == nil || err.Error() != "mcc_not_ready" {
		t.Fatalf("INSPECTING decision = %v, want mcc_not_ready", err)
	}
	if err := mustDispatch(t, eng, `{"type":"MCC_DECISION","taskId":"T-AOG-DEFER","decision":"DEFER"}`); err == nil || err.Error() != "not_deferrable" {
		t.Fatalf("AOG DEFER = %v, want not_deferrable", err)
	}
	if err := mustDispatch(t, eng, `{"type":"MCC_DECISION","taskId":"T-MEL-A","decision":"DEFER"}`); err == nil || err.Error() != "mel_due_required" {
		t.Fatalf("MEL A without dueDays = %v, want mel_due_required", err)
	}
	if err := mustDispatch(t, eng, `{"type":"MCC_DECISION","taskId":"T-DECIDED-RECT","decision":"RECTIFY"}`); err == nil || err.Error() != "mcc_decided" {
		t.Fatalf("DECIDED RECTIFY->RECTIFY = %v, want mcc_decided", err)
	}
	if err := mustDispatch(t, eng, `{"type":"MCC_DECISION","taskId":"T-DECIDED-RECT","decision":"DEFER","by":"chief"}`); err != nil {
		t.Fatalf("DECIDED RECTIFY->DEFER: %v", err)
	}
	if err := mustDispatch(t, eng, `{"type":"MCC_DECISION","taskId":"T-DECIDED-AOG","decision":"RECTIFY"}`); err == nil || err.Error() != "mcc_decided" {
		t.Fatalf("DECIDED AOG->RECTIFY = %v, want mcc_decided", err)
	}
	if err := mustDispatch(t, eng, `{"type":"MCC_DECISION","taskId":"T-DECIDED-AOG","decision":"NO_FAULT"}`); err != nil {
		t.Fatalf("DECIDED AOG->NO_FAULT: %v", err)
	}
	// MEL A with dueDays succeeds and records the deadline.
	before := time.Now().UnixMilli()
	now := time.UnixMilli(before)
	_ = eng.SetOptions(engine.Options{Now: func() time.Time { return now }})
	if err := mustDispatch(t, eng, `{"type":"MCC_DECISION","taskId":"T-MEL-A","decision":"DEFER","dueDays":2}`); err != nil {
		t.Fatalf("MEL A DEFER dueDays=2: %v", err)
	}
	st := eng.State()
	var dd *engine.DeferredDefect
	for i := range st.DeferredDefects {
		if st.DeferredDefects[i].TaskID == "T-MEL-A" {
			dd = &st.DeferredDefects[i]
		}
	}
	if dd == nil {
		t.Fatalf("deferred defects = %+v", st.DeferredDefects)
	}
	if dd.Mel != "A" || dd.MelRef != "ATA 32" {
		t.Fatalf("deferred record = %+v", dd)
	}
	if delta := dd.DueAtMs - before; delta < 2*24*3600*1000-1000 || delta > 2*24*3600*1000+1000 {
		t.Fatalf("dueAtMs delta = %d, want ~2 days", delta)
	}
	// DEFER after DECIDED NO_FAULT is rejected.
	if err := mustDispatch(t, eng, `{"type":"MCC_DECISION","taskId":"T-DECIDED-NOFAULT","decision":"NO_FAULT"}`); err == nil || err.Error() != "mcc_decided" {
		t.Fatalf("NO_FAULT decided again = %v, want mcc_decided", err)
	}
}

func TestMccFindingTimeoutUsesRealSeconds(t *testing.T) {
	eng := mustRestore(t, engine.Snapshot{State: engine.State{
		AirfieldMode: "SVO", SimSpeed: 10,
		Regulation: engine.Regulation{DispatchMode: "AUTO", Mcc: true, MccInspectPct: 20, MccDecisionSec: 90, MccDeferPartMin: 30},
		Workers: []engine.Worker{
			{ID: "W-1", Name: "Иванов", CategoryCode: "B1", Status: "WORKING_ON_SITE", BaseID: "PTO_1", X: 15, Y: 62, Vehicle: "WALK", ExternalAck: boolPtr(true)},
		},
		Tasks: []engine.OtoTask{{
			ID: "T-FIND", StandID: "STAND_1A", StandLabel: "Стоянка 1A", AircraftType: "Airbus A320-200",
			CategoryCode: "B1", Priority: "URGENT", Status: "WORKING", TargetWorkSec: 100,
			Crew: []engine.TaskCrewMember{{WorkerID: "W-1", WorkerName: "Иванов", CategoryCode: "B1"}},
			Mcc:  &engine.MccReview{Phase: "INSPECTING", InspectSec: 1},
		}},
	}})
	_ = eng.SetOptions(engine.Options{Now: func() time.Time { return time.Unix(0, 0) }})
	eng.Advance(0.5) // 5 sim sec, enough for inspection; phase FINDING
	st := eng.State()
	if got := taskByID(t, st, "T-FIND").Mcc; got == nil || got.Phase != "FINDING" {
		t.Fatalf("after inspection phase = %+v, want FINDING", got)
	}
	eng.Advance(6) // 6 real seconds -> waitSec=6, not 60
	if got := taskByID(t, eng.State(), "T-FIND").Mcc; got == nil || got.Phase != "FINDING" {
		t.Fatalf("timeout too early: %+v", got)
	}
	eng.Advance(30)
	eng.Advance(30)
	if got := taskByID(t, eng.State(), "T-FIND").Mcc; got == nil || got.Finding != "CONFIRMED" || got.FindingBy != "timeout" || got.Phase == "FINDING" {
		t.Fatalf("after 61 real sec = %+v, want CONFIRMED by timeout", got)
	}
}

func boolPtr(b bool) *bool { return &b }

func TestAdjustTaskTimerDefaultAndFinish(t *testing.T) {
	eng := mustRestore(t, engine.Snapshot{State: engine.State{
		AirfieldMode: "SVO",
		Regulation:   engine.Regulation{DispatchMode: "SEMI", RequireCloseApproval: true, Algorithm: "GLOBAL"},
		Tasks: []engine.OtoTask{{
			ID: "T-TIMER", StandID: "STAND_1A", StandLabel: "Стоянка 1A", AircraftType: "Airbus A320-200",
			CategoryCode: "B1", Priority: "URGENT", Status: "WORKING", TargetWorkSec: 0,
		}},
	}})
	if err := mustDispatch(t, eng, `{"type":"ADJUST_TASK_TIMER","taskId":"T-TIMER","setRemainingSec":40}`); err != nil {
		t.Fatalf("ADJUST_TASK_TIMER: %v", err)
	}
	task := taskByID(t, eng.State(), "T-TIMER")
	if task.ElapsedWorkSec != 80 {
		t.Fatalf("elapsed = %v, want 80 (default target 120 minus 40)", task.ElapsedWorkSec)
	}
	if err := mustDispatch(t, eng, `{"type":"ADJUST_TASK_TIMER","taskId":"T-TIMER","setRemainingSec":0}`); err != nil {
		t.Fatalf("ADJUST_TASK_TIMER 0: %v", err)
	}
	task = taskByID(t, eng.State(), "T-TIMER")
	if task.Status != "AWAITING_CLOSE" {
		t.Fatalf("status = %s, want AWAITING_CLOSE", task.Status)
	}
	if task.ElapsedWorkSec != 40 {
		t.Fatalf("finishWork elapsed = %v, want 40 (targetWorkSec||40)", task.ElapsedWorkSec)
	}
}

func TestSetVehicleParkPreservesOccupiedVehicles(t *testing.T) {
	eng := mustRestore(t, engine.Snapshot{State: engine.State{
		AirfieldMode: "SVO",
		VehiclePool: []engine.VehicleParking{
			{ID: "PARKING_1", Label: "Автопарк-1", Available: 6, Capacity: 10,
				Kinds: map[string]float64{"LIFT": 1}, KindsCapacity: map[string]float64{"LIFT": 2}},
			{ID: "PARKING_2", Label: "Автопарк-2", Available: 10, Capacity: 10,
				Kinds: map[string]float64{"GPU": 1}, KindsCapacity: map[string]float64{"GPU": 1}},
		},
	}})
	if err := mustDispatch(t, eng, `{"type":"SET_VEHICLE_PARK","parkings":[{"id":"PARKING_1","capacity":2,"kinds":{"LIFT":3}}]}`); err != nil {
		t.Fatalf("SET_VEHICLE_PARK: %v", err)
	}
	st := eng.State()
	p := st.VehiclePool[0]
	if p.Capacity != 4 || p.Available != 0 {
		t.Fatalf("parking1 cap/avail = %v/%v, want 4/0 (4 occupied)", p.Capacity, p.Available)
	}
	if p.KindsCapacity["LIFT"] != 3 || p.Kinds["LIFT"] != 2 {
		t.Fatalf("LIFT kinds/capacity = %v/%v, want 2/3 (1 used)", p.Kinds["LIFT"], p.KindsCapacity["LIFT"])
	}
	if st.VehiclePool[1].Capacity != 10 || st.VehiclePool[1].Kinds["GPU"] != 1 {
		t.Fatalf("unlisted parking changed: %+v", st.VehiclePool[1])
	}
}

func TestMoveWorkerClampsAndChecksMovable(t *testing.T) {
	eng := mustRestore(t, engine.Snapshot{State: engine.State{
		AirfieldMode: "SVO",
		Workers: []engine.Worker{
			{ID: "W-FREE", Name: "Свободный", CategoryCode: "B1", Status: "FREE_STATIONARY", BaseID: "PTO_1", X: 38.53, Y: 25.75, Vehicle: "WALK"},
			{ID: "W-BUSY", Name: "Занятый", CategoryCode: "B1", Status: "IN_TRANSIT", BaseID: "PTO_1", X: 20, Y: 20, Vehicle: "WALK", CurrentTaskID: "T-1"},
			{ID: "W-BORROWED", Name: "С машиной", CategoryCode: "B1", Status: "RETURNING_TO_BASE", BaseID: "PTO_1", X: 20, Y: 20, Vehicle: "WALK", BorrowedVehicleFrom: "PARKING_1"},
		},
	}})
	if err := mustDispatch(t, eng, `{"type":"MOVE_WORKER","workerId":"W-FREE","x":150,"y":-5}`); err != nil {
		t.Fatalf("MOVE_WORKER: %v", err)
	}
	st := eng.State()
	var free, busy, borrowed engine.Worker
	for _, w := range st.Workers {
		switch w.ID {
		case "W-FREE":
			free = w
		case "W-BUSY":
			busy = w
		case "W-BORROWED":
			borrowed = w
		}
	}
	if free.X != 100 || free.Y != 0 || free.Status != "FREE_PATROLLING" || free.HomingToBase == nil || !*free.HomingToBase || free.PathWaypoints == nil || len(free.PathWaypoints) < 2 {
		t.Fatalf("moved worker = %+v", free)
	}
	if free.PathWaypoints[0].X != 100 || free.PathWaypoints[0].Y != 0 || free.CurrentSegmentIndex == nil || *free.CurrentSegmentIndex != 0 {
		t.Fatalf("moved path start = %+v idx=%v", free.PathWaypoints[0], free.CurrentSegmentIndex)
	}
	if busy.X != 20 || busy.Y != 20 {
		t.Fatalf("busy worker moved: %+v", busy)
	}
	if borrowed.X != 20 || borrowed.Y != 20 {
		t.Fatalf("borrowed-vehicle worker moved: %+v", borrowed)
	}
}

func TestSetRegulationNormalizesAndWeatherHasNoAutoSideEffects(t *testing.T) {
	eng := mustRestore(t, engine.Snapshot{State: engine.State{
		AirfieldMode: "SVO",
		Regulation:   engine.Regulation{DispatchMode: "SEMI", Algorithm: "GLOBAL", SlaMinutes: 15, AutoAckMinSec: 4, AutoAckMaxSec: 12, WalkKmH: 5, VehicleKmH: 20, Mcc: true, MccDecisionSec: 90, MccInspectPct: 20, MccDeferPartMin: 30},
		Tasks: []engine.OtoTask{
			{ID: "T-AWAIT", StandID: "STAND_1A", StandLabel: "Стоянка 1A", CategoryCode: "B1", Priority: "URGENT", Status: "QUEUED", AwaitingApproval: boolPtr(true)},
			{ID: "T-CLOSE", StandID: "STAND_1A", StandLabel: "Стоянка 1A", CategoryCode: "B1", Priority: "URGENT", Status: "AWAITING_CLOSE"},
		},
	}})
	if err := mustDispatch(t, eng, `{"type":"SET_REGULATION","regulation":{"slaMinutes":1,"repairSpeedup":500,"reassignGainMin":2.74,"autoAckMinSec":30,"autoAckMaxSec":10,"walkKmH":5.4,"vehicleKmH":30,"cascade":"да","hack":1}}`); err != nil {
		t.Fatalf("SET_REGULATION: %v", err)
	}
	reg := eng.State().Regulation
	if reg.SlaMinutes != 5 || reg.RepairSpeedup != 20 || reg.ReassignGainMin != 2.5 || reg.AutoAckMinSec != 30 || reg.AutoAckMaxSec != 30 || !reg.Cascade {
		t.Fatalf("normalized regulation = %+v", reg)
	}
	ws := eng.State().WeatherSpeeds
	if ws.PedestrianKmH != 5.4 || ws.VehicleKmH != 30 || ws.TunnelVehicleKmH != 60 {
		t.Fatalf("weather speeds after regulation = %+v", ws)
	}
	if err := mustDispatch(t, eng, `{"type":"SET_WEATHER","mode":"ICE"}`); err != nil {
		t.Fatalf("SET_WEATHER: %v", err)
	}
	st := eng.State()
	if st.WeatherSpeeds.PedestrianKmH != 3.6 || st.WeatherSpeeds.VehicleKmH != 15 || st.WeatherSpeeds.TunnelVehicleKmH != 30 {
		t.Fatalf("ICE weather speeds = %+v, want 3.6/15/30", st.WeatherSpeeds)
	}
	if taskByID(t, st, "T-AWAIT").AwaitingApproval == nil || !*taskByID(t, st, "T-AWAIT").AwaitingApproval {
		t.Fatalf("SET_WEATHER cleared awaitingApproval; must not")
	}
	if taskByID(t, st, "T-CLOSE").Status != "AWAITING_CLOSE" {
		t.Fatalf("SET_WEATHER closed AWAITING_CLOSE task; must not")
	}
	// Switching regulation to AUTO clears approval and approves awaiting close with by=автомат.
	if err := mustDispatch(t, eng, `{"type":"SET_REGULATION","regulation":{"dispatchMode":"AUTO"}}`); err != nil {
		t.Fatalf("SET_REGULATION AUTO: %v", err)
	}
	st = eng.State()
	if a := taskByID(t, st, "T-AWAIT"); a.AwaitingApproval != nil && *a.AwaitingApproval {
		t.Fatalf("AUTO did not clear awaitingApproval")
	}
	closed := taskByID(t, st, "T-CLOSE")
	if closed.Status != "COMPLETED" || closed.CloseApproval == nil || closed.CloseApproval.By != "автомат" {
		t.Fatalf("AUTO awaiting close = %+v", closed)
	}
}

func TestConfigureShiftRebuildsAndResetsOpenTasks(t *testing.T) {
	eng := mustRestore(t, engine.Snapshot{State: engine.State{
		AirfieldMode: "SVO", SimClockSec: 300,
		ShiftCounts: engine.ShiftCounts{B1: 2, B2: 1, CatA: 1, Vehicles: 4},
		Workers: []engine.Worker{
			{ID: "w-b1-01", Name: "Иванов А. В.", CategoryCode: "B1", Status: "IN_TRANSIT", BaseID: "PTO_1", X: 38.53, Y: 25.75, Vehicle: "WALK"},
		},
		Tasks: []engine.OtoTask{
			{ID: "T-DONE", StandID: "STAND_1A", StandLabel: "Стоянка 1A", CategoryCode: "B1", Priority: "URGENT", Status: "COMPLETED"},
			{ID: "T-OPEN", StandID: "STAND_1A", StandLabel: "Стоянка 1A", CategoryCode: "B1", Priority: "URGENT", Status: "WORKING",
				TargetWorkSec: 40, ElapsedWorkSec: 20, Crew: []engine.TaskCrewMember{{WorkerID: "w-b1-01", WorkerName: "Иванов А. В.", CategoryCode: "B1"}},
				PartPlan: &engine.PartPlan{Mode: "ORDER", PartName: "деталь", PlannedAtValid: true}},
		},
		Couriers: []engine.Courier{{ID: "OLD", StoreID: "AK_4", Status: "IDLE"}},
	}})
	if err := mustDispatch(t, eng, `{"type":"CONFIGURE_SHIFT","b1":5,"b2":3,"catA":2,"vehicles":4,"couriers":3}`); err != nil {
		t.Fatalf("CONFIGURE_SHIFT: %v", err)
	}
	st := eng.State()
	if len(st.Workers) != 10 {
		t.Fatalf("workers = %d, want 10", len(st.Workers))
	}
	if st.Workers[0].ID != "w-b1-01" || st.Workers[5].ID != "w-b2-01" || st.Workers[8].ID != "w-a-01" {
		t.Fatalf("worker ids = %s %s %s", st.Workers[0].ID, st.Workers[5].ID, st.Workers[8].ID)
	}
	if st.Workers[0].Name != "Иванов А. В." || st.Workers[0].BaseID != "PARKING_1" {
		t.Fatalf("spawned worker = %+v", st.Workers[0])
	}
	if st.Workers[0].Ratings == nil || len(*st.Workers[0].Ratings) != 3 || st.Workers[0].Authorizations == nil {
		t.Fatalf("spawned ratings/authorizations = %+v / %+v", st.Workers[0].Ratings, st.Workers[0].Authorizations)
	}
	done := taskByID(t, st, "T-DONE")
	if done.Status != "COMPLETED" {
		t.Fatalf("completed task changed: %+v", done)
	}
	open := taskByID(t, st, "T-OPEN")
	if open.Status != "QUEUED" || len(open.Crew) != 0 || open.ElapsedWorkSec != 0 || open.PartPlan != nil || open.ArrivedCount != 0 {
		t.Fatalf("open task not reset: %+v", open)
	}
	if open.PaidSec == nil || *open.PaidSec != 0 || open.ElapsedTransitSec == nil || *open.ElapsedTransitSec != 0 {
		t.Fatalf("open task timers = paid=%v transit=%v", open.PaidSec, open.ElapsedTransitSec)
	}
	if len(st.Couriers) != 3 || st.Couriers[0].ID != "ZIP-1" || st.Couriers[2].ID != "ZIP-3" {
		t.Fatalf("couriers = %+v", st.Couriers)
	}
	if st.SimClockSec != 0 || st.ShiftStartHour != 6 || st.DayPart != "DAY" {
		t.Fatalf("clock not restarted: sim=%v start=%v day=%s", st.SimClockSec, st.ShiftStartHour, st.DayPart)
	}
	if st.RoiMetrics != (engine.RoiMetrics{}) {
		t.Fatalf("roi not zero: %+v", st.RoiMetrics)
	}
	if st.ShiftCounts.B1 != 5 || st.ShiftCounts.B2 != 3 || st.ShiftCounts.CatA != 2 {
		t.Fatalf("shiftCounts = %+v", st.ShiftCounts)
	}
	// Vehicle pool was recreated for 4 vehicles over two parkings.
	if len(st.VehiclePool) != 2 || st.VehiclePool[0].Capacity+st.VehiclePool[1].Capacity != 4 {
		t.Fatalf("vehicle pool = %+v", st.VehiclePool)
	}
}

func TestSetAirfieldKeepsPerAirportShiftState(t *testing.T) {
	elements := []engine.AirportElement{
		{ID: "B1", Kind: "DUTY_STATION", Label: "ПТО-1", X: 20, Y: 60},
		{ID: "P1", Kind: "PARKING", Label: "Автопарк", X: 50, Y: 60},
		{ID: "ST-1", Kind: "STAND", Label: "101", AircraftType: "Airbus A320-200", X: 30, Y: 40},
		{ID: "ST-2", Kind: "STAND", Label: "102", AircraftType: "Airbus A320-200", X: 40, Y: 40},
		{ID: "STORE-1", Kind: "STORE", Label: "Склад", X: 60, Y: 60, Shuttles: intPtr(2)},
	}
	connections := []engine.AirportConnection{
		{ID: "L1", From: "B1", To: "ST-1", Kind: "ROAD"},
		{ID: "L2", From: "ST-1", To: "ST-2", Kind: "ROAD"},
		{ID: "L3", From: "B1", To: "P1", Kind: "ROAD"},
		{ID: "L4", From: "P1", To: "STORE-1", Kind: "ROAD"},
	}
	eng := mustRestore(t, engine.Snapshot{State: engine.State{
		AirfieldMode: "SVO", ShiftCounts: engine.ShiftCounts{B1: 2, B2: 0, CatA: 0, Vehicles: 2},
	}})
	if err := mustDispatch(t, eng, `{"type":"ADD_WORKER","worker":{"lastName":"Соколова","firstName":"Анна","middleName":"Петровна","categoryCode":"B2","baseId":"PTO_1","vehicle":"WALK"}}`); err != nil {
		t.Fatalf("ADD_WORKER: %v", err)
	}
	svoNames := make([]string, 0)
	for _, w := range eng.State().Workers {
		svoNames = append(svoNames, w.Name)
	}
	payload, _ := json.Marshal(map[string]any{"type": "SET_AIRFIELD", "mode": "CUSTOM", "customElements": elements, "customConnections": connections})
	cmd, _ := engine.DecodeCommand(payload)
	if err := eng.Dispatch(cmd); err != nil {
		t.Fatalf("SET_AIRFIELD CUSTOM: %v", err)
	}
	st := eng.State()
	if st.AirfieldMode != "CUSTOM" || len(st.Workers) != 2 || st.Workers[0].Phone == "" {
		t.Fatalf("custom shift = mode %s workers %+v", st.AirfieldMode, st.Workers)
	}
	for _, w := range st.Workers {
		if w.Name == "Соколова А. П." {
			t.Fatalf("hired SVO worker leaked into custom airport")
		}
	}
	if len(st.Couriers) != 2 || st.Couriers[0].StoreID != "STORE-1" {
		t.Fatalf("custom couriers = %+v", st.Couriers)
	}
	if err := mustDispatch(t, eng, `{"type":"CONFIGURE_SHIFT","b1":3,"b2":1,"catA":1,"vehicles":2}`); err != nil {
		t.Fatalf("CONFIGURE_SHIFT custom: %v", err)
	}
	customCounts := eng.State().ShiftCounts
	if customCounts.B1 != 3 || customCounts.B2 != 1 || customCounts.CatA != 1 {
		t.Fatalf("custom counts = %+v", customCounts)
	}
	// Return to SVO: saved workers including the hire are restored.
	payload2, _ := json.Marshal(map[string]any{"type": "SET_AIRFIELD", "mode": "SVO", "customElements": elements, "customConnections": connections})
	cmd2, _ := engine.DecodeCommand(payload2)
	if err := eng.Dispatch(cmd2); err != nil {
		t.Fatalf("SET_AIRFIELD SVO: %v", err)
	}
	st = eng.State()
	if st.AirfieldMode != "SVO" || st.ShiftCounts.B1 != 2 || st.ShiftCounts.B2 != 0 {
		t.Fatalf("SVO restore counts = %+v", st.ShiftCounts)
	}
	names := make([]string, 0)
	hasHire := false
	for _, w := range st.Workers {
		names = append(names, w.Name)
		if w.Name == "Соколова А. П." {
			hasHire = true
		}
	}
	if !hasHire || !reflect.DeepEqual(names, svoNames) {
		t.Fatalf("SVO workers not restored: %v vs %v", names, svoNames)
	}
	// Back to CUSTOM: its configured shift is still there.
	if err := eng.Dispatch(cmd); err != nil {
		t.Fatalf("SET_AIRFIELD CUSTOM again: %v", err)
	}
	st = eng.State()
	if st.ShiftCounts.B1 != 3 || len(st.Workers) != 5 {
		t.Fatalf("custom shift not restored: counts=%+v workers=%d", st.ShiftCounts, len(st.Workers))
	}
	// A layout-only change keeps the same airport key and keeps the shift.
	elements2 := append([]engine.AirportElement(nil), elements...)
	elements2[0].Label = "ПТО-1 (новое имя)"
	payload3, _ := json.Marshal(map[string]any{"type": "SET_AIRFIELD", "mode": "CUSTOM", "customElements": elements2, "customConnections": connections})
	cmd3, _ := engine.DecodeCommand(payload3)
	if err := eng.Dispatch(cmd3); err != nil {
		t.Fatalf("SET_AIRFIELD layout: %v", err)
	}
	if st2 := eng.State(); len(st2.Workers) != 5 || st2.ShiftCounts.B1 != 3 {
		t.Fatalf("layout change reset the shift: %+v", st2.ShiftCounts)
	}
	// Identical layout is a no-op.
	v := eng.Version()
	if err := eng.Dispatch(cmd3); err != nil {
		t.Fatalf("SET_AIRFIELD same: %v", err)
	}
	if eng.Version() != v {
		t.Fatalf("identical SET_AIRFIELD bumped version")
	}
}

func intPtr(v int) *int { return &v }

func TestFaultCatalogCommandsValidateAndNormalize(t *testing.T) {
	eng := mustRestore(t, engine.Snapshot{State: engine.State{AirfieldMode: "SVO"}})
	if err := mustDispatch(t, eng, `{"type":"SET_FAULT_CATALOG","faultId":"no_such_fault","patch":{"workSec":100}}`); err != nil {
		t.Fatalf("unknown fault SET_FAULT_CATALOG: %v", err)
	}
	if len(eng.State().FaultCatalog.Overrides) != 0 {
		t.Fatalf("unknown fault created override: %+v", eng.State().FaultCatalog.Overrides)
	}
	if err := mustDispatch(t, eng, `{"type":"SET_FAULT_CATALOG","faultId":"fault_chip_detector","patch":{"workSec":999999,"name":"  Новое имя  ","bad":1}}`); err != nil {
		t.Fatalf("SET_FAULT_CATALOG: %v", err)
	}
	st := eng.State()
	var patch map[string]any
	_ = json.Unmarshal(st.FaultCatalog.Overrides["fault_chip_detector"], &patch)
	if patch["name"] != "Новое имя" || patch["workSec"].(float64) != 8*3600 {
		t.Fatalf("normalized override = %v", patch)
	}
	if _, bad := patch["bad"]; bad {
		t.Fatalf("unknown patch key preserved: %v", patch)
	}
	// Add a custom fault via ADD_FAULT_TYPE and reject a duplicate name (case-insensitive).
	if err := mustDispatch(t, eng, `{"type":"ADD_FAULT_TYPE","name":"Стук в люке","ata":"52","category":"B1"}`); err != nil {
		t.Fatalf("ADD_FAULT_TYPE: %v", err)
	}
	if err := mustDispatch(t, eng, `{"type":"ADD_FAULT_TYPE","name":"стук в люке","ata":"52","category":"B1"}`); err != nil {
		t.Fatalf("ADD_FAULT_TYPE duplicate: %v", err)
	}
	st = eng.State()
	if len(st.FaultCatalog.Custom) != 1 || len(st.CustomFaults) != 1 {
		t.Fatalf("custom faults = %d/%d", len(st.FaultCatalog.Custom), len(st.CustomFaults))
	}
	if st.FaultCatalog.Custom[0] == nil {
		t.Fatal("custom entry empty")
	}
	var custom map[string]any
	_ = json.Unmarshal(st.FaultCatalog.Custom[0], &custom)
	if custom["id"] != "custom_1" || custom["requiredCrew"] == nil || custom["action"] == "" {
		t.Fatalf("normalized custom entry = %v", custom)
	}
	// ADD_FAULT rejects a base id and duplicate name.
	if err := mustDispatch(t, eng, `{"type":"ADD_FAULT","fault":{"id":"fault_chip_detector","name":"Дубликат базы","ata":"79","category":"B1"}}`); err != nil {
		t.Fatalf("ADD_FAULT base id: %v", err)
	}
	if err := mustDispatch(t, eng, `{"type":"ADD_FAULT","fault":{"id":"custom_floor","name":"Стук в люке","ata":"52","category":"B1"}}`); err != nil {
		t.Fatalf("ADD_FAULT duplicate name: %v", err)
	}
	if len(eng.State().FaultCatalog.Custom) != 1 {
		t.Fatalf("rejected custom faults were added")
	}
	// Patch custom entry directly.
	if err := mustDispatch(t, eng, `{"type":"SET_FAULT_CATALOG","faultId":"custom_1","patch":{"workSec":1200,"mel":"C"}}`); err != nil {
		t.Fatalf("SET_FAULT_CATALOG custom: %v", err)
	}
	_ = json.Unmarshal(eng.State().FaultCatalog.Custom[0], &custom)
	if custom["workSec"].(float64) != 1200 || custom["mel"] != "C" {
		t.Fatalf("patched custom = %v", custom)
	}
	// Removing base hides it; resetting restores.
	if err := mustDispatch(t, eng, `{"type":"REMOVE_FAULT","faultId":"fault_chip_detector"}`); err != nil {
		t.Fatalf("REMOVE_FAULT: %v", err)
	}
	_ = json.Unmarshal(eng.State().FaultCatalog.Overrides["fault_chip_detector"], &patch)
	if patch["hidden"] != true {
		t.Fatalf("hidden patch = %v", patch)
	}
	if err := mustDispatch(t, eng, `{"type":"RESET_FAULT_CATALOG","faultId":"fault_chip_detector"}`); err != nil {
		t.Fatalf("RESET_FAULT_CATALOG one: %v", err)
	}
	if _, ok := eng.State().FaultCatalog.Overrides["fault_chip_detector"]; ok {
		t.Fatalf("reset one left override")
	}
	if err := mustDispatch(t, eng, `{"type":"RESET_FAULT_CATALOG"}`); err != nil {
		t.Fatalf("RESET_FAULT_CATALOG: %v", err)
	}
	st = eng.State()
	if len(st.FaultCatalog.Custom) != 0 || len(st.FaultCatalog.Overrides) != 0 {
		t.Fatalf("reset catalog = %+v", st.FaultCatalog)
	}
}

func TestAddUpdateRemoveWorkerRosterAndValidation(t *testing.T) {
	eng := mustRestore(t, engine.Snapshot{State: engine.State{
		AirfieldMode: "SVO", ShiftCounts: engine.ShiftCounts{B1: 1, B2: 0, CatA: 0, Vehicles: 0},
	}})
	if err := mustDispatch(t, eng, `{"type":"ADD_WORKER","worker":{"lastName":"Соколова","firstName":"Анна","middleName":"Петровна","position":"Ведущий инженер по авионике (B2)","phone":"+7 916 123-45-67","categoryCode":"B2","baseId":"PTO_1","vehicle":"WALK"}}`); err != nil {
		t.Fatalf("ADD_WORKER: %v", err)
	}
	st := eng.State()
	var hired *engine.Worker
	for i := range st.Workers {
		if st.Workers[i].ID == "w-b2-51" {
			hired = &st.Workers[i]
		}
	}
	if hired == nil {
		t.Fatalf("hire not found: %+v", st.Workers)
	}
	if hired.Name != "Соколова А. П." || hired.FullName != "Соколова Анна Петровна" || hired.Status != "FREE_STATIONARY" || hired.BaseID != "PTO_1" || hired.X != 38.53 {
		t.Fatalf("hired worker = %+v", hired)
	}
	// Invalid questionnaire is rejected with a toast.
	before := len(eng.State().Workers)
	if err := mustDispatch(t, eng, `{"type":"ADD_WORKER","worker":{"lastName":"42","firstName":"Анна","categoryCode":"B2","baseId":"PTO_1","vehicle":"WALK"}}`); err != nil {
		t.Fatalf("invalid ADD_WORKER returned error: %v", err)
	}
	if len(eng.State().Workers) != before {
		t.Fatalf("invalid questionnaire accepted")
	}
	// Ratings and validation errors.
	if err := mustDispatch(t, eng, `{"type":"UPDATE_WORKER","workerId":"w-b2-51","updates":{"fullName":"Соколова Анна Сергеевна","name":"Соколова А. С.","position":"Сменный инженер ПТО","phone":"","walkKmH":7,"ratings":[{"aircraftTypes":["Superjet 100"],"validUntil":"2030-01-01"}]}}`); err != nil {
		t.Fatalf("UPDATE_WORKER: %v", err)
	}
	w := findWorkerByID(t, eng.State(), "w-b2-51")
	if w == nil || w.FullName != "Соколова Анна Сергеевна" || w.Phone != "" || w.WalkKmH == nil || *w.WalkKmH != 7 || w.Ratings == nil || len(*w.Ratings) != 1 {
		t.Fatalf("updated worker = %+v", w)
	}
	for _, bad := range []string{
		`{"type":"UPDATE_WORKER","workerId":"w-b2-51","updates":{"employeeNumber":"AT BAD"}}`,
		`{"type":"UPDATE_WORKER","workerId":"w-b2-51","updates":{"ratings":[]}}`,
		`{"type":"UPDATE_WORKER","workerId":"w-b2-51","updates":{"walkKmH":9}}`,
		`{"type":"UPDATE_WORKER","workerId":"w-b2-51","updates":{"whatever":1}}`,
		`{"type":"UPDATE_WORKER","workerId":"w-b2-51","updates":{"dutyStandId":5}}`,
	} {
		if err := mustDispatch(t, eng, bad); err == nil || err.Error() != "bad_worker_update" {
			t.Fatalf("%s = %v, want bad_worker_update", bad, err)
		}
	}
	// Reconfigure keeps the hired profile through roster; removal drops it from roster and blocks busy.
	if err := mustDispatch(t, eng, `{"type":"UPDATE_WORKER","workerId":"w-b2-51","updates":{"dutyStandId":null,"offShift":true}}`); err != nil {
		t.Fatalf("offShift update: %v", err)
	}
	if w := findWorkerByID(t, eng.State(), "w-b2-51"); w == nil || w.OffShift == nil || !*w.OffShift {
		t.Fatalf("offShift not applied: %+v", w)
	}
	if err := mustDispatch(t, eng, `{"type":"CONFIGURE_SHIFT","b1":2,"b2":1,"catA":0,"vehicles":1}`); err != nil {
		t.Fatalf("CONFIGURE_SHIFT: %v", err)
	}
	w = findWorkerByID(t, eng.State(), "w-b2-51")
	if w == nil || w.FullName != "Соколова Анна Сергеевна" || w.Position != "Сменный инженер ПТО" {
		t.Fatalf("roster profile lost after reconfigure: %+v", w)
	}
	// Hire another worker, remove, and verify removed does not come back.
	if err := mustDispatch(t, eng, `{"type":"ADD_WORKER","worker":{"lastName":"Иванов","firstName":"Иван","categoryCode":"A","baseId":"PTO_2","vehicle":"WALK"}}`); err != nil {
		t.Fatalf("ADD_WORKER 2: %v", err)
	}
	if err := mustDispatch(t, eng, `{"type":"REMOVE_WORKER","workerId":"w-a-51"}`); err != nil {
		t.Fatalf("REMOVE_WORKER: %v", err)
	}
	if findWorkerByID(t, eng.State(), "w-a-51") != nil {
		t.Fatalf("removed worker still present")
	}
	if err := mustDispatch(t, eng, `{"type":"CONFIGURE_SHIFT","b1":2,"b2":1,"catA":1,"vehicles":1}`); err != nil {
		t.Fatalf("CONFIGURE_SHIFT 2: %v", err)
	}
	if findWorkerByID(t, eng.State(), "w-a-51") != nil {
		t.Fatalf("removed roster worker came back after reconfigure")
	}
	// Busy worker cannot be removed.
	eng2 := mustRestore(t, engine.Snapshot{State: engine.State{
		AirfieldMode: "SVO",
		Workers:      []engine.Worker{{ID: "W-BUSY", Name: "Занят", CategoryCode: "B1", Status: "WORKING_ON_SITE", BaseID: "PTO_1", X: 20, Y: 20, Vehicle: "WALK", CurrentTaskID: "T-1"}},
	}})
	if err := mustDispatch(t, eng2, `{"type":"REMOVE_WORKER","workerId":"W-BUSY"}`); err != nil {
		t.Fatalf("REMOVE_WORKER busy: %v", err)
	}
	if findWorkerByID(t, eng2.State(), "W-BUSY") == nil {
		t.Fatalf("busy worker removed")
	}
	// Updating offShift on busy worker is a no-op.
	if err := mustDispatch(t, eng2, `{"type":"UPDATE_WORKER","workerId":"W-BUSY","updates":{"offShift":true}}`); err != nil {
		t.Fatalf("UPDATE_WORKER busy: %v", err)
	}
	if w := findWorkerByID(t, eng2.State(), "W-BUSY"); w.OffShift != nil && *w.OffShift {
		t.Fatalf("busy worker was taken off shift")
	}
}

func findWorkerByID(t *testing.T, st engine.State, id string) *engine.Worker {
	t.Helper()
	for i := range st.Workers {
		if st.Workers[i].ID == id {
			w := st.Workers[i]
			return &w
		}
	}
	return nil
}

func TestCloseOnRouteUsesRoadSectionAhead(t *testing.T) {
	var a, b core.GraphNode
	found := false
	for _, e := range core.SVO.Data.Edges {
		if strings.HasPrefix(e.From, "STAND_") || strings.HasPrefix(e.To, "STAND_") {
			continue
		}
		for _, n := range core.SVO.Data.Nodes {
			if n.ID == e.From {
				a = n
			}
			if n.ID == e.To {
				b = n
			}
		}
		if a.ID != "" && b.ID != "" {
			found = true
			break
		}
	}
	if !found {
		t.Fatal("no road edge in SVO graph")
	}
	wp := []engine.Point{{X: a.X, Y: a.Y}, {X: b.X, Y: b.Y}, {X: b.X + 0.2, Y: b.Y + 0.2}}
	idx := 0
	eng := mustRestore(t, engine.Snapshot{State: engine.State{
		AirfieldMode: "SVO", SimClockSec: 50,
		Workers: []engine.Worker{{
			ID: "W-1", Name: "Водитель", CategoryCode: "B1", Status: "IN_TRANSIT", BaseID: "PTO_1",
			X: a.X, Y: a.Y, Vehicle: "WALK", CurrentTaskID: "T-CLOSE-ROUTE",
			PathWaypoints: wp, CurrentSegmentIndex: &idx,
		}},
		Tasks: []engine.OtoTask{{
			ID: "T-CLOSE-ROUTE", StandID: "STAND_1A", StandLabel: "Стоянка 1A", CategoryCode: "B1", Priority: "URGENT", Status: "DISPATCHED",
			Crew: []engine.TaskCrewMember{{WorkerID: "W-1", WorkerName: "Водитель", CategoryCode: "B1"}},
		}},
	}})
	if err := mustDispatch(t, eng, `{"type":"CLOSE_ON_ROUTE","taskId":"T-CLOSE-ROUTE"}`); err != nil {
		t.Fatalf("CLOSE_ON_ROUTE: %v", err)
	}
	st := eng.State()
	if len(st.Closures) != 1 {
		t.Fatalf("closures = %+v", st.Closures)
	}
	cl := st.Closures[0]
	if cl.Kind != "ROAD" || len(cl.Targets) == 0 || cl.Reason != "Посторонний предмет (FOD)" || cl.UntilSimSec == nil || *cl.UntilSimSec != 50+30*60 {
		t.Fatalf("closure = %+v", cl)
	}
	if strings.Contains(cl.Targets[0], "STAND_") {
		t.Fatalf("closure targets spur edge: %+v", cl.Targets)
	}
	if !strings.HasPrefix(cl.Label, "Участок у стоянки") && cl.Label != "Участок дороги" {
		t.Fatalf("closure label = %q", cl.Label)
	}
	if math.IsNaN(*cl.UntilSimSec) {
		t.Fatal("unexpected NaN")
	}
}

func TestAirportsSnapshotRoundTrip(t *testing.T) {
	elements := []engine.AirportElement{
		{ID: "B1", Kind: "DUTY_STATION", Label: "ПТО-1", X: 20, Y: 60},
		{ID: "P1", Kind: "PARKING", Label: "Автопарк", X: 50, Y: 60},
		{ID: "ST-1", Kind: "STAND", Label: "101", AircraftType: "Airbus A320-200", X: 30, Y: 40},
	}
	connections := []engine.AirportConnection{
		{ID: "L1", From: "B1", To: "ST-1", Kind: "ROAD"},
		{ID: "L2", From: "B1", To: "P1", Kind: "ROAD"},
	}
	eng := mustRestore(t, engine.Snapshot{State: engine.State{
		AirfieldMode: "SVO", ShiftCounts: engine.ShiftCounts{B1: 2, B2: 0, CatA: 0, Vehicles: 2},
		Workers: []engine.Worker{{ID: "W-SVO", Name: "Своев С. С.", CategoryCode: "B1", Status: "FREE_STATIONARY", BaseID: "PTO_1", X: 38.53, Y: 25.75, Vehicle: "WALK"}},
	}})
	svoWorkers := eng.State().Workers
	payload, _ := json.Marshal(map[string]any{"type": "SET_AIRFIELD", "mode": "CUSTOM", "customElements": elements, "customConnections": connections})
	cmd, _ := engine.DecodeCommand(payload)
	if err := eng.Dispatch(cmd); err != nil {
		t.Fatalf("switch custom: %v", err)
	}
	snap := eng.Snapshot()
	raw, err := json.Marshal(snap)
	if err != nil {
		t.Fatalf("marshal snapshot: %v", err)
	}
	restored, err := engine.Restore(raw)
	if err != nil {
		t.Fatalf("Restore roundtrip: %v", err)
	}
	svoPayload, _ := json.Marshal(map[string]any{"type": "SET_AIRFIELD", "mode": "SVO", "customElements": elements, "customConnections": connections})
	svoCmd, _ := engine.DecodeCommand(svoPayload)
	if err := restored.Dispatch(svoCmd); err != nil {
		t.Fatalf("switch SVO after restore: %v", err)
	}
	got := restored.State().Workers
	if len(got) != len(svoWorkers) || got[0].ID != svoWorkers[0].ID || got[0].Name != svoWorkers[0].Name {
		t.Fatalf("SVO shift after snapshot roundtrip = %+v, want %+v", got, svoWorkers)
	}
}
