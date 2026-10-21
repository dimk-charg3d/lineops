/**
 * Сборка модели аэропорта Атланты (KATL) из OpenStreetMap.
 *
 *   npx esbuild scripts/atlanta/build.ts --bundle --platform=node --format=esm --outfile=/tmp/atl-build.mjs
 *   node /tmp/atl-build.mjs                 # качает данные с Overpass, пишет src/constants/airports/katl.ts
 *   ATL_CACHE=/tmp/atl node /tmp/atl-build.mjs   # те же данные из каталога (katl.json, katl_bld.json)
 *
 * Схема дорог и номера гейтов — из OSM (тот же конвейер, что «Загрузить по ИКАО»).
 * Базы смены — реальные объекты: ангары Delta TOC-1/2/3, North и South Hangar,
 * перроны вдоль концурсов. Привязка баз к ближайшей рулёжке — допущение модели.
 * Данные OpenStreetMap © участники OpenStreetMap, лицензия ODbL.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { buildLayoutFromOverpass, buildOverpassQuery, type OverpassResponse } from '../../src/services/osmImport';
import { validateAirfield } from '../../src/services/airfieldLayout';
import type { AirportElement } from '../../src/types';

const OUT = 'src/constants/airports/katl.ts';
const CACHE = process.env.ATL_CACHE;
/**
 * Рамка модели: пассажирский перрон T–F, ангары TOC и южный ангар Delta.
 * Весь аэропорт (≈ 6 × 7 км) в поле 4 × 2.8 км пришлось бы сжимать — время в
 * пути занижалось бы; в рамке масштаб 1, метры настоящие.
 */
const BOX = { south: 33.6262, north: 33.6462, west: -84.4458, east: -84.4082 };
const GATE = /^([TA-F])(\d{1,2})[A-Z]?$/;

