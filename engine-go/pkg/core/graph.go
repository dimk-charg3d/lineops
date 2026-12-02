package core

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"sort"
)

// Граф перрона Шереметьево (UUEE) по данным OpenStreetMap — тот же, что у TS-ядра
// (src/constants/svo/uuee.ts). Файл data/uuee.json выгружает тест
// src/services/__tests__/engineGoParity.test.ts; руками не правится.
//
//go:embed data/uuee.json
var uueeJSON []byte

// Масштаб карты: координаты в процентах поля 4000 × 2800 м
const (
	MPerPctX = 40.0
	MPerPctY = 28.0
)

// GraphNode стоянка или точка дороги
type GraphNode struct {
	ID           string  `json:"id"`
	Label        string  `json:"label"`
	X            float64 `json:"x"`
	Y            float64 `json:"y"`
	Type         string  `json:"type"` // STAND | WAYPOINT
	AircraftType string  `json:"aircraftType,omitempty"`
}

// GraphFacility ПТО, автопарк или ангар — база смены
type GraphFacility struct {
	ID   string  `json:"id"`
	Name string  `json:"name"`
	Code string  `json:"code"`
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	Type string  `json:"type"` // DUTY_STATION | PARKING | HANGAR
}

// GraphEdgeDef участок дороги, длина в метрах
type GraphEdgeDef struct {
	From     string  `json:"from"`
	To       string  `json:"to"`
	Type     string  `json:"type"` // ROAD | TUNNEL
	Distance float64 `json:"distance"`
}

// GraphData граф аэродрома в формате выгрузки
type GraphData struct {
	Nodes      []GraphNode     `json:"nodes"`
	Facilities []GraphFacility `json:"facilities"`
	Edges      []GraphEdgeDef  `json:"edges"`
}

type graphEdge struct {
	to       int
	distance float64
	isTunnel bool
}

// Ребро в метрах для проекции точки на дорогу
type edgeGeo struct {
	def            GraphEdgeDef
	ax, ay, bx, by float64
	len2           float64
}

// AirfieldGraph дорожный граф с кратчайшими путями между всеми вершинами.
// Граф статичен, поэтому пути считаются один раз при загрузке (Дейкстра из
// каждой вершины), а каждый запрос ETA — это поиск в таблице.
type AirfieldGraph struct {
	Data GraphData

	ids   []string
	index map[string]int
	coord []Point
	adj   [][]graphEdge
	// Таблицы путей пешком (тоннель МТК — поездом) и на машине (тоннеля нет)
	dist    [][]float64
	prev    [][]int32
	tunnel  [][]bool
	vdist   [][]float64
	vprev   [][]int32
	vtunnel [][]bool
	// Порталы МТК [север, юг] и длина тоннельного участка, м
	tunnelEnds [2]string
	tunnelM    float64
	hasTunnel  bool
	roadNodes  []int
	edges      []edgeGeo
	grid       map[int][]int
	stands     map[string]GraphNode
	parkings   []GraphFacility
}

// SVO граф Шереметьево, встроенный в бинарник
var SVO = mustLoadGraph(uueeJSON)

func mustLoadGraph(raw []byte) *AirfieldGraph {
	g, err := LoadGraph(raw)
	if err != nil {
		panic(err)
	}
	return g
}

// LoadGraph разбирает граф из JSON и считает кратчайшие пути
func LoadGraph(raw []byte) (*AirfieldGraph, error) {
	var data GraphData
	if err := json.Unmarshal(raw, &data); err != nil {
		return nil, fmt.Errorf("граф аэродрома: %w", err)
	}
	if len(data.Nodes) == 0 || len(data.Edges) == 0 {
		return nil, fmt.Errorf("граф аэродрома пуст")
	}
	return NewGraph(data), nil
}

// LoadGraphFromFile читает дорожный граф любого аэродрома из файла (формат JSON)
// и инициализирует кратчайшие пути для расчёта ETA и маршрутизации.
func LoadGraphFromFile(path string) (*AirfieldGraph, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("чтение графа аэродрома %s: %w", path, err)
	}
	return LoadGraph(raw)
}

