// Package engine is the Go counterpart of src/engine/ShiftEngine.ts.
// JSON tags in this file mirror src/engine/types.ts: the frontend calls
// ShiftEngine.restore(remote.state), so field names and optionality are a wire contract.
// Fields not yet used by the Go engine are kept as json.RawMessage so a
// snapshot/state round-trip preserves them byte-for-byte.
package engine

import "encoding/json"

// SnapshotVersion is the only EngineSnapshot version (v: 1 in types.ts).
const SnapshotVersion = 1

// CommandType is EngineCommand['type'] from src/engine/types.ts.
type CommandType string

// All 54 EngineCommand discriminators, verbatim from src/engine/types.ts.
const (
	CmdSetShiftOperator          CommandType = "SET_SHIFT_OPERATOR"
	CmdCreateCall                CommandType = "CREATE_CALL"
	CmdGPSFix                    CommandType = "GPS_FIX"
	CmdGPSClear                  CommandType = "GPS_CLEAR"
	CmdSetLiveWorker             CommandType = "SET_LIVE_WORKER"
	CmdAddFaultType              CommandType = "ADD_FAULT_TYPE"
	CmdSubmitRequest             CommandType = "SUBMIT_REQUEST"
	CmdRejectRequest             CommandType = "REJECT_REQUEST"
	CmdCancelCall                CommandType = "CANCEL_CALL"
	CmdPromoteAOG                CommandType = "PROMOTE_AOG"
	CmdSetPriority               CommandType = "SET_PRIORITY"
	CmdRespond                   CommandType = "RESPOND"
	CmdWithdraw                  CommandType = "WITHDRAW"
	CmdUnassign                  CommandType = "UNASSIGN"
	CmdManualAssign              CommandType = "MANUAL_ASSIGN"
	CmdApproveCrew               CommandType = "APPROVE_CREW"
	CmdCascadeDecision           CommandType = "CASCADE_DECISION"
	CmdUpdateWorker              CommandType = "UPDATE_WORKER"
	CmdMoveWorker                CommandType = "MOVE_WORKER"
	CmdToggleWorkerMovementPause CommandType = "TOGGLE_WORKER_MOVEMENT_PAUSE"
	CmdAdjustTaskTimer           CommandType = "ADJUST_TASK_TIMER"
	CmdVehicleGPSFix             CommandType = "VEHICLE_GPS_FIX"
	CmdAircraftGPSFix            CommandType = "AIRCRAFT_GPS_FIX"
	CmdConfigureShift            CommandType = "CONFIGURE_SHIFT"
	CmdSetVehiclePark            CommandType = "SET_VEHICLE_PARK"
	CmdAddWorker                 CommandType = "ADD_WORKER"
	CmdRemoveWorker              CommandType = "REMOVE_WORKER"
	CmdPlacePhantom              CommandType = "PLACE_PHANTOM"
	CmdRemovePhantom             CommandType = "REMOVE_PHANTOM"
	CmdSetRegulation             CommandType = "SET_REGULATION"
	CmdSetFaultCatalog           CommandType = "SET_FAULT_CATALOG"
	CmdAddFault                  CommandType = "ADD_FAULT"
	CmdRemoveFault               CommandType = "REMOVE_FAULT"
	CmdResetFaultCatalog         CommandType = "RESET_FAULT_CATALOG"
	CmdArrivedOnSite             CommandType = "ARRIVED_ON_SITE"
	CmdFinishWork                CommandType = "FINISH_WORK"
	CmdApproveCompletion         CommandType = "APPROVE_COMPLETION"
	CmdRejectCompletion          CommandType = "REJECT_COMPLETION"
	CmdSetPartsStock             CommandType = "SET_PARTS_STOCK"
	CmdSetTaskRequiredCrew       CommandType = "SET_TASK_REQUIRED_CREW"
	CmdRunScenario               CommandType = "RUN_SCENARIO"
	CmdSetWeather                CommandType = "SET_WEATHER"
	CmdAddClosure                CommandType = "ADD_CLOSURE"
	CmdClearClosure              CommandType = "CLEAR_CLOSURE"
	CmdCloseOnRoute              CommandType = "CLOSE_ON_ROUTE"
	CmdDeclareEmergency          CommandType = "DECLARE_EMERGENCY"
	CmdClearEmergency            CommandType = "CLEAR_EMERGENCY"
	CmdEmergencyAck              CommandType = "EMERGENCY_ACK"
	CmdMCCFinding                CommandType = "MCC_FINDING"
	CmdMCCDecision               CommandType = "MCC_DECISION"
	CmdSetSpeed                  CommandType = "SET_SPEED"
	CmdSetPaused                 CommandType = "SET_PAUSED"
	CmdSetManualAck              CommandType = "SET_MANUAL_ACK"
	CmdSetAirfield               CommandType = "SET_AIRFIELD"
)

