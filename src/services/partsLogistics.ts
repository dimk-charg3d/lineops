/**
 * ============================================================================
 * ЛОГИСТИКА ДЕТАЛИ К БОРТУ (PARTS LOGISTICS)
 * ----------------------------------------------------------------------------
 * Многие отказы на перроне — это замена блока (LRU): без детали со склада ЗИП
 * работы не начать. Обычное решение — «инженер заходит на склад по пути».
 * Оно не всегда лучшее: если склад в стороне, бригада теряет минуты.
 *
 * Ядро рассматривает два варианта для каждой такой заявки:
 *   VIA_STORE — один из бригады (тот, для кого это быстрее всего) заходит на
 *               склад, получает деталь и идёт к борту;
 *   COURIER   — бригада идёт к борту напрямую, а шаттл ЗИП едет на склад,
 *               грузит деталь и везёт её к стоянке;
 *   QUEUED    — шаттлы заняты, а заход на склад сорвал бы норматив прибытия:
 *               бригада идёт напрямую, деталь повезёт первый освободившийся шаттл;
 *   ORDER     — детали нет ни на одном складе: бригада идёт к борту, работы ждут поставку.
 * Готовность к работам = позднейшее из «бригада у борта» и «деталь у борта».
 *
 * Норматив 15 минут — про прибытие специалиста, а не про деталь. Поэтому вариант,
 * при котором инженер из-за склада опаздывает к борту, а без склада успел бы,
 * выбирается только когда другого нет.
 *
 * Шаттлов мало, и несколько заявок могут претендовать на один. Поэтому
 * шаттлы распределяются по всем ожидающим заявкам сразу венгерским
 * алгоритмом (сумма готовностей минимальна), а «инженер через склад»
 * остаётся запасным вариантом каждой заявки.
 *
 * Склады ЗИП в модели — при ангарных комплексах (АК-СЗ и АК-СВ), начальные остатки
 * условные: реальное размещение складов и номенклатура не опубликованы, это допущение.
 * Настоящие остатки приходят из складской системы: PUT /api/v1/parts/stock.
 * ============================================================================
 */

import type { OtoTask, PartPlan, Stand, TaskCrewMember, TaskPart, Worker } from '../types/index';
import { DEFECT_TYPES } from '../constants/index';
import { TOOL_KITS } from '../constants/faultCatalog';
import { calculateDriveVia, calculateWorkerViaPointEta, vertexCoord } from './dijkstra';
import { hungarianMinCost } from './hungarian';
import { getRegulation } from './regulation';

/** Получение детали на складе: выдача, оформление, погрузка, мин (по умолчанию; действующее — в регламенте) */
export const PART_PICKUP_MIN = 30 / 60;
export const partPickupMin = (): number => getRegulation().partPickupMin;

export interface PartsStore { id: string; label: string }

/** Склады ЗИП (условно — при ангарах «Аэрофлот Техникс») */
export const SVO_PARTS_STORES: PartsStore[] = [
  { id: 'AK_4', label: 'АК-СЗ' },
  { id: 'AK_1', label: 'АК-СВ' }
];

export const SVO_PARTS_STORE_LABEL: Record<string, string> = Object.fromEntries(SVO_PARTS_STORES.map(s => [s.id, s.label]));

/**
 * Склады действующего аэродрома: Шереметьево или своя схема. Как и граф дорог, это окружение
 * активной смены; на сервере ядро включает своё при каждом обращении.
 */
let currentStores: PartsStore[] = SVO_PARTS_STORES;
export const activePartsStores = (): PartsStore[] => currentStores;
export function setActivePartsStores(stores: PartsStore[]): void { currentStores = stores; }
export const partsStoreLabel = (id: string): string => currentStores.find(s => s.id === id)?.label ?? '';
/** Склады своей схемы */
export const storesOfLayout = (elements: { id: string; kind: string; label: string }[]): PartsStore[] =>
  elements.filter(e => e.kind === 'STORE').map(e => ({ id: e.id, label: e.label }));

/**
 * Какие отказы в модели требуют замены блока. Это допущение для демонстрации:
 * в реальности потребность в детали определяет инженер по диагностике.
 */
