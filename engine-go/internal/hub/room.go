package hub

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"sync"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
)

// SLA arrival normal from server/scheduler.mjs:24 (15 minutes). The audit is
// deliberately performed inside ShiftHost.Tick(), not by a separate scheduler.
const slaThresholdSec = 900

// RoomManager owns the live shifts. Create/Get/Close are the only mutators;
// Get never returns a closed room.
type RoomManager struct {
	mu    sync.RWMutex
	rooms map[string]*Room
	opts  Options
}

// NewRoomManager uses the contract timings (including the 100 ms tick).
func NewRoomManager() *RoomManager { return NewRoomManagerWith(DefaultOptions()) }

// NewRoomManagerWith allows tests to control the tick interval.
func NewRoomManagerWith(opts Options) *RoomManager {
	return &RoomManager{rooms: make(map[string]*Room), opts: opts.withDefaults()}
}

// Room is one shift. Host owns its engine, clients and clock.
type Room struct {
	Code string
	Host *ShiftHost

	mu     sync.Mutex
	closed bool
}

// Create restores a TS-compatible snapshot and starts the host clock.
func (m *RoomManager) Create(code string, snapshot []byte, st store.Store) (*Room, error) {
	code = strings.ToUpper(strings.TrimSpace(code))
	if code == "" {
		return nil, fmt.Errorf("hub: empty room code")
	}
	eng, err := engine.Restore(snapshot)
	if err != nil {
		return nil, fmt.Errorf("hub: restore room %s: %w", code, err)
	}
	room := &Room{Code: code, Host: newShiftHost(code, eng, st, m.opts)}
	m.mu.Lock()
	if _, exists := m.rooms[code]; exists {
		m.mu.Unlock()
		return nil, fmt.Errorf("hub: room %s already exists", code)
	}
	m.rooms[code] = room
	m.mu.Unlock()
	room.Host.Start()
	return room, nil
}

// Get returns the live room, or false if the code is unknown or closed.
func (m *RoomManager) Get(code string) (*Room, bool) {
	m.mu.RLock()
	room, ok := m.rooms[strings.ToUpper(strings.TrimSpace(code))]
	m.mu.RUnlock()
	if !ok || room.isClosed() {
		return nil, false
	}
	return room, true
}

// Close stops the clock and kicks every client with room_closed / 4410.
func (m *RoomManager) Close(code string) bool {
	m.mu.RLock()
	room, ok := m.rooms[strings.ToUpper(strings.TrimSpace(code))]
	m.mu.RUnlock()
	if !ok {
		return false
	}
	return room.close("closed")
}

// CloseAll is for server shutdown.
func (m *RoomManager) CloseAll() {
	m.mu.RLock()
	rooms := make([]*Room, 0, len(m.rooms))
	for _, room := range m.rooms {
		rooms = append(rooms, room)
	}
	m.mu.RUnlock()
	for _, room := range rooms {
		room.close("closed")
	}
}

func (r *Room) isClosed() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.closed
}

func (r *Room) close(reason string) bool {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return false
	}
	r.closed = true
	r.mu.Unlock()

	r.Host.Stop()
	r.Host.broadcast(map[string]any{"t": "room_closed", "reason": reason}, true)
	for _, c := range r.Host.clientsSnapshot() {
		c.requestClose(CloseRoomClosed, "room_closed")
	}
	return true
}

// ShiftHost drives one room's clock. State comes from engine.Restore; command
// execution is a separate task, so inbound cmd frames get an honest ack.
type ShiftHost struct {
	code   string
	engine *engine.Engine
	store  store.Store
	opts   Options

	mu       sync.Mutex
	clients  map[*Client]struct{}
	flagged  map[string]struct{}
	revision uint64
	ticker   *time.Ticker
	stop     chan struct{}
	stopOnce sync.Once
	wg       sync.WaitGroup
}

func newShiftHost(code string, eng *engine.Engine, st store.Store, opts Options) *ShiftHost {
	return &ShiftHost{
		code: code, engine: eng, store: st, opts: opts,
		clients: make(map[*Client]struct{}),
		flagged: make(map[string]struct{}),
		stop:    make(chan struct{}),
	}
}

// Start runs Tick() at the contract interval (100 ms by default).
func (h *ShiftHost) Start() {
	h.mu.Lock()
	if h.ticker != nil {
		h.mu.Unlock()
		return
	}
	ticker := time.NewTicker(h.opts.TickEvery)
	h.ticker = ticker
	stop := h.stop
	h.mu.Unlock()

	h.wg.Add(1)
	go func() {
		defer h.wg.Done()
		for {
			select {
			case <-ticker.C:
				h.Tick()
			case <-stop:
				return
			}
		}
	}()
}

// Stop ends the clock. Manual Tick() calls still work after Stop.
func (h *ShiftHost) Stop() {
	h.stopOnce.Do(func() { close(h.stop) })
	h.mu.Lock()
	if h.ticker != nil {
		h.ticker.Stop()
		h.ticker = nil
	}
	h.mu.Unlock()
	h.wg.Wait()
}

