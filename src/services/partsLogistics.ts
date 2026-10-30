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
 *   COURIER   — бригада идёт к борту напрямую, а шаттл ЗИП параллельно везёт
 *               деталь со склада к стоянке.
 * Готовность к работам = позднейшее из «бригада у борта» и «деталь у борта».
 *
 * Шаттлов мало, и несколько заявок могут претендовать на один. Поэтому
 * шаттлы распределяются по всем ожидающим заявкам сразу венгерским
 * алгоритмом (сумма готовностей минимальна), а «инженер через склад»
 * остаётся запасным вариантом каждой заявки.
 *
 * Склады ЗИП в модели — при ангарах «Аэрофлот Техникс» (АК-4 и АК-1/2):
 * реальное размещение складов на перроне SVO не опубликовано, это допущение.
 * ============================================================================
 */

import type { OtoTask, PartPlan, Stand, TaskCrewMember, TaskPart, Worker } from '../types/index';
import { DEFECT_TYPES } from '../constants/index';
import { calculateDriveVia, calculateWorkerViaPointEta, vertexCoord } from './dijkstra';
import { hungarianMinCost } from './hungarian';
import { getRegulation } from './regulation';

/** Получение детали на складе: выдача, оформление, погрузка, мин (по умолчанию; действующее — в регламенте) */
export const PART_PICKUP_MIN = 1.0;
export const partPickupMin = (): number => getRegulation().partPickupMin;

export interface PartsStore { id: string; label: string }

/** Склады ЗИП (условно — при ангарах «Аэрофлот Техникс») */
export const SVO_PARTS_STORES: PartsStore[] = [
  { id: 'AK_4', label: 'АК-4' },
  { id: 'AK_1', label: 'АК-1/2' }
];

export const SVO_PARTS_STORE_LABEL: Record<string, string> = Object.fromEntries(SVO_PARTS_STORES.map(s => [s.id, s.label]));

/**
 * Какие отказы в модели требуют замены блока. Это допущение для демонстрации:
 * в реальности потребность в детали определяет инженер по диагностике.
 */
export const PART_BY_DEFECT: Record<string, string> = {
  ATA24: 'блок управления генератором (GCU)',
  ATA32: 'колесо в сборе с тормозом',
  ATA34: 'блок инерциальной навигации (ADIRU)'
};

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
  /** Сколько сим-секунд осталось на погрузку перед выездом */
  loadSecRemaining?: number;
}

/** Шаттлы ЗИП по умолчанию: по одному на склад */
export const DEFAULT_COURIERS = 2;

/** Шаттлы распределяются по складам по очереди и стоят на складах */
export function spawnCouriers(count: number = DEFAULT_COURIERS, stores: PartsStore[] = SVO_PARTS_STORES): Courier[] {
  const out: Courier[] = [];
  for (let i = 0; i < count && stores.length > 0; i++) {
    const s = stores[i % stores.length];
    const c = vertexCoord(s.id);
    if (c) out.push({ id: `ZIP-${i + 1}`, label: `шаттл ЗИП-${i + 1}`, storeId: s.id, x: c.x, y: c.y, status: 'IDLE' });
  }
  return out;
}

