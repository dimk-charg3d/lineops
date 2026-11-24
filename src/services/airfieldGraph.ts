/**
 * ============================================================================
 * ДИНАМИЧЕСКИЙ ДОРОЖНЫЙ ГРАФ ПОЛЬЗОВАТЕЛЬСКОГО ПОЛИГОНА (CUSTOM AIRFIELD GRAPH)
 * ----------------------------------------------------------------------------
 * Модуль отвечает за генерацию топологии дорог и маршрутизацию на
 * произвольных аэродромах, созданных пользователем в интерактивном
 * конструкторе (LocationBuilderWorkspace).
 * 
 * Особенности:
 * - Извлечение стоянок (STAND) и оперативных баз (DUTY_STATION, HANGAR, PARKING).
 * - Построение связного графа из пользовательских дорог (ROAD, TAXIWAY, SERVICE).
 * - Метрическое масштабирование: канвас 100% x 100% сопоставляется с 4000м x 2800м.
 * - Поиск пути Дейкстры по явно нарисованным дорожным соединениям.
 * ============================================================================
 */

import { canServe } from '../core/qualification';
import { getParkingsWithVehicles } from './vehiclePool';
import { getRegulation, walkFactorOf } from './regulation';
import type { VehicleKind } from '../types';
import { VEHICLE_KIND_LABELS } from '../constants/faultCatalog';
import { Stand, Facility, Worker, TaskCrewMember, AirportElement, AirportConnection, CategoryCode } from '../types/index';
import { SVO_FACILITIES, REAL_SVO_FACILITIES } from '../constants/index';
import { getWeatherSpeeds } from './dijkstra';

/** Результат вычисления маршрута по пользовательскому полигону */
export interface RouteResult {
  /** Промежуточные точки отрезков */
  points: { x: number; y: number }[];
  /** Полный список путевых точек траектории движения */
  waypoints: { x: number; y: number }[];
  /** Длина маршрута в метрах */
  distanceMeters: number;
  /** Достижима ли целевая стоянка по нарисованным дорогам */
  reachable: boolean;
  /** Время проезда по сегментам с учётом их скоростей (км/ч), мин */
  durationMinutes?: number;
}

/** Расчет метрического расстояния между точками (масштаб: 100% = 4000x2800 м) */
export const distBetweenMeters = (p1: { x: number; y: number }, p2: { x: number; y: number }) =>
  Math.hypot((p2.x - p1.x) * 40, (p2.y - p1.y) * 28);

/**
 * Извлекает стоянки воздушных судов из массива элементов полигона
 */
export function extractCustomStands(elements: AirportElement[]): Stand[] {

  return elements
    .filter(e => e.kind === 'STAND')
    .map(e => ({
      id: e.id,
      label: e.label || e.id.replace('CUST-ST-', ''),
      complex: e.complex || (e.y < 45 ? 'NORTH' : 'SOUTH'),
      x: e.x,
      y: e.y,
      aircraftType: e.aircraftType || 'Airbus A320-200',
      airline: 'Испытательный авиапарк',
      status: 'IDLE'
    }));
}

/**
 * Extracts facility bases (PTO, Hangar, Parking) from custom elements.
 * Passenger terminals are excluded so personnel only spawn at operational bases.
 */
export function extractCustomFacilities(elements: AirportElement[]): Facility[] {
  const facs = elements.filter(e =>
    e.kind === 'DUTY_STATION' || e.kind === 'HANGAR' || e.kind === 'PARKING'
  );

  if (facs.length > 0) {
    return facs.map(e => ({
      id: e.id,
      name: e.label,
      code: e.code || e.label || (e.kind === 'DUTY_STATION' ? 'ПТО' : e.kind === 'HANGAR' ? 'АК' : 'Автопарк'),
      complex: e.complex || (e.y < 45 ? 'NORTH' : 'SOUTH'),
      x: e.x,
      y: e.y,
      // Автопарк — это пул спецтранспорта, а не пункт ПТО: от типа зависит,
      // получит ли полигон общий пул машин (см. shiftSpawner и vehiclePool).
      type: e.kind === 'HANGAR' ? 'HANGAR_BASE' : e.kind === 'PARKING' ? 'PARKING' : 'DUTY_STATION'
    }));
  }

  const stands = elements.filter(e => e.kind === 'STAND');
  if (stands.length > 0) {
    return [{
      id: 'BASE_CUSTOM_AUTO',
      name: 'Дежурный пункт перрона',
      code: 'ПТО',
      complex: 'NORTH',
      x: stands[0].x,
      y: stands[0].y,
      type: 'DUTY_STATION'
    }];
  }

  if (elements.length > 0) {
    const first = elements[0];
    return [{
      id: 'BASE_CUSTOM_MAIN',
      name: 'Главный пункт полигона',
      code: 'ПТО-1',
      complex: 'NORTH',
      x: first.x,
      y: first.y,
      type: 'DUTY_STATION'
    }];
  }

  return REAL_SVO_FACILITIES;
}

