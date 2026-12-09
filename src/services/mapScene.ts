/**
 * ============================================================================
 * СЦЕНА КАРТЫ ПЕРРОНА (MAP SCENE)
 * ----------------------------------------------------------------------------
 * Приводит Шереметьево и собственный полигон к одному описанию — стоянки, базы,
 * терминалы, ВПП и дороги в логических координатах холста 1000 × 700 — чтобы
 * карта рисовалась одним кодом и в одном стиле.
 *
 * Здесь же:
 *   - границы содержимого: карта вписывается по объектам, а не по пустому полю;
 *   - раскладка подписей: подпись встаёт в первое свободное место из нескольких
 *     вариантов (снизу, сверху, справа, слева) и не закрывает стоянки.
 * Модуль не зависит от React и покрыт unit-тестами.
 * ============================================================================
 */
import type { AirportConnection, AirportElement } from '../types';
import type { AirfieldDecor } from './airportBuilder';
import { SVO_APRONS, SVO_BUILDINGS, SVO_CONTEXT_BUILDINGS, SVO_EDGES, SVO_FACILITIES, SVO_NODES, SVO_STAND_GEOMS, SVO_TAXIWAYS } from '../constants';
import { VDNKH_ELEMENTS, VDNKH_CONNECTIONS, VDNKH_DECOR } from '../constants/vdnkh';

export const FIELD_W = 1000;
export const FIELD_H = 700;
/** Шереметьево: поле 4000 × 2800 м на холсте 1000 × 700 — 0,25 логической единицы на метр по обеим осям */
export const SVO_UNITS_PER_M = FIELD_W / 4000;

export interface Pt { x: number; y: number }
/** Прямоугольник в логических координатах: левый верхний угол и размер */
export interface Rect { x: number; y: number; w: number; h: number }

export interface SceneStand {
  id: string;
  label: string;
  aircraftType: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Масштаб плашки: 1 — обычная, меньше — стоянки так тесно, что плашку приходится сжимать */
  k: number;
  /**
   * Разметка настоящей стоянки (Шереметьево): курс носа борта (рад, 0 — восток, по часовой)
   * и линия заруливания от рулёжки к носу. Такая стоянка рисуется в масштабе, без плашки.
   */
  heading?: number;
  lead?: Pt[];
  wide?: boolean;
}

export type FacilityKind = 'DUTY' | 'HANGAR' | 'PARKING';

