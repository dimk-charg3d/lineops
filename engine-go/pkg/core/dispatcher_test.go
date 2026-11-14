package core

import (
	"encoding/json"
	"fmt"
	"math"
	"math/rand"
	"os"
	"reflect"
	"testing"
	"time"
)

var t0 = time.Date(2026, 10, 29, 6, 0, 0, 0, time.UTC)

// Сверка с TS: ETA по тому же графу совпадают с calculateWorkerToStandEta
// (testdata/eta_parity.json выгружает src/services/__tests__/engineGoParity.test.ts)
func TestWorkerETA_MatchesTypeScript(t *testing.T) {
	raw, err := os.ReadFile("testdata/eta_parity.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Cases []struct {
			X, Y           float64
			StandID        string
			Vehicle        bool
			Weather        WeatherMode
			Eta            float64
			DistanceMeters float64
			ViaParkingID   string
		}
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	if len(fixture.Cases) < 100 {
		t.Fatalf("в эталоне всего %d случаев", len(fixture.Cases))
	}
	for i, c := range fixture.Cases {
		w := &Worker{ID: "W", Position: Point{c.X, c.Y}, HasVehicle: c.Vehicle}
		got := SVO.WorkerETA(w, c.StandID, c.Weather)
		if got.Minutes != c.Eta || got.DistanceMeters != c.DistanceMeters || got.ViaParkingID != c.ViaParkingID {
			t.Errorf("случай %d (%.2f, %.2f) → %s, машина=%v, %s: Go %.1f мин / %.0f м / %q, TS %.1f мин / %.0f м / %q",
				i, c.X, c.Y, c.StandID, c.Vehicle, c.Weather, got.Minutes, got.DistanceMeters, got.ViaParkingID, c.Eta, c.DistanceMeters, c.ViaParkingID)
		}
		if len(got.Waypoints) < 2 {
			t.Errorf("случай %d: маршрут без путевых точек", i)
		}
	}
}

func TestGraph_ShortestPathsAgreeWithBellmanFord(t *testing.T) {
	g := SVO
	n := g.Vertices()
	if n < 300 || len(g.StandIDs()) < 100 {
		t.Fatalf("граф Шереметьево слишком мал: %d вершин, %d стоянок", n, len(g.StandIDs()))
	}
	// Беллман — Форд из нескольких вершин — независимая проверка кучи и Дейкстры
	for _, src := range []string{"PTO_1", "PTO_2", "AK_1", g.StandIDs()[0]} {
		s := g.index[src]
		d := make([]float64, n)
		for i := range d {
			d[i] = math.Inf(1)
		}
		d[s] = 0
		for changed := true; changed; {
			changed = false
			for u := 0; u < n; u++ {
				for _, e := range g.adj[u] {
					if d[u]+e.distance < d[e.to] {
						d[e.to], changed = d[u]+e.distance, true
					}
				}
			}
		}
		for v := 0; v < n; v++ {
			if d[v] != g.dist[s][v] {
				t.Fatalf("%s → %s: Дейкстра %.1f, Беллман — Форд %.1f", src, g.ids[v], g.dist[s][v], d[v])
			}
		}
	}
	// Путь восстанавливается и его длина равна расстоянию
	r := g.RouteBetween("PTO_1", "PTO_2")
	if math.IsInf(r.DistanceMeters, 1) || len(r.NodePath) < 3 || r.NodePath[0] != "PTO_1" || r.NodePath[len(r.NodePath)-1] != "PTO_2" {
		t.Fatalf("путь PTO_1 → PTO_2: %+v", r)
	}
	if !r.HasTunnel {
		t.Errorf("путь с севера на юг идёт через межтерминальный тоннель")
	}
}

func TestHungarian_ClassicMatrix(t *testing.T) {
	res := HungarianMinCost([][]float64{{1, 2, 3}, {2, 4, 6}, {3, 6, 9}})
	if res.TotalCost != 10 {
		t.Errorf("сумма %v, ожидалось 10", res.TotalCost)
	}

	flatRes := HungarianMinCostFlat([]float64{1, 2, 3, 2, 4, 6, 3, 6, 9}, 3, 3)
	if flatRes.TotalCost != 10 || !reflect.DeepEqual(flatRes.Assignment, res.Assignment) {
		t.Errorf("flat: got %v / %v, want 10 / %v", flatRes.TotalCost, flatRes.Assignment, res.Assignment)
	}
}

