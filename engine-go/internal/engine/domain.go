package engine

import "encoding/json"

// Point is a 2D map coordinate in 0..100 percentage units.
type Point struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// AircraftRating mirrors AircraftRating from src/core/qualification.ts.
type AircraftRating struct {
	AircraftTypes []string `json:"aircraftTypes"`
	ValidUntil    string   `json:"validUntil"`
}

// Escalation mirrors Escalation from src/core/escalation.ts.
type Escalation struct {
	Level           string   `json:"level"`
	Reason          string   `json:"reason"`
	SlaLimitMinutes float64  `json:"slaLimitMinutes"`
	BestEtaMinutes  *float64 `json:"bestEtaMinutes"`
	MinutesOver     float64  `json:"minutesOver"`
	BusyQualified   int      `json:"busyQualified"`
	NotQualified    int      `json:"notQualified"`
	Message         string   `json:"message"`
}

// CrewRequirement mirrors CrewRequirement from src/types/index.ts.
type CrewRequirement struct {
	CategoryCode string `json:"categoryCode"`
	Count        int    `json:"count"`
}

// PriorityChange mirrors PriorityChange from src/types/index.ts.
type PriorityChange struct {
	AtSimSec   float64 `json:"atSimSec"`
	From       string  `json:"from"`
	To         string  `json:"to"`
	By         string  `json:"by"`
	WorkerName string  `json:"workerName,omitempty"`
}

// OffStandInfo mirrors Stand.offStand from src/types/index.ts.
type OffStandInfo struct {
	Zone      string  `json:"zone"`
	Ref       string  `json:"ref,omitempty"`
	Label     string  `json:"label"`
	Heading   float64 `json:"heading"`
	Clearance bool    `json:"clearance"`
}

// Stand mirrors Stand (including phantoms) from src/types/index.ts.
type Stand struct {
	ID           string        `json:"id"`
	Label        string        `json:"label"`
	Complex      string        `json:"complex"`
	X            float64       `json:"x"`
	Y            float64       `json:"y"`
	AircraftType string        `json:"aircraftType"`
	Airline      string        `json:"airline,omitempty"`
	Status       string        `json:"status,omitempty"`
	FlightNumber string        `json:"flightNumber,omitempty"`
	TailNumber   string        `json:"tailNumber,omitempty"`
	OffStand     *OffStandInfo `json:"offStand,omitempty"`
}

// CustomFaultType mirrors CustomFaultType from src/types/index.ts.
type CustomFaultType struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	ATA          string `json:"ata"`
	CategoryCode string `json:"category"`
}

// DefectRequest mirrors DefectRequest from src/types/index.ts.
type DefectRequest struct {
	ID               string   `json:"id"`
	Source           string   `json:"source"`
	Reporter         string   `json:"reporter,omitempty"`
	StandID          string   `json:"standId"`
	StandLabel       string   `json:"standLabel"`
	TailNumber       string   `json:"tailNumber,omitempty"`
	Flight           string   `json:"flight,omitempty"`
	Text             string   `json:"text"`
	ReportedAtSimSec float64  `json:"reportedAtSimSec"`
	Status           string   `json:"status"`
	DecidedAtSimSec  *float64 `json:"decidedAtSimSec,omitempty"`
	TaskID           string   `json:"taskId,omitempty"`
	RejectReason     string   `json:"rejectReason,omitempty"`
}

// AirportElement mirrors AirportElement from src/types/index.ts.
type AirportElement struct {
	ID           string   `json:"id"`
	Kind         string   `json:"kind"`
	Label        string   `json:"label"`
	X            float64  `json:"x"`
	Y            float64  `json:"y"`
	Width        *float64 `json:"width,omitempty"`
	Height       *float64 `json:"height,omitempty"`
	AircraftType string   `json:"aircraftType,omitempty"`
	Code         string   `json:"code,omitempty"`
	Complex      string   `json:"complex,omitempty"`
	Shuttles     *int     `json:"shuttles,omitempty"`
	Lat          *float64 `json:"lat,omitempty"`
	Lon          *float64 `json:"lon,omitempty"`
	Points       []Point  `json:"points,omitempty"`
}

