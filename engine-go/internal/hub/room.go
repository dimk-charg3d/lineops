package hub

import (
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/engine"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
)

// SLA arrival normal from server/scheduler.mjs:24 (15 minutes). The audit is
// deliberately performed inside ShiftHost.Tick(), not by a separate scheduler.
const slaThresholdSec = 900

// ErrNoFreeRooms means every open room still has a desk client, so Node's
// capacity rule (server/rooms.mjs #makeRoom) refuses to evict one.
var ErrNoFreeRooms = errors.New("hub: no free rooms")

// RoomManager owns the live shifts. Create/Get/Close are the only mutators;
// Get never returns a closed room.
type RoomManager struct {
	mu    sync.RWMutex
	rooms map[string]*Room
	opts  Options
	// tickObserver, when set, receives every room's post-advance state. The
	// integration layer uses it to keep the API event feed in sync with the
	// engine (Node observes room.host.feed on each tick).
	tickObserver func(string, engine.State)
	// createMu serializes create/evict decisions: two concurrent creates must
	// not both decide there is room and evict two shifts.
	createMu sync.Mutex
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

	mu          sync.Mutex
	closed      bool
	closeReason string
	onClose     func(*Room, string)
	// lastDeskAt is the last desk activity in milliseconds, used to pick the
	// oldest idle room for eviction. atomic keeps reads lock-free.
	lastDeskAt atomic.Int64
}

// Create restores a TS-compatible snapshot and starts the host clock. A full
// manager first evicts the oldest room without a desk client.
func (m *RoomManager) Create(code string, snapshot []byte, st store.Store) (*Room, error) {
	return m.create(code, snapshot, st, true)
}

func (m *RoomManager) create(code string, snapshot []byte, st store.Store, enforceCapacity bool) (*Room, error) {
	code = strings.ToUpper(strings.TrimSpace(code))
	if code == "" {
		return nil, fmt.Errorf("hub: empty room code")
	}
	eng, err := engine.Restore(snapshot)
	if err != nil {
		return nil, fmt.Errorf("hub: restore room %s: %w", code, err)
	}
	m.createMu.Lock()
	defer m.createMu.Unlock()
	m.mu.RLock()
	_, exists := m.rooms[code]
	m.mu.RUnlock()
	if exists {
		return nil, fmt.Errorf("hub: room %s already exists", code)
	}
	if enforceCapacity {
		if err := m.makeRoom(); err != nil {
			return nil, err
		}
	}
	room := &Room{Code: code, Host: newShiftHost(code, eng, st, m.opts), onClose: m.opts.OnClose}
	// Idle time is counted from now, like Node's restoreAll/reopen
	// (server/rooms.mjs:74,172): the desk could not return while the process
	// was down, so a stored timestamp must not make the room look abandoned.
	room.lastDeskAt.Store(m.opts.Now().UnixMilli())
	room.Host.onDesk = func() { room.lastDeskAt.Store(m.opts.Now().UnixMilli()) }
	m.mu.Lock()
	observer := m.tickObserver
	m.rooms[code] = room
	m.mu.Unlock()
	if observer != nil {
		room.Host.SetTickObserver(observer)
	}
	room.Host.Start()
	return room, nil
}

// makeRoom mirrors server/rooms.mjs #makeRoom. The caller holds createMu.
func (m *RoomManager) makeRoom() error {
	m.mu.RLock()
	open := make([]*Room, 0, len(m.rooms))
	for _, room := range m.rooms {
		if !room.isClosed() {
			open = append(open, room)
		}
	}
	m.mu.RUnlock()
	if len(open) < m.opts.MaxRooms {
		return nil
	}
	var idle *Room
	for _, room := range open {
		if room.Host.deskCount() > 0 {
			continue
		}
		if idle == nil {
			idle = room
			continue
		}
		at, idleAt := room.LastDeskAt(), idle.LastDeskAt()
		// Equal timestamps fall back to the code so map iteration order can
		// never change which room is evicted.
		if at < idleAt || (at == idleAt && room.Code < idle.Code) {
			idle = room
		}
	}
	if idle == nil {
		return fmt.Errorf("%w: all %d rooms have a desk client", ErrNoFreeRooms, len(open))
	}
	idle.close("evicted")
	m.archiveEvicted(idle)
	return nil
}

// archiveEvicted persists the close so a restart does not restore a shift that
// was already displaced. Other close reasons are archived by their caller:
// shutdown keeps rooms open, and the desk close path writes its own reason.
func (m *RoomManager) archiveEvicted(room *Room) {
	st := room.Host.store
	if st == nil {
		return
	}
	stored, err := st.GetRoom(room.Code)
	if err != nil {
		log.Printf("hub: skip evicted room %s archive: %v", room.Code, err)
		return
	}
	if stored == nil {
		log.Printf("hub: skip evicted room %s archive: no stored room", room.Code)
		return
	}
	now := m.opts.Now().UnixMilli()
	stored.ClosedAt = &now
	stored.CloseReason = "evicted"
	if err := st.UpsertRoom(*stored); err != nil {
		log.Printf("hub: persist evicted room %s: %v", room.Code, err)
	}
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
	return m.CloseWithReason(code, "closed")
}

// CloseWithReason is Close with the archive reason used by Node
// (closed_by_desk, idle, evicted).
func (m *RoomManager) CloseWithReason(code, reason string) bool {
	m.mu.RLock()
	room, ok := m.rooms[strings.ToUpper(strings.TrimSpace(code))]
	m.mu.RUnlock()
	if !ok {
		return false
	}
	return room.close(reason)
}

// SetOnClose installs the archive callback on the manager and every room that
// already exists. NewRouter uses it to persist the final snapshot and summary.
func (m *RoomManager) SetOnClose(fn func(*Room, string)) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.opts.OnClose = fn
	for _, room := range m.rooms {
		room.mu.Lock()
		room.onClose = fn
		room.mu.Unlock()
	}
}

// ListOpenCodes returns the currently open room codes.
func (m *RoomManager) ListOpenCodes() []string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make([]string, 0, len(m.rooms))
	for code, room := range m.rooms {
		if !room.isClosed() {
			out = append(out, code)
		}
	}
	return out
}

// Reopen restores a closed or idle room from its latest snapshot in store.
func (m *RoomManager) Reopen(code string, st store.Store, fallbackSnapshot []byte) (*Room, error) {
	if r, ok := m.Get(code); ok {
		return r, nil
	}
	// A closed room stays in the manager map (Get filters it); Create would
	// reject its code as already existing unless the dead entry is removed.
	m.mu.Lock()
	if dead, ok := m.rooms[strings.ToUpper(strings.TrimSpace(code))]; ok && dead.isClosed() {
		delete(m.rooms, strings.ToUpper(strings.TrimSpace(code)))
	}
	m.mu.Unlock()
	snapBytes := fallbackSnapshot
	if st != nil {
		if latest, err := st.LatestSnapshot(code); err == nil && latest != nil && len(latest.Data) > 0 {
			snapBytes = latest.Data
		}
	}
	return m.Create(code, snapBytes, st)
}

