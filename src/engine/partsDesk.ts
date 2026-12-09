/**
 * ============================================================================
 * ЛОГИСТИКА ЗИП
 * ----------------------------------------------------------------------------
 * Деталь к борту: инженер заходит на склад по пути, деталь везёт шаттл, ждёт
 * свободный шаттл или поставку. Планы строятся сразу после назначения бригады
 * (services/partsLogistics), пересматриваются, когда освобождается шаттл или
 * склад сообщает о приходе детали, а работы у борта начинаются, только когда
 * деталь на месте. С ядром смены говорит через PartsHost.
 * ============================================================================
 */
import { Worker, OtoTask, TaskPriority, TaskCrewMember, Stand, CrewNotification, PartPlan } from '../types/index';
import { calculateDriveVia, calculateWorkerViaPointEta } from '../services/dijkstra';
import { pathSpeedFor } from '../core/dispatcher';
import { formatSimClock } from '../utils/time';
import { partNoteFor } from '../services/crewNotifications';
import {
  activePartsStores, Courier, PartsStock, partPickupMin, partsStoreLabel, partForTask, planPartLogistics,
  setStockQty, speedForPath, stepCourier, stockQty, storeIndexOnPath,
  incomingQty, partNorm, defaultPartQty, type PartsDelivery, toolForTask, toolReserveKey, reserveTaskId
} from '../services/partsLogistics';
import { TOOL_NAMES } from '../constants/faultCatalog';
import type { EngineEvent } from './types';
import { partAtStand } from '../core/workStage';
import { getRegulation } from '../services/regulation';

const RANK: Record<TaskPriority, number> = { AOG: 0, URGENT: 1, ROUTINE: 2 };
/** Фора в очереди на шаттл, мин ожидания: AOG обгоняет плановую, прождавшую меньше часа */
const QUEUE_HEADSTART_MIN: Record<TaskPriority, number> = { AOG: 60, URGENT: 30, ROUTINE: 0 };
const standName = (t: Pick<OtoTask, 'standLabel'>) => t.standLabel.replace(/^Стоянка\s*/i, '');
/**
 * Деталь к этому вызову ещё везут: бригада в пути, у борта на осмотре (решение MCC) или отпущена до прихода детали —
 * работы до конца без детали не пойдут, поэтому шаттл и поставка ей по-прежнему нужны.
 */
const waitsForPart = (t: OtoTask) => (t.status === 'DISPATCHED' || (t.status === 'WORKING' && !t.closure) || !!t.partHold) && !!t.partPlan && !t.partPlan.delivered;

/** Что логистике видно из смены и что ей можно менять */
export interface PartsHost {
  readonly isVdnkhMode: boolean;
  tasks: OtoTask[];
  workers: Worker[];
  couriers: Courier[];
  stock: PartsStock;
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

  /** Деталь нужна там, где размечены склады (на полигоне ВДНХ для демо детали отключены) */
  withPart(task: OtoTask): OtoTask {
    if (this.host.isVdnkhMode || activePartsStores().length === 0) {
      const { part, tool, partPlan, partHold, ...rest } = task;
      return rest as OtoTask;
    }
    let out = task;
    if (out.part === undefined) { const part = partForTask(out); if (part) out = { ...out, part }; }
    if (out.tool === undefined) { const tool = toolForTask(out); if (tool) out = { ...out, tool }; }
    return out;
  }

  /** Работы можно начинать: деталь не нужна, уже у борта или её несёт сам инженер бригады */
  partReady(task: OtoTask): boolean {
    if (this.host.isVdnkhMode || activePartsStores().length === 0) return true;
    return partAtStand(task);
  }

  /** Свободный остаток для планировщика: то, что уже зарезервировано в этом проходе, не считается */
  private available = (storeId: string, partName: string) => stockQty(this.host.stock, storeId, partName);

  /** Сверка резерва с открытыми заявками: у отменённой или пересобранной заявки деталь возвращается на склад */
  private syncStock() {
    const { reserved } = this.host.stock;
    let next: PartsStock['reserved'] | null = null;
    const byId = new Map(this.host.tasks.map(t => [t.id, t]));
    for (const [key, r] of Object.entries(reserved)) {
      const plan = byId.get(reserveTaskId(key))?.partPlan;
      if (plan?.storeId === r.storeId && plan.mode !== 'ORDER') continue;
      next ??= { ...reserved };
      delete next[key];
    }
    if (next) this.host.stock = { ...this.host.stock, reserved: next };
  }

