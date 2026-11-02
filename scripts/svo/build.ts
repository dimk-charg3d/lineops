/**
 * Сборка модели аэропорта Шереметьево (UUEE). Источника два:
 *   официальная схема АО «МАШ» (scripts/svo/official.json, его пишет extract_official.py) → src/constants/svo/uuee.ts;
 *   OpenStreetMap (SVO_SOURCE=osm, снимок scripts/svo/uuee.osm.json) → src/constants/svo/uuee_osm.ts, запасная модель.
 *
 *   node scripts/svo/build.ts                                     # официальная схема
 *   SVO_SOURCE=osm node scripts/svo/build.ts                      # модель из снимка OSM
 *   SVO_SOURCE=osm SVO_FETCH=1 node scripts/svo/build.ts          # сначала скачать свежий снимок из Overpass
 *   SVO_PREVIEW=/tmp/svo node scripts/svo/build.ts                # ещё и SVG-схемы для проверки глазами
 *
 * Ниже — как устроена сборка из OSM; снимок официальной схемы имеет тот же вид, только вместо широты и долготы метры.
 * Что берётся из OpenStreetMap как есть (широта/долгота → метры → единицы карты):
 *   - контуры терминалов, ангаров и прочих зданий у перрона, перроны, рулёжки, ВПП;
 *   - стоянки: номер и линия заруливания (по ней видно, куда смотрит нос самолёта);
 *   - служебные дороги перрона (highway=service) и межтерминальный тоннель.
 * Допущения: типы бортов по стоянкам, места ПТО и автопарков (в OSM их нет),
 * назначение ангаров как баз смены, проезд тоннелем.
 *
 * Сеть дорог строится по правилам и проверяется (раздел «Проверки»): ни одного ребра
 * через ВПП и сквозь здания, каждая стоянка достижима с каждой базы. Не прошло —
 * сборка падает и не пишет файл.
 * Данные OpenStreetMap © участники OpenStreetMap, лицензия ODbL.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const OFFICIAL = process.env.SVO_SOURCE !== 'osm';
const OUT = OFFICIAL ? 'src/constants/svo/uuee.ts' : 'src/constants/svo/uuee_osm.ts';
const SNAPSHOT = OFFICIAL ? 'scripts/svo/official.json' : 'scripts/svo/uuee.osm.json';
const PREVIEW = process.env.SVO_PREVIEW;

// ── проекция ────────────────────────────────────────────────────────────────
// Кадр 4000 × 2800 м; на холсте 1000 × 700 это 4 м на точку по обеим осям
const LAT0 = 55.969;
const LON0 = 37.415;
const CX = OFFICIAL ? 6445 : 60;
const CY = OFFICIAL ? -3065 : -410;
const MPU_X = 40;
const MPU_Y = 28;
type P = { x: number; y: number };
const toM = (lat: number, lon: number): P => (OFFICIAL ? { x: lon, y: lat } : ({ x: (lon - LON0) * Math.cos((LAT0 * Math.PI) / 180) * 111320, y: (LAT0 - lat) * 110540 }));
const toU = (p: P): P => ({ x: 50 + (p.x - CX) / MPU_X, y: 50 + (p.y - CY) / MPU_Y });
const r2 = (v: number) => Math.round(v * 100) / 100;
const uPt = (p: P) => { const u = toU(p); return { x: r2(u.x), y: r2(u.y) }; };
const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);
const inFrame = (p: P) => p.x >= CX - 2000 && p.x <= CX + 2000 && p.y >= CY - 1400 && p.y <= CY + 1400;

// ── загрузка ────────────────────────────────────────────────────────────────
const QUERY = `[out:json][timeout:300];
area["aeroway"="aerodrome"]["icao"="UUEE"]->.a;
(way(area.a)["aeroway"]; node(area.a)["aeroway"~"^(gate|parking_position|holding_position)$"];
 way(area.a)["highway"]; way(area.a)["building"]; relation(area.a)["aeroway"]; relation(area.a)["building"];);
out geom;`;
async function fetchSnapshot(): Promise<void> {
  const mirrors = ['https://overpass-api.de/api/interpreter', 'https://z.overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
  for (let round = 0; round < 8; round++) {
    for (const m of mirrors) {
      try {
        const res = await fetch(m, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'LineOps-build/1.0' },
          body: `data=${encodeURIComponent(QUERY)}`,
          signal: AbortSignal.timeout(320_000)
        });
        const text = await res.text();
        if (res.ok && text.startsWith('{')) { writeFileSync(SNAPSHOT, text); return; }
      } catch { /* следующее зеркало */ }
    }
    await new Promise(r => setTimeout(r, 20_000));
  }
  throw new Error('Overpass недоступен');
}

// ── геометрия ───────────────────────────────────────────────────────────────
function distToSeg(p: P, a: P, b: P): { d: number; t: number; q: P } {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  const q = { x: a.x + t * dx, y: a.y + t * dy };
  return { d: dist(p, q), t, q };
}
const cross = (o: P, a: P, b: P) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
/** Отрезки пересекаются (касание концами не считается) */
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
const distToPoly = (p: P, poly: P[]) => (inPoly(p, poly) ? 0 : Math.min(...poly.map((q, i) => distToSeg(p, q, poly[(i + 1) % poly.length]).d)));
/** Отрезок проходит сквозь многоугольник: пересекает его край или лежит внутри */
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
const polyLen = (pts: P[]) => pts.reduce((s, p, i) => (i ? s + dist(pts[i - 1], p) : 0), 0);
/** Складывает кольца из разрозненных линий внешнего контура мультиполигона */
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

// ── вывод ───────────────────────────────────────────────────────────────────
interface OutNode { id: string; label: string; x: number; y: number; type: 'STAND' | 'WAYPOINT'; aircraftType?: string }
interface OutEdge { from: string; to: string; type: 'ROAD' | 'TUNNEL'; distance: number }

/**
 * Борта по терминалам: узкофюзеляжные и широкофюзеляжные (для стоянок, где хватает места).
 * Только типы, которые «Аэрофлот Техникс» обслуживает в SVO (вакансии hh.ru, 2025); МС-21
 * не ставим: первые 18 бортов «Аэрофлот» получит в 2027–2028 годах (AK&M, 18.09.2026).
 */