// NewGraph строит граф так же, как TS (src/services/dijkstra.ts): вершины — узлы,
// затем объекты, затем концы рёбер, которых нет среди узлов
func NewGraph(data GraphData) *AirfieldGraph {
	g := &AirfieldGraph{Data: data, index: map[string]int{}, grid: map[int][]int{}, stands: map[string]GraphNode{}}
	coordFor := func(id string) Point {
		for _, n := range data.Nodes {
			if n.ID == id {
				return Point{n.X, n.Y}
			}
		}
		for _, f := range data.Facilities {
			if f.ID == id {
				return Point{f.X, f.Y}
			}
		}
		return Point{data.Nodes[0].X, data.Nodes[0].Y}
	}
	push := func(id string, p Point) {
		if _, ok := g.index[id]; ok {
			return
		}
		g.index[id] = len(g.ids)
		g.ids = append(g.ids, id)
		g.coord = append(g.coord, p)
	}
	for _, n := range data.Nodes {
		push(n.ID, Point{n.X, n.Y})
		if n.Type == "STAND" {
			g.stands[n.ID] = n
		}
	}
	for _, f := range data.Facilities {
		push(f.ID, Point{f.X, f.Y})
		if f.Type == "PARKING" {
			g.parkings = append(g.parkings, f)
		}
	}
	for _, e := range data.Edges {
		push(e.From, coordFor(e.From))
		push(e.To, coordFor(e.To))
	}

	n := len(g.ids)
	g.adj = make([][]graphEdge, n)
	for _, e := range data.Edges {
		u, v := g.index[e.From], g.index[e.To]
		tun := e.Type == "TUNNEL"
		g.adj[u] = append(g.adj[u], graphEdge{v, e.Distance, tun})
		g.adj[v] = append(g.adj[v], graphEdge{u, e.Distance, tun})
	}
	// Дорожные вершины — концы рёбер в порядке первого появления, как в TS
	seen := make([]bool, n)
	for _, e := range data.Edges {
		for _, id := range []string{e.From, e.To} {
			if i := g.index[id]; !seen[i] {
				seen[i] = true
				g.roadNodes = append(g.roadNodes, i)
			}
		}
	}

	for _, e := range data.Edges {
		if e.Type == "TUNNEL" {
			if !g.hasTunnel {
				g.tunnelEnds = [2]string{e.From, e.To}
				g.hasTunnel = true
			}
			g.tunnelM += e.Distance
		}
	}
	g.dist = make([][]float64, n)
	g.prev = make([][]int32, n)
	g.tunnel = make([][]bool, n)
	g.vdist = make([][]float64, n)
	g.vprev = make([][]int32, n)
	g.vtunnel = make([][]bool, n)
	for s := 0; s < n; s++ {
		g.shortestFrom(s, Walk)
		g.shortestFrom(s, Drive)
	}

	for i, e := range data.Edges {
		a, b := g.coord[g.index[e.From]], g.coord[g.index[e.To]]
		geo := edgeGeo{def: e, ax: a.X * MPerPctX, ay: a.Y * MPerPctY, bx: b.X * MPerPctX, by: b.Y * MPerPctY}
		geo.len2 = (geo.bx-geo.ax)*(geo.bx-geo.ax) + (geo.by-geo.ay)*(geo.by-geo.ay)
		g.edges = append(g.edges, geo)
		x0, x1 := int(math.Floor(math.Min(geo.ax, geo.bx)/gridCellM)), int(math.Floor(math.Max(geo.ax, geo.bx)/gridCellM))
		y0, y1 := int(math.Floor(math.Min(geo.ay, geo.by)/gridCellM)), int(math.Floor(math.Max(geo.ay, geo.by)/gridCellM))
		for cx := x0; cx <= x1; cx++ {
			for cy := y0; cy <= y1; cy++ {
				g.grid[cellKey(cx, cy)] = append(g.grid[cellKey(cx, cy)], i)
			}
		}
	}
	return g
}

// Mode кто идёт по маршруту: пешком (тоннель МТК — поездом) или на машине (в тоннеле
// пассажирский поезд, дороги нет) — RouteMode в src/services/dijkstra.ts
type Mode int

const (
	Walk Mode = iota
	Drive
)

