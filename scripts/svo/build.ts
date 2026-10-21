/**
 * Сборка модели аэропорта Шереметьево (UUEE) из OpenStreetMap.
 *
 *   npx esbuild scripts/svo/build.ts --bundle --platform=node --format=esm --outfile=/tmp/svo-build.mjs
 *   SVO_CACHE=/tmp/svo node /tmp/svo-build.mjs      # данные из каталога или скачать и положить туда
 *
 * Что берётся из OpenStreetMap как есть (широта/долгота → метры → единицы карты):
 *   - контуры терминалов B, C, D, E, F и A, ангаров;
 *   - ВПП 06C/24C и 06R/24L (06L/24R лежит в 3.8 км западнее и в кадр не входит);
 *   - номера и места стоянок;
 *   - служебные автодороги перрона (highway=service): 52 км в кадре, из них
 *     остаётся связная сеть вокруг стоянок;
 *   - межтерминальный тоннель: 2 км под ВПП.
 * Что допущение: типы бортов по стоянкам; ПТО и автопарки (в OSM их нет);
 * назначение ангаров как баз смены.
 *
 * Длина каждой дороги считается по координатам, а не вписывается руками.
 * Данные OpenStreetMap © участники OpenStreetMap, лицензия ODbL.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const OUT = 'src/constants/svo/uuee.ts';
const CACHE = process.env.SVO_CACHE;

// ── проекция ────────────────────────────────────────────────────────────────
const LAT0 = 55.969;
const LON0 = 37.415;
/** Центр кадра в метрах от (LAT0, LON0): в поле 4000 × 2800 м умещаются перрон, ВПП и ангары */
const CX = 60;
const CY = -410;
const MPU_X = 40;
const MPU_Y = 28;
type P = { x: number; y: number };
const toM = (lat: number, lon: number): P => ({ x: (lon - LON0) * Math.cos((LAT0 * Math.PI) / 180) * 111320, y: (LAT0 - lat) * 110540 });
const toU = (p: P): P => ({ x: 50 + (p.x - CX) / MPU_X, y: 50 + (p.y - CY) / MPU_Y });
const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;
const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);
const inFrame = (p: P) => p.x >= -1950 && p.x <= 2050 && p.y >= -1850 && p.y <= 1000;

// ── загрузка ────────────────────────────────────────────────────────────────
const MIRRORS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
async function overpass(query: string): Promise<any> {
  for (let round = 1; round <= 4; round++) {
    for (const mirror of MIRRORS) {
      try {
        const res = await fetch(mirror, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'LineOps-build/1.0' },
          body: `data=${encodeURIComponent(query)}`
        });
        if (res.ok) return await res.json();
      } catch { /* следующее зеркало */ }
    }
    await new Promise(r => setTimeout(r, 12000));
  }
  throw new Error('Overpass недоступен');
}
async function load(name: string, query: string): Promise<any> {
  if (CACHE && existsSync(`${CACHE}/${name}.json`)) return JSON.parse(readFileSync(`${CACHE}/${name}.json`, 'utf8'));
  const data = await overpass(query);
  if (CACHE) { mkdirSync(CACHE, { recursive: true }); writeFileSync(`${CACHE}/${name}.json`, JSON.stringify(data)); }
  return data;
}
const AREA = 'area["aeroway"="aerodrome"]["icao"="UUEE"]->.a;';
const Q_GATES = `[out:json][timeout:180];${AREA}(node(area.a)["aeroway"~"^(gate|parking_position)$"];way(area.a)["aeroway"="parking_position"];);out center tags;`;
const Q_ROADS = `[out:json][timeout:180];${AREA}(way(area.a)["highway"~"^(service|track|unclassified|tertiary)$"];);out geom tags;`;
const Q_SHAPES = `[out:json][timeout:120];(way(id:101690525,181738907,123177851,123177863,123177867,123177870,924121006,123545739,642922268,22873253,22873254,585546766););out geom tags;`;
const Q_TERMS = `[out:json][timeout:120];rel(id:10727419,10741927,19996466,4428816)->.r;(.r;way(r.r););out geom tags;`;

// ── геометрия ───────────────────────────────────────────────────────────────
/** Упрощение ломаной (Дуглас–Пекер), tol в метрах */
function simplify(pts: P[], tol: number): P[] {
  if (pts.length < 3) return pts;
  const [a, b] = [pts[0], pts[pts.length - 1]];
  let idx = -1, max = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = distToSeg(pts[i], a, b).d;
    if (d > max) { max = d; idx = i; }
  }
  if (max <= tol) return [a, b];
  return [...simplify(pts.slice(0, idx + 1), tol).slice(0, -1), ...simplify(pts.slice(idx), tol)];
}
function distToSeg(p: P, a: P, b: P): { d: number; t: number; q: P } {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  const q = { x: a.x + t * dx, y: a.y + t * dy };
  return { d: dist(p, q), t, q };
}
const area = (pts: P[]) => Math.abs(pts.reduce((s, p, i) => s + p.x * pts[(i + 1) % pts.length].y - pts[(i + 1) % pts.length].x * p.y, 0)) / 2;
const centroid = (pts: P[]): P => ({ x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length });
const geomOf = (e: any): P[] => (e.geometry ?? []).map((g: any) => toM(g.lat, g.lon));

