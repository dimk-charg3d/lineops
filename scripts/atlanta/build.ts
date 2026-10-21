/**
 * Сборка модели аэропорта Атланты (KATL) из OpenStreetMap.
 *
 *   npx esbuild scripts/atlanta/build.ts --bundle --platform=node --format=esm --outfile=/tmp/atl-build.mjs
 *   node /tmp/atl-build.mjs                      # качает данные с Overpass, пишет src/constants/airports/katl.ts
 *   ATL_CACHE=/tmp/atl node /tmp/atl-build.mjs   # те же данные из каталога (katl.json, katl_bld.json)
 *
 * Что берётся из OpenStreetMap как есть (координаты → метры → единицы карты):
 *   - гейты T и A–F (узлы gate / parking_position с номером);
 *   - контуры концурсов, терминалов и ангаров Delta TOC-1/2/3;
 *   - пять ВПП (в рамку попадают четыре).
 * Что строится заново: дороги. Сырая сеть OSM — сотни коротких отрезков и
 * обрывков, на карте она превращается в клубок. Здесь дороги — перроны между
 * концурсами, как в жизни: вдоль каждого прохода между зданиями идёт улица,
 * к ней от каждого гейта — короткий въезд, концы улиц сходятся на рулёжках
 * севернее и южнее концурсов (между ними и внутренними ВПП).
 * Базы смены привязаны к улицам; ПТО по концурсам и автопарки — модельные.
 * South Hangar Delta лежит за южными ВПП, дорога к нему шла бы через полосы — в модель не входит.
 *
 * Данные OpenStreetMap © участники OpenStreetMap, лицензия ODbL.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { buildOverpassQuery } from '../../src/services/osmImport';
import { validateAirfield } from '../../src/services/airfieldLayout';
import type { AirportConnection, AirportElement } from '../../src/types';

const OUT = 'src/constants/airports/katl.ts';
const CACHE = process.env.ATL_CACHE;
const GATE = /^([TA-F])(\d{1,2})$/;

/** Центр рамки: внутри — четыре ВПП, семь концурсов и ангары TOC */
const LAT0 = 33.6406;
const LON0 = -84.4267;
const M_PER_UNIT_X = 40;
const M_PER_UNIT_Y = 28;
const mx = (lon: number) => (lon - LON0) * 111320 * Math.cos((LAT0 * Math.PI) / 180);
const my = (lat: number) => (LAT0 - lat) * 110540;
const ux = (lon: number) => 50 + mx(lon) / M_PER_UNIT_X;
const uy = (lat: number) => 50 + my(lat) / M_PER_UNIT_Y;
const r1 = (v: number) => Math.round(v * 10) / 10;
const metersToX = (m: number) => m / M_PER_UNIT_X;
const metersToY = (m: number) => m / M_PER_UNIT_Y;

async function overpass(query: string): Promise<any> {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'LineOps-build/1.0' },
      body: `data=${encodeURIComponent(query)}`
    });
    if (res.ok) return res.json();
    if (attempt === 4) throw new Error(`Overpass HTTP ${res.status}`);
    await new Promise(r => setTimeout(r, 8000));
  }
}

async function load(name: string, query: string): Promise<any> {
  if (CACHE && existsSync(`${CACHE}/${name}.json`)) return JSON.parse(readFileSync(`${CACHE}/${name}.json`, 'utf8'));
  const data = await overpass(query);
  if (CACHE) { mkdirSync(CACHE, { recursive: true }); writeFileSync(`${CACHE}/${name}.json`, JSON.stringify(data)); }
  return data;
}

const BUILDINGS_QUERY = `[out:json][timeout:120];
area["aeroway"="aerodrome"]["icao"="KATL"]->.a;
(nwr(area.a)["aeroway"~"^(hangar|terminal)$"];nwr(area.a)["name"~"Delta TOC|Delta .*Hangar"];);
out center bb tags;`;

/** Типы бортов по концурсам: допущение по публичному составу флота Delta */
const FLEET: Record<string, string[]> = {
  T: ['Airbus A321neo', 'Boeing 737-800'],
  A: ['Boeing 737-800', 'Airbus A321neo', 'Airbus A320-200'],
  B: ['Airbus A321neo', 'Boeing 737-800', 'Airbus A220-300'],
  C: ['Boeing 757-200', 'Airbus A321neo', 'Boeing 737-800'],
  D: ['Airbus A320-200', 'Boeing 737-800', 'Airbus A220-300'],
  E: ['Airbus A330-300', 'Boeing 767-300ER', 'Boeing 737-800'],
  F: ['Airbus A350-900', 'Airbus A330-300', 'Boeing 767-300ER']
};

