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
	// clientOrder preserves Node Set insertion order for engineerIds/deskList
	// devices without depending on Go map iteration randomness.
	clientOrder []*Client
	flagged     map[string]struct{}
	// seenDesks/seenEngineers are ever-seen sets for the shift archive, like
	// Host.seenDesks / Host.seenEngineers in server/host.mjs:443-444,834,886.
	// A client that disconnected before the shift closed still counts.
	seenDesks     map[string]struct{}
	seenEngineers map[string]struct{}
	revision      uint64
	// Кэш состояния для тика: пока версия движка не менялась (пауза, простой),
	// не делаем глубокую копию State каждые 100 мс.
	tickState        engine.State
	tickStateVersion int64
	hasTickState     bool
	airfieldRev      atomic.Int64
	// deskManualAck is Host.deskManualAck (server/host.mjs:442,1249).
	deskManualAck      map[string]struct{}
	deskManualAckOrder []string
	chatSeq            atomic.Int64
	// handledCids is the in-memory Map from Host (server/host.mjs:429,1028-
	// 1037,1222-1231), capped at HANDLED_CIDS_MAX entries.
	handledMu    sync.Mutex
	handledCids  map[string]map[string]any
	handledOrder []string
	chatMu       sync.Mutex
	chatMessages []store.ChatMessage
	ticker       *time.Ticker
	stop         chan struct{}
	stopOnce     sync.Once
	wg           sync.WaitGroup
}

const handledCidsMax = 2000
const gpsMinIntervalMs = 250