export interface SceneFacility {
  id: string;
  kind: FacilityKind;
  /** Короткая подпись на значке */
  code: string;
  /** Полное название — в подсказке */
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SceneTerminal {
  id: string;
  name: string;
  /** Контур здания; для полусферы — дуга */
  points?: Pt[];
  arc?: { cx: number; cy: number; r: number; start: number; end: number };
  /** Где подписать; null — без подписи (мелкие пирсы) */
  labelAt: Pt | null;
}

export interface SceneRunway {
  id: string;
  name: string;
  a: Pt;
  b: Pt;
  /** Ширина полосы на холсте */
  width: number;
}

export interface SceneRoad {
  a: Pt;
  b: Pt;
  closed?: boolean;
  tunnel?: boolean;
  /** Съезд с дороги к борту: рисуется тоньше дорог */
  spur?: boolean;
  /** Что закрывает временное закрытие: ключ ребра Шереметьево или id соединения своей схемы */
  key?: string;
}

export interface MapScene {
  stands: SceneStand[];
  facilities: SceneFacility[];
  terminals: SceneTerminal[];
  runways: SceneRunway[];
  roads: SceneRoad[];
  /** Фон аэродрома: перроны, оси рулёжек, прочие здания у перрона (у своего полигона пусто) */
  aprons: Pt[][];
  taxiways: Pt[][];
  /** Что рисовать на карте, если не все оси: сеть для маршрутов полнее, чем нужно глазу */
  taxiLines?: Pt[][];
  context: Pt[][];
  /** Стоянки нарисованы разметкой в масштабе, номера и борта — по приближению */
  marked: boolean;
  /** Область, которую нужно показать целиком */
  bounds: Rect;
  /** Густота стоянок: 1 — обычная расстановка, меньше — сотни стоянок вплотную; от неё зависят размеры значков */
  k: number;
}

const toLogical = (p: Pt): Pt => ({ x: (p.x / 100) * FIELD_W, y: (p.y / 100) * FIELD_H });

/**
 * Узел — стоянка: id из модели (элементы вида STAND, у OSM это UUWW_B1 / ULLI_A01)
 * или префикс схемы Шереметьево (STAND_1A). По нему съезд к борту рисуется тонким пунктиром.
 */
const isStandId = (id: string | undefined, standIds: ReadonlySet<string>): boolean =>
  !!id && (standIds.has(id) || id.startsWith('STAND_'));

/**
 * Размер значков поверх карты (сотрудники, базы, подписи) при густоте стоянок k.
 * Обычная расстановка — 1; когда стоянки стоят вплотную, значки уменьшаются вместе с плашками,
 * но не исчезают: нижняя граница 0.35.
 */
export const markerDensity = (k: number) => (k >= 1 ? 1 : 0.35 + 0.65 * Math.max(0, (k - 0.2) / 0.8));

/** Короткое название типа ВС для плашки стоянки */
export function shortAircraft(type: string | undefined): string {
  return (type || 'A320')
    .replace(/^(Airbus|Boeing)\s+/, '')
    .replace(/^Superjet\s*100$/i, 'SSJ 100')
    .replace(/\s*\(.*\)$/, '');
}

/** Ширина значка базы по длине подписи (моноширинный шрифт 10.5 px) */
const codeBoxW = (code: string) => Math.max(30, Math.round(code.length * 6.6 + 14));

/** Расстояние между соседними стоянками, при котором плашка рисуется обычного размера */
const COMFORT_SPACING = 66;

/**
 * Размер плашек стоянок. В плотном ряду плашка не шире промежутка до соседа,
 * иначе соседние номера сливаются. Если стоянки стоят вплотную (сотни гейтов
 * большого аэропорта), плашка целиком уменьшается пропорционально тесному
 * расстоянию между соседями (пятый перцентиль); при обычной расстановке множитель равен 1.
 */
function sizeStands(raw: Omit<SceneStand, 'w' | 'h' | 'k'>[]): SceneStand[] {
  const nearest = raw
    .map(s => raw.reduce((m, o) => (o.id !== s.id ? Math.min(m, Math.hypot(o.x - s.x, o.y - s.y)) : m), Infinity))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  // Пятая часть стоянок стоит теснее этого расстояния: по ним и подбирается размер
  const typical = nearest.length ? nearest[Math.floor(nearest.length * 0.2)] : Infinity;
  const k = Math.max(0.2, Math.min(1, typical / COMFORT_SPACING));
  const H = 34 * k;
  return raw.map(s => {
    const gap = raw.reduce((m, o) => (o.id !== s.id && Math.abs(o.y - s.y) < H + 8 * k ? Math.min(m, Math.abs(o.x - s.x)) : m), Infinity);
    return { ...s, w: Math.max(38 * k, Math.min(58 * k, gap - 4)), h: H, k };
  });
}

export function rectOf(o: { x: number; y: number; w: number; h: number }): Rect {
  return { x: o.x - o.w / 2, y: o.y - o.h / 2, w: o.w, h: o.h };
}

function unionRects(rects: Rect[]): Rect | null {
  if (rects.length === 0) return null;
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const r of rects) {
    x1 = Math.min(x1, r.x);
    y1 = Math.min(y1, r.y);
    x2 = Math.max(x2, r.x + r.w);
    y2 = Math.max(y2, r.y + r.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** Границы с запасом под подписи и маркеры у края */
function padBounds(r: Rect | null, pad = 36): Rect {
  if (!r) return { x: 0, y: 0, w: FIELD_W, h: FIELD_H };
  return { x: r.x - pad, y: r.y - pad, w: r.w + pad * 2, h: r.h + pad * 2 };
}

// ---------------------------------------------------------------------------
// Шереметьево
// ---------------------------------------------------------------------------

/** Густота значков на полном Шереметьево: стоянки через 40–60 м, значки сотрудников и баз мельче обычных */
export const SVO_MARKER_K = 0.6;
/** Половина зоны клика по стоянке-разметке, логических единиц (≈ полразмаха A320 с запасом) */
const STAND_HIT = 6;

export function buildSvoScene(): MapScene {
  // Стоянка — место борта в масштабе: центр самолёта, курс носа и линия заруливания.
  // Курс в файле посчитан в метрах; на холсте 1000 × 700 масштаб по осям одинаковый (4 м на единицу)
  const stands: SceneStand[] = SVO_NODES.filter(n => n.type === 'STAND').map(n => {
    const g = SVO_STAND_GEOMS[n.id];
    return {
      id: n.id,
      label: n.label,
      aircraftType: n.aircraftType || 'Airbus A320-200',
      ...toLogical(n),
      w: STAND_HIT * 2,
      h: STAND_HIT * 2,
      k: SVO_MARKER_K,
      ...(g ? { heading: g.heading, lead: g.lead.map(toLogical), wide: g.wide } : {})
    };
  });

  const facilities: SceneFacility[] = SVO_FACILITIES.map(f => {
    const p = toLogical(f);
    if (f.type === 'PARKING') return { id: f.id, kind: 'PARKING', code: f.code, name: f.name, ...p, w: 60, h: 26 };
    return { id: f.id, kind: f.type === 'HANGAR' ? 'HANGAR' : 'DUTY', code: f.code, name: f.name, ...p, w: codeBoxW(f.code), h: 26 };
  });

  const terminals: SceneTerminal[] = [];
  const runways: SceneRunway[] = [];
  for (const b of SVO_BUILDINGS) {
    if (b.id.startsWith('RWY')) {
      runways.push({ id: b.id, name: b.name, a: toLogical(b.points[0]), b: toLogical(b.points[1]), width: 15 });
      continue;
    }
    const points = b.points.map(toLogical);
    // Подписи у терминалов; ангары, мелкие здания и дополнительные контуры терминала — без подписи
    const isTerminal = b.id.startsWith('TERM_') && !!b.name;
    const labelAt = isTerminal ? { x: points.reduce((sum, q) => sum + q.x, 0) / points.length, y: points.reduce((sum, q) => sum + q.y, 0) / points.length } : null;
    terminals.push({ id: b.id, name: b.name, points, labelAt });
  }

  const pos = new Map<string, Pt>();
  SVO_NODES.forEach(n => pos.set(n.id, toLogical(n)));
  SVO_FACILITIES.forEach(f => pos.set(f.id, toLogical(f)));
  const standIds = new Set(SVO_NODES.filter(n => n.type === 'STAND').map(n => n.id));
  const roads: SceneRoad[] = SVO_EDGES
    .filter(e => pos.has(e.from) && pos.has(e.to))
    .map(e => ({
      a: pos.get(e.from)!, b: pos.get(e.to)!, tunnel: e.type === 'TUNNEL', key: e.from < e.to ? `${e.from}|${e.to}` : `${e.to}|${e.from}`,
      ...(isStandId(e.from, standIds) || isStandId(e.to, standIds) ? { spur: true } : {})
    }));

  // ВПП тянутся за пределы перрона на километры: в границы входят только стоянки, базы и здания,
  // иначе схема сжимается ради концов полос
  const bounds = padBounds(unionRects([
    ...stands.map(rectOf),
    ...facilities.map(rectOf),
    ...terminals.flatMap(t => (t.points ? [unionRects(t.points.map(p => ({ ...p, w: 0, h: 0 })))!] : []))
  ]));

  return {
    stands, facilities, terminals: placeTerminalLabels(terminals, stands, facilities), runways, roads, bounds, k: SVO_MARKER_K,
    aprons: SVO_APRONS.map(a => a.map(toLogical)),
    taxiways: SVO_TAXIWAYS.map(t => t.points.map(toLogical)),
    taxiLines: SVO_TAXIWAYS.filter(t => !t.hidden).map(t => t.points.map(toLogical)),
    context: SVO_CONTEXT_BUILDINGS.map(b => b.map(toLogical)),
    marked: true
  };
}

export function buildVdnkhScene(): MapScene {
  return buildCustomScene(VDNKH_ELEMENTS, VDNKH_CONNECTIONS, VDNKH_DECOR);
}

// ---------------------------------------------------------------------------
// Собственный полигон
// ---------------------------------------------------------------------------

/**
 * Оформление подходит к схеме: разметка есть хотя бы у половины стоянок. Иначе это оформление
 * другого аэродрома (схему заменили в редакторе или пришла с сервера смены) — рисовать его нельзя.
 */
function decorFits(elements: AirportElement[], decor?: AirfieldDecor): decor is AirfieldDecor {
  if (!decor) return false;
  const stands = elements.filter(e => e.kind === 'STAND');
  return stands.length > 0 && stands.filter(e => decor.stands[e.id]).length >= stands.length / 2;
}

/** Значок склада ЗИП: по размеру подписи */
const storeBox = (code: string) => ({ w: Math.max(40, code.length * 7 + 10), h: 22 });

export function buildCustomScene(elements: AirportElement[], connections: AirportConnection[], decor?: AirfieldDecor): MapScene {
  if (decorFits(elements, decor)) return buildMarkedCustomScene(elements, connections, decor);
  const byId = new Map(elements.map(e => [e.id, e]));
  const sizeL = (e: AirportElement, dw: number, dh: number) => ({ w: ((e.width || dw) / 100) * FIELD_W, h: ((e.height || dh) / 100) * FIELD_H });

  const stands = sizeStands(elements.filter(e => e.kind === 'STAND').map(e => ({
    id: e.id,
    label: e.label,
    aircraftType: e.aircraftType || 'Airbus A320-200',
    ...toLogical(e)
  })));

  const facilities: SceneFacility[] = [];
  const terminals: SceneTerminal[] = [];
  const runways: SceneRunway[] = [];
  for (const e of elements) {
    const p = toLogical(e);
    if (e.kind === 'DUTY_STATION') {
      const code = e.code || e.label || 'ПТО';
      facilities.push({ id: e.id, kind: 'DUTY', code, name: e.label || 'Пункт ПТО', ...p, w: codeBoxW(code), h: 26 });
    } else if (e.kind === 'HANGAR') {
      facilities.push({ id: e.id, kind: 'HANGAR', code: e.label || 'Ангар', name: e.label || 'Ангар', ...p, ...sizeL(e, 12, 7) });
    } else if (e.kind === 'STORE') {
      const code = e.label || 'Склад ЗИП';
      facilities.push({ id: e.id, kind: 'HANGAR', code, name: code, ...p, ...storeBox(code) });
    } else if (e.kind === 'PARKING') {
      facilities.push({ id: e.id, kind: 'PARKING', code: e.label || 'Автопарк', name: e.label || 'Автопарк', ...p, ...sizeL(e, 10, 6) });
    } else if (e.kind === 'TERMINAL') {
      const { w, h } = sizeL(e, 18, 8);
      // Контур из OSM: подпись по центру здания, а не по его описывающему прямоугольнику
      const outline = e.points && e.points.length >= 3 ? e.points.map(toLogical) : null;
      terminals.push({
        id: e.id,
        name: e.label,
        points: outline ?? [{ x: p.x - w / 2, y: p.y - h / 2 }, { x: p.x + w / 2, y: p.y - h / 2 }, { x: p.x + w / 2, y: p.y + h / 2 }, { x: p.x - w / 2, y: p.y + h / 2 }],
        labelAt: e.label ? p : null
      });
    } else if (e.kind === 'RUNWAY') {
      if (e.points && e.points.length >= 2) {
        // Наклонная ВПП по двум концам, как в Шереметьево
        runways.push({ id: e.id, name: e.label, a: toLogical(e.points[0]), b: toLogical(e.points[e.points.length - 1]), width: 14 });
      } else {
        const { w, h } = sizeL(e, 60, 4);
        runways.push({ id: e.id, name: e.label, a: { x: p.x - w / 2, y: p.y }, b: { x: p.x + w / 2, y: p.y }, width: Math.max(10, h) });
      }
    }
  }

  const roads: SceneRoad[] = [];
  for (const c of connections) {
    const pts = c.points && c.points.length >= 2
      ? c.points
      : (() => {
          const a = byId.get(c.from as string);
          const b = byId.get(c.to as string);
          return a && b ? [a, b] : [];
        })();
    for (let i = 0; i < pts.length - 1; i++) {
      roads.push({ a: toLogical(pts[i]), b: toLogical(pts[i + 1]), closed: c.closed, tunnel: c.kind === 'TUNNEL' });
    }
  }

  const bounds = padBounds(unionRects([
    ...stands.map(rectOf),
    ...facilities.map(rectOf),
    ...terminals.flatMap(t => (t.points ? [unionRects(t.points.map(q => ({ ...q, w: 0, h: 0 })))!] : [])),
    ...runways.map(r => ({ x: Math.min(r.a.x, r.b.x), y: Math.min(r.a.y, r.b.y) - r.width / 2, w: Math.abs(r.b.x - r.a.x), h: Math.abs(r.b.y - r.a.y) + r.width })),
    ...elements.filter(e => e.kind === 'WAYPOINT').map(e => ({ ...toLogical(e), w: 0, h: 0 }))
  ]));

  return { stands, facilities, terminals: placeTerminalLabels(terminals, stands, facilities), runways, roads, bounds, k: stands[0]?.k ?? 1, aprons: [], taxiways: [], context: [], marked: false };
}

/**
 * Аэродром, загруженный из OpenStreetMap (airportBuilder): рисуется как Шереметьево — стоянки разметкой
 * в масштабе, перроны, оси рулёжек, здания у перрона. Масштаб тот же: кадр 4000 × 2800 м.
 * Стоянку, сдвинутую в редакторе, разметка догоняет; новая стоянка без разметки смотрит носом на север.
 */
function buildMarkedCustomScene(elements: AirportElement[], connections: AirportConnection[], decor: AirfieldDecor): MapScene {
  const byId = new Map(elements.map(e => [e.id, e]));
  const stands: SceneStand[] = elements.filter(e => e.kind === 'STAND').map(e => {
    const g = decor.stands[e.id];
    const base = { id: e.id, label: e.label, aircraftType: e.aircraftType || 'Airbus A320-200', ...toLogical(e), w: STAND_HIT * 2, h: STAND_HIT * 2, k: SVO_MARKER_K };
    if (!g) return { ...base, heading: -Math.PI / 2, lead: [], wide: false };
    // сдвиг в редакторе больше погрешности округления — линия заруливания едет вместе со стоянкой
    const moved = Math.abs(e.x - g.x) > 0.3 || Math.abs(e.y - g.y) > 0.3;
    const dx = moved ? e.x - g.x : 0, dy = moved ? e.y - g.y : 0;
    return { ...base, heading: g.heading, wide: g.wide, lead: g.lead.map(p => toLogical({ x: p.x + dx, y: p.y + dy })) };
  });

  const facilities: SceneFacility[] = [];
  const terminals: SceneTerminal[] = [];
  const runways: SceneRunway[] = [];
  for (const e of elements) {
    const p = toLogical(e);
    if (e.kind === 'DUTY_STATION' || e.kind === 'HANGAR') {
      const code = e.code || e.label || (e.kind === 'HANGAR' ? 'Ангар' : 'ПТО');
      facilities.push({ id: e.id, kind: e.kind === 'HANGAR' ? 'HANGAR' : 'DUTY', code, name: e.label || code, ...p, w: codeBoxW(code), h: 26 });
    } else if (e.kind === 'STORE') {
      const code = e.label || 'Склад ЗИП';
      facilities.push({ id: e.id, kind: 'HANGAR', code, name: code, ...p, ...storeBox(code) });
    } else if (e.kind === 'PARKING') {
      facilities.push({ id: e.id, kind: 'PARKING', code: e.label || 'Автопарк', name: e.label || 'Автопарк', ...p, w: 60, h: 26 });
    } else if (e.kind === 'TERMINAL') {
      const { w, h } = { w: ((e.width || 18) / 100) * FIELD_W, h: ((e.height || 8) / 100) * FIELD_H };
      const outline = e.points && e.points.length >= 3 ? e.points.map(toLogical) : null;
      terminals.push({
        id: e.id,
        name: e.label,
        points: outline ?? [{ x: p.x - w / 2, y: p.y - h / 2 }, { x: p.x + w / 2, y: p.y - h / 2 }, { x: p.x + w / 2, y: p.y + h / 2 }, { x: p.x - w / 2, y: p.y + h / 2 }],
        labelAt: e.label ? (outline ? { x: outline.reduce((sum, q) => sum + q.x, 0) / outline.length, y: outline.reduce((sum, q) => sum + q.y, 0) / outline.length } : p) : null
      });
    } else if (e.kind === 'RUNWAY' && e.points && e.points.length >= 2) {
      // полоса до настоящих торцов и в настоящую ширину; в схеме она обрезана краем кадра
      const full = decor.runways?.[e.id];
      if (full) runways.push({ id: e.id, name: e.label, a: toLogical(full.a), b: toLogical(full.b), width: full.width * SVO_UNITS_PER_M });
      else runways.push({ id: e.id, name: e.label, a: toLogical(e.points[0]), b: toLogical(e.points[e.points.length - 1]), width: 15 });
    }
  }

  const standIds = new Set(elements.filter(e => e.kind === 'STAND').map(e => e.id));
  const roads: SceneRoad[] = [];
  for (const c of connections) {
    const pts = c.points && c.points.length >= 2
      ? c.points
      : (() => {
          const a = byId.get(c.from as string);
          const b = byId.get(c.to as string);
          return a && b ? [a, b] : [];
        })();
    if (pts.length < 2) continue;
    // На схеме с разметкой рулёжки и полосы уже нарисованы слоями taxiways/runways — не дублируем их автодорогами
    if (c.kind === 'TAXIWAY' || c.roadType === 'taxi' || c.roadType === 'runway') continue;
    // Пешеходные тропинки и съезды к стоянкам рисуются тонкой пунктирной линией (spur), а не толстым автополотном
    const isSpur = c.roadType === 'pedestrian' || (c.spdKmh !== undefined && c.spdKmh <= 5) || !!c.commentary?.toLowerCase().includes('заезд');
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      roads.push({
        a: toLogical(a),
        b: toLogical(b),
        closed: c.closed,
        tunnel: c.kind === 'TUNNEL',
        key: c.id,
        ...(isStandId(c.from, standIds) || isStandId(c.to, standIds) ? { spur: true } : {}),
        ...(isSpur ? { spur: true } : {})
      });
    }
  }

  // Границы полигона: по стоянкам, базам, терминалам, полосам и контуру аэродрома
  const allBoundsRects = [
    ...stands.map(rectOf),
    ...facilities.map(rectOf),
    ...terminals.flatMap(t => (t.points ? [unionRects(t.points.map(q => ({ ...q, w: 0, h: 0 })))!] : [])),
    ...runways.map(r => ({ x: Math.min(r.a.x, r.b.x), y: Math.min(r.a.y, r.b.y) - r.width / 2, w: Math.abs(r.b.x - r.a.x), h: Math.abs(r.b.y - r.a.y) + r.width })),
    ...(decor.context ? decor.context.flatMap(c => c.map(p => ({ ...p, w: 0, h: 0 }))) : [])
  ];
  const bounds = padBounds(unionRects(allBoundsRects));
  return {
    stands, facilities, terminals: placeTerminalLabels(terminals, stands, facilities), runways, roads, bounds, k: SVO_MARKER_K,
    aprons: decor.aprons.map(a => a.map(toLogical)),
    taxiways: decor.taxiways.map(t => t.map(toLogical)),
    context: decor.context.map(c => c.map(toLogical)),
    marked: true
  };
}

// ---------------------------------------------------------------------------
// Раскладка подписей
// ---------------------------------------------------------------------------

export function rectsOverlap(a: Rect, b: Rect, pad = 0): boolean {
  return a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
}

/**
 * Варианты места для подписи размером w × h у объекта anchor: снизу, сверху,
 * справа, слева, затем по диагоналям и дальше от объекта.
 */
export function labelCandidates(anchor: Rect, w: number, h: number, gap = 4): Rect[] {
  const cx = anchor.x + anchor.w / 2;
  const cy = anchor.y + anchor.h / 2;
  const below = { x: cx - w / 2, y: anchor.y + anchor.h + gap, w, h };
  const above = { x: cx - w / 2, y: anchor.y - gap - h, w, h };
  const right = { x: anchor.x + anchor.w + gap, y: cy - h / 2, w, h };
  const left = { x: anchor.x - gap - w, y: cy - h / 2, w, h };
  const far = (r: Rect, dx: number, dy: number) => ({ ...r, x: r.x + dx, y: r.y + dy });
  return [
    below, above, right, left,
    { x: anchor.x + anchor.w + gap, y: anchor.y + anchor.h + gap, w, h },
    { x: anchor.x - gap - w, y: anchor.y + anchor.h + gap, w, h },
    { x: anchor.x + anchor.w + gap, y: anchor.y - gap - h, w, h },
    { x: anchor.x - gap - w, y: anchor.y - gap - h, w, h },
    far(below, 0, h + gap), far(above, 0, -(h + gap))
  ];
}

/**
 * Первое место, где подпись ничего не закрывает. Если свободного нет — место
 * с наименьшей площадью наложения: подпись не пропадает с карты.
 */
export function placeLabel(candidates: Rect[], obstacles: Rect[], pad = 2): Rect {
  let best = candidates[0];
  let bestCost = Infinity;
  for (const c of candidates) {
    let cost = 0;
    for (const o of obstacles) {
      if (!rectsOverlap(c, o, pad)) continue;
      const ix = Math.min(c.x + c.w, o.x + o.w) - Math.max(c.x, o.x);
      const iy = Math.min(c.y + c.h, o.y + o.h) - Math.max(c.y, o.y);
      cost += Math.max(1, ix) * Math.max(1, iy);
    }
    if (cost === 0) return c;
    if (cost < bestCost) {
      bestCost = cost;
      best = c;
    }
  }
  return best;
}

/** Примерная ширина подписи терминала (шрифт 12 px) */
export const terminalLabelWidth = (name: string) => name.length * 6.6 + 8;

/**
 * Подписи терминалов: рядом с желаемой точкой, но не поверх стоянок, баз и
 * других подписей. Здание большое — подпись можно сдвинуть внутри него.
 */
function placeTerminalLabels(terminals: SceneTerminal[], stands: SceneStand[], facilities: SceneFacility[]): SceneTerminal[] {
  const obstacles: Rect[] = [
    ...stands.map(s => { const r = rectOf(s); return { x: r.x - 3, y: r.y - 3, w: r.w + 6, h: r.h + 14 }; }),
    ...facilities.map(f => { const r = rectOf(f); return { x: r.x - 4, y: r.y - 4, w: r.w + 8, h: r.h + 24 }; })
  ];
  const offsets: Pt[] = [{ x: 0, y: 0 }];
  for (const d of [12, 24, 36, 48]) {
    offsets.push({ x: 0, y: d }, { x: 0, y: -d }, { x: d * 1.6, y: 0 }, { x: -d * 1.6, y: 0 }, { x: d * 1.6, y: d }, { x: -d * 1.6, y: d }, { x: d * 1.6, y: -d }, { x: -d * 1.6, y: -d });
  }
  return terminals.map(t => {
    if (!t.labelAt || !t.name) return t;
    const w = terminalLabelWidth(t.name);
    const h = 14;
    const candidates = offsets.map(o => ({ x: t.labelAt!.x + o.x - w / 2, y: t.labelAt!.y + o.y - h / 2, w, h }));
    const spot = placeLabel(candidates, obstacles, 0);
    obstacles.push(spot);
    return { ...t, labelAt: { x: spot.x + w / 2, y: spot.y + h / 2 } };
  });
}
