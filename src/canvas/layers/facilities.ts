/** Базы смены: пункты ПТО, ангары, автопарки. Подписи, не влезшие в значок, возвращаются для общей раскладки */
import { rectOf } from '../../services/mapScene';
import { parkingPool } from '../primitives';
import { facilityScale } from '../frame';
import type { Frame } from '../frame';
import type { Annotation } from './labels';

export function drawFacilities(f: Frame, hoveredNodeId: string | null): Annotation[] {
  const { ctx, T, scene } = f;
  const annotations: Annotation[] = [];
  const facK = facilityScale(scene);
  for (const f of scene.facilities) {
    const r = rectOf(f);
    const hovered = hoveredNodeId === f.id;
    ctx.save();
    // Значки баз сжимаются вокруг центра вместе с плотностью стоянок
    ctx.translate(f.x, f.y);
    ctx.scale(facK, facK);
    ctx.translate(-f.x, -f.y);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (f.kind === 'PARKING') {
      ctx.fillStyle = T.facilityBg;
      ctx.strokeStyle = hovered ? T.standBorderHover : T.parking;
      ctx.lineWidth = hovered ? 1.8 : 1.2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.roundRect(r.x, r.y, r.w, r.h, 5);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      const pool = parkingPool(f.id);
      ctx.font = '700 10px "Montserrat Alternates", sans-serif';
      const labelW = ctx.measureText(f.code).width;
      const inside = r.h >= 42 && r.w >= labelW + 14;
      // Машины рядом: значки показывают, что здесь берут транспорт
      const cars = Math.max(1, Math.min(5, Math.floor((r.w - 8) / 20)));
      const carY = inside ? f.y + 6 : f.y;
      for (let i = 0; i < cars; i++) {
        const cx = f.x + (i - (cars - 1) / 2) * 19;
        ctx.fillStyle = T.car;
        ctx.beginPath();
        ctx.roundRect(cx - 7, carY - 4.5, 14, 9, 2);
        ctx.fill();
      }
      if (inside) {
        ctx.fillStyle = T.parkingText;
        ctx.fillText(f.code, f.x, r.y + 11);
        if (pool) {
          ctx.font = '600 9px "Montserrat Alternates", sans-serif';
          ctx.fillText(`машин ${pool}`, f.x, r.y + r.h - 9);
        }
      } else {
        annotations.push({ anchor: r, text: pool ? `${f.code} · машин ${pool}` : f.code, color: T.parkingText, border: T.parking });
      }
    } else {
      const isHangar = f.kind === 'HANGAR';
      ctx.fillStyle = T.facilityBg;
      ctx.beginPath();
      ctx.roundRect(r.x, r.y, r.w, r.h, 6);
      ctx.fill();
      if (isHangar) {
        ctx.fillStyle = T.hangarFill;
        ctx.fill();
      }
      ctx.strokeStyle = hovered ? T.standBorderHover : isHangar ? T.hangar : T.duty;
      ctx.lineWidth = hovered ? 2.4 : 1.6;
      ctx.stroke();
      const big = r.h >= 40;
      ctx.font = big ? '700 12px "Montserrat Alternates", sans-serif' : '700 10.5px "Montserrat Alternates", sans-serif';
      ctx.fillStyle = isHangar ? T.hangarText : T.duty;
      ctx.fillText(f.code, f.x, f.y + 0.5);
    }
    ctx.restore();
  }
  return annotations;
}
