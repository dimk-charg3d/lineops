/** Сотрудники на карте: где рисовать (со сглаживанием) и как — по состоянию, транспорту и AOG */
import { OtoTask, Worker } from '../../types/index';
import { FIELD_H, FIELD_W } from '../../services/mapScene';
import { haloText } from '../primitives';
import { BaseCenters, ClusterIndexes, isParkedAway, workerClusterPos } from '../workerLayout';
import type { Frame } from '../frame';

export interface PlacedWorker { worker: Worker; pos: { x: number; y: number } }

/**
 * Положения маркеров на этот кадр: плавное движение к месту по раскладке, перетаскиваемый — под курсором.
 * Свободные на своей базе не рисуются по одному — их показывает счётчик базы.
 */
export function placeWorkers(o: {
  workers: Worker[];
  clusterIdx: ClusterIndexes;
  smooth: Map<string, { x: number; y: number }>;
  drag: { workerId: string; lx: number; ly: number } | null;
  trackedWorkerId?: string | null;
  baseCenters: BaseCenters;
  dtSec: number;
  pctToLogical: (pctX: number, pctY: number) => { x: number; y: number };
}): PlacedWorker[] {
  const { workers, clusterIdx, smooth, drag, trackedWorkerId, baseCenters, dtSec, pctToLogical } = o;
  // Постоянная времени ~70 мс: маркер следует за предсказанием без отставания и рывков
  const smoothK = 1 - Math.exp(-dtSec * 14);
  const alive = new Set<string>();
  const drawn: { worker: Worker; pos: { x: number; y: number } }[] = [];
  for (const worker of workers) {
    alive.add(worker.id);
    if (drag && drag.workerId === worker.id) {
      // Под курсором, без сглаживания; после броска маркер не «прилетает» издалека
      smooth.set(worker.id, { x: (drag.lx / FIELD_W) * 100, y: (drag.ly / FIELD_H) * 100 });
      drawn.push({ worker, pos: { x: drag.lx, y: drag.ly } });
      continue;
    }
    if (worker.status === 'FREE_STATIONARY' && !worker.gps?.live && worker.id !== trackedWorkerId && !isParkedAway(worker, baseCenters)) {
      smooth.delete(worker.id);
      continue;
    }
    const target = workerClusterPos(worker, clusterIdx);
    const prev = smooth.get(worker.id);

    // Для живого GPS-маркера: порог нечувствительности отсекает дрожание приёмника на месте (пульсация сохраняется)
    if (worker.gps?.live && prev) {
      const d = Math.hypot(target.x - prev.x, target.y - prev.y);
      if (d < 0.08) {
        drawn.push({ worker, pos: pctToLogical(prev.x, prev.y) });
        continue;
      }
    }

    // Настоящий перенос (новая смена, сброс сценария) — без «полёта» через карту
    const renderPos = prev && Math.hypot(target.x - prev.x, target.y - prev.y) < 12
      ? { x: prev.x + (target.x - prev.x) * smoothK, y: prev.y + (target.y - prev.y) * smoothK }
      : target;
    smooth.set(worker.id, renderPos);
    drawn.push({ worker, pos: pctToLogical(renderPos.x, renderPos.y) });
  }
  for (const id of smooth.keys()) if (!alive.has(id)) smooth.delete(id);
  return drawn;
}