// AirportConnection mirrors AirportConnection from src/types/index.ts.
type AirportConnection struct {
	ID         string   `json:"id"`
	From       string   `json:"from,omitempty"`
	To         string   `json:"to,omitempty"`
	Kind       string   `json:"kind"`
	Points     []Point  `json:"points,omitempty"`
	Closed     *bool    `json:"closed,omitempty"`
	SpdKmH     *float64 `json:"spdKmh,omitempty"`
	RoadType   string   `json:"roadType,omitempty"`
	Commentary string   `json:"commentary,omitempty"`
}

// WorkerGPS mirrors Worker.gps from src/types/index.ts.
type WorkerGPS struct {
	Live      bool    `json:"live"`
	AccuracyM float64 `json:"accuracyM"`
	Relative  *bool   `json:"relative,omitempty"`
	LastAt    *int64  `json:"lastAt,omitempty"`
}

// Worker mirrors Worker from src/types/index.ts.
type Worker struct {
	ID                     string            `json:"id"`
	Name                   string            `json:"name"`
	FullName               string            `json:"fullName,omitempty"`
	Position               string            `json:"position,omitempty"`
	Phone                  string            `json:"phone,omitempty"`
	Category               string            `json:"category"`
	CategoryCode           string            `json:"categoryCode"`
	Status                 string            `json:"status"`
	BaseID                 string            `json:"baseId"`
	X                      float64           `json:"x"`
	Y                      float64           `json:"y"`
	Vehicle                string            `json:"vehicle"`
	CurrentTaskID          string            `json:"currentTaskId,omitempty"`
	IsLiveSession          *bool             `json:"isLiveSession,omitempty"`
	PathWaypoints          []Point           `json:"pathWaypoints,omitempty"`
	GPS                    *WorkerGPS        `json:"gps,omitempty"`
	PathSpeedPctPerSimSec  *float64          `json:"pathSpeedPctPerSimSec,omitempty"`
	CurrentSegmentIndex    *int              `json:"currentSegmentIndex,omitempty"`
	BoardingSecRemaining   *float64          `json:"boardingSecRemaining,omitempty"`
	DutyStandID            *string           `json:"dutyStandId,omitempty"`
	IsPatrolPreference     *bool             `json:"isPatrolPreference,omitempty"`
	HomingToBase           *bool             `json:"homingToBase,omitempty"`
	DispatchedCount        *int              `json:"dispatchedCount,omitempty"`
	MovementPaused         *bool             `json:"movementPaused,omitempty"`
	IsEmergency            *bool             `json:"isEmergency,omitempty"`
	BorrowedVehicleFrom    string            `json:"borrowedVehicleFrom,omitempty"`
	BorrowedVehicleKind    string            `json:"borrowedVehicleKind,omitempty"`
	BorrowedVehicleNo      *int              `json:"borrowedVehicleNo,omitempty"`
	OwnVehicleParked       *bool             `json:"ownVehicleParked,omitempty"`
	CarAtMtk               string            `json:"carAtMtk,omitempty"`
	AwaitingAck            *bool             `json:"awaitingAck,omitempty"`
	UnavailableUntilSimSec *float64          `json:"unavailableUntilSimSec,omitempty"`
	Ratings                *[]AircraftRating `json:"ratings,omitempty"`
	Authorizations         *[]string         `json:"authorizations,omitempty"`
	EmployeeNumber         string            `json:"employeeNumber,omitempty"`
	ExternalAck            *bool             `json:"externalAck,omitempty"`
	WalkKmH                *float64          `json:"walkKmH,omitempty"`
	OffShift               *bool             `json:"offShift,omitempty"`
	EmergencyShelter       string            `json:"emergencyShelter,omitempty"`
	RouteDeviationMeters   *float64          `json:"routeDeviationMeters,omitempty"`
	GPSState               string            `json:"gpsState,omitempty"`
	IsStalledOnApron       *bool             `json:"isStalledOnApron,omitempty"`
}

