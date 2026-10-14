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
import { SVO_NODES, SVO_EDGES, SVO_FACILITIES, REAL_SVO_FACILITIES, SVO_STANDS, TECHNICIAN_NAMES } from '../constants/index';
import { computeCustomAirfieldRoute, calculateModularWorkerEta } from './airfieldGraph';
import { getParkingsWithVehicles, VEHICLE_BOARDING_MIN } from './vehiclePool';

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
const ALL_PAIRS_DIST: number[][] = new Array(N);
const ALL_PAIRS_NEXT: number[][] = new Array(N);

for (let s = 0; s < N; s++) {
  const dist = new Array<number>(N).fill(Infinity);
  const next = new Array<number>(N).fill(-1);
  dist[s] = 0;
  const heap = new MinHeap(i => dist[i]);
  heap.push(s);
  while (heap.size > 0) {
    const u = heap.pop()!;
    const du = dist[u];
    for (const e of GRAPH_ADJ[u]) {
      const alt = du + e.distance;
      if (alt < dist[e.to]) {
        dist[e.to] = alt;
        next[e.to] = u;
        heap.push(e.to);
      }
    }
  }
  ALL_PAIRS_DIST[s] = dist;
  ALL_PAIRS_NEXT[s] = next;
}

// 1. Find the closest endpoint of a real road edge. Choosing arbitrary nearby
// facilities here can make a worker leave its current edge diagonally.
export function getClosestNodeId(pctX: number, pctY: number): string {
  let minDistanceSq = Infinity;
  let closestId = GRAPH_VERTEX_IDS[0] || SVO_NODES[0].id;
  const roadNodeIds = new Set<string>();
  SVO_EDGES.forEach(edge => {
    roadNodeIds.add(edge.from);
    roadNodeIds.add(edge.to);
  });

  for (const id of roadNodeIds) {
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

// Internal: O(1) distance + O(path length) tunnel detection + node path strictly along SVO_EDGES
const routeBetween = (startNodeId: string, endId: string) => {
  const s = resolveVertexIndex(startNodeId);
  const t = resolveVertexIndex(endId);
  const nodePath: string[] = [GRAPH_VERTEX_IDS[t]];
  let distanceMeters = 0;
  let hasTunnel = false;

  let cur = t;
  while (cur !== s) {
    const pred = ALL_PAIRS_NEXT[s][cur];
    if (pred === -1) {
      distanceMeters = Infinity;
      break;
    }
    if (TUNNEL_EDGE.has(`${pred}|${cur}`)) hasTunnel = true;
    nodePath.push(GRAPH_VERTEX_IDS[pred]);
    cur = pred;
  }

  nodePath.reverse();

  if (distanceMeters !== Infinity) {
    let acc = 0;
    for (let i = 0; i < nodePath.length - 1; i++) {
      const edge = SVO_EDGES.find(
        e => (e.from === nodePath[i] && e.to === nodePath[i + 1]) || (e.from === nodePath[i + 1] && e.to === nodePath[i])
      );
      acc += edge ? edge.distance : 300;
    }
    distanceMeters = acc;
  }

  return { nodePath, distanceMeters, hasTunnel };
};

// Real-world length (meters) of a single road graph edge between two node ids.
export function edgeDistanceMeters(nodeIdA: string, nodeIdB: string): number {
  if (nodeIdA === nodeIdB) return 0;
  const edge = SVO_EDGES.find(
    e => (e.from === nodeIdA && e.to === nodeIdB) || (e.from === nodeIdB && e.to === nodeIdA)
  );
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
/**
 * Откуда по графу стартует сотрудник: идущий по ребру — от дальнего узла этого
 * ребра плюс остаток ребра, стоящий — от ближайшего узла.
 */
function workerRouteStart(worker: Worker): { routeStartNodeId: string; partialDistanceMeters: number } {
  let partialDistanceMeters = 0;
  let routeStartNodeId: string;

  if (
    (worker.status === 'IN_TRANSIT' || worker.status === 'RETURNING_TO_BASE' || worker.status === 'FREE_PATROLLING') &&
    worker.pathWaypoints &&
    worker.pathWaypoints.length >= 2
  ) {
    // Worker is actively traveling on a graph edge: find which edge they are on,
    // count the remaining fraction of THAT specific edge, and route from its far node.
    // (A single edge's straight distance is well-correlated enough to scale in one
    // unit than a short taxiway link).
    const wps = worker.pathWaypoints;
    const currIdx = Math.max(0, Math.min(wps.length - 2, worker.currentSegmentIndex ?? 0));
    const prevPt = wps[currIdx];
    const nextPt = wps[currIdx + 1];

    if (prevPt && nextPt) {
      const segPct = Math.hypot(nextPt.x - prevPt.x, nextPt.y - prevPt.y);
      const prevNodeId = getClosestNodeId(prevPt.x, prevPt.y);
      const nextNodeId = getClosestNodeId(nextPt.x, nextPt.y);
      const segMeters = edgeDistanceMeters(prevNodeId, nextNodeId);

      const remainingFraction = segPct > 0
        ? Math.min(1, Math.max(0, Math.hypot(nextPt.x - worker.x, nextPt.y - worker.y) / segPct))
        : 1;
      partialDistanceMeters = segMeters * remainingFraction;

      routeStartNodeId = nextNodeId;
    } else {
      routeStartNodeId = getClosestNodeId(worker.x, worker.y);
    }
  } else {
    routeStartNodeId = getClosestNodeId(worker.x, worker.y);
  }

  return { routeStartNodeId, partialDistanceMeters };
}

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
export function calculateWorkerViaPointEta(worker: Worker, viaId: string, stand: Stand, pickupMinutes: number): TaskCrewMember | null {
  if (GRAPH_INDEX[viaId] === undefined) return null;
  const { routeStartNodeId, partialDistanceMeters } = workerRouteStart(worker);
  const leg1 = routeBetween(routeStartNodeId, viaId);
  const leg2 = routeBetween(viaId, stand.id);
  if (!Number.isFinite(leg1.distanceMeters) || !Number.isFinite(leg2.distanceMeters)) return null;
  const isVehicle = worker.vehicle === 'APRON_VEHICLE';
  const eta = legMinutes(partialDistanceMeters + leg1.distanceMeters, isVehicle, leg1.hasTunnel)
    + pickupMinutes
    + legMinutes(leg2.distanceMeters, isVehicle, leg2.hasTunnel);
  const baseObj = SVO_FACILITIES.find(f => f.id === worker.baseId);
  return {
    workerId: worker.id,
    workerName: worker.name,
    categoryCode: worker.categoryCode,
    startLocationText: baseObj ? baseObj.code : `База (${worker.baseId})`,
    distanceMeters: Math.round(partialDistanceMeters + leg1.distanceMeters + leg2.distanceMeters),
    vehicle: worker.vehicle,
    vehicleLabel: isVehicle ? 'Спецавтомобиль через склад ЗИП' : 'Пешком через склад ЗИП',
    etaMinutes: Math.max(0.2, Math.round(eta * 10) / 10),
    waypoints: getWaypointsForNodePath({ x: worker.x, y: worker.y }, [...leg1.nodePath, ...leg2.nodePath.slice(1)])
  };
}

/**
 * Доставка машиной из точки на карте: через вершину viaId (если задана) до
 * вершины toId. Возвращает минуты езды (без погрузки), длину и путевые точки.
 */
export function calculateDriveVia(from: { x: number; y: number }, viaId: string | null, toId: string): { minutes: number; distanceMeters: number; waypoints: { x: number; y: number }[] } | null {
  const startId = getClosestNodeId(from.x, from.y);
  const legs = viaId && viaId !== startId ? [routeBetween(startId, viaId), routeBetween(viaId, toId)] : [routeBetween(startId, toId)];
  if (legs.some(l => !Number.isFinite(l.distanceMeters))) return null;
  const minutes = legs.reduce((sum, l) => sum + legMinutes(l.distanceMeters, true, l.hasTunnel), 0);
  const nodePath = legs.reduce<string[]>((acc, l, i) => (i === 0 ? [...l.nodePath] : [...acc, ...l.nodePath.slice(1)]), []);
  return {
    minutes,
    distanceMeters: Math.round(legs.reduce((sum, l) => sum + l.distanceMeters, 0)),
    waypoints: getWaypointsForNodePath(from, nodePath)
  };
}

/** Координаты вершины графа (узла перрона или объекта) */
export function vertexCoord(id: string): { x: number; y: number } | null {
  return NODE_COORD[id] ? { ...NODE_COORD[id] } : null;
}

export function calculateWorkerToStandEta(
  worker: Worker,
  stand: Stand,
  customElements?: AirportElement[],
  customConnections?: AirportConnection[]
): TaskCrewMember {
  const isVehicle = worker.vehicle === 'APRON_VEHICLE';
  const weatherSpeeds = getWeatherSpeeds();

  // Custom airport mode routing via dedicated custom engine
  if ((customElements && customElements.length > 0) || (customConnections && customConnections.length > 0)) {
    return calculateModularWorkerEta(worker, stand, customElements || [], customConnections || []);
  }

  const { routeStartNodeId, partialDistanceMeters } = workerRouteStart(worker);

  const { nodePath, distanceMeters, hasTunnel } = routeBetween(routeStartNodeId, stand.id);

  const speedKmH = isVehicle ? (hasTunnel ? weatherSpeeds.tunnelVehicleKmH : weatherSpeeds.vehicleKmH) : weatherSpeeds.pedestrianKmH;
  const speedMetersPerMin = (speedKmH * 1000) / 60;

  const penaltyMinutes = isVehicle ? (hasTunnel ? 1.5 : 0.5) : 0;
  const travelMinutes = (partialDistanceMeters + distanceMeters) / speedMetersPerMin;
  const etaMinutes = Math.max(0.2, Math.round((travelMinutes + penaltyMinutes) * 10) / 10);

  const waypoints = getWaypointsForNodePath({ x: worker.x, y: worker.y }, nodePath);
  const baseObj = SVO_FACILITIES.find(f => f.id === worker.baseId);

  // Пеший сотрудник: сравниваем «пешком напрямую» и «пешком до автопарка →
  // посадка → на машине до стоянки», берем быстрейший вариант.
  if (!isVehicle) {
    let best: { eta: number; dist: number; path: string[]; label: string; parkingId: string } | null = null;
    const walkMpm = (weatherSpeeds.pedestrianKmH * 1000) / 60;
    for (const p of getParkingsWithVehicles()) {
      if (GRAPH_INDEX[p.id] === undefined) continue;
      const leg1 = routeBetween(routeStartNodeId, p.id);
      const leg2 = routeBetween(p.id, stand.id);
      if (!Number.isFinite(leg1.distanceMeters) || !Number.isFinite(leg2.distanceMeters)) continue;
      const driveKmH = leg2.hasTunnel ? weatherSpeeds.tunnelVehicleKmH : weatherSpeeds.vehicleKmH;
      const eta = (partialDistanceMeters + leg1.distanceMeters) / walkMpm
        + VEHICLE_BOARDING_MIN
        + leg2.distanceMeters / ((driveKmH * 1000) / 60)
        + (leg2.hasTunnel ? 1.5 : 0.5);
      if (!best || eta < best.eta) {
        best = {
          eta,
          dist: partialDistanceMeters + leg1.distanceMeters + leg2.distanceMeters,
          path: [...leg1.nodePath, ...leg2.nodePath.slice(1)],
          label: p.label,
          parkingId: p.id
        };
      }
    }
    const viaEta = best ? Math.max(0.2, Math.round(best.eta * 10) / 10) : Infinity;
    if (best && viaEta < etaMinutes) {
      return {
        workerId: worker.id,
        workerName: worker.name,
        categoryCode: worker.categoryCode,
        startLocationText: baseObj ? baseObj.code : `База (${worker.baseId})`,
        distanceMeters: Math.round(best.dist),
        vehicle: worker.vehicle,
        vehicleLabel: `На машине через ${best.label}`,
        viaParkingId: best.parkingId,
        etaMinutes: viaEta,
        waypoints: getWaypointsForNodePath({ x: worker.x, y: worker.y }, best.path)
      };
    }
  }

  return {
    workerId: worker.id,
    workerName: worker.name,
    categoryCode: worker.categoryCode,
    startLocationText: baseObj ? baseObj.code : `База (${worker.baseId})`,
    distanceMeters: Math.round(partialDistanceMeters + distanceMeters),
    vehicle: worker.vehicle,
    vehicleLabel: isVehicle ? (hasTunnel ? 'Шаттл тоннеля' : 'Спецавтомобиль') : 'Пешком',
    etaMinutes,
    waypoints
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
  // Диспетчер ищет специалиста нужной категории; B1/B2 на слот Cat A — только
  // если свободных Cat A нет (то же правило квалификации, что и у системы).
  const isFreeW = (w: Worker) => !busyIds?.has(w.id) && (w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING');
  const hasExact = allWorkers.some(w => w.categoryCode === catCode && isFreeW(w));
  const matches = (w: Worker) =>
    w.categoryCode === catCode || (catCode === 'A' && !hasExact);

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
      bestStraightDist = straightDist;
      bestMember = etaFn(worker, targetStand);
    }
  }

  return bestMember;
}

// Duty posts per base: stationary workers stand guard at the stands of their zone,
// so even the far apron corners (St-101/102/105, St-201/204, F45, E38) never empty out.
const BASE_POSTS: Record<string, string[]> = {
  'PTO_1': ['STAND_B10', 'STAND_B12', 'STAND_B14', 'STAND_C21', 'STAND_C25', 'STAND_C27'],
  'AK_4': ['STAND_101', 'STAND_102', 'STAND_105'],
  'PTO_2': ['STAND_D12', 'STAND_D14', 'STAND_D18', 'STAND_D24', 'STAND_E38', 'STAND_F45'],
  'AK_1': ['STAND_201', 'STAND_204', 'STAND_F45']
};

export function getClosestSectorNodeId(pctX: number, pctY: number, allowedNodeIds: string[]): string {
  let minDistanceSq = Infinity;
  let closestId = allowedNodeIds[0] || GRAPH_VERTEX_IDS[0];

  for (const id of allowedNodeIds) {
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

const NORTH_SECTOR_NODES = [
  'STAND_B10', 'STAND_B12', 'STAND_B14', 'STAND_C21', 'STAND_C25', 'STAND_C27',
  'STAND_101', 'STAND_102', 'STAND_105', 'WAY_AK4', 'WAY_N_WEST', 'WAY_N_MID',
  'WAY_N_EAST', 'PTO_1', 'PARKING_1', 'AK_4'
];

const SOUTH_SECTOR_NODES = [
  'STAND_D12', 'STAND_D14', 'STAND_D18', 'STAND_D24', 'STAND_E38', 'STAND_F45',
  'STAND_201', 'STAND_204', 'WAY_S_WEST', 'WAY_S_MID', 'WAY_S_EAST', 'WAY_AK1',
  'PTO_2', 'PARKING_2', 'AK_1'
];

function projectToSvoSegment(point: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq === 0
    ? 0
    : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lenSq));
  const projected = { x: a.x + dx * t, y: a.y + dy * t };
  return { projected, distanceSq: (point.x - projected.x) ** 2 + (point.y - projected.y) ** 2 };
}

// Build patrol routes from the nearest real SVO edge. This prevents a worker
// already on an edge from taking a diagonal shortcut to an unrelated node.
export function getSvoPatrolWaypoints(start: { x: number; y: number }, baseId: string) {
  const allowed = new Set(baseId === 'PTO_1' || baseId === 'PARKING_1' || baseId === 'AK_4'
    ? NORTH_SECTOR_NODES
    : SOUTH_SECTOR_NODES);
  const candidates = SVO_EDGES.filter(edge => allowed.has(edge.from) || allowed.has(edge.to));

  let best: { edge: typeof SVO_EDGES[number]; projected: { x: number; y: number }; distanceSq: number } | null = null;
  for (const edge of candidates) {
    const a = NODE_COORD[edge.from];
    const b = NODE_COORD[edge.to];
    if (!a || !b) continue;
    const projection = projectToSvoSegment(start, a, b);
    if (!best || projection.distanceSq < best.distanceSq) {
      best = { edge, projected: projection.projected, distanceSq: projection.distanceSq };
    }
  }

  const startNodeId = best
    ? (allowed.has(best.edge.from) ? best.edge.from : best.edge.to)
    : getClosestSectorNodeId(start.x, start.y, Array.from(allowed));
  const targetId = pickNearbyPatrolTargetId(baseId, startNodeId);
  const nodePath = findDijkstraShortestPath(startNodeId, targetId);
  const graphWaypoints = getWaypointsForNodePath(best?.projected || start, nodePath);
  if (!best) return graphWaypoints;

  return [best.projected, ...graphWaypoints.slice(1)];
}

const NORTH_BASE_IDS = new Set(['PTO_1', 'PARKING_1', 'AK_4']);
const SOUTH_BASE_IDS = new Set(['PTO_2', 'PARKING_2', 'AK_1']);

const NORTH_PATROL_TARGETS = [
  'STAND_B10', 'STAND_B12', 'STAND_B14', 'STAND_C21', 'STAND_C25', 'STAND_C27',
  'STAND_101', 'STAND_102', 'STAND_105', 'WAY_AK4', 'WAY_N_WEST', 'WAY_N_MID', 'WAY_N_EAST'
];

const SOUTH_PATROL_TARGETS = [
  'STAND_D12', 'STAND_D14', 'STAND_D18', 'STAND_D24', 'STAND_E38', 'STAND_F45',
  'STAND_201', 'STAND_204', 'WAY_S_WEST', 'WAY_S_MID', 'WAY_S_EAST', 'WAY_AK1'
];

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
