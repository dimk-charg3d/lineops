package engine

import (
	"encoding/json"
	"fmt"
	"math"
	"math/rand"
	"sync"
	"time"
)

// Options configures clock and random sources on an Engine.
type Options struct {
	Now  func() time.Time
	Rand func() float64
}

// EngineEvent is an outbound event emitted by Advance or Dispatch.
type EngineEvent struct {
	Type       string         `json:"type"`
	Message    string         `json:"message,omitempty"`
	DurationMs int            `json:"durationMs,omitempty"`
	SimSec     float64        `json:"simSec,omitempty"`
	Kind       string         `json:"kind,omitempty"`
	TaskID     string         `json:"taskId,omitempty"`
	WorkerID   string         `json:"workerId,omitempty"`
	WorkerName string         `json:"workerName,omitempty"`
	StandLabel string         `json:"standLabel,omitempty"`
	From       string         `json:"from,omitempty"`
	To         string         `json:"to,omitempty"`
	By         string         `json:"by,omitempty"`
	Data       map[string]any `json:"data,omitempty"`
	Stat       *DispatchStat  `json:"stat,omitempty"`
	Task       *OtoTask       `json:"task,omitempty"`
	Plan       *PartPlan      `json:"plan,omitempty"`
}

type gpsFixRecord struct {
	X         float64
	Y         float64
	AccuracyM float64
	Relative  bool
	AtSimSec  float64
	AtMs      int64
}

// Engine holds a live, thread-safe ShiftEngine instance compatible with TS.
type Engine struct {
	mu             sync.RWMutex
	snapshot       Snapshot
	events         []EngineEvent
	now            func() time.Time
	rand           func() float64
	gpsFixes       map[string]gpsFixRecord
	slaWarned      map[string]bool
	slaBreached    map[string]bool
	standByID      map[string]Stand
	closureSeq     int
	emergencySeq   int
	deferredSeq    int
	seq            int
	notifyAccumSec float64
	version        int64

	baseShiftStartHour float64
	airportKey         string
	airports           map[string]AirfieldSnapshot
	airportOrder       []string
	roster             rosterState
	transitCache       map[string]float64
	pendingAogRaises   []pendingAogRaise
	closureConnHeld    map[string]bool
}

func newEngine(snap Snapshot) *Engine {
	e := &Engine{
		snapshot:        snap,
		now:             time.Now,
		rand:            rand.Float64,
		gpsFixes:        make(map[string]gpsFixRecord),
		slaWarned:       make(map[string]bool),
		slaBreached:     make(map[string]bool),
		standByID:       make(map[string]Stand),
		airports:        make(map[string]AirfieldSnapshot),
		transitCache:    make(map[string]float64),
		closureConnHeld: make(map[string]bool),
	}
	e.ensureDefaults()
	e.baseShiftStartHour = 6
	e.airportKey = airportKeyOf(e.snapshot.State.AirfieldMode, e.snapshot.State.CustomElements, e.snapshot.State.CustomConnections)
	e.initAirportState()
	e.closureSeq = len(e.snapshot.State.Closures)
	e.emergencySeq = len(e.snapshot.State.EmergencyLog)
	if e.snapshot.State.Emergency != nil {
		e.emergencySeq++
	}
	for _, d := range e.snapshot.State.DeferredDefects {
		n := 0
		for _, r := range d.ID {
			if r >= '0' && r <= '9' {
				n = n*10 + int(r-'0')
			}
		}
		if n > e.deferredSeq {
			e.deferredSeq = n
		}
	}
	e.rebuildStandIndex()
	return e
}

