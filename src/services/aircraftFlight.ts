/**
 * ============================================================================
 * ПРИЛЁТ И ВЫЛЕТ САМОЛЁТА ПО РУЛЁЖНЫМ ДОРОЖКАМ
 * ----------------------------------------------------------------------------
 * Прилёт: заход на ВПП → касание → пробег до съезда → рулёжка до стоянки.
 * Вылет: разворот на стоянке → рулёжка до ВПП → выравнивание → разбег и взлёт.
 *
 * Маршрут — по осевым рулёжек и линии заруливания стоянки (taxiNetwork.ts), если они
 * есть на карте (Шереметьево); на схеме и своём полигоне — по дорогам сцены, как бригады,
 * плюс прямой съезд с ближайшего узла на ВПП. Всё здесь — чистые функции:
 * план полёта считается один раз на стоянку, кадр — функция времени (легко тестировать).
 * ============================================================================
 */
import { taxiNetwork } from './taxiNetwork';

export interface Pt { x: number; y: number }

// ---------- ломаная с плавными углами ----------

export interface Path { pts: Pt[]; cum: number[]; length: number }

/** Срезает углы (Chaikin), чтобы рулёжка шла плавными дугами, а не ломаной */
export function smoothPolyline(pts: Pt[], iterations = 2): Pt[] {
  let cur = pts;
  for (let it = 0; it < iterations; it++) {
    if (cur.length < 3) return cur;
    const next: Pt[] = [cur[0]];
    for (let i = 0; i < cur.length - 1; i++) {
      const a = cur[i], b = cur[i + 1];
      next.push({ x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 }, { x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 });
    }
    next.push(cur[cur.length - 1]);
    cur = next;
  }
  return cur;
}

export function makePath(pts: Pt[], smooth = true): Path {
  const clean = pts.filter((p, i) => i === 0 || Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) > 0.01);
  const sm = smooth ? smoothPolyline(clean) : clean;
  const cum = [0];
  for (let i = 1; i < sm.length; i++) cum.push(cum[i - 1] + Math.hypot(sm[i].x - sm[i - 1].x, sm[i].y - sm[i - 1].y));
  return { pts: sm, cum, length: cum[cum.length - 1] };
}

export const reversePath = (p: Path): Path => makePath([...p.pts].reverse(), false);

