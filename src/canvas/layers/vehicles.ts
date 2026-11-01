/** Машины автопарков поимённо: вблизи рядом с автопарком видно каждую свободную машину с позывным */
import { rectOf } from '../../services/mapScene';
import { buildVehicleRoster } from '../../services/vehicleRoster';
import { getVehiclePool } from '../../services/vehiclePool';
import type { Worker } from '../../types';
import type { Frame } from '../frame';

/** С какого приближения позывные читаются и не мешают общему виду */
const SHOW_FROM_ZOOM = 1.5;
const COLS = 4;

export function drawVehicles(f: Frame, workers: Worker[]) {
  const { ctx, T, C, scene, zs } = f;
  if (zs < SHOW_FROM_ZOOM) return;
  const roster = buildVehicleRoster(getVehiclePool(), workers).filter(v => v.parkingId && !v.holderId);
  // Размер держит экранную величину: при приближении плашки не растут вместе с картой
  const k = 1 / zs;
  const w = 42 * k, h = 15 * k, gap = 3 * k;
  ctx.save();
  ctx.font = `600 ${10 * k}px "Montserrat Alternates", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = k;
  for (const fac of scene.facilities) {
    if (fac.kind !== 'PARKING') continue;
    const here = roster.filter(v => v.parkingId === fac.id);
    const r = rectOf(fac);
    const left = fac.x - (Math.min(COLS, here.length) * (w + gap) - gap) / 2;
    here.forEach((v, i) => {
      const x = left + (i % COLS) * (w + gap);
      const y = r.y + r.h + 3 * k + Math.floor(i / COLS) * (h + gap);
      ctx.fillStyle = T.facilityBg;
      ctx.strokeStyle = v.kind ? C.awaiting : T.parking;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 3 * k);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = T.parkingText;
      ctx.fillText(v.callsign, x + w / 2, y + h / 2);
    });
  }
  ctx.restore();
}
