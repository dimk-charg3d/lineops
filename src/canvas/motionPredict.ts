/**
 * Движение между сообщениями сервера. На неровной связи (VPN) сообщения приходят с разрывами до 2 с,
 * а на ×20 машина за это время уходит далеко: без расчёта маркер стоит, потом догоняет рывком.
 * Здесь маркер идёт дальше по своему маршруту с той же скоростью, что и в ядре.
 */
import type { Courier } from '../services/partsLogistics';
import type { Worker } from '../types';
import { followPath } from '../engine/motion';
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
    return Math.max(0, Math.min(rate * MAX_AHEAD_REAL_SEC, this.offset + rate * t - sim));
  }
}

/** Скорость на маршруте, %/с времени смены: те же правила, что в ядре (ShiftEngine, ход сотрудников) */
function speedOf(w: Worker): number {
  const wp = w.pathWaypoints!;
  const idx = w.currentSegmentIndex || 0;
  const ws = getWeatherSpeeds();
  const isCar = w.vehicle === 'APRON_VEHICLE';
  const base = ((isCar ? ws.vehicleKmH : ws.pedestrianKmH * walkFactorOf(w)) / 3.6 / 4000) * 100;
  if (w.status === 'FREE_PATROLLING') return base;
  let accel = 1;
  if (isCar) {
    const next = wp[idx + 1];
    const dist = next ? Math.hypot(next.x - w.x, next.y - w.y) : 0;
    if (idx === 0 && dist > 2) accel = 0.65;
    else if (idx >= wp.length - 2 && dist < 3.5) accel = 0.55;
  }
  return (w.pathSpeedPctPerSimSec ?? base) * accel;
}

const MOVING = new Set<Worker['status']>(['IN_TRANSIT', 'RETURNING_TO_BASE', 'FREE_PATROLLING']);

/** Где сотрудники сейчас, через aheadSim секунд смены после сообщения. Кто стоит, тот остаётся тем же объектом */
export function predictWorkers(workers: Worker[], aheadSim: number): Worker[] {
  if (aheadSim <= 0) return workers;
  return workers.map(w => {
    if (!MOVING.has(w.status) || w.awaitingAck || !w.pathWaypoints || w.pathWaypoints.length < 2) return w;
    const m = followPath(w.x, w.y, w.pathWaypoints, w.currentSegmentIndex || 0, speedOf(w) * aheadSim);
    return { ...w, x: m.x, y: m.y, currentSegmentIndex: m.idx };
  });
}

/** То же для шаттлов ЗИП; на погрузке шаттл стоит, а часть времени смены могла уйти на её конец — это мелочь на один такт */
export function predictCouriers(couriers: Courier[], aheadSim: number): Courier[] {
  if (aheadSim <= 0) return couriers;
  return couriers.map(c => {
    if (c.status === 'IDLE' || !c.pathWaypoints || (c.loadSecRemaining ?? 0) > 0) return c;
    const m = followPath(c.x, c.y, c.pathWaypoints, c.currentSegmentIndex ?? 0, (c.speedPctPerSimSec ?? 0.05) * aheadSim);
    return { ...c, x: m.x, y: m.y, currentSegmentIndex: m.idx };
  });
}