interface Point2D {
  x: number;
  y: number;
  id?: string;
}

// Compute projection of point P onto segment AB (returns closest point on segment and distance)
function projectPointOnSegment(p: Point2D, a: Point2D, b: Point2D): { point: Point2D; distMeters: number; t: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;

  if (lenSq < 1e-6) {
    return { point: { x: a.x, y: a.y }, distMeters: distBetweenMeters(p, a), t: 0 };
  }

  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));

  const proj = { x: a.x + t * dx, y: a.y + t * dy };
  return { point: proj, distMeters: distBetweenMeters(p, proj), t };
}

// Compute line segment intersection between AB and CD
function getSegmentIntersection(a: Point2D, b: Point2D, c: Point2D, d: Point2D): Point2D | null {
  const denom = (d.y - c.y) * (b.x - a.x) - (d.x - c.x) * (b.y - a.y);
  if (Math.abs(denom) < 1e-6) return null; // parallel

  const ua = ((d.x - c.x) * (a.y - c.y) - (d.y - c.y) * (a.x - c.x)) / denom;
  const ub = ((b.x - a.x) * (a.y - c.y) - (b.y - a.y) * (a.x - c.x)) / denom;

  if (ua >= 0.02 && ua <= 0.98 && ub >= 0.02 && ub <= 0.98) {
    return {
      x: a.x + ua * (b.x - a.x),
      y: a.y + ua * (b.y - a.y)
    };
  }
  return null;
}

/**
 * Builds a 100% interconnected, topologically accurate road graph.
 * Segments are split at intersections, vertices are merged at junctions,
 * and all facilities are linked to the closest road segments.
 */
function buildCompleteAirfieldGraph(elements: AirportElement[], connections: AirportConnection[]) {
  // 1. Collect all raw road segments
  const rawSegments: { p1: Point2D; p2: Point2D; spdKmh?: number; roadType?: string }[] = [];

  connections.forEach(conn => {
    // Перекрытая дорога в граф не попадает — маршруты идут в объезд
    if (conn.closed) return;
    const spdKmh = conn.spdKmh;
    const roadType = conn.roadType;
    const routePts: Point2D[] = conn.points && conn.points.length >= 2
      ? conn.points
      : (conn.from && conn.to
          ? (() => {
              const from = elements.find(e => e.id === conn.from);
              const to = elements.find(e => e.id === conn.to);
              return from && to ? [{ x: from.x, y: from.y }, { x: to.x, y: to.y }] : [];
            })()
          : []);

    for (let i = 0; i < routePts.length - 1; i++) {
      const a = routePts[i];
      const b = routePts[i + 1];
      if (Math.hypot(b.x - a.x, b.y - a.y) > 0.01) {
        rawSegments.push({ p1: { x: a.x, y: a.y }, p2: { x: b.x, y: b.y }, spdKmh, roadType });
      }
    }
  });

  // 2. Split crossing segments at intersections
  const segments: { p1: Point2D; p2: Point2D; spdKmh?: number; roadType?: string }[] = [...rawSegments];
  let changed = true;
  let iterations = 0;
  while (changed && iterations < 20) {
    changed = false;
    iterations++;
    for (let i = 0; i < segments.length; i++) {
      for (let j = i + 1; j < segments.length; j++) {
        const inter = getSegmentIntersection(segments[i].p1, segments[i].p2, segments[j].p1, segments[j].p2);
        if (inter) {
          const s1 = segments[i];
          const s2 = segments[j];
          segments.splice(j, 1);
          segments.splice(i, 1);

          segments.push({ p1: s1.p1, p2: inter, spdKmh: s1.spdKmh, roadType: s1.roadType });
          segments.push({ p1: inter, p2: s1.p2, spdKmh: s1.spdKmh, roadType: s1.roadType });
          segments.push({ p1: s2.p1, p2: inter, spdKmh: s2.spdKmh, roadType: s2.roadType });
          segments.push({ p1: inter, p2: s2.p2, spdKmh: s2.spdKmh, roadType: s2.roadType });

          changed = true;
          break;
        }
      }
      if (changed) break;
    }
  }

  // 3. Build unique vertex list (with 0.02% tolerance ~ 0.5-0.8m)
  const vertices: Point2D[] = [];
  const findOrAddVertex = (pt: Point2D, tol = 0.02): number => {
    for (let i = 0; i < vertices.length; i++) {
      if (Math.hypot(vertices[i].x - pt.x, vertices[i].y - pt.y) <= tol) {
        if (pt.id && !vertices[i].id) vertices[i].id = pt.id;
        return i;
      }
    }
    const idx = vertices.length;
    vertices.push({ x: pt.x, y: pt.y, id: pt.id });
    return idx;
  };

  // Add all element positions into vertex list
  const elemVertexMap = new Map<string, number>();
  elements.forEach(e => {
    const idx = findOrAddVertex({ x: e.x, y: e.y, id: e.id });
    elemVertexMap.set(e.id, idx);
  });

  const edges: { u: number; v: number; dist: number; spdKmh?: number; roadType?: string }[] = [];
  const edgeSet = new Set<string>();
  const addEdge = (u: number, v: number, spdKmh?: number, roadType?: string) => {
    if (u === v) return;
    const key = u < v ? `${u}_${v}` : `${v}_${u}`;
    if (!edgeSet.has(key)) {
      edgeSet.add(key);
      const d = Math.max(1, distBetweenMeters(vertices[u], vertices[v]));
      edges.push({ u, v, dist: d, spdKmh, roadType });
    }
  };

  segments.forEach(seg => {
    const u = findOrAddVertex(seg.p1);
    const v = findOrAddVertex(seg.p2);
    addEdge(u, v, seg.spdKmh, seg.roadType);
  });

  // Build adjacency list
  const adj: { to: number; dist: number; spdKmh?: number; roadType?: string }[][] = Array.from({ length: vertices.length }, () => []);
  edges.forEach(e => {
    adj[e.u].push({ to: e.v, dist: e.dist, spdKmh: e.spdKmh, roadType: e.roadType });
    adj[e.v].push({ to: e.u, dist: e.dist, spdKmh: e.spdKmh, roadType: e.roadType });
  });

  return { vertices, edges, adj };
}