  /** Есть ли на складе всё, что везёт план: деталь и комплект */
  private planAvailable(storeId: string, plan: Pick<PartPlan, 'partName' | 'toolName'>): boolean {
    return [...new Set([plan.partName, plan.toolName].filter((n): n is string => !!n))].every(n => this.available(storeId, n) > 0);
  }

  private reserve(taskId: string, plan: PartPlan) {
    if (!plan.storeId || plan.mode === 'ORDER' || plan.mode === 'NONE') return;
    const toolOnly = !!plan.toolName && plan.toolName === plan.partName;
    const reserved = { ...this.host.stock.reserved, [taskId]: { storeId: plan.storeId, partName: plan.partName, ...(toolOnly ? { tool: true } : {}) } };
    if (plan.toolName && !toolOnly) reserved[toolReserveKey(taskId)] = { storeId: plan.storeId, partName: plan.toolName, tool: true };
    this.host.stock = { ...this.host.stock, reserved };
  }

  /** Заявка закрыта: деталь списывается (выдача), комплект возвращается на склад. Вызывается ядром при завершении работ */
  completeTask(taskId: string) {
    const keys = [taskId, toolReserveKey(taskId)].filter(k => this.host.stock.reserved[k]);
    if (keys.length === 0) return;
    const reserved = { ...this.host.stock.reserved };
    let issued = this.host.stock.issued;
    for (const k of keys) {
      const r = reserved[k];
      delete reserved[k];
      // Комплект возвращается на склад: ждущую его заявку переведёт ближайший такт (unblockOrders).
      // Здесь заявки не трогаем — ядро после закрытия перезаписывает их список
      if (r.tool) continue;
      const store = issued[r.storeId] ?? {};
      issued = { ...issued, [r.storeId]: { ...store, [r.partName]: (store[r.partName] ?? 0) + 1 } };
    }
    this.host.stock = { ...this.host.stock, reserved, issued };
    this.restock();
  }

  /**
   * Пополнение складов: свободных позиций с учётом уже заказанного меньше нормы — склад заказывает
   * недостающее, оно приходит через срок поставки. Без этого склады за смену пустели, и каждая
   * следующая заявка с деталью ждала поставку
   */
  restock() {
    const stock = this.host.stock;
    const touched = new Map<string, Set<string>>();
    const add = (storeId: string, partName: string) => { if (!touched.has(storeId)) touched.set(storeId, new Set()); touched.get(storeId)!.add(partName); };
    for (const [storeId, parts] of Object.entries(stock.issued)) for (const p of Object.keys(parts)) add(storeId, p);
    for (const r of Object.values(stock.reserved)) if (!r.tool) add(r.storeId, r.partName);
    // Комплекты не расходуются: выданные вернутся, докупать их не нужно
    for (const [storeId, parts] of Object.entries(stock.overrides)) for (const p of Object.keys(parts)) if (!TOOL_NAMES.has(p)) add(storeId, p);
    const at = this.host.simClockSec + getRegulation().partOrderMin * 60;
    const orders: PartsDelivery[] = [];
    for (const store of activePartsStores()) {
      for (const partName of touched.get(store.id) ?? []) {
        const lack = partNorm(partName, store.id) - stockQty(stock, store.id, partName) - incomingQty(stock, store.id, partName);
        if (lack > 0) orders.push({ storeId: store.id, partName, qty: lack, atSimSec: at });
      }
    }
    if (orders.length > 0) this.host.stock = { ...stock, incoming: [...(stock.incoming ?? []), ...orders] };
  }

