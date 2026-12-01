package hub

import (
	"errors"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
)

// deskClient is the smallest authenticated desk socket the manager needs: a
// buffered outbound queue so AddClient never blocks and the DISPATCHER role.
func deskClient(login string) *Client {
	c := &Client{send: make(chan []byte, 8)}
	c.role.Store(RoleDispatcher)
	c.setIdentity(auth.Claims{Login: login})
	return c
}

// TestRoomCapacityEvictsIdleRoom mirrors server/rooms.mjs #makeRoom: a full
// manager closes the oldest room without a desk, and refuses to create at all
// when every room has one.
func TestRoomCapacityEvictsIdleRoom(t *testing.T) {
	nowMs := int64(1_000)
	opts := testOptions()
	opts.MaxRooms = 1
	opts.Now = func() time.Time { return time.UnixMilli(nowMs) }

	t.Run("idle room is evicted", func(t *testing.T) {
		st := newTestStore(t)
		rooms := NewRoomManagerWith(opts)
		t.Cleanup(rooms.CloseAll)

		first, err := rooms.Create("AAAA", []byte(testSnapshot), st)
		if err != nil {
			t.Fatalf("create A: %v", err)
		}
		if _, err := rooms.Create("BBBB", []byte(testSnapshot), st); err != nil {
			t.Fatalf("create B: %v", err)
		}
		if _, ok := rooms.Get("AAAA"); ok {
			t.Fatal("evicted room A is still open")
		}
		if !first.isClosed() {
			t.Fatal("evicted room A was not closed")
		}
		if reason := first.CloseReason(); reason != "evicted" {
			t.Fatalf("room A close reason = %q, want evicted", reason)
		}
		if _, ok := rooms.Get("BBBB"); !ok {
			t.Fatal("new room B is not live")
		}
	})

	t.Run("oldest idle room goes first", func(t *testing.T) {
		nowMs = 1_000
		twoRooms := opts
		twoRooms.MaxRooms = 2
		st := newTestStore(t)
		rooms := NewRoomManagerWith(twoRooms)
		t.Cleanup(rooms.CloseAll)

		for i, code := range []string{"AAAA", "BBBB"} {
			nowMs = int64(1_000 + i*1_000)
			if _, err := rooms.Create(code, []byte(testSnapshot), st); err != nil {
				t.Fatalf("create %s: %v", code, err)
			}
		}
		nowMs = 5_000
		if _, err := rooms.Create("CCCC", []byte(testSnapshot), st); err != nil {
			t.Fatalf("create C: %v", err)
		}
		if _, ok := rooms.Get("AAAA"); ok {
			t.Fatal("oldest idle room AAAA was not evicted")
		}
		if _, ok := rooms.Get("BBBB"); !ok {
			t.Fatal("newer idle room BBBB was evicted")
		}
		if _, ok := rooms.Get("CCCC"); !ok {
			t.Fatal("new room CCCC is not live")
		}
	})

	t.Run("desk client blocks eviction", func(t *testing.T) {
		nowMs = 1_000
		st := newTestStore(t)
		rooms := NewRoomManagerWith(opts)
		t.Cleanup(rooms.CloseAll)

		held, err := rooms.Create("AAAA", []byte(testSnapshot), st)
		if err != nil {
			t.Fatalf("create A: %v", err)
		}
		nowMs = 2_000
		held.Host.AddClient(deskClient("desk"))
		if got := held.LastDeskAt(); got != nowMs {
			t.Fatalf("LastDeskAt = %d, want %d after desk connect", got, nowMs)
		}
		nowMs = 3_000
		if _, err := rooms.Create("BBBB", []byte(testSnapshot), st); !errors.Is(err, ErrNoFreeRooms) {
			t.Fatalf("create B error = %v, want ErrNoFreeRooms", err)
		}
		if _, ok := rooms.Get("AAAA"); !ok {
			t.Fatal("room with a desk client was evicted")
		}
		if _, ok := rooms.Get("BBBB"); ok {
			t.Fatal("room B was created without a free slot")
		}
	})

	t.Run("desk disconnect refreshes LastDeskAt", func(t *testing.T) {
		nowMs = 1_000
		st := newTestStore(t)
		rooms := NewRoomManagerWith(opts)
		t.Cleanup(rooms.CloseAll)

		room, err := rooms.Create("AAAA", []byte(testSnapshot), st)
		if err != nil {
			t.Fatalf("create A: %v", err)
		}
		// A Telegram desk never refreshes the idle clock.
		nowMs = 2_000
		bot := deskClient("tg:lead")
		room.Host.AddClient(bot)
		if got := room.LastDeskAt(); got != 1_000 {
			t.Fatalf("LastDeskAt after tg connect = %d, want 1000", got)
		}
		room.Host.RemoveClient(bot)
		if got := room.LastDeskAt(); got != 1_000 {
			t.Fatalf("LastDeskAt after tg disconnect = %d, want 1000", got)
		}
		// The last web desk leaving records the disconnect time, like Node's
		// continuously refreshed lastDeskAt.
		nowMs = 3_000
		desk := deskClient("desk")
		room.Host.AddClient(desk)
		if got := room.LastDeskAt(); got != 3_000 {
			t.Fatalf("LastDeskAt after desk connect = %d, want 3000", got)
		}
		nowMs = 4_000
		room.Host.RemoveClient(desk)
		if got := room.LastDeskAt(); got != 4_000 {
			t.Fatalf("LastDeskAt after desk disconnect = %d, want 4000", got)
		}
	})
}