interface Box { name: string; minlat: number; maxlat: number; minlon: number; maxlon: number; clat: number; clon: number }

const main = async () => {
  const osm = await load('katl', buildOverpassQuery('KATL'));
  const bld = await load('katl_bld', BUILDINGS_QUERY);

  // ── здания: контуры по рамкам OSM ───────────────────────────────────────────
  const boxes: Box[] = bld.elements.filter((e: any) => e.bounds && e.tags?.name).map((e: any) => ({
    name: e.tags.name, ...e.bounds,
    clat: (e.bounds.minlat + e.bounds.maxlat) / 2, clon: (e.bounds.minlon + e.bounds.maxlon) / 2
  }));
  const area = (b: Box) => (b.maxlat - b.minlat) * (b.maxlon - b.minlon);
  const biggest = (name: string) => boxes.filter(b => b.name === name).sort((a, b) => area(b) - area(a))[0];
  const concourse = Object.fromEntries('TABCDEF'.split('').map(c => [c, biggest(`Concourse ${c}`)])) as Record<string, Box>;

  // ── гейты: узлы с номером, по одному на номер ───────────────────────────────
  const gates = new Map<string, { lat: number; lon: number }>();
  const nodes = new Map<number, { lat: number; lon: number }>();
  for (const e of osm.elements) if (e.type === 'node') nodes.set(e.id, { lat: e.lat, lon: e.lon });
  const addGate = (ref: string | undefined, p?: { lat: number; lon: number }) => {
    if (!ref || !p || !GATE.test(ref) || gates.has(ref)) return;
    const x = mx(p.lon), y = my(p.lat);
    if (Math.abs(x) > 1950 || Math.abs(y) > 1350) return;
    gates.set(ref, p);
  };
  // Место стоянки борта (линия parking_position, конец у здания) стоит снаружи концурса;
  // узел gate лежит внутри здания — он только запасной вариант
  for (const e of osm.elements) {
    if (e.type === 'way' && e.tags?.aeroway === 'parking_position' && e.nodes) addGate(e.tags.ref, nodes.get(e.nodes[e.nodes.length - 1]));
  }
  for (const e of osm.elements) {
    if (e.type === 'node' && e.tags?.aeroway === 'parking_position') addGate(e.tags.ref, e);
  }
  for (const e of osm.elements) {
    if (e.type === 'node' && e.tags?.aeroway === 'gate') addGate(e.tags.ref, e);
  }

  // ── улицы между концурсами ──────────────────────────────────────────────────
  const order = 'TABCDEF'.split('');
  const edge = (c: string, side: 'W' | 'E') => (side === 'W' ? mx(concourse[c].minlon) : mx(concourse[c].maxlon));
  const corridors: { id: string; x: number }[] = [{ id: 'W-T', x: edge('T', 'W') - 70 }];
  for (let i = 0; i < order.length - 1; i++) {
    corridors.push({ id: `${order[i]}${order[i + 1]}`, x: (edge(order[i], 'E') + edge(order[i + 1], 'W')) / 2 });
  }
  corridors.push({ id: 'E-F', x: edge('F', 'E') + 70 });

  const assigned = new Map<string, string[]>();
  for (const [ref, p] of gates) {
    const x = mx(p.lon);
    const c = corridors.reduce((a, b) => (Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a));
    assigned.set(c.id, [...(assigned.get(c.id) ?? []), ref]);
  }
  const used = corridors.filter(c => assigned.has(c.id));

  // Положение гейтов в метрах. Настоящие места стоят иногда в 4–7 м друг от друга (спаренные
  // и «разъёмные» стоянки) — плашки на карте слипаются, поэтому с каждой стороны улицы гейты
  // раздвигаются вдоль неё минимум на MIN_GAP_M (сдвиг по улице не больше нескольких десятков метров)
  const MIN_GAP_M = 32;
  const pos = new Map<string, { x: number; y: number }>();
  for (const [ref, p] of gates) pos.set(ref, { x: mx(p.lon), y: my(p.lat) });
  let maxShift = 0;
  for (const c of used) {
    for (const east of [false, true]) {
      const side = assigned.get(c.id)!.filter(ref => (pos.get(ref)!.x >= c.x) === east).sort((a, b) => pos.get(a)!.y - pos.get(b)!.y);
      // релаксация: тесная пара расходится поровну в обе стороны, так сдвиг не копится вдоль ряда
      for (let pass = 0; pass < 200; pass++) {
        let moved = false;
        for (let i = 1; i < side.length; i++) {
          const prev = pos.get(side[i - 1])!, cur = pos.get(side[i])!;
          const need = prev.y + MIN_GAP_M - cur.y;
          if (need > 0.5) { prev.y -= need / 2; cur.y += need / 2; moved = true; }
        }
        if (!moved) break;
      }
      for (const ref of side) maxShift = Math.max(maxShift, Math.abs(pos.get(ref)!.y - my(gates.get(ref)!.lat)));
    }
  }

  const allY = [...pos.values()].map(p => p.y);
  const yTop = Math.min(...allY) - 130;
  const yBottom = Math.max(...allY) + 130;

  const elements: AirportElement[] = [];
  const connections: AirportConnection[] = [];
  const wp = (id: string, xm: number, ym: number) => { elements.push({ id, kind: 'WAYPOINT', label: '', x: r1(50 + xm / M_PER_UNIT_X), y: r1(50 + ym / M_PER_UNIT_Y) }); return id; };
  let road = 0;
  const link = (a: string, b: string) => { connections.push({ id: `R-${road++}`, from: a, to: b, kind: 'ROAD' }); };

  // концы улиц на северной и южной рулёжках
  const north: { id: string; x: number }[] = [];
  const south: { id: string; x: number }[] = [];
  const junctions = new Map<string, { id: string; y: number }[]>();

  for (const c of used) {
    const refs = assigned.get(c.id)!;
    const rows: number[] = [];
    // въезды: одна вершина улицы на строку гейтов (шаг 12 м), чтобы не плодить вершины
    const byRow = new Map<number, string[]>();
    for (const ref of refs) {
      const row = Math.round(pos.get(ref)!.y / 12) * 12;
      byRow.set(row, [...(byRow.get(row) ?? []), ref]);
      if (!rows.includes(row)) rows.push(row);
    }
    rows.sort((a, b) => a - b);
    const chain: { id: string; y: number }[] = [];
    chain.push({ id: wp(`J-${c.id}-N`, c.x, yTop), y: yTop });
    north.push({ id: chain[0].id, x: c.x });
    for (const row of rows) chain.push({ id: wp(`J-${c.id}-${row}`, c.x, row), y: row });
    chain.push({ id: wp(`J-${c.id}-S`, c.x, yBottom), y: yBottom });
    south.push({ id: chain[chain.length - 1].id, x: c.x });
    for (let i = 0; i < chain.length - 1; i++) link(chain[i].id, chain[i + 1].id);
    junctions.set(c.id, chain);

    for (const row of rows) {
      const j = chain.find(q => q.y === row)!;
      for (const ref of byRow.get(row)!) {
        const p = pos.get(ref)!;
        const letter = ref[0];
        const n = [...gates.keys()].filter(k => k[0] === letter).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).indexOf(ref);
        elements.push({
          id: `G-${ref}`, kind: 'STAND', label: ref, x: r1(50 + p.x / M_PER_UNIT_X), y: r1(50 + p.y / M_PER_UNIT_Y), width: 2, height: 2,
          aircraftType: FLEET[letter][n % FLEET[letter].length]
        });
        link(j.id, `G-${ref}`);
      }
    }
  }

  // северная и южная рулёжки поверх концов улиц, продолжены на восток к ангарам
  const tocBoxes = ['Delta TOC1', 'Delta TOC2', 'Delta TOC3'].map(n => biggest(n));
  const eastX = Math.max(...tocBoxes.map(b => mx(b.maxlon))) + 120;
  const farEast = (arr: { id: string; x: number }[], y: number, tag: string) => {
    arr.sort((a, b) => a.x - b.x);
    const end = wp(`T-${tag}-E`, eastX, y);
    const chain = [...arr.map(a => a.id), end];
    for (let i = 0; i < chain.length - 1; i++) link(chain[i], chain[i + 1]);
    return end;
  };
  const nEnd = farEast(north, yTop, 'N');
  const sEnd = farEast(south, yBottom, 'S');

  // ангары TOC: улица вдоль их южной стороны, въезд к каждому
  const toc = tocBoxes.map((b, i) => ({ b, label: `Delta TOC-${i + 1}` })).sort((a, b) => a.b.clon - b.b.clon);
  const yRow = Math.max(...toc.map(t => my(t.b.minlat))) + 70;
  const rowChain: { id: string; x: number }[] = [];
  const fCorridor = used.find(c => c.id === 'E-F') ?? used.find(c => c.id === 'EF');
  const startX = fCorridor ? fCorridor.x : edge('F', 'E') + 70;
  rowChain.push({ id: wp('J-TOC-W', startX, yRow), x: startX });
  const hangarIds: string[] = [];
  for (const t of toc) {
    const cx = mx(t.b.clon);
    const j = wp(`J-${t.label}`, cx, yRow);
    rowChain.push({ id: j, x: cx });
    const el: AirportElement = { id: `H-${t.label}`, kind: 'HANGAR', label: t.label.replace('Delta ', ''), x: r1(ux(t.b.clon)), y: r1(uy(t.b.clat)), width: r1(metersToX(Math.min(300, (t.b.maxlon - t.b.minlon) * 92380))), height: r1(metersToY((t.b.maxlat - t.b.minlat) * 110540)) };
    elements.push(el);
    hangarIds.push(el.id);
    link(j, el.id);
  }
  const eastMid = wp('J-TOC-E', eastX, yRow);
  rowChain.push({ id: eastMid, x: eastX });
  for (let i = 0; i < rowChain.length - 1; i++) link(rowChain[i].id, rowChain[i + 1].id);
  // восточная улица: север — ангары — юг
  link(nEnd, eastMid);
  link(eastMid, sEnd);
  // западный конец улицы ангаров — к ближайшей вершине улицы концурса F
  const fChain = fCorridor ? junctions.get(fCorridor.id) : undefined;
  if (fChain) {
    const near = fChain.reduce((a, b) => (Math.abs(b.y - yRow) < Math.abs(a.y - yRow) ? b : a));
    link(near.id, rowChain[0].id);
  } else {
    link(north[north.length - 1].id, rowChain[0].id);
  }

  // ── базы смены на улицах ────────────────────────────────────────────────────
  const setBase = (id: string, kind: 'DUTY_STATION' | 'PARKING', label: string) => {
    const el = elements.find(e => e.id === id)!;
    el.kind = kind; el.label = label;
    if (kind === 'PARKING') { el.width = 4; el.height = 2.5; }
  };
  const taken = new Map<string, number>();
  const mid = (cid: string) => {
    const ch = junctions.get(cid);
    if (!ch) return null;
    const inner = ch.slice(1, -1);
    // вторая база на той же улице — не на том же месте
    const n = taken.get(cid) ?? 0;
    taken.set(cid, n + 1);
    return inner[Math.min(inner.length - 1, Math.floor(inner.length * (n === 0 ? 0.5 : 0.8)))].id;
  };
  const baseCorridor: Record<string, string> = { T: 'TA', A: 'AB', B: 'BC', C: 'CD', D: 'DE', E: 'EF', F: 'EF' };
  const placedBases: string[] = [];
  for (const c of order) {
    const cid = used.find(u => u.id === baseCorridor[c])?.id ?? used.find(u => u.id.includes(c))?.id;
    const id = cid && mid(cid);
    if (!id || elements.find(e => e.id === id)!.kind !== 'WAYPOINT') continue;
    setBase(id, 'DUTY_STATION', `ПТО ${c}`);
    placedBases.push(`ПТО ${c}`);
  }
  const depotCorridors = ['TA', 'BC', 'DE', 'EF'];
  const depotLabels = ['Парк T–A', 'Парк B–C', 'Парк D–E', 'Парк E–F'];
  depotCorridors.forEach((cid, i) => {
    const ch = junctions.get(cid);
    if (!ch) return;
    const inner = ch.slice(1, -1).filter(j => elements.find(e => e.id === j.id)!.kind === 'WAYPOINT');
    const j = inner[Math.floor(inner.length * 0.25)];
    if (j) { setBase(j.id, 'PARKING', depotLabels[i]); placedBases.push(depotLabels[i]); }
  });
  // автопарк техцентра Delta — на улице вдоль ангаров
  const techOps = rowChain.find(r => r.id === 'J-TOC-W')!;
  setBase(techOps.id, 'PARKING', 'Парк TOC');
  placedBases.push('Парк TOC');

  // ── здания и ВПП ────────────────────────────────────────────────────────────
  const box = (id: string, label: string, b: Box, minW = 0) => {
    const w = Math.max(minW, (b.maxlon - b.minlon) * 92380);
    const h = (b.maxlat - b.minlat) * 110540;
    elements.push({ id, kind: 'TERMINAL', label, x: r1(ux(b.clon)), y: r1(uy(b.clat)), width: r1(metersToX(w)), height: r1(metersToY(h)) });
  };
  for (const c of order) box(`C-${c}`, c, concourse[c]);
  const dom = biggest('Domestic Terminal'); if (dom) box('TERM-DOM', 'Domestic Terminal', dom);
  const intl = biggest('Maynard H. Jackson Junior International Terminal'); if (intl) box('TERM-INT', 'International Terminal', intl);

  const runways: [string, number, number, number, number][] = [];
  const nodeById = nodes;
  for (const e of osm.elements) {
    if (e.type !== 'way' || e.tags?.aeroway !== 'runway' || !e.nodes) continue;
    const pts = e.nodes.map((i: number) => nodeById.get(i)).filter(Boolean) as { lat: number; lon: number }[];
    const lons = pts.map(p => p.lon), lats = pts.map(p => p.lat);
    if (Math.max(...lons) - Math.min(...lons) < 0.01) continue;
    const clat = (Math.min(...lats) + Math.max(...lats)) / 2;
    if (Math.abs(my(clat)) > 1380) continue;
    runways.push([e.tags.ref ?? 'ВПП', clat, Math.min(...lons), Math.max(...lons), e.id]);
  }
  for (const [ref, clat, lo, hi, id] of runways) {
    const w = (hi - lo) * 92380;
    elements.push({ id: `RWY-${id}`, kind: 'RUNWAY', label: `ВПП ${ref}`, x: r1(ux((lo + hi) / 2)), y: r1(uy(clat)), width: r1(metersToX(w)), height: 1.6 });
  }

  // ── итог ────────────────────────────────────────────────────────────────────
  const report = validateAirfield(elements, connections);
  const stands = elements.filter(e => e.kind === 'STAND');
  const perConcourse: Record<string, number> = {};
  for (const s of stands) perConcourse[s.label[0]] = (perConcourse[s.label[0]] ?? 0) + 1;

  const header = `/**
 * Аэропорт Атланты (KATL, Hartsfield–Jackson): схема перрона для режима «Свой полигон».
 * Файл создан скриптом scripts/atlanta/build.ts, вручную не правится.
 *
 * Источник: OpenStreetMap (© участники OpenStreetMap, лицензия ODbL), выгрузка ${new Date().toISOString().slice(0, 10)}.
 *   - гейты T и A–F с настоящими координатами (${stands.length} гейтов; по данным ATL — 192);
 *   - контуры 7 концурсов, терминалов и ангаров Delta TOC-1/2/3, четыре ВПП;
 *   - улицы перрона построены заново между концурсами; ПТО и автопарки — модельные базы;
 *   - типы бортов по гейтам — допущение по публичному составу флота Delta.
 */
import type { AirportConnection, AirportElement } from '../../types';

`;
  const lines = (arr: unknown[]) => arr.map(x => '  ' + JSON.stringify(x)).join(',\n');
  writeFileSync(OUT, header + `export const KATL_ELEMENTS: AirportElement[] = [\n${lines(elements)}\n];\n\nexport const KATL_CONNECTIONS: AirportConnection[] = [\n${lines(connections)}\n];\n`);
  console.log(JSON.stringify({
    elements: elements.length, connections: connections.length, gates: stands.length, perConcourse, maxGateShiftM: Math.round(maxShift),
    corridors: used.map(u => `${u.id}:${assigned.get(u.id)!.length}`), bases: placedBases,
    runways: runways.map(r => r[0]),
    report: { ready: report.ready, issues: report.issues, roadKm: Math.round(report.roadMeters / 100) / 10, maxWalkMin: Math.round(Math.max(...Object.values(report.standAccess).map(v => v.walkMin)) * 10) / 10, over15walk: Object.values(report.standAccess).filter(v => v.walkMin > 15).length }
  }, null, 1));
};
main().catch(e => { console.error(e); process.exit(1); });