type Graph = ReturnType<typeof buildCompleteAirfieldGraph>;

// Attach a moving endpoint to an existing road segment without inventing a
// shortcut. The returned point is always on an explicitly drawn segment.
function attachPointToGraph(point: Point2D, graph: Graph): number {
  let nearestVertex = -1;
  let nearestVertexDistance = Infinity;
  graph.vertices.forEach((vertex, index) => {
    if (graph.adj[index].length === 0) return;
    const distance = distBetweenMeters(point, vertex);
    if (distance < nearestVertexDistance) {
      nearestVertexDistance = distance;
      nearestVertex = index;
    }
  });

  if (nearestVertex >= 0 && nearestVertexDistance <= 0.5) return nearestVertex;

  let bestProjection: { edge: { u: number; v: number; dist: number; spdKmh?: number; roadType?: string }; point: Point2D; distance: number } | null = null;
  for (const edge of graph.edges) {
    const projection = projectPointOnSegment(point, graph.vertices[edge.u], graph.vertices[edge.v]);
    if (!bestProjection || projection.distMeters < bestProjection.distance) {
      bestProjection = { edge, point: projection.point, distance: projection.distMeters };
    }
  }

  // Never attach a facility to an unrelated road across the polygon.
  if (!bestProjection || bestProjection.distance > 350) return -1;

  const pointIndex = graph.vertices.length;
  graph.vertices.push(bestProjection.point);
  graph.adj.push([]);
  // Список соседей вершины общий с кэшированным графом — правим его копию
  const addAttachedEdge = (to: number) => {
    const distance = distBetweenMeters(bestProjection!.point, graph.vertices[to]);
    const spd = bestProjection!.edge.spdKmh;
    const rt = bestProjection!.edge.roadType;
    graph.adj[pointIndex].push({ to, dist: distance, spdKmh: spd, roadType: rt });
    graph.adj[to] = [...graph.adj[to], { to: pointIndex, dist: distance, spdKmh: spd, roadType: rt }];
  };
  addAttachedEdge(bestProjection.edge.u);
  addAttachedEdge(bestProjection.edge.v);
  return pointIndex;
}

