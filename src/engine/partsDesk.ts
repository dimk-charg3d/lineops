/**
 * ============================================================================
 * ЛОГИСТИКА ЗИП
 * ----------------------------------------------------------------------------
 * Деталь к борту: инженер заходит на склад по пути или деталь везёт шаттл.
 * Планы строятся сразу после назначения бригады (services/partsLogistics),
 * пересматриваются, когда освобождается шаттл, а работы у борта начинаются,
 * только когда деталь на месте. С ядром смены говорит через PartsHost.
 * ============================================================================
 */
import { Worker, OtoTask, TaskPriority, TaskCrewMember, Stand, CrewNotification, PartPlan } from '../types/index';
import { calculateDriveVia, calculateWorkerViaPointEta, vertexCoord } from '../services/dijkstra';
import { pathSpeedFor } from '../core/dispatcher';
import { formatSimClock } from '../utils/time';
import { partNoteFor } from '../services/crewNotifications';
import { Courier, PART_PICKUP_MIN, SVO_PARTS_STORE_LABEL, partForTask, planPartLogistics, speedForPath } from '../services/partsLogistics';
import type { EngineEvent } from './types';

/** Что логистике видно из смены и что ей можно менять */
export interface PartsHost {
  readonly isCustomMode: boolean;
  tasks: OtoTask[];
  workers: Worker[];
  couriers: Courier[];
  notifications: CrewNotification[];
  readonly standById: Map<string, Stand>;
  readonly simClockSec: number;
  readonly simSpeed: number;
  readonly shiftStartHour: number;
  calculateEta(w: Worker, s: Stand): TaskCrewMember;
  emit(e: EngineEvent): void;
  toast(message: string, durationMs?: number): void;
  touch(): void;
}

export class PartsDesk {
  constructor(private readonly host: PartsHost) {}

  /** Деталь нужна только на Шереметьево (там размечены склады ЗИП) */
  withPart(task: OtoTask): OtoTask {
    if (this.host.isCustomMode || task.part !== undefined) return task;
    const part = partForTask(task);
    return part ? { ...task, part } : task;
  }

  /** Работы можно начинать: деталь не нужна, уже у борта или её несёт сам инженер бригады */
  partReady(task: OtoTask): boolean {
    const p = task.partPlan;
    if (task.part && !p) return false;
    if (!p || p.mode === 'NONE') return true;
    if (p.mode === 'COURIER') return p.delivered;
    // Деталь у борта, когда у борта тот, кто её несёт
    return task.crew.some(m => m.workerId === p.carrierWorkerId);
  }

  /**
   * Планы доставки детали для заявок, которым только что назначена бригада.
   * Вызывается сразу после назначения, до рассылки уведомлений: несущий
   * деталь получает уже маршрут через склад.
   */
  planLogistics() {
    // Ядро назначения может заменить сотрудника в уже назначенной бригаде (рядом
    // освободился более быстрый). Если выбыл тот, кто нёс деталь, план устарел:
    // без пересмотра работы начались бы без детали
    this.host.tasks = this.host.tasks.map(t =>
      t.status === 'DISPATCHED' && t.partPlan?.mode === 'VIA_STORE' && !t.crew.some(m => m.workerId === t.partPlan!.carrierWorkerId)
        ? { ...t, partPlan: undefined }
        : t);
    const pending = this.host.tasks.filter(t => t.status === 'DISPATCHED' && t.part && !t.partPlan);
    if (pending.length === 0) return;
    const workerById = new Map(this.host.workers.map(w => [w.id, w]));
    const inputs = pending.flatMap(task => {
      const stand = this.host.standById.get(task.standId);
      if (!stand) return [];
      return [{ task, stand, crewWorkers: task.crew.map(m => workerById.get(m.workerId)).filter((w): w is Worker => !!w) }];
    });
    const choices = planPartLogistics(inputs, this.host.couriers, this.host.simClockSec);

    for (const ch of choices) {
      const plan = ch.plan;
      this.host.tasks = this.host.tasks.map(t => {
        if (t.id !== ch.taskId) return t;
        const crew = ch.carrierMember ? t.crew.map(m => (m.workerId === ch.carrierMember!.workerId ? ch.carrierMember! : m)) : t.crew;
        return { ...t, partPlan: plan, crew, maxEtaMinutes: Math.max(...crew.map(m => m.etaMinutes)) };
      });
      if (plan.mode === 'VIA_STORE' && ch.carrierMember) {
        const m = ch.carrierMember;
        this.host.workers = this.host.workers.map(w => w.id === m.workerId
          ? { ...w, pathWaypoints: m.waypoints, currentSegmentIndex: 0, pathSpeedPctPerSimSec: pathSpeedFor(m) }
          : w);
      }
      if (plan.mode === 'COURIER' && ch.courierRoute) {
        const r = ch.courierRoute;
        this.host.couriers = this.host.couriers.map(c => c.id === plan.courierId
          ? { ...c, status: 'DELIVERING', taskId: ch.taskId, pathWaypoints: r.waypoints, currentSegmentIndex: 0,
              speedPctPerSimSec: speedForPath(r.waypoints, r.driveMinutes), loadSecRemaining: PART_PICKUP_MIN * 60 }
          : c);
      }
      this.host.emit({ type: 'logistics', simSec: this.host.simClockSec, taskId: ch.taskId, plan });
    }
    this.host.touch();
  }