// State mirrors EngineState from src/engine/types.ts.
type State struct {
	DecisionBoard      json.RawMessage      `json:"decisionBoard,omitempty"`
	SimClockSec        float64              `json:"simClockSec"`
	SimSpeed           float64              `json:"simSpeed"`
	IsPaused           bool                 `json:"isPaused"`
	WeatherMode        string               `json:"weatherMode"`
	Closures           json.RawMessage      `json:"closures"`
	Emergency          json.RawMessage      `json:"emergency"`
	EmergencyLog       json.RawMessage      `json:"emergencyLog"`
	DeferredDefects    json.RawMessage      `json:"deferredDefects"`
	DayPart            string               `json:"dayPart"`
	ShiftStartHour     float64              `json:"shiftStartHour"`
	AirfieldMode       string               `json:"airfieldMode"`
	Workers            json.RawMessage      `json:"workers"`
	Tasks              json.RawMessage      `json:"tasks"`
	ArchivedTasks      json.RawMessage      `json:"archivedTasks"`
	AllHistoricalTasks json.RawMessage      `json:"allHistoricalTasks"`
	Notifications      json.RawMessage      `json:"notifications"`
	DispatchStats      json.RawMessage      `json:"dispatchStats"`
	RoiMetrics         RoiMetrics           `json:"roiMetrics"`
	ActiveScenarioName string               `json:"activeScenarioName"`
	IsStressTestActive bool                 `json:"isStressTestActive"`
	ManualAckWorkerIds []string             `json:"manualAckWorkerIds"`
	ShiftCounts        ShiftCounts          `json:"shiftCounts"`
	VehiclePool        []VehicleParking     `json:"vehiclePool"`
	WeatherSpeeds      WeatherSpeeds        `json:"weatherSpeeds"`
	CustomElements     json.RawMessage      `json:"customElements"`
	CustomConnections  json.RawMessage      `json:"customConnections"`
	Couriers           json.RawMessage      `json:"couriers"`
	PartsStock         *PartsStock          `json:"partsStock,omitempty"`
	Regulation         Regulation           `json:"regulation"`
	Phantoms           json.RawMessage      `json:"phantoms"`
	Requests           json.RawMessage      `json:"requests"`
	CustomFaults       json.RawMessage      `json:"customFaults"`
	FaultCatalog       FaultCatalogState    `json:"faultCatalog"`
	ShiftOperators     *ShiftOperatorsState `json:"shiftOperators,omitempty"`
}

