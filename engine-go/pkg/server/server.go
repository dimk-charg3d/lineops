// Package server — HTTP, IPC и WebSocket ядра LineOps на Go.
package server

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math/rand"
	"net"
	"net/http"
	"os"
	"strconv"
	"sync"
	"time"

	"github.com/dimk-charg3d/lineops/engine-go/pkg/core"
	"github.com/dimk-charg3d/lineops/engine-go/pkg/engine"
	"golang.org/x/net/websocket"
)

// Version версия сборки (задаётся -ldflags "-X .../server.Version=...")
var Version = "dev"

const (
	maxBodyBytes = 1 << 20
	tickEvery    = 100 * time.Millisecond
	// Снимок смены уходит клиентам не на каждом шаге: 2 раза в секунду хватает экрану
	broadcastEvery = 5
	writeTimeout   = 2 * time.Second
	maxBenchTasks  = 200
	maxBenchCrew   = 1000
)

// Command команда клиента по WebSocket или IPC
type Command struct {
	ID      int             `json:"id"`
	Type    string          `json:"type"`
	Payload json.RawMessage `json:"payload,omitempty"`
}

// IPCResponse унифицированный ответ по IPC протоколу
type IPCResponse struct {
	ID     int    `json:"id"`
	OK     bool   `json:"ok"`
	Result any    `json:"result,omitempty"`
	Error  string `json:"error,omitempty"`
}

// StreamFrame атомарный кадр потоковой телеметрии со сквозным номером sequence
type StreamFrame struct {
	Seq       uint64          `json:"seq"`
	Timestamp int64           `json:"time"`
	Type      string          `json:"type"`
	Payload   json.RawMessage `json:"payload,omitempty"`
}

// Server HTTP API, IPC и рассылка состояния смены с поддержкой потоковых кадров
type Server struct {
	eng         *engine.ShiftEngine
	corsOrigin  string
	startedAt   time.Time
	mu          sync.Mutex
	clients     map[*websocket.Conn]*sync.Mutex
	seq         uint64
	seqMu       sync.Mutex
	journal     []StreamFrame
	journalHead int
}

// New сервер над сменой eng; corsOrigin — значение Access-Control-Allow-Origin (пусто — без CORS)
func New(eng *engine.ShiftEngine, corsOrigin string) *Server {
	return &Server{
		eng:        eng,
		corsOrigin: corsOrigin,
		startedAt:  time.Now(),
		clients:    map[*websocket.Conn]*sync.Mutex{},
		journal:    make([]StreamFrame, 0, 2048),
	}
}

// Handler маршруты API с паритетом endpoints TypeScript ShiftEngine и server/app.mjs
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	// Здоровье и статус
	mux.HandleFunc("GET /healthz", s.health)
	mux.HandleFunc("GET /api/health", s.healthDetailed)

	// Состояние и жизненный цикл смены
	mux.HandleFunc("GET /api/v1/state", s.state)
	mux.HandleFunc("GET /api/v1/shift", s.state)
	mux.HandleFunc("GET /api/v1/shift/snapshot", s.getSnapshot)
	mux.HandleFunc("POST /api/v1/shift/restore", s.restoreSnapshot)
	mux.HandleFunc("POST /api/v1/shift/start", s.startShift)
	mux.HandleFunc("POST /api/v1/shift/pause", s.pauseShift)
	mux.HandleFunc("POST /api/v1/shift/resume", s.resumeShift)
	mux.HandleFunc("POST /api/v1/shift/tick", s.tickShift)
	mux.HandleFunc("POST /api/v1/shift/stop", s.stopShift)
	mux.HandleFunc("POST /api/v1/shift/speed", s.setSpeed)
	mux.HandleFunc("PUT /api/v1/shift/weather", s.setWeather)
	mux.HandleFunc("POST /api/v1/weather", s.setWeather)
	mux.HandleFunc("GET /api/v1/shift/report", s.shiftReport)

	// Вызовы (tasks)
	mux.HandleFunc("GET /api/v1/calls", s.listCalls)
	mux.HandleFunc("GET /api/v1/calls/{id}", s.getCall)
	mux.HandleFunc("POST /api/v1/call", s.createCall)
	mux.HandleFunc("POST /api/v1/calls", s.createCall)
	mux.HandleFunc("POST /api/v1/call/{id}/cancel", s.cancelCall)
	mux.HandleFunc("POST /api/v1/calls/{id}/cancel", s.cancelCall)

	// Сотрудники (workers)
	mux.HandleFunc("GET /api/v1/workers", s.listWorkers)
	mux.HandleFunc("GET /api/workers", s.listWorkers)
	mux.HandleFunc("POST /api/v1/workers", s.addWorker)
	mux.HandleFunc("GET /api/v1/workers/{id}", s.getWorker)

	// Перрон и стоянки
	mux.HandleFunc("GET /api/v1/stands", s.stands)
	mux.HandleFunc("GET /api/v1/scene", s.scene)

	// Назначения и бенчмарк
	mux.HandleFunc("POST /api/v1/plan", s.plan)
	mux.HandleFunc("GET /api/v1/benchmark", s.benchmark)

	// Потоковый вебсокет
	mux.Handle("GET /ws", websocket.Server{Handler: s.ws})

	return s.cors(mux)
}

