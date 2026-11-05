/**
 * ============================================================================
 * МАРШРУТИЗАЦИЯ И РАСЧЕТ ВРЕМЕНИ ПРИБЫТИЯ ПО ДОРОЖНОМУ ГРАФУ SVO (ДЕЙКСТРА)
 * ----------------------------------------------------------------------------
 * Сервис отвечает за навигацию специалистов и спецавтотранспорта по дорожной
 * сети перрона Международного аэропорта Шереметьево (SVO).
 * 
 * Ключевые возможности:
 * - Топологический дорожный граф перрона (SVO_NODES, SVO_EDGES):
 *   сервисные автодороги, пути объезда стоянок, межтерминальный тоннель (СТК <-> ЮТК).
 * - Алгоритм Дейкстры с предварительным расчетом кратчайших путей (All-Pairs Shortest Path)
 *   для обеспечения мгновенного расчета (O(1) lookup) при высоких нагрузках и бенчмарках.
 * - Динамическая интерполяция координат moving-target: если техник уже находится
 *   в движении (патрулирует или возвращается на базу), остаток текущего ребра
 *   вычисляется в реальных метрах, предотвращая погрешности дискретизации.
 * - Погодные модификаторы скоростей:
 *   Базовые: пешком — 4.5 км/ч, авто — 20 км/ч, тоннельный шаттл — 40 км/ч.
 *   Снегопад / гололед: пешком — 3.5 км/ч, авто — 12 км/ч.
 * ============================================================================
 */

import { canServe } from '../core/qualification';
import { Worker, Stand, CategoryCode, TaskCrewMember, Category, WorkerStatus, AirportConnection, AirportElement, Facility } from '../types/index';
import { SVO_NODES, SVO_EDGES, SVO_FACILITIES, REAL_SVO_FACILITIES, SVO_STANDS, SVO_RUNWAY_MID_Y, TECHNICIAN_NAMES } from '../constants/index';
import { computeCustomAirfieldRoute, calculateModularWorkerEta } from './airfieldGraph';
import { getParkingsWithVehicles } from './vehiclePool';
import { getRegulation, walkFactorOf } from './regulation';
import { clearanceMinutes, OffStandZone } from './offStand';
import type { VehicleKind } from '../types';
import { VEHICLE_KIND_LABELS } from '../constants/faultCatalog';

// Скорости по умолчанию в зависимости от типа передвижения
const WEATHER_DEFAULTS = { pedestrianKmH: 4.5, vehicleKmH: 20.0, tunnelVehicleKmH: 40.0 };
let weatherSpeeds = { ...WEATHER_DEFAULTS };

let customAirportElements: AirportElement[] = [];
let customAirportConnections: AirportConnection[] = [];

/** Настраивает геометрию пользовательского аэродрома */
export function configureCustomAirport(elements: AirportElement[], connections: AirportConnection[]) {

  customAirportElements = elements;
  customAirportConnections = connections;
}

export function getCustomAirportStands(elements: AirportElement[] = customAirportElements): Stand[] {
  return elements.filter(element => element.kind === 'STAND').map(element => ({
    id: element.id,
    label: element.label,
    complex: element.complex || (element.y < 45 ? 'NORTH' : 'SOUTH'),
    x: element.x,
    y: element.y,
    aircraftType: element.aircraftType || 'Airbus A320-200',
    airline: 'Испытательный авиапарк',
    status: 'IDLE'
  }));
}

export function getCustomAirportFacilities(elements: AirportElement[] = customAirportElements): Facility[] {
  const facElements = elements.filter(element =>
    element.kind === 'DUTY_STATION' || element.kind === 'HANGAR' || element.kind === 'PARKING' || element.kind === 'TERMINAL'
  );
  if (facElements.length > 0) {
    return facElements.map(element => ({
      id: element.id,
      name: element.label,
      code: element.code || (element.kind === 'DUTY_STATION' ? 'ПТО' : element.kind === 'HANGAR' ? 'АК' : element.kind === 'PARKING' ? 'Автопарк' : 'ТЕРМ'),
      complex: element.complex || (element.y < 45 ? 'NORTH' : 'SOUTH'),
      x: element.x,
      y: element.y,
      type: element.kind === 'HANGAR' ? 'HANGAR_BASE' : 'DUTY_STATION'
    }));
  }
  if (elements.length > 0) {
    const first = elements[0];
    return [{
      id: 'BASE_CUSTOM_MAIN',
      name: 'Главный пункт полигона',
      code: 'ПТО-ЦЕНТР',
      complex: 'NORTH',
      x: first.x,
      y: first.y,
      type: 'DUTY_STATION'
    }];
  }
  return REAL_SVO_FACILITIES;
}

export interface CustomRouteResult {
  points: { x: number; y: number }[];
  distance: number;
  waypoints: { x: number; y: number }[];
  distanceMeters: number;
}

export function customRoute(
  start: { x: number; y: number },
  target: { x: number; y: number },
  customElements?: AirportElement[],
  customConnections?: AirportConnection[]
): CustomRouteResult {
  const cElements = customElements || customAirportElements;
  const cConnections = customConnections || customAirportConnections;

  const res = computeCustomAirfieldRoute(start, target, cElements, cConnections);
  return {
    points: res.points,
    waypoints: res.waypoints,
    distance: res.distanceMeters,
    distanceMeters: res.distanceMeters
  };
}

export function getWeatherSpeeds() {
  return { ...weatherSpeeds };
}

export function applyWeatherOverrides(pedestrianKmH: number, vehicleKmH: number) {
  weatherSpeeds = {
    pedestrianKmH,
    vehicleKmH,
    tunnelVehicleKmH: vehicleKmH // tunnel shuttle shares the vehicle slowdown
  };
}

/**
 * Точное восстановление скоростей из снимка getWeatherSpeeds().
 * applyWeatherOverrides для этого не годится: он приравнивает скорость в
 * туннеле к скорости машин, и «возврат» к ясной погоде оставлял туннель на 20 км/ч вместо 40.
 */
export function restoreWeatherSpeeds(snapshot: ReturnType<typeof getWeatherSpeeds>) {
  weatherSpeeds = { ...snapshot };
}

export function resetWeatherOverrides() {
  weatherSpeeds = { ...WEATHER_DEFAULTS };
}


// ============================================================================
// OPTIMIZED ROUTING ENGINE
// ----------------------------------------------------------------------------
// The road graph is static and tiny (25 apron nodes + 4 duty stations, 33 edges),
// so instead of re-running Dijkstra (O(V^2) with a linear-scan priority queue)
// for EVERY worker->stand query, we precompute ALL-PAIRS shortest paths ONCE at
// module load using Dijkstra with a binary min-heap from each vertex.
// Then every ETA/distance/path lookup is O(1)/O(path length).
// ============================================================================

const NODE_COORD: Record<string, { x: number; y: number }> = {};
const GRAPH_VERTEX_IDS: string[] = [];
const GRAPH_INDEX: Record<string, number> = {};
const GRAPH_ADJ: { to: number; distance: number; isTunnel: boolean }[][] = [];
const TUNNEL_EDGE: Set<string> = new Set();
/** Ребро по паре вершин (в обе стороны): поиск по списку на сотне стоянок и сотнях рёбер был бы медленным */
const EDGE_BY_PAIR = new Map<string, (typeof SVO_EDGES)[number]>();
const pairKey = (a: string, b: string) => `${a}|${b}`;
SVO_EDGES.forEach(e => { EDGE_BY_PAIR.set(pairKey(e.from, e.to), e); EDGE_BY_PAIR.set(pairKey(e.to, e.from), e); });
const SVO_EDGE_KEYS = new Set(SVO_EDGES.map(e => (e.from < e.to ? `${e.from}|${e.to}` : `${e.to}|${e.from}`)));
/** Вершины, лежащие на дорогах (концы рёбер) */
const ROAD_NODE_IDS: string[] = [...new Set(SVO_EDGES.flatMap(e => [e.from, e.to]))];

// Coordinates for an id that may be a node or a facility
const coordFor = (id: string): { x: number; y: number } => {
  const node = SVO_NODES.find(n => n.id === id);
  if (node) return { x: node.x, y: node.y };
  const fac = SVO_FACILITIES.find(f => f.id === id);
  if (fac) return { x: fac.x, y: fac.y };
  return { x: SVO_NODES[0].x, y: SVO_NODES[0].y };
};

