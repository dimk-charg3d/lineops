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
	for _, worker := range workers {
		if len(worker) != 3 {
			t.Fatalf("worker must contain exactly id,name,categoryCode: %v", worker)
		}
		for _, key := range []string{"id", "name", "categoryCode"} {
			if _, ok := worker[key]; !ok {
				t.Fatalf("worker missing %q: %v", key, worker)
			}
		}
		if _, hasStatus := worker["status"]; hasStatus {
			t.Fatalf("worker must not expose status: %v", worker)
		}
	}

	missing, err := http.Get(srv.URL + "/api/workers?room=ZZZZ")
	if err != nil {
		t.Fatal(err)
	}
	defer missing.Body.Close()
	if missing.StatusCode != http.StatusNotFound {
		t.Fatalf("unknown room status = %d, want 404", missing.StatusCode)
	}
	var errBody map[string]any
	_ = json.NewDecoder(missing.Body).Decode(&errBody)
	if errBody["error"] != "room_closed" {
		t.Fatalf("unknown room error = %v", errBody["error"])
	}
}

func TestLegacyWorkersRateLimit(t *testing.T) {
	d := testDeps(t)
	d.Rooms = hub.NewRoomManagerWith(hub.Options{NoClock: true})
	if _, err := d.Rooms.Create("WRK1", []byte(testSnapshot), d.Store); err != nil {
		t.Fatal(err)
	}
	srv := testServer(t, d)
	limited := false
	for i := 0; i < 35; i++ {
		resp, err := http.Get(srv.URL + "/api/workers?room=Z" + string(rune('A'+i%26)) + "XY")
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode == http.StatusTooManyRequests {
			limited = true
			break
		}
	}
	if !limited {
		t.Fatal("worker code misses did not trigger 429")
	}
	resp, err := http.Get(srv.URL + "/api/workers?room=WRK1")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("valid code after misses = %d, want 429", resp.StatusCode)
	}
}