// CrewNotification mirrors CrewNotification from src/types/index.ts.
type CrewNotification struct {
	ID                string   `json:"id"`
	TaskID            string   `json:"taskId"`
	WorkerID          string   `json:"workerId"`
	WorkerName        string   `json:"workerName"`
	CategoryCode      string   `json:"categoryCode"`
	StandLabel        string   `json:"standLabel"`
	AircraftType      string   `json:"aircraftType"`
	DefectLabel       string   `json:"defectLabel"`
	Priority          string   `json:"priority"`
	EtaMinutes        float64  `json:"etaMinutes"`
	DistanceMeters    float64  `json:"distanceMeters"`
	VehicleLabel      string   `json:"vehicleLabel"`
	StartLocationText string   `json:"startLocationText"`
	Waypoints         []Point  `json:"waypoints"`
	Status            string   `json:"status"`
	SentAtSimSec      float64  `json:"sentAtSimSec"`
	RespondedAtSimSec *float64 `json:"respondedAtSimSec,omitempty"`
	AutoAckAtSimSec   float64  `json:"autoAckAtSimSec"`
	CloseReason       string   `json:"closeReason,omitempty"`
	PartNote          string   `json:"partNote,omitempty"`
	AogRaisedAtSimSec *float64 `json:"aogRaisedAtSimSec,omitempty"`
	AogRaisedBy       string   `json:"aogRaisedBy,omitempty"`
	Closure           string   `json:"closure,omitempty"`
}

// TaskCrewMember mirrors TaskCrewMember from src/types/index.ts.
type TaskCrewMember struct {
	WorkerID            string  `json:"workerId"`
	WorkerName          string  `json:"workerName"`
	CategoryCode        string  `json:"categoryCode"`
	StartLocationText   string  `json:"startLocationText"`
	DistanceMeters      float64 `json:"distanceMeters"`
	Vehicle             string  `json:"vehicle"`
	VehicleLabel        string  `json:"vehicleLabel"`
	EtaMinutes          float64 `json:"etaMinutes"`
	Waypoints           []Point `json:"waypoints"`
	ViaParkingID        string  `json:"viaParkingId,omitempty"`
	BorrowedVehicleKind string  `json:"borrowedVehicleKind,omitempty"`
	LeavesCarAtMtk      string  `json:"leavesCarAtMtk,omitempty"`
	ReclaimsCarAtMtk    *bool   `json:"reclaimsCarAtMtk,omitempty"`
	HasArrived          *bool   `json:"hasArrived,omitempty"`
}

// TaskPart mirrors TaskPart from src/types/index.ts.
type TaskPart struct {
	Name string `json:"name"`
}

// PartPlan mirrors PartPlan from src/types/index.ts.
type PartPlan struct {
	Mode              string   `json:"mode"`
	PartName          string   `json:"partName"`
	ToolName          string   `json:"toolName,omitempty"`
	StoreID           string   `json:"storeId,omitempty"`
	StoreLabel        string   `json:"storeLabel,omitempty"`
	CarrierWorkerID   string   `json:"carrierWorkerId,omitempty"`
	CarrierName       string   `json:"carrierName,omitempty"`
	CourierID         string   `json:"courierId,omitempty"`
	CourierLabel      string   `json:"courierLabel,omitempty"`
	PartEtaMin        float64  `json:"partEtaMin"`
	CrewEtaMin        float64  `json:"crewEtaMin"`
	ReadyEtaMin       float64  `json:"readyEtaMin"`
	AlternativeEtaMin *float64 `json:"alternativeEtaMin"`
	Delivered         bool     `json:"delivered"`
	Explanation       string   `json:"explanation"`
	PlannedAtSimSec   float64  `json:"plannedAtSimSec"`
	// PlannedAtValid records whether plannedAtSimSec was present in the source
	// JSON/plan. Node treats a missing timestamp as "no etaAt"; zero alone is a
	// valid model time, so the integration view needs the separate flag.
	PlannedAtValid bool  `json:"-"`
	Replanned      *bool `json:"replanned,omitempty"`
}

// UnmarshalJSON keeps PlannedAtValid for restored snapshots without changing
// the wire format of plannedAtSimSec.
func (p *PartPlan) UnmarshalJSON(data []byte) error {
	type alias PartPlan
	var value alias
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	var probe struct {
		PlannedAtSimSec *float64 `json:"plannedAtSimSec"`
	}
	if err := json.Unmarshal(data, &probe); err != nil {
		return err
	}
	*p = PartPlan(value)
	p.PlannedAtValid = probe.PlannedAtSimSec != nil
	return nil
}