// Run запускает тикер смены и HTTP-сервер на TCP-адресе; останавливается по отмене ctx
func (s *Server) Run(ctx context.Context, addr string) error {
	l, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	log.Printf("LineOps engine-go %s: http://%s (граф: %d вершин)", Version, addr, s.eng.Graph().Vertices())
	return s.RunListener(ctx, l)
}

// RunUnix запускает сервер на Unix Domain Socket для быстрого локального IPC
func (s *Server) RunUnix(ctx context.Context, socketPath string) error {
	_ = os.Remove(socketPath)
	l, err := net.Listen("unix", socketPath)
	if err != nil {
		return err
	}
	defer func() {
		_ = l.Close()
		_ = os.Remove(socketPath)
	}()
	log.Printf("LineOps engine-go %s IPC: unix://%s", Version, socketPath)
	return s.RunListener(ctx, l)
}

// RunListener запускает сервер на переданном листнере (TCP или Unix socket)
func (s *Server) RunListener(ctx context.Context, l net.Listener) error {
	srv := &http.Server{Handler: s.Handler(), ReadHeaderTimeout: 5 * time.Second}
	tickCtx, cancelTick := context.WithCancel(ctx)
	defer cancelTick()
	go s.tick(tickCtx)

	errc := make(chan error, 1)
	go func() { errc <- srv.Serve(l) }()

	select {
	case err := <-errc:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
		shut, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		s.closeClients()
		if err := srv.Shutdown(shut); err != nil {
			return err
		}
		return nil
	}
}

// RunIPC запускает обработку JSON-команд через текстовые потоки in/out (stdin/stdout, пайпы)
func (s *Server) RunIPC(ctx context.Context, in io.Reader, out io.Writer) error {
	scanner := bufio.NewScanner(in)
	writerMu := sync.Mutex{}

	writeResp := func(resp IPCResponse) error {
		writerMu.Lock()
		defer writerMu.Unlock()
		data, err := json.Marshal(resp)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(out, "%s\n", data)
		return err
	}

	for scanner.Scan() {
		select {
		case <-ctx.Done():
			return ctx.Err()
		default:
		}
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}
		var cmd Command
		if err := json.Unmarshal(line, &cmd); err != nil {
			_ = writeResp(IPCResponse{OK: false, Error: "невалидный JSON команды: " + err.Error()})
			continue
		}
		res, err := s.applyWithResult(cmd)
		if err != nil {
			_ = writeResp(IPCResponse{ID: cmd.ID, OK: false, Error: err.Error()})
		} else {
			_ = writeResp(IPCResponse{ID: cmd.ID, OK: true, Result: res})
		}
	}
	return scanner.Err()
}

func (s *Server) tick(ctx context.Context) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("паника в тикере смены: %v", r)
		}
	}()
	t := time.NewTicker(tickEvery)
	defer t.Stop()
	for n := 1; ; n++ {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.eng.Advance(tickEvery.Seconds())
			if n%broadcastEvery == 0 {
				s.broadcast()
			}
		}
	}
}

func (s *Server) cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.corsOrigin != "" {
			w.Header().Set("Access-Control-Allow-Origin", s.corsOrigin)
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, code int, err error) {
	writeJSON(w, code, map[string]string{"error": err.Error()})
}