/** Соединяет подряд идущие точки, лежащие на ребре (вершины и присоединённые точки) */
function linkPointsOnEdge(graph: Graph, edge: { u: number; v: number; dist: number; spdKmh?: number; roadType?: string }): void {
  const a = graph.vertices[edge.u];
  const b = graph.vertices[edge.v];
  const pointsOnEdge = graph.vertices
    .map((point, index) => ({ index, projection: projectPointOnSegment(point, a, b) }))
    .filter(item => item.projection.distMeters <= 0.5)
    .sort((left, right) => left.projection.t - right.projection.t);

  for (let i = 0; i < pointsOnEdge.length - 1; i++) {
    const from = pointsOnEdge[i].index;
    const to = pointsOnEdge[i + 1].index;
    if (from === to) continue;
    const distance = distBetweenMeters(graph.vertices[from], graph.vertices[to]);
    if (!graph.adj[from].some(item => item.to === to)) {
      graph.adj[from] = [...graph.adj[from], { to, dist: distance, spdKmh: edge.spdKmh, roadType: edge.roadType }];
    }
    if (!graph.adj[to].some(item => item.to === from)) {
      graph.adj[to] = [...graph.adj[to], { to: from, dist: distance, spdKmh: edge.spdKmh, roadType: edge.roadType }];
    }
  }
}

function connectPointsAlongOriginalEdges(graph: Graph, onlyNewFrom = 0): void {
  for (const edge of graph.edges) {
    // Для запроса важны только ребра, на которых лежит присоединённая точка
    if (onlyNewFrom > 0) {
      const a = graph.vertices[edge.u];
      const b = graph.vertices[edge.v];
      let touched = false;
      for (let i = onlyNewFrom; i < graph.vertices.length && !touched; i++) {
        touched = projectPointOnSegment(graph.vertices[i], a, b).distMeters <= 0.5;
      }
      if (!touched) continue;
    }
    linkPointsOnEdge(graph, edge);
  }
}

// ---------------------------------------------------------------------------
// Кэш графа и маршрутов
// ---------------------------------------------------------------------------
// Граф перрона строится из схемы и не меняется между запросами: пересечения,
// вершины и связи считаются один раз на схему (по ссылке на массив связей и
// массива объектов). Схема в редакторе и в ядре заменяется целиком, а не
// правится на месте, поэтому новая схема даёт новый граф. Для большого
// аэропорта (сотни стоянок) это разница между секундами и долями миллисекунды
// на маршрут. Готовые маршруты тоже кэшируются: неподвижные сотрудники и
// стоянки повторяются из расчёта в расчёт.

interface GraphCacheEntry { elements: AirportElement[]; graph: Graph; routes: Map<string, RouteResult> }
const graphCache = new WeakMap<AirportConnection[], GraphCacheEntry>();
const ROUTE_CACHE_MAX = 8000;

const effectiveConnCache = new WeakMap<AirportConnection[], Map<string, AirportConnection[]>>();

function getEffectiveConnections(connections: AirportConnection[], isVeh: boolean, allowRunway = false): AirportConnection[] {
  if (allowRunway) return connections;

  let map = effectiveConnCache.get(connections);
  if (!map) {
    map = new Map();
    effectiveConnCache.set(connections, map);
  }
  const key = isVeh ? 'V' : 'P';
  let filtered = map.get(key);
  if (filtered) return filtered;

  const hasTypedAirfield = connections.some(c => c.roadType === 'service' || c.roadType === 'taxi' || c.roadType === 'pedestrian');
  if (!hasTypedAirfield) {
    filtered = connections.filter(c => !c.closed && c.roadType !== 'runway');
  } else {
    filtered = connections.filter(c => {
      if (c.closed) return false;
      const rt = c.roadType;
      // Перронные зоны воздушных судов (ВПП и рулёжки) закрыты для штатного движения агентов
      if (rt === 'runway' || rt === 'taxi') return false;
      // Пешеходные дорожки закрыты для автотранспорта
      if (isVeh && rt === 'pedestrian') return false;
      return true;
    });
  }
  map.set(key, filtered);
  return filtered;
}

let lastGraphCache: { key: string; entry: GraphCacheEntry } | null = null;

function cachedGraph(elements: AirportElement[], connections: AirportConnection[]): GraphCacheEntry {
  const hit = graphCache.get(connections);
  if (hit && hit.elements === elements) return hit;
  const key = `${elements.length}_${connections.length}_${connections[0]?.id || ''}_${connections[connections.length - 1]?.id || ''}`;
  if (lastGraphCache && lastGraphCache.key === key && lastGraphCache.entry.elements === elements) {
    graphCache.set(connections, lastGraphCache.entry);
    return lastGraphCache.entry;
  }
  const graph = buildCompleteAirfieldGraph(elements, connections);
  connectPointsAlongOriginalEdges(graph);
  const entry: GraphCacheEntry = { elements, graph, routes: new Map() };
  graphCache.set(connections, entry);
  lastGraphCache = { key, entry };
  return entry;
}