const FLEET: Record<string, { narrow: string[]; wide: string[] }> = {
  B: { narrow: ['Airbus A320-200', 'Airbus A321-200', 'Superjet 100', 'Boeing 737-800'], wide: ['Airbus A330-300'] },
  C: { narrow: ['Airbus A321neo', 'Boeing 737-800', 'Airbus A320neo', 'Superjet 100'], wide: ['Airbus A350-900', 'Boeing 777-300ER'] },
  D: { narrow: ['Airbus A320-200', 'Airbus A321-200', 'Airbus A320neo', 'Superjet 100'], wide: ['Airbus A330-300', 'Boeing 777-300ER', 'Airbus A350-900'] },
  E: { narrow: ['Airbus A320-200', 'Airbus A321neo', 'Boeing 737-800', 'Superjet 100'], wide: ['Airbus A330-300', 'Boeing 777-300ER'] },
  F: { narrow: ['Airbus A320neo', 'Boeing 737-800', 'Airbus A321-200', 'Superjet 100'], wide: ['Airbus A350-900', 'Airbus A330-300'] }
};
/** Половина длины фюзеляжа: от точки остановки носа до центра борта, м */
const HALF_NARROW = 19, HALF_WIDE = 33;
/** Наименьшее расстояние между центрами соседних бортов, м: размах A320 — 35,8 м */
const MIN_PITCH = 38;
/** ПТО и автопарк не ближе этого к центру любого борта, м: значок базы не ложится на стоянку */
const BASE_CLEAR = OFFICIAL ? 70 : 110; // на схеме стоянки плотнее: со 110 м автопарк уезжал на край перрона