// Snapshot mirrors EngineSnapshot from src/engine/types.ts.
type Snapshot struct {
	V                     int              `json:"v"`
	SvoScheme             string           `json:"svoScheme,omitempty"`
	State                 State            `json:"state"`
	CustomElements        json.RawMessage  `json:"customElements"`
	CustomConnections     json.RawMessage  `json:"customConnections"`
	LastSeenTasks         json.RawMessage  `json:"lastSeenTasks"`
	LastStressSpawnSimSec float64          `json:"lastStressSpawnSimSec"`
	StandCooldowns        json.RawMessage  `json:"standCooldowns"`
	DeficitActive         bool             `json:"deficitActive"`
	ScenarioWeather       bool             `json:"scenarioWeather"`
	Scheduled             json.RawMessage  `json:"scheduled"`
	Airports              json.RawMessage  `json:"airports,omitempty"`
	ModeSnapshots         json.RawMessage  `json:"modeSnapshots,omitempty"`
	WeatherSpeeds         WeatherSpeeds    `json:"weatherSpeeds"`
	VehiclePool           []VehicleParking `json:"vehiclePool"`
	ScenarioSilent        json.RawMessage  `json:"scenarioSilent,omitempty"`
	Demo                  json.RawMessage  `json:"demo,omitempty"`
	Roster                json.RawMessage  `json:"roster,omitempty"`
}

// RoiMetrics mirrors RoiMetrics (ZERO_ROI has all three zeros).
type RoiMetrics struct {
	CompletedCount         float64 `json:"completedCount"`
	SystemEtaSumMinutes    float64 `json:"systemEtaSumMinutes"`
	IntuitiveEtaSumMinutes float64 `json:"intuitiveEtaSumMinutes"`
}

// ShiftCounts mirrors ShiftCounts; couriers is optional in TS and kept raw.
type ShiftCounts struct {
	B1       float64         `json:"b1"`
	B2       float64         `json:"b2"`
	CatA     float64         `json:"catA"`
	Vehicles float64         `json:"vehicles"`
	Couriers json.RawMessage `json:"couriers,omitempty"`
}

// WeatherSpeeds is ReturnType<typeof getWeatherSpeeds> from src/services/dijkstra.ts.
type WeatherSpeeds struct {
	PedestrianKmH    float64 `json:"pedestrianKmH"`
	VehicleKmH       float64 `json:"vehicleKmH"`
	TunnelVehicleKmH float64 `json:"tunnelVehicleKmH"`
}

// VehicleParking mirrors VehicleParking from src/services/vehiclePool.ts.
// The kind maps keep arbitrary VehicleKind keys, so their values are typed but
// the key set is not restricted here.
type VehicleParking struct {
	ID            string             `json:"id"`
	Label         string             `json:"label"`
	X             float64            `json:"x"`
	Y             float64            `json:"y"`
	Available     float64            `json:"available"`
	Capacity      float64            `json:"capacity"`
	Kinds         map[string]float64 `json:"kinds,omitempty"`
	KindsCapacity map[string]float64 `json:"kindsCapacity,omitempty"`
}

// FaultCatalogState mirrors FaultCatalogState from src/constants/faultCatalog.ts.
// Patch and entry payloads are engine-internal for now and stay raw.
type FaultCatalogState struct {
	Overrides map[string]json.RawMessage `json:"overrides"`
	Custom    []json.RawMessage          `json:"custom"`
}

// PartsStock mirrors PartsStock from src/services/partsLogistics.ts.
type PartsStock struct {
	Overrides map[string]map[string]float64 `json:"overrides"`
	Issued    map[string]map[string]float64 `json:"issued"`
	Reserved  map[string]json.RawMessage    `json:"reserved"`
	Incoming  json.RawMessage               `json:"incoming,omitempty"`
}

// ShiftOperatorsState mirrors ShiftOperatorsState from src/engine/types.ts.
type ShiftOperatorsState struct {
	ShiftLead  *ShiftOperatorInfo `json:"shiftLead,omitempty"`
	Dispatcher *ShiftOperatorInfo `json:"dispatcher,omitempty"`
}

// ShiftOperatorInfo mirrors ShiftOperatorInfo from src/engine/types.ts.
type ShiftOperatorInfo struct {
	FullName  string `json:"fullName"`
	ShortName string `json:"shortName"`
	TabNo     string `json:"tabNo"`
	Role      string `json:"role"`
	DeviceID  string `json:"deviceId,omitempty"`
}

