package hub

import "github.com/dimk-charg3d/lineops/engine-go/internal/engine"

// SetTickObserver installs the per-tick state observer on one room host.
func (h *ShiftHost) SetTickObserver(fn func(string, engine.State)) {
	h.mu.Lock()
	h.onTick = fn
	h.mu.Unlock()
}

// SetTickObserver installs an observer on every open room and on rooms created
// later. The integration layer uses it to observe engine state for the API
// event feed on each tick, exactly like Node's room.host.feed.observe() call.
func (m *RoomManager) SetTickObserver(fn func(string, engine.State)) {
	m.mu.Lock()
	m.tickObserver = fn
	rooms := make([]*Room, 0, len(m.rooms))
	for _, room := range m.rooms {
		rooms = append(rooms, room)
	}
	m.mu.Unlock()
	for _, room := range rooms {
		room.Host.SetTickObserver(fn)
	}
}