// Build the vertex set: nodes + facilities (+ any stray edge endpoints)
{
  const seen = new Set<string>();
  const pushVertex = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const c = coordFor(id);
    NODE_COORD[id] = { x: c.x, y: c.y };
    GRAPH_INDEX[id] = GRAPH_VERTEX_IDS.length;
    GRAPH_VERTEX_IDS.push(id);
  };
  SVO_NODES.forEach(n => pushVertex(n.id));
  SVO_FACILITIES.forEach(f => pushVertex(f.id));
  SVO_EDGES.forEach(e => {
    pushVertex(e.from);
    pushVertex(e.to);
  });
  GRAPH_VERTEX_IDS.forEach(() => GRAPH_ADJ.push([]));
  SVO_EDGES.forEach(e => {
    const u = GRAPH_INDEX[e.from];
    const v = GRAPH_INDEX[e.to];
    if (u === undefined || v === undefined) return;
    const isTunnel = e.type === 'TUNNEL';
    if (isTunnel) {
      TUNNEL_EDGE.add(`${u}|${v}`);
      TUNNEL_EDGE.add(`${v}|${u}`);
    }
    GRAPH_ADJ[u].push({ to: v, distance: e.distance, isTunnel });
    GRAPH_ADJ[v].push({ to: u, distance: e.distance, isTunnel });
  });
}

// Binary min-heap keyed by an external distance array (Dijkstra priority queue)
class MinHeap {
  private items: number[] = [];
  private key: (i: number) => number;
  constructor(key: (i: number) => number) { this.key = key; }
  get size(): number { return this.items.length; }
  push(v: number): void {
    const a = this.items;
    a.push(v);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.key(a[p]) <= this.key(a[i])) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop(): number | undefined {
    const a = this.items;
    if (a.length === 0) return undefined;
    const top = a[0];
    const last = a.pop()!;
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && this.key(a[l]) < this.key(a[m])) m = l;
        if (r < a.length && this.key(a[r]) < this.key(a[m])) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

const N = GRAPH_VERTEX_IDS.length;

// ALL_PAIRS_DIST[s][t]  = shortest distance from vertex s to vertex t
// ALL_PAIRS_NEXT[s][t]  = predecessor index of t on the shortest path from s
// ALL_PAIRS_TUN[s][t] = 1, если кратчайший путь s → t проходит тоннель (без обхода пути)
interface PathTables { dist: number[][]; next: number[][]; tun: Uint8Array[] }

/** Таблицы кратчайших путей без закрытых участков */
function computePathTables(closed: ReadonlySet<string>): PathTables {
  const tables: PathTables = { dist: new Array(N), next: new Array(N), tun: new Array(N) };
  for (let s = 0; s < N; s++) {
    const dist = new Array<number>(N).fill(Infinity);
    const next = new Array<number>(N).fill(-1);
    const tun = new Uint8Array(N);
    dist[s] = 0;
    const heap = new MinHeap(i => dist[i]);
    heap.push(s);
    while (heap.size > 0) {
      const u = heap.pop()!;
      const du = dist[u];
      for (const e of GRAPH_ADJ[u]) {
        if (closed.size > 0 && closed.has(svoEdgeKey(GRAPH_VERTEX_IDS[u], GRAPH_VERTEX_IDS[e.to]))) continue;
        const alt = du + e.distance;
        if (alt < dist[e.to]) {
          dist[e.to] = alt;
          next[e.to] = u;
          tun[e.to] = tun[u] | (e.isTunnel ? 1 : 0);
          heap.push(e.to);
        }
      }
    }
    tables.dist[s] = dist;
    tables.next[s] = next;
    tables.tun[s] = tun;
  }
  return tables;
}

let { dist: ALL_PAIRS_DIST, next: ALL_PAIRS_NEXT, tun: ALL_PAIRS_TUN } = computePathTables(new Set());

// ============================================================================
// ВРЕМЕННЫЕ ЗАКРЫТИЯ УЧАСТКОВ
// ----------------------------------------------------------------------------
// Таблицы считаются заново только при изменении закрытий. На сервере идут несколько
// смен со своими закрытиями, поэтому несколько последних наборов хранятся: смена
// ядра при каждом такте не пересчитывает таблицы.
// ============================================================================
const PATH_TABLES_KEEP = 4;
const pathTablesCache = new Map<string, PathTables>([['', { dist: ALL_PAIRS_DIST, next: ALL_PAIRS_NEXT, tun: ALL_PAIRS_TUN }]]);
let closedEdgesKey = '';
let closedEdges: ReadonlySet<string> = new Set();

/** Ключ участка: одинаковый в обе стороны */
export function svoEdgeKey(a: string, b: string): string { return a < b ? `${a}|${b}` : `${b}|${a}`; }

/** Какие участки Шереметьево сейчас закрыты: маршруты, время прибытия и привязка к дороге идут в обход */
export function setSvoClosedEdges(keys: Iterable<string>): void {
  const known = [...new Set(keys)].filter(k => SVO_EDGE_KEYS.has(k)).sort();
  const key = known.join(',');
  if (key === closedEdgesKey) return;
  closedEdgesKey = key;
  closedEdges = new Set(known);
  let tables = pathTablesCache.get(key);
  if (!tables) {
    tables = computePathTables(closedEdges);
    pathTablesCache.set(key, tables);
    for (const old of pathTablesCache.keys()) {
      if (pathTablesCache.size <= PATH_TABLES_KEEP) break;
      if (old !== '' && old !== key) pathTablesCache.delete(old);
    }
  }
  ALL_PAIRS_DIST = tables.dist;
  ALL_PAIRS_NEXT = tables.next;
  ALL_PAIRS_TUN = tables.tun;
  ATTACH_CACHE.clear();
}

// 1. Find the closest endpoint of a real road edge. Choosing arbitrary nearby
// facilities here can make a worker leave its current edge diagonally.
export function getClosestNodeId(pctX: number, pctY: number): string {
  let minDistanceSq = Infinity;
  let closestId = GRAPH_VERTEX_IDS[0] || SVO_NODES[0].id;

  for (const id of ROAD_NODE_IDS) {
    const coord = NODE_COORD[id];
    if (coord) {
      const dx = coord.x - pctX;
      const dy = coord.y - pctY;
      const distSq = dx * dx + dy * dy;
      if (distSq < minDistanceSq) {
        minDistanceSq = distSq;
        closestId = id;
      }
    }
  }
  return closestId;
}

// Resolve any id (node / facility / stand / unknown) to a graph vertex index
const resolveVertexIndex = (id: string): number => {
  const direct = GRAPH_INDEX[id];
  if (direct !== undefined) return direct;
  return GRAPH_INDEX[getClosestNodeId(coordFor(id).x, coordFor(id).y)];
};

// Расстояние и признак тоннеля — из таблиц, за O(1). Цепочка вершин пути нужна только
// тому, кому нужны путевые точки, и строится по первому обращению: расчёт готовности перрона
// и подбор бригады спрашивают расстояния тысячи раз и путей не просят.
export const routeBetween = (startNodeId: string, endId: string): { distanceMeters: number; hasTunnel: boolean; readonly nodePath: string[]; airsideMeters?: number } => {
  const phantom = PHANTOMS.get(endId);
  if (phantom) return routeToPhantom(startNodeId, endId, phantom);
  const s = resolveVertexIndex(startNodeId);
  const t = resolveVertexIndex(endId);
  const d = ALL_PAIRS_DIST[s][t];
  let cached: string[] | null = null;
  return {
    distanceMeters: Number.isFinite(d) ? d : Infinity,
    hasTunnel: Number.isFinite(d) && ALL_PAIRS_TUN[s][t] === 1,
    get nodePath(): string[] {
      if (!cached) {
        const path: string[] = [GRAPH_VERTEX_IDS[t]];
        let cur = t;
        while (cur !== s) {
          const pred = ALL_PAIRS_NEXT[s][cur];
          if (pred === -1) break;
          path.push(GRAPH_VERTEX_IDS[pred]);
          cur = pred;
        }
        cached = path.reverse();
      }
      return cached;
    }
  };
};

// ============================================================================
// МАРШРУТ ИЗ ПРОИЗВОЛЬНОЙ ТОЧКИ
// ----------------------------------------------------------------------------
// Сотрудник редко стоит ровно в узле: он едет по ребру, стоит у края дороги или
// поставлен на карту кликом. Прежде его «приклеивали» к ближайшему узлу —
// а ближайший узел мог быть на соседней дороге (автопарк сбоку, портал тоннеля
// за терминалом), и маршрут начинался прямой линией через перрон.
// Теперь точка проецируется на ближайшее РЕБРО, и маршрут выбирается из двух
// вариантов: доехать по этому ребру до одного его конца или до другого.
// ============================================================================

const M_PER_PCT_X = 40;
const M_PER_PCT_Y = 28;

interface GraphAttach {
  /** Точка на ребре, ближайшая к исходной */
  proj: { x: number; y: number };
  /** Насколько исходная точка в стороне от дороги, м */
  offMeters: number;
  /** Концы ребра и путь до них по ребру, м */
  ends: { id: string; meters: number }[];
  isTunnel: boolean;
}

// Рёбра в метрах и сетка по ним: на сотне стоянок и сотнях рёбер перебор всех рёбер
// при каждом запросе (а их тысячи на один расчёт готовности) занимал секунды.
interface EdgeGeo { edge: (typeof SVO_EDGES)[number]; ax: number; ay: number; bx: number; by: number; len2: number }
const EDGE_GEO: EdgeGeo[] = [];
const GRID_CELL_M = 150;
const EDGE_GRID = new Map<number, EdgeGeo[]>();
const cellKey = (cx: number, cy: number) => cx * 4096 + cy;
for (const e of SVO_EDGES) {
  const a = NODE_COORD[e.from];
  const b = NODE_COORD[e.to];
  if (!a || !b) continue;
  const g: EdgeGeo = { edge: e, ax: a.x * M_PER_PCT_X, ay: a.y * M_PER_PCT_Y, bx: b.x * M_PER_PCT_X, by: b.y * M_PER_PCT_Y, len2: 0 };
  g.len2 = (g.bx - g.ax) ** 2 + (g.by - g.ay) ** 2;
  EDGE_GEO.push(g);
  const x0 = Math.floor(Math.min(g.ax, g.bx) / GRID_CELL_M), x1 = Math.floor(Math.max(g.ax, g.bx) / GRID_CELL_M);
  const y0 = Math.floor(Math.min(g.ay, g.by) / GRID_CELL_M), y1 = Math.floor(Math.max(g.ay, g.by) / GRID_CELL_M);
  for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) {
    const k = cellKey(cx, cy);
    (EDGE_GRID.get(k) ?? EDGE_GRID.set(k, []).get(k)!).push(g);
  }
}
const ATTACH_CACHE = new Map<string, GraphAttach | null>();
const ATTACH_CACHE_MAX = 30000;