func newShiftHost(code string, eng *engine.Engine, st store.Store, opts Options) *ShiftHost {
	return &ShiftHost{
		code: code, engine: eng, store: st, opts: opts,
		clients:       make(map[*Client]struct{}),
		flagged:       make(map[string]struct{}),
		seenDesks:     make(map[string]struct{}),
		seenEngineers: make(map[string]struct{}),
		deskManualAck: make(map[string]struct{}),
		handledCids:   make(map[string]map[string]any),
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
	ver := h.engine.Version()
	h.mu.Lock()
	useCached := h.hasTickState && h.tickStateVersion == ver
	cached := h.tickState
	h.mu.Unlock()
	var state engine.State
	if useCached {
		state = cached
	} else {
		var stateVer int64
		state, stateVer = h.engine.TickState()
		h.mu.Lock()
		h.tickState = state
		h.tickStateVersion = stateVer
		h.hasTickState = true
		h.mu.Unlock()
	}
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
	// Same-device engineer reconnect quietly replaces the stale socket
	// (server/host.mjs:865-879). Other devices stay connected in parallel.
	if c.Role() == RoleEngineer && c.WorkerID() != "" {
		for _, existing := range h.clientsSnapshot() {
			if existing == c || existing.Role() != RoleEngineer || existing.WorkerID() != c.WorkerID() {
				continue
			}
			id, oldID := c.identity(), existing.identity()
			sameDevice := (id.SID != "" && oldID.SID != "" && id.SID == oldID.SID) ||
				(id.DeviceID != "" && oldID.DeviceID != "" && id.DeviceID == oldID.DeviceID) ||
				(id.Dev != "" && oldID.Dev != "" && id.Dev == oldID.Dev)
			if sameDevice {
				existing.requestClose(CloseRoomClosed, "reconnected")
				h.RemoveClient(existing)
			}
		}
	}
	if isWebDesk(c) && h.onDesk != nil {
		h.onDesk()
	}
	h.mu.Lock()
	if _, exists := h.clients[c]; exists {
		h.mu.Unlock()
		return
	}
	h.clients[c] = struct{}{}
	h.clientOrder = append(h.clientOrder, c)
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

	if c.Role() == RoleEngineer && c.WorkerID() != "" {
		h.dispatchQuiet(map[string]any{"type": string(engine.CmdSetLiveWorker), "workerId": c.WorkerID(), "live": true})
	}
	// Node records every authenticated socket in the journal
	// (server/host.mjs:887). The worker id is null for desks.
	h.addEvent(h.opts.Now().UnixMilli(), c.Login(), "connect", map[string]any{
		"role": c.Role(), "workerId": nullable(c.WorkerID()),
	})

	state := h.engine.State()
	switch c.Role() {
	case RoleDispatcher, RoleShiftLead:
		c.enqueue(map[string]any{"t": "state", "rev": rev, "state": compactDeskState(state)}, true)
		// Presence goes to the new desk and the other desks, never to engineers.
		c.enqueue(h.presenceFrame(), false)
		h.presenceToDesks(c)
	case RoleEngineer:
		c.enqueue(map[string]any{"t": "host", "online": true}, true)
		c.enqueue(engineerView(c.WorkerID(), state, h.opts.Now().UnixMilli(), h.airfieldRev.Load()), true)
		if c.WorkerID() != "" {
			h.dispatchQuiet(map[string]any{"type": string(engine.CmdSetLiveWorker), "workerId": c.WorkerID(), "live": true})
		}
		h.syncManualAck()
		h.presenceToDesks(nil)
	}
}

func (h *ShiftHost) RemoveClient(c *Client) {
	wasDesk := isWebDesk(c)
	roleIsDesk := isDeskRole(c.Role())
	wasEngineer := c.Role() == RoleEngineer
	workerID := c.WorkerID()
	h.mu.Lock()
	_, ok := h.clients[c]
	if ok {
		delete(h.clients, c)
		for i, existing := range h.clientOrder {
			if existing == c {
				h.clientOrder = append(h.clientOrder[:i], h.clientOrder[i+1:]...)
				break
			}
		}
	}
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
	if wasEngineer {
		if workerID != "" && !h.hasConnectedEngineer(workerID) {
			h.dispatchQuiet(map[string]any{"type": string(engine.CmdSetLiveWorker), "workerId": workerID, "live": false})
		}
		h.syncManualAck()
		h.presenceToDesks(nil)
	} else if roleIsDesk || wasDesk {
		h.presenceToDesks(nil)
	}
}

func (h *ShiftHost) clientsSnapshot() []*Client {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := make([]*Client, len(h.clientOrder))
	copy(out, h.clientOrder)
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
		"mode": st.AirfieldMode, "rev": h.airfieldRev.Load(),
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

// ForceDisconnectSID closes every socket of a revoked session with 4003
// session_revoked, matching revokeSession() in server/app.mjs:397-421:4003.
// Node sends no session_preempted frame for revocation.
func (h *ShiftHost) ForceDisconnectSID(sid string) int {
	if sid == "" {
		return 0
	}
	closed := 0
	for _, c := range h.clientsSnapshot() {
		if c.identity().SID == sid {
			c.requestClose(CloseUnauthorized, "session_revoked")
			closed++
		}
	}
	return closed
}

// ForceDisconnectJTI closes sockets bound to one revoked access-token jti
// with 4003 token_revoked (server/app.mjs:390-394:405-407).
func (h *ShiftHost) ForceDisconnectJTI(jti string) int {
	if jti == "" {
		return 0
	}
	closed := 0
	for _, c := range h.clientsSnapshot() {
		if c.identity().JTI == jti {
			c.requestClose(CloseUnauthorized, "token_revoked")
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
	if cmd.Type == engine.CmdSetAirfield {
		h.airfieldRev.Add(1)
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
	cmd, obj, decodeCode := decodeHostCommand(rawCmd)
	if decodeCode != "" {
		h.addEvent(h.opts.Now().UnixMilli(), actor, "command_rejected", map[string]any{
			"type": nil, "code": decodeCode, "role": role,
		})
		return decodeCode, nil
	}
	state := h.engine.State()
	c := &Client{}
	c.setIdentity(auth.Claims{Login: actor, Role: role, WorkerID: workerID})
	c.role.Store(role)
	nowMs := h.opts.Now().UnixMilli()
	if code := checkCommandWithObject(c, &cmd, obj, state); code != "" {
		typeName := any(nil)
		if t, ok := obj["type"].(string); ok {
			typeName = jsSlice(t, 40)
		}
		h.addEvent(nowMs, actor, "command_rejected", map[string]any{
			"type": typeName, "code": code, "role": role,
		})
		return code, nil
	}
	if cmd.Type == engine.CmdSetManualAck {
		set := make(map[string]struct{})
		order := make([]string, 0)
		if ids, ok := arrVal(obj["workerIds"]); ok {
			for _, item := range ids {
				if s, ok := item.(string); ok {
					if _, seen := set[s]; !seen {
						set[s] = struct{}{}
						order = append(order, s)
					}
				}
			}
		}
		h.mu.Lock()
		h.deskManualAck = set
		h.deskManualAckOrder = order
		h.mu.Unlock()
		h.syncManualAck()
		return "", nil
	}
	cmd = normalizeCommandForActor(cmd, commandActor{Login: actor, Role: role, WorkerID: workerID, External: true}, state.SimClockSec)
	if cmd.Type == engine.CmdSetAirfield {
		h.airfieldRev.Add(1)
	}
	before := h.engine.Version()
	if dispatchErr := h.engine.Dispatch(cmd); dispatchErr != nil {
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
		return "engine_error", dispatchErr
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
	out := make([]string, 0)
	seen := make(map[string]bool)
	for _, c := range h.clientsSnapshot() {
		if c.Role() != RoleEngineer {
			continue
		}
		wid := c.WorkerID()
		if wid == "" || seen[wid] {
			continue
		}
		seen[wid] = true
		out = append(out, wid)
	}
	return out
}

func (h *ShiftHost) hasConnectedEngineer(workerID string) bool {
	for _, c := range h.clientsSnapshot() {
		if c.Role() == RoleEngineer && c.WorkerID() == workerID {
			return true
		}
	}
	return false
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

// deskList mirrors Host.deskList() (server/host.mjs:817-828):
// [{login, role, count, devices}], aggregated by role:login, unique devices,
// sorted by role then login.
func (h *ShiftHost) deskList() []any {
	type entry struct {
		login   string
		role    string
		count   int
		devices []string
		seenDev map[string]bool
	}
	byKey := make(map[string]*entry)
	order := make([]string, 0)
	for _, c := range h.clientsSnapshot() {
		role := c.Role()
		if role != RoleDispatcher && role != RoleShiftLead {
			continue
		}
		login := c.Login()
		key := role + ":" + login
		e := byKey[key]
		if e == nil {
			e = &entry{login: login, role: role, seenDev: make(map[string]bool)}
			byKey[key] = e
			order = append(order, key)
		}
		e.count++
		if dev := c.Dev(); dev != "" && !e.seenDev[dev] {
			e.seenDev[dev] = true
			e.devices = append(e.devices, dev)
		}
	}
	entries := make([]*entry, 0, len(order))
	for _, k := range order {
		entries = append(entries, byKey[k])
	}
	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].role != entries[j].role {
			return entries[i].role < entries[j].role
		}
		return entries[i].login < entries[j].login
	})
	out := make([]any, 0, len(entries))
	for _, e := range entries {
		devs := e.devices
		if devs == nil {
			devs = []string{}
		}
		out = append(out, map[string]any{
			"login": e.login, "role": e.role, "count": e.count, "devices": devs,
		})
	}
	return out
}

func (h *ShiftHost) presenceFrame() map[string]any {
	return map[string]any{"t": "presence", "engineers": h.engineerIDs(), "desks": h.deskList()}
}

// presenceToDesks sends presence only to desk clients. skip (when non-nil)
// already received its initial presence frame.
func (h *ShiftHost) presenceToDesks(skip *Client) {
	frame := h.presenceFrame()
	for _, c := range h.clientsSnapshot() {
		if c == skip {
			continue
		}
		role := c.Role()
		if role == RoleDispatcher || role == RoleShiftLead {
			c.enqueue(frame, false)
		}
	}
}

// dispatchQuiet applies a server-originated command (SET_LIVE_WORKER,
// SET_MANUAL_ACK) without command ack/journal/publish side effects, matching
// direct engine.dispatch calls in server/host.mjs.
func (h *ShiftHost) dispatchQuiet(cmd map[string]any) {
	raw, err := json.Marshal(cmd)
	if err != nil {
		return
	}
	decoded, err := engine.DecodeCommand(raw)
	if err != nil {
		return
	}
	_ = h.engine.Dispatch(decoded)
}

// RefreshManualAck mirrors Host.refreshManualAck() (server/host.mjs:1713).
func (h *ShiftHost) RefreshManualAck() { h.syncManualAck() }

func (h *ShiftHost) refreshManualAck() { h.syncManualAck() }

// syncManualAck mirrors Host.#syncManualAck (server/host.mjs:1715-1719):
// manualAck = union(deskManualAck, connected engineerIds, externalAck workers).
func (h *ShiftHost) syncManualAck() {
	h.mu.Lock()
	order := append([]string(nil), h.deskManualAckOrder...)
	h.mu.Unlock()
	ids := make([]string, 0, len(order))
	seen := make(map[string]bool)
	add := func(id string) {
		if id == "" || seen[id] {
			return
		}
		seen[id] = true
		ids = append(ids, id)
	}
	for _, id := range order {
		add(id)
	}
	for _, id := range h.engineerIDs() {
		add(id)
	}
	for _, w := range h.engine.State().Workers {
		if w.ExternalAck != nil && *w.ExternalAck {
			add(w.ID)
		}
	}
	h.dispatchQuiet(map[string]any{"type": string(engine.CmdSetManualAck), "workerIds": ids})
}

// OnMessage handles all live WS inbound frames from docs/go-migration-contract.md.
// easter_egg is intentionally not implemented.
func (h *ShiftHost) OnMessage(c *Client, msg map[string]json.RawMessage) {
	switch stringField(msg, "t") {
	case "seen":
		var rev float64
		if json.Unmarshal(msg["rev"], &rev) == nil && !math.IsNaN(rev) && !math.IsInf(rev, 0) {
			c.recordSeen(int64(rev))
		}
	case "ping":
		// Node sends only a fresh engineer snapshot on ping (server/host.mjs:958-961);
		// hb comes exclusively from the 15 s heartbeat and only after auth.
		if c.Role() == RoleEngineer {
			c.enqueue(engineerView(c.WorkerID(), h.engine.State(), h.opts.Now().UnixMilli(), h.airfieldRev.Load()), false)
		}
	case "cmd":
		h.onCmd(c, msg)
	case "respond":
		// Legacy engineer-app protocol: server builds RESPOND without id.
		cmd := map[string]any{"type": string(engine.CmdRespond)}
		if raw, ok := msg["notificationId"]; ok {
			var v any
			if json.Unmarshal(raw, &v) == nil {
				cmd["notificationId"] = v
			}
		}
		if raw, ok := msg["accept"]; ok {
			var v any
			if json.Unmarshal(raw, &v) == nil {
				cmd["accept"] = v
			}
		}
		cmdRaw, _ := json.Marshal(cmd)
		h.execCommandEx(c, nil, false, "", cmdRaw)
	case "gps":
		h.onGPS(c, msg)
	case "gps_clear":
		h.onGPSClear(c)
	case "gps_mode":
		if stringField(msg, "mode") == "synthetic" {
			h.onGPSClear(c)
		}
	case "gps_state":
		h.onGPSState(c, msg)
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

func parseMessageObject(msg map[string]json.RawMessage) (map[string]any, bool) {
	raw, err := json.Marshal(msg)
	if err != nil {
		return nil, false
	}
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return nil, false
	}
	m, ok := v.(map[string]any)
	return m, ok && m != nil
}

func parseRawID(raw json.RawMessage) (any, bool) {
	if len(raw) == 0 {
		return nil, false
	}
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return nil, true
	}
	return v, true
}

func (h *ShiftHost) onCmd(c *Client, msg map[string]json.RawMessage) {
	id, idPresent := parseRawID(msg["id"])
	cid := ""
	cidRaw := ""
	if raw, ok := msg["cid"]; ok {
		var s string
		if json.Unmarshal(raw, &s) == nil {
			cidRaw = s
			cid = jsSlice(s, 40)
		}
	}
	if cid != "" {
		if body := h.lookupHandledCID(cid); body != nil {
			ack := map[string]any{"t": "ack"}
			if idPresent {
				ack["id"] = id
			}
			replyCid := cid
			if cidRaw != "" {
				replyCid = cidRaw
			}
			ack["cid"] = replyCid
			for k, v := range body {
				ack[k] = v
			}
			c.enqueue(ack, true)
			return
		}
	}
	h.execCommandEx(c, id, idPresent, cid, msg["cmd"])
}

func (h *ShiftHost) execCommand(c *Client, id any, cid string, rawCmd json.RawMessage) {
	h.execCommandEx(c, id, id != nil, cid, rawCmd)
}

func (h *ShiftHost) execCommandEx(c *Client, id any, idPresent bool, cid string, rawCmd json.RawMessage) {
	cmd, obj, decodeCode := decodeHostCommand(rawCmd)
	typeName := any(nil)
	if obj != nil {
		if t, ok := obj["type"].(string); ok {
			typeName = jsSlice(t, 40)
		}
	}
	if decodeCode != "" {
		h.rejectCommand(c, id, idPresent, cid, typeName, decodeCode)
		return
	}
	state := h.engine.State()
	if code := checkCommandWithObject(c, &cmd, obj, state); code != "" {
		h.rejectCommand(c, id, idPresent, cid, typeName, code)
		return
	}
	if cmd.Type == engine.CmdSetManualAck {
		// Node special-cases SET_MANUAL_ACK before normalize/dispatch:
		// deskManualAck is replaced and merged with connected engineers and
		// externalAck workers (server/host.mjs:1246-1253,1715-1719).
		set := make(map[string]struct{})
		order := make([]string, 0)
		if ids, ok := arrVal(obj["workerIds"]); ok {
			for _, item := range ids {
				if s, ok := item.(string); ok {
					if _, seen := set[s]; !seen {
						set[s] = struct{}{}
						order = append(order, s)
					}
				}
			}
		}
		h.mu.Lock()
		h.deskManualAck = set
		h.deskManualAckOrder = order
		h.mu.Unlock()
		h.syncManualAck()
		h.replyCommand(c, id, idPresent, cid, true, "")
		return
	}
	if cmd.Type == engine.CmdSetAirfield {
		h.airfieldRev.Add(1)
	}
	actor := c.Login()
	if actor == "" {
		actor = c.WorkerID()
	}
	cmd = normalizeCommandForActor(cmd, commandActor{
		Login: actor, Role: c.Role(), WorkerID: c.WorkerID(), Dev: c.Dev(), DevName: c.DevName(),
	}, state.SimClockSec)
	beforeVer := h.engine.Version()
	if err := h.engine.Dispatch(cmd); err != nil {
		var cmdErr engine.CommandError
		if errors.As(err, &cmdErr) {
			h.rejectCommand(c, id, idPresent, cid, jsSlice(string(cmd.Type), 40), string(cmdErr))
			return
		}
		h.addEvent(h.opts.Now().UnixMilli(), c.Login(), "command_failed", map[string]any{
			"type": string(cmd.Type), "error": err.Error(),
		})
		h.replyCommand(c, id, idPresent, cid, false, "engine_error")
		return
	}
	nowMs := h.opts.Now().UnixMilli()
	if h.store != nil && cmd.Type != engine.CmdSetManualAck {
		payload := cmd.Payload
		if dev := c.Dev(); dev != "" {
			if pm, ok := payloadObject(payload); ok {
				pm["device"] = dev
				if name := c.DevName(); name != "" {
					pm["deviceName"] = name
				} else {
					pm["deviceName"] = nil
				}
				if raw, err := json.Marshal(pm); err == nil {
					payload = raw
				}
			}
		}
		_ = h.store.AddCommand(store.Command{
			TS: nowMs, SimSec: state.SimClockSec, Actor: actor,
			Role: c.Role(), Type: string(cmd.Type), Payload: payload, Room: h.code,
		})
	}
	h.replyCommand(c, id, idPresent, cid, true, "")
	if h.engine.Version() != beforeVer {
		h.publishEngineEvents()
		h.broadcastStateSnapshot()
	}
}

func (h *ShiftHost) rejectCommand(c *Client, id any, idPresent bool, cid string, typeName any, code string) {
	h.addEvent(h.opts.Now().UnixMilli(), c.Login(), "command_rejected", map[string]any{
		"type": typeName, "code": code, "role": c.Role(),
	})
	h.replyCommand(c, id, idPresent, cid, false, code)
	if c.Role() == RoleEngineer {
		c.enqueue(map[string]any{
			"t": "error", "code": code, "message": commandErrorMessage(code),
		}, true)
	}
}

func (h *ShiftHost) replyCommand(c *Client, id any, idPresent bool, cid string, ok bool, errCode string) {
	body := map[string]any{"ok": ok}
	if !ok && errCode != "" {
		body["error"] = errCode
		body["message"] = commandErrorMessage(errCode)
	}
	if cid != "" {
		h.rememberHandledCID(cid, body)
	}
	if c != nil && idPresent {
		ack := map[string]any{"t": "ack", "id": id}
		if cid != "" {
			ack["cid"] = cid
		}
		for k, v := range body {
			ack[k] = v
		}
		c.enqueue(ack, true)
	}
}

func (h *ShiftHost) rememberHandledMemory(cid string, body map[string]any) {
	copyBody := make(map[string]any, len(body))
	for k, v := range body {
		copyBody[k] = v
	}
	h.handledMu.Lock()
	if _, exists := h.handledCids[cid]; !exists {
		h.handledOrder = append(h.handledOrder, cid)
	}
	h.handledCids[cid] = copyBody
	if len(h.handledOrder) > handledCidsMax {
		old := h.handledOrder[0]
		h.handledOrder = h.handledOrder[1:]
		delete(h.handledCids, old)
	}
	h.handledMu.Unlock()
}

func (h *ShiftHost) rememberHandledCID(cid string, body map[string]any) {
	h.rememberHandledMemory(cid, body)
	if h.store != nil {
		if raw, err := json.Marshal(body); err == nil {
			_ = h.store.SaveHandledCID(cid, h.opts.Now().UnixMilli(), raw, h.code)
		}
	}
}

func (h *ShiftHost) lookupHandledCID(cid string) map[string]any {
	if cid == "" {
		return nil
	}
	h.handledMu.Lock()
	if b, ok := h.handledCids[cid]; ok {
		copyBody := make(map[string]any, len(b))
		for k, v := range b {
			copyBody[k] = v
		}
		h.handledMu.Unlock()
		return copyBody
	}
	h.handledMu.Unlock()
	if h.store != nil {
		if raw, err := h.store.HandledCID(cid, h.code); err == nil && len(raw) > 0 {
			var stored map[string]any
			if json.Unmarshal(raw, &stored) == nil && stored != nil {
				if _, hasOK := stored["ok"]; hasOK {
					body := make(map[string]any)
					for _, k := range []string{"ok", "error", "message"} {
						if v, ok := stored[k]; ok {
							body[k] = v
						}
					}
					h.rememberHandledMemory(cid, body)
					return body
				}
			}
		}
	}
	return nil
}

func (h *ShiftHost) buildAck(id any, cid string, ok bool, errCode string) map[string]any {
	ack := map[string]any{"t": "ack", "ok": ok}
	if id != nil {
		ack["id"] = id
	}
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

func (h *ShiftHost) onGPSClear(c *Client) {
	if c.Role() != RoleEngineer || c.WorkerID() == "" {
		return
	}
	c.mu.Lock()
	c.lastGpsFix = nil
	c.gpsAt = 0
	c.mu.Unlock()
	h.dispatchQuiet(map[string]any{"type": string(engine.CmdGPSClear), "workerId": c.WorkerID()})
}

func (h *ShiftHost) onGPS(c *Client, msg map[string]json.RawMessage) {
	if c.Role() != RoleEngineer || c.WorkerID() == "" {
		return
	}
	now := h.opts.Now().UnixMilli()
	c.mu.Lock()
	gpsAt := c.gpsAt
	prev := c.lastGpsFix
	c.mu.Unlock()
	if now-gpsAt < gpsMinIntervalMs {
		return
	}
	obj, ok := parseMessageObject(msg)
	if !ok {
		return
	}
	accuracy, okAcc := numVal(obj["accuracyM"])
	x, xok := numVal(obj["x"])
	y, yok := numVal(obj["y"])
	relative := obj["relative"] == true
	if !relative {
		lat, okLat := numVal(obj["lat"])
		lon, okLon := numVal(obj["lon"])
		if okLat && okLon {
			if mx, my, mapped := hubGeoToMap(h.engine.State(), lat, lon); mapped {
				x, y, xok, yok, relative = mx, my, true, true, false
			}
		}
	}
	if !xok || !yok || !okAcc || x < 0 || x > 100 || y < 0 || y > 100 || accuracy < 0 {
		return
	}
	wid := c.WorkerID()
	if accuracy > 250 {
		h.addEvent(now, c.Login(), "track_error", map[string]any{
			"obj": wid, "reason": "outlier_accuracy", "accuracyM": accuracy,
		})
		return
	}
	if prev != nil {
		dtSec := math.Max(0.1, float64(now-prev.T)/1000)
		distM := math.Hypot((x-prev.X)*40, (y-prev.Y)*28)
		speed := distM / dtSec
		if speed > 23.5 && distM > 10.0 {
			h.addEvent(now, c.Login(), "track_error", map[string]any{
				"obj": wid, "reason": "outlier_speed", "speedMps": math.Round(speed*10) / 10,
			})
			return
		}
	}
	c.mu.Lock()
	c.lastGpsFix = &gpsClientFix{X: x, Y: y, T: now}
	c.gpsAt = now
	c.mu.Unlock()
	h.dispatchQuiet(map[string]any{
		"type": string(engine.CmdGPSFix), "workerId": wid,
		"x": x, "y": y, "accuracyM": accuracy, "relative": relative,
	})
}

func (h *ShiftHost) onGPSState(c *Client, msg map[string]json.RawMessage) {
	obj, _ := parseMessageObject(msg)
	stateStr, _ := obj["state"].(string)
	ev := "gps_recovered"
	if stateStr == "LOST" {
		ev = "gps_lost"
	}
	wid := c.WorkerID()
	w := findWorkerState(h.engine.State(), wid)
	data := map[string]any{"workerId": nullable(wid)}
	if w != nil {
		data["workerName"] = w.Name
	}
	var lastFix any = float64(0)
	if v, exists := obj["lastFixSecAgo"]; exists && v != nil {
		lastFix = v
	}
	data["lastFixSecAgo"] = lastFix
	h.addEvent(h.opts.Now().UnixMilli(), c.Login(), ev, data)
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
			cl.enqueue(engineerView(cl.WorkerID(), state, nowMs, h.airfieldRev.Load()), true)
		}
	}
}

func (h *ShiftHost) onChatHistory(c *Client, msg map[string]json.RawMessage) {
	limit := 100
	if raw, ok := msg["limit"]; ok && len(raw) > 0 {
		var v any
		if json.Unmarshal(raw, &v) == nil {
			if n, ok := numVal(v); ok {
				f := math.Max(1, math.Min(200, n))
				limit = int(f)
			}
		}
	}
	msgs := h.chatSnapshot(limit)
	c.enqueue(map[string]any{"t": "chat_history", "messages": chatWireList(msgs)}, false)
}

// ensureChatLoadedLocked loads persisted history once while h.chatMu is held.
func (h *ShiftHost) ensureChatLoadedLocked() {
	if len(h.chatMessages) > 0 || h.store == nil {
		return
	}
	msgs, err := h.store.ListChatMessages(h.code, 300)
	if err != nil || len(msgs) == 0 {
		return
	}
	// Store returns newest first; live memory is chronological.
	chron := make([]store.ChatMessage, 0, len(msgs))
	for i := len(msgs) - 1; i >= 0; i-- {
		m := msgs[i]
		if m.Timestamp == 0 {
			m.Timestamp = m.CreatedAt
		}
		if len(m.Reactions) == 0 || string(m.Reactions) == "{}" {
			m.Reactions = nil
		}
		chron = append(chron, m)
	}
	h.chatMessages = chron
}

// chatSnapshot returns the last limit messages from the shift chat memory
// (Node keeps this.chatMessages, up to 50 live entries after restore).
func (h *ShiftHost) chatSnapshot(limit int) []store.ChatMessage {
	h.chatMu.Lock()
	defer h.chatMu.Unlock()
	h.ensureChatLoadedLocked()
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

func chatString(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	if v == nil {
		return ""
	}
	return fmt.Sprint(v)
}

func (h *ShiftHost) onChatMsg(c *Client, msg map[string]json.RawMessage) {
	// Node protocol wraps the message in {t:'chat_msg', message:{...}}; the
	// legacy flat shape (fields on the envelope) is also accepted.
	var payload map[string]any
	if raw, ok := msg["message"]; ok {
		var inner any
		if json.Unmarshal(raw, &inner) != nil {
			return
		}
		m, ok := inner.(map[string]any)
		if !ok || m == nil {
			return
		}
		payload = m
	} else {
		m, ok := parseMessageObject(msg)
		if !ok {
			return
		}
		payload = m
	}
	text := ""
	if s, ok := payload["text"].(string); ok {
		text = jsSlice(s, 3000)
	}
	optURL := func(key string) string {
		s, ok := payload[key].(string)
		if !ok || jsLen(s) > 8_000_000 {
			return ""
		}
		return s
	}
	photoURL := optURL("photoUrl")
	videoURL := optURL("videoUrl")
	fileURL := optURL("fileUrl")
	audioURL := optURL("audioUrl")
	fileName := ""
	if s, ok := payload["fileName"].(string); ok {
		fileName = jsSlice(s, 255)
	}
	var fileSize *int64
	if f, ok := numVal(payload["fileSize"]); ok {
		v := int64(f)
		fileSize = &v
	}
	var audioDuration *float64
	if f, ok := numVal(payload["audioDuration"]); ok {
		v := f
		audioDuration = &v
	}
	transcription := ""
	if s, ok := payload["transcription"].(string); ok {
		transcription = jsSlice(s, 3000)
	}
	if text == "" && photoURL == "" && videoURL == "" && fileURL == "" && audioURL == "" {
		return
	}
	to := "all"
	if s, ok := payload["recipientId"].(string); ok {
		to = jsSlice(s, 80)
	}
	room := h.code
	if s, ok := payload["room"].(string); ok && s != "" {
		room = s
	} else if room == "" {
		room = "local"
	}
	id := ""
	if s, ok := payload["id"].(string); ok {
		id = s
	} else {
		nowMs := h.opts.Now().UnixMilli()
		id = fmt.Sprintf("msg_%d_%04x", nowMs, h.chatSeq.Add(1)&0xffff)
	}
	senderID := c.WorkerID()
	if senderID == "" {
		if isDeskRole(c.Role()) {
			if s, ok := payload["senderId"].(string); ok && s != "" {
				senderID = jsSlice(s, 80)
			} else {
				senderID = "desk"
			}
		} else {
			senderID = c.Login()
			if senderID == "" {
				senderID = "user"
			}
		}
	}
	senderName := ""
	if s, ok := payload["senderName"].(string); ok {
		senderName = jsSlice(s, 80)
	} else {
		senderName = c.WorkerID()
		if senderName == "" {
			senderName = c.Login()
		}
		if senderName == "" {
			senderName = "Пользователь"
		}
	}
	stand := ""
	if s, ok := payload["stand"].(string); ok {
		stand = jsSlice(s, 20)
	}
	tail := ""
	if s, ok := payload["tail"].(string); ok {
		tail = jsSlice(s, 20)
	}
	simTime := 0.0
	if f, ok := numVal(payload["simTime"]); ok {
		simTime = math.Round(f)
	} else if h.engine != nil {
		simTime = math.Round(h.engine.State().SimClockSec)
	}
	nowMs := h.opts.Now().UnixMilli()
	rec := store.ChatMessage{
		ID: id, Room: room, SenderID: senderID, SenderName: senderName,
		SenderRole: c.Role(), Stand: stand, Tail: tail,
		RecipientID: to, Text: text, PhotoURL: photoURL,
		VideoURL: videoURL, FileURL: fileURL, FileName: fileName,
		FileSize: fileSize, AudioURL: audioURL, AudioDuration: audioDuration,
		Transcription: transcription, CreatedAt: nowMs, Timestamp: nowMs,
		SimTime: simTime, Read: false,
	}
	h.chatMu.Lock()
	h.ensureChatLoadedLocked()
	h.chatMessages = append(h.chatMessages, rec)
	if len(h.chatMessages) > 50 {
		h.chatMessages = h.chatMessages[1:]
	}
	h.chatMu.Unlock()
	if h.store != nil {
		_ = h.store.SaveChatMessage(rec)
	}
	wire := map[string]any{"t": "chat_msg", "message": chatWire(rec)}
	for _, cl := range h.clientsSnapshot() {
		if cl == c || !chatRecipientMatches(cl, to) {
			continue
		}
		cl.enqueue(wire, false)
	}
}

func (h *ShiftHost) onChatUpdate(c *Client, msg map[string]json.RawMessage) {
	obj, ok := parseMessageObject(msg)
	if !ok {
		return
	}
	id, ok := obj["id"].(string)
	if !ok || id == "" {
		return
	}
	uid := ""
	if s, ok := obj["senderId"].(string); ok && s != "" {
		uid = jsSlice(s, 80)
	} else if c.WorkerID() != "" {
		uid = c.WorkerID()
	} else if c.Login() != "" {
		uid = c.Login()
	} else {
		uid = "desk"
	}
	h.chatMu.Lock()
	h.ensureChatLoadedLocked()
	idx := -1
	for i := range h.chatMessages {
		if h.chatMessages[i].ID == id {
			idx = i
			break
		}
	}
	if idx < 0 {
		h.chatMu.Unlock()
		return
	}
	target := &h.chatMessages[idx]
	isOwner := target.SenderID == uid
	isModerator := isDeskRole(c.Role()) || c.Role() == RoleShiftLead
	_, hasText := obj["text"]
	if !isOwner && !isModerator && (hasText || truthy(obj["deletedForEveryone"])) {
		h.chatMu.Unlock()
		return
	}
	changed := false
	if text, ok := obj["text"].(string); ok {
		target.Text = jsSlice(text, 3000)
		target.Edited = true
		nowMs := h.opts.Now().UnixMilli()
		target.EditedAt = &nowMs
		changed = true
	}
	if truthy(obj["deletedForEveryone"]) {
		target.DeletedForEveryone = true
		target.Text = "Сообщение удалено"
		target.PhotoURL = ""
		target.VideoURL = ""
		target.FileURL = ""
		target.FileName = ""
		target.FileSize = nil
		target.AudioURL = ""
		target.Transcription = ""
		changed = true
	}
	if emoji, ok := obj["reaction"].(string); ok && emoji != "" {
		reactMap := map[string][]string{}
		if len(target.Reactions) > 0 {
			_ = json.Unmarshal(target.Reactions, &reactMap)
		}
		alreadyHad := false
		for _, u := range reactMap[emoji] {
			if u == uid {
				alreadyHad = true
				break
			}
		}
		next := map[string][]string{}
		for k, uids := range reactMap {
			cleaned := make([]string, 0, len(uids))
			for _, u := range uids {
				if u != uid {
					cleaned = append(cleaned, u)
				}
			}
			if len(cleaned) > 0 {
				next[k] = cleaned
			}
		}
		if !alreadyHad {
			next[emoji] = append(next[emoji], uid)
		}
		if b, err := json.Marshal(next); err == nil {
			target.Reactions = b
		}
		changed = true
	}
	snapshot := *target
	h.chatMu.Unlock()
	if changed && h.store != nil {
		_ = h.store.UpdateChatMessage(snapshot)
	}
	h.broadcast(map[string]any{"t": "chat_updated", "message": chatWire(snapshot)}, true)
}

func (h *ShiftHost) onChatRead(c *Client, msg map[string]json.RawMessage) {
	raw, exists := msg["contactId"]
	if !exists {
		return
	}
	var cv any
	if json.Unmarshal(raw, &cv) != nil || !truthy(cv) {
		return
	}
	contactID := chatString(cv)
	uid := c.WorkerID()
	if uid == "" {
		uid = c.Login()
	}
	if uid == "" {
		uid = "desk"
	}
	updatedIDs := make([]string, 0)
	h.chatMu.Lock()
	h.ensureChatLoadedLocked()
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

// chatWire mirrors the object literal in server/host.mjs:1077-1100: every
// nullable field is present as null, createdAt is absent, and
// edited/editedAt/deletedForEveryone/reactions appear only once set.
func chatWire(m store.ChatMessage) map[string]any {
	nilIfEmpty := func(s string) any {
		if s == "" {
			return nil
		}
		return s
	}
	ts := m.Timestamp
	if ts == 0 {
		ts = m.CreatedAt
	}
	out := map[string]any{
		"id":            m.ID,
		"room":          m.Room,
		"senderId":      m.SenderID,
		"senderName":    m.SenderName,
		"senderRole":    m.SenderRole,
		"stand":         nilIfEmpty(m.Stand),
		"tail":          nilIfEmpty(m.Tail),
		"recipientId":   m.RecipientID,
		"text":          m.Text,
		"photoUrl":      nilIfEmpty(m.PhotoURL),
		"videoUrl":      nilIfEmpty(m.VideoURL),
		"fileUrl":       nilIfEmpty(m.FileURL),
		"fileName":      nilIfEmpty(m.FileName),
		"fileSize":      m.FileSize,
		"audioUrl":      nilIfEmpty(m.AudioURL),
		"audioDuration": m.AudioDuration,
		"transcription": nilIfEmpty(m.Transcription),
		"timestamp":     ts,
		"simTime":       m.SimTime,
		"read":          m.Read,
	}
	if m.Edited {
		out["edited"] = true
	}
	if m.EditedAt != nil {
		out["editedAt"] = *m.EditedAt
	}
	if m.DeletedForEveryone {
		out["deletedForEveryone"] = true
	}
	if len(m.Reactions) > 0 {
		var tmp any
		if json.Unmarshal(m.Reactions, &tmp) == nil && tmp != nil {
			out["reactions"] = tmp
		}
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

func engineerMccView(t engine.OtoTask) map[string]any {
	out := map[string]any{"phase": t.Mcc.Phase}
	if t.Mcc.Finding != "" {
		out["finding"] = t.Mcc.Finding
	}
	if t.Mcc.Phase == "PENDING" && t.Mcc.Proposal != nil {
		out["proposal"] = t.Mcc.Proposal.Decision
	}
	if t.Mcc.Decision != "" {
		out["decision"] = t.Mcc.Decision
	}
	if t.Mel != "" {
		out["mel"] = t.Mel
	}
	if t.Mcc.Phase == "DECIDED" && t.PartPlan != nil && !t.PartPlan.Delivered {
		out["waitingPart"] = true
	}
	return out
}

func engineerEmergencyView(e *engine.Emergency, me *engine.Worker) map[string]any {
	if e == nil || me == nil {
		return nil
	}
	var entry *engine.EmergencyRollEntry
	for i := range e.Roll {
		if e.Roll[i].WorkerID == me.ID {
			entry = &e.Roll[i]
			break
		}
	}
	if entry == nil && me.OffShift != nil && *me.OffShift {
		return nil
	}
	zoneText := ""
	switch e.Zone.Kind {
	case "ALL":
		zoneText = "весь аэродром"
	case "NORTH":
		zoneText = "северный комплекс"
	case "SOUTH":
		zoneText = "южный комплекс"
	default:
		rad := 0.0
		if e.Zone.RadiusM != nil {
			rad = *e.Zone.RadiusM
		}
		zoneText = fmt.Sprintf("радиус %.0f м", math.Round(rad))
	}
	base := map[string]any{
		"workerId": me.ID, "id": e.ID, "kind": e.Kind, "label": e.Label,
		"declaredSimSec": e.DeclaredSimSec, "zoneText": zoneText,
	}
	if e.Reason != "" {
		base["reason"] = e.Reason
	}
	if entry != nil {
		base["affected"] = true
		base["shelterLabel"] = entry.ShelterLabel
		base["state"] = entry.State
		base["acked"] = entry.AckSimSec != nil
	} else {
		base["affected"] = false
		base["shelterLabel"] = ""
		base["state"] = "EN_ROUTE"
		base["acked"] = true
	}
	return map[string]any{"emergencies": []any{base}}
}

func engineerView(workerID string, st engine.State, nowMs int64, airfieldRev int64) map[string]any {
	workers := make([]any, 0, 1)
	var me *engine.Worker
	for i := range st.Workers {
		if st.Workers[i].ID != workerID {
			continue
		}
		w := st.Workers[i]
		me = &w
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
		if t.Priority == "AOG" && len(t.PriorityLog) > 0 && t.PriorityLog[len(t.PriorityLog)-1].By != "" {
			item["aogBy"] = t.PriorityLog[len(t.PriorityLog)-1].By
		}
		if t.Part != nil {
			item["part"] = t.Part
		}
		if t.PartPlan != nil {
			item["partPlan"] = t.PartPlan
		}
		if t.Mcc != nil {
			item["mcc"] = engineerMccView(t)
		}
		if t.EngineerNote != "" {
			item["engineerNote"] = t.EngineerNote
		}
		tasks = append(tasks, item)
	}
	out := map[string]any{
		"t":              "snapshot",
		"sentAtMs":       nowMs,
		"simClockSec":    rounded(st.SimClockSec),
		"shiftStartHour": st.ShiftStartHour,
		"airfield":       map[string]any{"mode": st.AirfieldMode, "key": fmt.Sprintf("%s:%d", st.AirfieldMode, airfieldRev)},
		"workers":        workers,
		"notifications":  notifs,
		"closures":       st.Closures,
		"tasks":          tasks,
	}
	if em := engineerEmergencyView(st.Emergency, me); em != nil {
		for k, v := range em {
			out[k] = v
		}
	}
	return out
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
