// Package server — HTTP и WebSocket ядра LineOps на Go.
package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math/rand"
	"net/http"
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

// Command команда клиента по WebSocket: {"id":1,"type":"CREATE_CALL","payload":{...}}
type Command struct {
	ID      int             `json:"id"`
	Type    string          `json:"type"`
	Payload json.RawMessage `json:"payload"`
}

// StreamFrame атомарный кадр потоковой телеметрии со сквозным номером sequence
type StreamFrame struct {
	Seq       uint64          `json:"seq"`
	Timestamp int64           `json:"time"`
	Type      string          `json:"type"`
	Payload   json.RawMessage `json:"payload,omitempty"`
}

// Server HTTP API и рассылка состояния смены с поддержкой потоковых кадров
type Server struct {
	eng         *engine.ShiftEngine
	corsOrigin  string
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
		clients:    map[*websocket.Conn]*sync.Mutex{},
		journal:    make([]StreamFrame, 0, 2048),
	}
}

// Handler маршруты API
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.health)
	mux.HandleFunc("GET /api/v1/state", s.state)
	mux.HandleFunc("GET /api/v1/stands", s.stands)
	mux.HandleFunc("POST /api/v1/call", s.createCall)
	mux.HandleFunc("POST /api/v1/call/{id}/cancel", s.cancelCall)
	mux.HandleFunc("POST /api/v1/weather", s.setWeather)
	mux.HandleFunc("POST /api/v1/plan", s.plan)
	mux.HandleFunc("GET /api/v1/benchmark", s.benchmark)
	mux.Handle("GET /ws", websocket.Server{Handler: s.ws})
	return s.cors(mux)
}

// Run запускает тикер смены и HTTP-сервер; останавливается по отмене ctx
func (s *Server) Run(ctx context.Context, addr string) error {
	srv := &http.Server{Addr: addr, Handler: s.Handler(), ReadHeaderTimeout: 5 * time.Second}
	tickCtx, cancelTick := context.WithCancel(ctx)
	defer cancelTick()
	go s.tick(tickCtx)
	errc := make(chan error, 1)
	go func() { errc <- srv.ListenAndServe() }()
	log.Printf("LineOps engine-go %s: http://%s (граф: %d вершин)", Version, addr, s.eng.Graph().Vertices())
	select {
	case err := <-errc:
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
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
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

// readJSON читает тело не больше 1 МБ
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

func (s *Server) state(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.eng.Snapshot())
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

func commandStatus(err error) int {
	switch {
	case errors.Is(err, engine.ErrUnknownTask):
		return http.StatusNotFound
	case errors.Is(err, engine.ErrDuplicateTaskID):
		return http.StatusConflict
	default:
		return http.StatusUnprocessableEntity
	}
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
	writeJSON(w, http.StatusCreated, created)
}

func (s *Server) cancelCall(w http.ResponseWriter, r *http.Request) {
	if err := s.eng.CancelCall(r.PathValue("id")); err != nil {
		writeError(w, commandStatus(err), err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) setWeather(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Weather core.WeatherMode `json:"weather"`
	}
	if !readJSON(w, r, &req) {
		return
	}
	if err := s.eng.SetWeather(req.Weather); err != nil {
		writeError(w, commandStatus(err), err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "weather": req.Weather})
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

// benchmark случайная очередь на настоящих стоянках: ?tasks=50&workers=200&seed=42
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

// recordFrame сохраняет кадр в циклический журнал и возвращает сквозной sequence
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

// currentSeq возвращает текущий сквозной номер событий
func (s *Server) currentSeq() uint64 {
	s.seqMu.Lock()
	defer s.seqMu.Unlock()
	return s.seq
}

// framesSince возвращает срез пропущенных кадров после sinceSeq
func (s *Server) framesSince(sinceSeq uint64) []StreamFrame {
	if sinceSeq >= s.seq {
		return []StreamFrame{}
	}
	count := s.seq - sinceSeq
	if count > uint64(len(s.journal)) {
		return nil // Отставание превысило размер кольцевого буфера
	}
	out := make([]StreamFrame, 0, count)
	for _, e := range s.journal {
		if e.Seq > sinceSeq && e.Seq <= s.seq {
			out = append(out, e)
		}
	}
	return out
}

// ws: при подключении — снимок смены со сквозным seq, дальше снимки 2 раза в секунду; команды
// клиента подтверждаются {"t":"ack","id":…,"ok":…}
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
		err := s.apply(cmd)
		ack := map[string]any{"t": "ack", "id": cmd.ID, "ok": err == nil}
		if err != nil {
			ack["error"] = err.Error()
		}
		send(c, lock, ack)
	}
}

func (s *Server) apply(cmd Command) error {
	switch cmd.Type {
	case "CREATE_CALL":
		var t core.OtoTask
		if err := json.Unmarshal(cmd.Payload, &t); err != nil {
			return err
		}
		res, err := s.eng.CreateCall(t)
		if err == nil {
			s.recordFrame("CREATE_CALL", res)
		}
		return err
	case "CANCEL_CALL":
		var p struct{ ID string }
		if err := json.Unmarshal(cmd.Payload, &p); err != nil {
			return err
		}
		err := s.eng.CancelCall(p.ID)
		if err == nil {
			s.recordFrame("CANCEL_CALL", p.ID)
		}
		return err
	case "SET_WEATHER":
		var p struct{ Weather core.WeatherMode }
		if err := json.Unmarshal(cmd.Payload, &p); err != nil {
			return err
		}
		err := s.eng.SetWeather(p.Weather)
		if err == nil {
			s.recordFrame("SET_WEATHER", p.Weather)
		}
		return err
	case "SET_SPEED":
		var p struct{ Speed float64 }
		if err := json.Unmarshal(cmd.Payload, &p); err != nil {
			return err
		}
		err := s.eng.SetSpeed(p.Speed)
		if err == nil {
			s.recordFrame("SET_SPEED", p.Speed)
		}
		return err
	case "SET_PAUSED":
		var p struct{ Paused bool }
		if err := json.Unmarshal(cmd.Payload, &p); err != nil {
			return err
		}
		s.eng.SetPaused(p.Paused)
		s.recordFrame("SET_PAUSED", p.Paused)
		return nil
	case "SET_PRIORITY_MODE":
		var p struct{ Mode core.PriorityMode }
		if err := json.Unmarshal(cmd.Payload, &p); err != nil {
			return err
		}
		err := s.eng.SetPriorityMode(p.Mode)
		if err == nil {
			s.recordFrame("SET_PRIORITY_MODE", p.Mode)
		}
		return err
	default:
		return fmt.Errorf("неизвестная команда %q", cmd.Type)
	}
}

func send(c *websocket.Conn, lock *sync.Mutex, v any) bool {
	lock.Lock()
	defer lock.Unlock()
	_ = c.SetWriteDeadline(time.Now().Add(writeTimeout))
	return websocket.JSON.Send(c, v) == nil
}

// broadcast снимок всем клиентам; список копируется, чтобы медленный клиент не держал остальных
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
