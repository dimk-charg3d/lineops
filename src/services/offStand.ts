/**
 * Борт вне стоянки: где он встал и что из этого следует.
 *
 * Диспетчер кликает в любую точку поля — там появляется «фантомная» стоянка:
 * виртуальная точка вызова, которая встраивается в аэродром, ничего в нём не
 * меняя (граф дорог и его таблицы остаются прежними, см. registerPhantom в
 * dijkstra.ts). Здесь — что это за место:
 *
 *   ВПП      — полоса закрыта, пока борт на ней; выезд — только по разрешению
 *              диспетчера старта (РП), на машине;
 *   рулёжка  — участок перекрыт, за бортом встаёт очередь; выезд — по разрешению
 *              диспетчера руления, на машине;
 *   перрон   — как стоянка, но без своей разметки;
 *   вне покрытий — грунт: только на машине, разрешение не нужно.
 *
 * Сколько ждать разрешения и с какой скоростью ехать последний отрезок — в
 * «Параметрах смены» (регламент), а не в коде.
 */
import { SVO_APRONS, SVO_BUILDINGS, SVO_STANDS, SVO_TAXIWAYS } from '../constants';
import { getRegulation } from './regulation';

export type OffStandZone = 'RUNWAY' | 'TAXIWAY' | 'APRON' | 'FIELD';

export interface OffStandPlace {
  zone: OffStandZone;
  /** Обозначение: «06C/24C», «G1», «M» */
  ref?: string;
  /** Подпись для карточки и карты: «ВПП 06C/24C», «РД G1», «Перрон» */
  label: string;
  /** Направление полосы или рулёжки (рад в метрах карты, 0 — восток): так встаёт силуэт борта */
  heading: number;
  /** Нужен ли выезд на лётное поле по разрешению (полоса, рулёжка) */
  clearance: boolean;
}

/** Масштаб карты Шереметьево: 1 ед. по X = 40 м, по Y = 28 м */
const MX = 40;
const MY = 28;
/** Полоса шириной 60 м; с обочиной — 35 м от оси */
const RUNWAY_HALF_M = 35;
/** Рулёжка: до 30 м от оси (ширина с обочинами) */
const TAXIWAY_HALF_M = 30;

export const ZONE_TEXT: Record<OffStandZone, string> = {
  RUNWAY: 'на полосе',
  TAXIWAY: 'на рулёжке',
  APRON: 'на перроне',
  FIELD: 'вне покрытий'
};

/** Расстояние от точки до отрезка в метрах и направление отрезка */
function segDist(px: number, py: number, a: { x: number; y: number }, b: { x: number; y: number }) {
  const ax = a.x * MX, ay = a.y * MY, bx = b.x * MX, by = b.y * MY;
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return { d: Math.hypot(px - (ax + t * dx), py - (ay + t * dy)), heading: Math.atan2(dy, dx) };
}

function inPolygon(x: number, y: number, poly: { x: number; y: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Ближе этого к центру борта — место самой стоянки, м */
const STAND_REACH_M = 35;

const taxiwayRef = (ref?: string) => (ref ? ref.replace(/^TWY/i, '') : undefined);

/** Что за место у точки (x, y в процентах карты) на аэродроме Шереметьево */
export function classifySvoPoint(x: number, y: number): OffStandPlace {
  const px = x * MX, py = y * MY;
  // Полоса — важнее всего: борт на ней закрывает её целиком
  for (const b of SVO_BUILDINGS) {
    if (!b.id.startsWith('RWY_') || b.points.length < 2) continue;
    const s = segDist(px, py, b.points[0], b.points[1]);
    if (s.d <= RUNWAY_HALF_M) return { zone: 'RUNWAY', ref: b.name, label: `ВПП ${b.name}`, heading: s.heading, clearance: true };
  }
  // На схеме среди осей есть и линии заруливания: у самой стоянки это не рулёжка, а её место
  const onStand = SVO_STANDS.some(s => Math.hypot(s.x * MX - px, s.y * MY - py) <= STAND_REACH_M);
  let best: { d: number; heading: number; ref?: string } | null = null;
  for (const t of SVO_TAXIWAYS) {
    for (let i = 1; i < t.points.length; i++) {
      const s = segDist(px, py, t.points[i - 1], t.points[i]);
      if (!best || s.d < best.d) best = { d: s.d, heading: s.heading, ref: taxiwayRef(t.ref) };
    }
  }
  if (best && best.d <= TAXIWAY_HALF_M && !onStand) {
    return { zone: 'TAXIWAY', ref: best.ref, label: best.ref ? `РД ${best.ref}` : 'Рулёжка', heading: best.heading, clearance: true };
  }
  const heading = best?.heading ?? 0;
  if (SVO_APRONS.some(p => inPolygon(x, y, p))) return { zone: 'APRON', label: 'Перрон', heading, clearance: false };
  return { zone: 'FIELD', label: 'Вне покрытий', heading, clearance: false };
}

/** Свой полигон: разметки рулёжек и полос в модели нет — место считается перроном */
export const customPlace = (): OffStandPlace => ({ zone: 'APRON', label: 'Вне стоянки', heading: 0, clearance: false });

/** Сколько ждать разрешения на выезд к борту (мин): полоса — у диспетчера старта, рулёжка — руления */
export function clearanceMinutes(zone: OffStandZone): number {
  const r = getRegulation();
  return zone === 'RUNWAY' ? r.runwayClearanceMin : zone === 'TAXIWAY' ? r.taxiClearanceMin : 0;
}

/** Кто разрешает выезд: для карточки вызова */
export const CLEARANCE_BY: Partial<Record<OffStandZone, string>> = {
  RUNWAY: 'диспетчера старта (РП)',
  TAXIWAY: 'диспетчера руления'
};
