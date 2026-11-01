/**
 * Подписи баз без наложений: счётчики свободных и автопарки. Свободные на базе собираются
 * в одну плашку со счётом: десятки кружков поверх значка базы не читаются.
 */
import { Worker } from '../../types/index';
import { labelCandidates, placeLabel, Rect, rectOf } from '../../services/mapScene';
import { BaseCenters, isParkedAway } from '../workerLayout';
import type { Frame } from '../frame';

export interface Annotation { anchor: Rect; text: string; color: string; border: string }

export function drawBaseLabels(f: Frame, o: { workers: Worker[]; annotations: Annotation[]; terminalLabelRects: Rect[]; trackedWorkerId?: string | null; dragWorkerId?: string; baseCenters: BaseCenters }) {
  const { ctx, T, C, scene, mk, pctToLogical } = f;
  const { workers, annotations, terminalLabelRects, trackedWorkerId, baseCenters } = o;
  const baseCounts = new Map<string, { x: number; y: number; counts: Record<string, number> }>();
  for (const w of workers) {
    if (w.status !== 'FREE_STATIONARY' || w.offShift || w.id === trackedWorkerId || w.id === o.dragWorkerId || isParkedAway(w, baseCenters)) continue;
    const g = baseCounts.get(w.baseId) ?? { x: w.x, y: w.y, counts: {} };
    g.counts[w.categoryCode] = (g.counts[w.categoryCode] ?? 0) + 1;
    baseCounts.set(w.baseId, g);
  }
  for (const [baseId, g] of baseCounts) {
    // Одно число словами: «B1 2 · B2 1» читалось как «B12 · B21»; разбивка по категориям — во вкладке «Смена»
    const free = Object.values(g.counts).reduce((a, b) => a + b, 0);
    if (free === 0) continue;
    const fac = scene.facilities.find(f => f.id === baseId);
    const p = pctToLogical(g.x, g.y);
    annotations.unshift({ anchor: fac ? rectOf(fac) : { x: p.x - 4, y: p.y - 4, w: 8, h: 8 }, text: `свободно ${free}`, color: C.free, border: C.free });
  }
  const obstacles: Rect[] = [
    ...scene.stands.map(s => { const r = rectOf(s); return { x: r.x - 2, y: r.y - 2, w: r.w + 4, h: r.h + 10 }; }),
    ...scene.facilities.map(rectOf),
    ...terminalLabelRects
  ];
  ctx.save();
  ctx.font = '600 9.5px "Montserrat Alternates", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const a of annotations) {
    const w = (ctx.measureText(a.text).width + 12) * mk;
    const h = 15 * mk;
    const spot = placeLabel(labelCandidates(a.anchor, w, h, 3), obstacles);
    obstacles.push(spot);
    ctx.save();
    ctx.translate(spot.x + spot.w / 2, spot.y + spot.h / 2);
    ctx.scale(mk, mk);
    ctx.fillStyle = T.badgeBg;
    ctx.strokeStyle = a.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(-w / mk / 2, -7.5, w / mk, 15, 7.5);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = a.color;
    ctx.fillText(a.text, 0, 0.5);
    ctx.restore();
  }
  ctx.restore();
}
