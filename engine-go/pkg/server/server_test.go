package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/pkg/core"
	"github.com/dimk-charg3d/lineops/engine-go/pkg/engine"
	"golang.org/x/net/websocket"
)

func newServer(t *testing.T, cors string) (*httptest.Server, *engine.ShiftEngine) {
	t.Helper()
	eng := engine.New(nil, time.Date(2026, 10, 29, 6, 0, 0, 0, time.UTC))
	p, _ := core.SVO.Coord("PTO_1")
	if err := eng.AddWorker(core.Worker{ID: "B1-01", Name: "Механик", CategoryCode: core.CatB1, Position: p, HasVehicle: true}); err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(New(eng, cors).Handler())
	t.Cleanup(ts.Close)
	return ts, eng
}

func do(t *testing.T, method, url, body string) (int, map[string]any) {
	t.Helper()
	req, _ := http.NewRequest(method, url, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var out map[string]any
	_ = json.NewDecoder(res.Body).Decode(&out)
	return res.StatusCode, out
}

func TestHealthAndStands(t *testing.T) {
	ts, _ := newServer(t, "")
	code, h := do(t, "GET", ts.URL+"/healthz", "")
	graph, _ := h["graph"].(map[string]any)
	if code != 200 || h["ok"] != true || graph["stands"].(float64) < 100 {
		t.Fatalf("healthz: %d %v", code, h)
	}
	res, err := http.Get(ts.URL + "/api/v1/stands")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var stands []core.GraphNode
	if err := json.NewDecoder(res.Body).Decode(&stands); err != nil || len(stands) < 100 {
		t.Fatalf("стоянки: %v, %d", err, len(stands))
	}
}

func TestCallEndpoints(t *testing.T) {
	ts, eng := newServer(t, "")
	stand := core.SVO.StandIDs()[0]
	code, call := do(t, "POST", ts.URL+"/api/v1/call", `{"standId":"`+stand+`","priority":"AOG","categoryCode":"B1"}`)
	if code != 201 || call["id"] == "" || call["status"] == "WAITING" {
		t.Fatalf("вызов создан и назначен: %d %v", code, call)
	}
	if code, _ := do(t, "POST", ts.URL+"/api/v1/call", `{"standId":"STAND_NOPE"}`); code != 422 {
		t.Errorf("неизвестная стоянка: %d", code)
	}
	if code, _ := do(t, "POST", ts.URL+"/api/v1/call", `{"standId":`); code != 400 {
		t.Errorf("битый JSON: %d", code)
	}
	big := `{"description":"` + strings.Repeat("x", 2<<20) + `"}`
	if code, _ := do(t, "POST", ts.URL+"/api/v1/call", big); code != 413 {
		t.Errorf("тело больше 1 МБ: %d", code)
	}
	if code, _ := do(t, "POST", ts.URL+"/api/v1/call/"+call["id"].(string)+"/cancel", ""); code != 200 {
		t.Errorf("отмена: %d", code)
	}
	if code, _ := do(t, "POST", ts.URL+"/api/v1/call/NOPE/cancel", ""); code != 404 {
		t.Errorf("отмена несуществующего: %d", code)
	}
	if code, _ := do(t, "POST", ts.URL+"/api/v1/weather", `{"weather":"ICE"}`); code != 200 || eng.Snapshot().Weather != core.WeatherIce {
		t.Errorf("погода: %d", code)
	}
	if code, _ := do(t, "GET", ts.URL+"/api/v1/call", ""); code != 405 {
		t.Errorf("GET на POST-ручку: %d", code)
	}
}

func TestPlanAndBenchmark(t *testing.T) {
	ts, _ := newServer(t, "")
	tasks, workers := RandomShift(core.SVO, 10, 30, 1)
	body, _ := json.Marshal(PlanRequest{Tasks: tasks, Workers: workers})
	code, plan := do(t, "POST", ts.URL+"/api/v1/plan", string(body))
	if code != 200 || len(plan["assignments"].([]any)) == 0 {
		t.Fatalf("план: %d %v", code, plan)
	}
	if code, _ := do(t, "POST", ts.URL+"/api/v1/plan", `{"weather":"SUNNY"}`); code != 422 {
		t.Errorf("неизвестная погода: %d", code)
	}
	code, b := do(t, "GET", ts.URL+"/api/v1/benchmark?tasks=20&workers=60", "")
	if code != 200 || b["tasks"].(float64) != 20 || b["assignments"].(float64) == 0 {
		t.Fatalf("бенчмарк: %d %v", code, b)
	}
	if _, b := do(t, "GET", ts.URL+"/api/v1/benchmark?tasks=99999", ""); b["tasks"].(float64) != maxBenchTasks {
		t.Errorf("размер бенчмарка ограничен: %v", b["tasks"])
	}
}

func TestCORS(t *testing.T) {
	ts, _ := newServer(t, "https://charg3d.ru")
	req, _ := http.NewRequest("OPTIONS", ts.URL+"/api/v1/call", nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != 204 || res.Header.Get("Access-Control-Allow-Origin") != "https://charg3d.ru" {
		t.Fatalf("CORS: %d %q", res.StatusCode, res.Header.Get("Access-Control-Allow-Origin"))
	}
	plain, _ := newServer(t, "")
	res, _ = http.Get(plain.URL + "/healthz")
	res.Body.Close()
	if res.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Errorf("без -cors заголовка нет")
	}
}

func TestWebSocket_StateAndCommands(t *testing.T) {
	ts, eng := newServer(t, "")
	ws, err := websocket.Dial("ws"+strings.TrimPrefix(ts.URL, "http")+"/ws", "", ts.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	_ = ws.SetDeadline(time.Now().Add(5 * time.Second))

	var first struct {
		T     string
		State engine.State
	}
	if err := websocket.JSON.Receive(ws, &first); err != nil || first.T != "state" || len(first.State.Workers) != 1 {
		t.Fatalf("первый снимок: %v %+v", err, first)
	}
	cmds := []Command{
		{ID: 1, Type: "CREATE_CALL", Payload: json.RawMessage(`{"standId":"` + core.SVO.StandIDs()[1] + `","categoryCode":"B1"}`)},
		{ID: 2, Type: "SET_SPEED", Payload: json.RawMessage(`{"speed":10}`)},
		{ID: 3, Type: "SET_PAUSED", Payload: json.RawMessage(`{"paused":true}`)},
		{ID: 4, Type: "NOPE"},
		{ID: 5, Type: "SET_WEATHER", Payload: json.RawMessage(`{"weather":"SUNNY"}`)},
	}
	for _, c := range cmds {
		if err := websocket.JSON.Send(ws, c); err != nil {
			t.Fatal(err)
		}
		var ack map[string]any
		if err := websocket.JSON.Receive(ws, &ack); err != nil {
			t.Fatal(err)
		}
		wantOK := c.ID <= 3
		if ack["t"] != "ack" || ack["id"].(float64) != float64(c.ID) || ack["ok"] != wantOK {
			t.Errorf("команда %s: %v", c.Type, ack)
		}
	}
	s := eng.Snapshot()
	if len(s.ActiveTasks) != 1 || s.SimSpeed != 10 || !s.IsPaused {
		t.Fatalf("команды применены: %+v", s)
	}
}