function attachToSvoGraph(p: { x: number; y: number }): GraphAttach | null {
  const ck = `${p.x.toFixed(3)}|${p.y.toFixed(3)}`;
  if (ATTACH_CACHE.has(ck)) return ATTACH_CACHE.get(ck)!;
  const px = p.x * M_PER_PCT_X, py = p.y * M_PER_PCT_Y;
  const cx0 = Math.floor(px / GRID_CELL_M), cy0 = Math.floor(py / GRID_CELL_M);
  let best: GraphAttach | null = null;
  const seen = new Set<EdgeGeo>();
  const visit = (g: EdgeGeo) => {
    if (seen.has(g)) return;
    seen.add(g);
    // На закрытый участок не выезжают; стоящий на нём выходит на ближайшую открытую дорогу
    if (closedEdges.size > 0 && closedEdges.has(svoEdgeKey(g.edge.from, g.edge.to))) return;
    // Проекция в метрах: у карты разный масштаб по осям
    const t = g.len2 > 0 ? Math.max(0, Math.min(1, ((px - g.ax) * (g.bx - g.ax) + (py - g.ay) * (g.by - g.ay)) / g.len2)) : 0;
    const off = Math.hypot(px - (g.ax + t * (g.bx - g.ax)), py - (g.ay + t * (g.by - g.ay)));
    if (best && off >= best.offMeters) return;
    const e = g.edge;
    const a = NODE_COORD[e.from];
    const b = NODE_COORD[e.to];
    best = {
      proj: { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) },
      offMeters: off,
      ends: [{ id: e.from, meters: e.distance * t }, { id: e.to, meters: e.distance * (1 - t) }],
      isTunnel: e.type === 'TUNNEL'
    };
  };
  // Кольца ячеек от точки наружу; остановка, когда ближайшее найденное ребро ближе любой следующей ячейки
  const maxRing = 60;
  for (let r = 0; r <= maxRing; r++) {
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const list = EDGE_GRID.get(cellKey(cx0 + dx, cy0 + dy));
        if (list) for (const g of list) visit(g);
      }
    }
    if (best && (best as GraphAttach).offMeters <= r * GRID_CELL_M) break;
  }
  if (ATTACH_CACHE.size >= ATTACH_CACHE_MAX) ATTACH_CACHE.clear();
  ATTACH_CACHE.set(ck, best);
  return best;
}

/**
 * Ближайшая точка дороги и расстояние до неё — для подсказки при перетаскивании
 * сотрудника: брошенный вне дорог по вызову сначала выйдет сюда. null — графа нет.
 */
export function nearestRoadPoint(p: { x: number; y: number }): { x: number; y: number; offMeters: number } | null {
  const att = attachToSvoGraph(p);
  return att ? { x: att.proj.x, y: att.proj.y, offMeters: att.offMeters } : null;
}

// ============================================================================
// ФАНТОМНЫЕ СТОЯНКИ: борт встал вне стоянки (services/offStand.ts)
// ----------------------------------------------------------------------------
// Виртуальная точка назначения: граф дорог и таблицы кратчайших путей не
// меняются. Путь до фантома — по таблице до одного из концов ближайшего участка
// служебной дороги, по участку до проекции точки и последний отрезок по лётному
// полю до борта. Последний отрезок — только на машине, со своей скоростью и
// ожиданием разрешения на выезд (регламент: taxiClearanceMin, runwayClearanceMin,
// airsideKmH). Две операции по таблице на сотрудника — так же быстро, как до стоянки.
// ============================================================================

interface Phantom { x: number; y: number; zone: OffStandZone; att: GraphAttach | null }
const PHANTOMS = new Map<string, Phantom>();

/** Поставить фантом: точка вызова, встроенная в аэродром без изменения графа */
export function registerPhantom(id: string, x: number, y: number, zone: OffStandZone): void {
  const att = attachToSvoGraph({ x, y });
  PHANTOMS.set(id, { x, y, zone, att });
  NODE_COORD[id] = { x, y };
  if (att) NODE_COORD[`${id}#road`] = att.proj;
}

export function unregisterPhantom(id: string): void {
  PHANTOMS.delete(id);
  delete NODE_COORD[id];
  delete NODE_COORD[`${id}#road`];
}

export const isPhantomStand = (id: string): boolean => PHANTOMS.has(id);

/**
 * Добавка ко времени езды до фантома: разрешение на выезд и последний отрезок по
 * лётному полю медленнее, чем по дороге (в общем расстоянии он посчитан по дороге)
 */
function phantomExtraMinutes(ph: Phantom, airsideMeters: number, roadKmH: number): number {
  const airsideKmH = Math.min(getRegulation().airsideKmH, roadKmH);
  const slower = airsideMeters / ((airsideKmH * 1000) / 60) - airsideMeters / ((roadKmH * 1000) / 60);
  return clearanceMinutes(ph.zone) + Math.max(0, slower);
}

function routeToPhantom(startNodeId: string, id: string, ph: Phantom) {
  const att = ph.att;
  if (!att) {
    const r = routeBetween(startNodeId, getClosestNodeId(ph.x, ph.y));
    return { distanceMeters: r.distanceMeters, hasTunnel: r.hasTunnel, airsideMeters: 0, get nodePath() { return [...r.nodePath, id]; } };
  }
  let best: { r: ReturnType<typeof routeBetween>; total: number } | null = null;
  for (const end of att.ends) {
    const r = routeBetween(startNodeId, end.id);
    const total = r.distanceMeters + end.meters;
    if (Number.isFinite(total) && (!best || total < best.total)) best = { r, total };
  }
  if (!best) return { distanceMeters: Infinity, hasTunnel: false, airsideMeters: 0, nodePath: [] as string[] };
  const chosen = best;
  return {
    distanceMeters: chosen.total + att.offMeters,
    hasTunnel: chosen.r.hasTunnel,
    airsideMeters: att.offMeters,
    get nodePath(): string[] { return [...chosen.r.nodePath, `${id}#road`, id]; }
  };
}

