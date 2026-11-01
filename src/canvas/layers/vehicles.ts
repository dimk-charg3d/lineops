/**
 * Машины автопарков: каждая свободная видна у своего автопарка значком машины, вблизи — с позывным.
 * Взятая машина исчезает отсюда и едет вместе с сотрудником (drawWorker).
 */
import { rectOf } from '../../services/mapScene';
import { buildVehicleRoster } from '../../services/vehicleRoster';
import { getVehiclePool } from '../../services/vehiclePool';
import { haloText } from '../primitives';
import type { Worker } from '../../types';
import type { Frame } from '../frame';

/** С какого приближения читаются позывные */
const LABELS_FROM_ZOOM = 1.5;
const COLS = 5;
const GSE_COLOR = '#2dd4bf';

/** Вид сверху: кузов, лобовое стекло, колёса. x, y — центр */
function drawCar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, body: string, glass: string) {
  ctx.fillStyle = '#0b0f14';
  for (const wx of [x - w * 0.28, x + w * 0.28]) ctx.fillRect(wx - w * 0.09, y - h * 0.62, w * 0.18, h * 1.24);
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.roundRect(x - w / 2, y - h / 2, w, h, h * 0.3);
  ctx.fill();
  ctx.fillStyle = glass;
  ctx.fillRect(x + w * 0.12, y - h * 0.32, w * 0.16, h * 0.64);
}

export function drawVehicles(f: Frame, workers: Worker[]) {
  const { ctx, T, scene, zs } = f;
  const free = buildVehicleRoster(getVehiclePool(), workers).filter(v => v.parkingId && !v.holderId);
  if (free.length === 0) return;
  // Размер держит экранную величину: при приближении машины не растут вместе с картой
  const k = 1 / Math.max(0.5, zs);
  const labels = zs >= LABELS_FROM_ZOOM;
  const w = 13 * k, h = 7 * k;
  const stepX = (labels ? 36 : 16) * k, stepY = (labels ? 20 : 11) * k;
  ctx.save();
  ctx.font = `600 ${8.5 * k}px "Montserrat Alternates", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const fac of scene.facilities) {
    if (fac.kind !== 'PARKING') continue;
    const here = free.filter(v => v.parkingId === fac.id);
    const r = rectOf(fac);
    const left = fac.x - ((Math.min(COLS, here.length) - 1) * stepX) / 2;
    here.forEach((v, i) => {
      const x = left + (i % COLS) * stepX;
      const y = r.y + r.h + 8 * k + Math.floor(i / COLS) * stepY;
      // Служебная машина светлая, спецтехника своего цвета: статусные цвета легенды здесь заняты
      drawCar(ctx, x, y, w, h, v.kind ? GSE_COLOR : T.parkingText, T.bg);
      if (labels) haloText(ctx, v.callsign, x, y + h * 0.75, T.parkingText, T.bg, 2.5 * k);
    });
  }
  ctx.restore();
}
