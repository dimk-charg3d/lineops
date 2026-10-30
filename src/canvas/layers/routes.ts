/** Маршруты на карте: бригада выбранного вызова и все, кто едет на вызов */
import { OtoTask, Worker } from '../../types/index';
import type { Frame } from '../frame';

export function drawCrewRoutes(f: Frame, tasks: OtoTask[], selectedStandId: string | null) {
  const { ctx, C, ks, pctToLogical } = f;
  for (const selectedTask of tasks.filter(t => t.standId === selectedStandId && t.status !== 'COMPLETED')) {
    if (selectedTask.crew.length === 0) continue;
    ctx.save();
    ctx.strokeStyle = selectedTask.priority === 'AOG' ? C.aog : C.transit;
    ctx.globalAlpha = 0.85;
    ctx.lineWidth = ks(2.5, 3);
    ctx.setLineDash([ks(7, 8), ks(5, 6)]);
    for (const member of selectedTask.crew) {
      const route = member.waypoints;
      if (!route || route.length < 2) continue;
      ctx.beginPath();
      route.forEach((point, index) => {
        const pos = pctToLogical(point.x, point.y);
        if (index === 0) ctx.moveTo(pos.x, pos.y);
        else ctx.lineTo(pos.x, pos.y);
      });
      ctx.stroke();
    }
    ctx.restore();
  }
}

/** Оставшийся путь каждого, кто едет на вызов; бегущие штрихи показывают направление */
export function drawTransitRoutes(f: Frame, workers: Worker[]) {
  const { ctx, C, ks, now, dashOffset, pctToLogical } = f;
  for (const w of workers) {
    if (w.status !== 'IN_TRANSIT' || !w.pathWaypoints || w.pathWaypoints.length < 2) continue;
    const routeColor = w.isEmergency ? C.aog : C.transit;
    const pts = w.pathWaypoints.map(pt => pctToLogical(pt.x, pt.y));
    const remaining = [pctToLogical(w.x, w.y), ...pts.slice((w.currentSegmentIndex || 0) + 1)];
    if (remaining.length < 2) continue;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const trace = () => {
      ctx.beginPath();
      ctx.moveTo(remaining[0].x, remaining[0].y);
      for (let i = 1; i < remaining.length; i++) ctx.lineTo(remaining[i].x, remaining[i].y);
    };
    ctx.strokeStyle = routeColor;
    ctx.globalAlpha = 0.22;
    ctx.lineWidth = ks(7, 9);
    trace();
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.lineWidth = ks(2.6, 3.2);
    trace();
    ctx.stroke();
    // Бегущие штрихи показывают направление движения
    ctx.strokeStyle = '#ffffff';
    ctx.globalAlpha = 0.8;
    ctx.lineWidth = ks(1.4, 1.6);
    ctx.setLineDash([ks(4, 5), ks(12, 14)]);
    ctx.lineDashOffset = dashOffset * 1.2 * ks(1, 1.2);
    trace();
    ctx.stroke();
    ctx.setLineDash([]);
    const target = pts[pts.length - 1];
    ctx.strokeStyle = routeColor;
    ctx.globalAlpha = 0.65;
    ctx.lineWidth = ks(1.5, 1.8);
    ctx.beginPath();
    ctx.arc(target.x, target.y, ks(6, 8) + Math.sin(now / 150) * ks(2, 2.5), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}