/** Участок дороги под точкой: от развилки до развилки, чтобы закрывать кусок дороги, а не один отрезок */
export interface SvoRoadSection { edges: string[]; points: { x: number; y: number }[]; nearStandLabel?: string; offMeters: number; isTunnel: boolean }

const SVO_DEGREE = new Map<string, number>();
const SVO_NEIGHBOURS = new Map<string, string[]>();
for (const e of SVO_EDGES) {
  SVO_DEGREE.set(e.from, (SVO_DEGREE.get(e.from) ?? 0) + 1);
  SVO_DEGREE.set(e.to, (SVO_DEGREE.get(e.to) ?? 0) + 1);
  (SVO_NEIGHBOURS.get(e.from) ?? SVO_NEIGHBOURS.set(e.from, []).get(e.from)!).push(e.to);
  (SVO_NEIGHBOURS.get(e.to) ?? SVO_NEIGHBOURS.set(e.to, []).get(e.to)!).push(e.from);
}
/** Съезд к стоянке закрывается как стоянка, а не как дорога */
const isSpur = (a: string, b: string) => a.startsWith('STAND_') || b.startsWith('STAND_');
/** Сквозной узел: две дороги, а съезды к стоянкам участок не обрывают */
const roadNeighbours = (id: string) => (SVO_NEIGHBOURS.get(id) ?? []).filter(n => !n.startsWith('STAND_'));

export function svoRoadSectionAt(p: { x: number; y: number }, maxOffMeters = 80): SvoRoadSection | null {
  const px = p.x * M_PER_PCT_X, py = p.y * M_PER_PCT_Y;
  let best: { g: EdgeGeo; off: number } | null = null;
  for (const g of EDGE_GEO) {
    if (isSpur(g.edge.from, g.edge.to)) continue;
    const t = g.len2 > 0 ? Math.max(0, Math.min(1, ((px - g.ax) * (g.bx - g.ax) + (py - g.ay) * (g.by - g.ay)) / g.len2)) : 0;
    const off = Math.hypot(px - (g.ax + t * (g.bx - g.ax)), py - (g.ay + t * (g.by - g.ay)));
    if (!best || off < best.off) best = { g, off };
  }
  if (!best || best.off > maxOffMeters) return null;
  const edges = new Set([svoEdgeKey(best.g.edge.from, best.g.edge.to)]);
  const chain = [best.g.edge.from, best.g.edge.to];
  // В обе стороны до развилки или тупика
  const grow = (from: string, prev: string, push: (id: string) => void) => {
    let cur = from, last = prev;
    for (;;) {
      const next = roadNeighbours(cur).filter(n => n !== last);
      if (roadNeighbours(cur).length !== 2 || next.length !== 1 || edges.has(svoEdgeKey(cur, next[0]))) return;
      edges.add(svoEdgeKey(cur, next[0]));
      push(next[0]);
      last = cur;
      cur = next[0];
    }
  };
  grow(best.g.edge.to, best.g.edge.from, id => chain.push(id));
  grow(best.g.edge.from, best.g.edge.to, id => chain.unshift(id));
  const points = chain.map(id => NODE_COORD[id]).filter(Boolean);
  // Подпись — по ближайшей стоянке: у служебных дорог на схеме нет своих имён
  const mid = points[Math.floor(points.length / 2)] ?? p;
  let nearStandLabel: string | undefined;
  let nearest = Infinity;
  for (const st of SVO_STANDS) {
    const d = Math.hypot((st.x - mid.x) * M_PER_PCT_X, (st.y - mid.y) * M_PER_PCT_Y);
    if (d < nearest) { nearest = d; nearStandLabel = st.label; }
  }
  const isTunnel = chain.slice(1).some((id, i) => EDGE_BY_PAIR.get(pairKey(chain[i], id))?.type === 'TUNNEL');
  return { edges: [...edges], points, nearStandLabel, offMeters: best.off, isTunnel };
}

export interface PointRoute {
  nodePath: string[];
  /** С учётом пути по текущему ребру и выхода на дорогу */
  distanceMeters: number;
  hasTunnel: boolean;
  /** Путевые точки: исходная точка, выход на дорогу, узлы графа */
  waypoints: { x: number; y: number }[];
  /** До фантома (борт вне стоянки): последний отрезок по лётному полю, м */
  airsideMeters?: number;
}

/** Кратчайший маршрут из произвольной точки до вершины графа — строго по дорогам */
export function routeFromPoint(p: { x: number; y: number }, targetId: string): PointRoute {
  const att = attachToSvoGraph(p);
  if (!att) {
    const r = routeBetween(getClosestNodeId(p.x, p.y), targetId);
    return { distanceMeters: r.distanceMeters, hasTunnel: r.hasTunnel, nodePath: r.nodePath, waypoints: getWaypointsForNodePath(p, r.nodePath) };
  }
  let best: { r: ReturnType<typeof routeBetween>; total: number; via: number } | null = null;
  for (const end of att.ends) {
    const r = routeBetween(end.id, targetId);
    const total = end.meters + r.distanceMeters;
    if (Number.isFinite(total) && (!best || total < best.total)) best = { r, total, via: end.meters };
  }
  if (!best) {
    const r = routeBetween(att.ends[0].id, targetId);
    return { distanceMeters: r.distanceMeters, hasTunnel: r.hasTunnel, nodePath: r.nodePath, waypoints: getWaypointsForNodePath(p, r.nodePath) };
  }
  const chosen = best;
  let pointsCache: { x: number; y: number }[] | null = null;
  return {
    distanceMeters: chosen.total + att.offMeters,
    hasTunnel: chosen.r.hasTunnel || (att.isTunnel && chosen.via > 1),
    airsideMeters: chosen.r.airsideMeters,
    get nodePath(): string[] { return chosen.r.nodePath; },
    // Путевые точки строятся по первому обращению (см. routeBetween)
    get waypoints(): { x: number; y: number }[] {
      if (!pointsCache) {
        const lead: { x: number; y: number }[] = [p];
        if (att.offMeters > 1) lead.push(att.proj);
        const points = [...lead];
        for (const id of chosen.r.nodePath) {
          const c = NODE_COORD[id];
          if (!c) continue;
          const last = points[points.length - 1];
          if (Math.hypot(c.x - last.x, c.y - last.y) > 0.01) points.push({ x: c.x, y: c.y });
        }
        if (points.length === 1) points.push({ x: p.x + 0.001, y: p.y + 0.001 });
        pointsCache = points;
      }
      return pointsCache;
    }
  };
}

/** Путевые точки маршрута из точки до вершины графа (для возврата, обхода, шаттлов) */
export function svoWaypointsFrom(p: { x: number; y: number }, targetId: string): { x: number; y: number }[] {
  return routeFromPoint(p, targetId).waypoints;
}

/** Склеить путевые точки двух ног маршрута без повторов на стыке */
function joinWaypoints(a: { x: number; y: number }[], b: { x: number; y: number }[]) {
  const out = [...a];
  for (const q of b) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(q.x - last.x, q.y - last.y) > 0.01) out.push(q);
  }
  return out;
}

// Real-world length (meters) of a single road graph edge between two node ids.
export function edgeDistanceMeters(nodeIdA: string, nodeIdB: string): number {
  if (nodeIdA === nodeIdB) return 0;
  const edge = EDGE_BY_PAIR.get(pairKey(nodeIdA, nodeIdB));
  if (edge) return edge.distance;
  const a = NODE_COORD[nodeIdA] || { x: 0, y: 0 };
  const b = NODE_COORD[nodeIdB] || { x: 0, y: 0 };
  return Math.hypot(b.x - a.x, b.y - a.y) * 25;
}

// 2. Shortest Path Finder (O(1) lookup + path reconstruction from precomputed tables)
export function findDijkstraShortestPath(startNodeId: string, endNodeId: string): string[] {
  if (startNodeId === endNodeId) return [startNodeId, endNodeId];
  return routeBetween(startNodeId, endNodeId).nodePath;
}