// Перебор всех назначений на малых матрицах, в том числе прямоугольных и с отрицательными весами
func TestHungarian_MatchesBruteForce(t *testing.T) {
	rnd := rand.New(rand.NewSource(7))
	for iter := 0; iter < 400; iter++ {
		rows, cols := 1+rnd.Intn(5), 1+rnd.Intn(5)
		m := make([][]float64, rows)
		for i := range m {
			m[i] = make([]float64, cols)
			for j := range m[i] {
				m[i][j] = float64(rnd.Intn(200) - 100)
				if rnd.Intn(6) == 0 {
					m[i][j] = InfCost
				}
			}
		}
		res := HungarianMinCost(m)
		want := bruteForce(m)
		got := 0.0
		used := map[int]bool{}
		for i, j := range res.Assignment {
			if j < 0 {
				got += InfCost // строка без пары — как пара с InfCost
				continue
			}
			if used[j] {
				t.Fatalf("столбец %d назначен дважды: %v", j, m)
			}
			used[j] = true
			got += m[i][j]
		}
		if got != want {
			t.Fatalf("матрица %v: венгерский %v, перебор %v", m, got, want)
		}
	}
}

// Минимум суммы по всем назначениям; строка без столбца стоит InfCost
func bruteForce(m [][]float64) float64 {
	rows, cols := len(m), len(m[0])
	best := math.Inf(1)
	used := make([]bool, cols)
	var rec func(i int, sum float64)
	rec = func(i int, sum float64) {
		if i == rows {
			best = math.Min(best, sum)
			return
		}
		free := 0
		for j := 0; j < cols; j++ {
			if !used[j] {
				free++
				used[j] = true
				rec(i+1, sum+m[i][j])
				used[j] = false
			}
		}
		if free < rows-i {
			rec(i+1, sum+InfCost)
		}
	}
	rec(0, 0)
	return best
}

func TestOverqualAllowed(t *testing.T) {
	cases := []struct {
		req, worker CategoryCode
		ok          bool
	}{{CatB1, CatB1, true}, {CatB1, CatB2, false}, {CatB2, CatB1, false}, {CatA, CatB1, true}, {CatA, CatB2, false}, {CatB1, CatA, false}}
	for _, c := range cases {
		if OverqualAllowed(c.req, c.worker) != c.ok {
			t.Errorf("%s на слот %s: ожидалось %v", c.worker, c.req, c.ok)
		}
	}
}

func at(facility string) Point {
	p, ok := SVO.Coord(facility)
	if !ok {
		panic(facility)
	}
	return p
}

func worker(id string, cat CategoryCode, base string) *Worker {
	return &Worker{ID: id, Name: id, CategoryCode: cat, Status: StatusAvailable, Position: at(base), BaseID: base, HasVehicle: true}
}

// Северная стоянка: ближе к ПТО-1, чем к ПТО-2
func northStand(t *testing.T) string {
	t.Helper()
	for _, id := range SVO.StandIDs() {
		w1 := SVO.WorkerETA(worker("a", CatB1, "PTO_1"), id, WeatherClear).Minutes
		w2 := SVO.WorkerETA(worker("b", CatB1, "PTO_2"), id, WeatherClear).Minutes
		if w1+3 < w2 {
			return id
		}
	}
	t.Fatal("нет стоянки, к которой ПТО-1 заметно ближе ПТО-2")
	return ""
}

// Регрессия: надбавка AOG не обнуляет разницу ETA — на AOG едет ближайший
func TestPlan_AOGStillPicksNearest(t *testing.T) {
	stand := northStand(t)
	near, far := worker("NEAR", CatB1, "PTO_1"), worker("FAR", CatB1, "PTO_2")
	task := &OtoTask{ID: "AOG", StandID: stand, Priority: PriorityAOG, CategoryCode: CatB1, CreatedAt: t0}
	plan := ComputeDispatchPlan([]*OtoTask{task}, []*Worker{far, near}, PlanOptions{Weather: WeatherClear})
	if len(plan.Assignments) != 1 || plan.Assignments[0].AssignedWorker.WorkerID != "NEAR" {
		t.Fatalf("на AOG должен ехать ближайший: %+v", plan.Assignments)
	}
	if !plan.Assignments[0].Audit.OK {
		t.Errorf("аудит назначения не прошёл: %+v", plan.Assignments[0].Audit)
	}
}