/** Точка и направление на расстоянии d от начала */
export function pathAt(p: Path, d: number): { pos: Pt; heading: number } {
  if (p.pts.length < 2) return { pos: p.pts[0] ?? { x: 0, y: 0 }, heading: 0 };
  const dist = Math.max(0, Math.min(p.length, d));
  let i = 1;
  while (i < p.cum.length - 1 && p.cum[i] < dist) i++;
  const a = p.pts[i - 1], b = p.pts[i], seg = p.cum[i] - p.cum[i - 1] || 1;
  const t = (dist - p.cum[i - 1]) / seg;
  return { pos: { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, heading: Math.atan2(b.y - a.y, b.x - a.x) };
}

const lerpAngle = (a: number, b: number, t: number) => {
  let d = ((b - a + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  return a + d * t;
};
const smooth = (t: number) => { const c = Math.max(0, Math.min(1, t)); return c * c * (3 - 2 * c); };
const easeOut = (t: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, t)), 2.2);

// ---------- маршрут по графу ----------

interface Edge { to: number; w: number }

function buildGraph(roads: Array<{ a: Pt; b: Pt; closed?: boolean }>) {
  const idx = new Map<string, number>();
  const nodes: Pt[] = [];
  const adj: Edge[][] = [];
  // точки ближе четверти единицы — один узел; координаты не округляются, иначе осевые рулёжек идут ступеньками
  const node = (p: Pt) => {
    const key = `${Math.round(p.x * 4)},${Math.round(p.y * 4)}`;
    let i = idx.get(key);
    if (i === undefined) { i = nodes.length; idx.set(key, i); nodes.push({ x: p.x, y: p.y }); adj.push([]); }
    return i;
  };
  for (const r of roads) {
    if (r.closed) continue;
    const a = node(r.a), b = node(r.b);
    if (a === b) continue;
    const w = Math.hypot(nodes[a].x - nodes[b].x, nodes[a].y - nodes[b].y);
    adj[a].push({ to: b, w }); adj[b].push({ to: a, w });
  }
  return { nodes, adj };
}

/** Кратчайшие расстояния от узла src до всех и предки для восстановления пути (двоичная куча: у Шереметьево тысячи узлов рулёжек) */
function dijkstra(adj: Edge[][], src: number) {
  const dist = new Array<number>(adj.length).fill(Infinity), prev = new Array<number>(adj.length).fill(-1);
  dist[src] = 0;
  const heap: number[] = [src];
  const up = (i: number) => { while (i > 0) { const p = (i - 1) >> 1; if (dist[heap[p]] <= dist[heap[i]]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const down = (i: number) => {
    for (;;) {
      const l = 2 * i + 1, r = l + 1; let m = i;
      if (l < heap.length && dist[heap[l]] < dist[heap[m]]) m = l;
      if (r < heap.length && dist[heap[r]] < dist[heap[m]]) m = r;
      if (m === i) return;
      [heap[m], heap[i]] = [heap[i], heap[m]]; i = m;
    }
  };
  const done = new Uint8Array(adj.length);
  while (heap.length) {
    const u = heap[0]; const last = heap.pop()!;
    if (heap.length) { heap[0] = last; down(0); }
    if (done[u]) continue;
    done[u] = 1;
    for (const e of adj[u]) if (dist[u] + e.w < dist[e.to]) { dist[e.to] = dist[u] + e.w; prev[e.to] = u; heap.push(e.to); up(heap.length - 1); }
  }
  return { dist, prev };
}

/** Граф дорог строится один раз на массив дорог сцены: потоку рейсов нужен план на каждую стоянку */
const graphCache = new WeakMap<object, ReturnType<typeof buildGraph>>();
function graphOf(roads: Array<{ a: Pt; b: Pt; closed?: boolean }>) {
  let g = graphCache.get(roads);
  if (!g) { g = buildGraph(roads); graphCache.set(roads, g); }
  return g;
}

const projectOnSegment = (p: Pt, a: Pt, b: Pt) => {
  const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return { pt: { x: a.x + dx * t, y: a.y + dy * t }, t };
};

export const LINK_MAX = 70;                 // самый длинный съезд с полосы на ближайшую дорогу, логических единиц
const TAXI_LINK_MAX = 4;                    // по рулёжкам: узел на оси полосы (≈ 16 м на Шереметьево)

export interface FlightPlan {
  /** Заход: точка в воздухе, касание, съезд с ВПП */
  approach: Pt;
  touchdown: Pt;
  exit: Pt;
  /** Направление посадки и взлёта (единичные векторы) */
  landDir: Pt;
  takeoffDir: Pt;
  /** Рулёжка от съезда до места стоянки */
  taxi: Path;
  /** Куда уходит самолёт после отрыва */
  takeoffEnd: Pt;
  parkHeading: number;
  /** Полоса, на которую рассчитан план: индекс в scene.runways, -1 — полос нет */
  rw: number;
  /** Ширина этой полосы: рулёжка ждёт перед ней на таком расстоянии от оси */
  rwWidth: number;
}

export interface FlightScene {
  roads: Array<{ a: Pt; b: Pt; closed?: boolean }>;
  runways: Array<{ a: Pt; b: Pt; width: number }>;
  /** Осевые рулёжек: если есть, борта рулят по ним, а не по дорогам */
  taxiways?: Pt[][];
  /** Линии заруливания стоянок: от рулёжки к месту борта */
  leads?: Pt[][];
}

/** Стыковка рулёжек и линий заруливания, логических единиц (на Шереметьево 0,25 ед./м: 5 м и 60 м) */
const TAXI_SNAP = 1.25;
const LEAD_SNAP = 15;

/** Сеть рулёжек строится один раз на сцену */
const taxiCache = new WeakMap<object, Array<{ a: Pt; b: Pt }>>();
function pathsOf(scene: FlightScene): Array<{ a: Pt; b: Pt; closed?: boolean }> {
  if (!scene.taxiways?.length) return scene.roads;
  let net = taxiCache.get(scene.taxiways);
  if (!net) { net = taxiNetwork(scene.taxiways, TAXI_SNAP, scene.leads ?? [], LEAD_SNAP); taxiCache.set(scene.taxiways, net); }
  return net;
}

/**
 * План полёта к стоянке: ближайшая ВПП и съезд с неё выбираются так, чтобы путь по дорогам плюс съезд были короче.
 * Если дорог или ВПП нет (свой полигон без них), рулёжка — прямая от края карты к месту стоянки.
 */
export function buildFlightPlan(scene: FlightScene, stand: Pt, park: Pt, parkHeading: number): FlightPlan {
  const { nodes, adj } = graphOf(pathsOf(scene));
  let standNode = -1, bd = Infinity;
  nodes.forEach((n, i) => { const d = Math.hypot(n.x - stand.x, n.y - stand.y); if (d < bd) { bd = d; standNode = i; } });

  // ВПП и съезд: узел дороги, лежащий у самой полосы (съезд не длиннее LINK_MAX), с кратчайшим путём по дорогам.
  // Если у полос дорог нет, берём любой узел, но прямой съезд сильно штрафуется: рулят по дорогам, а не через перрон.
  let best: { rw: number; node: number; q: Pt; t: number; cost: number } | null = null;
  if (standNode >= 0 && scene.runways.length) {
    const { dist } = dijkstra(adj, standNode);
    // рулёжки доходят до самой полосы: съезд — с узла на ней, а не напрямую по траве с параллельной
    const linkMax = scene.taxiways?.length ? TAXI_LINK_MAX : LINK_MAX;
    for (const pass of [{ max: linkMax, k: 1.3 }, { max: Infinity, k: 8 }]) {
      scene.runways.forEach((rw, r) => {
        nodes.forEach((n, i) => {
          if (!isFinite(dist[i])) return;
          const pr = projectOnSegment(n, rw.a, rw.b);
          const link = Math.hypot(pr.pt.x - n.x, pr.pt.y - n.y);
          if (link > pass.max) return;
          const cost = dist[i] + link * pass.k;
          if (!best || cost < best.cost) best = { rw: r, node: i, q: pr.pt, t: pr.t, cost };
        });
      });
      if (best) break;
    }
  }

  let roadPts: Pt[];
  let q: Pt;
  let rwVec: Pt = { x: 1, y: 0 };
  let rwLen = 600, tAlong = 150, rwIndex = -1, rwWidth = 12;
  if (best && standNode >= 0) {
    const b = best as { rw: number; node: number; q: Pt; t: number; cost: number };
    const { prev } = dijkstra(adj, standNode);
    const chain: number[] = [];
    for (let v = b.node; v >= 0; v = prev[v]) chain.push(v);        // от съезда к стоянке
    roadPts = chain.map(i => nodes[i]);
    q = b.q;
    const rw = scene.runways[b.rw];
    rwIndex = b.rw;
    rwWidth = rw.width;
    rwLen = Math.hypot(rw.b.x - rw.a.x, rw.b.y - rw.a.y) || 1;
    rwVec = { x: (rw.b.x - rw.a.x) / rwLen, y: (rw.b.y - rw.a.y) / rwLen };
    tAlong = b.t * rwLen;
  } else {
    q = { x: Math.max(30, park.x - 160), y: Math.max(30, park.y - 160) };
    roadPts = [q];
  }
  // рулим по дороге до точки, ближайшей к месту стоянки, и оттуда заруливаем на место рядом с плашкой
  const route = [q, ...roadPts.filter(p => Math.hypot(p.x - q.x, p.y - q.y) > 0.5)];
  let cut = { seg: 0, pt: route[0], d: Infinity };
  for (let i = 0; i < route.length - 1; i++) {
    const pr = projectOnSegment(park, route[i], route[i + 1]);
    const d = Math.hypot(pr.pt.x - park.x, pr.pt.y - park.y);
    if (d < cut.d - 1e-6) cut = { seg: i, pt: pr.pt, d };
  }
  const taxiPts = [...route.slice(0, cut.seg + 1), cut.pt, park];
  const taxi = makePath(taxiPts, true);

  // посадка с той стороны, где перед съездом больше полосы; взлёт — туда, где после съезда её больше
  const upstreamIfPlus = tAlong, upstreamIfMinus = rwLen - tAlong;
  const landSign = upstreamIfPlus >= upstreamIfMinus ? 1 : -1;
  const landDir = { x: rwVec.x * landSign, y: rwVec.y * landSign };
  const roll = Math.max(50, Math.min(140, Math.max(upstreamIfPlus, upstreamIfMinus) - 15));
  const touchdown = { x: q.x - landDir.x * roll, y: q.y - landDir.y * roll };
  const approach = { x: touchdown.x - landDir.x * 300, y: touchdown.y - landDir.y * 300 };
  const aheadIfLand = landSign > 0 ? rwLen - tAlong : tAlong;
  const takeoffSign = aheadIfLand >= 160 ? landSign : -landSign;
  const takeoffDir = { x: rwVec.x * takeoffSign, y: rwVec.y * takeoffSign };
  const takeoffEnd = { x: q.x + takeoffDir.x * 340, y: q.y + takeoffDir.y * 340 };
  return { approach, touchdown, exit: q, landDir, takeoffDir, taxi, takeoffEnd, parkHeading, rw: rwIndex, rwWidth };
}

// ---------- кадры ----------

export interface FlightFrame {
  x: number;
  y: number;
  heading: number;
  /** Высота: 1 — на земле, больше — ближе к камере */
  scale: number;
  alpha: number;
  done: boolean;
  /** Что происходит: влияет на эффекты (дым шин, ускорение) */
  stage: 'AIR' | 'ROLL' | 'TAXI' | 'TURN' | 'LINEUP' | 'TAKEOFF';
}

const LAND_AIR_MS = 1900;
const LAND_ROLL_MS = 1500;
const TAXI_SPEED = 62;               // логических единиц в секунду
const TURN_MS = 900;
const LINEUP_MS = 600;
const TAKEOFF_MS = 2800;

const taxiMs = (plan: FlightPlan) => Math.max(1200, (plan.taxi.length / TAXI_SPEED) * 1000);

export const arrivalDuration = (plan: FlightPlan) => LAND_AIR_MS + LAND_ROLL_MS + taxiMs(plan);
export const departureDuration = (plan: FlightPlan) => TURN_MS + taxiMs(plan) + LINEUP_MS + TAKEOFF_MS;

export function arrivalFrame(plan: FlightPlan, elapsed: number): FlightFrame {
  const heading = Math.atan2(plan.landDir.y, plan.landDir.x);
  if (elapsed < LAND_AIR_MS) {
    const t = elapsed / LAND_AIR_MS, e = easeOut(t);
    return {
      x: plan.approach.x + (plan.touchdown.x - plan.approach.x) * e, y: plan.approach.y + (plan.touchdown.y - plan.approach.y) * e,
      heading, scale: 1 + 1.6 * Math.pow(1 - e, 1.5), alpha: Math.min(1, t / 0.15), done: false, stage: 'AIR'
    };
  }
  if (elapsed < LAND_AIR_MS + LAND_ROLL_MS) {
    const e = easeOut((elapsed - LAND_AIR_MS) / LAND_ROLL_MS);        // торможение на пробеге
    return { x: plan.touchdown.x + (plan.exit.x - plan.touchdown.x) * e, y: plan.touchdown.y + (plan.exit.y - plan.touchdown.y) * e, heading, scale: 1, alpha: 1, done: false, stage: 'ROLL' };
  }
  const tm = taxiMs(plan);
  const k = Math.min(1, (elapsed - LAND_AIR_MS - LAND_ROLL_MS) / tm);
  // разгон от съезда и торможение у стоянки
  const d = plan.taxi.length * (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
  const at = pathAt(plan.taxi, d);
  const settle = smooth((k - 0.82) / 0.18);                           // в конце нос поворачивается на плашку стоянки
  return { x: at.pos.x, y: at.pos.y, heading: lerpAngle(at.heading, plan.parkHeading, settle), scale: 1, alpha: 1, done: elapsed >= arrivalDuration(plan), stage: 'TAXI' };
}

export function departureFrame(plan: FlightPlan, elapsed: number): FlightFrame {
  const back = reversePath(plan.taxi);
  const startAt = pathAt(back, 0);
  const park = plan.taxi.pts[plan.taxi.pts.length - 1];
  if (elapsed < TURN_MS) {
    // разворот на месте носом по ходу рулёжки
    return { x: park.x, y: park.y, heading: lerpAngle(plan.parkHeading, startAt.heading, smooth(elapsed / TURN_MS)), scale: 1, alpha: 1, done: false, stage: 'TURN' };
  }
  const tm = taxiMs(plan);
  if (elapsed < TURN_MS + tm) {
    const k = (elapsed - TURN_MS) / tm;
    const d = back.length * (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
    const at = pathAt(back, d);
    const toRunway = Math.atan2(plan.takeoffDir.y, plan.takeoffDir.x);
    return { x: at.pos.x, y: at.pos.y, heading: lerpAngle(at.heading, toRunway, smooth((k - 0.8) / 0.2)), scale: 1, alpha: 1, done: false, stage: 'TAXI' };
  }
  const heading = Math.atan2(plan.takeoffDir.y, plan.takeoffDir.x);
  const t0 = elapsed - TURN_MS - tm;
  if (t0 < LINEUP_MS) return { x: plan.exit.x, y: plan.exit.y, heading, scale: 1, alpha: 1, done: false, stage: 'LINEUP' };
  const f = Math.min(1, (t0 - LINEUP_MS) / TAKEOFF_MS);
  const dist = Math.hypot(plan.takeoffEnd.x - plan.exit.x, plan.takeoffEnd.y - plan.exit.y) * Math.pow(f, 2);      // разбег с ускорением
  const lift = Math.max(0, (f - 0.55) / 0.45);
  return {
    x: plan.exit.x + plan.takeoffDir.x * dist, y: plan.exit.y + plan.takeoffDir.y * dist, heading,
    scale: 1 + 1.9 * Math.pow(lift, 1.4), alpha: f > 0.8 ? Math.max(0, 1 - (f - 0.8) / 0.2) : 1,
    done: elapsed >= departureDuration(plan), stage: 'TAKEOFF'
  };
}
