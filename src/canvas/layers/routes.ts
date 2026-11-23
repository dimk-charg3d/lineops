/** Маршруты на карте: бригада выбранного вызова и все, кто едет на вызов */
import { OtoTask, Worker } from '../../types/index';
import { roundPolyline } from '../geometry';
import type { Frame } from '../frame';

export function drawCrewRoutes(f: Frame, tasks: OtoTask[], selectedStandId: string | null) {
  const { ctx, C, ks, pctToLogical } = f;
  for (const selectedTask of tasks.filter(t => t.standId === selectedStandId && t.status !== 'COMPLETED')) {
    if (selectedTask.crew.length === 0) continue;
    ctx.save();
    ctx.strokeStyle = selectedTask.priority === 'AOG' ? C.aog : C.transit;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = ks(1.8, 2.2);
    ctx.setLineDash([ks(5, 6), ks(4, 5)]);
    for (const member of selectedTask.crew) {
      const route = member.waypoints;
      if (!route || route.length < 2) continue;
      const pts = route.map(point => pctToLogical(point.x, point.y));
      const smoothed = pts.length >= 3 ? roundPolyline(pts, 3) : pts;
      ctx.beginPath();
      smoothed.forEach((pos, index) => {
        if (index === 0) ctx.moveTo(pos.x, pos.y);
        else ctx.lineTo(pos.x, pos.y);
      });
      ctx.stroke();
    }
    ctx.restore();
  }
}

/** Оставшийся путь каждого, кто едет на вызов; сглаженные повороты и аккуратная толщина */
export function drawTransitRoutes(f: Frame, workers: Worker[]) {
  const { ctx, C, ks, now, dashOffset, pctToLogical } = f;
  for (const w of workers) {
    if (w.status !== 'IN_TRANSIT' || !w.pathWaypoints || w.pathWaypoints.length < 2) continue;
    const routeColor = w.isEmergency ? C.aog : C.transit;
    const pts = w.pathWaypoints.map(pt => pctToLogical(pt.x, pt.y));
    const rawRemaining = [pctToLogical(w.x, w.y), ...pts.slice((w.currentSegmentIndex || 0) + 1)];
    if (rawRemaining.length < 2) continue;
    const remaining = rawRemaining.length >= 3 ? roundPolyline(rawRemaining, 3) : rawRemaining;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const trace = () => {
      ctx.beginPath();
      ctx.moveTo(remaining[0].x, remaining[0].y);
      for (let i = 1; i < remaining.length; i++) ctx.lineTo(remaining[i].x, remaining[i].y);
    };
    ctx.strokeStyle = routeColor;
    ctx.globalAlpha = 0.16;
    ctx.lineWidth = ks(4.5, 6);
    trace();
    ctx.stroke();
    ctx.globalAlpha = 0.95;
    ctx.lineWidth = ks(1.8, 2.2);
    trace();
    ctx.stroke();
    // Бегущие штрихи показывают направление движения
    ctx.strokeStyle = '#ffffff';
    ctx.globalAlpha = 0.8;
    ctx.lineWidth = ks(1.0, 1.2);
    ctx.setLineDash([ks(4, 5), ks(10, 12)]);
    ctx.lineDashOffset = dashOffset * 1.2 * ks(1, 1.2);
    trace();
    ctx.stroke();
    ctx.setLineDash([]);
    const target = pts[pts.length - 1];
    ctx.strokeStyle = routeColor;
    ctx.globalAlpha = 0.65;
    ctx.lineWidth = ks(1.2, 1.5);
    ctx.beginPath();
    ctx.arc(target.x, target.y, ks(4.5, 6) + Math.sin(now / 150) * ks(1.5, 2), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}