  /**
   * Освободился шаттл: пересмотреть заявки, где деталь несёт инженер через
   * склад. Если инженер ещё не дошёл до склада, а шаттл теперь привезёт деталь
   * раньше (минимум на 0.5 мин), инженер идёт к борту напрямую, а деталь
   * везёт шаттл. Заявки рассматриваются по приоритету (AOG первыми).
   */
  reconsiderViaPlans() {
    let free = this.host.couriers.filter(c => c.status === 'IDLE' || c.status === 'RETURNING');
    if (free.length === 0) return;
    const rank: Record<TaskPriority, number> = { AOG: 0, URGENT: 1, ROUTINE: 2 };
    const candidates = this.host.tasks
      .filter(t => t.status === 'DISPATCHED' && t.partPlan?.mode === 'VIA_STORE' && !t.partPlan.delivered)
      .sort((a, b) => rank[a.priority] - rank[b.priority]);

    for (const t of candidates) {
      if (free.length === 0) break;
      const plan = t.partPlan!;
      const carrier = this.host.workers.find(w => w.id === plan.carrierWorkerId);
      const stand = this.host.standById.get(t.standId);
      const storeC = plan.storeId ? vertexCoord(plan.storeId) : null;
      if (!carrier || !stand || !storeC || !carrier.pathWaypoints) continue;
      // Инженер уже на складе или прошёл его — пересматривать поздно
      const storeIdx = carrier.pathWaypoints.findIndex(p => Math.hypot(p.x - storeC.x, p.y - storeC.y) < 0.01);
      if (storeIdx < 0 || (carrier.currentSegmentIndex ?? 0) >= storeIdx) continue;

      const elapsedMin = (this.host.simClockSec - plan.plannedAtSimSec) / 60;
      const othersMax = Math.max(0, ...t.crew.filter(m => m.workerId !== carrier.id).map(m => m.etaMinutes - elapsedMin));
      const viaNow = calculateWorkerViaPointEta(carrier, plan.storeId!, stand, PART_PICKUP_MIN)?.etaMinutes ?? Infinity;
      const readyVia = Math.max(viaNow, othersMax);
      const direct = this.host.calculateEta(carrier, stand);
      if (!Number.isFinite(direct.etaMinutes) || direct.waypoints.length === 0) continue;

      let best: { c: Courier; partEta: number; ready: number; route: { waypoints: { x: number; y: number }[]; minutes: number } } | null = null;
      for (const c of free) {
        const route = calculateDriveVia({ x: c.x, y: c.y }, c.storeId, stand.id);
        if (!route) continue;
        const partEta = Math.round((route.minutes + PART_PICKUP_MIN) * 10) / 10;
        const ready = Math.max(direct.etaMinutes, othersMax, partEta);
        if (!best || ready < best.ready) best = { c, partEta, ready, route };
      }
      if (!best || best.ready + 0.5 >= readyVia) continue;

      const b = best;
      const storeLabel = SVO_PARTS_STORE_LABEL[b.c.storeId] ?? '';
      const ready = Math.round(b.ready * 10) / 10;
      const was = Math.round(readyVia * 10) / 10;
      const newPlan: PartPlan = {
        mode: 'COURIER', partName: plan.partName, storeId: b.c.storeId, storeLabel,
        courierId: b.c.id, courierLabel: b.c.label,
        partEtaMin: b.partEta, crewEtaMin: Math.round(Math.max(direct.etaMinutes, othersMax) * 10) / 10,
        readyEtaMin: ready, alternativeEtaMin: was, delivered: false, plannedAtSimSec: this.host.simClockSec, replanned: true,
        explanation: `Перепланировано в ${formatSimClock(this.host.simClockSec, this.host.shiftStartHour)}: освободился ${b.c.label}. «${plan.partName}» он привезёт со склада ЗИП ${storeLabel} через ${b.partEta} мин, ` +
          `${carrier.name} идёт к борту напрямую. Готовность ${ready} мин вместо ${was}.`
      };
      this.host.workers = this.host.workers.map(w => w.id === carrier.id
        ? { ...w, pathWaypoints: direct.waypoints, currentSegmentIndex: 0, pathSpeedPctPerSimSec: pathSpeedFor(direct) }
        : w);
      this.host.tasks = this.host.tasks.map(x => {
        if (x.id !== t.id) return x;
        const crew = x.crew.map(m => (m.workerId === carrier.id ? direct : m));
        const next = { ...x, crew, partPlan: newPlan, maxEtaMinutes: Math.max(...crew.map(m => m.etaMinutes)) };
        return next;
      });
      // Инженер получает новую инструкцию и новый маршрут прямо в своё уведомление
      const updatedTask = this.host.tasks.find(x => x.id === t.id)!;
      this.host.notifications = this.host.notifications.map(n =>
        n.taskId === t.id && (n.status === 'SENT' || n.status === 'ACCEPTED')
          ? { ...n, partNote: partNoteFor(updatedTask, n.workerId), ...(n.workerId === carrier.id ? { waypoints: direct.waypoints, etaMinutes: direct.etaMinutes, distanceMeters: direct.distanceMeters, vehicleLabel: direct.vehicleLabel } : {}) }
          : n);
      this.host.couriers = this.host.couriers.map(c => c.id === b.c.id
        ? { ...c, status: 'DELIVERING', taskId: t.id, pathWaypoints: b.route.waypoints, currentSegmentIndex: 0,
            speedPctPerSimSec: speedForPath(b.route.waypoints, b.route.minutes), loadSecRemaining: PART_PICKUP_MIN * 60 }
        : c);
      free = free.filter(c => c.id !== b.c.id);
      this.host.emit({ type: 'logistics', simSec: this.host.simClockSec, taskId: t.id, plan: newPlan });
      this.host.toast(`Стоянка ${t.standLabel.replace(/^Стоянка\s*/i, '')}: ${newPlan.explanation}`, 7000);
      this.host.touch();
    }
  }