  /** Пополнение пришло на склад: остаток растёт, заявки, ждущие поставку, получают деталь со склада */
  private receiveDeliveries() {
    const due = (this.host.stock.incoming ?? []).filter(d => d.atSimSec <= this.host.simClockSec);
    if (due.length === 0) return;
    let stock: PartsStock = { ...this.host.stock, incoming: (this.host.stock.incoming ?? []).filter(d => d.atSimSec > this.host.simClockSec) };
    for (const d of due) {
      const base = stock.overrides[d.storeId]?.[d.partName] ?? defaultPartQty(d.partName, d.storeId);
      stock = { ...stock, overrides: { ...stock.overrides, [d.storeId]: { ...stock.overrides[d.storeId], [d.partName]: base + d.qty } } };
    }
    this.host.stock = stock;
    const names = [...new Set(due.map(d => `«${d.partName}»`))];
    this.host.toast(`Пополнение склада ЗИП: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` и ещё ${names.length - 3}` : ''}.`, 5000);
    this.reconsiderViaPlans();
    this.host.touch();
  }

  /**
   * Заявка закрыта без замены детали (отложена по MEL, дефект не подтвердился): резерв
   * возвращается на склад, шаттл с деталью — домой. Ядро зовёт вместо completeTask.
   */
  releaseTask(taskId: string) {
    const keys = [taskId, toolReserveKey(taskId)].filter(k => this.host.stock.reserved[k]);
    if (keys.length > 0) {
      const reserved = { ...this.host.stock.reserved };
      for (const k of keys) delete reserved[k];
      this.host.stock = { ...this.host.stock, reserved };
    }
    if (this.host.couriers.some(c => c.taskId === taskId)) {
      this.host.couriers = this.host.couriers.map(c => (c.taskId === taskId ? this.sendCourierHome(c) : c));
    }
    this.reconsiderViaPlans();
  }

  /** Склад сообщил остатки: ожидающие поставку заявки получают деталь */
  setStock(items: { storeId: string; partName: string; qty: number }[]) {
    let stock = this.host.stock;
    for (const i of items) stock = setStockQty(stock, i.storeId, i.partName, i.qty);
    this.host.stock = stock;
    this.restock();
    this.reconsiderViaPlans();
    this.host.touch();
  }

  /** Шаттл выезжает: сначала на склад выдачи, там погрузка, потом к борту */
  private dispatchCourier(c: Courier, taskId: string, storeId: string, route: { waypoints: { x: number; y: number }[]; minutes: number }, partName: string, standLabel: string): Courier {
    return {
      ...c, status: 'DELIVERING', taskId, pathWaypoints: route.waypoints, currentSegmentIndex: 0,
      speedPctPerSimSec: speedForPath(route.waypoints, route.minutes), loadSecRemaining: partPickupMin() * 60, loadTotalSec: partPickupMin() * 60,
      loadAtIndex: storeIndexOnPath(route.waypoints, storeId), cargo: { partName, standLabel }
    };
  }

  /**
   * Планы доставки детали для заявок, которым только что назначена бригада.
   * Вызывается сразу после назначения, до рассылки уведомлений: несущий
   * деталь получает уже маршрут через склад.
   */
  planLogistics() {
    if (this.host.isVdnkhMode || activePartsStores().length === 0) return;
    // Ядро назначения может заменить сотрудника в уже назначенной бригаде (рядом
    // освободился более быстрый). Если выбыл тот, кто нёс деталь, план устарел:
    // без пересмотра работы начались бы без детали
    this.host.tasks = this.host.tasks.map(t =>
      t.partPlan?.mode === 'VIA_STORE' && (t.status !== 'DISPATCHED' || !t.crew.some(m => m.workerId === t.partPlan?.carrierWorkerId))
        ? { ...t, partPlan: undefined }
        : t);
    this.syncStock();
    // Последняя деталь на складе может быть нужна нескольким: заявки выбирают проходами,
    // каждый проход видит остаток после предыдущего. AOG выбирают первыми
    let pending = this.host.tasks.filter(t => t.status === 'DISPATCHED' && (t.part || t.tool) && !t.partPlan).sort((a, b) => RANK[a.priority] - RANK[b.priority]);
    if (pending.length === 0) return;
    const workerById = new Map(this.host.workers.map(w => [w.id, w]));
    while (pending.length > 0) {
      const inputs = pending.flatMap(task => {
        const stand = this.host.standById.get(task.standId);
        if (!stand) return [];
        return [{ task, stand, crewWorkers: task.crew.map(m => workerById.get(m.workerId)).filter((w): w is Worker => !!w) }];
      });
      if (inputs.length === 0) break;
      const choices = planPartLogistics(inputs, this.host.couriers, this.host.simClockSec, activePartsStores(), 'global', this.available);
      const retry = new Set<string>();
      for (const ch of choices) {
        const plan = ch.plan;
        // Эту деталь в этом проходе уже забрала заявка важнее: пересчёт с новым остатком
        if (plan.storeId && plan.mode !== 'ORDER' && plan.mode !== 'NONE' && !this.planAvailable(plan.storeId, plan)) { retry.add(ch.taskId); continue; }
        this.commitPlan(ch.taskId, plan, ch.carrierMember, ch.courierRoute);
      }
      pending = this.host.tasks.filter(t => retry.has(t.id));
    }
    this.host.touch();
  }