// MarshalJSON keeps "no plannedAtSimSec" distinct from a real zero model time,
// so a snapshot round-trip does not invent an etaAt for legacy plans.
func (p PartPlan) MarshalJSON() ([]byte, error) {
	type alias PartPlan
	raw, err := json.Marshal(alias(p))
	if err != nil || p.PlannedAtValid {
		return raw, err
	}
	var object map[string]json.RawMessage
	if json.Unmarshal(raw, &object) != nil {
		return raw, nil
	}
	delete(object, "plannedAtSimSec")
	return json.Marshal(object)
}

// Closure mirrors Closure from src/types/index.ts.
type Closure struct {
	ID           string          `json:"id"`
	Kind         string          `json:"kind"`
	Targets      []string        `json:"targets"`
	For          string          `json:"for,omitempty"`
	Label        string          `json:"label"`
	Reason       string          `json:"reason"`
	FromSimSec   float64         `json:"fromSimSec"`
	UntilSimSec  *float64        `json:"untilSimSec,omitempty"`
	Source       string          `json:"source,omitempty"`
	SourceDetail json.RawMessage `json:"sourceDetail,omitempty"`
}

// EmergencyZone mirrors EmergencyZone from src/types/index.ts.
type EmergencyZone struct {
	Kind    string   `json:"kind"`
	X       *float64 `json:"x,omitempty"`
	Y       *float64 `json:"y,omitempty"`
	RadiusM *float64 `json:"radiusM,omitempty"`
}

// EmergencyRollEntry mirrors EmergencyRollEntry from src/types/index.ts.
type EmergencyRollEntry struct {
	WorkerID        string   `json:"workerId"`
	WorkerName      string   `json:"workerName"`
	ShelterID       string   `json:"shelterId"`
	ShelterLabel    string   `json:"shelterLabel"`
	State           string   `json:"state"`
	Phone           bool     `json:"phone"`
	AckSimSec       *float64 `json:"ackSimSec,omitempty"`
	ShelteredSimSec *float64 `json:"shelteredSimSec,omitempty"`
	FromX           float64  `json:"fromX"`
	FromY           float64  `json:"fromY"`
}

// Emergency mirrors Emergency from src/types/index.ts.
type Emergency struct {
	ID                 string               `json:"id"`
	Kind               string               `json:"kind"`
	Label              string               `json:"label"`
	Zone               EmergencyZone        `json:"zone"`
	Reason             string               `json:"reason,omitempty"`
	DeclaredSimSec     float64              `json:"declaredSimSec"`
	AllShelteredSimSec *float64             `json:"allShelteredSimSec,omitempty"`
	ClearedSimSec      *float64             `json:"clearedSimSec,omitempty"`
	Roll               []EmergencyRollEntry `json:"roll"`
	HeldTasks          *int                 `json:"heldTasks,omitempty"`
}

// CascadeProposal mirrors CascadeProposal from src/types/index.ts.
type CascadeProposal struct {
	WorkerID      string  `json:"workerId"`
	WorkerName    string  `json:"workerName"`
	LowTaskID     string  `json:"lowTaskId"`
	LowStandLabel string  `json:"lowStandLabel"`
	ProgressPct   float64 `json:"progressPct"`
	EtaMinutes    float64 `json:"etaMinutes"`
	RepairStarted *bool   `json:"repairStarted,omitempty"`
}

// MccProcedures mirrors { m, o } in MccReview and DeferredDefect.
type MccProcedures struct {
	M bool `json:"m"`
	O bool `json:"o"`
}

// MccProposal mirrors MccReview.proposal.
type MccProposal struct {
	Decision string `json:"decision"`
	Reason   string `json:"reason"`
}

// MccReview mirrors MccReview from src/types/index.ts.
type MccReview struct {
	Phase           string         `json:"phase"`
	InspectSec      float64        `json:"inspectSec"`
	WaitSec         float64        `json:"waitSec"`
	Finding         string         `json:"finding,omitempty"`
	FindingBy       string         `json:"findingBy,omitempty"`
	FindingNote     string         `json:"findingNote,omitempty"`
	FindingAtSimSec *float64       `json:"findingAtSimSec,omitempty"`
	Proposal        *MccProposal   `json:"proposal,omitempty"`
	Decision        string         `json:"decision,omitempty"`
	DecidedBy       string         `json:"decidedBy,omitempty"`
	DecidedAtSimSec *float64       `json:"decidedAtSimSec,omitempty"`
	Comment         string         `json:"comment,omitempty"`
	MelRef          string         `json:"melRef,omitempty"`
	Procedures      *MccProcedures `json:"procedures,omitempty"`
	Placard         *bool          `json:"placard,omitempty"`
	DueAtMs         *int64         `json:"dueAtMs,omitempty"`
	PartName        string         `json:"partName,omitempty"`
}