// Tick advances the revision, audits SLA and publishes a compact tick. Both
// the SLA check and the tick frames happen here — there is no scheduler.
func (h *ShiftHost) Tick() {
	state := h.engine.State()
	h.mu.Lock()
	h.revision++
	rev := h.revision
	h.mu.Unlock()
	h.slaAudit(state)
	h.broadcast(compactTick(state, rev), false)
}

// AddClient sends the first full state only after ws.go has queued ready.
func (h *ShiftHost) AddClient(c *Client) {
	h.mu.Lock()
	h.clients[c] = struct{}{}
	h.revision++
	rev := h.revision
	h.mu.Unlock()

	state := h.engine.State()
	switch c.Role() {
	case RoleDispatcher, RoleShiftLead:
		c.enqueue(map[string]any{"t": "state", "rev": rev, "state": state}, true)
		c.enqueue(map[string]any{
			"t": "presence", "engineers": h.engineerIDs(), "desks": h.deskList(),
		}, false)
	case RoleEngineer:
		// The tailored engineer view is produced by a later task; sending the
		// full desk snapshot to a phone would expose other workers' data.
		c.enqueue(map[string]any{"t": "host", "online": true}, true)
	}
}

func (h *ShiftHost) RemoveClient(c *Client) {
	h.mu.Lock()
	_, ok := h.clients[c]
	delete(h.clients, c)
	h.mu.Unlock()
	if ok {
		h.broadcast(map[string]any{
			"t": "presence", "engineers": h.engineerIDs(), "desks": h.deskList(),
		}, false)
	}
}

func (h *ShiftHost) clientsSnapshot() []*Client {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := make([]*Client, 0, len(h.clients))
	for c := range h.clients {
		out = append(out, c)
	}
	return out
}

func (h *ShiftHost) broadcast(v any, critical bool) {
	for _, c := range h.clientsSnapshot() {
		c.enqueue(v, critical)
	}
}

// HasWorker guards the 4004 close code: an engineer token may outlive a
// rebuilt shift roster.
func (h *ShiftHost) HasWorker(workerID string) bool {
	if workerID == "" {
		return false
	}
	var workers []struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(h.engine.State().Workers, &workers)
	for _, w := range workers {
		if w.ID == workerID {
			return true
		}
	}
	return false
}

// Preempt closes an older socket of the same session/device with 4009, as in
// server/app.mjs:1713-1719. Different devices of one engineer stay connected.
func (h *ShiftHost) Preempt(c *Client) {
	id := c.identity()
	if id.SID == "" && id.Dev == "" && id.DeviceID == "" {
		return
	}
	for _, old := range h.clientsSnapshot() {
		if old == c {
			continue
		}
		oldID := old.identity()
		same := (id.SID != "" && oldID.SID == id.SID)
		same = same || (id.Dev != "" && oldID.Dev == id.Dev)
		same = same || (id.DeviceID != "" && oldID.DeviceID == id.DeviceID)
		if !same {
			continue
		}
		old.enqueue(map[string]any{
			"t":      "session_preempted",
			"reason": "Сессия завершена: выполнен вход с другого устройства.",
		}, true)
		old.requestClose(CloseSessionPreempted, "session_preempted")
	}
}

func (h *ShiftHost) engineerIDs() []string {
	var workers []struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(h.engine.State().Workers, &workers)
	out := make([]string, 0)
	for _, c := range h.clientsSnapshot() {
		if c.Role() != RoleEngineer {
			continue
		}
		for _, w := range workers {
			if w.ID == c.WorkerID() {
				out = append(out, w.ID)
				break
			}
		}
	}
	return out
}

func (h *ShiftHost) deskList() []any {
	out := make([]any, 0)
	for _, c := range h.clientsSnapshot() {
		role := c.Role()
		if role == RoleDispatcher || role == RoleShiftLead {
			out = append(out, map[string]any{"login": c.Login(), "role": role})
		}
	}
	return out
}

// OnMessage handles the inbound types that are meaningful without command
// execution. Remaining types belong to later slices; easter_egg is not ported.
func (h *ShiftHost) OnMessage(c *Client, msg map[string]json.RawMessage) {
	switch stringField(msg, "t") {
	case "seen":
		var rev float64
		_ = json.Unmarshal(msg["rev"], &rev)
		c.recordSeen(int64(rev))
	case "ping":
		c.enqueue(map[string]any{"t": "hb", "ts": h.opts.Now().UnixMilli()}, false)
	case "cmd":
		var id any
		_ = json.Unmarshal(msg["id"], &id)
		// engine-go cannot execute EngineCommand yet: never claim success.
		c.enqueue(map[string]any{
			"t": "ack", "id": id, "ok": false,
			"error": commandUnknownError, "message": "Команда не распознана сервером",
		}, true)
	case "chat_history":
		if h.store == nil {
			return
		}
		limit := 100
		var given float64
		if err := json.Unmarshal(msg["limit"], &given); err == nil {
			limit = int(given)
		}
		if limit < 1 {
			limit = 1
		}
		if limit > 200 {
			limit = 200
		}
		msgs, err := h.store.ListChatMessages(h.code, limit)
		if err != nil {
			return
		}
		c.enqueue(map[string]any{"t": "chat_history", "messages": msgs}, false)
	}
	// respond, gps, gps_clear, gps_mode, gps_state, chat_msg, chat_update,
	// chat_read and easter_egg are intentionally not handled here.
}