  private commitPlan(taskId: string, plan: PartPlan, carrierMember?: TaskCrewMember, courierRoute?: { waypoints: { x: number; y: number }[]; driveMinutes: number }) {
    this.host.tasks = this.host.tasks.map(t => {
      if (t.id !== taskId) return t;
      const crew = carrierMember ? t.crew.map(m => (m.workerId === carrierMember.workerId ? carrierMember : m)) : t.crew;
      return { ...t, partPlan: plan, crew, maxEtaMinutes: Math.max(...crew.map(m => m.etaMinutes)) };
    });
    this.reserve(taskId, plan);
    if (plan.mode === 'VIA_STORE' && carrierMember) {
      const m = carrierMember;
      this.host.workers = this.host.workers.map(w => w.id === m.workerId
        ? { ...w, pathWaypoints: m.waypoints, currentSegmentIndex: 0, pathSpeedPctPerSimSec: pathSpeedFor(m) }
        : w);
    }
    if (plan.mode === 'COURIER' && courierRoute) {
      const task = this.host.tasks.find(t => t.id === taskId);
      this.host.couriers = this.host.couriers.map(c => c.id === plan.courierId
        ? this.dispatchCourier(c, taskId, plan.storeId!, { waypoints: courierRoute.waypoints, minutes: courierRoute.driveMinutes }, plan.partName, task ? standName(task) : '—')
        : c);
    }
    this.host.emit({ type: 'logistics', simSec: this.host.simClockSec, taskId, plan });
  }