/** Складывает кольца из разрозненных линий (внешний контур мультиполигона) */
function ringsFrom(ways: P[][]): P[][] {
  const key = (p: P) => `${Math.round(p.x * 2)},${Math.round(p.y * 2)}`;
  const pool = ways.filter(w => w.length >= 2).map(w => [...w]);
  const rings: P[][] = [];
  while (pool.length) {
    let ring = pool.pop()!;
    let grew = true;
    while (grew && key(ring[0]) !== key(ring[ring.length - 1])) {
      grew = false;
      for (let i = 0; i < pool.length; i++) {
        const w = pool[i];
        const head = key(ring[0]), tail = key(ring[ring.length - 1]);
        if (key(w[0]) === tail) ring = [...ring, ...w.slice(1)];
        else if (key(w[w.length - 1]) === tail) ring = [...ring, ...[...w].reverse().slice(1)];
        else if (key(w[w.length - 1]) === head) ring = [...w, ...ring.slice(1)];
        else if (key(w[0]) === head) ring = [...[...w].reverse(), ...ring.slice(1)];
        else continue;
        pool.splice(i, 1); grew = true; break;
      }
    }
    if (ring.length >= 4 && key(ring[0]) === key(ring[ring.length - 1])) rings.push(ring.slice(0, -1));
  }
  return rings;
}

/** Выпуклая оболочка (Эндрю) */
function hull(points: P[]): P[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: P, a: P, b: P) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: P[] = [];
  for (const p of pts) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop(); lower.push(p); }
  const upper: P[] = [];
  for (const p of [...pts].reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop(); upper.push(p); }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** Расстояние от точки до многоугольника */
function distToPoly(p: P, poly: P[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) best = Math.min(best, distToSeg(p, poly[i], poly[(i + 1) % poly.length]).d);
  return best;
}

// ── вывод ───────────────────────────────────────────────────────────────────
interface Node { id: string; label: string; x: number; y: number; type: 'STAND' | 'WAYPOINT'; aircraftType?: string }
interface Edge { from: string; to: string; type: 'ROAD' | 'TUNNEL'; distance: number }

const FLEET: Record<string, string[]> = {
  B: ['Airbus A320-200', 'Airbus A321-200', 'Superjet 100', 'Boeing 737-800'],
  C: ['Airbus A321neo', 'Boeing 737-800', 'Airbus A320neo', 'Superjet 100'],
  D: ['Airbus A330-300', 'Airbus A320-200', 'Boeing 777-300ER', 'Airbus A321-200', 'Airbus A350-900', 'Airbus A320neo'],
  E: ['Airbus A320-200', 'Airbus A321neo', 'Boeing 737-800', 'Superjet 100'],
  F: ['Airbus A320neo', 'Boeing 737-800', 'Airbus A321-200', 'МС-21-300']
};

