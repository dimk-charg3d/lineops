/** Перетаскивание сотрудника: куда он выйдет на дорогу по вызову */
import { nearestRoadPoint } from '../../services/dijkstra';
import { FIELD_H, FIELD_W } from '../../services/mapScene';
import { haloText } from '../primitives';
import type { Frame } from '../frame';

export function drawDragHint(f: Frame, drag: { lx: number; ly: number } | null, isCustomMode: boolean) {
  const { ctx, T, C, mk, pctToLogical } = f;
  if (drag && !isCustomMode) {
    const road = nearestRoadPoint({ x: (drag.lx / FIELD_W) * 100, y: (drag.ly / FIELD_H) * 100 });
    if (road && road.offMeters > 15) {
      const rp = pctToLogical(road.x, road.y);
      ctx.save();
      ctx.strokeStyle = C.free;
      ctx.lineWidth = 1.6 * mk;
      ctx.setLineDash([5 * mk, 4 * mk]);
      ctx.beginPath();
      ctx.moveTo(drag.lx, drag.ly);
      ctx.lineTo(rp.x, rp.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = C.free;
      ctx.beginPath();
      ctx.arc(rp.x, rp.y, 3.5 * mk, 0, Math.PI * 2);
      ctx.fill();
      ctx.translate(drag.lx, drag.ly);
      ctx.scale(mk, mk);
      ctx.font = '600 10px "Montserrat Alternates", sans-serif';
      ctx.textAlign = 'center';
      haloText(ctx, `до дороги ${Math.round(road.offMeters)} м`, 0, 22, C.free, T.halo);
      ctx.restore();
    }
  }
}