const main = async () => {
  if (!OFFICIAL && (process.env.SVO_FETCH || !existsSync(SNAPSHOT))) await fetchSnapshot();
  const osm = JSON.parse(readFileSync(SNAPSHOT, 'utf8'));
  const els: any[] = osm.elements;
  const geomOf = (e: any): P[] => (e.geometry ?? []).map((g: any) => toM(g.lat, g.lon));
  const closedRing = (g: P[]) => (g.length > 3 && dist(g[0], g[g.length - 1]) < 0.5 ? g.slice(0, -1) : null);
  const outerRings = (rel: any): P[][] => {
    const parts = (rel.members ?? []).filter((m: any) => m.type === 'way' && m.role !== 'inner' && m.geometry).map((m: any) => m.geometry.map((g: any) => toM(g.lat, g.lon)));
    const closed = parts.map(closedRing).filter(Boolean) as P[][];
    return [...closed, ...ringsFrom(parts.filter((g: P[]) => !closedRing(g)))];
  };
  const ways = els.filter(e => e.type === 'way');
  const tagged = (k: string, v?: string) => (e: any) => e.tags && (v === undefined ? e.tags[k] !== undefined : e.tags[k] === v);

  // ── ВПП, рулёжки, перроны ─────────────────────────────────────────────────
  const runways = ways.filter(tagged('aeroway', 'runway')).map(w => {
    const g = geomOf(w);
    return { ref: String(w.tags.ref ?? ''), a: g[0], b: g[g.length - 1], width: Number(w.tags.width) || 60 };
  }).filter(r => inFrame({ x: (r.a.x + r.b.x) / 2, y: (r.a.y + r.b.y) / 2 }));
  /** Дорога не ближе 30 м к краю полосы: перрон не пересекает ВПП, кроме как тоннелем */
  const nearRunway = (a: P, b: P) => runways.some(r => segSegDist(a, b, r.a, r.b) < r.width / 2 + 30);
  const runwayMidY = r2(runways.reduce((s, r) => s + toU(r.a).y + toU(r.b).y, 0) / (2 * runways.length));

  // Рулёжки упрощаются кусками между развилками: общая точка двух рулёжек остаётся, сеть не рвётся
  const twRaw = ways.filter(tagged('aeroway', 'taxiway')).map(w => ({ ref: w.tags.ref as string | undefined, stitched: w.tags.stitched === 'yes', g: geomOf(w) }));
  const twKey = (p: P) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`;
  const twUse = new Map<string, number>();
  for (const t of twRaw) for (const p of t.g) twUse.set(twKey(p), (twUse.get(twKey(p)) ?? 0) + 1);
  const taxiways = twRaw.map(t => {
    const out: P[] = [t.g[0]];
    let from = 0;
    for (let i = 1; i < t.g.length; i++) {
      if (i === t.g.length - 1 || (twUse.get(twKey(t.g[i])) ?? 0) > 1) { out.push(...simplify(t.g.slice(from, i + 1), 1.5).slice(1)); from = i; }
    }
    return { ref: t.ref, stitched: t.stitched, pts: out };
  }).filter(t => t.pts.some(inFrame));
  const aprons: P[][] = [
    ...ways.filter(tagged('aeroway', 'apron')).map(w => closedRing(geomOf(w))).filter(Boolean) as P[][],
    ...els.filter(e => e.type === 'relation' && e.tags?.aeroway === 'apron').flatMap(outerRings)
  ].filter(r => r.some(inFrame));

  // ── здания ────────────────────────────────────────────────────────────────
  const terminals: { id: string; name: string; rings: P[][] }[] = [];
  for (const e of els.filter(x => x.tags?.aeroway === 'terminal' && x.tags?.name)) {
    const letter = String(e.tags.name).replace(/^Терминал\s*/, '').trim();
    const rings = (e.type === 'relation' ? outerRings(e) : [closedRing(geomOf(e))].filter(Boolean) as P[][]).filter(r => area(r) > 300);
    // на схеме терминал — несколько отдельных кровель с одним именем
    const known = terminals.find(t => t.id === `TERM_${letter}`);
    if (known) known.rings.push(...rings);
    else if (rings.length) terminals.push({ id: `TERM_${letter}`, name: `Терминал ${letter}`, rings });
  }
  const termPolys = terminals.flatMap(t => t.rings);
  if (process.env.SVO_DEBUG) for (const t of terminals) console.log('TERM', t.id, t.rings.length, t.rings.map(r => Math.round(area(r))).join(','));
  const hangars = ways.filter(w => w.tags?.aeroway === 'hangar' || w.tags?.building === 'hangar')
    .map(w => ({ id: w.id as number, name: (w.tags.name as string) || 'Ангар', ring: closedRing(geomOf(w)) }))
    .filter(h => h.ring && h.ring.some(inFrame)) as { id: number; name: string; ring: P[] }[];
  const hangarIds = new Set(hangars.map(h => h.id));
  const termWayIds = new Set(els.filter(x => x.tags?.aeroway === 'terminal').map(x => x.id));
  // Прочие здания у перрона: фон карты и препятствия для дорог
  const nearApron = (p: P, m: number) => aprons.some(a => distToPoly(p, a) <= m);
  const others = ways.filter(w => w.tags?.building && !hangarIds.has(w.id) && !termWayIds.has(w.id))
    .map(w => closedRing(geomOf(w))).filter((r): r is P[] => !!r && r.some(inFrame) && area(r) > 60 && nearApron(centroid(r), 450));
  const solids = [...termPolys, ...hangars.map(h => h.ring), ...others];

  // ── стоянки: номер, линия заруливания, направление ────────────────────────
  const twSegs: [P, P][] = taxiways.flatMap(t => t.pts.slice(1).map((p, i) => [t.pts[i], p] as [P, P]));
  const toTaxiway = (p: P) => Math.min(...twSegs.map(([a, b]) => distToSeg(p, a, b).d));
  const nearestTerminal = (p: P) => {
    let best = { id: '', d: Infinity };
    for (const t of terminals) for (const r of t.rings) { const d = distToPoly(p, r); if (d < best.d) best = { id: t.id.slice(5), d }; }
    return best;
  };
  const ppWays = ways.filter(tagged('aeroway', 'parking_position')).map(w => ({ ref: w.tags.ref as string | undefined, g: geomOf(w) })).filter(w => w.g.length >= 2);
  type Stand = { ref: string; synthetic?: boolean; nose: P; tail: P; lead: P[]; heading: number; center: P; term: string; wide: boolean; aircraftType: string; id: string };
  const byRef = new Map<string, { nose: P; tail: P; lead: P[]; synthetic?: boolean }>();
  /** Нос — конец линии, дальний от рулёжки: борт заруливает с рулёжки */
  const orient = (g: P[]) => (OFFICIAL ? g : toTaxiway(g[0]) > toTaxiway(g[g.length - 1]) ? [...g].reverse() : g);
  for (const w of ppWays) {
    if (!w.ref || !(OFFICIAL ? /^\d{1,3}[A-Z]?$/ : /^\d{1,3}$/).test(w.ref)) continue;
    const lead = orient(w.g);
    const prev = byRef.get(w.ref);
    if (prev && polyLen(prev.lead) >= polyLen(lead)) continue;
    byRef.set(w.ref, { lead, tail: lead[0], nose: lead[lead.length - 1] });
  }
  // Гейты с номером без своей линии (пирсы терминала B): берём ближайшую безымянную линию
  const unnamed = ppWays.filter(w => !w.ref).map(w => orient(w.g));
  const usedUnnamed = new Set<number>();
  for (const e of els.filter(x => x.type === 'node' && x.tags?.aeroway === 'gate' && /^\d{1,3}$/.test(x.tags?.ref ?? ''))) {
    if (byRef.has(e.tags.ref)) continue;
    const gp = toM(e.lat, e.lon);
    // гейт на стене пирса — контактная стоянка: борт поперёк стены, чужие линии рядом не подходят
    const atWall = termPolys.some(r => distToPoly(gp, r) < 20);
    let bi = -1, bd = atWall ? 0 : 55;
    unnamed.forEach((g, i) => { const d = dist(g[g.length - 1], gp); if (!usedUnnamed.has(i) && d < bd) { bd = d; bi = i; } });
    if (bi >= 0) {
      usedUnnamed.add(bi);
      const lead = unnamed[bi];
      byRef.set(e.tags.ref, { lead, tail: lead[0], nose: lead[lead.length - 1], synthetic: true });
      continue;
    }
    // Линии нет совсем: контактная стоянка у стены пирса, борт стоит поперёк неё
    let edge: { q: P; a: P; b: P; ring: P[] } | null = null, ed = 40;
    // нос в 12 м от стены: там кончается телетрап
    // стена — самый длинный участок контура рядом с гейтом: короткие выступы телетрапов
    // идут поперёк пирса и развернули бы борт вдоль него
    let el0 = 0;
    for (const r of termPolys) for (let i = 0; i < r.length; i++) {
      const a = r[i], b = r[(i + 1) % r.length], t = distToSeg(gp, a, b), len = dist(a, b);
      if (t.d < ed && len > el0) { el0 = len; edge = { q: t.q, a, b, ring: r }; }
    }
    if (!edge) continue;
    const ex = edge.b.x - edge.a.x, ey = edge.b.y - edge.a.y, el = Math.hypot(ex, ey) || 1;
    let nx = -ey / el, ny = ex / el;
    if (inPoly({ x: edge.q.x + nx * 3, y: edge.q.y + ny * 3 }, edge.ring)) { nx = -nx; ny = -ny; }
    // у выступов телетрапов нормаль может смотреть внутрь: борт должен оказаться снаружи
    if (solids.some(sp => inPoly({ x: edge!.q.x + nx * 31, y: edge!.q.y + ny * 31 }, sp))) { nx = -nx; ny = -ny; }
    if (solids.some(sp => inPoly({ x: edge!.q.x + nx * 31, y: edge!.q.y + ny * 31 }, sp))) continue;
    const nose = { x: edge.q.x + nx * 12, y: edge.q.y + ny * 12 };
    const tail = { x: nose.x + nx * 70, y: nose.y + ny * 70 };
    byRef.set(e.tags.ref, { lead: [tail, nose], tail, nose, synthetic: true });
  }

  const standsAll: Stand[] = [];
  for (const [ref, s] of byRef) {
    if (!inFrame(s.nose)) continue;
    const nt = nearestTerminal(s.nose);
    // пассажирские стоянки терминалов B–F; у A — деловая авиация, не наш перрон
    if (nt.id === 'A' || !FLEET[nt.id] || nt.d > 900) continue;
    // направление по последнему участку линии: у изогнутых линий важен заход на место
    const n = s.lead.length;
    let k = n - 2;
    while (k > 0 && dist(s.lead[k], s.nose) < 25) k--;
    const from = s.lead[k];
    const dx = s.nose.x - from.x, dy = s.nose.y - from.y, l = Math.hypot(dx, dy) || 1;
    standsAll.push({ ref, ...s, heading: Math.atan2(dy, dx), center: s.nose, term: nt.id, wide: false, aircraftType: '', id: `STAND_${ref}` });
    void l;
  }
  // Ширококорпусный борт: сосед не ближе 62 м (размах 777 — 65 м, но соседние законцовки разнесены)
  standsAll.sort((a, b) => parseInt(a.ref) - parseInt(b.ref) || a.ref.localeCompare(b.ref));
  const kept: Stand[] = [];
  for (const s of standsAll) {
    // Две линии одного места (основная и запасная разметка) или выходы на посадку чаще,
    // чем встанет самолёт: борт с размахом 36 м требует не меньше MIN_PITCH между центрами
    const c = { x: s.nose.x - Math.cos(s.heading) * HALF_NARROW, y: s.nose.y - Math.sin(s.heading) * HALF_NARROW };
    // (у размеченных в OSM мест шаг настоящий, проверяются только достроенные от гейтов)
    if (kept.some(k => dist(k.nose, s.nose) < 12 || ((k.synthetic || s.synthetic) && dist({ x: k.nose.x - Math.cos(k.heading) * HALF_NARROW, y: k.nose.y - Math.sin(k.heading) * HALF_NARROW }, c) < MIN_PITCH))) continue;
    kept.push(s);
  }
  const counter: Record<string, { n: number; w: number }> = {};
  for (const s of kept) {
    const nearest = Math.min(...kept.filter(o => o !== s).map(o => dist(o.nose, s.nose)));
    s.wide = nearest >= 62;
    const half = s.wide ? HALF_WIDE : HALF_NARROW;
    s.center = { x: s.nose.x - Math.cos(s.heading) * half, y: s.nose.y - Math.sin(s.heading) * half };
    const c = counter[s.term] = counter[s.term] ?? { n: 0, w: 0 };
    const list = s.wide ? FLEET[s.term].wide : FLEET[s.term].narrow;
    s.aircraftType = list[(s.wide ? c.w++ : c.n++) % list.length];
  }
  // На изгибе перрона центры соседних длинных бортов сходятся: такие места считаются узкими (центр ближе к носу),
  // если и тогда борта ложатся друг на друга — остаётся меньший номер
  const centerAt = (s: Stand, half: number) => ({ x: s.nose.x - Math.cos(s.heading) * half, y: s.nose.y - Math.sin(s.heading) * half });
  const stands = OFFICIAL ? kept.filter((s, i) => {
    for (const o of kept.slice(0, i)) {
      if (dist(s.center, o.center) >= 14) continue;
      for (const x of [s, o]) if (x.wide) { x.wide = false; x.center = centerAt(x, HALF_NARROW); x.aircraftType = FLEET[x.term].narrow[0]; }
      if (dist(s.center, o.center) < 14) return false;
    }
    return true;
  }) : kept;

  // ── сеть служебных дорог ──────────────────────────────────────────────────
  const airside = (p: P) => nearApron(p, 110) || stands.some(s => dist(s.center, p) < 260) || hangars.some(h => distToPoly(p, h.ring) < 200);
  const vpos = new Map<string, P>();
  const adj = new Map<string, Map<string, number>>();
  const KEY = (p: P) => `${Math.round(p.x)},${Math.round(p.y)}`;
  const link = (a: string, b: string, w: number) => {
    if (a === b) return;
    (adj.get(a) ?? adj.set(a, new Map()).get(a)!).set(b, w);
    (adj.get(b) ?? adj.set(b, new Map()).get(b)!).set(a, w);
  };
  const unlink = (a: string, b: string) => { adj.get(a)?.delete(b); adj.get(b)?.delete(a); };
  const addPoint = (p: P) => { const k = KEY(p); if (!vpos.has(k)) vpos.set(k, p); return k; };
  const isRoad = (t: any) => t.highway === 'service' && t.service !== 'parking_aisle' && t.service !== 'driveway'
    && t.access !== 'no' && !t.tunnel && t.covered !== 'yes' && !(Number(t.layer) < 0);
  const tunnelWay = ways.find(w => w.tags?.highway === 'service' && w.tags?.tunnel === 'yes' && polyLen(geomOf(w)) > 1500);
  let droppedRunway = 0, droppedSolid = 0;
  for (const w of ways) {
    if (!w.tags || !isRoad(w.tags)) continue;
    const g = geomOf(w);
    for (let i = 1; i < g.length; i++) {
      const a = g[i - 1], b = g[i];
      if (!inFrame(a) || !inFrame(b) || !airside(a) || !airside(b)) continue;
      if (nearRunway(a, b)) { droppedRunway++; continue; }
      // дороги схемы — документ: там, где ось проходит под галереей или телетрапом, она проходит и в жизни
      if (!OFFICIAL && solids.some(s => segThroughPoly(a, b, s))) { droppedSolid++; continue; }
      link(addPoint(a), addPoint(b), dist(a, b));
    }
  }

  const components = () => {
    const seen = new Set<string>(); const out: string[][] = [];
    for (const k of adj.keys()) {
      if (seen.has(k)) continue;
      const comp: string[] = []; const st = [k]; seen.add(k);
      while (st.length) { const v = st.pop()!; comp.push(v); for (const n of adj.get(v)!.keys()) if (!seen.has(n)) { seen.add(n); st.push(n); } }
      out.push(comp);
    }
    return out.sort((a, b) => b.length - a.length);
  };
  const sideOf = (p: P) => (toU(p).y < runwayMidY ? 'N' : 'S');
  // Две крупные части — север и юг (между ними только тоннель); мелкие куски у стоянок пристыковываются
  let comps = components();
  const mainN = comps.find(c => sideOf(vpos.get(c[0])!) === 'N')!, mainS = comps.find(c => sideOf(vpos.get(c[0])!) === 'S')!;
  const mainSet = new Set([...mainN, ...mainS]);
  let joins = 0;
  for (const c of comps) {
    if (c === mainN || c === mainS) continue;
    const pts = c.map(k => vpos.get(k)!);
    const useful = stands.some(s => pts.some(p => dist(p, s.center) < 150)) || hangars.some(h => pts.some(p => distToPoly(p, h.ring) < 150));
    if (!useful) { for (const k of c) { for (const n of [...adj.get(k)!.keys()]) unlink(k, n); adj.delete(k); } continue; }
    let best: { a: string; b: string; d: number } | null = null;
    for (const a of c) for (const b of mainSet) {
      const pa = vpos.get(a)!, pb = vpos.get(b)!, d = dist(pa, pb);
      // длинная стыковка легла бы диагональю через перрон: такой кусок лучше не брать
      if (d > 60 || (best && d >= best.d) || sideOf(pa) !== sideOf(pb)) continue;
      if (nearRunway(pa, pb) || solids.some(s => segThroughPoly(pa, pb, s))) continue;
      best = { a, b, d };
    }
    if (best) { link(best.a, best.b, best.d); c.forEach(k => mainSet.add(k)); joins++; }
    else for (const k of c) { for (const n of [...adj.get(k)!.keys()]) unlink(k, n); adj.delete(k); }
  }
  for (const k of [...adj.keys()]) if (!mainSet.has(k)) adj.delete(k);

  /** Присоединяет точку к ближайшему отрезку сети (разрезая его); null — нет допустимого съезда */
  const attach = (p: P, maxM: number, ignore: P[][] = []): { key: string; d: number } | null => {
    let best: { a: string; b: string; q: P; d: number; t: number } | null = null;
    for (const [a, ns] of adj) for (const b of ns.keys()) {
      // только к дорогам: к съезду соседней стоянки или базы цепляться нельзя, путь шёл бы через чужой борт
      if (a > b || /^[STF]:/.test(a) || /^[STF]:/.test(b)) continue;
      const pa = vpos.get(a)!, pb = vpos.get(b)!;
      const r = distToSeg(p, pa, pb);
      if (r.d > maxM || (best && r.d >= best.d)) continue;
      if (nearRunway(p, r.q) || solids.some(s => !ignore.includes(s) && segThroughPoly(p, r.q, s))) continue;
      best = { a, b, q: r.q, d: r.d, t: r.t };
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

  // стоянки
  const standKey = new Map<string, string>();
  const connectors: number[] = [];
  const unattached: string[] = [];
  for (const s of stands) {
    const at = attach(s.center, 180);
    if (!at) { unattached.push(s.ref); continue; }
    const k = `S:${s.id}`; vpos.set(k, s.center);
    link(k, at.key, Math.max(1, at.d)); standKey.set(s.id, k); connectors.push(at.d);
  }
  const placed = stands.filter(s => standKey.has(s.id));

  // тоннель: настоящая трасса, два портала
  const tg = geomOf(tunnelWay);
  const portals = [tg[0], tg[tg.length - 1]].sort((a, b) => a.y - b.y); // север выше
  const tunnelLen = Math.round(polyLen(tg));
  const portalKey: string[] = [];
  for (const [i, p] of portals.entries()) {
    // портал может стоять под краем здания: его собственный контур съезду не мешает
    const at = attach(p, 400, solids.filter(sp => distToPoly(p, sp) < 25));
    if (!at) throw new Error(`портал тоннеля не присоединён к сети: ${JSON.stringify(p)}`);
    const k = `T:${i}`; vpos.set(k, p); link(k, at.key, Math.max(1, at.d)); portalKey.push(k);
  }

  // ── базы ───────────────────────────────────────────────────────────────────
  const dijkstra = (src: string) => {
    const d = new Map<string, number>([[src, 0]]); const prev = new Map<string, string>();
    const heap: [number, string][] = [[0, src]];
    const push = (x: [number, string]) => { heap.push(x); let i = heap.length - 1; while (i > 0) { const pi = (i - 1) >> 1; if (heap[pi][0] <= heap[i][0]) break; [heap[pi], heap[i]] = [heap[i], heap[pi]]; i = pi; } };
    const pop = () => { const top = heap[0]; const last = heap.pop()!; if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
    while (heap.length) {
      const [du, u] = pop();
      if (du > (d.get(u) ?? Infinity)) continue;
      // тоннель — отдельное ребро; внутри сети север и юг не связаны
      for (const [v, w] of adj.get(u) ?? []) { const alt = du + w; if (alt < (d.get(v) ?? Infinity)) { d.set(v, alt); prev.set(v, u); push([alt, v]); } }
      if (u === portalKey[0] || u === portalKey[1]) {
        const v = u === portalKey[0] ? portalKey[1] : portalKey[0];
        const alt = du + tunnelLen;
        if (alt < (d.get(v) ?? Infinity)) { d.set(v, alt); prev.set(v, u); push([alt, v]); }
      }
    }
    return { d, prev };
  };
  const roadKeys = () => [...adj.keys()].filter(k => !k.startsWith('S:') && !k.startsWith('T:'));
  /** Точка дороги с суммой путей до стоянок своей стороны наименьшей, не ближе clear м к бортам */
  const medianSpot = (side: 'N' | 'S', clear: number, avoid: P[] = []) => {
    const own = placed.filter(s => sideOf(s.center) === side).map(s => standKey.get(s.id)!);
    const sums = new Map<string, number>();
    for (const sk of own) for (const [k, v] of dijkstra(sk).d) sums.set(k, (sums.get(k) ?? 0) + v);
    let best: string | null = null;
    for (const k of roadKeys()) {
      const p = vpos.get(k)!;
      if (sideOf(p) !== side || !sums.has(k)) continue;
      if (placed.some(s => dist(s.center, p) < clear) || avoid.some(a => dist(a, p) < 160)) continue;
      if (!best || sums.get(k)! < sums.get(best)!) best = k;
    }
    if (!best) throw new Error(`нет места для базы (${side}): стоянок ${own.length}, вершин ${roadKeys().length}, с суммой ${sums.size}, всего стоянок ${stands.length}, присоединено ${placed.length}`);
    return best;
  };
  type Fac = { id: string; name: string; code: string; type: 'DUTY_STATION' | 'PARKING' | 'HANGAR'; p: P; key: string };
  const facilities: Fac[] = [];
  const addFac = (id: string, name: string, code: string, type: Fac['type'], key: string) => {
    const p = vpos.get(key)!; const fk = `F:${id}`; vpos.set(fk, p); link(fk, key, 1);
    facilities.push({ id, name, code, type, p, key: fk });
  };
  const ptoN = medianSpot('N', BASE_CLEAR); addFac('PTO_1', 'ПТО-1 северный комплекс (B/C)', 'ПТО-1', 'DUTY_STATION', ptoN);
  // На схеме площадки автотранспорта размечены: автопарк там, а не там, где удобно сети
  const siteFac = (id: string, name: string, code: string, sites: number[][], base: string) => {
    // Ближайшая к базе смены: пеший инженер идёт за машиной от неё, а значки не должны лечь друг на друга
    const from = vpos.get(base)!;
    const near = sites.map(s => ({ x: s[0], y: s[1] })).filter(s => dist(s, from) >= 60).sort((a, b) => dist(a, from) - dist(b, from));
    const p = near.find(s => attach(s, 300));
    if (!p) throw new Error(`нет площадки для ${id}`);
    const at = attach(p, 300);
    if (!at) throw new Error(`площадка ${id} не присоединена к дорогам`);
    const fk = `F:${id}`; vpos.set(fk, p); link(fk, at.key, Math.max(1, at.d));
    facilities.push({ id, name, code, type: 'PARKING', p, key: fk });
  };
  if (OFFICIAL) siteFac('PARKING_1', 'Автопарк: площадки автотранспорта у северного перрона', 'Автопарк-1', osm.parking.N, ptoN);
  else addFac('PARKING_1', 'Автопарк спецтехники северного комплекса', 'Автопарк-1', 'PARKING', medianSpot('N', BASE_CLEAR, [vpos.get(ptoN)!]));
  const ptoS = medianSpot('S', BASE_CLEAR); addFac('PTO_2', 'ПТО-2 южный комплекс (D/E/F)', 'ПТО-2', 'DUTY_STATION', ptoS);
  if (OFFICIAL) siteFac('PARKING_2', 'Автопарк: площадки автотранспорта у южного перрона', 'Автопарк-2', osm.parking.S, ptoS);
  else addFac('PARKING_2', 'Автопарк спецтехники южного комплекса', 'Автопарк-2', 'PARKING', medianSpot('S', BASE_CLEAR, [vpos.get(ptoS)!]));
  // ангарные базы: у ворот ангара, съезд к ближайшей дороге
  const hangarBase = (id: string, name: string, code: string, group: { ring: P[] }[]) => {
    const c = centroid(group.map(h => centroid(h.ring)));
    const at = attach(c, 700, group.map(h => h.ring));
    if (!at) throw new Error(`ангарная база ${id} не присоединена`);
    const fk = `F:${id}`; vpos.set(fk, c); link(fk, at.key, Math.max(1, at.d));
    facilities.push({ id, name, code, type: 'HANGAR', p: c, key: fk });
  };
  if (OFFICIAL) {
    // Ангар № 5 — база техников по памятке «Аэрофлот Техникс» (маршрут от КПП-12 и выхода 1D терминала D)
    hangarBase('AK_4', 'Ангарный комплекс (северо-запад)', 'АК-СЗ', hangars.filter(h => h.name === 'Ангар' && sideOf(centroid(h.ring)) === 'N'));
    hangarBase('AK_1', 'Ангар (северо-восток)', 'АК-СВ', hangars.filter(h => h.name === 'АНГАР'));
    hangarBase('AK_5', 'Ангар № 5 (юго-запад, у терминала D)', 'Ангар № 5', hangars.filter(h => h.name === 'Ангар №5'));
  } else {
    const nwHangars = hangars.filter(h => [123177863, 123177867, 123177870, 924121006, 123177851].includes(h.id));
    hangarBase('AK_4', 'Ангарный комплекс (северо-запад)', 'АК-СЗ', nwHangars);
    hangarBase('AK_1', 'Ангары 1 и 2 (северо-восток, у терминала A)', 'АК-СВ', hangars.filter(h => h.id === 123545739));
  }

  // ── чистка: остаются только проезды, по которым идёт хоть один кратчайший путь ──
  const ends = [...placed.map(s => standKey.get(s.id)!), ...facilities.map(f => f.key), ...portalKey];
  const used = new Set<string>();
  const ek = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  for (const src of ends) {
    const { prev } = dijkstra(src);
    for (const t of ends) { let cur = t; while (prev.has(cur)) { const p = prev.get(cur)!; used.add(ek(p, cur)); cur = p; } }
  }
  for (const [a, ns] of adj) for (const b of [...ns.keys()]) if (!used.has(ek(a, b))) unlink(a, b);
  for (const k of [...adj.keys()]) if (adj.get(k)!.size === 0 && !ends.includes(k)) adj.delete(k);

  // ── граф для приложения: вершины на развилках и изломах, цепочки упрощены ──
  const endSet = new Set(ends);
  const isKey = (k: string) => endSet.has(k) || adj.get(k)!.size !== 2;
  const nodes: OutNode[] = [];
  const edges: OutEdge[] = [];
  const idOf = new Map<string, string>();
  let wp = 0;
  const outId = (k: string): string => {
    const hit = idOf.get(k); if (hit) return hit;
    let id: string;
    if (k.startsWith('S:')) id = k.slice(2);
    else if (k.startsWith('F:')) id = k.slice(2);
    else if (k === portalKey[0]) id = 'WAY_TUNNEL_N';
    else if (k === portalKey[1]) id = 'WAY_TUNNEL_S';
    else id = `WP_${++wp}`;
    idOf.set(k, id);
    if (!k.startsWith('S:') && !k.startsWith('F:')) {
      const u = uPt(vpos.get(k)!);
      nodes.push({ id, label: k.startsWith('T:') ? (k === portalKey[0] ? 'Северный портал тоннеля МТК' : 'Южный портал тоннеля МТК') : '', ...u, type: 'WAYPOINT' });
    }
    return id;
  };
  const seenChain = new Set<string>();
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
      const pts = chain.map(k => vpos.get(k)!);
      const keep = new Set(simplify(pts, 2.5));
      let last = 0, acc = 0;
      for (let i = 1; i < chain.length; i++) {
        acc += adj.get(chain[i - 1])!.get(chain[i])!;
        if (i === chain.length - 1 || keep.has(pts[i])) {
          edges.push({ from: outId(chain[last]), to: outId(chain[i]), type: 'ROAD', distance: Math.max(1, Math.round(acc)) });
          last = i; acc = 0;
        }
      }
    }
  }
  edges.push({ from: 'WAY_TUNNEL_N', to: 'WAY_TUNNEL_S', type: 'TUNNEL', distance: tunnelLen });
  for (const s of placed) nodes.push({ id: s.id, label: s.ref, ...uPt(s.center), type: 'STAND', aircraftType: s.aircraftType });

  // ── Проверки ───────────────────────────────────────────────────────────────
  const posOf = new Map<string, P>();
  for (const [k, id] of idOf) posOf.set(id, vpos.get(k)!);
  const problems: string[] = [];
  for (const e of edges) {
    if (e.type === 'TUNNEL') continue;
    const a = posOf.get(e.from)!, b = posOf.get(e.to)!;
    if (nearRunway(a, b)) problems.push(`ребро ${e.from}–${e.to} у ВПП`);
    // база в ангаре и портал под краем терминала стоят внутри своего здания: его контур не в счёт
    const own = (q: P) => solids.filter(sp => distToPoly(q, sp) < 25);
    const mine = [...(/^WP_/.test(e.from) ? [] : own(a)), ...(/^WP_/.test(e.to) ? [] : own(b))];
    // у официальной схемы проверяются только съезды к стоянкам и базам: дороги взяты из документа
    if (OFFICIAL && /^WP_/.test(e.from) && /^WP_/.test(e.to)) continue;
    if (solids.some(s => !mine.includes(s) && segThroughPoly(a, b, s))) problems.push(`ребро ${e.from}–${e.to} сквозь здание`);
  }
  {
    const g = new Map<string, string[]>();
    for (const e of edges) { (g.get(e.from) ?? g.set(e.from, []).get(e.from)!).push(e.to); (g.get(e.to) ?? g.set(e.to, []).get(e.to)!).push(e.from); }
    const seen = new Set(['PTO_1']); const st = ['PTO_1'];
    while (st.length) for (const n of g.get(st.pop()!) ?? []) if (!seen.has(n)) { seen.add(n); st.push(n); }
    for (const id of [...placed.map(s => s.id), ...facilities.map(f => f.id)]) if (!seen.has(id)) problems.push(`${id} недостижима с ПТО-1`);
    const deadEnds = [...g].filter(([id, ns]) => ns.length === 1 && id.startsWith('WP_')).map(([id]) => id);
    if (deadEnds.length) problems.push(`тупики: ${deadEnds.join(', ')}`);
  }
  const stats = {
    standsInOsm: byRef.size, stands: placed.length, unattached, vertices: nodes.length + facilities.length, edges: edges.length,
    roadKm: Math.round(edges.filter(e => e.type === 'ROAD').reduce((s, e) => s + e.distance, 0) / 100) / 10,
    connectorMaxM: Math.round(Math.max(...connectors)), joins, droppedRunway, droppedSolid,
    perTerminal: Object.fromEntries(Object.keys(FLEET).map(t => [t, placed.filter(s => s.term === t).length])),
    wide: placed.filter(s => s.wide).length
  };
  console.log(JSON.stringify(stats, null, 1));
  if (PREVIEW) writePreview(PREVIEW, { aprons, taxiways, runways, terminals, hangars, others, placed, edges, posOf, problems });
  if (problems.length && process.env.SVO_DEBUG) console.error(JSON.stringify(problems.map(t => { const m = t.match(/ребро (\S+)–(\S+) /); return m ? [t, posOf.get(m[1]), posOf.get(m[2])] : t; })));
  if (problems.length) { console.error('ПРОВЕРКИ НЕ ПРОЙДЕНЫ:\n' + problems.join('\n')); process.exit(1); }

  // ── здания и ВПП в единицах карты ─────────────────────────────────────────
  const unitPoly = (pts: P[], tol: number) => simplify([...pts, pts[0]], tol).slice(0, -1).map(uPt);
  const buildings: unknown[] = [];
  for (const t of terminals) t.rings.forEach((r, i) => buildings.push({ id: i ? `${t.id}_${i + 1}` : t.id, name: i ? '' : t.name, points: unitPoly(r, 1) }));
  hangars.forEach((h, i) => buildings.push({ id: `HANGAR_${i + 1}`, name: h.name, points: unitPoly(h.ring, 1) }));
  runways.forEach((r, i) => buildings.push({ id: `RWY_${i + 1}`, name: r.ref, points: [uPt(r.a), uPt(r.b)] }));

  // На карте рисуются оси рулёжек. Обрывки, линии у самых стоянок (у них своя разметка) и всё,
  // что проходит по газону (сшивка сети), нужны только маршрутам: иначе схема превращается в паутину.
  const paved = (p: P) => aprons.some(a => inPoly(p, a));
  const hiddenTaxi = (t: { pts: P[]; stitched: boolean }) => {
    const mid = t.pts[Math.floor(t.pts.length / 2)];
    return t.stitched || polyLen(t.pts) < 45 || stands.some(s => dist(mid, s.nose) < 75) || !paved(mid);
  };

  // ── группы стоянок и посты ─────────────────────────────────────────────────
  const termCenter = (id: string) => centroid(terminals.find(t => t.id === `TERM_${id}`)!.rings.sort((a, b) => area(b) - area(a))[0]);
  const groups: Record<string, string[]> = {};
  for (const t of Object.keys(FLEET)) groups[t] = placed.filter(s => s.term === t).sort((a, b) => dist(a.center, termCenter(t)) - dist(b.center, termCenter(t))).map(s => s.id);
  const posts: Record<string, string[]> = {};
  for (const f of facilities) posts[f.id] = [...placed].sort((a, b) => dist(a.center, f.p) - dist(b.center, f.p)).slice(0, 6).map(s => s.id);
  const geoms: Record<string, unknown> = {};
  for (const s of placed) geoms[s.id] = { heading: Math.round(s.heading * 1000) / 1000, wide: s.wide, lead: simplify(s.lead, 1).map(uPt) };

  // ── файл ───────────────────────────────────────────────────────────────────
  const j = (v: unknown) => JSON.stringify(v);
  const lines = (arr: unknown[]) => arr.map(x => '  ' + j(x)).join(',\n');
  const facOut = facilities.map(f => ({ id: f.id, name: f.name, code: f.code, ...uPt(f.p), type: f.type }));
  const intro = OFFICIAL ? `/**
 * Аэропорт Шереметьево (UUEE): модель перрона по официальной схеме расстановки и организации движения
 * ВС, спецтранспорта и средств механизации (распоряжение АО «МАШ» от 14.01.2025 № 4-02, М 1:1000).
 * Файл создан скриптами scripts/svo/extract_official.py и build.ts, вручную не правится.
 *
 *   - ${placed.length} стоянок терминалов B–F: номера, стоп-метки и линии заруливания со схемы;
 *   - служебные дороги по оси проезжей части (слой «Перронная дорога»): ${stats.roadKm} км, ${edges.length} участков; съезд к борту до ${stats.connectorMaxM} м;
 *   - контуры терминалов, ангаров и зданий, покрытия, рулёжки, ВПП ${runways.map(r => r.ref).join(' и ')}.
 * Из вариантов одного места (145, 146 или 145А) на карте простые номера; буквенный — если не ложится на уже взятое.
 * Автопарки — на площадках автотранспорта со схемы (тип 6, все операторы), ближайших к ПТО.
 * Допущения: типы бортов по стоянкам; ПТО (на схеме их нет, ставятся в середину сети дорог); назначение ангаров как баз смены;
 * трасса тоннеля под ВПП (${tunnelLen} м) — из OpenStreetMap, перенесена на схему по совпадающим стоянкам.
 * Запасная модель из OpenStreetMap лежит рядом, в uuee_osm.ts.
 * Масштаб: поле 4000 × 2800 м, 1 ед. по X = 40 м, 1 ед. по Y = 28 м; ориентация как на схеме: ВПП горизонтально, север отклонён от верха примерно на 15°.
 */

` : `/**
 * Аэропорт Шереметьево (UUEE): запасная модель перрона по данным OpenStreetMap, открывается кнопкой в шапке.
 * Файл создан скриптом scripts/svo/build.ts (SVO_SOURCE=osm), вручную не правится.
 *
 * Источник: OpenStreetMap (© участники OpenStreetMap, лицензия ODbL), снимок ${String(osm.osm3s?.timestamp_osm_base ?? '').slice(0, 10)}.
 *   - ${placed.length} стоянок терминалов B–F с настоящими номерами, местами и направлением заруливания;
 *   - служебные дороги перрона (highway=service): ${stats.roadKm} км, ${edges.length} участков; съезд к борту до ${stats.connectorMaxM} м;
 *   - контуры терминалов, ангаров и зданий у перрона, перроны, рулёжки, ВПП ${runways.map(r => r.ref).join(' и ')};
 *   - межтерминальный тоннель: ${tunnelLen} м по трассе.
 * Допущения: типы бортов по стоянкам (широкий борт там, где сосед не ближе 62 м),
 * ПТО и автопарки (в OSM их нет), назначение ангаров как баз смены.
 * Масштаб: поле 4000 × 2800 м, 1 ед. по X = 40 м, 1 ед. по Y = 28 м, север вверху.
 */

`;
  const header = intro + `export interface SvoBuilding { id: string; name: string; points: { x: number; y: number }[] }
export interface SvoFacilityDef { id: string; name: string; code: string; x: number; y: number; type: 'DUTY_STATION' | 'PARKING' | 'HANGAR' }
export interface SvoNodeDef { id: string; label: string; x: number; y: number; type: 'STAND' | 'WAYPOINT'; aircraftType?: string }
export interface SvoEdgeDef { from: string; to: string; type: 'ROAD' | 'TUNNEL'; distance: number }
/** Разметка стоянки: линия заруливания (от рулёжки к носу), курс носа в метрах карты (рад, 0 — восток, по часовой) */
export interface SvoStandGeom { heading: number; wide: boolean; lead: { x: number; y: number }[] }
export interface SvoTaxiway { ref?: string; points: { x: number; y: number }[]; /** Только для маршрутов: на карте эту линию не рисуем */ hidden?: boolean }

/** Граница севера и юга: ВПП лежат между комплексами B/C и D/E/F */
export const SVO_RUNWAY_MID_Y = ${runwayMidY};

`;
  writeFileSync(OUT, header
    + (OFFICIAL ? `/** Широта и долгота → единицы карты: подобие OpenStreetMap → схема, посчитанное по совпадающим стоянкам */\nexport const SVO_GEO = ${j({ lat0: LAT0, lon0: LON0, k: osm.geo.k, c: osm.geo.c, cx: CX, cy: CY })};\n\n` : '')
    + (OFFICIAL ? `/** Подписи со схемы: рулёжки и опорные объекты */\nexport const SVO_MAP_LABELS: { text: string; x: number; y: number; kind: 'taxi' | 'place' | 'terminal' }[] = ${j(osm.labels.filter((l: any) => inFrame(toM(l.y, l.x))).map((l: any) => ({ text: l.text, ...uPt(toM(l.y, l.x)), kind: l.kind })))};\n\n`
      + `/** Зоны стоянок: контуры слоя «Маркировка МС ВС» */\nexport const SVO_STAND_ZONES: { x: number; y: number }[][] = ${j(ways.filter(tagged('stand_zone', 'yes')).map(w => closedRing(geomOf(w))).filter((r): r is P[] => !!r && r.some(inFrame)).map(r => unitPoly(r, 1)))};\n\n` : '')
    + `export const SVO_BUILDINGS: SvoBuilding[] = [\n${lines(buildings)}\n];\n\n`
    + `/** Прочие здания у перрона: фон карты */\nexport const SVO_CONTEXT_BUILDINGS: { x: number; y: number }[][] = [\n${lines(others.map(o => unitPoly(o, 1)))}\n];\n\n`
    + `export const SVO_APRONS: { x: number; y: number }[][] = [\n${lines(aprons.map(a => unitPoly(a, 1)))}\n];\n\n`
    + `export const SVO_TAXIWAYS: SvoTaxiway[] = [\n${lines(taxiways.map(t => ({ ...(t.ref ? { ref: t.ref } : {}), points: t.pts.map(uPt), ...(OFFICIAL && hiddenTaxi(t) ? { hidden: true } : {}) })))}\n];\n\n`
    + `export const SVO_FACILITY_DEFS: SvoFacilityDef[] = [\n${lines(facOut)}\n];\n\n`
    + `export const SVO_NODE_DEFS: SvoNodeDef[] = [\n${lines(nodes)}\n];\n\n`
    + `export const SVO_EDGE_DEFS: SvoEdgeDef[] = [\n${lines(edges)}\n];\n\n`
    + `export const SVO_STAND_GEOMS: Record<string, SvoStandGeom> = ${j(geoms)};\n\n`
    + `/** Стоянки по терминалам: от ближайших к зданию к дальним */\nexport const SVO_STAND_GROUPS: Record<string, string[]> = ${j(groups)};\n\n`
    + `/** Дежурные стоянки у баз */\nexport const SVO_BASE_POSTS: Record<string, string[]> = ${j(posts)};\n`);
};

// ── SVG для проверки глазами ────────────────────────────────────────────────
function writePreview(dir: string, m: any) {
  mkdirSync(dir, { recursive: true });
  const path = (pts: P[], close = false) => pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('') + (close ? 'Z' : '');
  const out: string[] = [];
  for (const a of m.aprons) out.push(`<path d="${path(a, true)}" fill="#252c36"/>`);
  for (const t of m.taxiways) out.push(`<path d="${path(t.pts)}" stroke="#3a4250" stroke-width="22" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`);
  for (const r of m.runways) out.push(`<path d="${path([r.a, r.b])}" stroke="#505866" stroke-width="${r.width}"/>`);
  for (const o of m.others) out.push(`<path d="${path(o, true)}" fill="#1f242c" stroke="#39404c"/>`);
  for (const t of m.terminals) for (const r of t.rings) out.push(`<path d="${path(r, true)}" fill="#323a48" stroke="#8b96aa" stroke-width="1.5"/>`);
  for (const h of m.hangars) out.push(`<path d="${path(h.ring, true)}" fill="#2c3340" stroke="#8b96aa"/>`);
  for (const s of m.placed) {
    out.push(`<path d="${path(s.lead)}" stroke="#d9b44a" stroke-width="1.2" fill="none"/>`);
    out.push(`<circle cx="${s.center.x}" cy="${s.center.y}" r="${s.wide ? 6 : 4}" fill="${s.wide ? '#f08' : '#6cf'}"/><text x="${s.center.x + 5}" y="${s.center.y - 5}" fill="#fff" font-size="10" font-family="monospace">${s.ref}</text>`);
  }
  for (const e of m.edges) {
    const a = m.posOf.get(e.from), b = m.posOf.get(e.to);
    out.push(`<path d="${path([a, b])}" stroke="${e.type === 'TUNNEL' ? '#888' : e.from.startsWith('STAND_') || e.to.startsWith('STAND_') ? '#7a8' : '#fff'}" stroke-width="${e.type === 'TUNNEL' ? 2 : 2.2}" ${e.type === 'TUNNEL' ? 'stroke-dasharray="12 8"' : ''}/>`);
  }
  for (const [id, p] of m.posOf) if (!String(id).startsWith('WP_') && !String(id).startsWith('STAND_')) out.push(`<rect x="${p.x - 7}" y="${p.y - 7}" width="14" height="14" fill="#fa0"/><text x="${p.x + 9}" y="${p.y + 4}" fill="#fa0" font-size="12" font-family="monospace">${id}</text>`);
  const views: Record<string, number[]> = { all: [-2000, -1820, 4100, 2850], north: [-1300, -1600, 2300, 1050], south: [-1350, -350, 2000, 1150], nw: [-1250, -1350, 900, 600] };
  for (const [name, vb] of Object.entries(views)) {
    writeFileSync(`${dir}/svo-${name}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="${Math.round(2000 * vb[3] / vb[2])}" viewBox="${vb.join(' ')}"><rect x="${vb[0]}" y="${vb[1]}" width="${vb[2]}" height="${vb[3]}" fill="#12161c"/>${out.join('')}</svg>`);
  }
  if (m.problems.length) writeFileSync(`${dir}/problems.txt`, m.problems.join('\n'));
}

main().catch(e => { console.error(e); process.exit(1); });
