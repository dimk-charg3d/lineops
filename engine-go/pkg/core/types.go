package core

import "time"

// CategoryCode категория допуска инженера (EASA Part-66 / ФАП-147)
type CategoryCode string

const (
	CatB1 CategoryCode = "B1" // Механика, двигатели, планер
	CatB2 CategoryCode = "B2" // Авионика, радиооборудование, электрика
	CatA  CategoryCode = "A"  // Линейный техник (простые работы, межполётное ТО)
)

// ValidCategory известна ли категория
func ValidCategory(c CategoryCode) bool { return c == CatB1 || c == CatB2 || c == CatA }

// TaskPriority приоритет вызова
type TaskPriority string

const (
	PriorityAOG     TaskPriority = "AOG"     // Aircraft On Ground — борт задержан, наивысший приоритет
	PriorityURGENT  TaskPriority = "URGENT"  // Срочный вызов перед вылетом
	PriorityROUTINE TaskPriority = "ROUTINE" // Плановое оперативное ТО
)

// ValidPriority известен ли приоритет
func ValidPriority(p TaskPriority) bool {
	return p == PriorityAOG || p == PriorityURGENT || p == PriorityROUTINE
}

// PriorityMode как приоритет вызова соотносится с нормативом (priorityMode регламента в TS)
type PriorityMode string

const (
	// PriorityFirst AOG важнее всего: занимает людей, даже если сам в норматив не успевает
	PriorityFirst PriorityMode = "PRIORITY"
	// SLAFirst вызов, который успевает в норматив, не уступает AOG, который не успевает
	SLAFirst PriorityMode = "SLA_FIRST"
)

// WorkerStatus статус инженера
type WorkerStatus string

const (
	StatusAvailable WorkerStatus = "AVAILABLE" // Свободен
	StatusEnRoute   WorkerStatus = "EN_ROUTE"  // В пути к борту
	StatusOnSite    WorkerStatus = "ON_SITE"   // У борта: ждёт бригаду или работает
	StatusReturning WorkerStatus = "RETURNING" // Возвращается на базу (может принять вызов)
	StatusOnBreak   WorkerStatus = "ON_BREAK"  // Перерыв
)

// TaskStatus состояние вызова
type TaskStatus string

const (
	TaskWaiting    TaskStatus = "WAITING"     // Бригада набрана не полностью
	TaskAssigned   TaskStatus = "ASSIGNED"    // Бригада набрана и едет к борту
	TaskInProgress TaskStatus = "IN_PROGRESS" // Бригада на месте, идут работы
	TaskDone       TaskStatus = "DONE"
	TaskCancelled  TaskStatus = "CANCELLED"
)

// WeatherMode погодные условия перрона (режимы TS-ядра)
type WeatherMode string

const (
	WeatherClear    WeatherMode = "CLEAR"
	WeatherRain     WeatherMode = "RAIN"
	WeatherBlizzard WeatherMode = "BLIZZARD"
	WeatherIce      WeatherMode = "ICE"
	WeatherFog      WeatherMode = "FOG"
)

// Point координаты на карте перрона в процентах поля (1 ед. X = 40 м, 1 ед. Y = 28 м)
type Point struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
}

// Worker сотрудник ОТО
type Worker struct {
	ID             string       `json:"id"`
	Name           string       `json:"name"`
	CategoryCode   CategoryCode `json:"categoryCode"`
	AircraftTypes  []string     `json:"aircraftTypes,omitempty"` // пусто — допуск на все типы
	Status         WorkerStatus `json:"status"`
	Position       Point        `json:"position"`
	BaseID         string       `json:"baseId,omitempty"`
	CurrentTaskID  string       `json:"currentTaskId,omitempty"`
	ShiftTasksDone int          `json:"shiftTasksDone"` // закрытые вызовы — для распределения нагрузки
	HasVehicle     bool         `json:"hasVehicle"`

	// Движение к борту: путевые точки, время в пути и сколько уже пройдено, мин
	Route       []Point `json:"route,omitempty"`
	RouteMin    float64 `json:"routeMin,omitempty"`
	ProgressMin float64 `json:"progressMin,omitempty"`

	// Усталость и перерывы (FRMS)
	FatigueScore       float64 `json:"fatigueScore,omitempty"`       // 0.0 .. 1.0
	ConsecutiveWorkMin float64 `json:"consecutiveWorkMin,omitempty"` // непрерывная работа без перерыва, мин
	TotalWorkMin       float64 `json:"totalWorkMin,omitempty"`       // всего отработано за смену, мин
	BreakRemainingMin  float64 `json:"breakRemainingMin,omitempty"`  // остаток времени текущего перерыва, мин
	NeedsRest          bool    `json:"needsRest,omitempty"`          // флаг необходимости перерыва
	IsReserve          bool    `json:"isReserve,omitempty"`          // сотрудник находится в оперативном резерве
}

