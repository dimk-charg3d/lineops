/** Шаттлы ЗИП: квадратный маркер, у везущего деталь — остаток пути. Виден, только пока работает */
import type { Courier } from '../../services/partsLogistics';
import type { Frame } from '../frame';

export function drawCouriers(f: Frame, couriers: Courier[]) {
  const { ctx, T, C, zs, mk, now, dashOffset, pctToLogical } = f;
  for (const c of couriers) {
    if (c.status === 'IDLE') continue;
    const pos = pctToLogical(c.x, c.y);
    ctx.save();
    if (c.status === 'DELIVERING' && c.pathWaypoints && c.pathWaypoints.length > 1) {
      const rest = [{ x: c.x, y: c.y }, ...c.pathWaypoints.slice((c.currentSegmentIndex ?? 0) + 1)];
      ctx.beginPath();
      rest.forEach((p, i) => { const q = pctToLogical(p.x, p.y); if (i === 0) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y); });
      ctx.strokeStyle = C.parts;
      ctx.lineWidth = 2.2 / zs;
      ctx.setLineDash([6 / zs, 5 / zs]);
      ctx.lineDashOffset = dashOffset;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.translate(pos.x, pos.y);
    ctx.scale(mk, mk);
    const busy = c.status === 'DELIVERING';
    if ((c.loadSecRemaining ?? 0) > 0) {
      ctx.beginPath();
      ctx.arc(0, 0, 14 + Math.sin(now / 160) * 3, 0, Math.PI * 2);
      ctx.strokeStyle = C.parts;
      ctx.globalAlpha = 0.7;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    if (c.status === 'RETURNING') ctx.globalAlpha = 0.6;
    ctx.fillStyle = busy ? C.parts : T.facilityBg;
    ctx.strokeStyle = C.parts;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(-11, -8, 22, 16, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = busy ? '#1f0a24' : C.parts;
    ctx.font = 'bold 8px "Montserrat Alternates", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('ЗИП', 0, 0.5);
    ctx.restore();
  }
}