func readJSON(w http.ResponseWriter, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			writeError(w, http.StatusRequestEntityTooLarge, errors.New("тело запроса больше 1 МБ"))
		} else {
			writeError(w, http.StatusBadRequest, fmt.Errorf("JSON: %w", err))
		}
		return false
	}
	return true
}

func commandStatus(err error) int {
	switch {
	case errors.Is(err, engine.ErrUnknownTask), errors.Is(err, engine.ErrUnknownWorker):
		return http.StatusNotFound
	case errors.Is(err, engine.ErrDuplicateTaskID), errors.Is(err, engine.ErrDuplicateWorker):
		return http.StatusConflict
	case errors.Is(err, engine.ErrShiftStopped):
		return http.StatusGone
	default:
		return http.StatusUnprocessableEntity
	}
}

// ── Обработчики HTTP ──────────────────────────────────────────────────────

func (s *Server) health(w http.ResponseWriter, _ *http.Request) {
	g := s.eng.Graph()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"engine":    "LineOps engine-go",
		"version":   Version,
		"algorithm": "венгерский алгоритм (Кун — Манкрес), O(n²·m)",
		"graph":     map[string]int{"vertices": g.Vertices(), "edges": len(g.Data.Edges), "stands": len(g.StandIDs())},
		"slaMin":    core.DefaultSLAMin,
	})
}

func (s *Server) healthDetailed(w http.ResponseWriter, _ *http.Request) {
	snap := s.eng.Snapshot()
	uptime := time.Since(s.startedAt).Seconds()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"engine":      "LineOps engine-go",
		"version":     Version,
		"uptimeSec":   int(uptime),
		"status":      snap.Status,
		"workers":     len(snap.Workers),
		"activeTasks": len(snap.ActiveTasks),
		"completed":   snap.CompletedTasks,
		"slaBreaches": snap.SLAViolations,
		"isPaused":    snap.IsPaused,
		"simSpeed":    snap.SimSpeed,
		"weather":     snap.Weather,
	})
}

func (s *Server) state(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.eng.Snapshot())
}

func (s *Server) getSnapshot(w http.ResponseWriter, _ *http.Request) {
	snap := s.eng.Snapshot()
	writeJSON(w, http.StatusOK, map[string]any{
		"v":        1,
		"snapshot": snap,
	})
}

func (s *Server) restoreSnapshot(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Snapshot *engine.State `json:"snapshot"`
		State    *engine.State `json:"state"`
	}
	if !readJSON(w, r, &body) {
		return
	}
	target := body.Snapshot
	if target == nil {
		target = body.State
	}
	if target == nil {
		writeError(w, http.StatusBadRequest, errors.New("требуется объект snapshot или state"))
		return
	}
	if err := s.eng.Restore(*target); err != nil {
		writeError(w, commandStatus(err), err)
		return
	}
	s.recordFrame("RESTORE_SNAPSHOT", s.eng.Snapshot())
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "state": s.eng.Snapshot()})
}

func (s *Server) startShift(w http.ResponseWriter, _ *http.Request) {
	if err := s.eng.Start(); err != nil {
		writeError(w, commandStatus(err), err)
		return
	}
	s.recordFrame("START_SHIFT", nil)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": s.eng.Status()})
}

func (s *Server) pauseShift(w http.ResponseWriter, _ *http.Request) {
	s.eng.Pause()
	s.recordFrame("PAUSE_SHIFT", nil)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": s.eng.Status(), "paused": true})
}

func (s *Server) resumeShift(w http.ResponseWriter, _ *http.Request) {
	s.eng.Resume()
	s.recordFrame("RESUME_SHIFT", nil)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": s.eng.Status(), "paused": false})
}

func (s *Server) tickShift(w http.ResponseWriter, r *http.Request) {
	var req struct {
		DtSec float64 `json:"dtSec"`
	}
	_ = readJSON(w, r, &req)
	dt := req.DtSec
	if dt <= 0 {
		dt = tickEvery.Seconds()
	}
	s.eng.Advance(dt)
	s.recordFrame("TICK", map[string]float64{"dtSec": dt})
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "simTime": s.eng.Snapshot().SimTime})
}

func (s *Server) stopShift(w http.ResponseWriter, _ *http.Request) {
	s.eng.Stop()
	s.recordFrame("STOP_SHIFT", nil)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": s.eng.Status()})
}

