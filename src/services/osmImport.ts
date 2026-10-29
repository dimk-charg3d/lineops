/**
 * ============================================================================
 * ИМПОРТ АЭРОПОРТА ПО КОДУ ИКАО ИЗ OPENSTREETMAP
 * ----------------------------------------------------------------------------
 * Строит схему перрона (`AirfieldLayout`) из публичных данных OSM, чтобы LineOps
 * не был привязан к Шереметьево: достаточно ввести код ИКАО в редакторе полигона.
 *
 * Конвейер:
 *   1. запрос к Overpass API с перебором зеркал и повторами (сеть — только здесь);
 *   2. разбор: берём рулёжки и стояночные места; ВПП остаётся только картинкой —
 *      пешком или на машине по полосе не ездят, поэтому в граф она не попадает;
 *   3. упрощение: вершинами остаются концы линий, пересечения и стоянки;
 *   4. отсечение обрывков: остаётся наибольшая связная компонента;
 *   5. проекция в координаты карты 0..100 с сохранением метров
 *      (1 ед. по X = 40 м, 1 ед. по Y = 28 м, как в `distBetweenMeters`);
 *   6. проверка `validateAirfield`.
 *
 * Данные OpenStreetMap © участники OpenStreetMap, лицензия ODbL.
 * Модуль не зависит от React; `fetch` передаётся параметром, поэтому тесты идут без сети.
 * ============================================================================
 */

import type { AirportConnection, AirportElement } from '../types/index';
import { validateAirfield, type AirfieldLayout, type AirfieldReport } from './airfieldLayout';
import { buildAirportModel, type AirportModel, type OverpassGeomResponse } from './airportBuilder';
import { loadLocalAirport, type LocalFetch } from './airportCatalog';

/** Публичные зеркала Overpass: основное регулярно отвечает 429/обрывает соединение */
export const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
];

/** Единицы карты: 100% по X = 4000 м, по Y = 2800 м */
const METERS_PER_UNIT_X = 40;
const METERS_PER_UNIT_Y = 28;
/** Поля карты в единицах */
const MARGIN = 4;
const USABLE_X = 100 - 2 * MARGIN;
const USABLE_Y = 100 - 2 * MARGIN;
/** Стоянку вне дорожной сети подключаем к ближайшей вершине, если она не дальше, м */
const MAX_STAND_ATTACH_M = 150;
/** Тип ВС по умолчанию: OSM не знает, какие борта принимает стоянка */
const DEFAULT_AIRCRAFT = 'Airbus A320-200';

export type OsmImportErrorCode = 'BAD_ICAO' | 'NETWORK' | 'NOT_FOUND' | 'EMPTY_GRAPH';

export class OsmImportError extends Error {
  code: OsmImportErrorCode;
  constructor(code: OsmImportErrorCode, message: string) {
    super(message);
    this.name = 'OsmImportError';
    this.code = code;
  }
}

export interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  nodes?: number[];
  tags?: Record<string, string>;
}

export interface OverpassResponse {
  elements: OverpassElement[];
}

export type FetchLike = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string }
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export interface FetchOptions {
  fetchImpl?: FetchLike;
  mirrors?: string[];
  /** Полных обходов списка зеркал */
  rounds?: number;
  pauseMs?: number;
  onRetry?: (info: { mirror: string; round: number; reason: string }) => void;
}

export function isValidIcao(code: string): boolean {
  return /^[A-Z]{4}$/.test(code);
}

