/**
 * ============================================================================
 * СХЕМА СОБСТВЕННОГО ПОЛИГОНА: ХРАНЕНИЕ, ОБМЕН И ПРОВЕРКА
 * ----------------------------------------------------------------------------
 * - saveAirfield / loadSavedAirfield — автосохранение схемы в браузере;
 * - exportAirfieldJson / parseAirfieldJson — обмен схемами через файл .json;
 * - validateAirfield — проверка готовности схемы к диспетчеризации: есть ли
 *   стоянки и базы, доходят ли дороги до каждой стоянки, выполним ли регламент
 *   15 минут пешком и на машине.
 * Модуль не зависит от React и покрыт unit-тестами.
 * ============================================================================
 */

import { customGeoOf } from './customGeo';
import { AirportConnection, AirportConnectionKind, AirportElement, AirportElementKind } from '../types';
import { distBetweenMeters } from './airfieldGraph';
import type { AirfieldDecor } from './airportBuilder';

export interface AirfieldLayout {
  elements: AirportElement[];
  connections: AirportConnection[];
  /** Оформление настоящего аэродрома из OSM: перроны, рулёжки, разметка стоянок (у нарисованной вручную схемы нет) */
  decor?: AirfieldDecor;
}

const STORAGE_KEY = 'lineops.customAirfield.v1';
const FORMAT = 'lineops-airfield';
const KINDS: AirportElementKind[] = ['TERMINAL', 'HANGAR', 'PARKING', 'RUNWAY', 'STAND', 'DUTY_STATION', 'WAYPOINT', 'STORE', 'GEO_ANCHOR'];
const ROAD_KINDS: AirportConnectionKind[] = ['ROAD', 'TAXIWAY', 'TUNNEL', 'SERVICE'];

/** Оформление похоже на настоящее: списки линий и разметка стоянок */
function isDecor(d: unknown): d is AirfieldDecor {
  const x = d as AirfieldDecor;
  return !!x && Array.isArray(x.aprons) && Array.isArray(x.taxiways) && Array.isArray(x.context) && !!x.stands && typeof x.stands === 'object';
}

/** Штатные скорости, км/ч (совпадают с моделью перрона) */
const WALK_KMH = 4.5;
const VEHICLE_KMH = 20;
const SLA_MIN = 15;

function isLayout(data: unknown): data is AirfieldLayout {
  const d = data as AirfieldLayout;
  // Дорога задаётся либо концами from/to, либо ломаной points (так хранятся схемы из OSM и ВДНХ)
  const isConnection = (c: AirportConnection) => !!c && typeof c.id === 'string' && (
    (typeof c.from === 'string' && typeof c.to === 'string') ||
    (Array.isArray(c.points) && c.points.length >= 2 && c.points.every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y)))
  );
  return !!d && Array.isArray(d.elements) && Array.isArray(d.connections) &&
    d.elements.every(e => e && typeof e.id === 'string' && KINDS.includes(e.kind) && Number.isFinite(e.x) && Number.isFinite(e.y)) &&
    d.connections.every(isConnection);
}

/** Приводит схему к безопасному виду: координаты в пределах карты, связи только между существующими объектами */
function normalize(layout: AirfieldLayout): AirfieldLayout {
  const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(v * 10) / 10));
  const elements = layout.elements.map(e => {
    const points = Array.isArray(e.points)
      ? e.points.filter(p => p && Number.isFinite(p.x) && Number.isFinite(p.y)).map(p => ({ x: clamp(p.x), y: clamp(p.y) }))
      : [];
    const { points: _drop, ...rest } = e;
    return { ...rest, label: String(e.label ?? ''), x: clamp(e.x), y: clamp(e.y), ...(points.length >= 2 ? { points } : {}) };
  });
  const ids = new Set(elements.map(e => e.id));
  const connections = layout.connections
    .map((c): AirportConnection | null => {
      // Геометрия ломаной и параметры участка (скорость, тип, примечание) не должны теряться при сохранении и обмене
      const points = Array.isArray(c.points)
        ? c.points.filter(p => p && Number.isFinite(p.x) && Number.isFinite(p.y)).map(p => ({ x: clamp(p.x), y: clamp(p.y) }))
        : [];
      const endsOk = typeof c.from === 'string' && typeof c.to === 'string' && ids.has(c.from) && ids.has(c.to) && c.from !== c.to;
      if (!endsOk && points.length < 2) return null;
      return {
        id: c.id,
        ...(endsOk ? { from: c.from, to: c.to } : {}),
        kind: ROAD_KINDS.includes(c.kind) ? c.kind : 'ROAD' as const,
        ...(points.length >= 2 ? { points } : {}),
        ...(c.closed ? { closed: true } : {}),
        ...(Number.isFinite(c.spdKmh) && (c.spdKmh as number) > 0 ? { spdKmh: c.spdKmh } : {}),
        ...(typeof c.roadType === 'string' && c.roadType ? { roadType: c.roadType } : {}),
        ...(typeof c.commentary === 'string' && c.commentary ? { commentary: c.commentary } : {})
      };
    })
    .filter((c): c is AirportConnection => c !== null);
  return { elements, connections, ...(isDecor(layout.decor) ? { decor: layout.decor } : {}) };
}

