package httpapi

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/dimk-charg3d/lineops/engine-go/internal/hub"
)

// /api/workers is the public worker picker used by the engineer login screen.
// It must return a bare JSON array, not an envelope: the frontend spreads it
// directly (fetchWorkers in src/services/serverLink.ts).
func TestLegacyWorkersRouteReturnsArray(t *testing.T) {
	d := testDeps(t)
	d.Rooms = hub.NewRoomManagerWith(hub.Options{NoClock: true})
	if _, err := d.Rooms.Create("WRK1", []byte(testSnapshot), d.Store); err != nil {
		t.Fatal(err)
	}
	srv := testServer(t, d)
	res, err := http.Get(srv.URL + "/api/workers?room=WRK1")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/workers = %d", res.StatusCode)
	}
	var workers []map[string]any
	if err := json.NewDecoder(res.Body).Decode(&workers); err != nil {
		t.Fatalf("decode workers array: %v", err)
	}
	if len(workers) == 0 {
		t.Fatal("workers list is empty")
	}
	for _, key := range []string{"id", "name", "categoryCode"} {
		if _, ok := workers[0][key]; !ok {
			t.Fatalf("worker missing %q: %v", key, workers[0])
		}
	}
}