export const PART_BY_DEFECT: Record<string, string> = {
  ATA24: 'блок управления генератором (GCU)',
  ATA32: 'колесо в сборе с тормозом',
  ATA34: 'блок инерциальной навигации (ADIRU)'
};

/** Комплект оснастки по группе отказа — для вызовов без позиции каталога (сценарии, поток) */
export const TOOL_BY_DEFECT: Record<string, string> = {
  ATA32: TOOL_KITS.WHEEL,
  ATA34: TOOL_KITS.PDL
};

/** Комплект для заявки по её неисправности; undefined — не нужен */
export function toolForTask(task: Pick<OtoTask, 'defectLabel' | 'categoryLabel'>): TaskPart | undefined {
  const defect = DEFECT_TYPES.find(d =>
    (task.defectLabel && task.defectLabel.includes(d.name)) || (task.categoryLabel && task.categoryLabel.includes(d.name)));
  const name = defect ? TOOL_BY_DEFECT[defect.id] : undefined;
  return name ? { name } : undefined;
}

/** Что заявке нужно со склада: деталь и (или) комплект — названия позиций */
export const itemsOf = (task: Pick<OtoTask, 'part' | 'tool'>): string[] =>
  [task.part?.name, task.tool?.name].filter((n): n is string => !!n);

/** Позиция-ключ плана: деталь, а если нужна только оснастка — комплект */
export const planKeyOf = (task: Pick<OtoTask, 'part' | 'tool'>): string => task.part?.name || task.tool?.name || 'деталь';

/** Груз для текста в кавычках «…»: «блок ADIRU» и комплект «загрузчик ПО» — внутренние кавычки уже расставлены */
export function itemsLabel(task: Pick<OtoTask, 'part' | 'tool'>): string {
  const p = task.part?.name, t = task.tool?.name;
  return p && t ? `${p}» и комплект «${t}` : p || t || 'деталь';
}

/** Ключ резерва комплекта: у заявки резерв детали и резерв комплекта — отдельно */
export const toolReserveKey = (taskId: string): string => `${taskId}#tool`;
export const reserveTaskId = (key: string): string => key.replace(/#tool$/, '');

/** Деталь для заявки по её неисправности; undefined — деталь не нужна */
export function partForTask(task: Pick<OtoTask, 'defectLabel' | 'categoryLabel'>): TaskPart | undefined {
  const defect = DEFECT_TYPES.find(d =>
    (task.defectLabel && task.defectLabel.includes(d.name)) || (task.categoryLabel && task.categoryLabel.includes(d.name)));
  const name = defect ? PART_BY_DEFECT[defect.id] : undefined;
  return name ? { name } : undefined;
}

/** Шаттл ЗИП */
export interface Courier {
  id: string;
  label: string;
  storeId: string;
  x: number;
  y: number;
  status: 'IDLE' | 'DELIVERING' | 'RETURNING';
  taskId?: string;
  pathWaypoints?: { x: number; y: number }[];
  currentSegmentIndex?: number;
  /** Скорость движения по пути, % карты за сим-секунду */
  speedPctPerSimSec?: number;
  /** Сколько сим-секунд осталось на погрузку */
  loadSecRemaining?: number;
  /** Вся погрузка, сим-секунд: для кольца хода на карте */
  loadTotalSec?: number;
  /** Точка маршрута, где стоит склад выдачи: погрузка идёт там, а не там, где шаттла застал вызов */
  loadAtIndex?: number;
  /** Что и куда везёт: подпись на карте и в панели */
  cargo?: { partName: string; standLabel: string };
}

/** Что шаттл делает сейчас */
export type CourierPhase = 'IDLE' | 'TO_STORE' | 'LOADING' | 'TO_STAND' | 'RETURNING';

export function courierPhase(c: Pick<Courier, 'status' | 'loadSecRemaining' | 'loadAtIndex' | 'currentSegmentIndex'>): CourierPhase {
  if (c.status === 'IDLE' || c.status === 'RETURNING') return c.status;
  if ((c.loadSecRemaining ?? 0) <= 0) return 'TO_STAND';
  return (c.currentSegmentIndex ?? 0) < (c.loadAtIndex ?? 0) ? 'TO_STORE' : 'LOADING';
}

/**
 * Шаг шаттла: одно правило для ядра и для расчёта на карте между сообщениями сервера,
 * поэтому маркер не спорит с сервером. Пока не погружена деталь, дальше склада шаттл не едет.
 */
export function stepCourier(c: Courier, simDt: number): Courier {
  const wp = c.pathWaypoints;
  if (c.status === 'IDLE' || !wp || simDt <= 0) return c;
  let { x, y } = c;
  let idx = c.currentSegmentIndex ?? 0;
  let dt = simDt;
  let load = c.loadSecRemaining ?? 0;
  const speed = c.speedPctPerSimSec ?? 0.05;
  const walk = (limit: number) => {
    while (dt > 1e-9 && idx < limit) {
      const t = wp[idx + 1];
      const d = Math.hypot(t.x - x, t.y - y);
      const reach = speed * dt;
      if (d <= reach) { x = t.x; y = t.y; idx++; dt -= d / speed; }
      else { x += (t.x - x) * (reach / d); y += (t.y - y) * (reach / d); dt = 0; }
    }
  };
  if (load > 0) {
    walk(Math.min(c.loadAtIndex ?? 0, wp.length - 1));
    if (dt > 0) { const spent = Math.min(load, dt); load -= spent; dt -= spent; }
  }
  if (load <= 0) walk(wp.length - 1);
  return { ...c, x, y, currentSegmentIndex: idx, loadSecRemaining: load };
}

/** Короткое имя детали для подписи: аббревиатура из скобок или начало названия */
export function partShortName(name: string): string {
  const abbr = name.match(/\(([^)]{2,12})\)/)?.[1];
  if (abbr) return abbr;
  return name.length > 22 ? `${name.slice(0, 21).trimEnd()}…` : name;
}

