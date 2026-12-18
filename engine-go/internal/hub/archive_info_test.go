package hub

import (
	"reflect"
	"testing"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
)

// TestArchiveInfoKeepsSeenDesksAndEngineers mirrors Host.archiveInfo(): the
// shift report counts desks and engineers that ever connected, even if they
// disconnected before the shift closed.
func TestArchiveInfoKeepsSeenDesksAndEngineers(t *testing.T) {
	st := newTestStore(t)
	rooms := NewRoomManagerWith(DefaultOptions())
	t.Cleanup(rooms.CloseAll)
	room, err := rooms.Create("AAAA", []byte(testSnapshot), st)
	if err != nil {
		t.Fatalf("create room: %v", err)
	}

	desk := deskClient("desk1")
	room.Host.AddClient(desk)
	telegram := deskClient("tg:lead")
	room.Host.AddClient(telegram)
	engineer := &Client{send: make(chan []byte, 8)}
	engineer.role.Store(RoleEngineer)
	engineer.setIdentity(auth.Claims{Login: "w-b1-01", WorkerID: "w-b1-01"})
	room.Host.AddClient(engineer)

	// The report is built after the sockets are gone.
	room.Host.RemoveClient(desk)
	room.Host.RemoveClient(telegram)
	room.Host.RemoveClient(engineer)

	desks, engineers := room.Host.ArchiveInfo()
	if want := []string{"desk1"}; !reflect.DeepEqual(desks, want) {
		t.Fatalf("desks = %v, want %v (Telegram bot excluded)", desks, want)
	}
	if engineers != 1 {
		t.Fatalf("engineers = %d, want 1", engineers)
	}
}

// TestArchiveInfoStartsEmpty keeps the report honest for a shift where nobody
// has connected yet.
func TestArchiveInfoStartsEmpty(t *testing.T) {
	st := newTestStore(t)
	rooms := NewRoomManagerWith(DefaultOptions())
	t.Cleanup(rooms.CloseAll)
	room, err := rooms.Create("BBBB", []byte(testSnapshot), st)
	if err != nil {
		t.Fatalf("create room: %v", err)
	}
	desks, engineers := room.Host.ArchiveInfo()
	if len(desks) != 0 || engineers != 0 {
		t.Fatalf("archive info = %v/%d, want empty", desks, engineers)
	}
}