func (g *AirfieldGraph) tables(m Mode) ([][]float64, [][]int32, [][]bool) {
	if m == Drive {
		return g.vdist, g.vprev, g.vtunnel
	}
	return g.dist, g.prev, g.tunnel
}

// shortestFrom — Дейкстра из вершины s с той же двоичной кучей, что в TS: при равных
// путях выбирается тот же, и признак тоннеля совпадает. Машинам тоннель закрыт
func (g *AirfieldGraph) shortestFrom(s int, m Mode) {
	n := len(g.ids)
	dist := make([]float64, n)
	prev := make([]int32, n)
	tun := make([]bool, n)
	for i := range dist {
		dist[i] = math.Inf(1)
		prev[i] = -1
	}
	dist[s] = 0
	h := minHeap{key: dist}
	h.push(s)
	for h.size() > 0 {
		u := h.pop()
		du := dist[u]
		for _, e := range g.adj[u] {
			if m == Drive && e.isTunnel {
				continue
			}
			if alt := du + e.distance; alt < dist[e.to] {
				dist[e.to] = alt
				prev[e.to] = int32(u)
				tun[e.to] = tun[u] || e.isTunnel
				h.push(e.to)
			}
		}
	}
	if m == Drive {
		g.vdist[s], g.vprev[s], g.vtunnel[s] = dist, prev, tun
		return
	}
	g.dist[s], g.prev[s], g.tunnel[s] = dist, prev, tun
}

// Vertices число вершин графа
func (g *AirfieldGraph) Vertices() int { return len(g.ids) }

// Stand стоянка по id
func (g *AirfieldGraph) Stand(id string) (GraphNode, bool) {
	s, ok := g.stands[id]
	return s, ok
}

// Coord координаты вершины (узла или объекта)
func (g *AirfieldGraph) Coord(id string) (Point, bool) {
	i, ok := g.index[id]
	if !ok {
		return Point{}, false
	}
	return g.coord[i], true
}

// Facilities объекты заданного типа (DUTY_STATION, PARKING, HANGAR) в порядке данных
func (g *AirfieldGraph) Facilities(kind string) []GraphFacility {
	var out []GraphFacility
	for _, f := range g.Data.Facilities {
		if f.Type == kind {
			out = append(out, f)
		}
	}
	return out
}

// closestRoadNode ближайший к точке конец дорожного ребра
func (g *AirfieldGraph) closestRoadNode(p Point) int {
	best, bestD := 0, math.Inf(1)
	for _, i := range g.roadNodes {
		dx, dy := g.coord[i].X-p.X, g.coord[i].Y-p.Y
		if d := dx*dx + dy*dy; d < bestD {
			bestD, best = d, i
		}
	}
	return best
}

// resolve вершина по id; неизвестный id — ближайшая дорожная вершина
func (g *AirfieldGraph) resolve(id string) int {
	if i, ok := g.index[id]; ok {
		return i
	}
	return g.closestRoadNode(Point{g.Data.Nodes[0].X, g.Data.Nodes[0].Y})
}

// origin точка старта, уже привязанная к дороге: при расчёте плана один сотрудник
// сверяется с десятками стоянок, и проекцию на дорогу незачем искать каждый раз
type origin struct {
	p       Point
	att     *attach
	closest int // ближайшая дорожная вершина, если рядом нет ребра
	mode    Mode
}

func (g *AirfieldGraph) originOf(p Point, m Mode) origin {
	o := origin{p: p, att: g.attachToRoad(p, m), mode: m}
	if o.att == nil {
		o.closest = g.closestRoadNode(p)
	}
	return o
}

// between расстояние и тоннель между вершинами по таблице кратчайших путей
func (g *AirfieldGraph) between(s, t int, m Mode) (float64, bool) {
	dist, _, tunnel := g.tables(m)
	d := dist[s][t]
	return d, !math.IsInf(d, 1) && tunnel[s][t]
}

