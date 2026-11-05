/**
 * ============================================================================
 * МОДЕЛЬ ЛЮБОГО АЭРОПОРТА ИЗ OPENSTREETMAP (как у Шереметьево)
 * ----------------------------------------------------------------------------
 * Те же правила, что у сборки Шереметьево (scripts/svo/build.ts), но без знания
 * о конкретном аэропорте: на вход — выгрузка Overpass (`out geom`), на выход —
 *   - схема для маршрутов: стоянки, служебные дороги, базы смены (`AirportElement`,
 *     `AirportConnection`, как у своего полигона);
 *   - оформление карты: перроны, оси рулёжек, здания у перрона и разметка каждой
 *     стоянки (линия заруливания, курс носа, узкий/широкий борт);
 *   - отчёт: что найдено, что достроено по допущениям, чего в OSM не хватает.
 *
 * Правила дорог (как у Шереметьево): только highway=service у перрона, ни одного
 * участка через ВПП (кроме тоннелей) и сквозь здания; мелкие куски пристыковываются
 * к основной сети; стоянка подключается к ближайшей дороге, а не к чужому съезду;
 * лишние проезды, по которым не идёт ни один кратчайший путь, убираются.
 * Если служебных дорог в OSM нет, маршруты строятся по рулёжкам — отчёт об этом говорит.
 *
 * Кадр карты — 4000 × 2800 м без сжатия (1 ед. по X = 40 м, по Y = 28 м), поэтому
 * время в пути считается в настоящих метрах. Перрон крупнее кадра обрезается
 * по самому плотному участку стоянок, и отчёт называет, сколько стоянок не вошло.
 * Модуль чистый: без React и сети. Данные © участники OpenStreetMap, ODbL.
 * ============================================================================
 */
import type { AirportConnection, AirportElement } from '../types';

type P = { x: number; y: number };

export interface OverpassGeomElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  tags?: Record<string, string>;
  geometry?: Array<{ lat: number; lon: number } | null>;
  members?: Array<{ type: string; role?: string; geometry?: Array<{ lat: number; lon: number } | null> }>;
}
export interface OverpassGeomResponse {
  elements: OverpassGeomElement[];
  osm3s?: { timestamp_osm_base?: string };
}

/** Разметка стоянки в единицах карты: где центр борта при импорте, курс носа, линия заруливания */
export interface DecorStand { x: number; y: number; heading: number; wide: boolean; lead: P[] }

/** Оформление карты настоящего аэродрома (единицы карты 0..100) */
export interface AirfieldDecor {
  /** Название аэропорта: вместо «Свой полигон» в шапке */
  name?: string;
  aprons: P[][];
  taxiways: P[][];
  context: P[][];
  stands: Record<string, DecorStand>;
  /**
   * ВПП целиком, с настоящей шириной (м), по id элемента RUNWAY: в схеме полоса обрезана краем кадра
   * (точки схемы в пределах 0..100), а на карте видна до торцов, как у Шереметьево
   */
  runways?: Record<string, { a: P; b: P; width: number }>;
}

export type CheckLevel = 'ok' | 'warn' | 'error';
export interface ImportCheck { level: CheckLevel; text: string }

export interface AirportImportReport {
  name: string;
  icao: string;
  iata: string;
  /** Дата снимка OSM */
  snapshot: string;
  counts: {
    standsInOsm: number;
    stands: number;
    terminals: number;
    hangars: number;
    roadKm: number;
    edges: number;
    aprons: number;
    taxiways: number;
  };
  /** Маршруты построены по рулёжкам: служебных дорог в OSM нет */
  taxiwayRouting: boolean;
  checks: ImportCheck[];
}

export interface AirportModel {
  elements: AirportElement[];
  connections: AirportConnection[];
  decor: AirfieldDecor;
  report: AirportImportReport;
}

// ── числа правил ─────────────────────────────────────────────────────────────
/** Кадр карты, м */
const FRAME_W = 4000, FRAME_H = 2800;
const MPU_X = 40, MPU_Y = 28;
/** Половина длины фюзеляжа: от носа до центра борта, м */
const HALF_NARROW = 19, HALF_WIDE = 33;
/** Наименьшее расстояние между центрами соседних бортов у достроенных стоянок, м */
const MIN_PITCH = 38;
/** Широкий борт, если сосед не ближе, м */
const WIDE_GAP = 62;
/** База и автопарк не ближе этого к центру любого борта, м */
const BASE_CLEAR = 110;
/** Съезд от борта к дороге не длиннее, м */
const STAND_ATTACH_M = 180;
/** Дорога не ближе к краю ВПП, м */
const RUNWAY_CLEAR = 30;

/** Типы бортов: OSM не знает, кто стоит на стоянке, поэтому это допущение (узкий / широкий по месту) */
const NARROW = ['Airbus A320-200', 'Airbus A321-200', 'Boeing 737-800', 'Superjet 100', 'Airbus A320neo'];
const WIDE = ['Airbus A330-300', 'Boeing 777-300ER', 'Airbus A350-900'];

// ── геометрия ────────────────────────────────────────────────────────────────
const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);
function distToSeg(p: P, a: P, b: P): { d: number; t: number; q: P } {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  const q = { x: a.x + t * dx, y: a.y + t * dy };
  return { d: dist(p, q), t, q };
}
const cross = (o: P, a: P, b: P) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
function segsCross(a: P, b: P, c: P, d: P): boolean {
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
  return ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9));
}
const segSegDist = (a: P, b: P, c: P, d: P) => (segsCross(a, b, c, d) ? 0
  : Math.min(distToSeg(a, c, d).d, distToSeg(b, c, d).d, distToSeg(c, a, b).d, distToSeg(d, a, b).d));
function inPoly(p: P, poly: P[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    if ((poly[i].y > p.y) !== (poly[j].y > p.y) && p.x < ((poly[j].x - poly[i].x) * (p.y - poly[i].y)) / (poly[j].y - poly[i].y) + poly[i].x) c = !c;
  }
  return c;
}
function distToPoly(p: P, poly: P[]): number {
  if (inPoly(p, poly)) return 0;
  let m = Infinity;
  for (let i = 0; i < poly.length; i++) m = Math.min(m, distToSeg(p, poly[i], poly[(i + 1) % poly.length]).d);
  return m;
}
function segThroughPoly(a: P, b: P, poly: P[]): boolean {
  if (inPoly({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, poly)) return true;
  for (let i = 0; i < poly.length; i++) if (segsCross(a, b, poly[i], poly[(i + 1) % poly.length])) return true;
  return false;
}
function simplify(pts: P[], tol: number): P[] {
  if (pts.length < 3) return pts;
  const a = pts[0], b = pts[pts.length - 1];
  let idx = -1, max = 0;
  for (let i = 1; i < pts.length - 1; i++) { const d = distToSeg(pts[i], a, b).d; if (d > max) { max = d; idx = i; } }
  if (max <= tol) return [a, b];
  return [...simplify(pts.slice(0, idx + 1), tol).slice(0, -1), ...simplify(pts.slice(idx), tol)];
}
const area = (pts: P[]) => Math.abs(pts.reduce((s, p, i) => s + p.x * pts[(i + 1) % pts.length].y - pts[(i + 1) % pts.length].x * p.y, 0)) / 2;
function centroid(pts: P[]): P {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length], f = p.x * q.y - q.x * p.y;
    a += f; cx += (p.x + q.x) * f; cy += (p.y + q.y) * f;
  }
  if (Math.abs(a) < 1e-9) return { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length };
  return { x: cx / (3 * a), y: cy / (3 * a) };
}
/** Отрезок, обрезанный рамкой [lo, hi]² (Лианг — Барски); null — целиком снаружи */
function clipSegment(a: P, b: P, lo: number, hi: number): [P, P] | null {
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - lo], [dx, hi - a.x], [-dy, a.y - lo], [dy, hi - a.y]] as const) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  return [{ x: a.x + t0 * dx, y: a.y + t0 * dy }, { x: a.x + t1 * dx, y: a.y + t1 * dy }];
}
const polyLen = (pts: P[]) => pts.reduce((s, p, i) => (i ? s + dist(pts[i - 1], p) : 0), 0);
/** Кольца из разрозненных линий внешнего контура мультиполигона */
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
        const w = pool[i], head = key(ring[0]), tail = key(ring[ring.length - 1]);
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

