/**
 * ============================================================================
 * ОПЕРАЦИИ РЕДАКТОРА ПОЛИГОНА (BUILDER OPS)
 * ----------------------------------------------------------------------------
 * Чистые функции над схемой: ряд стоянок, врезка дороги в существующую,
 * выравнивание и распределение, копирование с дорогами, привязка к сетке.
 * Координаты — проценты карты 0..100 (поле 4000 × 2800 м).
 * Модуль не зависит от React и покрыт unit-тестами.
 * ============================================================================
 */
import type { AirportConnection, AirportElement, AirportElementKind } from '../types';
import { distBetweenMeters } from './airfieldGraph';

export interface Layout { elements: AirportElement[]; connections: AirportConnection[] }

/** Метров в одном проценте карты по осям */
export const M_PER_PCT_X = 40;
export const M_PER_PCT_Y = 28;

let idSeq = 0;
export const newId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(idSeq++).toString(36)}${Math.floor(Math.random() * 1e3).toString(36)}`;

const clampPct = (v: number) => Math.max(0, Math.min(100, v));

/** Привязка координаты к сетке шагом stepM метров (0 — без привязки, точность 0.1 %) */
export function snapCoord(v: number, axis: 'x' | 'y', stepM: number): number {
  if (!stepM) return clampPct(Math.round(v * 10) / 10);
  const step = stepM / (axis === 'x' ? M_PER_PCT_X : M_PER_PCT_Y);
  return clampPct(Math.round(Math.round(v / step) * step * 100) / 100);
}

const KIND_NAME: Record<AirportElementKind, string> = {
  STORE: 'Склад ЗИП',
  GEO_ANCHOR: 'GPS-метка',
  STAND: 'Стоянка ВС',
  DUTY_STATION: 'Пункт ПТО',
  PARKING: 'Автопарк',
  HANGAR: 'Ангар',
  TERMINAL: 'Терминал',
  RUNWAY: 'ВПП',
  WAYPOINT: 'Узел дороги'
};

export const DEFAULT_SIZE: Record<AirportElementKind, { width: number; height: number }> = {
  STAND: { width: 5.8, height: 5.1 },
  DUTY_STATION: { width: 3, height: 4.3 },
  PARKING: { width: 10, height: 6 },
  HANGAR: { width: 12, height: 7 },
  TERMINAL: { width: 18, height: 8 },
  RUNWAY: { width: 60, height: 4 },
  WAYPOINT: { width: 1, height: 1 },
  STORE: { width: 6, height: 4.5 },
  GEO_ANCHOR: { width: 1, height: 1 }
};

/** Следующий свободный номер стоянки: продолжает нумерацию схемы (101, 102…) */
export function nextStandNumber(elements: AirportElement[]): number {
  const nums = elements.filter(e => e.kind === 'STAND').map(e => parseInt(e.label, 10)).filter(n => Number.isFinite(n));
  return nums.length ? Math.max(...nums) + 1 : 101;
}

/** Уникальная подпись для нового объекта своего типа */
export function nextLabel(kind: AirportElementKind, elements: AirportElement[]): string {
  if (kind === 'WAYPOINT') return '';
  if (kind === 'STAND') return String(nextStandNumber(elements));
  const used = new Set(elements.map(e => e.label));
  for (let n = elements.filter(e => e.kind === kind).length + 1; ; n++) {
    const label = kind === 'DUTY_STATION' ? `ПТО-${n}` : `${KIND_NAME[kind]} ${n}`;
    if (!used.has(label)) return label;
  }
}

export function makeElement(kind: AirportElementKind, x: number, y: number, elements: AirportElement[], aircraftType?: string): AirportElement {
  return {
    id: newId(kind === 'WAYPOINT' ? 'WP' : 'EL'),
    kind,
    label: nextLabel(kind, elements),
    x: clampPct(x),
    y: clampPct(y),
    ...DEFAULT_SIZE[kind],
    aircraftType: kind === 'STAND' ? aircraftType || 'Airbus A320-200' : undefined
  };
}

export const hasRoad = (conns: AirportConnection[], a: string, b: string) =>
  conns.some(c => (c.from === a && c.to === b) || (c.from === b && c.to === a));

export const road = (from: string, to: string): AirportConnection => ({ id: newId('RD'), from, to, kind: 'ROAD' });

/**
 * Ряд стоянок от точки a до точки b с шагом spacingM: стоянки соединены
 * дорогой по цепочке. Число стоянок — сколько помещается на отрезке (не меньше 2).
 */
export function standRow(
  a: { x: number; y: number },
  b: { x: number; y: number },
  spacingM: number,
  elements: AirportElement[],
  aircraftType: string
): Layout {
  const lengthM = distBetweenMeters(a, b);
  const count = Math.max(2, Math.floor(lengthM / spacingM) + 1);
  const first = nextStandNumber(elements);
  const stands: AirportElement[] = [];
  for (let i = 0; i < count; i++) {
    const t = count === 1 ? 0 : i / (count - 1);
    // Ряд короче шага × (count − 1) — растягиваем на весь отрезок, длиннее — ставим по шагу
    const k = lengthM >= spacingM * (count - 1) && lengthM > 0 ? (spacingM * i) / lengthM : t;
    stands.push({
      id: newId('EL'),
      kind: 'STAND',
      label: String(first + i),
      x: clampPct(Math.round((a.x + (b.x - a.x) * k) * 100) / 100),
      y: clampPct(Math.round((a.y + (b.y - a.y) * k) * 100) / 100),
      ...DEFAULT_SIZE.STAND,
      aircraftType
    });
  }
  const connections = stands.slice(1).map((s, i) => road(stands[i].id, s.id));
  return { elements: stands, connections };
}

/** Сколько стоянок поместит ряд — для подсказки при протягивании */
export function standRowCount(a: { x: number; y: number }, b: { x: number; y: number }, spacingM: number): number {
  return Math.max(2, Math.floor(distBetweenMeters(a, b) / spacingM) + 1);
}

/**
 * Врезка в дорогу: участок a—b делится узлом в точке p (проекция на участок),
 * обе половины наследуют перекрытие. Возвращает новую схему и id узла.
 */
export function splitConnection(layout: Layout, connId: string, p: { x: number; y: number }): { layout: Layout; nodeId: string } | null {
  const c = layout.connections.find(x => x.id === connId);
  if (!c) return null;
  const a = layout.elements.find(e => e.id === c.from);
  const b = layout.elements.find(e => e.id === c.to);
  if (!a || !b) return null;
  // Проекция на отрезок в метрах, чтобы узел лёг ровно на дорогу
  const ax = a.x * M_PER_PCT_X, ay = a.y * M_PER_PCT_Y, bx = b.x * M_PER_PCT_X, by = b.y * M_PER_PCT_Y;
  const px = p.x * M_PER_PCT_X, py = p.y * M_PER_PCT_Y;
  const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
  const t = len2 > 0 ? Math.max(0.05, Math.min(0.95, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / len2)) : 0.5;
  const node: AirportElement = {
    id: newId('WP'),
    kind: 'WAYPOINT',
    label: '',
    x: Math.round((a.x + (b.x - a.x) * t) * 100) / 100,
    y: Math.round((a.y + (b.y - a.y) * t) * 100) / 100,
    ...DEFAULT_SIZE.WAYPOINT
  };
  const halves: AirportConnection[] = [
    { ...road(a.id, node.id), closed: c.closed },
    { ...road(node.id, b.id), closed: c.closed }
  ];
  return {
    nodeId: node.id,
    layout: {
      elements: [...layout.elements, node],
      connections: [...layout.connections.filter(x => x.id !== connId), ...halves]
    }
  };
}

export type AlignMode = 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom' | 'distributeX' | 'distributeY';

/** Выравнивание и равномерное распределение выбранных объектов (по центрам) */
export function alignElements(elements: AirportElement[], ids: string[], mode: AlignMode): AirportElement[] {
  const sel = elements.filter(e => ids.includes(e.id));
  if (sel.length < 2) return elements;
  const xs = sel.map(e => e.x);
  const ys = sel.map(e => e.y);
  const next = new Map<string, Partial<AirportElement>>();
  if (mode === 'distributeX' || mode === 'distributeY') {
    if (sel.length < 3) return elements;
    const key = mode === 'distributeX' ? 'x' : 'y';
    const sorted = [...sel].sort((p, q) => p[key] - q[key]);
    const lo = sorted[0][key];
    const hi = sorted[sorted.length - 1][key];
    sorted.forEach((e, i) => next.set(e.id, { [key]: Math.round((lo + ((hi - lo) * i) / (sorted.length - 1)) * 100) / 100 }));
  } else {
    const v = {
      left: Math.min(...xs), right: Math.max(...xs), centerX: (Math.min(...xs) + Math.max(...xs)) / 2,
      top: Math.min(...ys), bottom: Math.max(...ys), centerY: (Math.min(...ys) + Math.max(...ys)) / 2
    }[mode];
    const key = mode === 'left' || mode === 'right' || mode === 'centerX' ? 'x' : 'y';
    sel.forEach(e => next.set(e.id, { [key]: Math.round(v * 100) / 100 }));
  }
  return elements.map(e => (next.has(e.id) ? { ...e, ...next.get(e.id) } : e));
}

/** Копия выбранного: объекты и дороги между ними, со сдвигом и новыми номерами */
export function cloneSelection(layout: Layout, ids: string[], offset: { x: number; y: number }): { added: Layout; newIds: string[] } {
  const idMap = new Map<string, string>();
  const all = [...layout.elements];
  const added: AirportElement[] = [];
  for (const e of layout.elements.filter(x => ids.includes(x.id))) {
    const copy: AirportElement = {
      ...e,
      id: newId(e.kind === 'WAYPOINT' ? 'WP' : 'EL'),
      label: nextLabel(e.kind, all),
      x: clampPct(Math.round((e.x + offset.x) * 100) / 100),
      y: clampPct(Math.round((e.y + offset.y) * 100) / 100)
    };
    idMap.set(e.id, copy.id);
    all.push(copy);
    added.push(copy);
  }
  const conns = layout.connections
    .filter(c => idMap.has(c.from as string) && idMap.has(c.to as string))
    .map(c => ({ ...c, id: newId('RD'), from: idMap.get(c.from as string), to: idMap.get(c.to as string) }));
  return { added: { elements: added, connections: conns }, newIds: added.map(e => e.id) };
}

/** Удаление объектов вместе с их дорогами */
export function removeElements(layout: Layout, ids: string[]): Layout {
  const drop = new Set(ids);
  return {
    elements: layout.elements.filter(e => !drop.has(e.id)),
    connections: layout.connections.filter(c => !drop.has(c.from as string) && !drop.has(c.to as string))
  };
}

/** Сдвиг объектов на dx, dy (проценты) с удержанием в пределах поля */
export function moveElements(elements: AirportElement[], ids: string[], dx: number, dy: number): AirportElement[] {
  const set = new Set(ids);
  const sel = elements.filter(e => set.has(e.id));
  if (sel.length === 0) return elements;
  // Группа упирается в край поля целиком, а не сплющивается
  const minX = Math.min(...sel.map(e => e.x)), maxX = Math.max(...sel.map(e => e.x));
  const minY = Math.min(...sel.map(e => e.y)), maxY = Math.max(...sel.map(e => e.y));
  const cdx = Math.max(-minX, Math.min(100 - maxX, dx));
  const cdy = Math.max(-minY, Math.min(100 - maxY, dy));
  return elements.map(e => (set.has(e.id) ? { ...e, x: Math.round((e.x + cdx) * 100) / 100, y: Math.round((e.y + cdy) * 100) / 100 } : e));
}

export type WalkBand = 'ok' | 'warn' | 'bad' | 'none';

/** Оценка доступности пешком: ≤ 10 мин — норма, ≤ 15 — на грани, дольше — регламент не выполнить */
export function walkBand(meters: number | undefined, walkKmH = 4.5): WalkBand {
  if (meters == null || !Number.isFinite(meters)) return 'none';
  const min = meters / (walkKmH * 1000 / 60);
  return min <= 10 ? 'ok' : min <= 15 ? 'warn' : 'bad';
}
