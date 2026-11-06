/**
 * Что закрывается кликом по карте: стоянка, если клик рядом с ней, иначе участок дороги
 * под точкой (на Шереметьево от развилки до развилки, на своей схеме одно соединение).
 * Модуль без React: тот же выбор доступен тестам.
 */
import type { AirfieldMode, AirportConnection, AirportElement, Closure, Stand } from '../types';
import { svoRoadSectionAt } from './dijkstra';

export interface ClosureTarget {
  kind: Closure['kind'];
  targets: string[];
  label: string;
  /** Точки участка в процентах карты: показать и понять, кто едет через него */
  points: { x: number; y: number }[];
}

const M_PER_PCT_X = 40;
const M_PER_PCT_Y = 28;
const STAND_REACH_M = 45;
const ROAD_REACH_M = 80;
const distM = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot((a.x - b.x) * M_PER_PCT_X, (a.y - b.y) * M_PER_PCT_Y);

function segmentOffM(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) {
  const [ax, ay, bx, by, px, py] = [a.x * M_PER_PCT_X, a.y * M_PER_PCT_Y, b.x * M_PER_PCT_X, b.y * M_PER_PCT_Y, p.x * M_PER_PCT_X, p.y * M_PER_PCT_Y];
  const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / len2)) : 0;
  return Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay)));
}

export function closureTargetAt(
  p: { x: number; y: number },
  ctx: { mode: AirfieldMode; stands: Stand[]; elements: AirportElement[]; connections: AirportConnection[] }
): ClosureTarget | null {
  let stand: Stand | null = null;
  let nearest = STAND_REACH_M;
  for (const s of ctx.stands) {
    if (s.offStand) continue;
    const d = distM(p, s);
    if (d < nearest) { nearest = d; stand = s; }
  }
  if (stand) return { kind: 'STAND', targets: [stand.id], label: `Стоянка ${stand.label.replace(/^Стоянка\s*/i, '')}`, points: [{ x: stand.x, y: stand.y }] };

  if (ctx.mode === 'SVO') {
    const section = svoRoadSectionAt(p, ROAD_REACH_M);
    if (!section) return null;
    return {
      kind: 'ROAD', targets: section.edges, points: section.points,
      label: section.isTunnel ? 'Тоннель МТК' : section.nearStandLabel ? `Участок у стоянки ${section.nearStandLabel}` : 'Участок дороги'
    };
  }

  const byId = new Map(ctx.elements.map(e => [e.id, e]));
  let best: { c: AirportConnection; pts: { x: number; y: number }[]; off: number } | null = null;
  for (const c of ctx.connections) {
    if (c.closed) continue;
    const from = c.from ? byId.get(c.from) : undefined;
    const to = c.to ? byId.get(c.to) : undefined;
    const pts = c.points && c.points.length >= 2 ? c.points : from && to ? [from, to] : [];
    for (let i = 0; i + 1 < pts.length; i++) {
      const off = segmentOffM(p, pts[i], pts[i + 1]);
      if (off < ROAD_REACH_M && (!best || off < best.off)) best = { c, pts, off };
    }
  }
  if (!best) return null;
  const a = best.c.from ? byId.get(best.c.from)?.label : undefined;
  const b = best.c.to ? byId.get(best.c.to)?.label : undefined;
  return { kind: 'ROAD', targets: [best.c.id], points: best.pts, label: a && b ? `Дорога ${a} — ${b}` : 'Участок дороги' };
}

/** Сколько бригад в пути проезжают закрываемый участок или едут к закрываемой стоянке */
export function crewsThroughClosure(
  target: ClosureTarget,
  workers: { status: string; currentTaskId?: string; pathWaypoints?: { x: number; y: number }[]; currentSegmentIndex?: number }[]
): number {
  const hit = target.kind === 'ROAD' ? target.points.slice(1, -1) : target.points;
  const probes = hit.length ? hit : target.points;
  return workers.filter(w => {
    if (w.status !== 'IN_TRANSIT' || !w.pathWaypoints) return false;
    const ahead = w.pathWaypoints.slice(w.currentSegmentIndex ?? 0);
    return ahead.some(q => probes.some(r => Math.hypot(q.x - r.x, q.y - r.y) < 0.02));
  }).length;
}

/** Сколько осталось до открытия, для списка закрытий */
export function closureLeft(c: Pick<Closure, 'untilSimSec'>, simClockSec: number): string {
  if (c.untilSimSec === undefined) return 'до отмены';
  const min = Math.max(0, Math.ceil((c.untilSimSec - simClockSec) / 60));
  return min >= 60 ? `ещё ${Math.floor(min / 60)} ч ${min % 60} мин` : `ещё ${min} мин`;
}