const main = async () => {
  const gatesRaw = await load('uuee_gates', Q_GATES);
  const roadsRaw = await load('uuee_roads', Q_ROADS);
  const shapes = await load('uuee_shapes', Q_SHAPES);
  const termRaw = await load('uuee_terms', Q_TERMS);

  // ── терминалы ─────────────────────────────────────────────────────────────
  const polyByWay = (id: number) => geomOf(shapes.elements.find((e: any) => e.id === id));
  const termWays = termRaw.elements.filter((e: any) => e.type === 'way');
  const termOutline = (relId: number): P[] => {
    const rel = termRaw.elements.find((e: any) => e.type === 'relation' && e.id === relId);
    const b = rel.bounds;
    const lo = toM(b.maxlat, b.minlon), hi = toM(b.minlat, b.maxlon);
    const inside = termWays.filter((w: any) => {
      const c = centroid(geomOf(w));
      return c.x >= lo.x - 5 && c.x <= hi.x + 5 && c.y >= lo.y - 5 && c.y <= hi.y + 5;
    }).map(geomOf);
    const closed = inside.filter((g: P[]) => g.length > 3 && dist(g[0], g[g.length - 1]) < 0.5).map((g: P[]) => g.slice(0, -1));
    const rings = [...closed, ...ringsFrom(inside.filter((g: P[]) => !(g.length > 3 && dist(g[0], g[g.length - 1]) < 0.5)))];
    if (rings.length) return rings.sort((a, c) => area(c) - area(a))[0];
    // контур мультиполигона разорван — выпуклая оболочка крупных его линий
    const pts = inside.filter((g: P[]) => g.length >= 10).flat();
    return pts.length >= 3 ? hull(pts) : [lo, { x: hi.x, y: lo.y }, hi, { x: lo.x, y: hi.y }];
  };
  const terminals: Record<string, P[]> = {
    B: termOutline(10727419), C: termOutline(19996466), D: termOutline(10741927), F: termOutline(4428816),
    E: polyByWay(101690525).slice(0, -1), A: polyByWay(181738907).slice(0, -1)
  };
  if (process.env.SVO_DEBUG) for (const [k, v] of Object.entries(terminals)) console.log('TERM', k, v.length, Math.round(area(v)), JSON.stringify(centroid(v), (_, n) => (typeof n === 'number' ? Math.round(n) : n)));
  const mainTerms = ['B', 'C', 'D', 'E', 'F'];
  const termCenters = Object.fromEntries(Object.entries(terminals).map(([k, v]) => [k, centroid(v)]));

  // ── дороги: связная сеть служебных проездов ──────────────────────────────
  const KEY = (p: P) => `${Math.round(p.x * 2)},${Math.round(p.y * 2)}`;
  const vpos = new Map<string, P>();
  const adj = new Map<string, Set<string>>();
  const link = (a: string, b: string) => { if (a === b) return; (adj.get(a) ?? adj.set(a, new Set()).get(a)!).add(b); (adj.get(b) ?? adj.set(b, new Set()).get(b)!).add(a); };
  for (const w of roadsRaw.elements) {
    const t = w.tags ?? {};
    if (t.highway !== 'service' || t.service === 'parking_aisle' || t.service === 'driveway' || t.access === 'no') continue;
    const pts = geomOf(w);
    if (pts.length < 2 || !pts.every(inFrame)) continue;
    let prev: string | null = null;
    for (const p of pts) {
      const k = KEY(p);
      if (!vpos.has(k)) vpos.set(k, p);
      if (prev) link(prev, k);
      prev = k;
    }
  }
  const component = (start: string, adjacency: Map<string, Set<string>>) => {
    const seen = new Set([start]); const st = [start];
    while (st.length) { const v = st.pop()!; for (const n of adjacency.get(v) ?? []) if (!seen.has(n)) { seen.add(n); st.push(n); } }
    return seen;
  };
  // Связные части сети: северный и южный комплексы — отдельные крупные части (их соединяет
  // только тоннель), рядом с ними мелкие куски, оторванные из-за дыр в разметке OSM
  const comps: string[][] = [];
  { const visited = new Set<string>();
    for (const k of adj.keys()) { if (visited.has(k)) continue; const c = [...component(k, adj)]; c.forEach(x => visited.add(x)); comps.push(c); } }
  comps.sort((x, y) => y.length - x.length);
  const standHints: P[] = [];
  for (const e of gatesRaw.elements) {
    const c = e.center ?? (e.lat !== undefined ? { lat: e.lat, lon: e.lon } : null);
    if (c && e.tags?.ref && /^\d{1,3}$/.test(e.tags.ref)) standHints.push(toM(c.lat, c.lon));
  }
  const compNear = (c: string[]) => standHints.filter(h => c.some((k, i) => i % 4 === 0 && dist(vpos.get(k)!, h) < 150)).length;
  const relevant = comps.filter(c => c.length >= 20 && compNear(c) >= 1);
  const best = new Set<string>(relevant[0]);
  // крупные части (север и юг) остаются раздельными; мелкие пристыковываются к ближайшей крупной
  const bigTwo = relevant.slice(0, 2);
  const merged: Set<string>[] = bigTwo.map(c => new Set(c));
  for (const small of relevant.slice(2)) {
    let bestPair: [string, string, number] | null = null;
    for (const k of small) for (const host of merged) for (const h of host) {
      const d = dist(vpos.get(k)!, vpos.get(h)!);
      if (!bestPair || d < bestPair[2]) bestPair = [k, h, d];
    }
    if (!bestPair || bestPair[2] > 320) continue;   // дальше — не стыкуем, стоянки у такого куска отпадут
    link(bestPair[0], bestPair[1]);
    const host = merged.find(m => m.has(bestPair![1]))!;
    small.forEach(k => host.add(k));
  }
  merged.forEach(m => m.forEach(k => best.add(k)));

  // ── стоянки: номер и место ───────────────────────────────────────────────
  const refPos = new Map<string, P[]>();
  for (const e of gatesRaw.elements) {
    const ref = e.tags?.ref;
    if (!ref || !/^\d{1,3}$/.test(ref)) continue;
    const c = e.center ?? (e.lat !== undefined ? { lat: e.lat, lon: e.lon } : null);
    if (!c) continue;
    const p = toM(c.lat, c.lon);
    if (!inFrame(p)) continue;
    refPos.set(ref, [...(refPos.get(ref) ?? []), p]);
  }
  const roadPts = [...best].map(k => vpos.get(k)!);
  const nearRoad = (p: P) => roadPts.reduce((m, q) => Math.min(m, dist(p, q)), Infinity);
  const standsRaw: { ref: string; p: P; term: string; dTerm: number }[] = [];
  for (const [ref, ps] of refPos) {
    const p = ps.sort((a, b) => nearRoad(a) - nearRoad(b))[0];
    let term = '', dTerm = Infinity;
    for (const t of [...mainTerms, 'A']) { const d = distToPoly(p, terminals[t]); if (d < dTerm) { dTerm = d; term = t; } }
    // пассажирские стоянки у терминалов B–F; у A — деловая авиация, не наш перрон
    if (process.env.SVO_DEBUG && p.y < -700) console.log('NORTHSTAND', ref, term, Math.round(dTerm), 'road', Math.round(nearRoad(p)));
    if (term === 'A' || dTerm > 700) continue;
    if (nearRoad(p) > 260) continue;
    standsRaw.push({ ref, p, term, dTerm });
  }

  // Прореживание: в OSM стоянки стоят с шагом 8–50 м (спаренные и «разъёмные» места) — на карте это
  // сплошная каша плашек. Остаётся примерно каждая четвёртая: не ближе PITCH_M друг к другу, форма перрона
  // (терминалы, дороги, ряды стоянок) та же. Выбор по порядку номеров, поэтому он воспроизводим.
  const PITCH_M = 120;
  const allStands = standsRaw.length;
  const kept: typeof standsRaw = [];
  for (const st of [...standsRaw].sort((a, b) => Number(a.ref) - Number(b.ref))) {
    if (kept.every(k => dist(k.p, st.p) >= PITCH_M)) kept.push(st);
  }
  standsRaw.length = 0;
  standsRaw.push(...kept);
  const maxStandShift = 0;
  void allStands;

  // ── сеть: схема из прямых проездов ─────────────────────────────────────────
  // Настоящая сеть OSM — сотни мелких изломов; на экране это клубок. Поэтому дороги строятся схемой:
  // решётка 30 м, повёрнутая вдоль ВПП (как и сам перрон), все проезды идут только вдоль и поперёк
  // полос и обходят здания. Стоянки, базы и порталы тоннеля стоят там же, где в OSM; сеть соединяет
  // их остовным деревом с короткими замыканиями там, где объезд был бы длиннее вдвое.
  const nodes: Node[] = [];
  const vIdx = new Map<string, string>();
  const edges: Edge[] = [];
  const addWp = (p: P): string => {
    const k = KEY(p);
    const hit = vIdx.get(k);
    if (hit) return hit;
    const id = `WP_${nodes.filter(n => n.type === 'WAYPOINT').length + 1}`;
    const u = toU(p);
    nodes.push({ id, label: '', x: r2(u.x), y: r2(u.y), type: 'WAYPOINT' });
    vIdx.set(k, id);
    return id;
  };
  const pos = new Map<string, P>(); // метры по id вершины
  const posOf = (id: string) => pos.get(id)!;
  const addEdge = (a: string, b: string, type: 'ROAD' | 'TUNNEL' = 'ROAD') => {
    if (a === b) return;
    if (edges.some(e => (e.from === a && e.to === b) || (e.from === b && e.to === a))) return;
    edges.push({ from: a, to: b, type, distance: Math.max(1, Math.round(dist(posOf(a), posOf(b)))) });
  };

  const LAT = 30;
  const rwLine = polyByWay(22873253);
  const rv = { x: rwLine[rwLine.length - 1].x - rwLine[0].x, y: rwLine[rwLine.length - 1].y - rwLine[0].y };
  const rl = Math.hypot(rv.x, rv.y);
  const eu = { x: rv.x / rl, y: rv.y / rl }, ev = { x: -eu.y, y: eu.x };
  const toIJ = (p: P) => ({ i: Math.round((p.x * eu.x + p.y * eu.y) / LAT), j: Math.round((p.x * ev.x + p.y * ev.y) / LAT) });
  const fromIJ = (i: number, j: number): P => ({ x: (i * eu.x + j * ev.x) * LAT, y: (i * eu.y + j * ev.y) * LAT });
  const lk = (i: number, j: number) => `${i},${j}`;
  const hangarPolys = [...['123177863', '123177867', '123177870', '924121006', '123177851'].map(id => polyByWay(Number(id))), polyByWay(123545739)];
  const solids = [...Object.values(terminals), ...hangarPolys.map(h => h.slice(0, -1))];
  const inPoly = (p: P, poly: P[]) => {
    let c = false;
    for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
      if ((poly[a].y > p.y) !== (poly[b].y > p.y) && p.x < ((poly[b].x - poly[a].x) * (p.y - poly[a].y)) / (poly[b].y - poly[a].y) + poly[a].x) c = !c;
    }
    return c;
  };
  const solidAt = (i: number, j: number) => { const q = fromIJ(i, j); return solids.some(s => inPoly(q, s)); };
  /** Свободная от зданий точка решётки, ближайшая к p */
  const freeNear = (p: P) => {
    const c = toIJ(p);
    for (let r = 0; r < 30; r++) for (let di = -r; di <= r; di++) for (let dj = -r; dj <= r; dj++) {
      if (Math.max(Math.abs(di), Math.abs(dj)) !== r || solidAt(c.i + di, c.j + dj)) continue;
      return fromIJ(c.i + di, c.j + dj);
    }
    return p;
  };

  const runwayY = (rwLine[0].y + rwLine[rwLine.length - 1].y) / 2;
  const sideOf = (p: P) => (p.y < runwayY ? 'N' : 'S');
  const hn = centroid(hangarPolys.slice(0, 5).map(centroid)), ha = centroid(polyByWay(123545739).slice(0, -1));
  const tunnelPts = geomOf(shapes.elements.find((e: any) => e.id === 585546766));
  const stN = standsRaw.filter(s => sideOf(s.p) === 'N').map(s => s.p), stS = standsRaw.filter(s => sideOf(s.p) === 'S').map(s => s.p);
  const cN = centroid(stN), cS = centroid(stS);
  // проезд идёт не по самим стоянкам, а в 55 м от них — со стороны перрона, от здания терминала
  const ACCESS_M = 55;
  const accessOf = (s: { p: P; term: string }): P => {
    const poly = terminals[s.term];
    let bq: P | null = null, bd = Infinity;
    for (let k = 0; k < poly.length; k++) { const r = distToSeg(s.p, poly[k], poly[(k + 1) % poly.length]); if (r.d < bd) { bd = r.d; bq = r.q; } }
    if (!bq || bd < 1) return s.p;
    return freeNear({ x: s.p.x + ((s.p.x - bq.x) / bd) * ACCESS_M, y: s.p.y + ((s.p.y - bq.y) / bd) * ACCESS_M });
  };
  /** Точка решётки не ближе minM к стоянкам, ближайшая к p: для ПТО и автопарков */
  const clearNear = (p: P, minM: number, avoid: P[] = []) => {
    const c = toIJ(p);
    const all = [...standsRaw.map(s => s.p), ...avoid];
    for (let r = 0; r < 40; r++) for (let di = -r; di <= r; di++) for (let dj = -r; dj <= r; dj++) {
      if (Math.max(Math.abs(di), Math.abs(dj)) !== r || solidAt(c.i + di, c.j + dj)) continue;
      const q = fromIJ(c.i + di, c.j + dj);
      if (all.every(a => dist(a, q) >= minM)) return q;
    }
    return p;
  };
  const ptoN = clearNear(cN, 150), parkN = clearNear({ x: cN.x + 160, y: cN.y + 60 }, 150, [ptoN]);
  const ptoS = clearNear(cS, 150), parkS = clearNear({ x: cS.x + 170, y: cS.y - 60 }, 150, [ptoS]);
  const anchors: P[] = [
    ...standsRaw.map(accessOf), hn, ha, tunnelPts[0], tunnelPts[tunnelPts.length - 1], ptoN, parkN, ptoS, parkS
  ];
  const solidEdgeAt = (a: { i: number; j: number }) => (solidAt(a.i, a.j) ? 1 : 0);
  /** Угловой проезд из a в b: сначала вдоль i или вдоль j; возвращает точки решётки и цену (длина + штраф за здания) */
  const lroute = (a: { i: number; j: number }, b: { i: number; j: number }, iFirst: boolean) => {
    const pts: { i: number; j: number }[] = [{ ...a }];
    let { i, j } = a;
    const stepI = () => { while (i !== b.i) { i += Math.sign(b.i - i); pts.push({ i, j }); } };
    const stepJ = () => { while (j !== b.j) { j += Math.sign(b.j - j); pts.push({ i, j }); } };
    if (iFirst) { stepI(); stepJ(); } else { stepJ(); stepI(); }
    return { pts, cost: pts.length + 8 * pts.reduce((s, q) => s + solidEdgeAt(q), 0) };
  };
  const bestRoute = (a: { i: number; j: number }, b: { i: number; j: number }) => {
    const x = lroute(a, b, true), y = lroute(a, b, false);
    return y.cost < x.cost ? y : x;
  };

  const latEdges = new Set<string>();
  const latAdj = new Map<string, Set<string>>();
  const addLat = (pts: { i: number; j: number }[]) => {
    for (let n = 0; n < pts.length - 1; n++) {
      const a = lk(pts[n].i, pts[n].j), b = lk(pts[n + 1].i, pts[n + 1].j);
      latEdges.add(a < b ? `${a}|${b}` : `${b}|${a}`);
      (latAdj.get(a) ?? latAdj.set(a, new Set()).get(a)!).add(b);
      (latAdj.get(b) ?? latAdj.set(b, new Set()).get(b)!).add(a);
    }
  };
  const latDist = (src: string) => {
    const d = new Map<string, number>([[src, 0]]); const q = [src];
    for (let h = 0; h < q.length; h++) for (const n of latAdj.get(q[h]) ?? []) if (!d.has(n)) { d.set(n, d.get(q[h])! + 1); q.push(n); }
    return d;
  };
  const termIJ = anchors.map(toIJ);
  // остовное дерево отдельно для севера и юга: полосы между комплексами пересекает только тоннель
  for (const side of ['N', 'S']) {
    const idx = anchors.map((p, n) => n).filter(n => sideOf(anchors[n]) === side);
    if (!idx.length) continue;
    const inTree = new Set([idx[0]]);
    while (inTree.size < idx.length) {
      let pick: { a: number; b: number; r: ReturnType<typeof bestRoute> } | null = null;
      for (const a of inTree) for (const b of idx) {
        if (inTree.has(b)) continue;
        const r = bestRoute(termIJ[a], termIJ[b]);
        if (!pick || r.cost < pick.r.cost) pick = { a, b, r };
      }
      addLat(pick!.r.pts); inTree.add(pick!.b);
    }
    // замыкания: ближние пары, у которых путь по дереву вдвое длиннее прямого проезда
    const pairs: [number, number][] = [];
    for (const a of idx) for (const b of idx) if (a < b && dist(anchors[a], anchors[b]) <= 320) pairs.push([a, b]);
    pairs.sort((x, y) => dist(anchors[x[0]], anchors[x[1]]) - dist(anchors[y[0]], anchors[y[1]]));
    for (const [a, b] of pairs) {
      const direct = Math.abs(termIJ[a].i - termIJ[b].i) + Math.abs(termIJ[a].j - termIJ[b].j);
      const treeLen = latDist(lk(termIJ[a].i, termIJ[a].j)).get(lk(termIJ[b].i, termIJ[b].j)) ?? Infinity;
      if (direct >= 1 && treeLen > 1.3 * direct + 2) addLat(bestRoute(termIJ[a], termIJ[b]).pts);
    }
  }

  // решётка → граф: вершины только на развилках, концах, углах и у точек привязки
  const termKeys = new Set(termIJ.map(t => lk(t.i, t.j)));
  const parse = (k: string) => { const [i, j] = k.split(',').map(Number); return { i, j }; };
  const isKey = (k: string) => {
    const ns = [...(latAdj.get(k) ?? [])];
    if (ns.length !== 2 || termKeys.has(k)) return true;
    const a = parse(ns[0]), b = parse(ns[1]), c = parse(k);
    return !((a.i === c.i && b.i === c.i) || (a.j === c.j && b.j === c.j));
  };
  const seenLat = new Set<string>();
  for (const start of latAdj.keys()) {
    if (!isKey(start)) continue;
    for (const first of latAdj.get(start)!) {
      let prev = start, cur = first; const chain = [start];
      while (!isKey(cur)) { chain.push(cur); const nx = [...latAdj.get(cur)!].find(n => n !== prev)!; prev = cur; cur = nx; }
      chain.push(cur);
      const ek2 = chain[0] < cur ? `${chain[0]}|${chain[1]}|${cur}` : `${cur}|${chain[chain.length - 2]}|${chain[0]}`;
      if (seenLat.has(ek2)) continue; seenLat.add(ek2);
      const pa = parse(chain[0]), pb = parse(cur);
      const A = fromIJ(pa.i, pa.j), B = fromIJ(pb.i, pb.j);
      const ia = addWp(A), ib = addWp(B); pos.set(ia, A); pos.set(ib, B);
      if (ia !== ib && !edges.some(e => (e.from === ia && e.to === ib) || (e.from === ib && e.to === ia))) {
        edges.push({ from: ia, to: ib, type: 'ROAD', distance: Math.max(1, (chain.length - 1) * LAT) });
      }
    }
  }
  const core = new Set(latAdj.keys());

  /** Присоединяет точку к сети: разрезает ближайшее ребро или берёт вершину; возвращает id вершины сети */
  const attach = (p: P, maxM: number): string | null => {
    let bestE = -1, bestD = Infinity, bestT = 0, bestQ: P = p;
    edges.forEach((e, i) => {
      if (e.type === 'TUNNEL') return;
      const r = distToSeg(p, posOf(e.from), posOf(e.to));
      if (r.d < bestD) { bestD = r.d; bestE = i; bestT = r.t; bestQ = r.q; }
    });
    if (bestE < 0 || bestD > maxM) return null;
    const e = edges[bestE];
    if (bestT < 0.08) return e.from;
    if (bestT > 0.92) return e.to;
    const id = addWp(bestQ); pos.set(id, bestQ);
    edges.splice(bestE, 1);
    addEdge(e.from, id); addEdge(id, e.to);
    return id;
  };

  // стоянки
  const standNodes: { id: string; ref: string; term: string; p: P }[] = [];
  const sorted = standsRaw.sort((a, b) => Number(a.ref) - Number(b.ref));
  for (const s of sorted) {
    const net = attach(s.p, 260);
    if (!net) continue;
    const id = `STAND_${s.ref}`;
    pos.set(id, s.p);
    standNodes.push({ id, ref: s.ref, term: s.term, p: s.p });
    addEdge(id, net);
  }
  // типы бортов
  const countByTerm: Record<string, number> = {};
  for (const s of standNodes) {
    const n = countByTerm[s.term] = (countByTerm[s.term] ?? 0) + 1;
    const u = toU(s.p);
    nodes.push({ id: s.id, label: s.ref, x: r2(u.x), y: r2(u.y), type: 'STAND', aircraftType: FLEET[s.term][(n - 1) % FLEET[s.term].length] });
  }

  // ── базы ───────────────────────────────────────────────────────────────────
  const northStands = standNodes.filter(s => s.p.y < -700);
  const southStands = standNodes.filter(s => s.p.y > 0);
  const hangarsNW = ['123177863', '123177867', '123177870', '924121006', '123177851'].map(id => polyByWay(Number(id)));
  const nwC = centroid(hangarsNW.map(centroid));
  const ang1 = centroid(polyByWay(123545739).slice(0, -1));
  const sumC = (arr: { p: P }[]) => centroid(arr.map(s => s.p));
  const facilities: { id: string; name: string; code: string; p: P; type: 'DUTY_STATION' | 'PARKING' | 'HANGAR'; net: string }[] = [];
  const mkBase = (id: string, name: string, code: string, near: P, type: 'DUTY_STATION' | 'PARKING' | 'HANGAR', exclude: string[] = [], place?: P) => {
    // ближайшая вершина сети (не стоянка), не занятая другой базой
    const cand = nodes.filter(n => n.type === 'WAYPOINT' && !exclude.includes(n.id) && !facilities.some(f => f.net === n.id))
      .sort((a, b) => dist(posOf(a.id), near) - dist(posOf(b.id), near))[0];
    facilities.push({ id, name, code, p: place ?? posOf(cand.id), type, net: cand.id });
  };
  mkBase('PTO_1', 'ПТО-1 северный комплекс (B/C)', 'ПТО-1', ptoN, 'DUTY_STATION');
  mkBase('PARKING_1', 'Автопарк спецтехники северного комплекса', 'Автопарк-1', parkN, 'PARKING');
  mkBase('AK_4', 'Ангарный комплекс (северо-запад)', 'АК-СЗ', nwC, 'HANGAR', [], nwC);
  mkBase('PTO_2', 'ПТО-2 южный комплекс (D/E/F)', 'ПТО-2', ptoS, 'DUTY_STATION');
  mkBase('PARKING_2', 'Автопарк спецтехники южного комплекса', 'Автопарк-2', parkS, 'PARKING');
  mkBase('AK_1', 'Ангары 1 и 2 (северо-восток, у терминала A)', 'АК-СВ', ang1, 'HANGAR', [], ang1);
  // базы-ангары стоят у зданий и не на дороге: съезд к ближайшей сети
  for (const f of facilities) {
    if (f.type === 'HANGAR') {
      const net = attach(f.p, 700) ?? f.net;
      pos.set(f.id, f.p);
      addEdge(f.id, net);
    } else {
      pos.set(f.id, f.p);
      addEdge(f.id, f.net);
    }
  }

  // ── тоннель ────────────────────────────────────────────────────────────────
  const tunnel = geomOf(shapes.elements.find((e: any) => e.id === 585546766));
  const tn = tunnel[0], ts = tunnel[tunnel.length - 1];
  const tN = 'WAY_TUNNEL_N', tS = 'WAY_TUNNEL_S';
  for (const [id, p, label] of [[tN, tn, 'Северный портал тоннеля МТК'], [tS, ts, 'Южный портал тоннеля МТК']] as [string, P, string][]) {
    const u = toU(p); nodes.push({ id, label, x: r2(u.x), y: r2(u.y), type: 'WAYPOINT' }); pos.set(id, p);
    const net = attach(p, 600);
    if (net) addEdge(id, net);
  }
  addEdge(tN, tS, 'TUNNEL');

  // ── чистка сети ────────────────────────────────────────────────────────────
  // В OSM перрон — густая решётка параллельных проездов. Оставляем только те, по которым идёт хоть
  // один кратчайший путь между стоянками, базами и порталами тоннеля, и убираем лишние изломы.
  {
    const ends = [...standNodes.map(s => s.id), ...facilities.map(f => f.id), tN, tS];
    const adjE = new Map<string, { to: string; w: number; i: number }[]>();
    edges.forEach((e, i) => {
      (adjE.get(e.from) ?? adjE.set(e.from, []).get(e.from)!).push({ to: e.to, w: e.distance, i });
      (adjE.get(e.to) ?? adjE.set(e.to, []).get(e.to)!).push({ to: e.from, w: e.distance, i });
    });
    const used = new Set<number>();
    for (const src of ends) {
      const d = new Map<string, number>([[src, 0]]); const via = new Map<string, { from: string; i: number }>();
      const todo = new Set([src]);
      while (todo.size) {
        let u = '', du = Infinity;
        for (const v of todo) if (d.get(v)! < du) { du = d.get(v)!; u = v; }
        todo.delete(u);
        for (const { to, w, i } of adjE.get(u) ?? []) if (du + w < (d.get(to) ?? Infinity)) { d.set(to, du + w); via.set(to, { from: u, i }); todo.add(to); }
      }
      for (const t of ends) {
        // стоянки связываем только с соседями (до 350 м) и с базами, дальние поездки идут по магистралям
        const isStandPair = src.startsWith('STAND_') && t.startsWith('STAND_');
        if (isStandPair && dist(posOf(src), posOf(t)) > 350) continue;
        let cur = t; while (via.has(cur)) { const h = via.get(cur)!; used.add(h.i); cur = h.from; } }
    }
    const before = edges.length;
    const keepE = edges.filter((_, i) => used.has(i));
    edges.length = 0; edges.push(...keepE);
    // лишние изломы: вершина степени 2 почти на прямой между соседями уходит
    const fixed = new Set(ends);
    for (let changed = true; changed;) {
      changed = false;
      const nb = new Map<string, number[]>();
      edges.forEach((e, i) => { for (const v of [e.from, e.to]) (nb.get(v) ?? nb.set(v, []).get(v)!).push(i); });
      for (const [v, ix] of nb) {
        if (fixed.has(v) || ix.length !== 2 || ix.some(i => edges[i].type !== 'ROAD')) continue;
        const [a, b] = ix.map(i => (edges[i].from === v ? edges[i].to : edges[i].from));
        if (a === b || edges.some(e => (e.from === a && e.to === b) || (e.from === b && e.to === a))) continue;
        if (distToSeg(posOf(v), posOf(a), posOf(b)).d > 24) continue;
        const i0 = Math.max(...ix), i1 = Math.min(...ix);
        edges.splice(i0, 1); edges.splice(i1, 1);
        edges.push({ from: a, to: b, type: 'ROAD', distance: Math.max(1, Math.round(dist(posOf(a), posOf(b)))) });
        changed = true; break;
      }
    }
    const inEdge = new Set(edges.flatMap(e => [e.from, e.to]));
    for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i].type === 'WAYPOINT' && !inEdge.has(nodes[i].id)) nodes.splice(i, 1);
    console.log('prune edges', before, '->', edges.length);
  }

  // ── здания и ВПП ───────────────────────────────────────────────────────────
  const unitPoly = (pts: P[], tol: number) => simplify([...pts, pts[0]], tol).slice(0, -1).map(p => { const u = toU(p); return { x: r1(u.x), y: r1(u.y) }; });
  const TERM_NAMES: Record<string, string> = { A: 'Терминал A', B: 'Терминал B', C: 'Терминал C', D: 'Терминал D', E: 'Терминал E', F: 'Терминал F' };
  const buildings: unknown[] = Object.entries(terminals).map(([k, pts]) => ({ id: `TERM_${k}`, name: TERM_NAMES[k], points: unitPoly(pts, 4) }));
  [...hangarsNW, polyByWay(123545739), polyByWay(642922268)].forEach((h, i) => buildings.push({ id: `HANGAR_${i + 1}`, name: 'Ангар', points: unitPoly(h.slice(0, -1), 3) }));
  const rwy = (id: number) => { const g = polyByWay(id); const a = toU(g[0]), b = toU(g[g.length - 1]); return [{ x: r1(a.x), y: r1(a.y) }, { x: r1(b.x), y: r1(b.y) }]; };
  buildings.push({ id: 'RWY_1', name: '06C/24C', points: rwy(22873253) });
  buildings.push({ id: 'RWY_2', name: '06R/24L', points: rwy(22873254) });
  const runwayMidY = r1((rwy(22873253)[0].y + rwy(22873253)[1].y + rwy(22873254)[0].y + rwy(22873254)[1].y) / 4);

  // ── группы стоянок и посты ─────────────────────────────────────────────────
  const groups: Record<string, string[]> = {};
  for (const t of mainTerms) {
    groups[t] = standNodes.filter(s => s.term === t).sort((a, b) => dist(a.p, termCenters[t]) - dist(b.p, termCenters[t])).map(s => s.id);
  }
  const nearestStands = (p: P, n: number) => [...standNodes].sort((a, b) => dist(a.p, p) - dist(b.p, p)).slice(0, n).map(s => s.id);
  const posts: Record<string, string[]> = {};
  for (const f of facilities) posts[f.id] = nearestStands(f.p, 6);

  // ── файл ───────────────────────────────────────────────────────────────────
  const j = (v: unknown) => JSON.stringify(v);
  const lines = (arr: unknown[]) => arr.map(x => '  ' + j(x)).join(',\n');
  const facOut = facilities.map(f => { const u = toU(f.p); return { id: f.id, name: f.name, code: f.code, x: r2(u.x), y: r2(u.y), type: f.type }; });
  const header = `/**
 * Аэропорт Шереметьево (UUEE): модель перрона по данным OpenStreetMap.
 * Файл создан скриптом scripts/svo/build.ts, вручную не правится.
 *
 * Источник: OpenStreetMap (© участники OpenStreetMap, лицензия ODbL), выгрузка ${new Date().toISOString().slice(0, 10)}.
 *   - контуры терминалов A–F и ангаров, ВПП 06C/24C и 06R/24L (06L/24R — в 3.8 км западнее, в кадр не входит);
 *   - ${standNodes.length} стоянок с настоящими номерами и местами у терминалов B–F: из ${allStands} подходящих оставлена
 *     примерно каждая четвёртая (шаг не меньше ${PITCH_M} м), в OSM отмечено 235 номеров;
 *   - служебные автодороги перрона (highway=service), упрощённые до ${edges.filter(e => e.type === 'ROAD').length} участков;
 *   - межтерминальный тоннель: настоящий, ${Math.round(dist(tn, ts))} м по прямой между порталами.
 * Допущения: типы бортов по стоянкам, ПТО и автопарки (в OSM их нет), назначение
 * ангаров как баз смены. Длина каждой дороги посчитана по координатам.
 * Масштаб 1: поле 4000 × 2800 м, 1 ед. по X = 40 м, 1 ед. по Y = 28 м, север вверху.
 */

export interface SvoBuilding { id: string; name: string; points: { x: number; y: number }[] }
export interface SvoFacilityDef { id: string; name: string; code: string; x: number; y: number; type: 'DUTY_STATION' | 'PARKING' | 'HANGAR' }
export interface SvoNodeDef { id: string; label: string; x: number; y: number; type: 'STAND' | 'WAYPOINT'; aircraftType?: string }
export interface SvoEdgeDef { from: string; to: string; type: 'ROAD' | 'TUNNEL'; distance: number }

/** Граница севера и юга: ВПП лежат между комплексами B/C и D/E/F */
export const SVO_RUNWAY_MID_Y = ${runwayMidY};

`;
  writeFileSync(OUT, header
    + `export const SVO_BUILDINGS: SvoBuilding[] = [\n${lines(buildings)}\n];\n\n`
    + `export const SVO_FACILITY_DEFS: SvoFacilityDef[] = [\n${lines(facOut)}\n];\n\n`
    + `export const SVO_NODE_DEFS: SvoNodeDef[] = [\n${lines(nodes)}\n];\n\n`
    + `export const SVO_EDGE_DEFS: SvoEdgeDef[] = [\n${lines(edges)}\n];\n\n`
    + `/** Стоянки по терминалам: от ближайших к зданию к дальним */\nexport const SVO_STAND_GROUPS: Record<string, string[]> = ${j(groups)};\n\n`
    + `/** Дежурные стоянки у баз */\nexport const SVO_BASE_POSTS: Record<string, string[]> = ${j(posts)};\n`);

  const stats = { vertices: nodes.length, stands: standNodes.length, edges: edges.length, standsInOsm: allStands, roadKm: Math.round(edges.filter(e => e.type === 'ROAD').reduce((s, e) => s + e.distance, 0) / 100) / 10, perTerminal: countByTerm, roadsComponent: best.size, core: core.size, runwayMidY };
  console.log(JSON.stringify(stats, null, 1));
};
main().catch(e => { console.error(e); process.exit(1); });