// DeferredDefect mirrors DeferredDefect from src/types/index.ts.
type DeferredDefect struct {
	ID             string        `json:"id"`
	TaskID         string        `json:"taskId"`
	TailNumber     string        `json:"tailNumber,omitempty"`
	AircraftType   string        `json:"aircraftType"`
	StandLabel     string        `json:"standLabel"`
	FaultID        string        `json:"faultId,omitempty"`
	ATA            string        `json:"ata,omitempty"`
	DefectLabel    string        `json:"defectLabel"`
	Mel            string        `json:"mel"`
	MelRef         string        `json:"melRef"`
	Procedures     MccProcedures `json:"procedures"`
	Placard        bool          `json:"placard"`
	PartName       string        `json:"partName,omitempty"`
	Comment        string        `json:"comment,omitempty"`
	OpenedAtSimSec float64       `json:"openedAtSimSec"`
	OpenedAtMs     int64         `json:"openedAtMs"`
	DueAtMs        int64         `json:"dueAtMs"`
	DecidedBy      string        `json:"decidedBy"`
}

// CourierCargo mirrors Courier.cargo from src/services/partsLogistics.ts:
// the position the shuttle is carrying and the stand it is heading to.
type CourierCargo struct {
	PartName   string `json:"partName"`
	StandLabel string `json:"standLabel"`
}

// Courier mirrors Courier from src/services/partsLogistics.ts.
type Courier struct {
	ID                  string        `json:"id"`
	Label               string        `json:"label"`
	StoreID             string        `json:"storeId"`
	X                   float64       `json:"x"`
	Y                   float64       `json:"y"`
	Status              string        `json:"status"`
	TaskID              string        `json:"taskId,omitempty"`
	PathWaypoints       []Point       `json:"pathWaypoints,omitempty"`
	CurrentSegmentIndex *int          `json:"currentSegmentIndex,omitempty"`
	SpeedPctPerSimSec   *float64      `json:"speedPctPerSimSec,omitempty"`
	LoadSecRemaining    *float64      `json:"loadSecRemaining,omitempty"`
	LoadTotalSec        *float64      `json:"loadTotalSec,omitempty"`
	LoadAtIndex         *int          `json:"loadAtIndex,omitempty"`
	Cargo               *CourierCargo `json:"cargo,omitempty"`
}

// TaskApproval mirrors OtoTask.approval.
type TaskApproval struct {
	By       string  `json:"by"`
	Device   string  `json:"device,omitempty"`
	AtSimSec float64 `json:"atSimSec"`
	Edited   bool    `json:"edited"`
	CrewSize int     `json:"crewSize"`
}

// TaskActor mirrors OtoTask.createdBy.
type TaskActor struct {
	Login  string `json:"login"`
	Role   string `json:"role,omitempty"`
	Device string `json:"device,omitempty"`
}

// TaskCloseApproval mirrors OtoTask.closeApproval.
type TaskCloseApproval struct {
	By       string  `json:"by"`
	Device   string  `json:"device,omitempty"`
	AtSimSec float64 `json:"atSimSec"`
	Note     string  `json:"note,omitempty"`
}

// RemovedWorker mirrors OtoTask.removedWorkers items.
type RemovedWorker struct {
	WorkerID   string  `json:"workerId"`
	WorkerName string  `json:"workerName"`
	Reason     string  `json:"reason"`
	AtSimSec   float64 `json:"atSimSec"`
}

// EmergencyPause mirrors OtoTask.emergencyPauses items.
type EmergencyPause struct {
	FromSimSec float64 `json:"fromSimSec"`
	ToSimSec   float64 `json:"toSimSec"`
	Label      string  `json:"label"`
}