export function saveAirfield(layout: AirfieldLayout): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ format: FORMAT, version: 1, ...layout }));
  } catch {
    // Хранилище недоступно (приватный режим, переполнение) — работаем без автосохранения
  }
}

export function loadSavedAirfield(): AirfieldLayout | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    return isLayout(data) && data.elements.length > 0 ? normalize(data) : null;
  } catch {
    return null;
  }
}

export function exportAirfieldJson(layout: AirfieldLayout): string {
  return JSON.stringify({ format: FORMAT, version: 1, ...normalize(layout) }, null, 2);
}

export function parseAirfieldJson(text: string): { layout?: AirfieldLayout; error?: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { error: 'Файл не является корректным JSON.' };
  }
  if (!isLayout(data)) return { error: 'В файле нет схемы полигона LineOps (ожидаются списки elements и connections).' };
  if (!data.elements.some(e => e.kind === 'STAND')) return { error: 'В схеме нет ни одной стоянки ВС.' };
  return { layout: normalize(data) };
}

// ----------------------------------------------------------------------------
// Проверка схемы
// ----------------------------------------------------------------------------

export interface AirfieldIssue {
  level: 'error' | 'warning';
  text: string;
  /** Объекты, к которым относится замечание (подсвечиваются в редакторе) */
  elementIds: string[];
}

export interface AirfieldReport {
  issues: AirfieldIssue[];
  /** Схему можно запускать: нет ошибок */
  ready: boolean;
  stands: number;
  bases: number;
  parkings: number;
  /** Склады ЗИП и шаттлы на них */
  stores: number;
  shuttles: number;
  /** Привязка к GPS: две метки с координатами */
  geoReady: boolean;
  roadMeters: number;
  /** Для каждой стоянки: путь от ближайшей базы и время пешком / на машине, мин */
  standAccess: Record<string, { meters: number; walkMin: number; driveMin: number }>;
}

const isBase = (e: AirportElement) => e.kind === 'DUTY_STATION' || e.kind === 'HANGAR';

/** Кратчайшие расстояния по открытым дорогам от набора стартовых объектов (Дейкстра) */
export function roadDistancesFrom(startIds: string[], elements: AirportElement[], connections: AirportConnection[]): Map<string, number> {
  const byId = new Map(elements.map(e => [e.id, e]));
  const adj = new Map<string, { to: string; meters: number }[]>();
  for (const c of connections) {
    if (c.closed) continue;
    const a = byId.get(c.from as string);
    const b = byId.get(c.to as string);
    if (!a || !b) continue;
    const meters = distBetweenMeters(a, b);
    if (!adj.has(a.id)) adj.set(a.id, []);
    if (!adj.has(b.id)) adj.set(b.id, []);
    adj.get(a.id)!.push({ to: b.id, meters });
    adj.get(b.id)!.push({ to: a.id, meters });
  }
  const dist = new Map<string, number>();
  startIds.forEach(id => dist.set(id, 0));
  const queue = [...startIds];
  while (queue.length > 0) {
    // Схемы малы (десятки узлов), линейный поиск минимума достаточен
    let best = 0;
    for (let i = 1; i < queue.length; i++) if (dist.get(queue[i])! < dist.get(queue[best])!) best = i;
    const u = queue.splice(best, 1)[0];
    for (const edge of adj.get(u) || []) {
      const nd = dist.get(u)! + edge.meters;
      if (nd < (dist.get(edge.to) ?? Infinity)) {
        dist.set(edge.to, nd);
        if (!queue.includes(edge.to)) queue.push(edge.to);
      }
    }
  }
  return dist;
}