  /** Шаттл возвращается на свой склад */
  private sendCourierHome(c: Courier): Courier {
    const store = this.host.couriers.find(x => x.id === c.id)?.storeId ?? c.storeId;
    const route = calculateDriveVia({ x: c.x, y: c.y }, null, store);
    if (!route || route.waypoints.length < 2) return { ...c, status: 'IDLE', taskId: undefined, pathWaypoints: undefined, currentSegmentIndex: undefined };
    return {
      ...c, status: 'RETURNING', taskId: undefined, pathWaypoints: route.waypoints, currentSegmentIndex: 0,
      speedPctPerSimSec: speedForPath(route.waypoints, route.minutes), loadSecRemaining: 0
    };
  }

  /** Заявка снята, отменена или пересобирается: её шаттл возвращается, план доставки сбрасывается */
  releaseCourierOf(taskId: string) {
    if (!this.host.couriers.some(c => c.taskId === taskId)) return;
    this.host.couriers = this.host.couriers.map(c => (c.taskId === taskId ? this.sendCourierHome(c) : c));
    this.reconsiderViaPlans();
  }

  /** Движение шаттлов ЗИП: погрузка, путь к борту, возврат на склад */
  moveCouriers(dtSec: number) {
    if (this.host.couriers.length === 0) return;
    const simDt = dtSec * this.host.simSpeed;
    const delivered: string[] = [];
    this.host.couriers = this.host.couriers.map(c => {
      if (c.status === 'IDLE' || !c.pathWaypoints) return c;
      if ((c.loadSecRemaining ?? 0) > 0) return { ...c, loadSecRemaining: Math.max(0, (c.loadSecRemaining ?? 0) - simDt) };
      let { x, y } = c;
      let idx = c.currentSegmentIndex ?? 0;
      let budget = (c.speedPctPerSimSec ?? 0.05) * simDt;
      const wp = c.pathWaypoints;
      while (budget > 0 && idx < wp.length - 1) {
        const target = wp[idx + 1];
        const d = Math.hypot(target.x - x, target.y - y);
        if (d <= budget) { x = target.x; y = target.y; idx++; budget -= d; }
        else { x += (target.x - x) * (budget / d); y += (target.y - y) * (budget / d); budget = 0; }
      }
      if (idx < wp.length - 1) return { ...c, x, y, currentSegmentIndex: idx };
      // Конец пути
      if (c.status === 'DELIVERING' && c.taskId) {
        delivered.push(c.taskId);
        return this.sendCourierHome({ ...c, x, y });
      }
      return { ...c, x, y, status: 'IDLE', pathWaypoints: undefined, currentSegmentIndex: undefined };
    });
    const becameFree = delivered.length > 0;
    if (delivered.length > 0) {
      this.host.tasks = this.host.tasks.map(t => (delivered.includes(t.id) && t.partPlan ? { ...t, partPlan: { ...t.partPlan, delivered: true } } : t));
      for (const id of delivered) {
        const t = this.host.tasks.find(x => x.id === id);
        if (t?.partPlan) this.host.toast(`Деталь «${t.partPlan.partName}» доставлена к борту на стоянку ${t.standLabel.replace(/^Стоянка\s*/i, '')}.`);
      }
    }
    if (becameFree) this.reconsiderViaPlans();
  }
}