// OtoTask mirrors OtoTask from src/types/index.ts.
type OtoTask struct {
	ExternalRef              string             `json:"externalRef,omitempty"`
	Flight                   string             `json:"flight,omitempty"`
	RequestID                string             `json:"requestId,omitempty"`
	ID                       string             `json:"id"`
	Part                     *TaskPart          `json:"part,omitempty"`
	Tool                     *TaskPart          `json:"tool,omitempty"`
	PartPlan                 *PartPlan          `json:"partPlan,omitempty"`
	StandID                  string             `json:"standId"`
	StandLabel               string             `json:"standLabel"`
	AircraftType             string             `json:"aircraftType"`
	TailNumber               string             `json:"tailNumber,omitempty"`
	PinnedWorkerID           string             `json:"pinnedWorkerId,omitempty"`
	OverrideReason           string             `json:"overrideReason,omitempty"`
	AwaitingApproval         *bool              `json:"awaitingApproval,omitempty"`
	Approval                 *TaskApproval      `json:"approval,omitempty"`
	CreatedBy                *TaskActor         `json:"createdBy,omitempty"`
	AlgoDurationMs           *float64           `json:"algoDurationMs,omitempty"`
	CascadeProposal          *CascadeProposal   `json:"cascadeProposal,omitempty"`
	CascadeApprovedWorkerID  string             `json:"cascadeApprovedWorkerId,omitempty"`
	CascadeDeclinedWorkerIds []string           `json:"cascadeDeclinedWorkerIds,omitempty"`
	CategoryCode             string             `json:"categoryCode"`
	CategoryLabel            string             `json:"categoryLabel"`
	DefectLabel              string             `json:"defectLabel,omitempty"`
	FaultID                  string             `json:"faultId,omitempty"`
	Specialization           string             `json:"specialization,omitempty"`
	RequiredVehicle          string             `json:"requiredVehicle,omitempty"`
	NoVehicle                *bool              `json:"noVehicle,omitempty"`
	NoRoute                  *bool              `json:"noRoute,omitempty"`
	Priority                 string             `json:"priority"`
	BasePriority             string             `json:"basePriority,omitempty"`
	PriorityLog              []PriorityChange   `json:"priorityLog,omitempty"`
	CancelledAtSimSec        *float64           `json:"cancelledAtSimSec,omitempty"`
	CancelReason             string             `json:"cancelReason,omitempty"`
	Status                   string             `json:"status"`
	AwaitingCloseAtSimSec    *float64           `json:"awaitingCloseAtSimSec,omitempty"`
	CloseApproval            *TaskCloseApproval `json:"closeApproval,omitempty"`
	EngineerNote             string             `json:"engineerNote,omitempty"`
	RequiredCrew             *[]CrewRequirement `json:"requiredCrew,omitempty"`
	Crew                     []TaskCrewMember   `json:"crew"`
	ArrivedCount             int                `json:"arrivedCount"`
	MaxEtaMinutes            float64            `json:"maxEtaMinutes"`
	TransitProgressPct       *float64           `json:"transitProgressPct,omitempty"`
	IntuitiveEtaMinutes      *float64           `json:"intuitiveEtaMinutes,omitempty"`
	IntuitiveDistanceMeters  *float64           `json:"intuitiveDistanceMeters,omitempty"`
	SlaLimitMinutes          float64            `json:"slaLimitMinutes"`
	WithinSla                bool               `json:"withinSla"`
	Escalation               *Escalation        `json:"escalation,omitempty"`
	RemovedWorkers           []RemovedWorker    `json:"removedWorkers,omitempty"`
	CreatedAt                string             `json:"createdAt"`
	ElapsedQueueSec          *float64           `json:"elapsedQueueSec,omitempty"`
	ElapsedTransitSec        *float64           `json:"elapsedTransitSec,omitempty"`
	ElapsedWorkSec           float64            `json:"elapsedWorkSec"`
	TargetWorkSec            float64            `json:"targetWorkSec"`
	ReservedWorkerID         string             `json:"reservedWorkerId,omitempty"`
	WaitingReason            string             `json:"waitingReason,omitempty"`
	EmergencyHold            *bool              `json:"emergencyHold,omitempty"`
	PartHold                 *bool              `json:"partHold,omitempty"`
	EmergencyPauseSec        *float64           `json:"emergencyPauseSec,omitempty"`
	EmergencyPauses          []EmergencyPause   `json:"emergencyPauses,omitempty"`
	ReportedAtSimSec         *float64           `json:"reportedAtSimSec,omitempty"`
	CreatedAtSimSec          *float64           `json:"createdAtSimSec,omitempty"`
	StartedAtSimSec          *float64           `json:"startedAtSimSec,omitempty"`
	ArrivedAtSimSec          *float64           `json:"arrivedAtSimSec,omitempty"`
	WorkStartedAtSimSec      *float64           `json:"workStartedAtSimSec,omitempty"`
	CompletedAtSimSec        *float64           `json:"completedAtSimSec,omitempty"`
	CompletedAtMs            *int64             `json:"completedAtMs,omitempty"`
	ATA                      string             `json:"ata,omitempty"`
	Mel                      string             `json:"mel,omitempty"`
	Mcc                      *MccReview         `json:"mcc,omitempty"`
	Closure                  string             `json:"closure,omitempty"`
	ScriptedFinding          string             `json:"scriptedFinding,omitempty"`
	IsEmergency              *bool              `json:"isEmergency,omitempty"`
	DayPart                  string             `json:"dayPart,omitempty"`
	PaidSec                  *float64           `json:"paidSec,omitempty"`
	NightPaidSec             *float64           `json:"nightPaidSec,omitempty"`
}