// ---------------------------------------------------------------------------
// Наличие на складах
// ---------------------------------------------------------------------------

/**
 * Остатки смены. overrides — что сообщила складская система (начальный остаток позиции),
 * issued — сколько выдано за смену, reserved — детали открытых заявок: отмена заявки
 * возвращает деталь на склад, закрытие — списывает.
 */
export interface PartsStock {
  overrides: Record<string, Record<string, number>>;
  issued: Record<string, Record<string, number>>;
  /** Резерв заявок: ключ — номер заявки (деталь) или номер#tool (комплект); tool — вернётся на склад после работ */
  reserved: Record<string, { storeId: string; partName: string; tool?: boolean }>;
  /** Пополнение в пути: склад заказал, когда остаток упал ниже нормы; приходит через срок поставки */
  incoming?: PartsDelivery[];
}

export interface PartsDelivery {
  storeId: string;
  partName: string;
  qty: number;
  /** Когда придёт на склад, сим-секунды */
  atSimSec: number;
}

/**
 * Норма остатка позиции на складе: столько склад держит и, когда свободных меньше,
 * заказывает пополнение. Равна начальному остатку; на складе без этой позиции — 0.
 */
export const partNorm = (partName: string, storeId: string, stores: PartsStore[] = activePartsStores()): number =>
  defaultPartQty(partName, storeId, stores);

/** Сколько этой позиции уже едет на склад */
export const incomingQty = (stock: PartsStock | undefined, storeId: string, partName: string): number =>
  (stock?.incoming ?? []).reduce((n, d) => (d.storeId === storeId && d.partName === partName ? n + d.qty : n), 0);

export const emptyPartsStock = (): PartsStock => ({ overrides: {}, issued: {}, reserved: {} });

/** Условный начальный остаток: от названия, чтобы быть одинаковым в каждой смене; каждая позиция есть хотя бы на одном складе */
export function defaultPartQty(partName: string, storeId: string, stores: PartsStore[] = activePartsStores()): number {
  let h = 0;
  for (let i = 0; i < partName.length; i++) h = (Math.imul(h, 31) + partName.charCodeAt(i)) >>> 0;
  const main = stores[h % Math.max(1, stores.length)]?.id;
  return storeId === main ? 2 + (h >>> 4) % 3 : (h >>> 8) % 3;
}

