/**
 * Движение между сообщениями сервера. На неровной связи (VPN) сообщения приходят с разрывами до 2 с,
 * а на ×20 машина за это время уходит далеко: без расчёта маркер стоит, потом догоняет рывком.
 * Здесь маркер идёт дальше по своему маршруту с той же скоростью, что и в ядре.
 */
import { stepCourier, type Courier } from '../services/partsLogistics';
import type { Worker } from '../types';
import { followPath, vehicleKinematicFactor } from '../engine/motion';
import { getWeatherSpeeds } from '../services/dijkstra';
import { walkFactorOf } from '../services/regulation';

/** Дольше этого связи нет: маркер останавливается, а не уезжает по догадке */
const MAX_AHEAD_REAL_SEC = 3;
/** Часть хода часов в секунду, на которую оценка может отползти назад: иначе один ранний замер держал бы её вечно */
const DRIFT_PER_SEC = 0.02;

/**
 * Сколько времени смены прошло после последнего сообщения. Считается по часам смены, а не по моменту
 * прихода: опоздавшее сообщение просто дальше от оценки, и маркер не откатывается назад.
 */
export class SimClockTracker {
  private lastSim: number | null = null;
  private lastRate = 0;
  private lastAt = 0;
  private offset = 0;

  ahead(sim: number, rate: number, nowMs: number): number {
    const t = nowMs / 1000;
    if (sim !== this.lastSim || rate !== this.lastRate) {
      const offset = sim - rate * t;
      const reset = this.lastSim === null || rate !== this.lastRate || sim < this.lastSim;
      this.offset = reset ? offset : Math.max(offset, this.offset - rate * DRIFT_PER_SEC * (t - this.lastAt));
      this.lastSim = sim;
      this.lastRate = rate;
      this.lastAt = t;
    }
    const maxAhead = Math.min(rate * MAX_AHEAD_REAL_SEC, rate > 5 ? 12 : 60);
    return Math.max(0, Math.min(maxAhead, this.offset + rate * t - sim));
  }
}

/** Скорость на маршруте, %/с времени смены: те же правила, что в ядре (ShiftEngine, ход сотрудников) */
function speedOf(w: Worker, ws: ReturnType<typeof getWeatherSpeeds>): number {
  const wp = w.pathWaypoints!;
  const idx = w.currentSegmentIndex || 0;
  const isCar = w.vehicle === 'APRON_VEHICLE';
  const isWalkingToParking = w.vehicle === 'WALK' && !!w.borrowedVehicleFrom;
  const base = ((isCar ? ws.vehicleKmH : ws.pedestrianKmH * walkFactorOf(w)) / 3.6 / 4000) * 100;
  if (w.status === 'FREE_PATROLLING') return base;
  let accel = 1;
  if (isCar) {
    accel = vehicleKinematicFactor(w.x, w.y, wp, idx);
  }
  const speed = (!isWalkingToParking && w.pathSpeedPctPerSimSec != null) ? w.pathSpeedPctPerSimSec : base;
  return speed * accel;
}

const MOVING = new Set<Worker['status']>(['IN_TRANSIT', 'RETURNING_TO_BASE', 'FREE_PATROLLING']);

interface WorkerPredictionCacheEntry {
  source: Worker;
  predicted: Worker;
}
const workerCache = new Map<string, WorkerPredictionCacheEntry>();

/** Где сотрудники сейчас, через aheadSim секунд смены после сообщения. Кто стоит, тот остаётся тем же объектом */
export function predictWorkers(workers: Worker[], aheadSim: number): Worker[] {
  if (aheadSim <= 0 || !workers || workers.length === 0) return workers;

  // Быстрая проверка: если никто не движется, не создаем новый массив
  let hasMoving = false;
  for (let i = 0; i < workers.length; i++) {
    const w = workers[i];
    if (MOVING.has(w.status) && !w.awaitingAck && w.pathWaypoints && w.pathWaypoints.length >= 2) {
      hasMoving = true;
      break;
    }
  }
  if (!hasMoving) return workers;

  const ws = getWeatherSpeeds();
  const len = workers.length;
  const out: Worker[] = new Array(len);

  for (let i = 0; i < len; i++) {
    const w = workers[i];
    // Живой GPS-инженер не экстраполируется по маршруту (исключает вибрацию туда-сюда)
    if (w.gps?.live || !MOVING.has(w.status) || w.awaitingAck || !w.pathWaypoints || w.pathWaypoints.length < 2) {
      out[i] = w;
      continue;
    }
    const m = followPath(w.x, w.y, w.pathWaypoints, w.currentSegmentIndex || 0, speedOf(w, ws) * aheadSim);
    let entry = workerCache.get(w.id);
    if (!entry || entry.source !== w) {
      entry = {
        source: w,
        predicted: { ...w, x: m.x, y: m.y, currentSegmentIndex: m.idx }
      };
      workerCache.set(w.id, entry);
    } else {
      entry.predicted.x = m.x;
      entry.predicted.y = m.y;
      entry.predicted.currentSegmentIndex = m.idx;
    }
    out[i] = entry.predicted;
  }

  if (workerCache.size > len * 2) {
    const aliveIds = new Set(workers.map(w => w.id));
    for (const id of workerCache.keys()) {
      if (!aliveIds.has(id)) workerCache.delete(id);
    }
  }

  return out;
}

interface CourierPredictionCacheEntry {
  source: Courier;
  predicted: Courier;
}
const courierCache = new Map<string, CourierPredictionCacheEntry>();

/** То же для шаттлов ЗИП: то же правило шага, что в ядре, включая остановку на складе и погрузку */
export function predictCouriers(couriers: Courier[], aheadSim: number): Courier[] {
  if (aheadSim <= 0 || !couriers || couriers.length === 0) return couriers;

  let hasMoving = false;
  for (let i = 0; i < couriers.length; i++) {
    const c = couriers[i];
    if (c.status !== 'IDLE' && c.pathWaypoints && c.pathWaypoints.length > 0) {
      hasMoving = true;
      break;
    }
  }
  if (!hasMoving) return couriers;

  const len = couriers.length;
  const out: Courier[] = new Array(len);

  for (let i = 0; i < len; i++) {
    const c = couriers[i];
    if (c.status === 'IDLE' || !c.pathWaypoints || c.pathWaypoints.length === 0) {
      out[i] = c;
      continue;
    }
    const stepped = stepCourier(c, aheadSim);
    let entry = courierCache.get(c.id);
    if (!entry || entry.source !== c) {
      entry = { source: c, predicted: stepped };
      courierCache.set(c.id, entry);
    } else {
      entry.predicted.x = stepped.x;
      entry.predicted.y = stepped.y;
      entry.predicted.currentSegmentIndex = stepped.currentSegmentIndex;
      entry.predicted.loadSecRemaining = stepped.loadSecRemaining;
      entry.predicted.status = stepped.status;
    }
    out[i] = entry.predicted;
  }

  if (courierCache.size > len * 2) {
    const aliveIds = new Set(couriers.map(c => c.id));
    for (const id of courierCache.keys()) {
      if (!aliveIds.has(id)) courierCache.delete(id);
    }
  }

  return out;
}