/** Что сейчас делает шаттл — для вкладки «Смена» */
export function courierStatusText(c: Courier, tasks: Pick<OtoTask, 'id' | 'standLabel'>[]): string {
  const store = SVO_PARTS_STORE_LABEL[c.storeId] ?? '';
  if (c.status === 'IDLE') return `на складе ЗИП ${store}`;
  if (c.status === 'RETURNING') return `возвращается на склад ЗИП ${store}`;
  const stand = tasks.find(t => t.id === c.taskId)?.standLabel.replace(/^Стоянка\s*/i, '') ?? '—';
  return (c.loadSecRemaining ?? 0) > 0 ? `погрузка детали для ${stand}` : `везёт деталь на ${stand}`;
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

interface ViaOption { readiness: number; member: TaskCrewMember; store: PartsStore; worker: Worker }
interface CourierOption { readiness: number; partEta: number; courier: Courier; store: PartsStore; waypoints: { x: number; y: number }[]; driveMinutes: number }

/**
 * Составляет планы доставки детали для заявок, которым только что назначена
 * бригада. Шаттлы распределяются глобально; при равенстве вариантов шаттл не
 * занимается (остаётся для следующей заявки).
 */
export function planPartLogistics(
  inputs: LogisticsInput[],
  couriers: Courier[],
  nowSimSec: number,
  stores: PartsStore[] = SVO_PARTS_STORES,
  /** global — шаттлы распределяются по всем заявкам сразу; greedy — для сравнения: по очереди, каждой ближайший */
  strategy: 'global' | 'greedy' = 'global'
): LogisticsChoice[] {
  if (inputs.length === 0) return [];
  const free = couriers.filter(c => c.status === 'IDLE' || c.status === 'RETURNING');

  const via: (ViaOption | null)[] = [];
  const crewEta: number[] = [];
  const byCourier: (CourierOption | null)[][] = [];

  inputs.forEach(({ task, stand, crewWorkers }) => {
    const etas = task.crew.map(m => m.etaMinutes);
    const crewMax = etas.length > 0 ? Math.max(...etas) : 0;
    crewEta.push(crewMax);

    // Вариант 1: кто-то из бригады заходит на склад по пути
    let bestVia: ViaOption | null = null;
    task.crew.forEach((m, idx) => {
      const w = crewWorkers.find(x => x.id === m.workerId);
      // Сотрудник, пересаживающийся на машину из пула, уже идёт сложным маршрутом
      if (!w || m.viaParkingId) return;
      const othersMax = Math.max(0, ...etas.filter((_, j) => j !== idx));
      for (const s of stores) {
        const r = calculateWorkerViaPointEta(w, s.id, stand, partPickupMin());
        if (!r) continue;
        const readiness = Math.max(r.etaMinutes, othersMax);
        if (!bestVia || readiness < bestVia.readiness) bestVia = { readiness, member: r, store: s, worker: w };
      }
    });
    via.push(bestVia);

    // Вариант 2: шаттл везёт деталь со своего склада
    byCourier.push(free.map(c => {
      const store = stores.find(s => s.id === c.storeId);
      if (!store) return null;
      const route = calculateDriveVia({ x: c.x, y: c.y }, c.storeId, stand.id);
      if (!route) return null;
      const partEta = round1(route.minutes + partPickupMin());
      return { readiness: Math.max(crewMax, partEta), partEta, courier: c, store, waypoints: route.waypoints, driveMinutes: route.minutes };
    }));
  });

  // Матрица: заявки × (шаттлы + «через склад» для каждой заявки отдельно).
  // К шаттлу прибавляется 0.01 мин: при равенстве он остаётся свободным.
  const n = inputs.length;
  const cost = inputs.map((_, i) => [
    ...free.map((_, j) => (byCourier[i][j] ? byCourier[i][j]!.readiness + 0.01 : INF)),
    ...inputs.map((__, k) => (k === i && via[i] ? via[i]!.readiness : INF))
  ]);
  const assignment = strategy === 'global' ? hungarianMinCost(cost).assignment : greedyAssign(cost, n);

  return inputs.map(({ task }, i) => {
    const partName = task.part?.name || 'деталь';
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
          mode: 'COURIER', partName, storeId: courierOpt.store.id, storeLabel: courierOpt.store.label,
          courierId: courierOpt.courier.id, courierLabel: courierOpt.courier.label,
          partEtaMin: courierOpt.partEta, crewEtaMin: crew, readyEtaMin: ready, alternativeEtaMin: alt,
          delivered: false, plannedAtSimSec: nowSimSec,
          explanation: `«${partName}» везёт ${courierOpt.courier.label} со склада ЗИП ${courierOpt.store.label}: деталь у борта через ${courierOpt.partEta} мин, бригада — через ${crew}. ` +
            `Готовность ${ready} мин.` + (alt != null ? ` Если бы инженер заходил на склад сам — ${alt} мин.` : ' Зайти на склад по пути никому из бригады не удаётся.')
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
          mode: 'VIA_STORE', partName, storeId: viaOpt.store.id, storeLabel: viaOpt.store.label,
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
        mode: 'NONE', partName, partEtaMin: 0, crewEtaMin: crew, readyEtaMin: crew, alternativeEtaMin: null,
        delivered: true, plannedAtSimSec: nowSimSec,
        explanation: `«${partName}»: маршрута к складу ЗИП нет — работы начнутся без ожидания детали, нужна ручная доставка.`
      }
    };
  });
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