// 3. Convert Node Path to Percentage Waypoints (O(path) with precomputed coords)
export function getWaypointsForNodePath(startPoint: { x: number; y: number }, nodePath: string[]): { x: number; y: number }[] {
  const points: { x: number; y: number }[] = [startPoint];

  for (const nodeId of nodePath) {
    const coord = NODE_COORD[nodeId];
    if (coord) points.push({ x: coord.x, y: coord.y });
  }

  // GUARANTEE AT LEAST 2 POINTS SO ANIMATION LOOP NEVER SKIPS!
  if (points.length === 1) {
    points.push({ x: points[0].x + 0.001, y: points[0].y + 0.001 });
  }

  return points;
}

// 4. Calculate ETA for Single Worker to Target Stand
// Dynamic interpolation (moving-target routing): the worker's CURRENT live
// position is used (not the base/node where they started). For a worker mid-
// path the remaining fraction of the current graph edge is counted in real
// meters, then the precomputed all-pairs shortest path from that edge's far
// node to the target stand is added — so no static-node overestimate when
// someone is already 70% across a long edge.
/** Скорость в м/мин и штраф на старт для ноги маршрута */
function legMinutes(distanceMeters: number, isVehicle: boolean, hasTunnel: boolean): number {
  const ws = getWeatherSpeeds();
  const kmh = isVehicle ? (hasTunnel ? ws.tunnelVehicleKmH : ws.vehicleKmH) : ws.pedestrianKmH;
  return distanceMeters / ((kmh * 1000) / 60) + (isVehicle ? (hasTunnel ? 1.5 : 0.5) : 0);
}

/**
 * Путь сотрудника к стоянке с заездом в вершину графа (склад ЗИП): своим
 * способом передвижения, плюс время получения детали на складе.
 * null — маршрута нет.
 */
/** Своя схема активна: склад и шаттлы ходят по её дорогам, а не по графу Шереметьево */
let customRouting = false;
export function setCustomRouting(on: boolean): void { customRouting = on; }
const customElementOf = (id: string) => (customRouting ? customAirportElements.find(e => e.id === id) : undefined);

/** Участок по дорогам своей схемы; null — проезда нет */
function customLeg(from: { x: number; y: number }, to: { x: number; y: number }) {
  const r = computeCustomAirfieldRoute(from, to, customAirportElements, customAirportConnections);
  return r.reachable && Number.isFinite(r.distanceMeters) ? r : null;
}

function customViaEta(worker: Worker, via: { x: number; y: number }, stand: Stand, pickupMinutes: number, parkingId?: string): TaskCrewMember | null {
  const here = { x: worker.x, y: worker.y };
  const park = parkingId ? customElementOf(parkingId) : undefined;
  const toPark = park ? customLeg(here, park) : null;
  if (park && !toPark) return null;
  const toVia = customLeg(park ?? here, via);
  const toStand = customLeg(via, stand);
  if (!toVia || !toStand) return null;
  const driving = !!park || worker.vehicle === 'APRON_VEHICLE';
  const walkMpm = (getWeatherSpeeds().pedestrianKmH * walkFactorOf(worker) * 1000) / 60;
  const eta = (toPark ? toPark.distanceMeters / walkMpm + getRegulation().vehicleBoardingMin : 0)
    + legMinutes(toVia.distanceMeters, driving, false) + pickupMinutes + legMinutes(toStand.distanceMeters, driving, false);
  return {
    workerId: worker.id,
    workerName: worker.name,
    categoryCode: worker.categoryCode,
    startLocationText: `База (${worker.baseId})`,
    distanceMeters: Math.round((toPark?.distanceMeters ?? 0) + toVia.distanceMeters + toStand.distanceMeters),
    vehicle: driving ? 'APRON_VEHICLE' : worker.vehicle,
    vehicleLabel: driving ? 'На машине через склад ЗИП' : 'Пешком через склад ЗИП',
    ...(park ? { viaParkingId: park.id } : {}),
    etaMinutes: Math.max(0.2, Math.round(eta * 10) / 10),
    waypoints: joinWaypoints(joinWaypoints(toPark?.waypoints ?? [here], toVia.waypoints), toStand.waypoints)
  };
}

export function calculateWorkerViaPointEta(worker: Worker, viaId: string, stand: Stand, pickupMinutes: number, parkingId?: string): TaskCrewMember | null {
  const customVia = customElementOf(viaId);
  if (customVia) return customViaEta(worker, customVia, stand, pickupMinutes, parkingId);
  if (GRAPH_INDEX[viaId] === undefined) return null;
  // Машина из пула: до автопарка своим ходом, посадка, дальше за рулём — на склад и к борту
  if (parkingId && GRAPH_INDEX[parkingId] !== undefined) {
    const toPark = routeFromPoint({ x: worker.x, y: worker.y }, parkingId);
    const toStore = routeBetween(parkingId, viaId);
    const toStand = routeBetween(viaId, stand.id);
    if (!Number.isFinite(toPark.distanceMeters) || !Number.isFinite(toStore.distanceMeters) || !Number.isFinite(toStand.distanceMeters)) return null;
    const walked = worker.ownVehicleParked
      ? legMinutes(toPark.distanceMeters, true, toPark.hasTunnel)
      : toPark.distanceMeters / ((getWeatherSpeeds().pedestrianKmH * walkFactorOf(worker) * 1000) / 60);
    const eta = walked + getRegulation().vehicleBoardingMin
      + legMinutes(toStore.distanceMeters, true, toStore.hasTunnel)
      + pickupMinutes
      + legMinutes(toStand.distanceMeters, true, toStand.hasTunnel);
    const base = SVO_FACILITIES.find(f => f.id === worker.baseId);
    return {
      workerId: worker.id,
      workerName: worker.name,
      categoryCode: worker.categoryCode,
      startLocationText: base ? base.code : `База (${worker.baseId})`,
      distanceMeters: Math.round(toPark.distanceMeters + toStore.distanceMeters + toStand.distanceMeters),
      vehicle: 'APRON_VEHICLE',
      vehicleLabel: 'На машине через склад ЗИП',
      viaParkingId: parkingId,
      etaMinutes: Math.max(0.2, Math.round(eta * 10) / 10),
      waypoints: joinWaypoints(joinWaypoints(toPark.waypoints, getWaypointsForNodePath(NODE_COORD[parkingId], toStore.nodePath).slice(1)), getWaypointsForNodePath(NODE_COORD[viaId], toStand.nodePath).slice(1))
    };
  }
  const leg1 = routeFromPoint({ x: worker.x, y: worker.y }, viaId);
  const leg2 = routeBetween(viaId, stand.id);
  if (!Number.isFinite(leg1.distanceMeters) || !Number.isFinite(leg2.distanceMeters)) return null;
  const isVehicle = worker.vehicle === 'APRON_VEHICLE';
  const eta = legMinutes(leg1.distanceMeters, isVehicle, leg1.hasTunnel)
    + pickupMinutes
    + legMinutes(leg2.distanceMeters, isVehicle, leg2.hasTunnel);
  const baseObj = SVO_FACILITIES.find(f => f.id === worker.baseId);
  return {
    workerId: worker.id,
    workerName: worker.name,
    categoryCode: worker.categoryCode,
    startLocationText: baseObj ? baseObj.code : `База (${worker.baseId})`,
    distanceMeters: Math.round(leg1.distanceMeters + leg2.distanceMeters),
    vehicle: worker.vehicle,
    vehicleLabel: isVehicle ? 'Спецавтомобиль через склад ЗИП' : 'Пешком через склад ЗИП',
    etaMinutes: Math.max(0.2, Math.round(eta * 10) / 10),
    waypoints: joinWaypoints(leg1.waypoints, getWaypointsForNodePath(NODE_COORD[viaId], leg2.nodePath).slice(1))
  };
}

/**
 * Доставка машиной из точки на карте: через вершину viaId (если задана) до
 * вершины toId. Возвращает минуты езды (без погрузки), длину и путевые точки.
 */