  /**
   * Освободился шаттл или склад сообщил о приходе детали. Сначала заявки, которые
   * без этого стоят (ждут шаттл, ждут поставку), потом те, где инженер идёт через склад:
   * если он ещё не дошёл до склада, а шаттл привезёт деталь раньше (минимум на 0.5 мин),
   * инженер идёт к борту напрямую. Внутри групп — по приоритету (AOG первыми).
   */
  reconsiderViaPlans() {
    this.unblockOrders();
    let free = this.host.couriers.filter(c => c.status === 'IDLE' || c.status === 'RETURNING');
    if (free.length === 0) return;

    // Очередь на шаттл: приоритет даёт фору, но и ожидание растёт — плановая заявка не ждёт вечно за потоком срочных
    const now = this.host.simClockSec;
    const urgency = (t: OtoTask) => (now - t.partPlan!.plannedAtSimSec) / 60 + QUEUE_HEADSTART_MIN[t.priority];
    const queued = this.host.tasks
      .filter(t => waitsForPart(t) && t.partPlan?.mode === 'QUEUED')
      .sort((a, b) => urgency(b) - urgency(a));
    for (const t of queued) {
      if (free.length === 0) break;
      const plan = t.partPlan!;
      const stand = this.host.standById.get(t.standId);
      if (!stand || !plan.storeId) continue;
      let best: { c: Courier; route: { waypoints: { x: number; y: number }[]; minutes: number } } | null = null;
      for (const c of free) {
        const route = calculateDriveVia({ x: c.x, y: c.y }, plan.storeId, stand.id);
        if (route && (!best || route.minutes < best.route.minutes)) best = { c, route };
      }
      if (!best) continue;
      const b = best;
      const partEta = Math.round((b.route.minutes + partPickupMin()) * 10) / 10;
      const crewLeft = Math.max(0, plan.crewEtaMin - (this.host.simClockSec - plan.plannedAtSimSec) / 60);
      const ready = Math.round(Math.max(crewLeft, partEta) * 10) / 10;
      this.switchToCourier(t, b.c, plan.storeId, b.route, {
        mode: 'COURIER', partName: plan.partName, storeId: plan.storeId, storeLabel: plan.storeLabel,
        courierId: b.c.id, courierLabel: b.c.label, partEtaMin: partEta, crewEtaMin: Math.round(crewLeft * 10) / 10,
        readyEtaMin: ready, alternativeEtaMin: null, delivered: false, plannedAtSimSec: this.host.simClockSec, replanned: true,
        explanation: `«${plan.partName}» привезёт ${b.c.label} со склада ${plan.storeLabel} через ${partEta} мин.`
      });
      free = free.filter(c => c.id !== b.c.id);
    }

    const candidates = this.host.tasks
      .filter(t => t.status === 'DISPATCHED' && t.partPlan?.mode === 'VIA_STORE' && !t.partPlan.delivered)
      .sort((a, b) => RANK[a.priority] - RANK[b.priority]);

    for (const t of candidates) {
      if (free.length === 0) break;
      const plan = t.partPlan!;
      const carrier = this.host.workers.find(w => w.id === plan.carrierWorkerId);
      const stand = this.host.standById.get(t.standId);
      if (!carrier || !stand || !plan.storeId || !carrier.pathWaypoints) continue;
      // Инженер уже на складе или прошёл его — пересматривать поздно
      const storeIdx = storeIndexOnPath(carrier.pathWaypoints, plan.storeId);
      if (storeIdx <= 0 || (carrier.currentSegmentIndex ?? 0) >= storeIdx) continue;

      const elapsedMin = (this.host.simClockSec - plan.plannedAtSimSec) / 60;
      const othersMax = Math.max(0, ...t.crew.filter(m => m.workerId !== carrier.id).map(m => m.etaMinutes - elapsedMin));
      const viaNow = calculateWorkerViaPointEta(carrier, plan.storeId, stand, partPickupMin())?.etaMinutes ?? Infinity;
      const readyVia = Math.max(viaNow, othersMax);
      const direct = this.host.calculateEta(carrier, stand);
      if (!Number.isFinite(direct.etaMinutes) || direct.waypoints.length === 0) continue;

      let best: { c: Courier; partEta: number; ready: number; route: { waypoints: { x: number; y: number }[]; minutes: number } } | null = null;
      for (const c of free) {
        // Деталь уже зарезервирована на складе этого плана: шаттл едет туда
        const route = calculateDriveVia({ x: c.x, y: c.y }, plan.storeId, stand.id);
        if (!route) continue;
        const partEta = Math.round((route.minutes + partPickupMin()) * 10) / 10;
        const ready = Math.max(direct.etaMinutes, othersMax, partEta);
        if (!best || ready < best.ready) best = { c, partEta, ready, route };
      }
      if (!best || best.ready + 0.5 >= readyVia) continue;

      const b = best;
      const storeLabel = partsStoreLabel(plan.storeId);
      const ready = Math.round(b.ready * 10) / 10;
      const was = Math.round(readyVia * 10) / 10;
      const newPlan: PartPlan = {
        mode: 'COURIER', partName: plan.partName, storeId: plan.storeId, storeLabel,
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
        return { ...x, crew, maxEtaMinutes: Math.max(...crew.map(m => m.etaMinutes)) };
      });
      this.switchToCourier(t, b.c, plan.storeId, b.route, newPlan, { workerId: carrier.id, direct });
      free = free.filter(c => c.id !== b.c.id);
    }
  }

  /** План становится «везёт шаттл»: заявка, резерв, шаттл, уведомления бригады, журнал */
  private switchToCourier(t: OtoTask, c: Courier, storeId: string, route: { waypoints: { x: number; y: number }[]; minutes: number }, plan: PartPlan, carrier?: { workerId: string; direct: TaskCrewMember }) {
    this.host.tasks = this.host.tasks.map(x => (x.id === t.id ? { ...x, partPlan: plan } : x));
    this.reserve(t.id, plan);
    const updated = this.host.tasks.find(x => x.id === t.id)!;
    this.host.notifications = this.host.notifications.map(n =>
      n.taskId === t.id && (n.status === 'SENT' || n.status === 'ACCEPTED')
        ? { ...n, partNote: partNoteFor(updated, n.workerId), ...(carrier && n.workerId === carrier.workerId ? { waypoints: carrier.direct.waypoints, etaMinutes: carrier.direct.etaMinutes, distanceMeters: carrier.direct.distanceMeters, vehicleLabel: carrier.direct.vehicleLabel } : {}) }
        : n);
    this.host.couriers = this.host.couriers.map(x => (x.id === c.id ? this.dispatchCourier(x, t.id, storeId, route, plan.partName, standName(t)) : x));
    this.host.emit({ type: 'logistics', simSec: this.host.simClockSec, taskId: t.id, plan });
    this.host.toast(`Стоянка ${standName(t)}: ${plan.explanation}`, 7000);
    this.host.touch();
  }

  /** Заявки, ждущие поставку: деталь появилась на складе — в очередь на шаттл; вышел срок поставки — деталь у борта */
  private unblockOrders() {
    const orders = this.host.tasks.filter(t => waitsForPart(t) && t.partPlan?.mode === 'ORDER');
    for (const t of orders.sort((a, b) => RANK[a.priority] - RANK[b.priority])) {
      const plan = t.partPlan!;
      const store = activePartsStores().find(s => this.planAvailable(s.id, plan));
      if (store) {
        const next: PartPlan = {
          ...plan, mode: 'QUEUED', storeId: store.id, storeLabel: store.label, plannedAtSimSec: this.host.simClockSec, replanned: true,
          explanation: `«${plan.partName}» пришла на склад ${store.label}: её привезёт первый свободный шаттл.`
        };
        this.host.tasks = this.host.tasks.map(x => (x.id === t.id ? { ...x, partPlan: next } : x));
        this.reserve(t.id, next);
        this.host.emit({ type: 'logistics', simSec: this.host.simClockSec, taskId: t.id, plan: next });
        this.host.touch();
      } else if (this.host.simClockSec - plan.plannedAtSimSec >= plan.partEtaMin * 60) {
        this.markDelivered(t.id);
      }
    }
  }

  /**
   * Страховка: заявка ждёт шаттл дольше срока поставки сверх плана (шаттлы не справляются
   * или не могут проехать) — деталь доставляют вручную, диспетчер видит это сообщением.
   * Ни одна заявка не ждёт деталь бесконечно
   */
  private manualDeliveryFallback() {
    const limitSec = getRegulation().partOrderMin * 60;
    const now = this.host.simClockSec;
    for (const t of this.host.tasks) {
      if (!waitsForPart(t) || t.partPlan?.mode !== 'QUEUED') continue;
      const p = t.partPlan;
      if (now - p.plannedAtSimSec < p.partEtaMin * 60 + limitSec) continue;
      if (this.host.couriers.some(c => c.taskId === t.id)) continue;
      this.host.tasks = this.host.tasks.map(x => (x.id === t.id && x.partPlan
        ? { ...x, partPlan: { ...x.partPlan, explanation: `Шаттлы не довезли «${p.partName}» со склада ${p.storeLabel ?? ''} в срок: деталь доставлена вручную.` } }
        : x));
      this.host.toast(`Стоянка ${standName(t)}: шаттлы не справились — «${p.partName}» доставлена вручную со склада ${p.storeLabel ?? 'ЗИП'}.`, 7000);
      this.markDelivered(t.id);
    }
  }

  private markDelivered(taskId: string) {
    this.host.tasks = this.host.tasks.map(t => (t.id === taskId && t.partPlan ? { ...t, partPlan: { ...t.partPlan, delivered: true } } : t));
    const t = this.host.tasks.find(x => x.id === taskId);
    if (t?.partPlan) {
      this.host.emit({ type: 'logistics', simSec: this.host.simClockSec, taskId, plan: t.partPlan });
      const p = t.partPlan;
      const what = p.toolName && p.toolName !== p.partName ? `Деталь «${p.partName}» и комплект «${p.toolName}» доставлены` : p.toolName ? `Комплект «${p.toolName}» доставлен` : `Деталь «${p.partName}» доставлена`;
      this.host.toast(`${what} к борту на стоянку ${standName(t)}.`);
    }
    this.host.touch();
  }

  /** Шаттл возвращается на свой склад */
  private sendCourierHome(c: Courier): Courier {
    const store = this.host.couriers.find(x => x.id === c.id)?.storeId ?? c.storeId;
    const route = calculateDriveVia({ x: c.x, y: c.y }, null, store);
    const free = { taskId: undefined, cargo: undefined, loadAtIndex: undefined, loadSecRemaining: 0 };
    if (!route || route.waypoints.length < 2) return { ...c, ...free, status: 'IDLE', pathWaypoints: undefined, currentSegmentIndex: undefined };
    return { ...c, ...free, status: 'RETURNING', pathWaypoints: route.waypoints, currentSegmentIndex: 0, speedPctPerSimSec: speedForPath(route.waypoints, route.minutes) };
  }

  /** Закрытие изменило дороги: шаттлы в пути едут в обход; если к борту проезда нет, едут как ехали и вызов решит диспетчер */
  rerouteCouriers() {
    this.host.couriers = this.host.couriers.map(c => {
      if (c.status === 'IDLE' || !c.pathWaypoints) return c;
      if (c.status === 'RETURNING') return this.sendCourierHome(c);
      const task = this.host.tasks.find(t => t.id === c.taskId);
      if (!task) return c;
      const idx = c.currentSegmentIndex ?? 0;
      // Пока не доехал до склада и не погрузился, маршрут идёт через склад
      const toStore = (c.loadAtIndex ?? 0) > idx;
      const route = calculateDriveVia({ x: c.x, y: c.y }, toStore ? c.storeId : null, task.standId);
      if (!route || route.waypoints.length < 2) return c;
      return {
        ...c, pathWaypoints: route.waypoints, currentSegmentIndex: 0,
        speedPctPerSimSec: speedForPath(route.waypoints, route.minutes),
        loadAtIndex: toStore ? storeIndexOnPath(route.waypoints, c.storeId) : 0
      };
    });
  }

  /** Заявка снята, отменена или пересобирается: деталь возвращается на склад, шаттл едет обратно */
  releaseCourierOf(taskId: string) {
    this.syncStock();
    if (!this.host.couriers.some(c => c.taskId === taskId)) return;
    this.host.couriers = this.host.couriers.map(c => (c.taskId === taskId ? this.sendCourierHome(c) : c));
    this.reconsiderViaPlans();
  }

  /** Движение шаттлов ЗИП: дорога до склада, погрузка, путь к борту, возврат */
  moveCouriers(dtSec: number) {
    if (this.host.stock.incoming?.length) this.receiveDeliveries();
    const hasOrders = this.host.tasks.some(t => t.partPlan?.mode === 'ORDER' && !t.partPlan.delivered);
    if (hasOrders) this.unblockOrders();
    // Заявка ждёт шаттл, а шаттл свободен: раньше его будил только конец чужого рейса,
    // и при всех свободных шаттлах заявка, перешедшая из заказа в очередь, ждала вечно
    const waitingShuttle = this.host.tasks.some(t => waitsForPart(t) && t.partPlan?.mode === 'QUEUED');
    if (waitingShuttle && this.host.couriers.some(c => c.status === 'IDLE' || c.status === 'RETURNING')) this.reconsiderViaPlans();
    this.manualDeliveryFallback();
    if (this.host.couriers.length === 0) return;
    const simDt = dtSec * this.host.simSpeed;
    const delivered: string[] = [];
    let touched = false;
    this.host.couriers = this.host.couriers.map(c => {
      if (c.status === 'IDLE' || !c.pathWaypoints) return c;
      const next = stepCourier(c, simDt);
      if ((next.currentSegmentIndex ?? 0) < c.pathWaypoints.length - 1 || (next.loadSecRemaining ?? 0) > 0) return next;
      touched = true;
      if (next.status === 'DELIVERING' && next.taskId) {
        delivered.push(next.taskId);
        return this.sendCourierHome(next);
      }
      return { ...next, status: 'IDLE', pathWaypoints: undefined, currentSegmentIndex: undefined };
    });
    for (const id of delivered) this.markDelivered(id);
    if (touched) this.reconsiderViaPlans();
  }
}