func (e *Engine) ensureDefaults() {
	s := &e.snapshot.State
	if s.SimSpeed <= 0 {
		s.SimSpeed = 1
	}
	if s.WeatherMode == "" {
		s.WeatherMode = "CLEAR"
	}
	if s.DayPart == "" {
		s.DayPart = "DAY"
	}
	if s.AirfieldMode == "" {
		s.AirfieldMode = "SVO"
	}
	if s.Workers == nil {
		s.Workers = []Worker{}
	}
	if s.Tasks == nil {
		s.Tasks = []OtoTask{}
	}
	if s.ArchivedTasks == nil {
		s.ArchivedTasks = []OtoTask{}
	}
	if s.AllHistoricalTasks == nil {
		s.AllHistoricalTasks = []OtoTask{}
	}
	if s.Notifications == nil {
		s.Notifications = []CrewNotification{}
	}
	if s.Closures == nil {
		s.Closures = []Closure{}
	}
	if s.EmergencyLog == nil {
		s.EmergencyLog = []Emergency{}
	}
	if s.DeferredDefects == nil {
		s.DeferredDefects = []DeferredDefect{}
	}
	if s.DispatchStats == nil {
		s.DispatchStats = []DispatchStat{}
	}
	if s.ManualAckWorkerIds == nil {
		s.ManualAckWorkerIds = []string{}
	}
	if s.CustomElements == nil {
		s.CustomElements = []AirportElement{}
	}
	if s.CustomConnections == nil {
		s.CustomConnections = []AirportConnection{}
	}
	if s.Couriers == nil {
		s.Couriers = []Courier{}
	}
	if s.Phantoms == nil {
		s.Phantoms = []Stand{}
	}
	if s.Requests == nil {
		s.Requests = []DefectRequest{}
	}
	if s.CustomFaults == nil {
		s.CustomFaults = []CustomFaultType{}
	}
	if len(s.FaultCatalog.Custom) == 0 && len(s.FaultCatalog.Overrides) == 0 && len(s.CustomFaults) > 0 {
		custom := make([]json.RawMessage, 0, len(s.CustomFaults))
		for _, c := range s.CustomFaults {
			entry := map[string]any{
				"id": c.ID, "name": c.Name, "ata": c.ATA, "category": c.CategoryCode,
				"requiredCrew": []any{map[string]any{"categoryCode": c.CategoryCode, "count": 1}},
				"priority":     "URGENT", "specialization": "авиатехник", "workSec": 600.0,
				"part": nil, "action": "Проверка по замечанию, неисправность устранена.",
			}
			if raw, err := json.Marshal(entry); err == nil {
				custom = append(custom, raw)
			}
		}
		s.FaultCatalog = normalizeFaultCatalogState(FaultCatalogState{Overrides: map[string]json.RawMessage{}, Custom: custom})
	}
	if s.FaultCatalog.Overrides == nil {
		s.FaultCatalog.Overrides = map[string]json.RawMessage{}
	}
	if s.FaultCatalog.Custom == nil {
		s.FaultCatalog.Custom = []json.RawMessage{}
	}
	if s.Regulation.Algorithm == "" && s.Regulation.DispatchMode == "" && s.Regulation.SlaMinutes == 0 && s.Regulation.WalkKmH == 0 {
		s.Regulation = defaultRegulation()
	}
	if s.ShiftStartHour == 0 {
		s.ShiftStartHour = 6
	}
	if s.DayPart == "" {
		s.DayPart = dayPartAt(s.ShiftStartHour, s.SimClockSec)
	}
	if s.WeatherSpeeds.PedestrianKmH <= 0 {
		s.WeatherSpeeds = weatherSpeedsFor(s.WeatherMode, s.DayPart, s.Regulation)
	}
}

// dayPartAt mirrors dayPartAt() from src/core/dayPart.ts.
func dayPartAt(shiftStartHour, simClockSec float64) string {
	const daySec = 24 * 3600.0
	sec := math.Mod(shiftStartHour*3600+simClockSec, daySec)
	if sec < 0 {
		sec += daySec
	}
	h := sec / 3600
	if h >= 22 || h < 6 {
		return "NIGHT"
	}
	return "DAY"
}

// SetOptions updates the clock and random functions used by the engine.
func (e *Engine) SetOptions(opts Options) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if opts.Now != nil {
		e.now = opts.Now
	}
	if opts.Rand != nil {
		e.rand = opts.Rand
	}
	return nil
}

func cloneSlice[T any](s []T) []T {
	if s == nil {
		return []T{}
	}
	out := make([]T, len(s))
	copy(out, s)
	return out
}

// State returns a snapshot-safe copy of EngineState (ShiftEngine.getState()).
//
// The copy must be deep: workers/tasks carry nested pointers and slices
// (GPS, awaitingAck, crew, part plans) that Advance() mutates on the host tick
// goroutine while HTTP handlers marshal the returned state. A shallow slice
// copy left those nested values shared and the race detector caught a real
// read/write race between followGps() and json.Marshal. Marshal under the
// read lock, then unmarshal into an independent value.
func (e *Engine) State() State {
	st, _ := e.stateCopy(false)
	return st
}