export function calculateDriveVia(from: { x: number; y: number }, viaId: string | null, toId: string): { minutes: number; distanceMeters: number; waypoints: { x: number; y: number }[] } | null {
  const customTo = customElementOf(toId);
  if (customTo) {
    const via = viaId ? customElementOf(viaId) : undefined;
    const first = customLeg(from, via ?? customTo);
    const second = via ? customLeg(via, customTo) : null;
    if (!first || (via && !second)) return null;
    return {
      minutes: legMinutes(first.distanceMeters, true, false) + (second ? legMinutes(second.distanceMeters, true, false) : 0),
      distanceMeters: Math.round(first.distanceMeters + (second?.distanceMeters ?? 0)),
      waypoints: second ? joinWaypoints(first.waypoints, second.waypoints) : first.waypoints
    };
  }
  const first = routeFromPoint(from, viaId || toId);
  const second = viaId ? routeBetween(viaId, toId) : null;
  if (!Number.isFinite(first.distanceMeters) || (second && !Number.isFinite(second.distanceMeters))) return null;
  const minutes = legMinutes(first.distanceMeters, true, first.hasTunnel) + (second ? legMinutes(second.distanceMeters, true, second.hasTunnel) : 0);
  return {
    minutes,
    distanceMeters: Math.round(first.distanceMeters + (second ? second.distanceMeters : 0)),
    waypoints: second ? joinWaypoints(first.waypoints, getWaypointsForNodePath(NODE_COORD[viaId!], second.nodePath).slice(1)) : first.waypoints
  };
}

/** Координаты вершины графа (узла перрона или объекта) */
export function vertexCoord(id: string): { x: number; y: number } | null {
  const custom = customElementOf(id);
  if (custom) return { x: custom.x, y: custom.y };
  return NODE_COORD[id] ? { ...NODE_COORD[id] } : null;
}

export function calculateWorkerToStandEta(
  worker: Worker,
  stand: Stand,
  customElements?: AirportElement[],
  customConnections?: AirportConnection[],
  requiredVehicle?: VehicleKind
): TaskCrewMember {
  const isVehicle = worker.vehicle === 'APRON_VEHICLE';
  const weatherSpeeds = getWeatherSpeeds();

  // Custom airport mode routing via dedicated custom engine
  if ((customElements && customElements.length > 0) || (customConnections && customConnections.length > 0)) {
    return calculateModularWorkerEta(worker, stand, customElements || [], customConnections || [], requiredVehicle);
  }

  const here = { x: worker.x, y: worker.y };
  const direct = routeFromPoint(here, stand.id);
  const { distanceMeters, hasTunnel } = direct;
  // Борт вне стоянки: последний отрезок — только на машине, по разрешению и медленнее
  const phantom = PHANTOMS.get(stand.id);
  const airside = (meters: number | undefined) => (phantom ? phantomExtraMinutes(phantom, meters ?? 0, weatherSpeeds.vehicleKmH) : 0);

  const walkKmH = weatherSpeeds.pedestrianKmH * walkFactorOf(worker);
  const speedKmH = isVehicle ? (hasTunnel ? weatherSpeeds.tunnelVehicleKmH : weatherSpeeds.vehicleKmH) : walkKmH;
  const speedMetersPerMin = (speedKmH * 1000) / 60;

  const penaltyMinutes = isVehicle ? (hasTunnel ? 1.5 : 0.5) : 0;
  const travelMinutes = distanceMeters / speedMetersPerMin;
  // Пешком на лётное поле не пускают: до фантома — только через автопарк или с машиной сопровождения
  const etaMinutes = phantom && !isVehicle
    ? Infinity
    : Math.max(0.2, Math.round((travelMinutes + penaltyMinutes + airside(direct.airsideMeters)) * 10) / 10);

  const baseObj = SVO_FACILITIES.find(f => f.id === worker.baseId);

  // Пеший сотрудник: сравниваем «пешком напрямую» и «пешком до автопарка →
  // посадка → на машине до стоянки», берем быстрейший вариант.
  // Нужна спецтехника — через автопарк едут все, кроме того, у кого она уже
  // на руках: владелец служебной машины доезжает до автопарка на ней и
  // пересаживается (машина ждёт его там).
  const hasRequired = !!requiredVehicle && !!worker.borrowedVehicleFrom && worker.borrowedVehicleKind === requiredVehicle;
  if (!isVehicle || (requiredVehicle && !hasRequired)) {
    let best: { eta: number; dist: number; waypoints: () => { x: number; y: number }[]; label: string; parkingId: string } | null = null;
    const walkMpm = (walkKmH * 1000) / 60;
    for (const p of getParkingsWithVehicles(requiredVehicle)) {
      if (GRAPH_INDEX[p.id] === undefined) continue;
      const leg1 = routeFromPoint(here, p.id);
      const leg2 = routeBetween(p.id, stand.id);
      if (!Number.isFinite(leg1.distanceMeters) || !Number.isFinite(leg2.distanceMeters)) continue;
      const driveKmH = leg2.hasTunnel ? weatherSpeeds.tunnelVehicleKmH : weatherSpeeds.vehicleKmH;
      const eta = (isVehicle ? legMinutes(leg1.distanceMeters, true, leg1.hasTunnel) : leg1.distanceMeters / walkMpm)
        + getRegulation().vehicleBoardingMin
        + leg2.distanceMeters / ((driveKmH * 1000) / 60)
        + (leg2.hasTunnel ? 1.5 : 0.5)
        + airside(leg2.airsideMeters);
      if (!best || eta < best.eta) {
        best = {
          eta,
          dist: leg1.distanceMeters + leg2.distanceMeters,
          waypoints: () => joinWaypoints(leg1.waypoints, getWaypointsForNodePath(NODE_COORD[p.id], leg2.nodePath).slice(1)),
          label: p.label,
          parkingId: p.id
        };
      }
    }
    const viaEta = best ? Math.max(0.2, Math.round(best.eta * 10) / 10) : Infinity;
    if (best && (requiredVehicle || phantom || viaEta < etaMinutes)) {
      const vKindLabel = requiredVehicle && VEHICLE_KIND_LABELS[requiredVehicle] ? ` (${VEHICLE_KIND_LABELS[requiredVehicle]})` : '';
      const waypointsFn = best.waypoints;
      return {
        workerId: worker.id,
        workerName: worker.name,
        categoryCode: worker.categoryCode,
        startLocationText: baseObj ? baseObj.code : `База (${worker.baseId})`,
        distanceMeters: Math.round(best.dist),
        vehicle: worker.vehicle,
        vehicleLabel: `На машине через ${best.label}${vKindLabel}${phantom && clearanceMinutes(phantom.zone) > 0 ? ' · выезд по разрешению' : ''}`,
        viaParkingId: best.parkingId,
        borrowedVehicleKind: requiredVehicle,
        etaMinutes: viaEta,
        // Путевые точки — по первому обращению: расчёт готовности перрона их не читает
        get waypoints() { return waypointsFn(); }
      };
    }
    // Свободных машин нет: пешего к борту на лётном поле вывозит машина сопровождения
    // аэродромной службы — подача, дальше тот же путь, что у машины
    if (phantom && !isVehicle && !best && Number.isFinite(distanceMeters)) {
      const driveKmH = hasTunnel ? weatherSpeeds.tunnelVehicleKmH : weatherSpeeds.vehicleKmH;
      const eta = getRegulation().escortWaitMin + distanceMeters / ((driveKmH * 1000) / 60) + (hasTunnel ? 1.5 : 0.5) + airside(direct.airsideMeters);
      return {
        workerId: worker.id,
        workerName: worker.name,
        categoryCode: worker.categoryCode,
        startLocationText: baseObj ? baseObj.code : `База (${worker.baseId})`,
        distanceMeters: Math.round(distanceMeters),
        vehicle: worker.vehicle,
        vehicleLabel: `Машина сопровождения${clearanceMinutes(phantom.zone) > 0 ? ' · выезд по разрешению' : ''}`,
        etaMinutes: Math.max(0.2, Math.round(eta * 10) / 10),
        get waypoints() { return direct.waypoints; }
      };
    }
  }

  return {
    workerId: worker.id,
    workerName: worker.name,
    categoryCode: worker.categoryCode,
    startLocationText: baseObj ? baseObj.code : `База (${worker.baseId})`,
    distanceMeters: Math.round(distanceMeters),
    vehicle: worker.vehicle,
    vehicleLabel: isVehicle ? `${hasTunnel ? 'Шаттл тоннеля' : 'Спецавтомобиль'}${phantom && clearanceMinutes(phantom.zone) > 0 ? ' · выезд по разрешению' : ''}` : 'Пешком',
    etaMinutes,
    get waypoints() { return Number.isFinite(etaMinutes) ? direct.waypoints : []; }
  };
}