func (s *Server) setSpeed(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Speed float64 `json:"speed"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	if err := s.eng.SetSpeed(req.Speed); err != nil {
		writeError(w, commandStatus(err), err)
		return
	}
	s.recordFrame("SET_SPEED", req.Speed)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "speed": req.Speed})
}

func (s *Server) shiftReport(w http.ResponseWriter, _ *http.Request) {
	snap := s.eng.Snapshot()
	writeJSON(w, http.StatusOK, map[string]any{
		"status":         snap.Status,
		"simTime":        snap.SimTime,
		"completedTasks": snap.CompletedTasks,
		"cancelledTasks": snap.CancelledTasks,
		"slaViolations":  snap.SLAViolations,
		"activeTasks":    len(snap.ActiveTasks),
		"workers":        len(snap.Workers),
		"weather":        snap.Weather,
		"slaMinutes":     core.DefaultSLAMin,
	})
}

func (s *Server) listCalls(w http.ResponseWriter, _ *http.Request) {
	snap := s.eng.Snapshot()
	all := make([]core.OtoTask, 0, len(snap.ActiveTasks)+len(snap.ArchivedTasks))
	all = append(all, snap.ActiveTasks...)
	all = append(all, snap.ArchivedTasks...)
	writeJSON(w, http.StatusOK, all)
}

func (s *Server) getCall(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	t, ok := s.eng.GetTask(id)
	if !ok {
		writeError(w, http.StatusNotFound, engine.ErrUnknownTask)
		return
	}
	writeJSON(w, http.StatusOK, t)
}

func (s *Server) createCall(w http.ResponseWriter, r *http.Request) {
	var t core.OtoTask
	if !readJSON(w, r, &t) {
		return
	}
	created, err := s.eng.CreateCall(t)
	if err != nil {
		writeError(w, commandStatus(err), err)
		return
	}
	s.recordFrame("CREATE_CALL", created)
	writeJSON(w, http.StatusCreated, created)
}

func (s *Server) cancelCall(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.eng.CancelCall(id); err != nil {
		writeError(w, commandStatus(err), err)
		return
	}
	s.recordFrame("CANCEL_CALL", id)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) listWorkers(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.eng.Workers())
}

func (s *Server) getWorker(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	wkr, ok := s.eng.GetWorker(id)
	if !ok {
		writeError(w, http.StatusNotFound, engine.ErrUnknownWorker)
		return
	}
	writeJSON(w, http.StatusOK, wkr)
}

func (s *Server) addWorker(w http.ResponseWriter, r *http.Request) {
	var wkr core.Worker
	if !readJSON(w, r, &wkr) {
		return
	}
	if err := s.eng.AddWorker(wkr); err != nil {
		writeError(w, commandStatus(err), err)
		return
	}
	s.recordFrame("ADD_WORKER", wkr)
	writeJSON(w, http.StatusCreated, wkr)
}

func (s *Server) stands(w http.ResponseWriter, _ *http.Request) {
	g := s.eng.Graph()
	out := []core.GraphNode{}
	for _, id := range g.StandIDs() {
		st, _ := g.Stand(id)
		out = append(out, st)
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) scene(w http.ResponseWriter, _ *http.Request) {
	g := s.eng.Graph()
	stands := make([]core.GraphNode, 0, len(g.StandIDs()))
	for _, id := range g.StandIDs() {
		if st, ok := g.Stand(id); ok {
			stands = append(stands, st)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"vertices":   g.Vertices(),
		"stands":     stands,
		"facilities": g.Data.Facilities,
	})
}

func (s *Server) setWeather(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Weather core.WeatherMode `json:"weather"`
		Mode    core.WeatherMode `json:"mode"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	targetWeather := req.Weather
	if targetWeather == "" {
		targetWeather = req.Mode
	}
	if err := s.eng.SetWeather(targetWeather); err != nil {
		writeError(w, commandStatus(err), err)
		return
	}
	s.recordFrame("SET_WEATHER", targetWeather)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "weather": targetWeather})
}

// PlanRequest расчёт плана без смены: вызовы и сотрудники приходят в запросе
type PlanRequest struct {
	Tasks        []*core.OtoTask   `json:"tasks"`
	Workers      []*core.Worker    `json:"workers"`
	Weather      core.WeatherMode  `json:"weather"`
	PriorityMode core.PriorityMode `json:"priorityMode"`
}

