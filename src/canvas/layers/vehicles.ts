/**
 * Машины автопарка: при наведении на автопарк рядом с ним видна каждая свободная машина с позывным.
 * Всё время их не рисуем: 38 значков закрывали карту. Весь транспорт смены — в панели «Смена».
 */
import { rectOf } from '../../services/mapScene';
import { buildVehicleRoster } from '../../services/vehicleRoster';
import { getVehiclePool } from '../../services/vehiclePool';
import { VDNKH_VEHICLES } from '../../constants/vdnkh';
import type { Courier } from '../../services/partsLogistics';
import { haloText } from '../primitives';
import type { AirfieldMode, Worker } from '../../types';
import type { Frame } from '../frame';

const COLS = 5;
const MAX_VISIBLE = 10;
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

export function drawVehicles(f: Frame, workers: Worker[], hoveredNodeId: string | null, couriers: Courier[] = [], airfieldMode?: AirfieldMode) {
  const { ctx, T, scene, zs, mk, pctToLogical } = f;
  // Размер держит экранную величину: при приближении машины не растут вместе с картой
  const k = 1 / Math.max(0.5, zs);

  if (airfieldMode === 'VDNKH') {
    const w = 13 * k, h = 7 * k;
    ctx.save();
    ctx.font = `600 ${8 * k}px "Montserrat Alternates", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const ownDrivers = workers.filter(u => u.vehicle === 'APRON_VEHICLE' && !u.borrowedVehicleFrom);
    const poolBorrower = workers.find(u => u.vehicle === 'APRON_VEHICLE' && u.borrowedVehicleFrom === 'PARK_APRON');
    for (const v of VDNKH_VEHICLES) {
      const live = couriers.find(c => c.id === v.id);
      if (live) {
        const pos = pctToLogical(live.x, live.y);
        drawCar(ctx, pos.x, pos.y, w, h, GSE_COLOR, T.bg);
        haloText(ctx, v.callsign, pos.x, pos.y + h * 0.75 + 1.5 * mk, T.parkingText, T.bg, 2.5 * k);
        continue;
      }
      const holder = v.id === 'vehicle-03'
        ? poolBorrower
        : ownDrivers.find(u => (v.id === 'vehicle-02' ? u.id === 'w-b1-02' : u.id !== 'w-b1-02'));
      if (holder && (holder.status === 'IN_TRANSIT' || holder.status === 'RETURNING_TO_BASE' || holder.status === 'BOARDING_VEHICLE')) {
        // Едет вместе с инженером: машина уже рисуется на маркере сотрудника, подписываем позывной рядом
        const pos = pctToLogical(holder.x, holder.y);
        haloText(ctx, v.callsign, pos.x, pos.y + 11 * mk, T.parkingText, T.bg, 2.5 * k);
        continue;
      }
      const vx = holder ? holder.x : v.x;
      const vy = holder ? holder.y : v.y;
      const pos = pctToLogical(vx, vy);
      drawCar(ctx, pos.x, pos.y, w, h, GSE_COLOR, T.bg);
      haloText(ctx, v.callsign, pos.x, pos.y + h * 0.75 + 1.5 * mk, T.parkingText, T.bg, 2.5 * k);
    }
    ctx.restore();
    return;
  }

  const fac = hoveredNodeId ? scene.facilities.find(x => x.id === hoveredNodeId && x.kind === 'PARKING') : undefined;
  if (!fac) return;
  const free = buildVehicleRoster(getVehiclePool(), workers).filter(v => v.parkingId && !v.holderId);
  const w = 13 * k, h = 7 * k;
  const stepX = 36 * k, stepY = 20 * k;
  ctx.save();
  ctx.font = `600 ${8.5 * k}px "Montserrat Alternates", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const here = free.filter(v => v.parkingId === fac.id);
  const visible = here.slice(0, MAX_VISIBLE);
  const extra = here.length - visible.length;
  const r = rectOf(fac);
  const left = fac.x - ((Math.min(COLS, visible.length) - 1) * stepX) / 2;
  visible.forEach((v, i) => {
    const x = left + (i % COLS) * stepX;
    const y = r.y + r.h + 8 * k + Math.floor(i / COLS) * stepY;
    // Служебная машина светлая, спецтехника своего цвета: статусные цвета легенды здесь заняты
    drawCar(ctx, x, y, w, h, v.kind ? GSE_COLOR : T.parkingText, T.bg);
    haloText(ctx, v.callsign, x, y + h * 0.75, T.parkingText, T.bg, 2.5 * k);
  });
  if (extra > 0) {
    const rows = Math.ceil(visible.length / COLS);
    const y = r.y + r.h + 8 * k + rows * stepY;
    haloText(ctx, `+ ещё ${extra} ед. техники`, fac.x, y, T.parkingText, T.bg, 2.5 * k);
  }
  ctx.restore();
}