/** Двоичная куча «вершина — расстояние/время» для Дейкстры */
class MinHeap {
  private items: { v: number; d: number }[] = [];
  get size() { return this.items.length; }
  push(v: number, d: number) {
    const a = this.items;
    a.push({ v, d });
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].d <= a[i].d) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop(): { v: number; d: number } {
    const a = this.items;
    const top = a[0];
    const last = a.pop()!;
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1; const r = l + 1;
        let m = i;
        if (l < a.length && a[l].d < a[m].d) m = l;
        if (r < a.length && a[r].d < a[m].d) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

/**
 * Dijkstra shortest path routing strictly over the Airfield Graph
 */
export function computeCustomAirfieldRoute(
  start: { x: number; y: number },
  target: { x: number; y: number },
  elements: AirportElement[],
  connections: AirportConnection[],
  options?: { isVehicle?: boolean; pedestrian?: boolean; allowRunway?: boolean }
): RouteResult {
  const directDist = distBetweenMeters(start, target);

  if (elements.length === 0 && connections.length === 0) {
    const pts = [start, target];
    return { points: pts, waypoints: pts, distanceMeters: Math.max(10, directDist), reachable: false };
  }

  const isVeh = options?.isVehicle !== false && !options?.pedestrian;
  // Наземному транспорту и пешеходам запрещён выезд/выход на ВПП и рулёжки без спецдопуска
  let effectiveConns = getEffectiveConnections(connections, isVeh, options?.allowRunway ?? false);

  let entry = cachedGraph(elements, effectiveConns);
  let base = entry.graph;

  if (base.edges.length === 0) {
    return { points: [], waypoints: [], distanceMeters: Infinity, reachable: false };
  }

  const routeKey = `${start.x.toFixed(3)},${start.y.toFixed(3)}>${target.x.toFixed(3)},${target.y.toFixed(3)}:${isVeh ? "V" : "P"}${options?.allowRunway ? ":RW" : ""}`;
  const cached = entry.routes.get(routeKey);
  if (cached) return { ...cached, points: cached.points.slice(), waypoints: cached.waypoints.slice() };
  const remember = (res: RouteResult): RouteResult => {
    if (entry.routes.size >= ROUTE_CACHE_MAX) entry.routes.clear();
    entry.routes.set(routeKey, res);
    return { ...res, points: res.points.slice(), waypoints: res.waypoints.slice() };
  };

  // Запрос работает с лёгкой копией: общие списки соседей не меняются
  let graph: Graph = { vertices: base.vertices.slice(), edges: base.edges, adj: base.adj.slice() };
  let { vertices, adj } = graph;
  let baseVertexCount = vertices.length;

  let startNode = attachPointToGraph(start, graph);
  let targetNode = attachPointToGraph(target, graph);

  // Если целевая точка недостижима на изолированной сети, выполняем безопасный фоллбэк с допуском
  if ((startNode < 0 || targetNode < 0) && !options?.allowRunway) {
    effectiveConns = getEffectiveConnections(connections, isVeh, true);
    entry = cachedGraph(elements, effectiveConns);
    base = entry.graph;
    graph = { vertices: base.vertices.slice(), edges: base.edges, adj: base.adj.slice() };
    vertices = graph.vertices;
    adj = graph.adj;
    baseVertexCount = vertices.length;
    startNode = attachPointToGraph(start, graph);
    targetNode = attachPointToGraph(target, graph);
  }

  if (startNode < 0 || targetNode < 0) {
    return remember({ points: [], waypoints: [], distanceMeters: Infinity, reachable: false });
  }
  if (vertices.length > baseVertexCount) connectPointsAlongOriginalEdges(graph, baseVertexCount);

  // Dijkstra Shortest Time Path Search (минимизация времени движения с учётом скоростных знаков)
  const ws = getWeatherSpeeds();
  const maxSpd = isVeh ? ws.vehicleKmH : ws.pedestrianKmH;

  const distTimeSec = new Array(vertices.length).fill(Infinity);
  const prev = new Array(vertices.length).fill(-1);
  const heap = new MinHeap();

  distTimeSec[startNode] = 0;
  heap.push(startNode, 0);

  while (heap.size > 0) {
    const { v: u, d } = heap.pop();
    if (d > distTimeSec[u]) continue;
    if (u === targetNode) break;
    for (const edge of adj[u]) {
      const edgeSpd = edge.spdKmh && edge.spdKmh > 0 ? edge.spdKmh : maxSpd;
      const speedKmH = Math.min(maxSpd, edgeSpd);
      const edgeCostSec = (edge.dist / ((Math.max(1, speedKmH) * 1000) / 3600));
      const alt = d + edgeCostSec;
      if (alt < distTimeSec[edge.to]) {
        distTimeSec[edge.to] = alt;
        prev[edge.to] = u;
        heap.push(edge.to, alt);
      }
    }
  }

  // Если путь не найден при строгой фильтрации, повторяем с допуском полос
  if (distTimeSec[targetNode] === Infinity && !options?.allowRunway) {
    return computeCustomAirfieldRoute(start, target, elements, connections, { ...options, allowRunway: true });
  }

  // Reconstruct graph path
  const graphPath: Point2D[] = [];
  if (distTimeSec[targetNode] < Infinity) {
    let curr = targetNode;
    while (curr !== -1) {
      graphPath.unshift({ x: vertices[curr].x, y: vertices[curr].y });
      if (curr === startNode) break;
      curr = prev[curr];
    }
  }

  if (graphPath.length === 0) {
    return remember({ points: [], waypoints: [], distanceMeters: Infinity, reachable: false });
  }

  // The endpoints are projected onto the road graph, so every segment after
  // the initial short approach follows a user-drawn connection.
  const fullPath: { x: number; y: number }[] = [];
  graphPath.forEach(pt => {
    const last = fullPath[fullPath.length - 1];
    if (!last || Math.hypot(last.x - pt.x, last.y - pt.y) > 0.15) {
      fullPath.push({ x: pt.x, y: pt.y });
    }
  });

  // Доводим маршрут точно до точки старта и стоянки (если расстояние в пределах 60м)
  if (fullPath.length > 0) {
    if (distBetweenMeters(start, fullPath[0]) <= 60 && Math.hypot(start.x - fullPath[0].x, start.y - fullPath[0].y) > 0.2) {
      fullPath.unshift({ x: start.x, y: start.y });
    }
    const last = fullPath[fullPath.length - 1];
    if (distBetweenMeters(last, target) <= 60 && Math.hypot(last.x - target.x, last.y - target.y) > 0.2) {
      fullPath.push({ x: target.x, y: target.y });
    }
  }

  // Guarantee at least 2 distinct points for linear interpolation
  if (fullPath.length === 1) {
    return remember({ points: fullPath, waypoints: fullPath, distanceMeters: 0, reachable: true });
  }

  // Calculate real distance and duration along the road graph with speed limits
  let totalDistanceMeters = 0;
  let totalDurationMin = 0;
  for (let i = 0; i < fullPath.length - 1; i++) {
    const d = distBetweenMeters(fullPath[i], fullPath[i + 1]);
    totalDistanceMeters += d;
    // Определение скоростного режима участка (5-300 км/ч)
    const midX = (fullPath[i].x + fullPath[i + 1].x) / 2;
    const midY = (fullPath[i].y + fullPath[i + 1].y) / 2;
    let segSpd: number | undefined;
    for (const c of effectiveConns) {
      if (!c.points || c.points.length < 2) continue;
      for (let j = 0; j < c.points.length - 1; j++) {
        const pr = projectPointOnSegment({ x: midX, y: midY }, c.points[j], c.points[j + 1]);
        if (pr.distMeters < 5) {
          segSpd = c.spdKmh;
          break;
        }
      }
      if (segSpd !== undefined) break;
    }
    // Регламент скоростей спецтранспорта (п. 4.1 ТЗ ИТ-2026):
    // 5 км/ч — подъезд к ВС и маневрирование в зоне обслуживания (в радиусе 25м от стоянки);
    // 8 / 10 / 20 км/ч — по сегментам дорожного графа
    const isNearStand = distBetweenMeters(fullPath[i + 1], target) <= 25 || (i === fullPath.length - 2);
    let speedKmH: number;
    if (isVeh) {
      if (isNearStand) {
        speedKmH = 5;
      } else if (segSpd !== undefined) {
        speedKmH = segSpd;
      } else {
        speedKmH = ws.vehicleKmH;
      }
    } else {
      speedKmH = Math.min(ws.pedestrianKmH, segSpd ?? ws.pedestrianKmH);
    }
    totalDurationMin += d / ((Math.max(1, speedKmH) * 1000) / 60);
  }

  return remember({
    points: fullPath,
    waypoints: fullPath,
    distanceMeters: Math.max(10, totalDistanceMeters),
    durationMinutes: Math.max(0.1, Number(totalDurationMin.toFixed(2))),
    reachable: true
  });
}

/**
 * Calculates modular ETA for any worker moving to any target stand
 */
export function calculateModularWorkerEta(
  worker: Worker,
  stand: Stand,
  elements: AirportElement[],
  connections: AirportConnection[],
  requiredVehicle?: VehicleKind
): TaskCrewMember {
  const ws = getWeatherSpeeds();
  const isVehicle = worker.vehicle === 'APRON_VEHICLE';
  const walkKmH = ws.pedestrianKmH * walkFactorOf(worker);
  const speedKmH = isVehicle ? ws.vehicleKmH : walkKmH;
  const speedMetersPerMin = (speedKmH * 1000) / 60;

  const route = computeCustomAirfieldRoute({ x: worker.x, y: worker.y }, { x: stand.x, y: stand.y }, elements, connections, { isVehicle });
  const travelMin = route.durationMinutes ?? (route.distanceMeters / speedMetersPerMin);
  const penaltyMin = 0;
  const etaMinutes = Math.max(0.2, Number((travelMin + penaltyMin).toFixed(1)));

  const facs = extractCustomFacilities(elements);
  const facObj = facs.find(f => f.id === worker.baseId);
  const startLoc = facObj ? facObj.code : (worker.dutyStandId ? `Стоянка ${worker.dutyStandId}` : (worker.baseId || 'Полигон'));

  // Пеший сотрудник: вариант «до автопарка пешком → на машине до стоянки».
  // Нужна спецтехника — через автопарк едут все, у кого её ещё нет на руках
  const hasRequired = !!requiredVehicle && !!worker.borrowedVehicleFrom && worker.borrowedVehicleKind === requiredVehicle;
  if (!isVehicle || (requiredVehicle && !hasRequired)) {
    const walkMpm = (walkKmH * 1000) / 60;
    const driveMpm = (ws.vehicleKmH * 1000) / 60;
    let best: { eta: number; dist: number; waypoints: { x: number; y: number }[]; label: string; id: string } | null = null;
    for (const p of getParkingsWithVehicles(requiredVehicle)) {
      const leg1 = computeCustomAirfieldRoute({ x: worker.x, y: worker.y }, { x: p.x, y: p.y }, elements, connections, { isVehicle: false });
      const leg2 = computeCustomAirfieldRoute({ x: p.x, y: p.y }, { x: stand.x, y: stand.y }, elements, connections, { isVehicle: true });
      if (!leg1.reachable || !leg2.reachable) continue;
      if (!Number.isFinite(leg1.distanceMeters) || !Number.isFinite(leg2.distanceMeters)) continue;
      const leg1Min = leg1.durationMinutes ?? (leg1.distanceMeters / (isVehicle ? driveMpm : walkMpm));
      const leg2Min = leg2.durationMinutes ?? (leg2.distanceMeters / driveMpm);
      const eta = leg1Min + getRegulation().vehicleBoardingMin + leg2Min;
      if (!best || eta < best.eta) {
        best = { eta, dist: leg1.distanceMeters + leg2.distanceMeters, waypoints: [...leg1.waypoints, ...leg2.waypoints.slice(1)], label: p.label, id: p.id };
      }
    }
    const viaEta = best ? Math.max(0.2, Number(best.eta.toFixed(1))) : Infinity;
    if (best && route.reachable && (requiredVehicle || viaEta < etaMinutes)) {
      const vKindLabel = requiredVehicle && VEHICLE_KIND_LABELS[requiredVehicle] ? ` (${VEHICLE_KIND_LABELS[requiredVehicle]})` : '';
      return {
        workerId: worker.id,
        workerName: worker.name,
        categoryCode: worker.categoryCode,
        startLocationText: startLoc,
        distanceMeters: Math.round(best.dist),
        vehicle: worker.vehicle,
        vehicleLabel: `На машине через ${best.label}${vKindLabel}`,
        viaParkingId: best.id,
        borrowedVehicleKind: requiredVehicle,
        etaMinutes: viaEta,
        waypoints: best.waypoints
      };
    }
  }

  return {
    workerId: worker.id,
    workerName: worker.name,
    categoryCode: worker.categoryCode,
    startLocationText: startLoc,
    distanceMeters: Math.round(route.distanceMeters),
    vehicle: worker.vehicle,
    vehicleLabel: isVehicle ? 'Спецавтомобиль' : 'Пешком',
    etaMinutes,
    waypoints: route.waypoints
  };
}

/**
 * Candidate lookup for categories on custom airfields
 */
export function findNearestFreeCustomWorker(
  catCode: CategoryCode,
  targetStand: Stand,
  allWorkers: Worker[],
  busyWorkerIds: Set<string>,
  elements: AirportElement[],
  connections: AirportConnection[]
): TaskCrewMember | null {
  const eligible = allWorkers.filter(w => {
    if (busyWorkerIds.has(w.id)) return false;
    if (w.status !== 'FREE_STATIONARY' && w.status !== 'FREE_PATROLLING') return false;
    return canServe(w, catCode, targetStand.aircraftType);
  });

  if (eligible.length === 0) return null;

  let best: TaskCrewMember | null = null;
  let minCost = Infinity;

  eligible.forEach(w => {
    const candidate = calculateModularWorkerEta(w, targetStand, elements, connections);
    const isExact = w.categoryCode === catCode;
    const cost = candidate.etaMinutes + (isExact ? 0 : 5.0);
    if (cost < minCost) {
      minCost = cost;
      best = candidate;
    }
  });

  return best;
}

/**
 * Открытые дороги для патруля. Массив один на схему: у кэша графа ключ — ссылка
 * на массив связей, новый массив на каждого сотрудника обнулял бы кэш.
 */
const patrolRoadsCache = new WeakMap<AirportConnection[], AirportConnection[]>();
function patrolRoads(connections: AirportConnection[]): AirportConnection[] {
  let roads = patrolRoadsCache.get(connections);
  if (!roads) {
    roads = connections.filter(c => (c.kind === 'ROAD' || c.roadType === 'service' || c.roadType === 'pedestrian') && !c.closed);
    patrolRoadsCache.set(connections, roads);
  }
  return roads;
}

/**
 * Generates local sector inspection patrol waypoints for a worker on a custom airfield
 * Strictly limits targets to nearby stands within the worker's home base sector.
 * Excludes tunnels during routine patrol so personnel never cross between sectors without task assignment.
 */
export function getCustomPatrolWaypoints(
  worker: Worker,
  elements: AirportElement[],
  connections: AirportConnection[]
): { x: number; y: number }[] {
  const stands = elements.filter(e => e.kind === 'STAND');
  const baseElem = elements.find(e => e.id === worker.baseId) || { x: worker.x, y: worker.y };

  // Patrols use only explicitly drawn roads. Other connection types can be
  // valid for assigned tasks, but must not become routine patrol shortcuts.
  const patrolConnections = patrolRoads(connections);
  if (stands.length === 0 || patrolConnections.length === 0) return [];

  // Local base sector: up to 60% distance for wide custom airfields like VDNKH
  const isCustomAirfield = elements.length > 50 || connections.length > 100 || elements.some(e => e.id === 'TERM_MAIN');
  const maxBaseDist = isCustomAirfield ? 60 : 22;
  const localSectorStands = stands
    .map(s => ({ stand: s, distFromBase: Math.hypot(s.x - baseElem.x, s.y - baseElem.y), distFromWorker: Math.hypot(s.x - worker.x, s.y - worker.y) }))
    .filter(s => s.distFromBase <= maxBaseDist && s.distFromWorker > 1.5)
    .sort((a, b) => a.distFromWorker - b.distFromWorker)
    .map(s => s.stand);

  const fallbackStands = stands
    .map(s => ({ stand: s, dist: Math.hypot(s.x - baseElem.x, s.y - baseElem.y), distFromWorker: Math.hypot(s.x - worker.x, s.y - worker.y) }))
    .filter(s => s.distFromWorker > 1.5)
    .sort((a, b) => a.dist - b.dist)
    .map(s => s.stand);

  const preferredStands = localSectorStands.length > 0 ? localSectorStands : fallbackStands;
  // Нужны три ближайших достижимых: дальше по списку маршруты не считаем
  // (на большом аэропорту в секторе сотни стоянок)
  const patrolCandidates: { target: AirportElement; route: ReturnType<typeof computeCustomAirfieldRoute> }[] = [];
  for (const target of preferredStands) {
    if (patrolCandidates.length >= 3) break;
    const route = computeCustomAirfieldRoute({ x: worker.x, y: worker.y }, { x: target.x, y: target.y }, elements, patrolConnections);
    if (route.reachable && route.waypoints.length >= 2) patrolCandidates.push({ target, route });
  }

  if (patrolCandidates.length === 0) return [];

  const selected = patrolCandidates[Math.floor(Math.random() * patrolCandidates.length)];
  return selected.route.waypoints;
}

/**
 * Generates return-to-base waypoints for a worker on a custom airfield
 */
export function getCustomReturnToBaseWaypoints(
  worker: Worker,
  elements: AirportElement[],
  connections: AirportConnection[]
): { x: number; y: number }[] {
  let targetX = worker.x;
  let targetY = worker.y;

  if (worker.dutyStandId) {
    const stand = elements.find(e => e.id === worker.dutyStandId);
    if (stand) {
      targetX = stand.x;
      targetY = stand.y;
    }
  } else {
    const facs = extractCustomFacilities(elements);
    const base = facs.find(f => f.id === worker.baseId) || facs[0];
    if (base) {
      targetX = base.x;
      targetY = base.y;
    }
  }

  const route = computeCustomAirfieldRoute({ x: worker.x, y: worker.y }, { x: targetX, y: targetY }, elements, connections);
  return route.reachable ? route.waypoints : [];
}
