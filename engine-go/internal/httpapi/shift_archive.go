package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"

	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
)

// AIRPORT_KEY_RE from server/app.mjs:53.
var airportKeyRe = regexp.MustCompile(`^(SVO|CUSTOM:[a-z0-9]{1,13})$`)

// isResumable mirrors isResumable() in server/shiftSummary.mjs:120-125.
func (d *deps) isResumable(code string) bool {
	if d.Store == nil {
		return false
	}
	room, err := d.Store.GetRoom(code)
	if err != nil || room == nil || room.ClosedAt == nil {
		return false
	}
	if room.CloseReason == "closed_by_desk" {
		return false
	}
	if d.Now().UnixMilli()-*room.ClosedAt > 24*60*60*1000 {
		return false
	}
	if len(room.Summary) == 0 {
		return false
	}
	var summary struct {
		Tasks struct {
			Total float64 `json:"total"`
		} `json:"tasks"`
	}
	if json.Unmarshal(room.Summary, &summary) != nil {
		return false
	}
	return summary.Tasks.Total > 0
}

// markRoomReopened clears the archive marker and records Node's room_reopened
// event (server/rooms.mjs:186-188).
func (d *deps) markRoomReopened(code string) {
	if d.Store == nil {
		return
	}
	stored, err := d.Store.GetRoom(code)
	if err != nil || stored == nil {
		return
	}
	data := map[string]any{"reason": stored.CloseReason}
	if stored.ClosedAt != nil {
		data["closedAt"] = *stored.ClosedAt
	}
	d.addEvent("system", "room_reopened", data, code)
	stored.ClosedAt = nil
	stored.CloseReason = ""
	if err := d.Store.UpsertRoom(*stored); err != nil && d.log != nil {
		d.log.Printf("reopen room %s: %v", code, err)
	}
}

// reopenClosedShift mirrors RoomManager.reopen() for the HTTP layer: same code,
// latest snapshot, refuses shifts closed from the desk.
func (d *deps) reopenClosedShift(code string) (*hub.Room, bool) {
	if d.Store == nil {
		return nil, false
	}
	code = strings.ToUpper(strings.TrimSpace(code))
	stored, err := d.Store.GetRoom(code)
	if err != nil || stored == nil || stored.ClosedAt == nil || stored.CloseReason == "closed_by_desk" {
		return nil, false
	}
	snap, err := d.Store.LatestSnapshot(code)
	if err != nil || snap == nil || len(snap.Data) == 0 {
		return nil, false
	}
	if _, ok := d.Rooms.Get(code); ok {
		return nil, false
	}
	room, err := d.Rooms.Reopen(code, d.Store, d.Snapshot)
	if err != nil {
		return nil, false
	}
	d.markRoomReopened(code)
	return room, true
}

// createRoomFromArchive mirrors createRoomFor({fromArchive}) — a new code whose
// engine starts from the archived final snapshot (server/rooms.mjs:109-130).
func (d *deps) createRoomFromArchive(fromCode, owner string) (*hub.Room, error) {
	if d.Store == nil {
		return nil, errors.New("httpapi: no store")
	}
	snap, err := d.Store.LatestSnapshot(fromCode)
	if err != nil || snap == nil || len(snap.Data) == 0 {
		return nil, errors.New("httpapi: no archive snapshot")
	}
	var last error
	for i := 0; i < 8; i++ {
		code := randomRoomCode()
		if _, exists := d.Rooms.Get(code); exists {
			continue
		}
		if _, err := d.Rooms.Create(code, snap.Data, d.Store); err != nil {
			last = err
			if errors.Is(err, hub.ErrNoFreeRooms) {
				return nil, err
			}
			if strings.Contains(err.Error(), "already exists") {
				continue
			}
			return nil, err
		}
		now := d.Now().UnixMilli()
		if err := d.Store.UpsertRoom(store.Room{
			Code: code, CreatedAt: now, LastDeskAt: now, Owner: owner,
		}); err != nil {
			d.Rooms.Close(code)
			return nil, err
		}
		_ = d.Store.SaveSnapshot(store.Snapshot{TS: now, SimSec: snap.SimSec, Data: snap.Data, Room: code})
		d.addEvent("system", "room_opened", map[string]any{"resumedFrom": fromCode}, code)
		d.addEvent("system", "shift_restored", map[string]any{"ts": now, "simSec": snap.SimSec}, code)
		room, ok := d.Rooms.Get(code)
		if !ok {
			return nil, errors.New("httpapi: archive room did not open")
		}
		return room, nil
	}
	if last != nil {
		return nil, last
	}
	return nil, fmt.Errorf("httpapi: no free room code")
}

func (d *deps) inheritShiftAccess(from, to string) error {
	if from == to {
		return nil
	}
	d.accessMu.Lock()
	defer d.accessMu.Unlock()
	access, err := d.loadShiftAccess()
	if err != nil {
		return err
	}
	entry, ok := access[from]
	if !ok {
		return nil
	}
	access[to] = shiftAccessEntry{
		Pin:     entry.Pin,
		Members: append([]string(nil), entry.Members...),
	}
	return d.saveShiftAccess(access)
}

// normalizedClosedRooms returns closed rooms newest-first, optionally filtered
// by Node owner (empty string means built-in/shared owners).
func (d *deps) normalizedClosedRooms(limit int, owner string, filterOwner bool) []store.Room {
	if d.Store == nil {
		return []store.Room{}
	}
	rooms, _ := d.Store.ListRooms(true, "", 500)
	out := make([]store.Room, 0, limit)
	for _, room := range rooms {
		if filterOwner && normalizedRoomOwner(room.Owner) != owner {
			continue
		}
		out = append(out, room)
		if len(out) >= limit {
			break
		}
	}
	return out
}
