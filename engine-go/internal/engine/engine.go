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
}

func newEngine(snap Snapshot) *Engine {
	e := &Engine{
		snapshot:    snap,
		now:         time.Now,
		rand:        rand.Float64,
		gpsFixes:    make(map[string]gpsFixRecord),
		slaWarned:   make(map[string]bool),
		slaBreached: make(map[string]bool),
		standByID:   make(map[string]Stand),
	}
	e.ensureDefaults()
	e.closureSeq = len(e.snapshot.State.Closures)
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
		s.AirfieldMode = "VDNKH"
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
	if s.WeatherSpeeds.PedestrianKmH <= 0 {
		s.WeatherSpeeds = weatherSpeedsFor(s.WeatherMode, s.DayPart, s.Regulation)
	}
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
func (e *Engine) State() State {
	e.mu.RLock()
	defer e.mu.RUnlock()
	st := e.snapshot.State
	st.Workers = cloneSlice(st.Workers)
	st.Tasks = cloneSlice(st.Tasks)
	st.ArchivedTasks = cloneSlice(st.ArchivedTasks)
	st.AllHistoricalTasks = cloneSlice(st.AllHistoricalTasks)
	st.Notifications = cloneSlice(st.Notifications)
	st.Closures = cloneSlice(st.Closures)
	st.EmergencyLog = cloneSlice(st.EmergencyLog)
	st.DeferredDefects = cloneSlice(st.DeferredDefects)
	st.DispatchStats = cloneSlice(st.DispatchStats)
	st.ManualAckWorkerIds = cloneSlice(st.ManualAckWorkerIds)
	st.VehiclePool = cloneSlice(st.VehiclePool)
	st.CustomElements = cloneSlice(st.CustomElements)
	st.CustomConnections = cloneSlice(st.CustomConnections)
	st.Couriers = cloneSlice(st.Couriers)
	st.Phantoms = cloneSlice(st.Phantoms)
	st.Requests = cloneSlice(st.Requests)
	st.CustomFaults = cloneSlice(st.CustomFaults)
	st.FaultCatalog.Custom = cloneSlice(st.FaultCatalog.Custom)
	if st.FaultCatalog.Overrides != nil {
		overrides := make(map[string]json.RawMessage, len(st.FaultCatalog.Overrides))
		for id, raw := range st.FaultCatalog.Overrides {
			overrides[id] = append(json.RawMessage(nil), raw...)
		}
		st.FaultCatalog.Overrides = overrides
	}
	return st
}

// Snapshot returns a copy of the full EngineSnapshot.
func (e *Engine) Snapshot() Snapshot {
	e.mu.RLock()
	defer e.mu.RUnlock()
	raw, err := json.Marshal(e.snapshot)
	if err != nil {
		return e.snapshot
	}
	var out Snapshot
	_ = json.Unmarshal(raw, &out)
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
		durationMs = 4500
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

func weatherSpeedsFor(weather, dayPart string, reg Regulation) WeatherSpeeds {
	ped := 5.0
	veh := 20.0
	tun := 40.0
	if reg.WalkKmH > 0 {
		ped = reg.WalkKmH
	}
	if reg.VehicleKmH > 0 {
		veh = reg.VehicleKmH
	}
	switch weather {
	case "RAIN":
		ped *= 0.9
		veh *= 0.85
	case "BLIZZARD":
		ped *= 0.7
		veh *= 0.6
	case "ICE":
		ped *= 0.65
		veh *= 0.5
	case "FOG":
		ped *= 0.85
		veh *= 0.7
	}
	if dayPart == "NIGHT" {
		ped *= 0.9
		veh *= 0.85
	}
	return WeatherSpeeds{
		PedestrianKmH:    math.Round(ped*100) / 100,
		VehicleKmH:       math.Round(veh*100) / 100,
		TunnelVehicleKmH: tun,
	}
}

func weatherWorkFactor(weather string) float64 {
	switch weather {
	case "RAIN":
		return 1.15
	case "BLIZZARD":
		return 1.35
	case "ICE":
		return 1.3
	case "FOG":
		return 1.15
	default:
		return 1.0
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