export function validateAirfield(elements: AirportElement[], connections: AirportConnection[]): AirfieldReport {
  const issues: AirfieldIssue[] = [];
  const stands = elements.filter(e => e.kind === 'STAND');
  const bases = elements.filter(isBase);
  const parkings = elements.filter(e => e.kind === 'PARKING');
  const byId = new Map(elements.map(e => [e.id, e]));
  const open = connections.filter(c => !c.closed);

  const roadMeters = open.reduce((sum, c) => {
    const a = byId.get(c.from as string);
    const b = byId.get(c.to as string);
    return a && b ? sum + distBetweenMeters(a, b) : sum;
  }, 0);

  if (stands.length === 0) issues.push({ level: 'error', text: 'Нет ни одной стоянки ВС — вызывать бригаду некуда.', elementIds: [] });
  if (bases.length === 0) issues.push({ level: 'error', text: 'Нет базы смены (пункт ПТО или ангар) — сотрудникам негде находиться.', elementIds: [] });

  const fromBases = roadDistancesFrom(bases.map(b => b.id), elements, connections);
  const standAccess: AirfieldReport['standAccess'] = {};

  if (bases.length > 0) {
    const cut = stands.filter(s => !fromBases.has(s.id));
    if (cut.length > 0) {
      issues.push({
        level: 'error',
        text: `Нет дороги от базы до ${cut.length === 1 ? 'стоянки' : 'стоянок'} ${cut.map(s => s.label).join(', ')}.`,
        elementIds: cut.map(s => s.id)
      });
    }
    const cutParkings = parkings.filter(p => !fromBases.has(p.id));
    if (cutParkings.length > 0) {
      issues.push({
        level: 'warning',
        text: `${cutParkings.length === 1 ? 'Автопарк' : 'Автопарки'} ${cutParkings.map(p => p.label).join(', ')} не соединен${cutParkings.length === 1 ? '' : 'ы'} дорогой с базой — машины оттуда не взять.`,
        elementIds: cutParkings.map(p => p.id)
      });
    }

    const farOnFoot: AirportElement[] = [];
    const farByCar: AirportElement[] = [];
    for (const s of stands) {
      const meters = fromBases.get(s.id);
      if (meters == null) continue;
      const walkMin = meters / (WALK_KMH * 1000 / 60);
      const driveMin = meters / (VEHICLE_KMH * 1000 / 60);
      standAccess[s.id] = { meters, walkMin, driveMin };
      if (driveMin > SLA_MIN) farByCar.push(s);
      else if (walkMin > SLA_MIN) farOnFoot.push(s);
    }
    if (farByCar.length > 0) {
      issues.push({
        level: 'warning',
        text: `До ${farByCar.length === 1 ? 'стоянки' : 'стоянок'} ${farByCar.map(s => s.label).join(', ')} от ближайшей базы дольше 15 минут даже на машине — регламент невыполним. Добавьте базу ближе.`,
        elementIds: farByCar.map(s => s.id)
      });
    }
    if (farOnFoot.length > 0) {
      issues.push({
        level: 'warning',
        text: `До ${farOnFoot.length === 1 ? 'стоянки' : 'стоянок'} ${farOnFoot.map(s => s.label).join(', ')} пешком от базы дольше 15 минут — без спецтранспорта регламент не выполнить.`,
        elementIds: farOnFoot.map(s => s.id)
      });
    }
  }

  if (parkings.length === 0 && stands.length > 0) {
    issues.push({ level: 'warning', text: 'Нет автопарка — общий пул машин не используется, спецтранспорт только закрепленный.', elementIds: [] });
  }

  const stores = elements.filter(e => e.kind === 'STORE');
  const cutStores = bases.length > 0 ? stores.filter(st => !fromBases.has(st.id)) : [];
  if (cutStores.length > 0) {
    issues.push({ level: 'warning', text: `${cutStores.length === 1 ? 'Склад' : 'Склады'} ЗИП ${cutStores.map(st => st.label).join(', ')} не соединен${cutStores.length === 1 ? '' : 'ы'} с дорогами: деталь оттуда не привезти.`, elementIds: cutStores.map(st => st.id) });
  }
  const anchors = elements.filter(e => e.kind === 'GEO_ANCHOR');
  const geoReady = customGeoOf(elements) !== null;
  if (anchors.length > 0 && !geoReady) {
    issues.push({ level: 'warning', text: 'Для привязки к GPS нужны две метки не ближе 50 м друг от друга, с координатами у каждой.', elementIds: anchors.map(a => a.id) });
  }

  const touched = new Set<string>();
  connections.forEach(c => { touched.add(c.from as string); touched.add(c.to as string); });
  const loose = elements.filter(e => e.kind === 'WAYPOINT' && !touched.has(e.id));
  if (loose.length > 0) {
    issues.push({ level: 'warning', text: `Узлов дороги без соединений: ${loose.length}. Они не участвуют в маршрутах.`, elementIds: loose.map(e => e.id) });
  }

  return {
    issues,
    ready: !issues.some(i => i.level === 'error'),
    stands: stands.length,
    bases: bases.length,
    parkings: parkings.length,
    stores: stores.length,
    shuttles: stores.reduce((n, st) => n + Math.max(0, st.shuttles ?? 1), 0),
    geoReady,
    roadMeters,
    standAccess
  };
}
