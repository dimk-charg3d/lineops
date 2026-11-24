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
  const { annotations, terminalLabelRects } = o;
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