// 5. Find Nearest Free Worker of Specific Category
export function findNearestFreeWorkerOfCategory(
  catCode: CategoryCode,
  targetStand: Stand,
  allWorkers: Worker[],
  alreadySelectedWorkerIds: Set<string>
): TaskCrewMember | null {
  const eligibleWorkers = allWorkers.filter(w => {
    if (alreadySelectedWorkerIds.has(w.id)) return false;
    if (w.status !== 'FREE_STATIONARY' && w.status !== 'FREE_PATROLLING') return false;

    // Cat A can be done by B1, B2, or A; plus type rating and validity of the mark
    return canServe(w, catCode, targetStand.aircraftType);
  });

  if (eligibleWorkers.length === 0) return null;

  let bestMember: TaskCrewMember | null = null;
  let minCost = Infinity;

  const isTargetNorth = targetStand.y < 45;

  for (const worker of eligibleWorkers) {
    const memberCandidate = calculateWorkerToStandEta(worker, targetStand);
    const isExact = worker.categoryCode === catCode;
    const isWorkerNorth = worker.y < 45;
    const isSameComplex = isTargetNorth === isWorkerNorth;
    
    // Cost calculation: ETA + non-exact penalty (5 min) + massive cross-complex penalty (+100 min)
    // This strictly prevents workers from crossing between North and South unless no workers exist in the sector!
    const cost = memberCandidate.etaMinutes + (isExact ? 0 : 5.0) + (isSameComplex ? 0 : 100.0);

    if (cost < minCost) {
      minCost = cost;
      bestMember = memberCandidate;
    }
  }

  return bestMember;
}

// 5.1. Strict nearest free worker of an EXACT category (ranked by ETA time in minutes)
export function findNearestFreeWorkerOfExactCategory(
  catCode: CategoryCode,
  targetStand: Stand,
  allWorkers: Worker[],
  alreadySelectedWorkerIds: Set<string>
): TaskCrewMember | null {
  let bestMember: TaskCrewMember | null = null;
  let minCost = Infinity;

  const isTargetNorth = targetStand.y < 45;

  for (const worker of allWorkers) {
    if (alreadySelectedWorkerIds.has(worker.id)) continue;
    if (worker.categoryCode !== catCode) continue;
    if (worker.status !== 'FREE_STATIONARY' && worker.status !== 'FREE_PATROLLING') continue;
    const isWorkerNorth = worker.y < 45;
    const isSameComplex = isTargetNorth === isWorkerNorth;
    const memberCandidate = calculateWorkerToStandEta(worker, targetStand);
    const cost = memberCandidate.etaMinutes + (isSameComplex ? 0 : 100.0);
    if (cost < minCost) {
      minCost = cost;
      bestMember = memberCandidate;
    }
  }

  return bestMember;
}

// 6. Calculate Maximum Crew ETA
export function calculateCrewMaxEta(crew: TaskCrewMember[], slaLimitMinutes: number = 15.0) {
  if (crew.length === 0) return { maxEtaMinutes: 0, withinSla: true };
  const maxEtaMinutes = Math.max(...crew.map(c => c.etaMinutes));
  return {
    maxEtaMinutes,
    withinSla: maxEtaMinutes <= slaLimitMinutes
  };
}

// 6.1. Candidate list for a category (for "system vs intuitive" comparison & workload display)
export interface DispatchCandidate {
  workerId: string;
  workerName: string;
  categoryCode: CategoryCode;
  status: WorkerStatus;
  etaMinutes: number;
  vehicleLabel: string;
  startLocationText: string;
  isAvailable: boolean;
  load: number;
}

export function getCategoryCandidates(
  catCode: CategoryCode,
  targetStand: Stand,
  allWorkers: Worker[],
  busyIds?: Set<string>,
  loadMap?: Record<string, number>
): DispatchCandidate[] {
  const matches = (w: Worker) => canServe(w, catCode, targetStand.aircraftType);

  const candidates: DispatchCandidate[] = allWorkers
    .filter(matches)
    .map(w => {
      const isAvailable = !busyIds?.has(w.id);
      const member = isAvailable ? calculateWorkerToStandEta(w, targetStand) : null;
      return {
        workerId: w.id,
        workerName: w.name,
        categoryCode: w.categoryCode,
        status: w.status,
        etaMinutes: member ? member.etaMinutes : 0,
        vehicleLabel: member ? member.vehicleLabel : w.vehicle === 'APRON_VEHICLE' ? 'Спецавтомобиль' : 'Пешком',
        startLocationText: member ? member.startLocationText : (SVO_FACILITIES.find(f => f.id === w.baseId)?.code ?? customAirportElements.find(e => e.id === w.baseId)?.label ?? `База (${w.baseId})`),
        isAvailable,
        load: loadMap?.[w.id] || 0
      };
    });

  // Available candidates first, sorted by ETA; busy ones after
  return candidates.sort((a, b) => {
    if (a.isAvailable !== b.isAvailable) return a.isAvailable ? -1 : 1;
    if (a.isAvailable) return a.etaMinutes - b.etaMinutes;
    return a.workerId.localeCompare(b.workerId);
  });
}