/** Один запрос: объекты внутри области аэродрома с данным ИКАО */
export function buildOverpassQuery(icao: string): string {
  return [
    '[out:json][timeout:90];',
    `area["aeroway"="aerodrome"]["icao"="${icao}"]->.a;`,
    '(',
    '  way(area.a)["aeroway"~"^(taxiway|taxilane|parking_position|runway|terminal|hangar)$"];',
    '  way(area.a)["building"~"^(terminal|hangar)$"];',
    '  node(area.a)["aeroway"~"^(parking_position|gate)$"];',
    ');',
    '(._;>;);',
    'out body;'
  ].join('\n');
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Выгрузка из Overpass с перебором зеркал; бросает `OsmImportError` */
export async function fetchAirportOverpass(icao: string, opts: FetchOptions = {}): Promise<OverpassResponse> {
  if (!isValidIcao(icao)) {
    throw new OsmImportError('BAD_ICAO', 'Код ИКАО — четыре латинские буквы, например UUEE.');
  }
  return postOverpass<OverpassResponse>(buildOverpassQuery(icao), `Аэродром ${icao} не найден в OpenStreetMap или в нём нет рулёжек.`, opts);
}

/** Запрос к Overpass с перебором зеркал и повторами; пустой ответ — NOT_FOUND без опроса остальных зеркал */
async function postOverpass<T extends { elements: unknown[] }>(query: string, notFound: string, opts: FetchOptions): Promise<T> {
  const doFetch: FetchLike = opts.fetchImpl ?? ((url, init) => fetch(url, init));
  const mirrors = opts.mirrors ?? OVERPASS_MIRRORS;
  const rounds = opts.rounds ?? 2;
  const pauseMs = opts.pauseMs ?? 1500;
  const body = `data=${encodeURIComponent(query)}`;

  let lastReason = 'нет ответа';
  for (let round = 1; round <= rounds; round++) {
    for (const mirror of mirrors) {
      try {
        const res = await doFetch(mirror, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as T;
        if (!json || !Array.isArray(json.elements)) throw new Error('неожиданный формат ответа');
        if (json.elements.length === 0) throw new OsmImportError('NOT_FOUND', notFound);
        return json;
      } catch (err) {
        if (err instanceof OsmImportError) throw err;
        lastReason = err instanceof Error ? err.message : String(err);
        opts.onRetry?.({ mirror, round, reason: lastReason });
      }
    }
    if (round < rounds && pauseMs > 0) await sleep(pauseMs);
  }
  throw new OsmImportError('NETWORK', `Overpass недоступен (${lastReason}). Попробуйте позже или «Пример без сети».`);
}

export interface OsmImportMeta {
  icao: string;
  name: string;
  vertices: number;
  edges: number;
  stands: number;
  runways: number;
  /** Контуры терминалов и ангаров */
  buildings: number;
  /** Масштаб сжатия: 1 — метры сохранены; < 1 — аэропорт не помещается и сжат */
  scale: number;
  /** Стоянки, которые не удалось подключить к дорогам */
  droppedStands: number;
  /** Рёбра/вершины, отсечённые как оторванные обрывки */
  droppedFragments: number;
}

export interface OsmImportResult {
  layout: AirfieldLayout;
  report: AirfieldReport;
  meta: OsmImportMeta;
}

interface NodeInfo {
  lat: number;
  lon: number;
  tags: Record<string, string>;
}

const ROUTABLE = new Set(['taxiway', 'taxilane', 'parking_position']);
const STAND_TAGS = new Set(['parking_position', 'gate']);
/** Больше зданий на схеме не нужно: подписи и стоянки теряются на фоне мелких построек */
const MAX_BUILDINGS = 60;
const MAX_OUTLINE_POINTS = 40;
/** Здание меньше этого (в единицах карты) на схеме не видно */
const MIN_BUILDING_UNITS = 0.8;

const isBuildingWay = (w: OverpassElement) => {
  const t = w.tags ?? {};
  return ['terminal', 'hangar'].includes(t.aeroway ?? '') || ['terminal', 'hangar'].includes(t.building ?? '');
};

const metersXY = (lat: number, lon: number, lat0: number, lon0: number) => ({
  mx: (lon - lon0) * 111320 * Math.cos((lat0 * Math.PI) / 180),
  my: (lat0 - lat) * 110540
});

/** Преобразует ответ Overpass в схему полигона. Чистая функция */
export function buildLayoutFromOverpass(response: OverpassResponse, icao: string): OsmImportResult {
  const nodes = new Map<number, NodeInfo>();
  const ways: OverpassElement[] = [];
  let aerodromeName = icao;

  for (const el of response.elements) {
    if (el.type === 'node' && el.lat !== undefined && el.lon !== undefined) {
      nodes.set(el.id, { lat: el.lat, lon: el.lon, tags: el.tags ?? {} });
    } else if (el.type === 'way') {
      if (el.tags?.aeroway === 'aerodrome') {
        aerodromeName = el.tags['name:ru'] || el.tags.name || icao;
      } else {
        ways.push(el);
      }
    }
  }

  const routableWays = ways.filter(w => ROUTABLE.has(w.tags?.aeroway ?? '') && (w.nodes?.length ?? 0) >= 2);
  const buildingWays = ways.filter(w => isBuildingWay(w) && (w.nodes?.length ?? 0) >= 4 && w.nodes![0] === w.nodes![w.nodes!.length - 1]);
  const runwayWays = ways.filter(w => w.tags?.aeroway === 'runway' && (w.nodes?.length ?? 0) >= 2);

  // Стоянка из узла с тегом или из конца линии parking_position с ref
  const standRefByNode = new Map<number, string>();
  for (const [id, n] of nodes) {
    if (STAND_TAGS.has(n.tags.aeroway ?? '') && n.tags.ref) standRefByNode.set(id, n.tags.ref);
  }
  for (const w of routableWays) {
    if (w.tags?.aeroway === 'parking_position' && w.tags.ref && w.nodes) {
      const last = w.nodes[w.nodes.length - 1];
      if (!standRefByNode.has(last)) standRefByNode.set(last, w.tags.ref);
    }
  }

  // Использование узлов линиями: вершина = конец линии, пересечение или стоянка
  const usage = new Map<number, number>();
  for (const w of routableWays) {
    for (const id of w.nodes!) if (nodes.has(id)) usage.set(id, (usage.get(id) ?? 0) + 1);
  }

  /** Строит граф; `extra` — узлы, которые обязаны стать вершинами (точки подключения стоянок) */
  const buildGraph = (extra: Set<number>) => {
    const isVertex = (id: number, index: number, length: number) =>
      index === 0 || index === length - 1 || (usage.get(id) ?? 0) >= 2 || standRefByNode.has(id) || extra.has(id);
    const edgeKeys = new Set<string>();
    const edges: [number, number][] = [];
    const vertices = new Set<number>();
    for (const w of routableWays) {
      const ids = w.nodes!.filter(id => nodes.has(id));
      let prev: number | null = null;
      ids.forEach((id, index) => {
        if (!isVertex(id, index, ids.length)) return;
        vertices.add(id);
        if (prev !== null && prev !== id) {
          const key = prev < id ? `${prev}-${id}` : `${id}-${prev}`;
          if (!edgeKeys.has(key)) {
            edgeKeys.add(key);
            edges.push([prev, id]);
          }
        }
        prev = id;
      });
    }
    // Наибольшая связная компонента
    const adjacency = new Map<number, number[]>();
    for (const [x, y] of edges) {
      if (!adjacency.has(x)) adjacency.set(x, []);
      if (!adjacency.has(y)) adjacency.set(y, []);
      adjacency.get(x)!.push(y);
      adjacency.get(y)!.push(x);
    }
    let comp: Set<number> = new Set();
    const seen = new Set<number>();
    for (const start of adjacency.keys()) {
      if (seen.has(start)) continue;
      const cur = new Set<number>();
      const stack = [start];
      seen.add(start);
      while (stack.length) {
        const v = stack.pop()!;
        cur.add(v);
        for (const nb of adjacency.get(v) ?? []) {
          if (!seen.has(nb)) { seen.add(nb); stack.push(nb); }
        }
      }
      if (cur.size > comp.size) comp = cur;
    }
    return { edges, vertices, best: comp };
  };

  const pass1 = buildGraph(new Set());
  if (pass1.best.size < 2) {
    throw new OsmImportError('EMPTY_GRAPH', `В данных ${icao} нет связной сети рулёжек.`);
  }

  // Узлы линий основной компоненты — кандидаты для подключения стоянок вне дорог
  const networkNodeIds = new Set<number>();
  for (const w of routableWays) {
    const ids = w.nodes!.filter(id => nodes.has(id));
    if (ids.some(id => pass1.best.has(id))) ids.forEach(id => networkNodeIds.add(id));
  }

  // Стоянки вне дорожной сети: подключаем к ближайшему узлу сети в пределах MAX_STAND_ATTACH_M
  const lat0 = [...pass1.best].reduce((sum, id) => sum + nodes.get(id)!.lat, 0) / pass1.best.size;
  const lon0 = [...pass1.best].reduce((sum, id) => sum + nodes.get(id)!.lon, 0) / pass1.best.size;
  const distMeters = (a2: number, b2: number) => {
    const na = nodes.get(a2)!; const nb = nodes.get(b2)!;
    const pa = metersXY(na.lat, na.lon, lat0, lon0); const pb = metersXY(nb.lat, nb.lon, lat0, lon0);
    return Math.hypot(pa.mx - pb.mx, pa.my - pb.my);
  };
  const attach: [number, number][] = [];
  const extraVertices = new Set<number>();
  let droppedStands = 0;
  const standCandidates = [...standRefByNode.keys()].filter(id => nodes.has(id));
  const standIds: number[] = [];
  for (const id of standCandidates) {
    if (pass1.best.has(id)) { standIds.push(id); continue; }
    if (networkNodeIds.has(id)) { extraVertices.add(id); standIds.push(id); continue; }
    let nearest = -1; let nearestD = Infinity;
    for (const v of networkNodeIds) {
      const d = distMeters(id, v);
      if (d < nearestD) { nearestD = d; nearest = v; }
    }
    if (nearest >= 0 && nearestD <= MAX_STAND_ATTACH_M) {
      attach.push([id, nearest]);
      extraVertices.add(nearest);
      standIds.push(id);
    } else {
      droppedStands++;
    }
  }

  // Второй проход: точки подключения стали вершинами графа
  const pass2 = buildGraph(extraVertices);
  const best = pass2.best;
  const keptEdges = pass2.edges.filter(([x, y]) => best.has(x) && best.has(y));
  const droppedFragments = pass2.vertices.size - best.size;
  const keptIds = [...best];

  // Проекция: метры от центра, затем в единицы карты (lat0/lon0 заданы выше)
  const involved = [...new Set([...keptIds, ...standIds])];
  const pts = new Map<number, { mx: number; my: number }>();
  for (const id of involved) {
    const n = nodes.get(id)!;
    pts.set(id, metersXY(n.lat, n.lon, lat0, lon0));
  }
  for (const w of runwayWays) {
    for (const id of w.nodes!) {
      const n = nodes.get(id);
      if (n && !pts.has(id)) pts.set(id, metersXY(n.lat, n.lon, lat0, lon0));
    }
  }
  // Рамка карты: сеть и стоянки; ВПП добавляется в рамку, если это почти не сжимает масштаб
  const boundsOf = (ids: number[]) => ids.reduce((acc, id) => {
    const p = pts.get(id)!;
    return { minX: Math.min(acc.minX, p.mx), maxX: Math.max(acc.maxX, p.mx), minY: Math.min(acc.minY, p.my), maxY: Math.max(acc.maxY, p.my) };
  }, { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity });
  const fitScale = (bd: { minX: number; maxX: number; minY: number; maxY: number }) =>
    Math.min(
      1,
      (USABLE_X * METERS_PER_UNIT_X) / Math.max(1, bd.maxX - bd.minX),
      (USABLE_Y * METERS_PER_UNIT_Y) / Math.max(1, bd.maxY - bd.minY)
    );
  for (const w of buildingWays) {
    for (const id of w.nodes!) {
      const n = nodes.get(id);
      if (n && !pts.has(id)) pts.set(id, metersXY(n.lat, n.lon, lat0, lon0));
    }
  }
  const runwayNodeIds = runwayWays.flatMap(w => w.nodes!.filter(id => pts.has(id)));
  const netOnly = boundsOf(involved);
  const withRunways = boundsOf([...involved, ...runwayNodeIds]);
  const useRunwaysInFrame = runwayNodeIds.length > 0 && fitScale(withRunways) >= 0.7 * fitScale(netOnly);
  const netBounds = useRunwaysInFrame ? withRunways : netOnly;
  const scale = fitScale(netBounds);

  const toUnits = (id: number) => {
    const p = pts.get(id)!;
    return {
      x: MARGIN + ((p.mx - netBounds.minX) * scale) / METERS_PER_UNIT_X,
      y: MARGIN + ((p.my - netBounds.minY) * scale) / METERS_PER_UNIT_Y
    };
  };
  const round1 = (v: number) => Math.round(v * 10) / 10;

  const elements: AirportElement[] = [];
  const idOf = (osm: number) => `OSM-${osm}`;
  const usedLabels = new Map<string, number>();
  const standSet = new Set(standIds);
  const nonStandVertices = keptIds.filter(id => !standSet.has(id));

  // База смены и автопарк: ближайшие к центру стоянок вершины без стоянок
  const standCenter = standIds.length
    ? standIds.reduce((s, id) => ({ x: s.x + toUnits(id).x, y: s.y + toUnits(id).y }), { x: 0, y: 0 })
    : { x: 50, y: 50 };
  const cx = standIds.length ? standCenter.x / standIds.length : 50;
  const cy = standIds.length ? standCenter.y / standIds.length : 50;
  const byCenter = [...nonStandVertices].sort((a, b) => {
    const pa = toUnits(a); const pb = toUnits(b);
    return Math.hypot(pa.x - cx, pa.y - cy) - Math.hypot(pb.x - cx, pb.y - cy);
  });
  const dutyId = byCenter[0];
  const parkingId = byCenter[1];

  for (const id of involved) {
    const { x, y } = toUnits(id);
    if (standSet.has(id)) {
      const ref = standRefByNode.get(id)!;
      const n = (usedLabels.get(ref) ?? 0) + 1;
      usedLabels.set(ref, n);
      elements.push({
        id: idOf(id),
        kind: 'STAND',
        label: n > 1 ? `${ref}-${n}` : ref,
        x: round1(x),
        y: round1(y),
        width: 7,
        height: 5,
        aircraftType: DEFAULT_AIRCRAFT
      });
    } else if (id === dutyId) {
      elements.push({ id: idOf(id), kind: 'DUTY_STATION', label: 'ПТО-1', x: round1(x), y: round1(y), width: 8, height: 6 });
    } else if (id === parkingId) {
      elements.push({ id: idOf(id), kind: 'PARKING', label: 'Автопарк', x: round1(x), y: round1(y), width: 10, height: 6 });
    } else {
      elements.push({ id: idOf(id), kind: 'WAYPOINT', label: '', x: round1(x), y: round1(y) });
    }
  }

  // ВПП — ориентир, не проезжая
  let runways = 0;
  for (const w of runwayWays) {
    const ids = w.nodes!.filter(id => pts.has(id));
    if (ids.length < 2) continue;
    const xs = ids.map(id => MARGIN + ((pts.get(id)!.mx - netBounds.minX) * scale) / METERS_PER_UNIT_X);
    const ys = ids.map(id => MARGIN + ((pts.get(id)!.my - netBounds.minY) * scale) / METERS_PER_UNIT_Y);
    const minX = Math.min(...xs); const maxX = Math.max(...xs);
    const minY = Math.min(...ys); const maxY = Math.max(...ys);
    if (maxX < 0 || minX > 100 || maxY < 0 || minY > 100) continue;
    elements.push({
      id: `RWY-${w.id}`,
      kind: 'RUNWAY',
      label: w.tags?.ref ? `ВПП ${w.tags.ref}` : 'ВПП',
      x: round1((minX + maxX) / 2),
      y: round1((minY + maxY) / 2),
      width: Math.max(2, round1(maxX - minX)),
      height: Math.max(2, round1(maxY - minY)),
      // Концы полосы: ВПП рисуется под своим углом, а не горизонтальной
      points: [{ x: round1(xs[0]), y: round1(ys[0]) }, { x: round1(xs[xs.length - 1]), y: round1(ys[ys.length - 1]) }]
    });
    runways++;
  }

  // Терминалы и ангары: контуры зданий. Терминалы с названием идут первыми, потом по площади
  const outlineOf = (w: OverpassElement) => {
    const ring = w.nodes!.slice(0, -1).filter(id => pts.has(id));
    const step = Math.max(1, Math.ceil(ring.length / MAX_OUTLINE_POINTS));
    return ring.filter((_, i) => i % step === 0).map(id => ({ x: round1(toUnits(id).x), y: round1(toUnits(id).y) }));
  };
  const buildingsOut = buildingWays.map(w => {
    const outline = outlineOf(w);
    const xs = outline.map(p => p.x); const ys = outline.map(p => p.y);
    const box = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
    const t = w.tags ?? {};
    const isTerminal = t.aeroway === 'terminal' || t.building === 'terminal';
    const name = isTerminal ? (t['name:ru'] || t.name || '') : '';
    return { w, outline, box, name, area: (box.maxX - box.minX) * (box.maxY - box.minY) };
  })
    .filter(b => b.outline.length >= 3 && b.box.maxX >= 0 && b.box.minX <= 100 && b.box.maxY >= 0 && b.box.minY <= 100 &&
      (b.box.maxX - b.box.minX >= MIN_BUILDING_UNITS || b.box.maxY - b.box.minY >= MIN_BUILDING_UNITS))
    .sort((a, c) => Number(!!c.name) - Number(!!a.name) || c.area - a.area)
    .slice(0, MAX_BUILDINGS);
  for (const b of buildingsOut) {
    elements.push({
      id: `BLD-${b.w.id}`,
      kind: 'TERMINAL',
      label: b.name,
      x: round1((b.box.minX + b.box.maxX) / 2),
      y: round1((b.box.minY + b.box.maxY) / 2),
      width: Math.max(1, round1(b.box.maxX - b.box.minX)),
      height: Math.max(1, round1(b.box.maxY - b.box.minY)),
      points: b.outline
    });
  }

  const connections: AirportConnection[] = [];
  keptEdges.forEach(([a, b], i) => connections.push({ id: `E-${i}`, from: idOf(a), to: idOf(b), kind: 'ROAD' }));
  attach.forEach(([a, b], i) => connections.push({ id: `A-${i}`, from: idOf(a), to: idOf(b), kind: 'ROAD' }));

  const layout: AirfieldLayout = { elements, connections };
  const report = validateAirfield(elements, connections);
  return {
    layout,
    report,
    meta: {
      icao,
      name: aerodromeName,
      vertices: keptIds.length,
      edges: connections.length,
      stands: standIds.length,
      runways,
      buildings: buildingsOut.length,
      scale: Math.round(scale * 1000) / 1000,
      droppedStands,
      droppedFragments
    }
  };
}

/** Полный путь: выгрузка + построение схемы */
export async function importAirportByIcao(icao: string, opts: FetchOptions = {}): Promise<OsmImportResult> {
  const code = icao.trim().toUpperCase();
  const response = await fetchAirportOverpass(code, opts);
  return buildLayoutFromOverpass(response, code);
}

// ============================================================================
// Аэропорт по коду или названию: модель как у Шереметьево (airportBuilder)
// ============================================================================

/**
 * Крупные аэропорты России: ИАТА, внутренний код и название ведут к ИКАО. По ИКАО запрос надёжнее:
 * у части аэродромов в OSM нет тега iata. Остальные аэропорты мира ищутся по тегам iata / icao как есть.
 */
const KNOWN_AIRPORTS: Array<{ icao: string; iata: string; ru?: string; names: string[] }> = [
  { icao: 'UUEE', iata: 'SVO', ru: 'ШРМ', names: ['шереметьево'] },
  { icao: 'UUWW', iata: 'VKO', ru: 'ВНК', names: ['внуково'] },
  { icao: 'UUDD', iata: 'DME', ru: 'ДМД', names: ['домодедово'] },
  { icao: 'UUBW', iata: 'ZIA', names: ['жуковский'] },
  { icao: 'ULLI', iata: 'LED', ru: 'ПЛК', names: ['пулково', 'санкт-петербург', 'петербург'] },
  { icao: 'UWKD', iata: 'KZN', names: ['казань'] },
  { icao: 'USSS', iata: 'SVX', names: ['кольцово', 'екатеринбург'] },
  { icao: 'UNNT', iata: 'OVB', names: ['толмачёво', 'толмачево', 'новосибирск'] },
  { icao: 'URSS', iata: 'AER', names: ['сочи', 'адлер'] },
  { icao: 'URKK', iata: 'KRR', names: ['пашковский', 'краснодар'] },
  { icao: 'URRP', iata: 'ROV', names: ['платов', 'ростов'] },
  { icao: 'UWUU', iata: 'UFA', names: ['уфа'] },
  { icao: 'UWWW', iata: 'KUF', names: ['курумоч', 'самара'] },
  { icao: 'UWGG', iata: 'GOJ', names: ['стригино', 'нижний новгород'] },
  { icao: 'URMM', iata: 'MRV', names: ['минеральные воды'] },
  { icao: 'UMKK', iata: 'KGD', names: ['храброво', 'калининград'] },
  { icao: 'UHWW', iata: 'VVO', names: ['владивосток', 'кневичи'] },
  { icao: 'UHHH', iata: 'KHV', names: ['хабаровск'] },
  { icao: 'UIII', iata: 'IKT', names: ['иркутск'] },
  { icao: 'UNKL', iata: 'KJA', names: ['емельяново', 'красноярск'] },
  { icao: 'USTR', iata: 'TJM', names: ['рощино', 'тюмень'] },
  { icao: 'USPP', iata: 'PEE', names: ['большое савино', 'пермь'] },
  { icao: 'USCC', iata: 'CEK', names: ['баландино', 'челябинск'] },
  { icao: 'UNOO', iata: 'OMS', names: ['омск'] },
  { icao: 'URML', iata: 'MCX', names: ['уйташ', 'махачкала'] },
  { icao: 'URKA', iata: 'AAQ', names: ['витязево', 'анапа'] },
  { icao: 'USRR', iata: 'SGC', names: ['сургут'] },
  { icao: 'ULMM', iata: 'MMK', names: ['мурманск'] }
];

export interface AirportCode {
  tag: 'icao' | 'iata';
  code: string;
  /** Как понят ввод: «Внуково → UUWW» */
  note: string;
}

/** ИКАО (UUWW), ИАТА (VKO), внутренний код (ВНК) или название (Внуково) → что спросить у Overpass; null — не понято */
export function resolveAirportCode(input: string): AirportCode | null {
  const raw = input.trim();
  const up = raw.toUpperCase();
  const low = raw.toLowerCase().replace(/^аэропорт\s+/, '').replace(/ё/g, 'е');
  const known = KNOWN_AIRPORTS.find(a => a.icao === up || a.iata === up || a.ru === up
    || a.names.some(n => n.replace(/ё/g, 'е') === low || (low.length >= 4 && n.replace(/ё/g, 'е').startsWith(low))));
  if (known) return { tag: 'icao', code: known.icao, note: `${known.icao} / ${known.iata}` };
  if (/^[A-Z]{4}$/.test(up)) return { tag: 'icao', code: up, note: up };
  if (/^[A-Z]{3}$/.test(up)) return { tag: 'iata', code: up, note: up };
  return null;
}

/** Снимок аэропорта по коду ИКАО для каталога: тот же запрос и проверки, что у импорта, но без построения схемы */
export async function fetchAirportSnapshot(icao: string, opts: FetchOptions = {}): Promise<OverpassGeomResponse> {
  const code: AirportCode = { tag: 'icao', code: icao, note: icao };
  const response = await postOverpass<OverpassGeomResponse>(buildAirportGeomQuery(code), `Аэропорт ${icao} не найден в OpenStreetMap.`, opts);
  if (!response.elements.some(e => e.tags?.aeroway && e.tags.aeroway !== 'aerodrome')) {
    throw new OsmImportError('NOT_FOUND', `У аэропорта ${icao} в OpenStreetMap не размечены рулёжки и стоянки.`);
  }
  return response;
}

/** Список аэродромов России с кодом ИКАО для каталога */
export async function fetchRussiaAerodromes(query: string, opts: FetchOptions = {}): Promise<{ elements: unknown[] }> {
  return postOverpass<{ elements: unknown[] }>(query, 'Список аэродромов не получен.', opts);
}

/** Запрос как у сборки Шереметьево: всё по аэродрому с геометрией (`out geom`) */
export function buildAirportGeomQuery(c: AirportCode): string {
  return [
    '[out:json][timeout:180];',
    `wr["aeroway"="aerodrome"]["${c.tag}"="${c.code}"]->.ad;`,
    '.ad out tags;',
    '.ad map_to_area->.a;',
    '(way(area.a)["aeroway"]; node(area.a)["aeroway"~"^(gate|parking_position)$"];',
    ' way(area.a)["highway"="service"]; way(area.a)["building"]; relation(area.a)["aeroway"]; relation(area.a)["building"];);',
    'out geom;'
  ].join('\n');
}

/** Загрузить аэропорт по коду или названию и построить модель с оформлением и отчётом */
export async function importAirport(input: string, opts: FetchOptions & { localFetch?: LocalFetch } = {}): Promise<AirportModel> {
  const code = resolveAirportCode(input);
  if (!code) throw new OsmImportError('BAD_ICAO', 'Введите код ИКАО (UUWW), ИАТА (VKO) или название аэропорта (Внуково).');
  // Сначала каталог, выкачанный заранее вместе с сайтом: без сети и без нагрузки на Overpass
  const local = code.tag === 'icao' ? await loadLocalAirport(code.code, opts.localFetch) : null;
  if (local && local.elements.some(e => e.tags?.aeroway && e.tags.aeroway !== 'aerodrome')) {
    try {
      return buildAirportModel(local, code.code);
    } catch { /* снимок негодный — идём в сеть */ }
  }
  const response = await postOverpass<OverpassGeomResponse>(buildAirportGeomQuery(code), `Аэропорт ${code.code} не найден в OpenStreetMap.`, opts);
  if (!response.elements.some(e => e.tags?.aeroway && e.tags.aeroway !== 'aerodrome')) {
    throw new OsmImportError('NOT_FOUND', `Аэропорт ${code.code} не найден в OpenStreetMap или на нём не размечены рулёжки и стоянки.`);
  }
  try {
    return buildAirportModel(response, code.code);
  } catch (err) {
    throw new OsmImportError('EMPTY_GRAPH', err instanceof Error ? err.message : String(err));
  }
}