// Regulation mirrors Regulation from src/services/regulation.ts (including DispatchTuning).
type Regulation struct {
	ReassignGainMin      float64 `json:"reassignGainMin"`
	ReassignGainTightMin float64 `json:"reassignGainTightMin"`
	Reassign             bool    `json:"reassign"`
	Cascade              bool    `json:"cascade"`
	CascadeConfirm       bool    `json:"cascadeConfirm"`
	CascadeDispatched    bool    `json:"cascadeDispatched"`
	PreemptAogScore      float64 `json:"preemptAogScore"`
	PreemptUrgentScore   float64 `json:"preemptUrgentScore"`
	PreemptLowMax        float64 `json:"preemptLowMax"`
	PreemptAlmostDone    float64 `json:"preemptAlmostDone"`
	PreferExactCategory  bool    `json:"preferExactCategory"`
	MinDistanceWithinSla bool    `json:"minDistanceWithinSla"`
	FatigueTieBreak      bool    `json:"fatigueTieBreak"`
	Lookahead            bool    `json:"lookahead"`
	Reposition           bool    `json:"reposition"`
	RepositionGainMin    float64 `json:"repositionGainMin"`
	QueueAwareSla        bool    `json:"queueAwareSla"`
	OverdueWeight        float64 `json:"overdueWeight"`
	SlaMinutes           float64 `json:"slaMinutes"`
	PriorityMode         string  `json:"priorityMode"`
	Algorithm            string  `json:"algorithm"`
	DispatchMode         string  `json:"dispatchMode"`
	RequireCloseApproval bool    `json:"requireCloseApproval"`
	DisableMovement      bool    `json:"disableMovement"`
	ForceVehicle         bool    `json:"forceVehicle"`
	SlaWarnMin           float64 `json:"slaWarnMin"`
	ReplySec             float64 `json:"replySec"`
	AogReplySec          float64 `json:"aogReplySec"`
	AnomalyQueueMin      float64 `json:"anomalyQueueMin"`
	AnomalyReplySec      float64 `json:"anomalyReplySec"`
	AnomalyRouteStallSec float64 `json:"anomalyRouteStallSec"`
	AnomalyGpsLostSec    float64 `json:"anomalyGpsLostSec"`
	DeclineCooldownMin   float64 `json:"declineCooldownMin"`
	AutoAckMinSec        float64 `json:"autoAckMinSec"`
	AutoAckMaxSec        float64 `json:"autoAckMaxSec"`
	WalkKmH              float64 `json:"walkKmH"`
	VehicleKmH           float64 `json:"vehicleKmH"`
	VehicleBoardingMin   float64 `json:"vehicleBoardingMin"`
	PartPickupMin        float64 `json:"partPickupMin"`
	PartOrderMin         float64 `json:"partOrderMin"`
	TaxiClearanceMin     float64 `json:"taxiClearanceMin"`
	RunwayClearanceMin   float64 `json:"runwayClearanceMin"`
	AirsideKmH           float64 `json:"airsideKmH"`
	EscortWaitMin        float64 `json:"escortWaitMin"`
	TowKmH               float64 `json:"towKmH"`
	RepairSpeedup        float64 `json:"repairSpeedup"`
	RateB1Rub            float64 `json:"rateB1Rub"`
	RateB2Rub            float64 `json:"rateB2Rub"`
	RateARub             float64 `json:"rateARub"`
	NightSurchargePct    float64 `json:"nightSurchargePct"`
	DowntimeRubPerMin    float64 `json:"downtimeRubPerMin"`
	Mcc                  bool    `json:"mcc"`
	MccDecisionSec       float64 `json:"mccDecisionSec"`
	MccInspectPct        float64 `json:"mccInspectPct"`
	MccDeferPartMin      float64 `json:"mccDeferPartMin"`
}
