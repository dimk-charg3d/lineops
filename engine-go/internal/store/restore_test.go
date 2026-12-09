package store_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/dimk-charg3d/lineops/engine-go/internal/auth"
	"github.com/dimk-charg3d/lineops/engine-go/internal/httpapi"
	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
	"github.com/dimk-charg3d/lineops/engine-go/internal/store"
)

// TestRestoreAllOpenRooms is the restart contract: an open room comes back from
// its latest snapshot, a closed room stays closed, and a desk can re-enter the
// restored room by code + PIN instead of getting 410 room_closed.
func TestRestoreAllOpenRooms(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "restore.db")
	st, err := store.OpenSQLite(dbPath)
	if err != nil {
		t.Fatalf("OpenSQLite: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	snapshot := []byte(httpapi.DefaultSnapshot)
	if err := st.SaveSnapshot(store.Snapshot{TS: 20, SimSec: 0, Data: snapshot, Room: "OPEN"}); err != nil {
		t.Fatalf("SaveSnapshot: %v", err)
	}
	if err := st.UpsertRoom(store.Room{Code: "OPEN", CreatedAt: 100, LastDeskAt: 100, Owner: "lead"}); err != nil {
		t.Fatalf("UpsertRoom(open): %v", err)
	}
	closedAt := int64(200)
	closed := store.Room{
		Code: "CLOS", CreatedAt: 90, LastDeskAt: 90,
		ClosedAt: &closedAt, CloseReason: "closed_by_desk",
	}
	if err := st.UpsertRoom(closed); err != nil {
		t.Fatalf("UpsertRoom(closed): %v", err)
	}
	access, err := json.Marshal(map[string]map[string]any{
		"OPEN": {"pin": "2468", "members": []string{"lead"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SetMeta("room_access", string(access)); err != nil {
		t.Fatalf("SetMeta(room_access): %v", err)
	}

	rooms := hub.NewRoomManagerWith(hub.Options{})
	t.Cleanup(rooms.CloseAll)
	if err := rooms.RestoreAll(st, snapshot); err != nil {
		t.Fatalf("RestoreAll: %v", err)
	}
	if _, ok := rooms.Get("OPEN"); !ok {
		t.Fatal("open room was not restored")
	}
	if _, ok := rooms.Get("CLOS"); ok {
		t.Fatal("closed room was restored")
	}
	openRooms, err := st.ListOpenRooms()
	if err != nil {
		t.Fatalf("ListOpenRooms: %v", err)
	}
	if len(openRooms) != 1 || openRooms[0].Code != "OPEN" {
		t.Fatalf("ListOpenRooms = %v, want only OPEN", openRooms)
	}

	hash, err := auth.HashPassword("pw-desk")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.PutUser(store.User{Login: "disp", PassHash: hash, Role: hub.RoleDispatcher}); err != nil {
		t.Fatalf("PutUser: %v", err)
	}

	srv := httptest.NewServer(httpapi.NewRouter(httpapi.Deps{
		Users:   st,
		Store:   st,
		Rooms:   rooms,
		Secret:  []byte("test-secret"),
		Runtime: httpapi.RuntimeConfig{Registration: true, Docs: true},
	}))
	t.Cleanup(srv.Close)

	body := `{"login":"disp","password":"pw-desk","role":"DISPATCHER","room":"OPEN","pin":"2468"}`
	resp, err := srv.Client().Post(srv.URL+"/api/login", "application/json", strings.NewReader(body))
	if err != nil {
		t.Fatalf("login request: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusGone {
		t.Fatalf("room+pin login against the restored room returned 410")
	}
	if resp.StatusCode != http.StatusOK {
		var payload map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&payload)
		t.Fatalf("room+pin login status = %d, body = %v", resp.StatusCode, payload)
	}
}
