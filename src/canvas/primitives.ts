/** Общие приёмы рисования карты: текст с подложкой, скруглённый контур, разметка стоянки, подпись автопарка */
import { getVehiclePool } from '../services/vehiclePool';
import { aircraftSpec, drawAircraft } from '../services/aircraftSprite';
import { SceneStand, SVO_UNITS_PER_M } from '../services/mapScene';
import { hairline, roundPolyline } from './geometry';

// Полифилл для CanvasRenderingContext2D.roundRect (старые браузеры)
if (typeof CanvasRenderingContext2D !== 'undefined' && !CanvasRenderingContext2D.prototype.roundRect) {
  CanvasRenderingContext2D.prototype.roundRect = function (x: number, y: number, w: number, h: number, r?: number | number[]): void {
    const rr = Math.min(Array.isArray(r) ? r[0] ?? 0 : r ?? 0, w / 2, h / 2);
    this.moveTo(x + rr, y);
    this.arcTo(x + w, y, x + w, y + h, rr);
    this.arcTo(x + w, y + h, x, y + h, rr);
    this.arcTo(x, y + h, x, y, rr);
    this.arcTo(x, y, x + w, y, rr);
    this.closePath();
  };
}

/** Подпись автопарка: сколько машин общего пула свободно */
export const parkingPool = (parkingId: string): string | null => {
  const p = getVehiclePool().find(x => x.id === parkingId);
  return p && p.capacity > 0 ? `${p.available}/${p.capacity}` : null;
};

/** Текст с подложкой цвета фона: читается поверх дорог и зданий */
export function haloText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, halo: string, width = 3) {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = halo;
  ctx.lineWidth = width;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

export function roundedPolygonPath(ctx: CanvasRenderingContext2D, pts: { x: number; y: number }[], radius: number) {
  const n = pts.length;
  if (n < 3) return;
  const prev = pts[n - 1];
  ctx.moveTo((prev.x + pts[0].x) / 2, (prev.y + pts[0].y) / 2);
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const before = pts[(i + n - 1) % n];
    const next = pts[(i + 1) % n];
    // радиус не больше трети соседних рёбер: иначе на коротких рёбрах (телетрапы) дуга
    // выходит за ребро и закручивается в петлю
    const r = Math.min(radius, Math.hypot(p.x - before.x, p.y - before.y) / 3, Math.hypot(next.x - p.x, next.y - p.y) / 3);
    ctx.arcTo(p.x, p.y, next.x, next.y, r);
  }
  ctx.closePath();
}

/** На карте линия заруливания только у самой стоянки, ед.: дальше она идёт по рулёжке, а маршруту нужна вся */
const LEAD_DRAW = 24;
function lastStretch(pts: { x: number; y: number }[], max: number) {
  let left = max;
  for (let i = pts.length - 1; i > 0; i--) {
    const a = pts[i - 1], b = pts[i], d = Math.hypot(b.x - a.x, b.y - a.y);
    if (d >= left) {
      const t = left / (d || 1);
      return [{ x: b.x + (a.x - b.x) * t, y: b.y + (a.y - b.y) * t }, ...pts.slice(i)];
    }
    left -= d;
  }
  return pts;
}

/**
 * Разметка стоянки настоящего аэродрома: линия заруливания, стоп-линия у носа и бледный силуэт
 * своего типа борта (по нему видно, широкий борт или узкий). Толщина линий — около пикселя на экране.
 */
export function drawStandMarking(
  ctx: CanvasRenderingContext2D, s: SceneStand, zs: number,
  o: { lead: string; leadWidth?: number; ghostFill: string; ghostStroke: string; ghost?: boolean }
) {
  if (s.heading === undefined) return;
  const lw = hairline(zs) * (o.leadWidth ?? 1);
  const cos = Math.cos(s.heading), sin = Math.sin(s.heading);
  // Линия заруливания — сглаженная и всегда не тоньше пикселя: на зуме не рассыпается на штрихи
  const lead = roundPolyline(lastStretch(s.lead ?? [], LEAD_DRAW), 0.25);
  ctx.save();
  if (lead.length >= 2) {
    ctx.strokeStyle = o.lead;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.beginPath();
    lead.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
    ctx.stroke();
    const nose = lead[lead.length - 1];
    ctx.lineWidth = lw * 1.8;
    ctx.beginPath();
    ctx.moveTo(nose.x + sin * 2.2, nose.y - cos * 2.2);
    ctx.lineTo(nose.x - sin * 2.2, nose.y + cos * 2.2);
    ctx.stroke();
  }
  if (o.ghost !== false) {
    drawAircraft(ctx, aircraftSpec(s.aircraftType, SVO_UNITS_PER_M), s.x, s.y, s.heading, 1, {
      fill: o.ghostFill, stroke: o.ghostStroke, plain: true, lineScale: Math.min(0.7, 0.8 / zs)
    });
  }
  ctx.restore();
}