func (s *Server) plan(w http.ResponseWriter, r *http.Request) {
	var req PlanRequest
	if !readJSON(w, r, &req) {
		return
	}
	if len(req.Tasks) > maxBenchTasks*5 || len(req.Workers) > maxBenchCrew*2 {
		writeError(w, http.StatusRequestEntityTooLarge, errors.New("не больше 1000 вызовов и 2000 сотрудников"))
		return
	}
	if req.Weather == "" {
		req.Weather = core.WeatherClear
	}
	if !core.ValidWeather(req.Weather) {
		writeError(w, http.StatusUnprocessableEntity, engine.ErrBadWeather)
		return
	}
	for _, t := range req.Tasks {
		if t == nil {
			writeError(w, http.StatusBadRequest, errors.New("пустой вызов в списке"))
			return
		}
	}
	for _, wk := range req.Workers {
		if wk == nil {
			writeError(w, http.StatusBadRequest, errors.New("пустой сотрудник в списке"))
			return
		}
		if wk.Status == "" {
			wk.Status = core.StatusAvailable
		}
	}
	writeJSON(w, http.StatusOK, core.ComputeDispatchPlan(req.Tasks, req.Workers, core.PlanOptions{
		Weather: req.Weather, PriorityMode: req.PriorityMode, Graph: s.eng.Graph(),
	}))
}

// benchmark случайная очередь на настоящих стоянках
func (s *Server) benchmark(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	num := func(key string, def, limit int) int {
		n, err := strconv.Atoi(q.Get(key))
		if err != nil || n < 1 {
			return def
		}
		return min(n, limit)
	}
	nt, nw := num("tasks", 50, maxBenchTasks), num("workers", 200, maxBenchCrew)
	seed := int64(num("seed", 42, 1<<30))
	tasks, workers := RandomShift(s.eng.Graph(), nt, nw, seed)
	plan := core.ComputeDispatchPlan(tasks, workers, core.PlanOptions{Weather: core.WeatherClear, Graph: s.eng.Graph()})
	writeJSON(w, http.StatusOK, map[string]any{
		"tasks": nt, "workers": nw, "seed": seed,
		"assignments": len(plan.Assignments), "unassigned": len(plan.Unassigned),
		"durationMs": plan.DurationMs,
	})
}

// RandomShift случайные вызовы на стоянках графа и сотрудники на его базах
func RandomShift(g *core.AirfieldGraph, nTasks, nWorkers int, seed int64) ([]*core.OtoTask, []*core.Worker) {
	rnd := rand.New(rand.NewSource(seed))
	stands := g.StandIDs()
	bases := g.Data.Facilities
	cats := []core.CategoryCode{core.CatB1, core.CatB1, core.CatB2, core.CatA}
	prios := []core.TaskPriority{core.PriorityROUTINE, core.PriorityROUTINE, core.PriorityURGENT, core.PriorityAOG}
	start := time.Date(2026, 10, 29, 6, 0, 0, 0, time.UTC)
	tasks := make([]*core.OtoTask, nTasks)
	for i := range tasks {
		tasks[i] = &core.OtoTask{
			ID: fmt.Sprintf("T%03d", i), StandID: stands[rnd.Intn(len(stands))],
			Priority: prios[rnd.Intn(len(prios))], CategoryCode: cats[rnd.Intn(len(cats))],
			CreatedAt: start.Add(time.Duration(i) * time.Second), SLALimitMin: core.DefaultSLAMin,
		}
	}
	workers := make([]*core.Worker, nWorkers)
	for i := range workers {
		b := bases[rnd.Intn(len(bases))]
		workers[i] = &core.Worker{
			ID: fmt.Sprintf("W%04d", i), Name: fmt.Sprintf("Сотрудник %d", i),
			CategoryCode: cats[rnd.Intn(len(cats))], Status: core.StatusAvailable,
			Position:       core.Point{X: b.X + rnd.Float64()*2 - 1, Y: b.Y + rnd.Float64()*2 - 1},
			BaseID:         b.ID,
			HasVehicle:     rnd.Intn(3) == 0,
			ShiftTasksDone: rnd.Intn(4),
		}
	}
	return tasks, workers
}

// ── Потоковый журнал телеметрии (Stream Journal) ──────────────────────────

