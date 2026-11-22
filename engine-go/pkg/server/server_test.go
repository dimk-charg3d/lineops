package server

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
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

func TestShiftLifecycleEndpoints(t *testing.T) {
	ts, eng := newServer(t, "")

	// GET /api/health
	code, h := do(t, "GET", ts.URL+"/api/health", "")
	if code != 200 || h["ok"] != true || h["workers"].(float64) < 1 {
		t.Fatalf("/api/health: %d %+v", code, h)
	}

	// POST /api/v1/shift/start
	code, resp := do(t, "POST", ts.URL+"/api/v1/shift/start", "")
	if code != 200 || resp["ok"] != true || eng.Status() != engine.ShiftRunning {
		t.Fatalf("start: %d %+v", code, resp)
	}

	// POST /api/v1/shift/pause
	code, resp = do(t, "POST", ts.URL+"/api/v1/shift/pause", "")
	if code != 200 || resp["paused"] != true || eng.Status() != engine.ShiftPaused {
		t.Fatalf("pause: %d %+v", code, resp)
	}

	// POST /api/v1/shift/resume
	code, resp = do(t, "POST", ts.URL+"/api/v1/shift/resume", "")
	if code != 200 || resp["paused"] != false || eng.Status() != engine.ShiftRunning {
		t.Fatalf("resume: %d %+v", code, resp)
	}

	// POST /api/v1/shift/tick
	simTime0 := eng.Snapshot().SimTime
	code, resp = do(t, "POST", ts.URL+"/api/v1/shift/tick", `{"dtSec":60}`)
	if code != 200 || resp["ok"] != true || !eng.Snapshot().SimTime.After(simTime0) {
		t.Fatalf("tick: %d %+v", code, resp)
	}

	// POST /api/v1/shift/speed
	code, resp = do(t, "POST", ts.URL+"/api/v1/shift/speed", `{"speed":5}`)
	if code != 200 || resp["speed"].(float64) != 5 {
		t.Fatalf("speed: %d %+v", code, resp)
	}

	// GET /api/v1/shift/report
	code, rpt := do(t, "GET", ts.URL+"/api/v1/shift/report", "")
	if code != 200 || rpt["workers"].(float64) != 1 {
		t.Fatalf("report: %d %+v", code, rpt)
	}

	// POST /api/v1/shift/stop
	code, resp = do(t, "POST", ts.URL+"/api/v1/shift/stop", "")
	if code != 200 || eng.Status() != engine.ShiftStopped {
		t.Fatalf("stop: %d %+v", code, resp)
	}
}

func TestShiftSnapshotRestoreEndpoints(t *testing.T) {
	ts, eng := newServer(t, "")
	stand := core.SVO.StandIDs()[0]
	_, _ = do(t, "POST", ts.URL+"/api/v1/calls", `{"standId":"`+stand+`","categoryCode":"B1"}`)

	// GET /api/v1/shift/snapshot
	code, snapResp := do(t, "GET", ts.URL+"/api/v1/shift/snapshot", "")
	if code != 200 || snapResp["v"].(float64) != 1 || snapResp["snapshot"] == nil {
		t.Fatalf("snapshot: %d %+v", code, snapResp)
	}

	snapRaw, _ := json.Marshal(snapResp["snapshot"])

	// Новый сервер, восстанавливаем снимок
	ts2, eng2 := newServer(t, "")
	code, restResp := do(t, "POST", ts2.URL+"/api/v1/shift/restore", `{"snapshot":`+string(snapRaw)+`}`)
	if code != 200 || restResp["ok"] != true {
		t.Fatalf("restore: %d %+v", code, restResp)
	}

	if len(eng2.Snapshot().ActiveTasks) != len(eng.Snapshot().ActiveTasks) {
		t.Fatalf("задачи не восстановились: %d vs %d", len(eng2.Snapshot().ActiveTasks), len(eng.Snapshot().ActiveTasks))
	}
}

func TestWorkersAndSceneEndpoints(t *testing.T) {
	ts, eng := newServer(t, "")

	// GET /api/v1/workers
	res, err := http.Get(ts.URL + "/api/v1/workers")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var workers []core.Worker
	_ = json.NewDecoder(res.Body).Decode(&workers)
	if len(workers) != 1 || workers[0].ID != "B1-01" {
		t.Fatalf("workers: %+v", workers)
	}

	// GET /api/v1/workers/B1-01
	code, w := do(t, "GET", ts.URL+"/api/v1/workers/B1-01", "")
	if code != 200 || w["id"] != "B1-01" {
		t.Fatalf("get worker: %d %+v", code, w)
	}

	// POST /api/v1/workers
	code, added := do(t, "POST", ts.URL+"/api/v1/workers", `{"id":"B2-99","name":"Петров","categoryCode":"B2"}`)
	if code != 201 || added["id"] != "B2-99" || len(eng.Snapshot().Workers) != 2 {
		t.Fatalf("add worker: %d %+v", code, added)
	}

	// GET /api/v1/scene
	code, scene := do(t, "GET", ts.URL+"/api/v1/scene", "")
	if code != 200 || scene["vertices"].(float64) < 300 {
		t.Fatalf("scene: %d %+v", code, scene)
	}
}

func TestServer_IPC_Stream(t *testing.T) {
	_, eng := newServer(t, "")
	srv := New(eng, "")

	inReader, inWriter := io.Pipe()
	outReader, outWriter := io.Pipe()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	go func() {
		_ = srv.RunIPC(ctx, inReader, outWriter)
	}()

	sendCmd := func(cmd Command) IPCResponse {
		raw, _ := json.Marshal(cmd)
		_, _ = fmt.Fprintf(inWriter, "%s\n", raw)

		scanner := bufio.NewScanner(outReader)
		if !scanner.Scan() {
			t.Fatalf("нет ответа IPC")
		}
		var resp IPCResponse
		if err := json.Unmarshal(scanner.Bytes(), &resp); err != nil {
			t.Fatalf("битый ответ IPC: %v", err)
		}
		return resp
	}

	// 1. START_SHIFT
	resp := sendCmd(Command{ID: 1, Type: "START_SHIFT"})
	if !resp.OK || resp.ID != 1 {
		t.Fatalf("IPC start: %+v", resp)
	}

	// 2. TICK
	resp = sendCmd(Command{ID: 2, Type: "TICK", Payload: json.RawMessage(`{"dtSec":60}`)})
	if !resp.OK || resp.ID != 2 {
		t.Fatalf("IPC tick: %+v", resp)
	}

	// 3. GET_SNAPSHOT
	resp = sendCmd(Command{ID: 3, Type: "GET_SNAPSHOT"})
	if !resp.OK || resp.Result == nil {
		t.Fatalf("IPC snapshot: %+v", resp)
	}

	// 4. STOP_SHIFT
	resp = sendCmd(Command{ID: 4, Type: "STOP_SHIFT"})
	if !resp.OK || eng.Status() != engine.ShiftStopped {
		t.Fatalf("IPC stop: %+v", resp)
	}
}