/** Дейкстра по графу «ключ → (сосед → длина)» */
function dijkstra(adj: Map<string, Map<string, number>>, src: string) {
  const d = new Map<string, number>([[src, 0]]);
  const prev = new Map<string, string>();
  const heap: [number, string][] = [[0, src]];
  const push = (x: [number, string]) => {
    heap.push(x);
    let i = heap.length - 1;
    while (i > 0) { const pi = (i - 1) >> 1; if (heap[pi][0] <= heap[i][0]) break; [heap[pi], heap[i]] = [heap[i], heap[pi]]; i = pi; }
  };
  const pop = () => {
    const top = heap[0]; const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]]; i = m;
      }
    }
    return top;
  };
  while (heap.length) {
    const [du, u] = pop();
    if (du > (d.get(u) ?? Infinity)) continue;
    for (const [v, w] of adj.get(u) ?? []) {
      const alt = du + w;
      if (alt < (d.get(v) ?? Infinity)) { d.set(v, alt); prev.set(v, u); push([alt, v]); }
    }
  }
  return { d, prev };
}

/** Буквы терминалов латиницей: в OSM бывает кириллическая «А», а номер «A27» диспетчер набирает и называет латиницей */
const CYR_TO_LAT: Record<string, string> = { А: 'A', В: 'B', С: 'C', Д: 'D', Е: 'E', Ф: 'F', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', Т: 'T', Х: 'X' };
const latinLetters = (s: string) => s.replace(/[АВСДЕФКМНОРТХ]/g, ch => CYR_TO_LAT[ch]);

/** «Терминал B», «Внуково-2»: короткая подпись здания для карты */
export function shortTerminalName(name: string): string {
  const s = name.replace(/\s+/g, ' ').trim().replace(/^(?:аэропорт|airport)\s+/i, '');
  const letter = s.match(/(?:терминал|terminal)\s+([A-Za-zА-Яа-яЁё0-9-]{1,4})\s*$/i) ?? s.match(/^(?:терминал|terminal)\s+([A-Za-zА-Яа-яЁё0-9-]{1,4})(?![A-Za-zА-Яа-я])/i);
  if (letter) return `Терминал ${latinLetters(letter[1].toUpperCase())}`;
  const quoted = s.match(/[«"]([^»"]{2,24})[»"]/);
  if (quoted) return quoted[1];
  return s.length > 26 ? `${s.slice(0, 25)}…` : s;
}

/** «Международный аэропорт «Кольцово» имени Акинфия Демидова» → «Кольцово»: название встаёт в шапку */
export function shortAirportName(name: string): string {
  const s = name.replace(/\s+/g, ' ').trim();
  const quoted = s.match(/[«"]([^»"]{2,30})[»"]/);
  if (quoted) return quoted[1];
  return s.replace(/^(?:международный\s+)?аэропорт\s+/i, '').replace(/\s+(?:имени|им\.)\s.*$/i, '').trim() || s;
}

/**
 * Модель аэропорта из выгрузки Overpass (`out geom`). Бросает ошибку, только если
 * строить не из чего (нет стоянок или дорог совсем); всё остальное — пункты отчёта.
 */
export function buildAirportModel(osm: OverpassGeomResponse, code = ''): AirportModel {
  const els = osm.elements ?? [];
  const checks: ImportCheck[] = [];
  const aerodrome = els.find(e => e.tags?.aeroway === 'aerodrome');
  const at = aerodrome?.tags ?? {};
  const icao = at.icao || (code.length === 4 ? code : '');
  const iata = at.iata || (code.length === 3 ? code : '');
  const name = shortAirportName(at['name:ru'] || at.name || at['name:en'] || icao || iata || code);

  // Проекция: метры от центра всех линий аэродрома
  let lat0 = 0, lon0 = 0, nGeo = 0;
  for (const e of els) for (const g of e.geometry ?? []) if (g) { lat0 += g.lat; lon0 += g.lon; nGeo++; }
  if (!nGeo) throw new Error(`В OpenStreetMap нет геометрии аэродрома ${code || ''}`.trim());
  lat0 /= nGeo; lon0 /= nGeo;
  const kx = Math.cos((lat0 * Math.PI) / 180) * 111320, ky = 110540;
  const toM = (lat: number, lon: number): P => ({ x: (lon - lon0) * kx, y: (lat0 - lat) * ky });
  const geomOf = (e: { geometry?: Array<{ lat: number; lon: number } | null> }): P[] =>
    (e.geometry ?? []).filter((g): g is { lat: number; lon: number } => !!g).map(g => toM(g.lat, g.lon));
  const closedRing = (g: P[]) => (g.length > 3 && dist(g[0], g[g.length - 1]) < 0.5 ? g.slice(0, -1) : null);
  const outerRings = (rel: OverpassGeomElement): P[][] => {
    const parts = (rel.members ?? []).filter(m => m.type === 'way' && m.role !== 'inner' && m.geometry).map(m => geomOf(m));
    const closed = parts.map(closedRing).filter((r): r is P[] => !!r);
    return [...closed, ...ringsFrom(parts.filter(g => !closedRing(g)))];
  };
  const ways = els.filter(e => e.type === 'way');
  const tag = (e: OverpassGeomElement, k: string) => e.tags?.[k];

  // ── ВПП, рулёжки, перроны ────────────────────────────────────────────────
  const runways = ways.filter(w => tag(w, 'aeroway') === 'runway').map(w => {
    const g = geomOf(w);
    return { ref: String(tag(w, 'ref') ?? ''), a: g[0], b: g[g.length - 1], width: Number(tag(w, 'width')) || 60 };
  }).filter(r => r.a && r.b && dist(r.a, r.b) > 300);
  const nearRunway = (a: P, b: P) => runways.some(r => segSegDist(a, b, r.a, r.b) < r.width / 2 + RUNWAY_CLEAR);
  /**
   * Дорога пересекает полосу или идёт вдоль неё. За торцом можно: периметровая дорога огибает ВПП
   * у торца, и только по ней перроны по разные стороны полосы связаны (Сочи)
   */
  const acrossRunway = (a: P, b: P) => runways.some(r => {
    const L = dist(r.a, r.b), cut = Math.min(L / 2 - 1, r.width / 2 + RUNWAY_CLEAR);
    const ux = (r.b.x - r.a.x) / L, uy = (r.b.y - r.a.y) / L;
    const ra = { x: r.a.x + ux * cut, y: r.a.y + uy * cut }, rb = { x: r.b.x - ux * cut, y: r.b.y - uy * cut };
    return segSegDist(a, b, ra, rb) < r.width / 2 + RUNWAY_CLEAR;
  });

  const twRaw = ways.filter(w => tag(w, 'aeroway') === 'taxiway' || tag(w, 'aeroway') === 'taxilane').map(w => geomOf(w)).filter(g => g.length >= 2);
  const twKey = (p: P) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
  const twUse = new Map<string, number>();
  for (const g of twRaw) for (const p of g) twUse.set(twKey(p), (twUse.get(twKey(p)) ?? 0) + 1);
  // упрощаем кусками между развилками: общая точка двух рулёжек остаётся, сеть не рвётся
  const taxiways = twRaw.map(g => {
    const out: P[] = [g[0]];
    let from = 0;
    for (let i = 1; i < g.length; i++) {
      if (i === g.length - 1 || (twUse.get(twKey(g[i])) ?? 0) > 1) { out.push(...simplify(g.slice(from, i + 1), 1.5).slice(1)); from = i; }
    }
    return out;
  });
  const aprons: P[][] = [
    ...ways.filter(w => tag(w, 'aeroway') === 'apron').map(w => closedRing(geomOf(w))).filter((r): r is P[] => !!r),
    ...els.filter(e => e.type === 'relation' && tag(e, 'aeroway') === 'apron').flatMap(outerRings)
  ].filter(r => area(r) > 500);

  // ── здания ───────────────────────────────────────────────────────────────
  const isTerminal = (e: OverpassGeomElement) => tag(e, 'aeroway') === 'terminal' || tag(e, 'building') === 'terminal';
  const terminalsRaw: { name: string; rings: P[][] }[] = [];
  for (const e of els.filter(isTerminal)) {
    const rings = (e.type === 'relation' ? outerRings(e) : [closedRing(geomOf(e))].filter((r): r is P[] => !!r)).filter(r => area(r) > 300);
    if (rings.length) terminalsRaw.push({ name: shortTerminalName(tag(e, 'name:ru') || tag(e, 'name') || ''), rings });
  }
  // одно здание бывает и линией, и отношением: одинаковые контуры — один раз
  const terminals: { name: string; rings: P[][] }[] = [];
  for (const t of terminalsRaw.sort((a, b) => area(b.rings[0]) - area(a.rings[0]))) {
    const rings = t.rings.filter(r => !terminals.some(o => o.rings.some(q => dist(centroid(q), centroid(r)) < 15 && Math.abs(area(q) - area(r)) < 0.1 * area(r))));
    if (rings.length) terminals.push({ name: t.name, rings });
  }
  const termPolys = terminals.flatMap(t => t.rings);
  const termWayIds = new Set(els.filter(isTerminal).map(e => e.id));
  const hangars = ways.filter(w => (tag(w, 'aeroway') === 'hangar' || tag(w, 'building') === 'hangar') && !termWayIds.has(w.id))
    .map(w => ({ id: w.id, name: tag(w, 'name') || 'Ангар', ring: closedRing(geomOf(w)) }))
    .filter((h): h is { id: number; name: string; ring: P[] } => !!h.ring && area(h.ring) > 400);
  const hangarIds = new Set(hangars.map(h => h.id));
  const nearApron = (p: P, m: number) => aprons.some(a => distToPoly(p, a) <= m);
  const others = ways.filter(w => tag(w, 'building') && !hangarIds.has(w.id) && !termWayIds.has(w.id))
    .map(w => closedRing(geomOf(w)))
    .filter((r): r is P[] => !!r && area(r) > 60 && nearApron(centroid(r), 450));
  const solids = [...termPolys, ...hangars.map(h => h.ring), ...others];

  // ── стоянки ──────────────────────────────────────────────────────────────
  const twSegs: [P, P][] = taxiways.flatMap(t => t.slice(1).map((p, i) => [t[i], p] as [P, P]));
  const toTaxiway = (p: P) => { let m = Infinity; for (const [a, b] of twSegs) m = Math.min(m, distToSeg(p, a, b).d); return m; };
  const nearestTaxiPoint = (p: P) => { let best = { d: Infinity, q: p }; for (const [a, b] of twSegs) { const r = distToSeg(p, a, b); if (r.d < best.d) best = { d: r.d, q: r.q }; } return best; };
  /** Номер места: «27», «51A», «A12»; у гейтов бывает «26;26A» — берём первый */
  const refOf = (r: string | undefined) => {
    const v = r ? latinLetters(r.split(/[;,]/)[0].trim().toUpperCase()) : undefined;
    return v && /^[A-Za-zА-Яа-я]?\d{1,3}[A-Za-zА-Яа-я]?$/.test(v) ? v : null;
  };
  const okRef = (r: string | undefined): r is string => refOf(r) !== null;
  const ppWays = ways.filter(w => tag(w, 'aeroway') === 'parking_position').map(w => ({ ref: refOf(tag(w, 'ref')) ?? undefined, g: geomOf(w) })).filter(w => w.g.length >= 2);
  const orient = (g: P[]) => (toTaxiway(g[0]) > toTaxiway(g[g.length - 1]) ? [...g].reverse() : g);
  // Номера повторяются на разных перронах (во Внукове 25–31 есть и у терминала A, и у деловой авиации):
  // одно место — это тот же номер ближе 150 м
  type Raw = { ref: string; lead: P[]; nose: P; synthetic?: boolean };
  const raws: Raw[] = [];
  const sameRef = (ref: string, p: P, m = 150) => raws.find(r => r.ref === ref && dist(r.nose, p) < m);
  for (const w of ppWays) {
    if (!w.ref) continue;
    const lead = orient(w.g);
    const nose = lead[lead.length - 1];
    const prev = sameRef(w.ref, nose);
    if (prev) { if (polyLen(prev.lead) < polyLen(lead)) Object.assign(prev, { lead, nose }); continue; }
    raws.push({ ref: w.ref, lead, nose });
  }
  const unnamed = ppWays.filter(w => !okRef(w.ref)).map(w => orient(w.g));
  const usedUnnamed = new Set<number>();
  /** Стоянка у стены здания без своей линии: борт поперёк стены, нос в 12 м от неё */
  const atWall = (gp: P): { lead: P[]; nose: P } | null => {
    let edge: { q: P; a: P; b: P; ring: P[] } | null = null, best = 0;
    for (const r of termPolys) for (let i = 0; i < r.length; i++) {
      const a = r[i], b = r[(i + 1) % r.length], t = distToSeg(gp, a, b), len = dist(a, b);
      if (t.d < 40 && len > best) { best = len; edge = { q: t.q, a, b, ring: r }; }
    }
    if (!edge) return null;
    const el = dist(edge.a, edge.b) || 1;
    let nx = -(edge.b.y - edge.a.y) / el, ny = (edge.b.x - edge.a.x) / el;
    if (inPoly({ x: edge.q.x + nx * 3, y: edge.q.y + ny * 3 }, edge.ring)) { nx = -nx; ny = -ny; }
    if (solids.some(sp => inPoly({ x: edge!.q.x + nx * 31, y: edge!.q.y + ny * 31 }, sp))) { nx = -nx; ny = -ny; }
    if (solids.some(sp => inPoly({ x: edge!.q.x + nx * 31, y: edge!.q.y + ny * 31 }, sp))) return null;
    const nose = { x: edge.q.x + nx * 12, y: edge.q.y + ny * 12 };
    return { lead: [{ x: nose.x + nx * 70, y: nose.y + ny * 70 }, nose], nose };
  };
  // Гейты и точки-стоянки с номером без своей линии: ближайшая безымянная линия, стена пирса или заезд с рулёжки
  const pointStands = els.filter(e => e.type === 'node' && (tag(e, 'aeroway') === 'gate' || tag(e, 'aeroway') === 'parking_position') && okRef(tag(e, 'ref')));
  for (const e of pointStands) {
    const ref = refOf(tag(e, 'ref'))!;
    if (e.lat === undefined || e.lon === undefined) continue;
    const gp = toM(e.lat, e.lon);
    if (sameRef(ref, gp, 200)) continue;
    const wall = termPolys.some(r => distToPoly(gp, r) < 20);
    let bi = -1, bd = wall ? 0 : 55;
    unnamed.forEach((g, i) => { const d = dist(g[g.length - 1], gp); if (!usedUnnamed.has(i) && d < bd) { bd = d; bi = i; } });
    if (bi >= 0) {
      usedUnnamed.add(bi);
      raws.push({ ref, lead: unnamed[bi], nose: unnamed[bi][unnamed[bi].length - 1], synthetic: true });
      continue;
    }
    const w = atWall(gp);
    if (w) { raws.push({ ref, ...w, synthetic: true }); continue; }
    // отдельная стоянка на перроне: заезд с ближайшей рулёжки, нос от неё
    if (tag(e, 'aeroway') === 'parking_position') {
      const tq = nearestTaxiPoint(gp);
      if (tq.d > 25 && tq.d < 300) raws.push({ ref, lead: [tq.q, gp], nose: gp, synthetic: true });
    }
  }
  const standsInOsm = raws.length;
  // Безымянные линии разметки: запасная линия уже учтённого места (нос рядом) — пропускаем,
  // отдельное место — нумеруем «М1», «М2»… с запада на восток, чтобы его можно было назвать
  const autoRaw: Raw[] = [];
  unnamed.map((g, i) => ({ g, i })).filter(({ i }) => !usedUnnamed.has(i))
    .sort((a, b) => polyLen(b.g) - polyLen(a.g))
    .forEach(({ g }) => {
      const nose = g[g.length - 1];
      if (raws.some(r => dist(r.nose, nose) < 45) || autoRaw.some(r => dist(r.nose, nose) < 40)) return;
      autoRaw.push({ ref: '', lead: g, nose });
    });
  // Удалённые места часто нарисованы не линией стоянки, а тупиковым отростком рулёжки внутри перрона
  // (так в Пулково): конец отростка — нос, сам отросток от развилки — линия заруливания
  if (aprons.length) for (const g of twRaw) {
    for (const end of [0, g.length - 1]) {
      if ((twUse.get(twKey(g[end])) ?? 0) !== 1) continue;
      const path = end === 0 ? [...g].reverse() : g;
      let j = path.length - 2;
      while (j > 0 && (twUse.get(twKey(path[j])) ?? 0) < 2) j--;
      const stub = path.slice(j);
      const len = polyLen(stub), nose = stub[stub.length - 1];
      if (len < 25 || len > 150 || !aprons.some(a => inPoly(nose, a))) continue;
      if (raws.some(r => dist(r.nose, nose) < 45) || autoRaw.some(r => dist(r.nose, nose) < 40)) continue;
      autoRaw.push({ ref: '', lead: stub, nose });
    }
  }
  // временный номер; настоящий «М1…» — по порядку среди вошедших на карту, в конце сборки
  autoRaw.forEach((r, i) => { r.ref = `М${i + 1}`; r.synthetic = true; raws.push(r); });

  type Stand = { ref: string; nose: P; lead: P[]; heading: number; center: P; wide: boolean; synthetic?: boolean; aircraftType: string; id: string };
  const all: Stand[] = [];
  for (const { ref, ...s } of raws) {
    let k = s.lead.length - 2;
    while (k > 0 && dist(s.lead[k], s.nose) < 25) k--;
    const from = s.lead[Math.max(0, k)];
    // стоянки вертолётов и малой авиации вдали от перронов — не наш перрон
    if (aprons.length && !nearApron(s.nose, 60)) continue;
    all.push({ ref, nose: s.nose, lead: s.lead, synthetic: s.synthetic, heading: Math.atan2(s.nose.y - from.y, s.nose.x - from.x), center: s.nose, wide: false, aircraftType: '', id: '' });
  }
  const refNum = (r: string) => Number(r.replace(/\D/g, '')) || 0;
  const isAuto = (r: string) => /^М\d+$/.test(r);
  // Кто важнее, когда места накладываются: линия с номером, затем вариант с буквой («71A» внутри
  // широкой «71» — MARS), затем номер от гейта без линии, последним — безымянная линия
  const rank = (s: Stand) => (isAuto(s.ref) ? 3 : s.synthetic ? 2 : /\d[A-Z]$/.test(s.ref) ? 1 : 0);
  all.sort((a, b) => rank(a) - rank(b) || refNum(a.ref) - refNum(b.ref) || a.ref.localeCompare(b.ref));
  const centerAt = (s: Stand, half: number) => ({ x: s.nose.x - Math.cos(s.heading) * half, y: s.nose.y - Math.sin(s.heading) * half });
  /**
   * Борта двух мест накладываются: прямоугольники узкого борта (A320: 38 × 36 м, крылья с допуском —
   * соседние места бывают теснее размаха) пересекаются. Тогда это одно место с запасной разметкой,
   * а не два: на карте два силуэта внахлёст, и вызов на «второе» место некуда поставить
   */
  const OVER_L = HALF_NARROW, OVER_W = 15;
  const overlaps = (a: Stand, b: Stand) => {
    const ca = centerAt(a, HALF_NARROW), cb = centerAt(b, HALF_NARROW);
    if (dist(ca, cb) > 2 * Math.hypot(OVER_L, OVER_W)) return false;
    const axes = [a.heading, a.heading + Math.PI / 2, b.heading, b.heading + Math.PI / 2].map(t => ({ x: Math.cos(t), y: Math.sin(t) }));
    const half = (s: Stand, ax: P) => OVER_L * Math.abs(Math.cos(s.heading) * ax.x + Math.sin(s.heading) * ax.y)
      + OVER_W * Math.abs(-Math.sin(s.heading) * ax.x + Math.cos(s.heading) * ax.y);
    return axes.every(ax => Math.abs((cb.x - ca.x) * ax.x + (cb.y - ca.y) * ax.y) < half(a, ax) + half(b, ax));
  };
  const deduped: Stand[] = [];
  for (const s of all) {
    const c = centerAt(s, HALF_NARROW);
    // два номера из OSM без буквы — два места, даже тесных (веер у пирса, места под региональные борта)
    if (deduped.some(k => dist(k.nose, s.nose) < 12 || ((rank(k) || rank(s)) && overlaps(k, s))
      || ((k.synthetic || s.synthetic) && dist(centerAt(k, HALF_NARROW), c) < MIN_PITCH))) continue;
    deduped.push(s);
  }
  for (const s of deduped) {
    let nearest = Infinity;
    for (const o of deduped) if (o !== s) nearest = Math.min(nearest, dist(o.nose, s.nose));
    s.wide = nearest >= WIDE_GAP;
    s.center = centerAt(s, s.wide ? HALF_WIDE : HALF_NARROW);
  }
  if (deduped.length === 0) throw new Error(`В OpenStreetMap у ${name} нет стоянок с номерами — схему не из чего строить.`);

  // ── кадр 4000 × 2800 м по самому плотному участку стоянок ──────────────────
  // Стоянка у пассажирского терминала весит втрое больше: линейное ТО авиакомпании работает там,
  // а не на перроне деловой авиации, даже если у того больше номеров в OSM
  // (крупный терминал — не меньше трети площади самого большого: VIP и деловые терминалы малы)
  const termArea = (t: { rings: P[][] }) => t.rings.reduce((sum, r) => sum + area(r), 0);
  const maxTermArea = Math.max(0, ...terminals.map(termArea));
  const bigTermPolys = terminals.filter(t => termArea(t) >= 0.3 * maxTermArea).flatMap(t => t.rings);
  const weight = new Map(deduped.map(s => [s, bigTermPolys.some(r => distToPoly(s.nose, r) < 500) ? 3 : 1]));
  const inBox = (c: P, p: P, mx: number, my: number) => Math.abs(p.x - c.x) <= mx && Math.abs(p.y - c.y) <= my;
  let frameC = deduped[0].center, bestN = -1;
  for (const s of deduped) {
    const n = deduped.filter(o => inBox(s.center, o.center, FRAME_W / 2 - 250, FRAME_H / 2 - 200)).reduce((sum, o) => sum + weight.get(o)!, 0);
    if (n > bestN) { bestN = n; frameC = s.center; }
  }
  {
    const inside = deduped.filter(o => inBox(frameC, o.center, FRAME_W / 2 - 250, FRAME_H / 2 - 200));
    const xs = inside.map(s => s.center.x), ys = inside.map(s => s.center.y);
    frameC = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  }
  const inFrame = (p: P) => inBox(frameC, p, FRAME_W / 2, FRAME_H / 2);
  const framed = deduped.filter(s => inBox(frameC, s.center, FRAME_W / 2 - 150, FRAME_H / 2 - 120));
  const outOfFrame = deduped.length - framed.length;
  let ni = 0, wi = 0;
  // Повторяющийся номер получает букву ближайшего терминала («A27»), иначе — порядковый хвост («27-2»):
  // диспетчер называет стоянку голосом, и два «27» на карте не различить
  const dupRefs = new Set(framed.map(s => s.ref).filter((r, i, a) => a.indexOf(r) !== i));
  const letterNear = (p: P) => {
    let best: { letter: string; d: number } | null = null;
    for (const t of terminals) {
      const m = t.name.match(/^Терминал\s+(\S{1,3})$/);
      if (!m) continue;
      for (const r of t.rings) { const d = distToPoly(p, r); if (d < 600 && (!best || d < best.d)) best = { letter: m[1], d }; }
    }
    return best?.letter ?? '';
  };
  const usedLabels = new Set<string>();
  for (const s of framed) {
    s.aircraftType = s.wide ? WIDE[wi++ % WIDE.length] : NARROW[ni++ % NARROW.length];
    let label = dupRefs.has(s.ref) ? `${letterNear(s.nose)}${s.ref}` : s.ref;
    for (let k = 2; usedLabels.has(label); k++) label = `${s.ref}-${k}`;
    usedLabels.add(label);
    s.ref = label;
    // код аэропорта в идентификаторе: оформление одного аэропорта не приложится к схеме другого
    s.id = `${icao || iata || 'OSM'}_${label}`;
  }

  // ── сеть дорог ────────────────────────────────────────────────────────────
  const vpos = new Map<string, P>();
  const adj = new Map<string, Map<string, number>>();
  const tunnelEdge = new Set<string>();
  const ek = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const KEY = (p: P) => `${Math.round(p.x)},${Math.round(p.y)}`;
  const link = (a: string, b: string, w: number, tunnel = false) => {
    if (a === b) return;
    (adj.get(a) ?? adj.set(a, new Map()).get(a)!).set(b, w);
    (adj.get(b) ?? adj.set(b, new Map()).get(b)!).set(a, w);
    if (tunnel) tunnelEdge.add(ek(a, b));
  };
  const unlink = (a: string, b: string) => { adj.get(a)?.delete(b); adj.get(b)?.delete(a); };
  const addPoint = (p: P) => { const k = KEY(p); if (!vpos.has(k)) vpos.set(k, p); return k; };
  const airside = (p: P) => nearApron(p, 110) || framed.some(s => dist(s.center, p) < 260) || hangars.some(h => distToPoly(p, h.ring) < 200);
  let droppedRunway = 0, droppedSolid = 0;

  const addLines = (lines: Array<{ g: P[]; tunnel: boolean; covered: boolean; closed?: boolean }>, checkRunway: boolean) => {
    for (const { g, tunnel, covered, closed } of lines) {
      for (let i = 1; i < g.length; i++) {
        const a = g[i - 1], b = g[i];
        if (!inFrame(a) || !inFrame(b)) continue;
        if (!tunnel && !closed && (!airside(a) || !airside(b))) continue;
        if (checkRunway && !tunnel && acrossRunway(a, b)) { droppedRunway++; continue; }
        if (!tunnel && !covered && solids.some(s => segThroughPoly(a, b, s))) { droppedSolid++; continue; }
        link(addPoint(a), addPoint(b), dist(a, b), tunnel);
      }
    }
  };
  // Дороги лётного поля в OSM обычно закрыты для посторонних (access=no / private): в Сочи так размечены
  // и проезды вдоль стоянок, и периметровая дорога вокруг торцов ВПП — по ней перроны и связаны.
  // Закрытая дорога берётся и вдали от перрона; открытая — только у перронов, это может быть привокзальная площадь.
  // Проезды (driveway) тоже: в Сочи так размечены и полосы вдоль стоянок, и периметровая дорога
  const isRoad = (t: Record<string, string>) => t.highway === 'service' && t.service !== 'parking_aisle';
  const isClosed = (t: Record<string, string>) => t.access === 'no' || t.access === 'private';
  // дороги под навесом и зданиями (covered) не берём: на схеме они шли бы сквозь терминал
  const roadLines = ways.filter(w => w.tags && isRoad(w.tags) && w.tags.covered !== 'yes').map(w => ({
    g: geomOf(w),
    tunnel: w.tags!.tunnel === 'yes' || Number(w.tags!.layer) < 0,
    covered: w.tags!.covered === 'yes',
    closed: isClosed(w.tags!)
  }));
  addLines(roadLines, true);

  const components = () => {
    const seen = new Set<string>(); const out: string[][] = [];
    for (const k of adj.keys()) {
      if (seen.has(k)) continue;
      const comp: string[] = []; const st = [k]; seen.add(k);
      while (st.length) { const v = st.pop()!; comp.push(v); for (const n of adj.get(v)!.keys()) if (!seen.has(n)) { seen.add(n); st.push(n); } }
      out.push(comp);
    }
    return out;
  };
  const dropComp = (c: string[]) => { for (const k of c) { for (const n of [...adj.get(k)!.keys()]) unlink(k, n); adj.delete(k); } };
  /** Вес стоянок у куска сети (до 150 м): у пассажирского терминала втрое больше */
  const standsNear = (c: string[]) => {
    const pts = c.map(k => vpos.get(k)!);
    return framed.filter(s => pts.some(p => dist(p, s.center) < 150)).reduce((sum, s) => sum + weight.get(s)!, 0);
  };
  /** Основная сеть — кусок с наибольшим числом стоянок; остальные пристыковываются короткой перемычкой */
  const consolidate = (maxJoin: number) => {
    let comps = components().map(c => ({ c, n: standsNear(c) })).sort((a, b) => b.n - a.n || b.c.length - a.c.length);
    if (!comps.length) return { joins: 0, long: 0, lostStands: 0 };
    const main = new Set(comps[0].c);
    let joins = 0, long = 0, lostStands = 0;
    let changed = true;
    let rest = comps.slice(1).filter(x => {
      const useful = x.n > 0 || x.c.some(k => hangars.some(h => distToPoly(vpos.get(k)!, h.ring) < 150));
      if (!useful) dropComp(x.c);
      return useful;
    });
    for (const limit of [60, maxJoin]) {
      changed = true;
      while (changed) {
        changed = false;
        for (const x of rest) {
          let best: { a: string; b: string; d: number } | null = null;
          for (const a of x.c) {
            const pa = vpos.get(a)!;
            for (const b of main) {
              const pb = vpos.get(b)!, d = dist(pa, pb);
              if (d > limit || (best && d >= best.d)) continue;
              if (nearRunway(pa, pb) || solids.some(s => segThroughPoly(pa, pb, s))) continue;
              best = { a, b, d };
            }
          }
          if (best) {
            link(best.a, best.b, best.d);
            x.c.forEach(k => main.add(k));
            joins++; if (best.d > 60) long++;
            changed = true;
          }
        }
        rest = rest.filter(x => !x.c.some(k => main.has(k)));
      }
    }
    for (const x of rest) {
      const pts = x.c.map(k => vpos.get(k)!);
      lostStands += framed.filter(s => pts.some(p => dist(p, s.center) < 150)).length;
      dropComp(x.c);
    }
    comps = [];
    return { joins, long, lostStands };
  };
  let net = consolidate(250);

  /** Присоединяет точку к ближайшему отрезку дороги (разрезая его); null — нет допустимого съезда */
  const attach = (p: P, maxM: number, ignore: P[][] = []): { key: string; d: number } | null => {
    let best: { a: string; b: string; q: P; d: number } | null = null;
    for (const [a, ns] of adj) for (const b of ns.keys()) {
      if (a > b || /^[SF]:/.test(a) || /^[SF]:/.test(b) || tunnelEdge.has(ek(a, b))) continue;
      const pa = vpos.get(a)!, pb = vpos.get(b)!;
      const r = distToSeg(p, pa, pb);
      if (r.d > maxM || (best && r.d >= best.d)) continue;
      if (nearRunway(p, r.q) || solids.some(s => !ignore.includes(s) && segThroughPoly(p, r.q, s))) continue;
      best = { a, b, q: r.q, d: r.d };
    }
    if (!best) return null;
    const pa = vpos.get(best.a)!, pb = vpos.get(best.b)!;
    if (dist(best.q, pa) < 3) return { key: best.a, d: dist(p, pa) };
    if (dist(best.q, pb) < 3) return { key: best.b, d: dist(p, pb) };
    const k = addPoint(best.q);
    unlink(best.a, best.b);
    link(best.a, k, dist(pa, best.q)); link(k, best.b, dist(best.q, pb));
    return { key: k, d: best.d };
  };
  /** Расстояние от стоянки до ближайшего участка сети, м */
  const toNet = (p: P) => {
    let best = Infinity;
    for (const [a, ns] of adj) for (const b of ns.keys()) if (a < b) best = Math.min(best, distToSeg(p, vpos.get(a)!, vpos.get(b)!).d);
    return best;
  };
  /** Сколько (с весом) стоянок сеть подключит */
  const reach = () => framed.reduce((sum, s) => sum + (toNet(s.center) <= STAND_ATTACH_M ? weight.get(s)! : 0), 0);

  // Служебных дорог нет или они обрывочны: пробуем маршруты по рулёжкам и берём сеть, которая подключает больше
  let taxiwayRouting = false;
  const byRoads = adj.size >= 4 ? reach() : 0;
  if (byRoads < framed.reduce((sum, s) => sum + weight.get(s)!, 0) * 0.6) {
    const saved = { adj: new Map([...adj].map(([k, v]) => [k, new Map(v)])), vpos: new Map(vpos), tunnel: new Set(tunnelEdge), net, droppedRunway, droppedSolid };
    adj.clear(); vpos.clear(); tunnelEdge.clear();
    droppedRunway = 0; droppedSolid = 0;
    addLines(taxiways.map(g => ({ g, tunnel: false, covered: false })), false);
    net = consolidate(400);
    if (reach() > byRoads * 1.25) taxiwayRouting = true;
    else {
      adj.clear(); vpos.clear(); tunnelEdge.clear();
      saved.adj.forEach((v, k) => adj.set(k, v)); saved.vpos.forEach((v, k) => vpos.set(k, v)); saved.tunnel.forEach(k => tunnelEdge.add(k));
      ({ net, droppedRunway, droppedSolid } = saved);
    }
  }

  const standKey = new Map<string, string>();
  const connectors: number[] = [];
  const unattached: string[] = [];
  const separate: string[] = [];
  for (const s of framed) {
    const a = attach(s.center, STAND_ATTACH_M);
    if (!a) { (toNet(s.center) > 500 ? separate : unattached).push(s.ref); continue; }
    const k = `S:${s.id}`; vpos.set(k, s.center);
    link(k, a.key, Math.max(1, a.d)); standKey.set(s.id, k); connectors.push(a.d);
  }
  const placed = framed.filter(s => standKey.has(s.id));
  if (placed.length === 0) throw new Error(`У ${name} ни одна стоянка не подключается к дорогам — схему не из чего строить.`);

  // ── базы: ПТО и автопарк в «медиане» стоянок, у большого перрона — по частям ──
  const roadKeys = () => [...adj.keys()].filter(k => !/^[SF]:/.test(k));
  const fromStand = new Map(placed.map(s => [s, dijkstra(adj, standKey.get(s.id)!).d]));
  /** Путь на машине между стоянками, м */
  const road = (a: Stand, b: Stand) => fromStand.get(a)!.get(standKey.get(b.id)!) ?? Infinity;
  let groups: Stand[][] = [placed];
  let ma = placed[0], mb = placed[0], far = 0;
  for (const s of placed) for (const o of placed) { const d = road(s, o); if (d > far && d < Infinity) { far = d; ma = s; mb = o; } }
  if (far > 2500 && placed.length >= 20) {
    // две части перрона — по пути на машине (2-медоиды), а не по прямой: перроны по разные стороны ВПП,
    // связанные только периметром, получают каждый свою базу, как север и юг Шереметьево
    const medoid = (g: Stand[]) => {
      let best = g[0], bestSum = Infinity;
      for (const s of g) { const sum = g.reduce((t, o) => t + road(s, o), 0); if (sum < bestSum) { bestSum = sum; best = s; } }
      return best;
    };
    for (let it = 0; it < 10; it++) {
      const A = placed.filter(s => road(s, ma) <= road(s, mb)), B = placed.filter(s => road(s, ma) > road(s, mb));
      if (!A.length || !B.length) break;
      groups = A.length >= B.length ? [A, B] : [B, A];
      const na = medoid(A), nb = medoid(B);
      if (na === ma && nb === mb) break;
      ma = na; mb = nb;
    }
  }
  const medianSpot = (own: Stand[], avoid: P[]): string | null => {
    const sums = new Map<string, number>();
    for (const s of own) for (const [k, v] of fromStand.get(s)!) sums.set(k, (sums.get(k) ?? 0) + v);
    // лучшее место при каждом отступе от бортов; просторное место берётся, если путь к стоянкам
    // не дольше чем на 15 %: у одного длинного ряда стоянок оно иначе уехало бы на край ряда
    const bestAt = (clear: number) => {
      let best: string | null = null;
      for (const k of roadKeys()) {
        const p = vpos.get(k)!;
        if (!sums.has(k) || placed.some(s => dist(s.center, p) < clear) || avoid.some(a => dist(a, p) < 160)) continue;
        if (solids.some(sp => inPoly(p, sp))) continue;
        if (!best || sums.get(k)! < sums.get(best)!) best = k;
      }
      return best;
    };
    const tight = bestAt(25);
    if (!tight) return null;
    for (const clear of [BASE_CLEAR, 60]) {
      const k = bestAt(clear);
      if (k && sums.get(k)! <= sums.get(tight)! * 1.15) return k;
    }
    return tight;
  };
  type Fac = { id: string; label: string; kind: 'DUTY_STATION' | 'PARKING' | 'HANGAR'; p: P; key: string };
  const facilities: Fac[] = [];
  const addFac = (id: string, label: string, kind: Fac['kind'], roadKey: string) => {
    const p = vpos.get(roadKey)!; const fk = `F:${id}`; vpos.set(fk, p); link(fk, roadKey, 1);
    facilities.push({ id, label, kind, p, key: fk });
  };
  groups.forEach((g, i) => {
    const n = groups.length > 1 ? `-${i + 1}` : '';
    const pto = medianSpot(g, facilities.map(f => f.p));
    if (pto) addFac(`PTO_${i + 1}`, `ПТО${n || '-1'}`, 'DUTY_STATION', pto);
    const park = medianSpot(g, facilities.map(f => f.p));
    if (park) addFac(`PARKING_${i + 1}`, `Автопарк${n}`, 'PARKING', park);
  });
  if (!facilities.some(f => f.kind === 'DUTY_STATION')) throw new Error(`У ${name} не нашлось места для базы смены на дорогах перрона.`);
  // ангарная база — у самого большого ангара, к которому есть съезд с сети (ангар за ВПП не подходит)
  for (const h of [...hangars].filter(x => inFrame(centroid(x.ring))).sort((a, b) => area(b.ring) - area(a.ring))) {
    const c = centroid(h.ring);
    const a = attach(c, 400, [h.ring]);
    if (!a) continue;
    const fk = 'F:HANGAR_1'; vpos.set(fk, c); link(fk, a.key, Math.max(1, a.d));
    facilities.push({ id: 'HANGAR_1', label: 'Ангар', kind: 'HANGAR', p: c, key: fk });
    break;
  }

  // ── чистка: остаются только проезды, по которым идёт хоть один кратчайший путь ──
  const ends = [...placed.map(s => standKey.get(s.id)!), ...facilities.map(f => f.key)];
  const endSet = new Set(ends);
  const used = new Set<string>();
  for (const src of facilities.map(f => f.key).concat(ends.length <= 220 ? ends : [])) {
    const { prev } = dijkstra(adj, src);
    for (const t of ends) { let cur = t; while (prev.has(cur)) { const p = prev.get(cur)!; used.add(ek(p, cur)); cur = p; } }
  }
  for (const [a, ns] of adj) for (const b of [...ns.keys()]) if (!used.has(ek(a, b))) unlink(a, b);
  for (const k of [...adj.keys()]) if (adj.get(k)!.size === 0 && !endSet.has(k)) adj.delete(k);

  // ── проекция в единицы карты ───────────────────────────────────────────────
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const uPt = (p: P): P => ({ x: r2(50 + (p.x - frameC.x) / MPU_X), y: r2(50 + (p.y - frameC.y) / MPU_Y) });
  const uPoly = (pts: P[], tol: number) => simplify([...pts, pts[0]], tol).slice(0, -1).map(uPt);
  const near = (pts: P[], m: number) => pts.some(p => inBox(frameC, p, FRAME_W / 2 + m, FRAME_H / 2 + m));

  // ── граф: вершины на развилках, изломах и сменах «дорога / тоннель» ─────────
  const elements: AirportElement[] = [];
  const connections: AirportConnection[] = [];
  const idOf = new Map<string, string>();
  let wp = 0;
  const outId = (k: string): string => {
    const hit = idOf.get(k); if (hit) return hit;
    const id = k.startsWith('S:') || k.startsWith('F:') ? k.slice(2) : `WP_${++wp}`;
    idOf.set(k, id);
    if (!k.startsWith('S:') && !k.startsWith('F:')) elements.push({ id, kind: 'WAYPOINT', label: '', ...uPt(vpos.get(k)!) });
    return id;
  };
  const kinds = (k: string) => new Set([...adj.get(k)!.keys()].map(n => tunnelEdge.has(ek(k, n))));
  const isKey = (k: string) => endSet.has(k) || adj.get(k)!.size !== 2 || kinds(k).size > 1;
  const seenChain = new Set<string>();
  let roadM = 0, edgeN = 0;
  for (const start of adj.keys()) {
    if (!isKey(start)) continue;
    for (const first of adj.get(start)!.keys()) {
      if (seenChain.has(ek(start, first))) continue;
      const chain = [start]; let prev = start, cur = first;
      seenChain.add(ek(start, first));
      while (!isKey(cur)) {
        chain.push(cur);
        const nx = [...adj.get(cur)!.keys()].find(n => n !== prev)!;
        seenChain.add(ek(cur, nx)); prev = cur; cur = nx;
      }
      chain.push(cur);
      const tunnel = tunnelEdge.has(ek(chain[0], chain[1]));
      const pts = chain.map(k => vpos.get(k)!);
      const keep = new Set(simplify(pts, 2.5));
      let last = 0, acc = 0;
      for (let i = 1; i < chain.length; i++) {
        acc += adj.get(chain[i - 1])!.get(chain[i])!;
        if (i === chain.length - 1 || keep.has(pts[i])) {
          connections.push({ id: `R${++edgeN}`, from: outId(chain[last]), to: outId(chain[i]), kind: tunnel ? 'TUNNEL' : 'ROAD' });
          roadM += acc;
          last = i; acc = 0;
        }
      }
    }
  }

  // ── элементы схемы ─────────────────────────────────────────────────────────
  const decorStands: Record<string, DecorStand> = {};
  // безымянные места нумеруются подряд среди вошедших на карту: М1, М2… с запада на восток
  const autoLabel = new Map([...placed].filter(s => isAuto(s.ref)).sort((a, b) => a.center.x - b.center.x).map((s, i) => [s, `М${i + 1}`]));
  for (const s of placed) {
    const c = uPt(s.center);
    elements.push({ id: s.id, kind: 'STAND', label: autoLabel.get(s) ?? s.ref, ...c, width: 3, height: 3, aircraftType: s.aircraftType });
    decorStands[s.id] = { ...c, heading: Math.round(s.heading * 1000) / 1000, wide: s.wide, lead: simplify(s.lead, 1).map(uPt) };
  }
  for (const f of facilities) {
    elements.push({ id: f.id, kind: f.kind, label: f.label, code: f.label, ...uPt(f.p), ...(f.kind === 'PARKING' ? { width: 6, height: 4 } : {}) });
  }
  // Две GPS-метки по дальним стоянкам: привязка настоящего аэропорта готова сразу после загрузки
  if (placed.length >= 2) {
    const west = placed.reduce((a, b) => (b.center.x < a.center.x ? b : a));
    const east = placed.reduce((a, b) => (b.center.x > a.center.x ? b : a));
    for (const [i, s] of [west, east].entries()) {
      elements.push({ id: `GEO_${i + 1}`, kind: 'GEO_ANCHOR', label: `GPS ${i + 1}`, ...uPt(s.center), lat: lat0 - s.center.y / ky, lon: lon0 + s.center.x / kx });
    }
  }
  const bbox = (pts: P[]) => {
    const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    return { x: r2((minX + maxX) / 2), y: r2((minY + maxY) / 2), width: Math.max(0.5, r2(maxX - minX)), height: Math.max(0.5, r2(maxY - minY)) };
  };
  // здания — только целиком в кадре: схема хранит точки в пределах 0..100, обрезанный контур исказился бы
  const whole = (pts: P[]) => pts.every(p => p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100);
  let termN = 0;
  const labelled = new Set<string>();
  for (const t of terminals) {
    t.rings.filter(r => near(r, 300)).sort((a, b) => area(b) - area(a)).forEach(r => {
      const points = uPoly(r, 1);
      if (points.length < 3 || !whole(points)) return;
      // одно имя — одна подпись: в OSM терминал бывает и линией, и отношением, и из нескольких частей
      const label = t.name && !labelled.has(t.name) ? t.name : '';
      if (label) labelled.add(label);
      elements.push({ id: `TERM_${++termN}`, kind: 'TERMINAL', label, ...bbox(points), points });
    });
  }
  hangars.filter(h => near(h.ring, 300)).forEach((h, i) => {
    const points = uPoly(h.ring, 1);
    if (points.length >= 3 && whole(points)) elements.push({ id: `HANGAR_BLD_${i + 1}`, kind: 'TERMINAL', label: '', ...bbox(points), points });
  });
  // ВПП длиннее кадра обрезается его краем: схема хранит точки в пределах 0..100, иначе полоса повернулась бы
  let rwN = 0;
  const decorRunways: Record<string, { a: P; b: P; width: number }> = {};
  for (const r of runways) {
    const cut = clipSegment(uPt(r.a), uPt(r.b), 0, 100);
    if (!cut || dist(cut[0], cut[1]) < 3) continue;
    const pts = cut.map(p => ({ x: r2(p.x), y: r2(p.y) }));
    const id = `RWY_${++rwN}`;
    elements.push({ id, kind: 'RUNWAY', label: r.ref ? r.ref : 'ВПП', ...bbox(pts), points: pts });
    decorRunways[id] = { a: uPt(r.a), b: uPt(r.b), width: Math.max(30, Math.min(80, r.width)) };
  }

  const decor: AirfieldDecor = {
    name,
    aprons: aprons.filter(a => near(a, 200)).map(a => uPoly(a, 1)),
    taxiways: taxiways.filter(t => near(t, 200)).map(t => t.map(uPt)),
    context: others.filter(o => near(o, 100)).map(o => uPoly(o, 1)),
    stands: decorStands,
    runways: decorRunways
  };

  // ── проверки ───────────────────────────────────────────────────────────────
  const pos = new Map<string, P>();
  for (const [k, id] of idOf) pos.set(id, vpos.get(k)!);
  let throughRunway = 0, throughBuilding = 0;
  for (const c of connections) {
    if (c.kind === 'TUNNEL') continue;
    const a = pos.get(c.from!)!, b = pos.get(c.to!)!;
    if (!taxiwayRouting && acrossRunway(a, b)) throughRunway++;
    const own = (q: P) => solids.filter(sp => distToPoly(q, sp) < 25);
    const mine = [...(/^WP_/.test(c.from!) ? [] : own(a)), ...(/^WP_/.test(c.to!) ? [] : own(b))];
    if (solids.some(s => !mine.includes(s) && segThroughPoly(a, b, s))) throughBuilding++;
  }
  const g = new Map<string, string[]>();
  for (const c of connections) { (g.get(c.from!) ?? g.set(c.from!, []).get(c.from!)!).push(c.to!); (g.get(c.to!) ?? g.set(c.to!, []).get(c.to!)!).push(c.from!); }
  const base = facilities.find(f => f.kind === 'DUTY_STATION')!.id;
  const seen = new Set([base]); const st = [base];
  while (st.length) for (const n of g.get(st.pop()!) ?? []) if (!seen.has(n)) { seen.add(n); st.push(n); }
  const unreachable = [...placed.map(s => s.id), ...facilities.map(f => f.id)].filter(id => !seen.has(id));

  const roadKm = Math.round(roadM / 100) / 10;
  const add = (level: CheckLevel, text: string) => checks.push({ level, text });
  /** Номера через запятую; безымянные (временный «М…») — одним числом в конце */
  const list = (all: string[]) => {
    const xs = all.filter(r => !isAuto(r)), auto = all.length - xs.length;
    const named = xs.length > 8 ? `${xs.slice(0, 8).join(', ')} и ещё ${xs.length - 8}` : xs.join(', ');
    return [named, auto ? `${auto} без номера` : ''].filter(Boolean).join(xs.length ? ' и ' : '');
  };
  const autoPlaced = placed.filter(s => /^М\d+$/.test(s.ref)).length;
  add('ok', `Стоянок на карте: ${placed.length} — места и линии заруливания из OSM${autoPlaced ? `, номера из OSM у ${placed.length - autoPlaced}` : ', номера настоящие'}`);
  if (autoPlaced > 0) add('warn', `${autoPlaced} стоянок в OSM без номера — пронумерованы по порядку с запада: М1, М2… Настоящие номера можно поправить в редакторе`);
  if (outOfFrame > 0) add('warn', `${outOfFrame} стоянок дальше кадра 4 × 2,8 км от основного перрона — не вошли (масштаб не сжимается, время в пути честное)`);
  if (unattached.length) add('warn', `Не подключены к дорогам (дальше ${STAND_ATTACH_M} м или путь через здание): ${list(unattached)}`);
  if (separate.length > 0) add('warn', `${separate.length} стоянок на отдельном перроне не связаны дорогами с основным (например, за ВПП без тоннеля) — не включены: ${list(separate)}`);
  if (taxiwayRouting) add('warn', 'Служебных дорог перрона в OSM нет или они обрывочны — маршруты проложены по рулёжкам. Проверьте схему в редакторе');
  else add('ok', `Служебные дороги перрона: ${roadKm} км, ${connections.length} участков${droppedRunway ? `; ${droppedRunway} участков у ВПП убрано` : ''}${droppedSolid ? `, ${droppedSolid} сквозь здания убрано` : ''}`);
  if (net.long > 0) add('warn', `${net.long} перемычек длиннее 60 м достроено между кусками дорог — в OSM там разрыв`);
  add(unreachable.length ? 'error' : 'ok', unreachable.length ? `Недостижимы с базы: ${list(unreachable)}` : 'Каждая стоянка достижима с базы смены');
  if (throughRunway || throughBuilding) add('error', `Участков через ВПП: ${throughRunway}, сквозь здания: ${throughBuilding}`);
  add('warn', `ПТО и автопарк в OSM не отмечены — поставлены автоматически в центре ${groups.length > 1 ? 'каждой половины перрона' : 'перрона'}; перетащите, если знаете настоящие места`);
  add('warn', 'Типы бортов на стоянках — допущение: широкий борт там, где сосед не ближе 62 м');
  if (!terminals.some(t => t.name)) add('warn', 'У терминалов в OSM нет названий — подписей на карте не будет');
  if (!aprons.length) add('warn', 'Перроны в OSM не обведены — фон карты беднее');

  return {
    elements,
    connections,
    decor,
    report: {
      name, icao, iata,
      snapshot: String(osm.osm3s?.timestamp_osm_base ?? '').slice(0, 10),
      counts: {
        standsInOsm, stands: placed.length, terminals: terminals.length, hangars: hangars.length,
        roadKm, edges: connections.length, aprons: decor.aprons.length, taxiways: decor.taxiways.length
      },
      taxiwayRouting,
      checks
    }
  };
}