func (s *Server) recordFrame(kind string, payload any) uint64 {
	s.seqMu.Lock()
	defer s.seqMu.Unlock()
	s.seq++
	var raw json.RawMessage
	if payload != nil {
		raw, _ = json.Marshal(payload)
	}
	evt := StreamFrame{
		Seq:       s.seq,
		Timestamp: time.Now().UnixMilli(),
		Type:      kind,
		Payload:   raw,
	}
	if len(s.journal) < 2048 {
		s.journal = append(s.journal, evt)
	} else {
		s.journal[s.journalHead] = evt
		s.journalHead = (s.journalHead + 1) % 2048
	}
	return s.seq
}

func (s *Server) currentSeq() uint64 {
	s.seqMu.Lock()
	defer s.seqMu.Unlock()
	return s.seq
}

func (s *Server) framesSince(sinceSeq uint64) []StreamFrame {
	if sinceSeq >= s.seq {
		return []StreamFrame{}
	}
	count := s.seq - sinceSeq
	if count > uint64(len(s.journal)) {
		return nil
	}
	out := make([]StreamFrame, 0, count)
	for _, e := range s.journal {
		if e.Seq > sinceSeq && e.Seq <= s.seq {
			out = append(out, e)
		}
	}
	return out
}

// ── WebSocket обработчик ──────────────────────────────────────────────────

func (s *Server) ws(c *websocket.Conn) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("паника в websocket-сессии: %v", r)
		}
	}()
	lock := &sync.Mutex{}
	s.mu.Lock()
	s.clients[c] = lock
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.clients, c)
		s.mu.Unlock()
		_ = c.Close()
	}()
	c.MaxPayloadBytes = maxBodyBytes
	send(c, lock, map[string]any{"t": "state", "seq": s.currentSeq(), "state": s.eng.Snapshot()})
	for {
		var cmd Command
		if err := websocket.JSON.Receive(c, &cmd); err != nil {
			return
		}
		if cmd.Type == "SYNC_FRAMES" {
			var p struct {
				SinceSeq uint64 `json:"since_seq"`
			}
			if err := json.Unmarshal(cmd.Payload, &p); err == nil {
				s.seqMu.Lock()
				frames := s.framesSince(p.SinceSeq)
				cur := s.seq
				s.seqMu.Unlock()
				if frames == nil {
					send(c, lock, map[string]any{"t": "resync_required", "seq": cur, "state": s.eng.Snapshot()})
				} else {
					send(c, lock, map[string]any{"t": "frames", "seq": cur, "frames": frames})
				}
				continue
			}
		}
		res, err := s.applyWithResult(cmd)
		ack := map[string]any{"t": "ack", "id": cmd.ID, "ok": err == nil}
		if err != nil {
			ack["error"] = err.Error()
		} else if res != nil {
			ack["result"] = res
		}
		send(c, lock, ack)
	}
}

func (s *Server) apply(cmd Command) error {
	_, err := s.applyWithResult(cmd)
	return err
}