// leg длина и тоннель пути из точки до вершины — числа RouteFromPoint без путевых точек
func (g *AirfieldGraph) leg(o origin, targetID string) (float64, bool) {
	t := g.resolve(targetID)
	if o.att == nil {
		return g.between(o.closest, t, o.mode)
	}
	found, bestTotal, via, bestTun := false, 0.0, 0.0, false
	for _, end := range o.att.ends {
		d, tun := g.between(g.resolve(end.id), t, o.mode)
		if total := end.meters + d; !math.IsInf(total, 0) && (!found || total < bestTotal) {
			found, bestTotal, via, bestTun = true, total, end.meters, tun
		}
	}
	if !found {
		return g.between(g.resolve(o.att.ends[0].id), t, o.mode)
	}
	return bestTotal + o.att.off, bestTun || (o.att.isTunnel && via > 1)
}

// Route маршрут по дорогам
type Route struct {
	NodePath       []string
	DistanceMeters float64 // +Inf — пути нет
	HasTunnel      bool
	Waypoints      []Point
}

// RouteBetween кратчайший путь между вершинами пешком (тоннель МТК — поездом)
func (g *AirfieldGraph) RouteBetween(fromID, toID string) Route {
	return g.RouteBetweenMode(fromID, toID, Walk)
}

// RouteBetweenMode кратчайший путь пешком или на машине
func (g *AirfieldGraph) RouteBetweenMode(fromID, toID string, m Mode) Route {
	distT, prevT, tunT := g.tables(m)
	s, t := g.resolve(fromID), g.resolve(toID)
	d := distT[s][t]
	if math.IsInf(d, 1) {
		return Route{DistanceMeters: d}
	}
	path := []string{g.ids[t]}
	for cur := t; cur != s; {
		p := prevT[s][cur]
		if p < 0 {
			break
		}
		path = append(path, g.ids[p])
		cur = int(p)
	}
	for i, j := 0, len(path)-1; i < j; i, j = i+1, j-1 {
		path[i], path[j] = path[j], path[i]
	}
	return Route{NodePath: path, DistanceMeters: d, HasTunnel: tunT[s][t]}
}

type attach struct {
	proj Point
	off  float64
	ends [2]struct {
		id     string
		meters float64
	}
	isTunnel bool
}

const gridCellM = 150.0

func cellKey(cx, cy int) int { return cx*4096 + cy }

// attachToRoad проецирует точку на ближайшее ребро: обход ячеек сетки кольцами,
// как в TS, чтобы при равном удалении выбиралось то же ребро
func (g *AirfieldGraph) attachToRoad(p Point, m Mode) *attach {
	px, py := p.X*MPerPctX, p.Y*MPerPctY
	cx0, cy0 := int(math.Floor(px/gridCellM)), int(math.Floor(py/gridCellM))
	var best *attach
	seen := map[int]bool{}
	visit := func(i int) {
		if seen[i] {
			return
		}
		seen[i] = true
		e := g.edges[i]
		t := 0.0
		if e.len2 > 0 {
			t = math.Max(0, math.Min(1, ((px-e.ax)*(e.bx-e.ax)+(py-e.ay)*(e.by-e.ay))/e.len2))
		}
		// Машина в тоннель МТК не въезжает; кто уже внутри (едет поездом), доезжает до портала
		if m == Drive && e.def.Type == "TUNNEL" && !(t > 0.02 && t < 0.98) {
			return
		}
		off := math.Hypot(px-(e.ax+t*(e.bx-e.ax)), py-(e.ay+t*(e.by-e.ay)))
		if best != nil && off >= best.off {
			return
		}
		a, b := g.coord[g.index[e.def.From]], g.coord[g.index[e.def.To]]
		best = &attach{
			proj:     Point{a.X + t*(b.X-a.X), a.Y + t*(b.Y-a.Y)},
			off:      off,
			isTunnel: e.def.Type == "TUNNEL",
		}
		best.ends[0].id, best.ends[0].meters = e.def.From, e.def.Distance*t
		best.ends[1].id, best.ends[1].meters = e.def.To, e.def.Distance*(1-t)
	}
	for r := 0; r <= 60; r++ {
		for dx := -r; dx <= r; dx++ {
			for dy := -r; dy <= r; dy++ {
				if max(abs(dx), abs(dy)) != r {
					continue
				}
				for _, i := range g.grid[cellKey(cx0+dx, cy0+dy)] {
					visit(i)
				}
			}
		}
		if best != nil && best.off <= float64(r)*gridCellM {
			break
		}
	}
	return best
}

func abs(x int) int {
	if x < 0 {
		return -x
	}
	return x
}