// CrewRequirement состав бригады по главе ATA
type CrewRequirement struct {
	CategoryCode CategoryCode `json:"categoryCode"`
	Count        int          `json:"count"`
}

// CrewMember назначенный в бригаду
type CrewMember struct {
	WorkerID     string       `json:"workerId"`
	CategoryCode CategoryCode `json:"categoryCode"` // категория слота, а не сотрудника
	Arrived      bool         `json:"arrived"`
}

// OtoTask вызов на оперативное ТО
type OtoTask struct {
	ID           string            `json:"id"`
	AircraftTail string            `json:"aircraftTail,omitempty"`
	AircraftType string            `json:"aircraftType,omitempty"`
	StandID      string            `json:"standId"`
	Priority     TaskPriority      `json:"priority"`
	CategoryCode CategoryCode      `json:"categoryCode"`
	ATACode      string            `json:"ataCode,omitempty"`
	Description  string            `json:"description,omitempty"`
	RequiredCrew []CrewRequirement `json:"requiredCrew,omitempty"`
	CreatedAt    time.Time         `json:"createdAt"`
	SLALimitMin  float64           `json:"slaLimitMin"` // норматив прибытия, обычно 15 мин
	WorkMin      float64           `json:"workMin"`     // длительность работ в ясную погоду

	Status      TaskStatus   `json:"status"`
	Crew        []CrewMember `json:"crew,omitempty"`
	ArrivedAt   *time.Time   `json:"arrivedAt,omitempty"`
	ArrivalMin  float64      `json:"arrivalMin,omitempty"` // от вызова до прибытия бригады
	SLABreached bool         `json:"slaBreached,omitempty"`
	WorkLeftMin float64      `json:"workLeftMin,omitempty"`
	CompletedAt *time.Time   `json:"completedAt,omitempty"`

	ReservedWorkerID string      `json:"reservedWorkerId,omitempty"` // пред-резерв сотрудника (lookahead)
	ElapsedQueueMin  float64     `json:"elapsedQueueMin,omitempty"`  // время ожидания в очереди, мин
	Escalation       *Escalation `json:"escalation,omitempty"`       // эскалация начальнику смены
}

// Requirements состав бригады: без requiredCrew — один специалист категории вызова
func (t *OtoTask) Requirements() []CrewRequirement {
	if len(t.RequiredCrew) > 0 {
		return t.RequiredCrew
	}
	return []CrewRequirement{{CategoryCode: t.CategoryCode, Count: 1}}
}

// OpenSlots категории слотов, на которые ещё никто не назначен
func (t *OtoTask) OpenSlots() []CategoryCode {
	taken := map[CategoryCode]int{}
	for _, m := range t.Crew {
		taken[m.CategoryCode]++
	}
	var out []CategoryCode
	for _, r := range t.Requirements() {
		for i := taken[r.CategoryCode]; i < r.Count; i++ {
			out = append(out, r.CategoryCode)
		}
		taken[r.CategoryCode] -= min(taken[r.CategoryCode], r.Count)
	}
	return out
}

// AssignedMember кандидат или назначенный на слот
type AssignedMember struct {
	WorkerID     string       `json:"workerId"`
	WorkerName   string       `json:"workerName"`
	CategoryCode CategoryCode `json:"categoryCode"`
	EtaMinutes   float64      `json:"etaMinutes"`
	ViaParkingID string       `json:"viaParkingId,omitempty"`
	Route        []Point      `json:"route,omitempty"`
}

// ChoiceAudit проверка назначения: лучше выбранного никого не было
type ChoiceAudit struct {
	OK             bool    `json:"ok"`
	ChosenETA      float64 `json:"chosenEta"`
	BestETA        float64 `json:"bestEta"`
	BestWorkerName string  `json:"bestWorkerName,omitempty"`
	CandidateCount int     `json:"candidateCount"`
}

// DispatchAssignment назначение на слот вызова
type DispatchAssignment struct {
	TaskID         string         `json:"taskId"`
	SlotIndex      int            `json:"slotIndex"`
	RequiredCat    CategoryCode   `json:"requiredCat"`
	AssignedWorker AssignedMember `json:"assignedWorker"`
	Audit          ChoiceAudit    `json:"audit"`
}

// DispatchPlan план назначений на очередь вызовов
type DispatchPlan struct {
	Assignments []DispatchAssignment   `json:"assignments"`
	Unassigned  []string               `json:"unassignedTaskIds"`     // вызовы, где хотя бы один слот пуст
	Escalations map[string]*Escalation `json:"escalations,omitempty"` // эскалации начальнику смены по неназначенным задачам
	TotalCost   float64                `json:"totalCost"`
	DurationMs  float64                `json:"durationMs"`
}