/** Сколько деталей свободно на складе: остаток минус выданное и зарезервированное */
export function stockQty(stock: PartsStock | undefined, storeId: string, partName: string, stores: PartsStore[] = activePartsStores()): number {
  if (!stock) return defaultPartQty(partName, storeId, stores);
  const base = stock.overrides[storeId]?.[partName] ?? defaultPartQty(partName, storeId, stores);
  let held = stock.issued[storeId]?.[partName] ?? 0;
  for (const r of Object.values(stock.reserved)) if (r.storeId === storeId && r.partName === partName) held++;
  return Math.max(0, base - held);
}

/** Остатки детали по складам одной строкой: для карточки вызова и формы */
export function stockLine(stock: PartsStock | undefined, partName: string, stores: PartsStore[] = activePartsStores()): string {
  return stores.map(s => `${s.label}: ${stockQty(stock, s.id, partName, stores)}`).join(' · ');
}

/** Сообщить настоящий свободный остаток: выданное и зарезервированное уже учтены в нём */
export function setStockQty(stock: PartsStock, storeId: string, partName: string, qty: number): PartsStock {
  let held = stock.issued[storeId]?.[partName] ?? 0;
  for (const r of Object.values(stock.reserved)) if (r.storeId === storeId && r.partName === partName) held++;
  return { ...stock, overrides: { ...stock.overrides, [storeId]: { ...stock.overrides[storeId], [partName]: qty + held } } };
}

/** Шаттлы ЗИП по умолчанию: по одному на склад */
export const DEFAULT_COURIERS = 2;

/** Шаттлы распределяются по складам по очереди и стоят на складах */
export function spawnCouriers(count: number = DEFAULT_COURIERS, stores: PartsStore[] = activePartsStores()): Courier[] {
  const out: Courier[] = [];
  for (let i = 0; i < count && stores.length > 0; i++) {
    const s = stores[i % stores.length];
    const c = vertexCoord(s.id);
    if (c) out.push({ id: `ZIP-${i + 1}`, label: `шаттл ЗИП-${i + 1}`, storeId: s.id, x: c.x, y: c.y, status: 'IDLE' });
  }
  return out;
}

/** Что сейчас делает шаттл — для панелей: что везёт и куда */
export function courierStatusText(c: Courier, tasks: Pick<OtoTask, 'id' | 'standLabel'>[]): string {
  const store = SVO_PARTS_STORE_LABEL[c.storeId] ?? '';
  const phase = courierPhase(c);
  if (phase === 'IDLE') return `свободен, склад ${store}`;
  if (phase === 'RETURNING') return `свободен, возвращается на склад ${store}`;
  const stand = c.cargo?.standLabel ?? tasks.find(t => t.id === c.taskId)?.standLabel.replace(/^Стоянка\s*/i, '') ?? '—';
  const part = c.cargo ? partShortName(c.cargo.partName) : 'деталь';
  if (phase === 'TO_STORE') return `едет на склад за ${part} для ${stand}`;
  if (phase === 'LOADING') return `грузит ${part} для ${stand}`;
  return `везёт ${part} на ${stand}`;
}

export interface LogisticsInput {
  task: OtoTask;
  stand: Stand;
  /** Сотрудники бригады этой заявки (текущие объекты) */
  crewWorkers: Worker[];
}

export interface LogisticsChoice {
  taskId: string;
  plan: PartPlan;
  /** VIA_STORE: новый маршрут несущего деталь (заменяет его строку в бригаде) */
  carrierMember?: TaskCrewMember;
  /** COURIER: маршрут шаттла и время в пути (без погрузки) */
  courierRoute?: { waypoints: { x: number; y: number }[]; driveMinutes: number };
}

const INF = 1e6;
const round1 = (v: number) => Math.round(v * 10) / 10;

/** Штраф к варианту, из-за которого бригада опаздывает к борту: норматив важнее скорой готовности */
const SLA_BREACH_PENALTY = 10_000;

interface ViaOption { readiness: number; carrierEta: number; breaksSla: boolean; member: TaskCrewMember; store: PartsStore; worker: Worker }
interface CourierOption { readiness: number; partEta: number; courier: Courier; store: PartsStore; waypoints: { x: number; y: number }[]; driveMinutes: number }

/** Какой свободный остаток видит планировщик; без него склады считаются полными */
export type StockLookup = (storeId: string, partName: string) => number;