// waypointsFor путевые точки: исходная точка, затем узлы пути
func (g *AirfieldGraph) waypointsFor(start Point, path []string) []Point {
	pts := []Point{start}
	for _, id := range path {
		c := g.coord[g.index[id]]
		last := pts[len(pts)-1]
		if math.Hypot(c.X-last.X, c.Y-last.Y) > 0.01 {
			pts = append(pts, c)
		}
	}
	return pts
}

// RouteFromPoint кратчайший путь пешком из произвольной точки до вершины — строго по дорогам:
// точка выходит на ближайшее ребро и идёт к тому его концу, откуда путь короче
func (g *AirfieldGraph) RouteFromPoint(p Point, targetID string) Route {
	return g.RouteFromPointMode(p, targetID, Walk)
}

// RouteFromPointMode то же пешком или на машине
func (g *AirfieldGraph) RouteFromPointMode(p Point, targetID string, m Mode) Route {
	att := g.attachToRoad(p, m)
	if att == nil {
		r := g.RouteBetweenMode(g.ids[g.closestRoadNode(p)], targetID, m)
		r.Waypoints = g.waypointsFor(p, r.NodePath)
		return r
	}
	var best Route
	bestTotal, via, found := 0.0, 0.0, false
	for _, end := range att.ends {
		r := g.RouteBetweenMode(end.id, targetID, m)
		total := end.meters + r.DistanceMeters
		if !math.IsInf(total, 0) && (!found || total < bestTotal) {
			best, bestTotal, via, found = r, total, end.meters, true
		}
	}
	if !found {
		r := g.RouteBetweenMode(att.ends[0].id, targetID, m)
		r.Waypoints = g.waypointsFor(p, r.NodePath)
		return r
	}
	lead := []Point{p}
	if att.off > 1 {
		lead = append(lead, att.proj)
	}
	pts := g.waypointsFor(lead[len(lead)-1], best.NodePath)
	if len(lead) > 1 {
		pts = append([]Point{p}, pts...)
	}
	if len(pts) == 1 {
		pts = append(pts, Point{p.X + 0.001, p.Y + 0.001})
	}
	return Route{
		NodePath:       best.NodePath,
		DistanceMeters: bestTotal + att.off,
		HasTunnel:      best.HasTunnel || (att.isTunnel && via > 1),
		Waypoints:      pts,
	}
}

// minHeap двоичная куча вершин по расстоянию — повторяет MinHeap из dijkstra.ts
type minHeap struct {
	items []int
	key   []float64
}

func (h *minHeap) size() int { return len(h.items) }

func (h *minHeap) push(v int) {
	a := append(h.items, v)
	for i := len(a) - 1; i > 0; {
		p := (i - 1) >> 1
		if h.key[a[p]] <= h.key[a[i]] {
			break
		}
		a[p], a[i] = a[i], a[p]
		i = p
	}
	h.items = a
}

func (h *minHeap) pop() int {
	a := h.items
	top := a[0]
	last := a[len(a)-1]
	a = a[:len(a)-1]
	if len(a) > 0 {
		a[0] = last
		for i := 0; ; {
			l, r, m := 2*i+1, 2*i+2, i
			if l < len(a) && h.key[a[l]] < h.key[a[m]] {
				m = l
			}
			if r < len(a) && h.key[a[r]] < h.key[a[m]] {
				m = r
			}
			if m == i {
				break
			}
			a[m], a[i] = a[i], a[m]
			i = m
		}
	}
	h.items = a
	return top
}

// TunnelEnds порталы тоннеля МТК [север, юг] и признак наличия тоннеля
func (g *AirfieldGraph) TunnelEnds() ([2]string, bool) { return g.tunnelEnds, g.hasTunnel }

// TunnelEdgeM суммарная длина участков TUNNEL в графе, м (TUNNEL_EDGE_M в TS)
func (g *AirfieldGraph) TunnelEdgeM() float64 { return g.tunnelM }

// StandIDs стоянки графа по возрастанию id
func (g *AirfieldGraph) StandIDs() []string {
	out := make([]string, 0, len(g.stands))
	for id := range g.stands {
		out = append(out, id)
	}
	sort.Strings(out)
	return out
}
