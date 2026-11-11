/** ЧС на карте: зона (круг, комплекс или весь аэродром) и укрытия с перекличкой */
import type { EmergencyZone } from '../../types/index';
import { haloText } from '../primitives';
import type { Frame } from '../frame';

const RED = '#ef4444';
const GREEN = '#22c55e';

export interface ShelterMark { x: number; y: number; label: string }

/** Зона ЧС. preview — пока диспетчер выбирает в окне: без заливки комплекса, только контур */
export function drawEmergencyZone(f: Frame, zone: EmergencyZone, midY: number, preview: boolean) {
  const { ctx, ks, pctToLogical, dashOffset } = f;

  // Весь аэродром / воздушная опасность: заливка и контур на весь экран, а не прямоугольник вокруг стоянок
  if (zone.kind === 'ALL') {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const w = ctx.canvas.width;
    const h = ctx.canvas.height;
    ctx.fillStyle = `rgba(239, 68, 68, ${preview ? 0.06 : 0.08})`;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = RED;
    const dpr = typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1;
    ctx.lineWidth = Math.max(2, Math.round(3 * dpr));
    ctx.setLineDash([14 * dpr, 8 * dpr]);
    ctx.lineDashOffset = dashOffset * dpr;
    const inset = Math.round(ctx.lineWidth / 2);
    ctx.strokeRect(inset, inset, w - inset * 2, h - inset * 2);
    ctx.restore();
    return;
  }

  ctx.save();
  ctx.strokeStyle = RED;
  ctx.lineWidth = ks(3, 3);
  ctx.setLineDash([ks(12, 12), ks(8, 8)]);
  ctx.lineDashOffset = dashOffset;
  ctx.fillStyle = `rgba(239, 68, 68, ${preview ? 0.1 : 0.14})`;
  if (zone.kind === 'CIRCLE') {
    const c = pctToLogical(zone.x, zone.y);
    // Метры в единицы карты: 40 м по горизонтали и 28 м по вертикали на единицу
    const rx = Math.abs(pctToLogical(zone.x + zone.radiusM / 40, zone.y).x - c.x);
    const ry = Math.abs(pctToLogical(zone.x, zone.y + zone.radiusM / 28).y - c.y);
    ctx.beginPath();
    ctx.ellipse(c.x, c.y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    // Эпицентр
    ctx.setLineDash([]);
    ctx.fillStyle = RED;
    ctx.beginPath();
    ctx.arc(c.x, c.y, ks(5, 5), 0, Math.PI * 2);
    ctx.fill();
  } else {
    const top = zone.kind === 'SOUTH' ? midY : -2;
    const bottom = zone.kind === 'NORTH' ? midY : 102;
    const a = pctToLogical(-2, top);
    const b = pctToLogical(102, bottom);
    ctx.fillStyle = `rgba(239, 68, 68, ${preview ? 0.06 : 0.08})`;
    ctx.fillRect(a.x, a.y, b.x - a.x, b.y - a.y);
    ctx.strokeRect(a.x, a.y, b.x - a.x, b.y - a.y);
  }
  ctx.restore();
}

/** Укрытия, куда идут люди: зелёное кольцо и «в укрытии / всего» */
export function drawShelters(f: Frame, shelters: ShelterMark[]) {
  const { ctx, ks, pctToLogical, T } = f;
  ctx.save();
  for (const s of shelters) {
    const c = pctToLogical(s.x, s.y);
    ctx.strokeStyle = GREEN;
    ctx.lineWidth = ks(3, 3);
    ctx.beginPath();
    ctx.arc(c.x, c.y, ks(20, 20), 0, Math.PI * 2);
    ctx.stroke();
    ctx.font = `700 ${ks(12, 12)}px Inter, system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    haloText(ctx, s.label, c.x, c.y - ks(24, 24), GREEN, T.bg, ks(4, 4));
  }
  ctx.restore();
}