// Один свободный B1 на два вызова: его получает AOG, даже если плановый ближе
func TestPlan_AOGWinsScarceWorker(t *testing.T) {
	stand := northStand(t)
	far := SVO.StandIDs()[len(SVO.StandIDs())-1]
	routine := &OtoTask{ID: "R", StandID: stand, Priority: PriorityROUTINE, CategoryCode: CatB1, CreatedAt: t0}
	aog := &OtoTask{ID: "A", StandID: far, Priority: PriorityAOG, CategoryCode: CatB1, CreatedAt: t0.Add(time.Minute)}
	plan := ComputeDispatchPlan([]*OtoTask{routine, aog}, []*Worker{worker("W", CatB1, "PTO_1")}, PlanOptions{})
	if len(plan.Assignments) != 1 || plan.Assignments[0].TaskID != "A" {
		t.Fatalf("единственный B1 должен уйти на AOG: %+v", plan.Assignments)
	}
	if !reflect.DeepEqual(plan.Unassigned, []string{"R"}) {
		t.Errorf("плановый вызов должен остаться в очереди: %v", plan.Unassigned)
	}
}

func TestPlan_CrewByCategoryAndNoCrossover(t *testing.T) {
	stand := northStand(t)
	task := &OtoTask{ID: "C", StandID: stand, Priority: PriorityURGENT, CreatedAt: t0,
		RequiredCrew: []CrewRequirement{{CatB1, 2}, {CatA, 1}}}
	workers := []*Worker{worker("B2-1", CatB2, "PTO_1"), worker("B1-1", CatB1, "PTO_1"), worker("B1-2", CatB1, "PTO_2"), worker("A-1", CatA, "PTO_2")}
	plan := ComputeDispatchPlan([]*OtoTask{task}, workers, PlanOptions{})
	if len(plan.Assignments) != 3 || len(plan.Unassigned) != 0 {
		t.Fatalf("бригада 2×B1 + A должна набраться полностью: %+v, без назначения %v", plan.Assignments, plan.Unassigned)
	}
	for _, a := range plan.Assignments {
		if !OverqualAllowed(a.RequiredCat, a.AssignedWorker.CategoryCode) {
			t.Errorf("%s назначен на слот %s", a.AssignedWorker.WorkerID, a.RequiredCat)
		}
		if a.AssignedWorker.WorkerID == "B2-1" && a.RequiredCat == CatB1 {
			t.Errorf("авионик назначен на слот механика")
		}
	}
}

func TestPlan_DeterministicAndInputUntouched(t *testing.T) {
	g := SVO
	rnd := rand.New(rand.NewSource(3))
	var tasks []*OtoTask
	for i := 0; i < 12; i++ {
		tasks = append(tasks, &OtoTask{ID: fmt.Sprintf("T%02d", i), StandID: g.StandIDs()[rnd.Intn(len(g.StandIDs()))], Priority: PriorityROUTINE, CategoryCode: CatB1, CreatedAt: t0})
	}
	var workers []*Worker
	for i, base := range []string{"PTO_1", "PTO_2", "AK_1", "AK_4", "PARKING_1", "PARKING_2", "PTO_1", "PTO_2"} {
		workers = append(workers, worker(fmt.Sprintf("W%d", i), CatB1, base))
	}
	before, _ := json.Marshal(tasks)
	a := ComputeDispatchPlan(tasks, workers, PlanOptions{})
	// Перемешанный вход — тот же план
	rnd.Shuffle(len(tasks), func(i, j int) { tasks[i], tasks[j] = tasks[j], tasks[i] })
	rnd.Shuffle(len(workers), func(i, j int) { workers[i], workers[j] = workers[j], workers[i] })
	b := ComputeDispatchPlan(tasks, workers, PlanOptions{})
	a.DurationMs, b.DurationMs = 0, 0
	if !reflect.DeepEqual(a, b) {
		t.Fatalf("план зависит от порядка входа")
	}
	after, _ := json.Marshal(tasks)
	var x, y []OtoTask
	_ = json.Unmarshal(before, &x)
	_ = json.Unmarshal(after, &y)
	byID := func(s []OtoTask) map[string]OtoTask {
		m := map[string]OtoTask{}
		for _, t := range s {
			m[t.ID] = t
		}
		return m
	}
	if !reflect.DeepEqual(byID(x), byID(y)) {
		t.Fatalf("расчёт плана изменил входные вызовы")
	}
	if len(a.Assignments) != len(workers) {
		t.Errorf("8 свободных на 12 вызовов: ожидалось 8 назначений, есть %d", len(a.Assignments))
	}
}