// DispatchStat mirrors DispatchStat from src/types/index.ts.
type DispatchStat struct {
	TaskID                      string   `json:"taskId"`
	StandLabel                  string   `json:"standLabel"`
	CategoryCode                string   `json:"categoryCode"`
	DefectLabel                 string   `json:"defectLabel,omitempty"`
	IntuitiveEtaMinutes         float64  `json:"intuitiveEtaMinutes"`
	SystemEtaMinutes            float64  `json:"systemEtaMinutes"`
	IntuitiveDistanceMeters     float64  `json:"intuitiveDistanceMeters"`
	SystemDistanceMeters        float64  `json:"systemDistanceMeters"`
	SavedMinutes                float64  `json:"savedMinutes"`
	Within15                    bool     `json:"within15"`
	BaselineWithin15            bool     `json:"baselineWithin15"`
	CrewSize                    *int     `json:"crewSize,omitempty"`
	AuditOK                     *bool    `json:"auditOk,omitempty"`
	FastestAvailableEta         *float64 `json:"fastestAvailableEta,omitempty"`
	CandidateCount              *int     `json:"candidateCount,omitempty"`
	IntuitiveInadmissible       *bool    `json:"intuitiveInadmissible,omitempty"`
	IntuitiveInadmissibleReason string   `json:"intuitiveInadmissibleReason,omitempty"`
	AlgoDurationMs              *float64 `json:"algoDurationMs,omitempty"`
	CreatedAt                   string   `json:"createdAt"`
}

// BoardOption mirrors BoardOption from src/services/decisionBoard.ts.
type BoardOption struct {
	WorkerID string   `json:"workerId"`
	Name     string   `json:"name"`
	Category string   `json:"category"`
	EtaMin   *float64 `json:"etaMin"`
	Kind     string   `json:"kind"`
	Note     string   `json:"note"`
	Usable   bool     `json:"usable"`
}

// BoardRow mirrors BoardRow from src/services/decisionBoard.ts.
type BoardRow struct {
	TaskID       string           `json:"taskId"`
	StandID      string           `json:"standId"`
	StandLabel   string           `json:"standLabel"`
	AircraftType string           `json:"aircraftType"`
	DefectLabel  string           `json:"defectLabel"`
	Priority     string           `json:"priority"`
	Rank         int              `json:"rank"`
	Stage        string           `json:"stage"`
	SlaLeftMin   *float64         `json:"slaLeftMin"`
	EtaMin       *float64         `json:"etaMin"`
	Crew         []string         `json:"crew"`
	Risk         string           `json:"risk"`
	LateMin      float64          `json:"lateMin"`
	Backup       *BoardOption     `json:"backup"`
	Why          string           `json:"why"`
	Options      []BoardOption    `json:"options"`
	Cascade      *CascadeProposal `json:"cascade,omitempty"`
}

// DecisionBoard mirrors DecisionBoard from src/services/decisionBoard.ts.
type DecisionBoard struct {
	AtSimSec float64    `json:"atSimSec"`
	Rows     []BoardRow `json:"rows"`
	Late     int        `json:"late"`
	Tight    int        `json:"tight"`
	Paused   int        `json:"paused"`
}