// 6.2. "Intuitive" dispatcher pick: nearest by straight-line distance (paper data),
// ignoring the real road network. Used to prove the system beats the naive choice.
export function findNaiveNearestWorkerOfCategory(
  catCode: CategoryCode,
  targetStand: Stand,
  allWorkers: Worker[],
  busyIds?: Set<string>,
  etaFn: (w: Worker, s: Stand) => TaskCrewMember = calculateWorkerToStandEta
): TaskCrewMember | null {
  // Диспетчер ищет специалиста нужной категории; B1 на слот Cat A — только
  // если свободных Cat A нет (то же правило квалификации, что и у системы).
  const isFreeW = (w: Worker) => !busyIds?.has(w.id) && (w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING');
  const hasExact = allWorkers.some(w => w.categoryCode === catCode && isFreeW(w));
  const matches = (w: Worker) =>
    w.categoryCode === catCode || (catCode === 'A' && w.categoryCode === 'B1' && !hasExact);

  let bestMember: TaskCrewMember | null = null;
  let bestStraightDist = Infinity;

  for (const worker of allWorkers) {
    if (!matches(worker)) continue;
    if (busyIds?.has(worker.id)) continue;
    if (worker.status !== 'FREE_STATIONARY' && worker.status !== 'FREE_PATROLLING') continue;

    const dx = worker.x - targetStand.x;
    const dy = worker.y - targetStand.y;
    const straightDist = Math.hypot(dx, dy);

    if (straightDist < bestStraightDist) {
      // Кто вообще не доберётся (пешком на рулёжку к борту вне стоянки), не в счёт
      const member = etaFn(worker, targetStand);
      if (!Number.isFinite(member.etaMinutes)) continue;
      bestStraightDist = straightDist;
      bestMember = member;
    }
  }

  return bestMember;
}

/**
 * Обход сектора: следующая точка — одна из ближайших к тому месту, где сотрудник
 * сейчас стоит, маршрут — строго по дорогам от его текущего ребра. Сотрудник,
 * оказавшийся после вызова в чужом секторе, возвращается к своему по графу
 * (через тоннель), а не по прямой.
 */
export function getSvoPatrolWaypoints(start: { x: number; y: number }, baseId: string) {
  const att = attachToSvoGraph(start);
  const fromNodeId = att
    ? [...att.ends].sort((a, b) => a.meters - b.meters)[0].id
    : getClosestNodeId(start.x, start.y);
  const targetId = pickNearbyPatrolTargetId(baseId, fromNodeId);
  return routeFromPoint(start, targetId).waypoints;
}

// ВПП лежат между комплексами: север — комплекс B/C и ангары, юг — D/E/F
const NORTH_BASE_IDS = new Set(['PTO_1', 'PARKING_1', 'AK_4', 'AK_1']);
const SOUTH_BASE_IDS = new Set(['PTO_2', 'PARKING_2']);

/**
 * Точки обхода: редкие стоянки своей половины перрона, не ближе PATROL_SPACING_M друг к другу.
 * Если брать все, «одна из трёх ближайших» — это соседние стоянки в двух шагах, и обход превращается
 * в топтание на месте; с редкими точками он идёт петлёй вдоль ряда.
 */
const PATROL_SPACING_M = 220;
function patrolPoints(north: boolean): string[] {
  const chosen: { id: string; x: number; y: number }[] = [];
  const stands = SVO_NODES.filter(n => n.type === 'STAND' && (n.y < SVO_RUNWAY_MID_Y) === north);
  for (const n of stands) {
    if (chosen.every(c => Math.hypot((c.x - n.x) * 40, (c.y - n.y) * 28) >= PATROL_SPACING_M)) chosen.push(n);
  }
  return chosen.map(c => c.id);
}
const NORTH_PATROL_TARGETS = patrolPoints(true);
const SOUTH_PATROL_TARGETS = patrolPoints(false);
/** Точки обхода севера и юга (для проверок) */
export const SVO_PATROL_TARGETS = { NORTH: NORTH_PATROL_TARGETS, SOUTH: SOUTH_PATROL_TARGETS };

/** Сколько ближайших точек обхода рассматривается как следующая */
const PATROL_NEIGHBOURS = 3;

/**
 * Следующая точка обхода — одна из ближайших к текущей, а не любая в секторе.
 * Раньше цель выбиралась случайно по всему сектору: сотрудник то и дело
 * пересекал перрон из конца в конец, и обход выглядел хаотичной беготнёй.
 */
export function pickNearbyPatrolTargetId(baseId: string, fromNodeId: string, rand: () => number = Math.random): string {
  const pool = NORTH_BASE_IDS.has(baseId) ? NORTH_PATROL_TARGETS : SOUTH_BASE_IDS.has(baseId) ? SOUTH_PATROL_TARGETS : null;
  const from = NODE_COORD[fromNodeId];
  if (!pool || !from) return pickPatrolTargetId(baseId);
  const near = pool
    .filter(id => id !== fromNodeId && NODE_COORD[id])
    .map(id => ({ id, d: Math.hypot((NODE_COORD[id].x - from.x) * 40, (NODE_COORD[id].y - from.y) * 28) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, PATROL_NEIGHBOURS);
  if (near.length === 0) return pickPatrolTargetId(baseId);
  return near[Math.floor(rand() * near.length)].id;
}

export function pickPatrolTargetId(baseId: string, customStandsList?: Stand[]): string {
  if (NORTH_BASE_IDS.has(baseId)) {
    return NORTH_PATROL_TARGETS[Math.floor(Math.random() * NORTH_PATROL_TARGETS.length)];
  }
  if (SOUTH_BASE_IDS.has(baseId)) {
    return SOUTH_PATROL_TARGETS[Math.floor(Math.random() * SOUTH_PATROL_TARGETS.length)];
  }
  if (customAirportElements.length > 0) {
    const baseElem = customAirportElements.find(e => e.id === baseId);
    const stands = customAirportElements.filter(e => e.kind === 'STAND' || e.kind === 'WAYPOINT');
    if (baseElem && stands.length > 0) {
      // Strictly within 20% distance of the base (prevents cross-terminal/tunnel patrol)
      const nearby = stands
        .map(s => ({ s, dist: Math.hypot(s.x - baseElem.x, s.y - baseElem.y) }))
        .filter(x => x.dist > 2 && x.dist <= 20)
        .sort((a, b) => a.dist - b.dist);
      if (nearby.length > 0) {
        return nearby[Math.floor(Math.random() * Math.min(3, nearby.length))].s.id;
      }
    }
    if (stands.length > 0) return stands[0].id;
  }
  return 'STAND_B12';
}

// 7. Generate Shift Personnel with Custom Counts & Vivid Apron Patrol
export function generateShiftWorkersWithCustomCounts(
  b1Count: number = 22,
  b2Count: number = 12,
  catACount: number = 6,
  vehiclesCount: number = 20,
  customBases?: Facility[],
  customStands?: Stand[]
): Worker[] {
  const workers: Worker[] = [];
  let nameIdx = 0;

  const isCustomMode = (customBases && customBases.length > 0) || customAirportElements.length > 0;
  const bases: Facility[] = (customBases && customBases.length > 0)
    ? customBases
    : (isCustomMode ? getCustomAirportFacilities(customAirportElements) : REAL_SVO_FACILITIES);

  const activeStandsList = (customStands && customStands.length > 0)
    ? customStands
    : (isCustomMode ? getCustomAirportStands(customAirportElements) : SVO_STANDS);

  const safeBases = bases.length > 0 ? bases : [{
    id: 'BASE_DEFAULT',
    name: 'Главная база',
    code: 'ПТО',
    complex: 'NORTH' as const,
    x: 50,
    y: 50,
    type: 'DUTY_STATION' as const
  }];

  const total = b1Count + b2Count + catACount;
  const stationCount = Math.ceil(total / 2);
  const stationVehicles = Math.ceil(vehiclesCount / 2);
  let stationIdx = 0;
  let patrolIdx = 0;
  let vehicleAllocated = 0;
  const ptoBases = safeBases.filter(b => b.type === 'DUTY_STATION');
  const parkBases = safeBases.filter(b => b.type === 'PARKING');
  const hangarBases = safeBases.filter(b => b.type === 'HANGAR' || b.type === 'HANGAR_BASE');

  const getBaseForRole = (catCode: CategoryCode, roleIdx: number): Facility => {
    if (catCode === 'A' && parkBases.length > 0) {
      return parkBases[roleIdx % parkBases.length];
    }
    if ((catCode === 'B1' || catCode === 'B2') && hangarBases.length > 0 && roleIdx % 3 === 2) {
      return hangarBases[roleIdx % hangarBases.length];
    }
    if (ptoBases.length > 0) {
      return ptoBases[roleIdx % ptoBases.length];
    }
    return safeBases[roleIdx % safeBases.length];
  };

  for (let g = 0; g < total; g++) {
    const isPatrolling = g % 2 === 1;
    const cat: Category = g < b1Count ? 'ENGINES_AIRFRAME' : g < b1Count + b2Count ? 'AVIONICS' : 'GENERAL_MECHANIC';
    const code: CategoryCode = cat === 'ENGINES_AIRFRAME' ? 'B1' : cat === 'AVIONICS' ? 'B2' : 'A';

    const rr = isPatrolling ? patrolIdx++ : stationIdx++;
    const baseObj = getBaseForRole(code, rr);

    const hasVehicle = isPatrolling
      ? vehicleAllocated >= stationVehicles && vehicleAllocated < vehiclesCount
      : vehicleAllocated < stationVehicles;
    if (hasVehicle) vehicleAllocated++;

    const startX = baseObj.x;
    const startY = baseObj.y;

    let waypoints: { x: number; y: number }[] | undefined = undefined;

    if (isPatrolling) {
      if (isCustomMode) {
        const targetStand = activeStandsList.length > 0
          ? activeStandsList[Math.floor(Math.random() * activeStandsList.length)]
          : { x: (startX + 20) % 90 + 5, y: (startY + 20) % 90 + 5 };
        const route = customRoute({ x: startX, y: startY }, { x: targetStand.x, y: targetStand.y });
        waypoints = route.points;
      } else {
        waypoints = getSvoPatrolWaypoints({ x: startX, y: startY }, baseObj.id);
      }
    }

    const patrolStart = isPatrolling && waypoints && waypoints.length > 0 ? waypoints[0] : undefined;

    workers.push({
      id: `WRK-${String(workers.length + 1).padStart(3, '0')}`,
      name: TECHNICIAN_NAMES[nameIdx % TECHNICIAN_NAMES.length] + (nameIdx >= TECHNICIAN_NAMES.length ? ` ${Math.floor(nameIdx / TECHNICIAN_NAMES.length) + 1}` : ''),
      category: cat,
      categoryCode: code,
      status: isPatrolling ? 'FREE_PATROLLING' : 'FREE_STATIONARY',
      baseId: baseObj.id,
      isPatrolPreference: isPatrolling,
      x: patrolStart?.x ?? startX,
      y: patrolStart?.y ?? startY,
      vehicle: hasVehicle ? 'APRON_VEHICLE' : 'PEDESTRIAN',
      pathWaypoints: waypoints,
      currentSegmentIndex: isPatrolling ? 0 : undefined
    });
    nameIdx++;
  }

  return workers;
}