// RestoreAll brings every open room back after a restart, using its latest
// snapshot and falling back to fallbackSnapshot when the store has none. It
// never evicts: Node restores all open rooms even past maxRooms, and a failure
// on one room must not hide the others. Individual restore errors are logged
// and skipped; only listing the open rooms can fail the call.
func (m *RoomManager) RestoreAll(st store.Store, fallbackSnapshot []byte) error {
	if st == nil {
		return fmt.Errorf("hub: RestoreAll needs a store")
	}
	open, err := st.ListOpenRooms()
	if err != nil {
		return fmt.Errorf("hub: list open rooms: %w", err)
	}
	for _, stored := range open {
		code := strings.ToUpper(strings.TrimSpace(stored.Code))
		if code == "" {
			continue
		}
		m.mu.RLock()
		_, known := m.rooms[code]
		m.mu.RUnlock()
		if known {
			continue
		}
		snapshot := fallbackSnapshot
		if latest, err := st.LatestSnapshot(code); err == nil && latest != nil && len(latest.Data) > 0 {
			snapshot = latest.Data
		}
		if _, err := m.create(code, snapshot, st, false); err != nil {
			log.Printf("hub: restore room %s: %v", code, err)
			continue
		}
		// create resets the idle clock to now; the stored LastDeskAt is
		// deliberately ignored, matching "время простоя считается заново".
	}
	return nil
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

// LastDeskAt returns the last desk activity timestamp in milliseconds.
func (r *Room) LastDeskAt() int64 { return r.lastDeskAt.Load() }

// CloseReason is the reason passed to the first close; empty while open.
func (r *Room) CloseReason() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.closeReason
}

func (r *Room) close(reason string) bool {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return false
	}
	r.closed = true
	r.closeReason = reason
	onClose := r.onClose
	r.mu.Unlock()

	// Archive before the clock stops: Node saves the final snapshot and
	// summary while the engine is still live (server/rooms.mjs:127-142).
	// Shutdown ("closed") keeps the room open in storage: Node stops the host
	// and saves a snapshot, so RestoreAll can bring the shift back on boot.
	if reason == "closed" {
		r.Host.SaveSnapshot()
	} else if onClose != nil {
		onClose(r, reason)
	}
	r.Host.Stop()
	r.Host.broadcast(map[string]any{"t": "room_closed", "reason": reason}, true)
	for _, c := range r.Host.clientsSnapshot() {
		c.requestClose(CloseRoomClosed, "room_closed")
	}
	// Node records the archive close as a system event after the clients are
	// gone (server/rooms.mjs:141). Shutdown ("closed") keeps the room open and
	// writes no room_closed row.
	if reason != "closed" && r.Host.store != nil {
		simSec := rounded(r.Host.State().SimClockSec)
		if raw, err := json.Marshal(map[string]any{"reason": reason, "simSec": simSec}); err == nil {
			_ = r.Host.store.AddEvent(store.Event{
				TS: r.Host.opts.Now().UnixMilli(), Actor: "system", Type: "room_closed",
				Data: raw, Room: r.Code,
			})
		}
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
	// onDesk fires when a desk client connects so the Room can refresh its
	// LastDeskAt for capacity eviction.
	onDesk func()
	// onTick observes the post-advance state for the API event feed.
	onTick func(string, engine.State)

	mu      sync.Mutex
	clients map[*Client]struct{}
	flagged map[string]struct{}
	// seenDesks/seenEngineers are ever-seen sets for the shift archive, like
	// Host.seenDesks / Host.seenEngineers in server/host.mjs:443-444,834,886.
	// A client that disconnected before the shift closed still counts.
	seenDesks     map[string]struct{}
	seenEngineers map[string]struct{}
	revision      uint64
	chatMu        sync.Mutex
	chatMessages  []store.ChatMessage
	ticker        *time.Ticker
	stop          chan struct{}
	stopOnce      sync.Once
	wg            sync.WaitGroup
}

func newShiftHost(code string, eng *engine.Engine, st store.Store, opts Options) *ShiftHost {
	return &ShiftHost{
		code: code, engine: eng, store: st, opts: opts,
		clients:       make(map[*Client]struct{}),
		flagged:       make(map[string]struct{}),
		seenDesks:     make(map[string]struct{}),
		seenEngineers: make(map[string]struct{}),
		stop:          make(chan struct{}),
	}
}