/** Номер точки маршрута, где стоит склад */
export function storeIndexOnPath(waypoints: { x: number; y: number }[], storeId: string): number {
  const c = vertexCoord(storeId);
  if (!c) return 0;
  const i = waypoints.findIndex(p => Math.hypot(p.x - c.x, p.y - c.y) < 0.01);
  return i < 0 ? 0 : i;
}

/**
 * Составляет планы доставки детали для заявок, которым только что назначена
 * бригада. Шаттлы распределяются глобально; при равенстве вариантов шаттл не
 * занимается (остаётся для следующей заявки).
 */
export function planPartLogistics(
  inputs: LogisticsInput[],
  couriers: Courier[],
  nowSimSec: number,
  stores: PartsStore[] = activePartsStores(),
  /** global — шаттлы распределяются по всем заявкам сразу; greedy — для сравнения: по очереди, каждой ближайший */
  strategy: 'global' | 'greedy' = 'global',
  available?: StockLookup,
  /** Срок поставки детали, которой нет на складах, мин */
  orderMin: number = getRegulation().partOrderMin
): LogisticsChoice[] {
  if (inputs.length === 0) return [];
  const free = couriers.filter(c => c.status === 'IDLE' || c.status === 'RETURNING');
  // Склад подходит, только если на нём есть всё нужное заявке: деталь и комплект
  const stockedStores = (task: OtoTask) => (available ? stores.filter(s => itemsOf(task).every(n => available(s.id, n) > 0)) : stores);

  const via: (ViaOption | null)[] = [];
  const crewEta: number[] = [];
  const byCourier: (CourierOption | null)[][] = [];

  inputs.forEach(({ task, stand, crewWorkers }) => {
    const stocked = stockedStores(task);
    const etas = task.crew.map(m => m.etaMinutes);
    const crewMax = etas.length > 0 ? Math.max(...etas) : 0;
    crewEta.push(crewMax);

    // Вариант 1: кто-то из бригады заходит на склад по пути
    let bestVia: ViaOption | null = null;
    task.crew.forEach((m, idx) => {
      const w = crewWorkers.find(x => x.id === m.workerId);
      if (!w) return;
      const othersMax = Math.max(0, ...etas.filter((_, j) => j !== idx));
      for (const s of stocked) {
        // Едет на машине из пула: сначала автопарк, потом склад
        const r = calculateWorkerViaPointEta(w, s.id, stand, partPickupMin(), m.viaParkingId);
        if (!r) continue;
        const readiness = Math.max(r.etaMinutes, othersMax);
        const slaMin = task.slaLimitMinutes || getRegulation().slaMinutes;
        // Опоздание именно из-за склада: без захода этот инженер успевал
        const breaksSla = r.etaMinutes > slaMin && m.etaMinutes <= slaMin;
        if (!bestVia || readiness + (breaksSla ? SLA_BREACH_PENALTY : 0) < bestVia.readiness + (bestVia.breaksSla ? SLA_BREACH_PENALTY : 0)) {
          bestVia = { readiness, carrierEta: r.etaMinutes, breaksSla, member: r, store: s, worker: w };
        }
      }
    });
    via.push(bestVia);

    // Вариант 2: шаттл едет на склад, где деталь есть, и везёт её к борту. Ближайший такой склад — не обязательно свой
    byCourier.push(free.map(c => {
      let best: CourierOption | null = null;
      for (const store of stocked) {
        const route = calculateDriveVia({ x: c.x, y: c.y }, store.id, stand.id);
        if (!route) continue;
        const partEta = round1(route.minutes + partPickupMin());
        if (!best || partEta < best.partEta) best = { readiness: Math.max(crewMax, partEta), partEta, courier: c, store, waypoints: route.waypoints, driveMinutes: route.minutes };
      }
      return best;
    }));
  });

  // Матрица: заявки × (шаттлы + «через склад» для каждой заявки отдельно).
  // К шаттлу прибавляется 0.01 мин: при равенстве он остаётся свободным.
  const n = inputs.length;
  const cost = inputs.map((_, i) => [
    ...free.map((_, j) => (byCourier[i][j] ? byCourier[i][j]!.readiness + 0.01 : INF)),
    ...inputs.map((__, k) => (k === i && via[i] ? via[i]!.readiness + (via[i]!.breaksSla ? SLA_BREACH_PENALTY : 0) : INF))
  ]);
  const assignment = strategy === 'global' ? hungarianMinCost(cost).assignment : greedyAssign(cost, n);

  return inputs.map(({ task, stand }, i) => {
    // В плане — позиция-ключ и комплект; в тексте — всё, что везут
    const key = planKeyOf(task);
    const tool = task.tool?.name ? { toolName: task.tool.name } : {};
    const partName = itemsLabel(task);
    const col = assignment[i];
    const courierOpt = col >= 0 && col < free.length && cost[i][col] < INF ? byCourier[i][col] : null;
    const viaOpt = via[i];
    const bestCourierAlt = byCourier[i].reduce<CourierOption | null>((b, o) => (o && (!b || o.readiness < b.readiness) ? o : b), null);
    const crew = round1(crewEta[i]);

    if (courierOpt) {
      const ready = round1(courierOpt.readiness);
      const alt = viaOpt ? round1(viaOpt.readiness) : null;
      return {
        taskId: task.id,
        courierRoute: { waypoints: courierOpt.waypoints, driveMinutes: courierOpt.driveMinutes },
        plan: {
          mode: 'COURIER', partName: key, ...tool, storeId: courierOpt.store.id, storeLabel: courierOpt.store.label,
          courierId: courierOpt.courier.id, courierLabel: courierOpt.courier.label,
          partEtaMin: courierOpt.partEta, crewEtaMin: crew, readyEtaMin: ready, alternativeEtaMin: alt,
          delivered: false, plannedAtSimSec: nowSimSec,
          explanation: `«${partName}» везёт ${courierOpt.courier.label} со склада ЗИП ${courierOpt.store.label}: деталь у борта через ${courierOpt.partEta} мин, бригада — через ${crew}. ` +
            `Готовность ${ready} мин.` + (alt != null ? ` Если бы инженер заходил на склад сам — ${alt} мин.` : ' Зайти на склад по пути никому из бригады не удаётся.')
        }
      };
    }

    // Детали нет ни на одном складе: бригада идёт к борту, работы ждут поставку
    if (available && stockedStores(task).length === 0) {
      const ready = round1(Math.max(crew, orderMin));
      // Деталь где-то есть, а свободного комплекта при ней нет: ждём, пока комплект вернут с другой работы
      const partSomewhere = !task.part || stores.some(s => available(s.id, task.part!.name) > 0);
      if (task.tool && partSomewhere) {
        return {
          taskId: task.id,
          plan: {
            mode: 'ORDER', partName: key, ...tool, partEtaMin: orderMin, crewEtaMin: crew, readyEtaMin: ready, alternativeEtaMin: null,
            delivered: false, plannedAtSimSec: nowSimSec,
            explanation: `Все комплекты «${task.tool.name}» выданы на другие работы${task.part ? ` или нет на складе вместе с «${task.part.name}»` : ''}: ждём возврата. Бригада идёт к борту и проводит диагностику.`
          }
        };
      }
      return {
        taskId: task.id,
        plan: {
          mode: 'ORDER', partName: key, ...tool, partEtaMin: orderMin, crewEtaMin: crew, readyEtaMin: ready, alternativeEtaMin: null,
          delivered: false, plannedAtSimSec: nowSimSec,
          explanation: `«${partName}» нет на складах ЗИП: нужна поставка, ориентир ${orderMin} мин. Бригада идёт к борту и проводит диагностику; работы начнутся с приходом детали.`
        }
      };
    }

    // Шаттлы заняты, а через склад инженер опоздал бы: он идёт напрямую, деталь повезёт первый освободившийся шаттл
    if (viaOpt?.breaksSla && couriers.length > 0) {
      const stocked = stockedStores(task);
      const nearest = stocked.reduce<{ store: PartsStore; minutes: number } | null>((b, s) => {
        const r = calculateDriveVia({ x: stand.x, y: stand.y }, null, s.id);
        return r && (!b || r.minutes < b.minutes) ? { store: s, minutes: r.minutes } : b;
      }, null);
      const store = nearest?.store ?? viaOpt.store;
      const eta = round1((nearest?.minutes ?? 10) + partPickupMin() + earliestCourierFreeMin(couriers));
      const slaMin = task.slaLimitMinutes || getRegulation().slaMinutes;
      return {
        taskId: task.id,
        plan: {
          mode: 'QUEUED', partName: key, ...tool, storeId: store.id, storeLabel: store.label,
          partEtaMin: eta, crewEtaMin: crew, readyEtaMin: round1(Math.max(crew, eta)), alternativeEtaMin: round1(viaOpt.readiness),
          delivered: false, plannedAtSimSec: nowSimSec,
          explanation: `Шаттлы заняты. Через склад ${store.label} инженер был бы у борта через ${round1(viaOpt.carrierEta)} мин при нормативе ${slaMin}, поэтому бригада идёт напрямую (${crew} мин), а «${partName}» привезёт первый освободившийся шаттл, ориентир ${eta} мин.`
        }
      };
    }

    if (viaOpt) {
      const ready = round1(viaOpt.readiness);
      const alt = bestCourierAlt ? round1(bestCourierAlt.readiness) : null;
      // Шаттл был бы быстрее, но достался другой заявке, где он нужнее
      const lostToOther = bestCourierAlt && bestCourierAlt.readiness + 0.01 < viaOpt.readiness;
      return {
        taskId: task.id,
        carrierMember: viaOpt.member,
        plan: {
          mode: 'VIA_STORE', partName: key, ...tool, storeId: viaOpt.store.id, storeLabel: viaOpt.store.label,
          carrierWorkerId: viaOpt.worker.id, carrierName: viaOpt.worker.name,
          partEtaMin: viaOpt.member.etaMinutes, crewEtaMin: crew, readyEtaMin: ready, alternativeEtaMin: alt,
          delivered: false, plannedAtSimSec: nowSimSec,
          explanation: `«${partName}» забирает ${viaOpt.worker.name} со склада ЗИП ${viaOpt.store.label} по пути: у борта через ${viaOpt.member.etaMinutes} мин. Готовность ${ready} мин.` +
            (alt == null ? ' Свободного шаттла нет.'
              : lostToOther ? ` Шаттлом было бы ${alt} мин, но он нужнее на другой заявке.`
              : ` Шаттлом было бы ${alt} мин.`)
        }
      };
    }

    return {
      taskId: task.id,
      plan: {
        mode: 'NONE', partName: key, ...tool, partEtaMin: 0, crewEtaMin: crew, readyEtaMin: crew, alternativeEtaMin: null,
        delivered: true, plannedAtSimSec: nowSimSec,
        explanation: `«${partName}»: маршрута к складу ЗИП нет — работы начнутся без ожидания детали, нужна ручная доставка.`
      }
    };
  });
}