async function overpass(query: string): Promise<any> {
  const res = await fetch('https://overpass-api.de/api/interpreter', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'LineOps-build/1.0' },
    body: `data=${encodeURIComponent(query)}`
  });
  if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`);
  return res.json();
}

async function load(name: string, query: string): Promise<any> {
  if (CACHE && existsSync(`${CACHE}/${name}.json`)) return JSON.parse(readFileSync(`${CACHE}/${name}.json`, 'utf8'));
  const data = await overpass(query);
  if (CACHE) { mkdirSync(CACHE, { recursive: true }); writeFileSync(`${CACHE}/${name}.json`, JSON.stringify(data)); }
  return data;
}

const BUILDINGS_QUERY = `[out:json][timeout:120];
area["aeroway"="aerodrome"]["icao"="KATL"]->.a;
(nwr(area.a)["aeroway"~"^(hangar|terminal|apron)$"];nwr(area.a)["name"~"Delta|TOC"];);
out center tags;`;

/** Реальные ориентиры баз: [подпись, тип, широта, долгота] */
const BASES: [string, 'HANGAR' | 'DUTY_STATION' | 'PARKING', number, number][] = [
  ['Delta TOC-1', 'HANGAR', 33.6435, -84.4158],
  ['Delta TOC-2', 'HANGAR', 33.6428, -84.4126],
  ['Delta TOC-3', 'HANGAR', 33.6428, -84.4098],
  ['Delta South Hangar', 'HANGAR', 33.6276, -84.4239],
  ['ПТО T', 'DUTY_STATION', 33.6412, -84.4414],
  ['ПТО A', 'DUTY_STATION', 33.6406, -84.4380],
  ['ПТО B', 'DUTY_STATION', 33.6406, -84.4345],
  ['ПТО C', 'DUTY_STATION', 33.6406, -84.4312],
  ['ПТО D', 'DUTY_STATION', 33.6406, -84.4278],
  ['ПТО E', 'DUTY_STATION', 33.6426, -84.4243],
  ['ПТО F', 'DUTY_STATION', 33.6391, -84.4200],
  ['Автопарк TechOps', 'PARKING', 33.6436, -84.4117],
  ['Автопарк Ramp 5', 'PARKING', 33.6406, -84.4275],
  ['Автопарк Ramp 2', 'PARKING', 33.6406, -84.4375],
  ['Автопарк Ramp 8', 'PARKING', 33.6391, -84.4209]
];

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

const main = async () => {
  const response: OverpassResponse = await load('katl', buildOverpassQuery('KATL'));
  const buildings = await load('katl_bld', BUILDINGS_QUERY);

  // Обрезка по рамке: линия, выходящая за неё и возвращающаяся, режется на отрезки, ложных рёбер нет
  const inBox = (n: { lat?: number; lon?: number }) => n.lat !== undefined && n.lon !== undefined
    && n.lat >= BOX.south && n.lat <= BOX.north && n.lon >= BOX.west && n.lon <= BOX.east;
  const inside = new Set<number>();
  for (const el of response.elements) if (el.type === 'node' && inBox(el)) inside.add(el.id);
  const clipped: OverpassResponse['elements'] = response.elements.filter(el => el.type === 'node' && inside.has(el.id));
  let seg = 0;
  for (const el of response.elements) {
    if (el.type !== 'way' || !el.nodes) continue;
    let run: number[] = [];
    const flush = () => { if (run.length >= 2) clipped.push({ ...el, id: el.id * 100 + seg++, nodes: run }); run = []; };
    for (const id of el.nodes) { if (inside.has(id)) run.push(id); else flush(); }
    flush();
  }
  response.elements = clipped;

  // Стоянками остаются только гейты концурсов: ангарные, грузовые и удалённые места в смену не входят
  for (const el of response.elements) {
    if (el.tags?.ref && !GATE.test(el.tags.ref)) delete el.tags.ref;
  }
  const result = buildLayoutFromOverpass(response, 'KATL');
  const { elements, connections } = result.layout;

  // Проекция линейна: восстанавливаем её по стоянкам, у которых известны широта и долгота
  const ll = new Map<string, { lat: number; lon: number }>();
  for (const el of response.elements) if (el.type === 'node' && el.lat !== undefined) ll.set(`OSM-${el.id}`, { lat: el.lat, lon: el.lon! });
  const anchors = elements.filter(e => e.kind === 'STAND' && ll.has(e.id));
  const lonMin = anchors.reduce((a, b) => (ll.get(a.id)!.lon < ll.get(b.id)!.lon ? a : b));
  const lonMax = anchors.reduce((a, b) => (ll.get(a.id)!.lon > ll.get(b.id)!.lon ? a : b));
  const latMin = anchors.reduce((a, b) => (ll.get(a.id)!.lat < ll.get(b.id)!.lat ? a : b));
  const latMax = anchors.reduce((a, b) => (ll.get(a.id)!.lat > ll.get(b.id)!.lat ? a : b));
  const kx = (lonMax.x - lonMin.x) / (ll.get(lonMax.id)!.lon - ll.get(lonMin.id)!.lon);
  const ky = (latMax.y - latMin.y) / (ll.get(latMax.id)!.lat - ll.get(latMin.id)!.lat);
  const toXY = (lat: number, lon: number) => ({
    x: lonMin.x + (lon - ll.get(lonMin.id)!.lon) * kx,
    y: latMin.y + (lat - ll.get(latMin.id)!.lat) * ky
  });

  // Прежние «ПТО-1» и «Автопарк» импортёра — снова обычные вершины
  for (const el of elements) if (el.kind === 'DUTY_STATION' || el.kind === 'PARKING') { (el as AirportElement).kind = 'WAYPOINT'; el.label = ''; delete (el as any).width; delete (el as any).height; }

  // Базы: ближайшая свободная вершина дорожной сети
  const taken = new Set<string>();
  const placed: string[] = [];
  for (const [label, kind, lat, lon] of BASES) {
    const { x, y } = toXY(lat, lon);
    let best: AirportElement | null = null; let bestD = Infinity;
    for (const el of elements) {
      if (el.kind !== 'WAYPOINT' || taken.has(el.id)) continue;
      const d = Math.hypot((el.x - x) * 40, (el.y - y) * 28);
      if (d < bestD) { bestD = d; best = el; }
    }
    if (!best || bestD > 600) { console.warn(`база «${label}»: ближайшая вершина в ${Math.round(bestD)} м — пропуск`); continue; }
    taken.add(best.id);
    best.kind = kind; best.label = label;
    best.width = kind === 'HANGAR' ? 14 : kind === 'PARKING' ? 10 : 8;
    best.height = kind === 'HANGAR' ? 7 : 6;
    placed.push(`${label} (${Math.round(bestD)} м от объекта)`);
  }

  // Второе и далее место у одного гейта («E15-2») — не отдельный гейт: остаётся точкой сети
  for (const el of elements) {
    if (el.kind === 'STAND' && !GATE.test(el.label)) { (el as AirportElement).kind = 'WAYPOINT'; el.label = ''; delete el.aircraftType; delete (el as any).width; delete (el as any).height; }
  }

  // Типы бортов и подписи гейтов
  const gateCount: Record<string, number> = {};
  const stands = elements.filter(e => e.kind === 'STAND').sort((a, b) => a.label.localeCompare(b.label, 'en', { numeric: true }));
  for (const st of stands) {
    const c = GATE.exec(st.label)![1];
    const i = gateCount[c] = (gateCount[c] ?? 0) + 1;
    st.aircraftType = FLEET[c][(i - 1) % FLEET[c].length];
  }

  const report = validateAirfield(elements, connections);
  const bld = buildings.elements.filter((e: any) => e.tags?.name && /TOC|Hangar/.test(e.tags.name)).length;
  const header = `/**
 * Аэропорт Атланты (KATL, Hartsfield–Jackson): схема перрона для режима «Свой полигон».
 * Файл создан скриптом scripts/atlanta/build.ts, вручную не правится.
 *
 * Источник: OpenStreetMap (© участники OpenStreetMap, лицензия ODbL), выгрузка ${new Date().toISOString().slice(0, 10)}.
 *   - дороги, ВПП и номера гейтов T, A–F — из OSM (${stands.length} гейтов; по данным ATL — 192);
 *   - базы смены: ангары Delta TOC-1/2/3, North и South Hangar — реальные объекты OSM (${bld} отметок);
 *   - ПТО по концурсам и автопарки — модельные базы у реальных перронов;
 *   - типы бортов по гейтам — допущение по публичному составу флота Delta.
 */
import type { AirportConnection, AirportElement } from '../../types';

`;
  const lines = (arr: unknown[]) => arr.map(x => '  ' + JSON.stringify(x)).join(',\n');
  const body = `export const KATL_ELEMENTS: AirportElement[] = [\n${lines(elements)}\n];\n\nexport const KATL_CONNECTIONS: AirportConnection[] = [\n${lines(connections)}\n];\n`;
  writeFileSync(OUT, header + body);
  console.log(JSON.stringify({ meta: result.meta, gates: stands.length, perConcourse: gateCount, bases: placed, report: { ready: report.ready, issues: report.issues, stands: report.stands, bases: report.bases, parkings: report.parkings, roadKm: Math.round(report.roadMeters / 100) / 10, maxWalkMin: Math.round(Math.max(...Object.values(report.standAccess).map(v => v.walkMin)) * 10) / 10, over15walk: Object.values(report.standAccess).filter(v => v.walkMin > 15).length } }, null, 1));
};
main().catch(e => { console.error(e); process.exit(1); });