func (s *Server) applyWithResult(cmd Command) (any, error) {
	switch cmd.Type {
	case "CREATE_CALL":
		var t core.OtoTask
		if err := json.Unmarshal(cmd.Payload, &t); err != nil {
			return nil, err
		}
		res, err := s.eng.CreateCall(t)
		if err == nil {
			s.recordFrame("CREATE_CALL", res)
		}
		return res, err
	case "CANCEL_CALL":
		var p struct{ ID string }
		if err := json.Unmarshal(cmd.Payload, &p); err != nil {
			return nil, err
		}
		err := s.eng.CancelCall(p.ID)
		if err == nil {
			s.recordFrame("CANCEL_CALL", p.ID)
		}
		return map[string]bool{"ok": true}, err
	case "SET_WEATHER":
		var p struct {
			Weather core.WeatherMode `json:"weather"`
			Mode    core.WeatherMode `json:"mode"`
		}
		if err := json.Unmarshal(cmd.Payload, &p); err != nil {
			return nil, err
		}
		w := p.Weather
		if w == "" {
			w = p.Mode
		}
		err := s.eng.SetWeather(w)
		if err == nil {
			s.recordFrame("SET_WEATHER", w)
		}
		return w, err
	case "SET_SPEED":
		var p struct{ Speed float64 }
		if err := json.Unmarshal(cmd.Payload, &p); err != nil {
			return nil, err
		}
		err := s.eng.SetSpeed(p.Speed)
		if err == nil {
			s.recordFrame("SET_SPEED", p.Speed)
		}
		return p.Speed, err
	case "SET_PAUSED":
		var p struct{ Paused bool }
		if err := json.Unmarshal(cmd.Payload, &p); err != nil {
			return nil, err
		}
		s.eng.SetPaused(p.Paused)
		s.recordFrame("SET_PAUSED", p.Paused)
		return p.Paused, nil
	case "SET_PRIORITY_MODE":
		var p struct{ Mode core.PriorityMode }
		if err := json.Unmarshal(cmd.Payload, &p); err != nil {
			return nil, err
		}
		err := s.eng.SetPriorityMode(p.Mode)
		if err == nil {
			s.recordFrame("SET_PRIORITY_MODE", p.Mode)
		}
		return p.Mode, err
	case "START_SHIFT":
		err := s.eng.Start()
		if err == nil {
			s.recordFrame("START_SHIFT", nil)
		}
		return s.eng.Status(), err
	case "PAUSE_SHIFT":
		s.eng.Pause()
		s.recordFrame("PAUSE_SHIFT", nil)
		return s.eng.Status(), nil
	case "RESUME_SHIFT":
		s.eng.Resume()
		s.recordFrame("RESUME_SHIFT", nil)
		return s.eng.Status(), nil
	case "TICK":
		var p struct{ DtSec float64 }
		_ = json.Unmarshal(cmd.Payload, &p)
		dt := p.DtSec
		if dt <= 0 {
			dt = tickEvery.Seconds()
		}
		s.eng.Advance(dt)
		s.recordFrame("TICK", map[string]float64{"dtSec": dt})
		return s.eng.Snapshot().SimTime, nil
	case "STOP_SHIFT":
		s.eng.Stop()
		s.recordFrame("STOP_SHIFT", nil)
		return s.eng.Status(), nil
	case "ADD_WORKER":
		var w core.Worker
		if err := json.Unmarshal(cmd.Payload, &w); err != nil {
			return nil, err
		}
		err := s.eng.AddWorker(w)
		if err == nil {
			s.recordFrame("ADD_WORKER", w)
		}
		return w, err
	case "REMOVE_WORKER":
		var p struct{ ID string }
		if err := json.Unmarshal(cmd.Payload, &p); err != nil {
			return nil, err
		}
		err := s.eng.RemoveWorker(p.ID)
		if err == nil {
			s.recordFrame("REMOVE_WORKER", p.ID)
		}
		return p.ID, err
	case "GET_SNAPSHOT":
		return s.eng.Snapshot(), nil
	case "RESTORE_SNAPSHOT":
		var body struct {
			Snapshot *engine.State `json:"snapshot"`
			State    *engine.State `json:"state"`
		}
		if err := json.Unmarshal(cmd.Payload, &body); err != nil {
			return nil, err
		}
		target := body.Snapshot
		if target == nil {
			target = body.State
		}
		if target == nil {
			return nil, errors.New("требуется snapshot или state")
		}
		err := s.eng.Restore(*target)
		if err == nil {
			s.recordFrame("RESTORE_SNAPSHOT", s.eng.Snapshot())
		}
		return s.eng.Snapshot(), err
	default:
		return nil, fmt.Errorf("неизвестная команда %q", cmd.Type)
	}
}

func send(c *websocket.Conn, lock *sync.Mutex, v any) bool {
	lock.Lock()
	defer lock.Unlock()
	_ = c.SetWriteDeadline(time.Now().Add(writeTimeout))
	return websocket.JSON.Send(c, v) == nil
}

func (s *Server) broadcast() {
	s.mu.Lock()
	if len(s.clients) == 0 {
		s.mu.Unlock()
		return
	}
	targets := make(map[*websocket.Conn]*sync.Mutex, len(s.clients))
	for c, l := range s.clients {
		targets[c] = l
	}
	s.mu.Unlock()
	seq := s.recordFrame("TICK", nil)
	msg := map[string]any{"t": "state", "seq": seq, "state": s.eng.Snapshot()}
	for c, l := range targets {
		if !send(c, l, msg) {
			_ = c.Close()
		}
	}
}

func (s *Server) closeClients() {
	s.mu.Lock()
	defer s.mu.Unlock()
	for c := range s.clients {
		_ = c.Close()
	}
}