/** Через сколько минут освободится ближайший занятый шаттл: остаток его пути */
function earliestCourierFreeMin(couriers: Courier[]): number {
  let best = Infinity;
  for (const c of couriers) {
    if (c.status === 'IDLE' || c.status === 'RETURNING') return 0;
    const wp = c.pathWaypoints ?? [];
    let len = 0;
    let at = { x: c.x, y: c.y };
    for (let i = (c.currentSegmentIndex ?? 0) + 1; i < wp.length; i++) { len += Math.hypot(wp[i].x - at.x, wp[i].y - at.y); at = wp[i]; }
    best = Math.min(best, (len / (c.speedPctPerSimSec ?? 0.05) + (c.loadSecRemaining ?? 0)) / 60);
  }
  return Number.isFinite(best) ? best : 0;
}

/** Жадное распределение для сравнения: заявки по очереди берут лучший из оставшихся столбцов */
function greedyAssign(cost: number[][], n: number): number[] {
  const taken = new Set<number>();
  return cost.map(row => {
    let best = -1;
    row.forEach((c, j) => { if (c < INF && !taken.has(j) && (best < 0 || c < row[best])) best = j; });
    if (best >= 0) taken.add(best);
    return best;
  });
}

/** Скорость, при которой путь проходится ровно за minutes (сим-время) */
export function speedForPath(waypoints: { x: number; y: number }[], minutes: number): number {
  let len = 0;
  for (let i = 0; i < waypoints.length - 1; i++) len += Math.hypot(waypoints[i + 1].x - waypoints[i].x, waypoints[i + 1].y - waypoints[i].y);
  return Math.max(0.01, len / Math.max(1, minutes * 60));
}