// slaAudit mirrors server/scheduler.mjs:52-90, deduplicating per task.
func (h *ShiftHost) slaAudit(state engine.State) {
	var tasks []struct {
		ID              string   `json:"id"`
		Status          string   `json:"status"`
		StandID         string   `json:"standId"`
		CreatedAtSimSec float64  `json:"createdAtSimSec"`
		WithinSLA       *bool    `json:"withinSla"`
		MaxEtaMinutes   *float64 `json:"maxEtaMinutes"`
	}
	if err := json.Unmarshal(state.Tasks, &tasks); err != nil {
		return
	}
	for _, task := range tasks {
		if task.Status == "COMPLETED" || task.Status == "WORKING" {
			h.mu.Lock()
			delete(h.flagged, task.ID)
			h.mu.Unlock()
			continue
		}
		elapsed := state.SimClockSec - task.CreatedAtSimSec
		breached := elapsed > slaThresholdSec
		reason := "elapsed_exceeded"
		if !breached && task.WithinSLA != nil && !*task.WithinSLA && task.MaxEtaMinutes != nil && *task.MaxEtaMinutes > slaThresholdSec/60 {
			breached = true
			reason = "eta_exceeded"
		}
		if !breached {
			continue
		}
		h.mu.Lock()
		if _, seen := h.flagged[task.ID]; seen {
			h.mu.Unlock()
			continue
		}
		h.flagged[task.ID] = struct{}{}
		h.mu.Unlock()

		data := map[string]any{
			"taskId": task.ID, "standId": task.StandID,
			"elapsedSec": rounded(elapsed), "limitSec": slaThresholdSec, "reason": reason,
		}
		if h.store != nil {
			if b, err := json.Marshal(data); err == nil {
				_ = h.store.AddEvent(store.Event{
					TS: h.opts.Now().UnixMilli(), Actor: "scheduler",
					Type: "sla_breach", Data: b, Room: h.code,
				})
			}
		}
		alert := map[string]any{"t": "sla_breach"}
		for k, v := range data {
			alert[k] = v
		}
		h.broadcast(alert, false)
	}
}

// tickWorker/tickTask/tickCourier are the fields used by the compact tick.
type tickWorker struct {
	ID      string  `json:"id"`
	X       float64 `json:"x"`
	Y       float64 `json:"y"`
	Segment *int    `json:"currentSegmentIndex"`
}

type tickTask struct {
	ID      string  `json:"id"`
	Status  string  `json:"status"`
	Queue   float64 `json:"elapsedQueueSec"`
	Transit float64 `json:"elapsedTransitSec"`
	Work    float64 `json:"elapsedWorkSec"`
}

type tickCourier struct {
	ID      string  `json:"id"`
	X       float64 `json:"x"`
	Y       float64 `json:"y"`
	Segment *int    `json:"currentSegmentIndex"`
	Load    float64 `json:"loadSecRemaining"`
}

// compactTick is the wire shape of server/host.mjs:194-200: keys t/rev/sim/
// speed plus compact w/c/k tuples instead of a full state snapshot.
func compactTick(state engine.State, rev uint64) map[string]any {
	var workers []tickWorker
	_ = json.Unmarshal(state.Workers, &workers)
	var tasks []tickTask
	_ = json.Unmarshal(state.Tasks, &tasks)
	var couriers []tickCourier
	_ = json.Unmarshal(state.Couriers, &couriers)

	w := make([]any, 0, len(workers))
	for _, worker := range workers {
		w = append(w, []any{worker.ID, r3(worker.X), r3(worker.Y), segment(worker.Segment)})
	}
	k := make([]any, 0, len(tasks))
	for _, task := range tasks {
		if task.Status == "COMPLETED" {
			continue
		}
		k = append(k, []any{task.ID, rounded(task.Queue), rounded(task.Transit), rounded(task.Work)})
	}
	c := make([]any, 0, len(couriers))
	for _, courier := range couriers {
		c = append(c, []any{
			courier.ID, r3(courier.X), r3(courier.Y), segment(courier.Segment), r1(courier.Load),
		})
	}
	return map[string]any{
		"t": "tick", "rev": rev, "sim": rounded(state.SimClockSec),
		"speed": state.SimSpeed, "w": w, "c": c, "k": k,
	}
}

func segment(v *int) any {
	if v == nil {
		return nil
	}
	return *v
}

func r3(v float64) float64 { return roundTo(v, 1000) / 1000 }
func r1(v float64) float64 { return roundTo(v, 10) / 10 }
func rounded(v float64) int64 {
	return int64(roundTo(v, 1))
}

func roundTo(v float64, scale float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return math.Round(v * scale)
}