func TestPlan_UnknownStandStaysUnassigned(t *testing.T) {
	task := &OtoTask{ID: "X", StandID: "STAND_NOPE", Priority: PriorityAOG, CategoryCode: CatB1, CreatedAt: t0}
	plan := ComputeDispatchPlan([]*OtoTask{task}, []*Worker{worker("W", CatB1, "PTO_1")}, PlanOptions{})
	if len(plan.Assignments) != 0 || !reflect.DeepEqual(plan.Unassigned, []string{"X"}) {
		t.Fatalf("вызов на несуществующую стоянку не назначается: %+v", plan)
	}
}

func TestWeather_SlowsArrival(t *testing.T) {
	stand := northStand(t)
	w := worker("W", CatB1, "PTO_2")
	clear := SVO.WorkerETA(w, stand, WeatherClear).Minutes
	ice := SVO.WorkerETA(w, stand, WeatherIce).Minutes
	if !(ice > clear) {
		t.Fatalf("в гололёд дольше: ясно %.1f, гололёд %.1f", clear, ice)
	}
}

func BenchmarkComputeDispatchPlan_50x200(b *testing.B) {
	rnd := rand.New(rand.NewSource(42))
	stands := SVO.StandIDs()
	bases := SVO.Data.Facilities
	cats := []CategoryCode{CatB1, CatB1, CatB2, CatA}
	tasks := make([]*OtoTask, 50)
	for i := range tasks {
		tasks[i] = &OtoTask{ID: fmt.Sprintf("T%03d", i), StandID: stands[rnd.Intn(len(stands))], Priority: PriorityROUTINE, CategoryCode: cats[rnd.Intn(4)], CreatedAt: t0}
	}
	workers := make([]*Worker, 200)
	for i := range workers {
		f := bases[rnd.Intn(len(bases))]
		workers[i] = &Worker{ID: fmt.Sprintf("W%03d", i), CategoryCode: cats[rnd.Intn(4)], Status: StatusAvailable, Position: Point{f.X + rnd.Float64() - 0.5, f.Y + rnd.Float64() - 0.5}, HasVehicle: i%3 == 0}
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if p := ComputeDispatchPlan(tasks, workers, PlanOptions{}); len(p.Assignments) == 0 {
			b.Fatal("пустой план")
		}
	}
}

func BenchmarkHungarian_Flat50x200(b *testing.B) {
	rows, cols := 50, 200
	cost := make([]float64, rows*cols)
	rnd := rand.New(rand.NewSource(42))
	for i := range cost {
		cost[i] = float64(rnd.Intn(500))
	}
	b.ResetTimer()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		res := HungarianMinCostFlat(cost, rows, cols)
		if len(res.Assignment) != rows {
			b.Fatal("bad len")
		}
	}
}

func BenchmarkHungarian_Classic50x200(b *testing.B) {
	rows, cols := 50, 200
	cost := make([][]float64, rows)
	rnd := rand.New(rand.NewSource(42))
	for i := range cost {
		cost[i] = make([]float64, cols)
		for j := range cost[i] {
			cost[i][j] = float64(rnd.Intn(500))
		}
	}
	b.ResetTimer()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		res := HungarianMinCost(cost)
		if len(res.Assignment) != rows {
			b.Fatal("bad len")
		}
	}
}