// TickState returns a state copy for the per-tick consumers (event feed, SLA
// audit, compact tick) together with the engine version it was taken at.
// Archived/all-historical task lists are intentionally omitted: nothing on the
// tick path reads them, while they grow with every completed call and dominate
// the JSON deep-copy cost.
func (e *Engine) TickState() (State, int64) {
	return e.stateCopy(true)
}

func (e *Engine) stateCopy(skipHistory bool) (State, int64) {
	e.mu.RLock()
	version := e.version
	board := e.decisionBoard()
	snap := e.snapshot.State
	if skipHistory {
		snap.ArchivedTasks = nil
		snap.AllHistoricalTasks = nil
	}
	raw, err := json.Marshal(snap)
	e.mu.RUnlock()
	if err != nil {
		return State{}, version
	}
	var st State
	if err := json.Unmarshal(raw, &st); err != nil {
		return State{}, version
	}
	st.DecisionBoard = board
	if !skipHistory && st.FaultCatalog.Custom != nil {
		derived := make([]CustomFaultType, 0, len(st.FaultCatalog.Custom))
		for _, raw := range st.FaultCatalog.Custom {
			var item struct {
				ID       string `json:"id"`
				Name     string `json:"name"`
				ATA      string `json:"ata"`
				Category string `json:"category"`
			}
			if json.Unmarshal(raw, &item) == nil {
				derived = append(derived, CustomFaultType{ID: item.ID, Name: item.Name, ATA: item.ATA, CategoryCode: item.Category})
			}
		}
		st.CustomFaults = derived
	}
	return st, version
}

// Snapshot returns a copy of the full EngineSnapshot.
func (e *Engine) Snapshot() Snapshot {
	e.mu.RLock()
	board := e.decisionBoard()
	raw, err := json.Marshal(e.snapshot)
	e.mu.RUnlock()
	if err != nil {
		return e.snapshot
	}
	var out Snapshot
	_ = json.Unmarshal(raw, &out)
	out.State.DecisionBoard = board
	return out
}

// Events returns a copy of pending EngineEvents without draining them.
func (e *Engine) Events() []EngineEvent {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return append([]EngineEvent(nil), e.events...)
}

// DrainEvents returns and clears pending EngineEvents.
func (e *Engine) DrainEvents() []EngineEvent {
	e.mu.Lock()
	defer e.mu.Unlock()
	out := append([]EngineEvent(nil), e.events...)
	e.events = nil
	return out
}

// Version returns the monotonic mutation counter.
func (e *Engine) Version() int64 {
	e.mu.RLock()
	defer e.mu.RUnlock()
	return e.version
}

func (e *Engine) touch() {
	e.version++
}

func (e *Engine) emit(ev EngineEvent) {
	e.events = append(e.events, ev)
}

func (e *Engine) toast(message string, durationMs int) {
	if durationMs <= 0 {
		durationMs = 4000
	}
	e.emit(EngineEvent{Type: "toast", Message: message, DurationMs: durationMs})
}

func (e *Engine) nextID(prefix string) string {
	e.seq++
	return fmt.Sprintf("%s-%d-%d", prefix, int(e.snapshot.State.SimClockSec), e.seq)
}

func (e *Engine) syncDayPart() {
	s := &e.snapshot.State
	hour := math.Mod(s.ShiftStartHour+s.SimClockSec/3600.0, 24.0)
	if hour < 0 {
		hour += 24
	}
	next := "DAY"
	if hour >= 22 || hour < 6 {
		next = "NIGHT"
	}
	if next != s.DayPart {
		s.DayPart = next
		s.WeatherSpeeds = weatherSpeedsFor(s.WeatherMode, s.DayPart, s.Regulation)
		e.snapshot.WeatherSpeeds = s.WeatherSpeeds
	}
}

func dayPartWorkFactor(dayPart string) float64 {
	if dayPart == "NIGHT" {
		return 1.15
	}
	return 1.0
}

func walkFactorOf(w Worker, reg Regulation) float64 {
	if w.WalkKmH == nil || *w.WalkKmH <= 0 {
		return 1.0
	}
	base := reg.WalkKmH
	if base <= 0 {
		base = 5.0
	}
	return *w.WalkKmH / base
}