export function drawWorker(f: Frame, worker: Worker, pos: { x: number; y: number }, tasks: OtoTask[], workers: Worker[]) {
  const { ctx, T, C, mk, now } = f;
  const isAog = worker.isEmergency || tasks.some(t => t.priority === 'AOG' && (t.status === 'DISPATCHED' || t.status === 'WORKING') && t.crew.some(m => m.workerId === worker.id));
  let color = C.free;
  if (worker.status === 'IN_TRANSIT' || worker.status === 'BOARDING_VEHICLE') color = C.transit;
  if (worker.status === 'RETURNING_TO_BASE') color = C.returning;
  if (worker.status === 'WORKING_ON_SITE') color = C.working;
  if (isAog && worker.status !== 'RETURNING_TO_BASE') color = C.aog;
  if (worker.awaitingAck) color = C.awaiting;
  const isBusy = worker.status === 'IN_TRANSIT' || worker.status === 'BOARDING_VEHICLE' || worker.status === 'WORKING_ON_SITE';

  ctx.save();
  if (worker.offShift) ctx.globalAlpha = 0.35;   // не на смене: виден, но не в работе
  ctx.translate(pos.x, pos.y);
  ctx.scale(mk, mk);

  // AOG: пульсирующее кольцо; подпись — только в пути (стоянка и так красная)
  if (isAog && (worker.status === 'IN_TRANSIT' || worker.status === 'WORKING_ON_SITE')) {
    const pr = 13 + Math.sin(now / 90) * 2.5;
    ctx.strokeStyle = C.aog;
    ctx.lineWidth = 2;
    ctx.shadowColor = C.aog;
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.arc(0, 0, pr, 0, Math.PI * 2);
    ctx.stroke();
    ctx.shadowBlur = 0;
    if (worker.status === 'IN_TRANSIT' && !worker.awaitingAck) {
      ctx.font = '800 9px "Montserrat Alternates", sans-serif';
      ctx.textAlign = 'center';
      haloText(ctx, 'AOG', 0, -pr - 5, C.aog, T.halo);
    }
  }

  const inVehicle = worker.vehicle === 'APRON_VEHICLE' && (worker.status === 'IN_TRANSIT' || worker.status === 'RETURNING_TO_BASE' || worker.status === 'BOARDING_VEHICLE');
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (inVehicle) {
    // Спецмашина: корпус, лобовое стекло, маячок; внутри — категория или число пассажиров
    const crewCount = worker.currentTaskId
      ? workers.filter(w => w.currentTaskId === worker.currentTaskId && w.vehicle === 'APRON_VEHICLE' && (w.status === 'IN_TRANSIT' || w.status === 'BOARDING_VEHICLE')).length
      : 1;
    if (typeof window !== 'undefined' && (window as any).__lineops_turbo && (worker.status === 'IN_TRANSIT' || worker.status === 'RETURNING_TO_BASE')) {
      const flame = 14 + Math.sin(now / 35) * 5;
      ctx.fillStyle = '#00F0FF';
      ctx.shadowColor = '#00F0FF';
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.moveTo(-14, -3.5);
      ctx.lineTo(-14 - flame, 0);
      ctx.lineTo(-14, 3.5);
      ctx.closePath();
      ctx.fill();
      ctx.shadowBlur = 0;
    }
    ctx.shadowColor = color;
    ctx.shadowBlur = isBusy ? 10 : 0;
    ctx.fillStyle = T.facilityBg;
    ctx.strokeStyle = color;
    ctx.lineWidth = isAog ? 2.2 : 1.6;
    ctx.beginPath();
    ctx.roundRect(-14, -7.5, 28, 15, 4);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = `${color}55`;
    ctx.beginPath();
    ctx.roundRect(6, -5.5, 5, 11, 1.5);
    ctx.fill();
    const beacon = Math.sin(now / 80) * 0.5 + 0.5;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(-9, -4.5, 1.6 + beacon * 1.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '800 9px "Montserrat Alternates", sans-serif';
    ctx.fillText(crewCount > 1 ? `×${crewCount}` : worker.categoryCode, -1.5, 0.5);
    if (worker.awaitingAck) {
      ctx.font = '600 9px "Montserrat Alternates", sans-serif';
      haloText(ctx, 'ждёт ответа', 0, -15, color, T.halo);
    } else if (worker.status === 'BOARDING_VEHICLE') {
      ctx.font = '600 9px "Montserrat Alternates", sans-serif';
      haloText(ctx, `посадка ${Math.ceil(worker.boardingSecRemaining || 30)} с`, 0, -15, color, T.halo);
    }
  } else {
    // Пеший сотрудник: кольцо цвета состояния, внутри категория
    const R = isBusy ? 10 : 7.5;
    if (isBusy) {
      if (typeof window !== 'undefined' && (window as any).__lineops_turbo && (worker.status === 'IN_TRANSIT' || worker.status === 'RETURNING_TO_BASE')) {
      const flame = 14 + Math.sin(now / 35) * 5;
      ctx.fillStyle = '#00F0FF';
      ctx.shadowColor = '#00F0FF';
      ctx.shadowBlur = 14;
      ctx.beginPath();
      ctx.moveTo(-14, -3.5);
      ctx.lineTo(-14 - flame, 0);
      ctx.lineTo(-14, 3.5);
      ctx.closePath();
      ctx.fill();
      ctx.shadowBlur = 0;
    }
    ctx.shadowColor = color;
      ctx.shadowBlur = 8;
    }
    ctx.fillStyle = color;
    ctx.strokeStyle = T.halo;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, R, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = T.facilityBg;
    ctx.beginPath();
    ctx.arc(0, 0, R - 2.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.font = `700 ${isBusy ? 9 : 8}px "Montserrat Alternates", sans-serif`;
    ctx.fillText(worker.categoryCode, 0, 0.5);
    if (worker.awaitingAck) {
      ctx.font = '600 9px "Montserrat Alternates", sans-serif';
      haloText(ctx, 'ждёт ответа', 0, -R - 7, color, T.halo);
    }
  }

  // Живая геопозиция GPS: пульсирующий радарный нимб вокруг точки
  if (worker.gps?.live) {
    const rBase = inVehicle ? 14 : (isBusy ? 10 : 7.5);
    const pulse = (Math.sin(now / 150) + 1) * 0.5;
    const rGps = rBase + 3.5 + pulse * 3.5;
    const gpsColor = worker.gps.relative ? 'rgba(245, 158, 11, 0.85)' : 'rgba(16, 185, 129, 0.9)';
    ctx.save();
    ctx.strokeStyle = gpsColor;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(0, 0, rGps, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    haloText(ctx, worker.gps.relative ? 'GPS (отн)' : 'GPS', 0, -rBase - 7, worker.gps.relative ? '#f59e0b' : '#10b981', T.halo);
  }

  ctx.restore();
}