// Start runs Tick() at the contract interval (100 ms by default).
func (h *ShiftHost) Start() {
	if h.opts.NoClock {
		return
	}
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

// Tick advances the engine, audits SLA and publishes a compact tick. Both
// the SLA check and the tick frames happen here — there is no scheduler.
func (h *ShiftHost) Tick() {
	if dt := h.opts.TickEvery.Seconds(); dt > 0 && dt <= 1.0 {
		h.engine.Advance(dt)
	}
	state := h.engine.State()
	h.mu.Lock()
	h.revision++
	rev := h.revision
	onTick := h.onTick
	h.mu.Unlock()
	if onTick != nil {
		onTick(h.code, state)
	}
	h.slaAudit(state)
	h.publishEngineEvents()
	h.broadcast(compactTick(state, rev), false)
}

// AddClient sends the first full state only after ws.go has queued ready.
func (h *ShiftHost) AddClient(c *Client) {
	if isWebDesk(c) {
		if h.onDesk != nil {
			h.onDesk()
		}
	}
	h.mu.Lock()
	h.clients[c] = struct{}{}
	if isWebDesk(c) {
		if login := c.Login(); login != "" {
			h.seenDesks[login] = struct{}{}
		}
	}
	if c.Role() == RoleEngineer {
		if wid := c.WorkerID(); wid != "" {
			h.seenEngineers[wid] = struct{}{}
		}
	}
	h.revision++
	rev := h.revision
	h.mu.Unlock()
	// Node records every authenticated socket in the journal
	// (server/host.mjs:887). The worker id is null for desks.
	h.addEvent(h.opts.Now().UnixMilli(), c.Login(), "connect", map[string]any{
		"role": c.Role(), "workerId": nullable(c.WorkerID()),
	})

	state := h.engine.State()
	switch c.Role() {
	case RoleDispatcher, RoleShiftLead:
		c.enqueue(map[string]any{"t": "state", "rev": rev, "state": compactDeskState(state)}, true)
		c.enqueue(map[string]any{
			"t": "presence", "engineers": h.engineerIDs(), "desks": h.deskList(),
		}, false)
	case RoleEngineer:
		c.enqueue(map[string]any{"t": "host", "online": true}, true)
		c.enqueue(engineerView(c.WorkerID(), state, h.opts.Now().UnixMilli()), true)
	}
}

func (h *ShiftHost) RemoveClient(c *Client) {
	wasDesk := isWebDesk(c)
	h.mu.Lock()
	_, ok := h.clients[c]
	delete(h.clients, c)
	h.mu.Unlock()
	if !ok {
		return
	}
	// Node records the disconnect before presence updates (server/host.mjs:931).
	h.addEvent(h.opts.Now().UnixMilli(), c.Login(), "disconnect", map[string]any{
		"role": c.Role(), "workerId": nullable(c.WorkerID()),
	})
	// Node refreshes lastDeskAt continuously while a desk is connected, so its
	// last value is effectively the disconnect time. Record it when the last
	// web desk leaves; another connected desk already refreshed it on connect.
	if wasDesk && h.deskCount() == 0 && h.onDesk != nil {
		h.onDesk()
	}
	h.broadcast(map[string]any{
		"t": "presence", "engineers": h.engineerIDs(), "desks": h.deskList(),
	}, false)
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

func (h *ShiftHost) Engine() *engine.Engine { return h.engine }

func (h *ShiftHost) State() engine.State { return h.engine.State() }

func (h *ShiftHost) AirfieldScene() map[string]any {
	st := h.engine.State()
	custom := st.AirfieldMode == "CUSTOM"
	els := any([]any{})
	conns := any([]any{})
	if custom {
		els = st.CustomElements
		conns = st.CustomConnections
	}
	return map[string]any{
		"mode": st.AirfieldMode, "rev": h.engine.Version(),
		"elements": els, "connections": conns,
	}
}

// ArchiveInfo mirrors Host.archiveInfo() (server/host.mjs:832-835): the sorted
// logins of every web desk that ever connected and the number of unique
// engineers that ever connected. The shift report uses these values, so a desk
// or engineer that disconnected before closing still appears in the totals.
func (h *ShiftHost) ArchiveInfo() ([]string, int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	desks := make([]string, 0, len(h.seenDesks))
	for login := range h.seenDesks {
		desks = append(desks, login)
	}
	sort.Strings(desks)
	return desks, len(h.seenEngineers)
}

func (h *ShiftHost) ClientsInfo() []map[string]any {
	out := make([]map[string]any, 0)
	for _, c := range h.clientsSnapshot() {
		id := c.identity()
		out = append(out, map[string]any{
			"role": c.Role(), "login": c.Login(), "workerId": c.WorkerID(),
			"sid": id.SID, "dev": id.Dev, "deviceId": id.DeviceID,
		})
	}
	return out
}

func (h *ShiftHost) ForceDisconnectSID(sid string) int {
	if sid == "" {
		return 0
	}
	closed := 0
	for _, c := range h.clientsSnapshot() {
		if c.identity().SID == sid {
			c.enqueue(map[string]any{"t": "session_preempted", "reason": "Сессия отозвана"}, true)
			c.requestClose(CloseUnauthorized, "revoked")
			closed++
		}
	}
	return closed
}

func (h *ShiftHost) DispatchJSON(rawCmd []byte) error {
	cmd, err := engine.DecodeCommand(rawCmd)
	if err != nil {
		return err
	}
	before := h.engine.Version()
	if err := h.engine.Dispatch(cmd); err != nil {
		return err
	}
	if h.engine.Version() != before {
		h.publishEngineEvents()
		h.broadcastStateSnapshot()
	}
	return nil
}

// ExecuteExternal runs an integration/API command exactly like Node's
// host.execute(): permission check, command_rejected/command_failed events,
// and a commands audit row with the caller's login and role. rejected is the
// command error code when the role may not run the command; err is an engine
// failure. Both are empty on success.
func (h *ShiftHost) ExecuteExternal(actor, role string, rawCmd []byte) (rejected string, err error) {
	return h.ExecuteExternalAs(actor, role, "", rawCmd)
}

// ExecuteExternalAs is ExecuteExternal for a caller acting on behalf of a
// named worker (Node asEngineer(): crew responses and engineer AOG checks need
// the worker id in the permission context).
func (h *ShiftHost) ExecuteExternalAs(actor, role, workerID string, rawCmd []byte) (rejected string, err error) {
	cmd, decodeErr := engine.DecodeCommand(rawCmd)
	if decodeErr != nil {
		return "bad_command", nil
	}
	state := h.engine.State()
	c := &Client{}
	c.setIdentity(auth.Claims{Login: actor, Role: role, WorkerID: workerID})
	c.role.Store(role)
	nowMs := h.opts.Now().UnixMilli()
	if code := checkCommandPermission(c, cmd, state); code != "" {
		h.addEvent(nowMs, actor, "command_rejected", map[string]any{
			"type": string(cmd.Type), "code": code, "role": role,
		})
		return code, nil
	}
	// Node #command runs #check (permissions) and #validate (payload shape)
	// before the engine sees the command. Validation failures are rejected
	// commands, not engine failures.
	if code := validateExternalCommand(cmd); code != "" {
		h.addEvent(nowMs, actor, "command_rejected", map[string]any{
			"type": string(cmd.Type), "code": code, "role": role,
		})
		return code, nil
	}
	cmd = normalizeCommandForNode(cmd, actor, role, workerID, state.SimClockSec)
	before := h.engine.Version()
	if dispatchErr := h.engine.Dispatch(cmd); dispatchErr != nil {
		// Node validates command shape/stage in #check/#validate before dispatch
		// and journals those as command_rejected (server/host.mjs:1239-1247).
		// The Go engine returns the same codes as CommandError; only real
		// internal failures stay command_failed.
		var cmdErr engine.CommandError
		if errors.As(dispatchErr, &cmdErr) {
			code := string(cmdErr)
			h.addEvent(nowMs, actor, "command_rejected", map[string]any{
				"type": string(cmd.Type), "code": code, "role": role,
			})
			return code, nil
		}
		h.addEvent(nowMs, actor, "command_failed", map[string]any{
			"type": string(cmd.Type), "error": dispatchErr.Error(),
		})
		return "", dispatchErr
	}
	if h.store != nil && cmd.Type != engine.CmdSetManualAck {
		_ = h.store.AddCommand(store.Command{
			TS: nowMs, SimSec: state.SimClockSec, Actor: actor,
			Role: role, Type: string(cmd.Type), Payload: cmd.Payload, Room: h.code,
		})
	}
	if h.engine.Version() != before {
		h.publishEngineEvents()
		h.broadcastStateSnapshot()
	}
	return "", nil
}

// normalizeCommandForNode applies the server-side rewrite Node's host #command
// performs before dispatch and before the audit row is written
// (server/host.mjs:1283-1290). Only the fields Node itself derives or strips
// are touched; everything else is left byte-for-byte as the caller sent it.
func normalizeCommandForNode(cmd engine.Command, actor, role, workerID string, simSec float64) engine.Command {
	switch cmd.Type {
	case engine.CmdSetPriority:
		var p struct {
			TaskID   string `json:"taskId"`
			Priority string `json:"priority"`
		}
		if json.Unmarshal(cmd.Payload, &p) != nil {
			return cmd
		}
		// Node: by = isDesk(role) ? 'DISPATCHER' : 'ENGINEER'; workerId is
		// copied from the authenticated engineer context, never from the body.
		by := "ENGINEER"
		if role == RoleDispatcher || role == RoleShiftLead {
			by = "DISPATCHER"
		}
		out := map[string]any{"type": string(cmd.Type), "taskId": p.TaskID, "priority": p.Priority, "by": by}
		if workerID != "" {
			out["workerId"] = workerID
		}
		if raw, err := json.Marshal(out); err == nil {
			cmd.Payload = raw
		}
	case engine.CmdCreateCall:
		var p struct {
			Task map[string]any `json:"task"`
			Auto bool           `json:"auto"`
		}
		if json.Unmarshal(cmd.Payload, &p) != nil || p.Task == nil {
			return cmd
		}
		// createdBy is put in by the server; Node's buildExternalCall always
		// emits part/tool (null when absent) and never elapsedQueueSec.
		p.Task["createdBy"] = map[string]any{"login": actor, "role": role}
		if _, ok := p.Task["part"]; !ok {
			p.Task["part"] = nil
		}
		if _, ok := p.Task["tool"]; !ok {
			p.Task["tool"] = nil
		}
		delete(p.Task, "elapsedQueueSec")
		if _, ok := p.Task["createdAtSimSec"]; !ok {
			p.Task["createdAtSimSec"] = simSec
		}
		out := map[string]any{"type": string(cmd.Type), "task": p.Task}
		if p.Auto {
			out["auto"] = true
		}
		if raw, err := json.Marshal(out); err == nil {
			cmd.Payload = raw
		}
	}
	return cmd
}

func (h *ShiftHost) addEvent(ts int64, actor, typ string, data map[string]any) {
	if h.store == nil {
		return
	}
	raw, err := json.Marshal(data)
	if err != nil {
		return
	}
	_ = h.store.AddEvent(store.Event{TS: ts, Actor: actor, Type: typ, Data: raw, Room: h.code})
}

var externalVehicleKinds = map[string]bool{
	"FUEL_TRUCK": true, "OIL_TRUCK": true, "LIFT": true, "AVIONICS_TEST_SET": true,
	"BORESCOPE_CART": true, "GPU": true, "NITROGEN_CART": true, "HYDRAULIC_CART": true,
	"OXYGEN_CART": true, "WHEEL_CHANGE_TRUCK": true, "AIR_START_UNIT": true,
}

// validateExternalCommand ports the #validate cases that apply to integration
// writes (server/host.mjs:1422-1707). Other commands are validated by their
// own route handlers or by the engine, as before.
func validateExternalCommand(cmd engine.Command) string {
	switch cmd.Type {
	case engine.CmdSetWeather:
		var p struct {
			Mode string `json:"mode"`
		}
		if json.Unmarshal(cmd.Payload, &p) != nil {
			return "bad_weather"
		}
		switch p.Mode {
		case "CLEAR", "RAIN", "BLIZZARD", "ICE", "FOG":
			return ""
		default:
			return "bad_weather"
		}
	case engine.CmdSetVehiclePark:
		var p struct {
			Parkings []struct {
				ID       string             `json:"id"`
				Capacity *float64           `json:"capacity"`
				Kinds    map[string]float64 `json:"kinds"`
			} `json:"parkings"`
		}
		if json.Unmarshal(cmd.Payload, &p) != nil || len(p.Parkings) == 0 || len(p.Parkings) > 20 {
			return "bad_shift"
		}
		for _, park := range p.Parkings {
			if park.ID == "" || len(park.ID) > 40 {
				return "bad_shift"
			}
			if park.Capacity != nil {
				v := *park.Capacity
				if math.Trunc(v) != v || v < 0 || v > 200 {
					return "bad_shift"
				}
			}
			for kind, v := range park.Kinds {
				if !externalVehicleKinds[kind] || math.Trunc(v) != v || v < 0 || v > 100 {
					return "bad_shift"
				}
			}
		}
		return ""
	case engine.CmdSetRegulation:
		var p struct {
			Regulation map[string]any `json:"regulation"`
		}
		if json.Unmarshal(cmd.Payload, &p) != nil || len(p.Regulation) == 0 || len(p.Regulation) > 40 {
			return "bad_regulation"
		}
		keyRe := regexp.MustCompile(`^[a-zA-Z]{1,40}$`)
		choiceRe := regexp.MustCompile(`^[A-Z_]{1,20}$`)
		for k, v := range p.Regulation {
			if !keyRe.MatchString(k) {
				return "bad_regulation"
			}
			switch x := v.(type) {
			case float64:
				if math.IsInf(x, 0) || math.IsNaN(x) {
					return "bad_regulation"
				}
			case bool:
			case string:
				if !choiceRe.MatchString(x) {
					return "bad_regulation"
				}
			default:
				return "bad_regulation"
			}
		}
		return ""
	case engine.CmdRejectRequest:
		// Node #validate: requestId and non-empty reason are required; whether
		// the request is still NEW is checked by the engine (unknown_request).
		var p struct {
			RequestID string `json:"requestId"`
			Reason    string `json:"reason"`
		}
		if json.Unmarshal(cmd.Payload, &p) != nil || p.RequestID == "" || strings.TrimSpace(p.Reason) == "" {
			return "bad_command"
		}
		return ""
	default:
		return ""
	}
}

// SaveSnapshot persists the current engine snapshot. Node calls this every
// snapshotMs and once more while closing a shift (server/host.mjs:586-590).
func (h *ShiftHost) SaveSnapshot() {
	if h.store == nil {
		return
	}
	raw, err := json.Marshal(h.engine.Snapshot())
	if err != nil {
		return
	}
	simSec := h.engine.State().SimClockSec
	_ = h.store.SaveSnapshot(store.Snapshot{
		TS: h.opts.Now().UnixMilli(), SimSec: simSec, Data: raw, Room: h.code,
	})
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
	for _, w := range h.engine.State().Workers {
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
	workers := h.engine.State().Workers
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

// isWebDesk reports a human desk socket. A Telegram lead bot does not keep a
// shift alive, matching deskCount() in server/rooms.mjs:87-90.
func isWebDesk(c *Client) bool {
	role := c.Role()
	if role != RoleDispatcher && role != RoleShiftLead {
		return false
	}
	return !strings.HasPrefix(c.Login(), "tg:")
}

// deskCount counts web desk clients (Telegram bots excluded).
func (h *ShiftHost) deskCount() int {
	count := 0
	for _, c := range h.clientsSnapshot() {
		if isWebDesk(c) {
			count++
		}
	}
	return count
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

// OnMessage handles all live WS inbound frames from docs/go-migration-contract.md.
// easter_egg is intentionally not implemented.
func (h *ShiftHost) OnMessage(c *Client, msg map[string]json.RawMessage) {
	switch stringField(msg, "t") {
	case "seen":
		var rev float64
		_ = json.Unmarshal(msg["rev"], &rev)
		c.recordSeen(int64(rev))
	case "ping":
		c.enqueue(map[string]any{"t": "hb", "ts": h.opts.Now().UnixMilli()}, false)
		if c.Role() == RoleEngineer {
			c.enqueue(engineerView(c.WorkerID(), h.engine.State(), h.opts.Now().UnixMilli()), false)
		}
	case "cmd":
		h.onCmd(c, msg)
	case "respond":
		var p struct {
			ID             any    `json:"id"`
			NotificationID string `json:"notificationId"`
			Accept         bool   `json:"accept"`
		}
		raw, _ := json.Marshal(msg)
		_ = json.Unmarshal(raw, &p)
		cmdRaw, _ := json.Marshal(map[string]any{
			"type": engine.CmdRespond, "notificationId": p.NotificationID, "accept": p.Accept,
		})
		h.execCommand(c, p.ID, "", cmdRaw)
	case "gps":
		h.onGPS(c, msg)
	case "gps_clear":
		wid := c.WorkerID()
		if wid == "" {
			wid = stringField(msg, "workerId")
		}
		if wid == "" {
			return
		}
		cmdRaw, _ := json.Marshal(map[string]any{"type": engine.CmdGPSClear, "workerId": wid})
		h.execCommand(c, nil, "", cmdRaw)
	case "gps_mode", "gps_state":
		wid := c.WorkerID()
		if wid == "" {
			wid = stringField(msg, "workerId")
		}
		if wid == "" {
			return
		}
		// Keep GPS state/mode changes lightweight without unknown_command errors.
		if st := stringField(msg, "state"); st != "" {
			h.broadcast(map[string]any{"t": "gps_state", "workerId": wid, "state": st}, false)
		}
	case "chat_history":
		h.onChatHistory(c, msg)
	case "chat_msg":
		h.onChatMsg(c, msg)
	case "chat_update":
		h.onChatUpdate(c, msg)
	case "chat_read":
		h.onChatRead(c, msg)
	}
}

func (h *ShiftHost) onCmd(c *Client, msg map[string]json.RawMessage) {
	var id any
	_ = json.Unmarshal(msg["id"], &id)
	cid := stringField(msg, "cid")
	if cid != "" && h.store != nil {
		if cached, err := h.store.HandledCID(cid, h.code); err == nil && len(cached) > 0 {
			var ack map[string]any
			if json.Unmarshal(cached, &ack) == nil {
				if id != nil {
					ack["id"] = id
				}
				ack["cid"] = cid
				c.enqueue(ack, true)
				return
			}
		}
	}
	rawCmd := msg["cmd"]
	if len(rawCmd) == 0 {
		h.sendAck(c, id, cid, false, "bad_command")
		return
	}
	h.execCommand(c, id, cid, rawCmd)
}

func (h *ShiftHost) execCommand(c *Client, id any, cid string, rawCmd json.RawMessage) {
	cmd, err := engine.DecodeCommand(rawCmd)
	if err != nil {
		h.sendAck(c, id, cid, false, err.Error())
		return
	}
	state := h.engine.State()
	if code := checkCommandPermission(c, cmd, state); code != "" {
		h.sendAck(c, id, cid, false, code)
		return
	}
	actor := c.Login()
	if actor == "" {
		actor = c.WorkerID()
	}
	cmd = normalizeCommandForNode(cmd, actor, c.Role(), c.WorkerID(), state.SimClockSec)
	beforeVer := h.engine.Version()
	if err := h.engine.Dispatch(cmd); err != nil {
		h.sendAck(c, id, cid, false, err.Error())
		return
	}
	ack := h.buildAck(id, cid, true, "")
	if h.store != nil {
		nowMs := h.opts.Now().UnixMilli()
		if cmd.Type != engine.CmdSetManualAck {
			_ = h.store.AddCommand(store.Command{
				TS: nowMs, SimSec: state.SimClockSec, Actor: actor,
				Role: c.Role(), Type: string(cmd.Type), Payload: cmd.Payload, Room: h.code,
			})
		}
		if cid != "" {
			if ackBytes, err := json.Marshal(ack); err == nil {
				_ = h.store.SaveHandledCID(cid, nowMs, ackBytes, h.code)
			}
		}
	}
	c.enqueue(ack, true)
	if h.engine.Version() != beforeVer {
		h.publishEngineEvents()
		h.broadcastStateSnapshot()
	}
}

func (h *ShiftHost) buildAck(id any, cid string, ok bool, errCode string) map[string]any {
	ack := map[string]any{"t": "ack", "id": id, "ok": ok}
	if cid != "" {
		ack["cid"] = cid
	}
	if !ok && errCode != "" {
		ack["error"] = errCode
		ack["message"] = commandErrorMessage(errCode)
	}
	return ack
}

func (h *ShiftHost) sendAck(c *Client, id any, cid string, ok bool, errCode string) {
	c.enqueue(h.buildAck(id, cid, ok, errCode), true)
}

func (h *ShiftHost) onGPS(c *Client, msg map[string]json.RawMessage) {
	wid := c.WorkerID()
	if wid == "" && (c.Role() == RoleDispatcher || c.Role() == RoleShiftLead) {
		wid = stringField(msg, "workerId")
	}
	if wid == "" {
		return
	}
	var p struct {
		X         float64 `json:"x"`
		Y         float64 `json:"y"`
		AccuracyM float64 `json:"accuracyM"`
		Relative  bool    `json:"relative"`
		AtMs      *int64  `json:"atMs"`
	}
	raw, _ := json.Marshal(msg)
	if json.Unmarshal(raw, &p) != nil {
		return
	}
	cmdRaw, _ := json.Marshal(map[string]any{
		"type": engine.CmdGPSFix, "workerId": wid,
		"x": p.X, "y": p.Y, "accuracyM": p.AccuracyM,
		"relative": p.Relative, "atMs": p.AtMs,
	})
	if cmd, err := engine.DecodeCommand(cmdRaw); err == nil {
		_ = h.engine.Dispatch(cmd)
	}
}

func (h *ShiftHost) publishEngineEvents() {
	for _, ev := range h.engine.DrainEvents() {
		switch ev.Type {
		case "toast":
			h.broadcast(map[string]any{"t": "toast", "message": ev.Message, "durationMs": ev.DurationMs}, false)
		case "alert":
			// Node writes AOG_NO_REPLY and PRIORITY_CHANGED to the audit journal
			// (server/host.mjs:503-509) before broadcasting them.
			name := "priority_changed"
			if ev.Kind == "AOG_NO_REPLY" {
				name = "aog_no_reply"
			}
			data := map[string]any{"kind": ev.Kind, "simSec": ev.SimSec}
			if ev.TaskID != "" {
				data["taskId"] = ev.TaskID
			}
			if ev.WorkerID != "" {
				data["workerId"] = ev.WorkerID
			}
			if ev.WorkerName != "" {
				data["workerName"] = ev.WorkerName
			}
			if ev.StandLabel != "" {
				data["standLabel"] = ev.StandLabel
			}
			if ev.From != "" {
				data["from"] = ev.From
			}
			if ev.To != "" {
				data["to"] = ev.To
			}
			if ev.By != "" {
				data["by"] = ev.By
			}
			h.addEvent(h.opts.Now().UnixMilli(), "system", name, data)
			h.broadcast(map[string]any{
				"t": "alert", "kind": ev.Kind, "taskId": ev.TaskID,
				"standLabel": ev.StandLabel, "from": ev.From, "to": ev.To,
				"by": ev.By, "workerName": ev.WorkerName,
			}, true)
		case "journal":
			// Node stores engine journal events under their kind, actor system
			// (server/host.mjs:510-512).
			h.addEvent(h.opts.Now().UnixMilli(), "system", ev.Kind, ev.Data)
		}
	}
}

func (h *ShiftHost) broadcastStateSnapshot() {
	h.mu.Lock()
	h.revision++
	rev := h.revision
	h.mu.Unlock()
	state := h.engine.State()
	deskPayload := map[string]any{"t": "state", "rev": rev, "state": compactDeskState(state)}
	nowMs := h.opts.Now().UnixMilli()
	for _, cl := range h.clientsSnapshot() {
		switch cl.Role() {
		case RoleDispatcher, RoleShiftLead:
			cl.enqueue(deskPayload, true)
		case RoleEngineer:
			cl.enqueue(engineerView(cl.WorkerID(), state, nowMs), true)
		}
	}
}

func (h *ShiftHost) onChatHistory(c *Client, msg map[string]json.RawMessage) {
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
	msgs := h.chatSnapshot(limit)
	c.enqueue(map[string]any{"t": "chat_history", "messages": chatWireList(msgs)}, false)
}

// chatSnapshot returns the last limit messages from the shift chat memory
// (Node keeps this.chatMessages, up to 50 entries). If the memory is still
// empty, persisted history is loaded once.
func (h *ShiftHost) chatSnapshot(limit int) []store.ChatMessage {
	h.chatMu.Lock()
	defer h.chatMu.Unlock()
	if len(h.chatMessages) == 0 && h.store != nil {
		if msgs, err := h.store.ListChatMessages(h.code, 300); err == nil && len(msgs) > 0 {
			// Store returns newest first; live memory is chronological.
			chron := make([]store.ChatMessage, 0, len(msgs))
			for i := len(msgs) - 1; i >= 0; i-- {
				chron = append(chron, msgs[i])
			}
			h.chatMessages = chron
		}
	}
	msgs := h.chatMessages
	if len(msgs) > limit {
		msgs = msgs[len(msgs)-limit:]
	}
	out := make([]store.ChatMessage, len(msgs))
	copy(out, msgs)
	return out
}

func isDeskRole(role string) bool {
	return role == RoleDispatcher || role == RoleShiftLead
}

func chatRecipientMatches(cl *Client, to string) bool {
	role := cl.Role()
	wid := cl.WorkerID()
	if to == "all" {
		return true
	}
	if to == "desk" && isDeskRole(role) {
		return true
	}
	if to == "lead" && isDeskRole(role) {
		return true
	}
	if wid != "" && wid == to {
		return true
	}
	if strings.HasPrefix(to, "crew_") {
		return true
	}
	if strings.HasPrefix(to, "stand_") && wid != "" {
		for _, part := range strings.Split(to, "_") {
			if part == wid {
				return true
			}
		}
	}
	return isDeskRole(role)
}

func (h *ShiftHost) onChatMsg(c *Client, msg map[string]json.RawMessage) {
	// Node protocol wraps the message in {t:'chat_msg', message:{...}}; the
	// legacy flat shape (fields on the envelope) is also accepted.
	payload := msg
	if nested, ok := msg["message"]; ok && len(nested) > 0 && string(nested) != "null" {
		var inner map[string]json.RawMessage
		if json.Unmarshal(nested, &inner) == nil && inner != nil {
			payload = inner
		}
	}
	var in struct {
		ID            string   `json:"id"`
		Room          string   `json:"room"`
		SenderID      string   `json:"senderId"`
		SenderName    string   `json:"senderName"`
		SenderRole    string   `json:"senderRole"`
		Stand         string   `json:"stand"`
		Tail          string   `json:"tail"`
		RecipientID   string   `json:"recipientId"`
		Text          string   `json:"text"`
		PhotoURL      string   `json:"photoUrl"`
		VideoURL      string   `json:"videoUrl"`
		FileURL       string   `json:"fileUrl"`
		FileName      string   `json:"fileName"`
		FileSize      *int64   `json:"fileSize"`
		AudioURL      string   `json:"audioUrl"`
		AudioDuration *float64 `json:"audioDuration"`
		Transcription string   `json:"transcription"`
		SimTime       *float64 `json:"simTime"`
	}
	raw, _ := json.Marshal(payload)
	if json.Unmarshal(raw, &in) != nil {
		return
	}
	if in.Text == "" && in.PhotoURL == "" && in.VideoURL == "" && in.FileURL == "" && in.AudioURL == "" {
		return
	}
	if len(in.Text) > 3000 {
		in.Text = in.Text[:3000]
	}
	if len(in.Transcription) > 3000 {
		in.Transcription = in.Transcription[:3000]
	}
	senderID := c.WorkerID()
	if senderID == "" {
		if isDeskRole(c.Role()) {
			senderID = in.SenderID
			if len(senderID) > 80 {
				senderID = senderID[:80]
			}
			if senderID == "" {
				senderID = "desk"
			}
		} else {
			senderID = c.Login()
			if senderID == "" {
				senderID = "user"
			}
		}
	}
	nowMs := h.opts.Now().UnixMilli()
	if in.ID == "" {
		in.ID = fmt.Sprintf("msg_%d_%d", nowMs, nowMs%10000)
	}
	to := in.RecipientID
	if len(to) > 80 {
		to = to[:80]
	}
	if to == "" {
		to = "all"
	}
	room := in.Room
	if room == "" {
		room = h.code
	}
	senderName := in.SenderName
	if len(senderName) > 80 {
		senderName = senderName[:80]
	}
	if senderName == "" {
		senderName = c.WorkerID()
		if senderName == "" {
			senderName = c.Login()
		}
		if senderName == "" {
			senderName = "Пользователь"
		}
	}
	simTime := 0.0
	if in.SimTime != nil && !math.IsNaN(*in.SimTime) && !math.IsInf(*in.SimTime, 0) {
		simTime = math.Round(*in.SimTime)
	} else if h.engine != nil {
		simTime = math.Round(h.engine.State().SimClockSec)
	}
	rec := store.ChatMessage{
		ID: in.ID, Room: room, SenderID: senderID, SenderName: senderName,
		SenderRole: c.Role(), Stand: in.Stand, Tail: in.Tail,
		RecipientID: to, Text: in.Text, PhotoURL: in.PhotoURL,
		VideoURL: in.VideoURL, FileURL: in.FileURL, FileName: in.FileName,
		FileSize: in.FileSize, AudioURL: in.AudioURL, AudioDuration: in.AudioDuration,
		Transcription: in.Transcription, Reactions: json.RawMessage(`{}`),
		CreatedAt: nowMs, Timestamp: nowMs, SimTime: simTime, Read: false,
	}
	if h.store != nil {
		_ = h.store.SaveChatMessage(rec)
	}
	h.chatMu.Lock()
	h.chatMessages = append(h.chatMessages, rec)
	if len(h.chatMessages) > 50 {
		h.chatMessages = h.chatMessages[len(h.chatMessages)-50:]
	}
	h.chatMu.Unlock()
	wire := map[string]any{"t": "chat_msg", "message": chatWire(rec)}
	for _, cl := range h.clientsSnapshot() {
		if cl == c || !chatRecipientMatches(cl, to) {
			continue
		}
		cl.enqueue(wire, false)
	}
}

func (h *ShiftHost) onChatUpdate(c *Client, msg map[string]json.RawMessage) {
	if h.store == nil {
		return
	}
	var in struct {
		ID                 string  `json:"id"`
		SenderID           string  `json:"senderId"`
		Text               *string `json:"text"`
		DeletedForEveryone bool    `json:"deletedForEveryone"`
		Reaction           string  `json:"reaction"`
	}
	raw, _ := json.Marshal(msg)
	if json.Unmarshal(raw, &in) != nil || in.ID == "" {
		return
	}
	msgs, err := h.store.ListChatMessages(h.code, 300)
	if err != nil {
		return
	}
	var target *store.ChatMessage
	for i := range msgs {
		if msgs[i].ID == in.ID {
			target = &msgs[i]
			break
		}
	}
	if target == nil {
		return
	}
	uid := in.SenderID
	if uid == "" {
		uid = c.WorkerID()
		if uid == "" {
			uid = c.Login()
		}
		if uid == "" {
			uid = "desk"
		}
	}
	isOwner := target.SenderID == uid
	isMod := c.Role() == RoleDispatcher || c.Role() == RoleShiftLead
	if !isOwner && !isMod && (in.Text != nil || in.DeletedForEveryone) {
		return
	}
	if in.Text != nil {
		t := *in.Text
		if len(t) > 3000 {
			t = t[:3000]
		}
		target.Text = t
		target.Edited = true
		nowMs := h.opts.Now().UnixMilli()
		target.EditedAt = &nowMs
	}
	if in.DeletedForEveryone {
		target.DeletedForEveryone = true
		target.Text = "Сообщение удалено"
		target.PhotoURL, target.VideoURL, target.FileURL, target.FileName = "", "", "", ""
		target.FileSize = nil
		target.AudioURL, target.Transcription = "", ""
		target.AudioDuration = nil
	}
	if in.Reaction != "" {
		reactMap := map[string][]string{}
		_ = json.Unmarshal(target.Reactions, &reactMap)
		already := false
		for _, u := range reactMap[in.Reaction] {
			if u == uid {
				already = true
				break
			}
		}
		next := map[string][]string{}
		for emoji, list := range reactMap {
			filtered := make([]string, 0, len(list))
			for _, u := range list {
				if u != uid {
					filtered = append(filtered, u)
				}
			}
			if len(filtered) > 0 {
				next[emoji] = filtered
			}
		}
		if !already {
			next[in.Reaction] = append(next[in.Reaction], uid)
		}
		if b, err := json.Marshal(next); err == nil {
			target.Reactions = b
		}
	}
	_ = h.store.UpdateChatMessage(*target)
	h.chatMu.Lock()
	for i := range h.chatMessages {
		if h.chatMessages[i].ID == target.ID {
			updated := *target
			updated.Timestamp = h.chatMessages[i].Timestamp
			updated.SimTime = h.chatMessages[i].SimTime
			updated.Read = h.chatMessages[i].Read
			h.chatMessages[i] = updated
			break
		}
	}
	h.chatMu.Unlock()
	h.broadcast(map[string]any{"t": "chat_updated", "message": chatWire(*target)}, true)
}

func (h *ShiftHost) onChatRead(c *Client, msg map[string]json.RawMessage) {
	contactID := stringField(msg, "contactId")
	uid := c.WorkerID()
	if uid == "" {
		uid = c.Login()
	}
	if uid == "" {
		uid = "desk"
	}
	updatedIDs := make([]string, 0)
	h.chatMu.Lock()
	for i := range h.chatMessages {
		m := &h.chatMessages[i]
		if m.SenderID == uid {
			continue
		}
		match := m.RecipientID == uid ||
			(contactID == "all" && m.RecipientID == "all") ||
			(contactID == "desk" && (m.RecipientID == "desk" || m.SenderID == uid)) ||
			m.RecipientID == contactID || m.SenderID == contactID
		if match && !m.Read {
			m.Read = true
			updatedIDs = append(updatedIDs, m.ID)
		}
	}
	h.chatMu.Unlock()
	if len(updatedIDs) == 0 {
		return
	}
	h.broadcast(map[string]any{
		"t": "chat_read", "contactId": contactID, "readerId": uid, "ids": updatedIDs,
	}, false)
}

func chatWire(m store.ChatMessage) map[string]any {
	var react any = map[string]any{}
	if len(m.Reactions) > 0 {
		var tmp any
		if json.Unmarshal(m.Reactions, &tmp) == nil && tmp != nil {
			react = tmp
		}
	}
	ts := m.Timestamp
	if ts == 0 {
		ts = m.CreatedAt
	}
	out := map[string]any{
		"id":                 m.ID,
		"room":               m.Room,
		"senderId":           m.SenderID,
		"senderName":         m.SenderName,
		"senderRole":         m.SenderRole,
		"recipientId":        m.RecipientID,
		"text":               m.Text,
		"edited":             m.Edited,
		"deletedForEveryone": m.DeletedForEveryone,
		"reactions":          react,
		"createdAt":          m.CreatedAt,
		"timestamp":          ts,
		"simTime":            m.SimTime,
		"read":               m.Read,
	}
	if m.EditedAt != nil {
		out["editedAt"] = *m.EditedAt
	}
	if m.Stand != "" {
		out["stand"] = m.Stand
	}
	if m.Tail != "" {
		out["tail"] = m.Tail
	}
	if m.PhotoURL != "" {
		out["photoUrl"] = m.PhotoURL
	}
	if m.VideoURL != "" {
		out["videoUrl"] = m.VideoURL
	}
	if m.FileURL != "" {
		out["fileUrl"] = m.FileURL
	}
	if m.FileName != "" {
		out["fileName"] = m.FileName
	}
	if m.FileSize != nil {
		out["fileSize"] = *m.FileSize
	}
	if m.AudioURL != "" {
		out["audioUrl"] = m.AudioURL
	}
	if m.AudioDuration != nil {
		out["audioDuration"] = *m.AudioDuration
	}
	if m.Transcription != "" {
		out["transcription"] = m.Transcription
	}
	return out
}

func chatWireList(msgs []store.ChatMessage) []map[string]any {
	out := make([]map[string]any, 0, len(msgs))
	for _, m := range msgs {
		out = append(out, chatWire(m))
	}
	return out
}

func compactDeskState(st engine.State) map[string]any {
	raw, _ := json.Marshal(st)
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	out["routesCompact"] = true

	routes := map[string][]engine.Point{}
	for _, t := range st.Tasks {
		for _, m := range t.Crew {
			if len(m.Waypoints) > 0 {
				routes[m.WorkerID] = m.Waypoints
			}
		}
	}
	if workers, ok := out["workers"].([]any); ok {
		for i, item := range workers {
			wm, ok := item.(map[string]any)
			if !ok {
				continue
			}
			id, _ := wm["id"].(string)
			if wp, has := routes[id]; has && len(wp) > 0 {
				delete(wm, "pathWaypoints")
				wm["pathFromCrew"] = true
				workers[i] = wm
			}
		}
	}
	if notifs, ok := out["notifications"].([]any); ok {
		for i, item := range notifs {
			nm, ok := item.(map[string]any)
			if !ok {
				continue
			}
			wid, _ := nm["workerId"].(string)
			if wp, has := routes[wid]; has && len(wp) > 0 {
				nm["waypoints"] = []any{}
				notifs[i] = nm
			}
		}
	}
	return out
}

func engineerView(workerID string, st engine.State, nowMs int64) map[string]any {
	workers := make([]any, 0, 1)
	for _, w := range st.Workers {
		if w.ID != workerID {
			continue
		}
		entry := map[string]any{
			"id":           w.ID,
			"name":         w.Name,
			"categoryCode": w.CategoryCode,
			"status":       w.Status,
			"x":            r3(w.X),
			"y":            r3(w.Y),
			"baseId":       w.BaseID,
			"vehicle":      w.Vehicle,
		}
		if w.FullName != "" {
			entry["fullName"] = w.FullName
		}
		if w.Position != "" {
			entry["position"] = w.Position
		}
		if w.DispatchedCount != nil {
			entry["dispatchedCount"] = *w.DispatchedCount
		}
		if w.Ratings != nil {
			entry["ratings"] = *w.Ratings
		}
		if w.HomingToBase != nil && *w.HomingToBase {
			entry["homingToBase"] = true
		}
		if len(w.PathWaypoints) > 0 {
			pts := make([]map[string]float64, 0, len(w.PathWaypoints))
			for _, p := range w.PathWaypoints {
				pts = append(pts, map[string]float64{"x": r3(p.X), "y": r3(p.Y)})
			}
			entry["pathWaypoints"] = pts
			if w.CurrentSegmentIndex != nil {
				entry["currentSegmentIndex"] = *w.CurrentSegmentIndex
			}
		}
		workers = append(workers, entry)
		break
	}
	notifs := make([]engine.CrewNotification, 0)
	for _, n := range st.Notifications {
		if n.WorkerID == workerID {
			notifs = append(notifs, n)
		}
	}
	tasks := make([]any, 0)
	for _, t := range st.Tasks {
		if t.Status == "COMPLETED" {
			continue
		}
		inCrew := false
		crew := make([]map[string]string, 0, len(t.Crew))
		for _, m := range t.Crew {
			crew = append(crew, map[string]string{"workerId": m.WorkerID})
			if m.WorkerID == workerID {
				inCrew = true
			}
		}
		if !inCrew {
			continue
		}
		item := map[string]any{
			"id": t.ID, "status": t.Status, "priority": t.Priority,
			"standLabel": t.StandLabel, "crew": crew,
		}
		if t.BasePriority != "" {
			item["basePriority"] = t.BasePriority
		}
		if t.CreatedAtSimSec != nil {
			item["createdAtSimSec"] = *t.CreatedAtSimSec
		}
		if t.Part != nil {
			item["part"] = t.Part
		}
		if t.PartPlan != nil {
			item["partPlan"] = t.PartPlan
		}
		if t.Mcc != nil {
			item["mcc"] = t.Mcc
		}
		if t.EngineerNote != "" {
			item["engineerNote"] = t.EngineerNote
		}
		tasks = append(tasks, item)
	}
	return map[string]any{
		"t":              "snapshot",
		"sentAtMs":       nowMs,
		"simClockSec":    rounded(st.SimClockSec),
		"shiftStartHour": st.ShiftStartHour,
		"airfield":       map[string]any{"mode": st.AirfieldMode, "key": st.AirfieldMode},
		"workers":        workers,
		"notifications":  notifs,
		"closures":       st.Closures,
		"tasks":          tasks,
	}
}

// slaAudit mirrors server/scheduler.mjs:52-90, deduplicating per task.
func (h *ShiftHost) slaAudit(state engine.State) {
	for _, task := range state.Tasks {
		if task.Status == "COMPLETED" || task.Status == "WORKING" {
			h.mu.Lock()
			delete(h.flagged, task.ID)
			h.mu.Unlock()
			continue
		}
		var createdAt float64
		if task.CreatedAtSimSec != nil {
			createdAt = *task.CreatedAtSimSec
		}
		elapsed := state.SimClockSec - createdAt
		breached := elapsed > slaThresholdSec
		reason := "elapsed_exceeded"
		if !breached && !task.WithinSla && task.MaxEtaMinutes > slaThresholdSec/60 {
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

// compactTick is the wire shape of server/host.mjs:194-200: keys t/rev/sim/
// speed plus compact w/c/k tuples instead of a full state snapshot.
func compactTick(state engine.State, rev uint64) map[string]any {
	w := make([]any, 0, len(state.Workers))
	for _, worker := range state.Workers {
		w = append(w, []any{worker.ID, r3(worker.X), r3(worker.Y), segment(worker.CurrentSegmentIndex)})
	}
	k := make([]any, 0, len(state.Tasks))
	for _, task := range state.Tasks {
		if task.Status == "COMPLETED" {
			continue
		}
		var queue, transit float64
		if task.ElapsedQueueSec != nil {
			queue = *task.ElapsedQueueSec
		}
		if task.ElapsedTransitSec != nil {
			transit = *task.ElapsedTransitSec
		}
		k = append(k, []any{task.ID, rounded(queue), rounded(transit), rounded(task.ElapsedWorkSec)})
	}
	c := make([]any, 0, len(state.Couriers))
	for _, courier := range state.Couriers {
		var load float64
		if courier.LoadSecRemaining != nil {
			load = *courier.LoadSecRemaining
		}
		c = append(c, []any{
			courier.ID, r3(courier.X), r3(courier.Y), segment(courier.CurrentSegmentIndex), r1(load),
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
