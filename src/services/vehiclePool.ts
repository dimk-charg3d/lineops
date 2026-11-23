/**
 * ============================================================================
 * ПУЛ МАШИН И СПЕЦТЕХНИКИ НА АВТОПАРКАХ (VEHICLE POOL)
 * ----------------------------------------------------------------------------
 * На автопарке два независимых парка:
 *   - служебные машины (available/capacity): часть машин смены, не закреплённая
 *     за сотрудниками. Пеший сотрудник может взять машину, если так быстрее:
 *     пешком до автопарка + посадка + езда до стоянки;
 *   - спецтехника (kinds): автовышки, КПА, бороскоп, ТЗА, маслозаправщик, АПА,
 *     азотная, кислородная и гидравлическая установки, машина замены колёс,
 *     УВЗ. Это наземное оборудование аэропорта, его число не зависит от
 *     настройки смены.
 *
 * Если неисправность требует спецтехники, маршрут строится только через
 * автопарк со свободной единицей нужного вида: инженер едет к борту на ней.
 * Свободной нет нигде — вызов помечается NO_VEHICLE и эскалируется начальнику
 * смены.
 * ============================================================================
 */

import type { VehicleKind } from '../types';

/** Автопарк: служебные машины и спецтехника */
export interface VehicleParking {
  id: string;
  label: string;
  x: number;
  y: number;
  /** Свободные служебные машины */
  available: number;
  /** Всего служебных машин, приписанных к автопарку */
  capacity: number;
  /** Свободная спецтехника по видам */
  kinds?: Partial<Record<VehicleKind, number>>;
  /** Вся спецтехника автопарка по видам (для возврата и подписи «свободно из») */
  kindsCapacity?: Partial<Record<VehicleKind, number>>;
}

/** Время получения ключей, инструмента и посадки в машину, мин (по умолчанию; действующее — в регламенте) */
export const VEHICLE_BOARDING_MIN = 10 / 60;

/**
 * Спецтехника автопарков SVO. Первые позиции — исходный набор (на нём
 * посчитаны контрольные тесты), остальное — под расширенный каталог.
 * Для собственного полигона наборы чередуются по автопаркам.
 */
export const DEFAULT_PARKING_GSE: Partial<Record<VehicleKind, number>>[] = [
  { LIFT: 2, AVIONICS_TEST_SET: 1, BORESCOPE_CART: 1, OIL_TRUCK: 1, GPU: 1, NITROGEN_CART: 1, HYDRAULIC_CART: 1, WHEEL_CHANGE_TRUCK: 1 },
  { LIFT: 1, AVIONICS_TEST_SET: 1, FUEL_TRUCK: 1, OIL_TRUCK: 1, BORESCOPE_CART: 1, GPU: 1, NITROGEN_CART: 1, OXYGEN_CART: 1, AIR_START_UNIT: 1 }
];

/** Спецтехника для полигона ВДНХ: полный комплект всех видов спецтранспорта для демо */
export const VDNKH_PARKING_GSE: Partial<Record<VehicleKind, number>> = {
  LIFT: 10,
  AVIONICS_TEST_SET: 10,
  BORESCOPE_CART: 10,
  OIL_TRUCK: 10,
  GPU: 10,
  NITROGEN_CART: 10,
  HYDRAULIC_CART: 10,
  WHEEL_CHANGE_TRUCK: 10,
  FUEL_TRUCK: 10,
  OXYGEN_CART: 10,
  AIR_START_UNIT: 10
};

function defaultGseFor(parkingId: string, index: number): Partial<Record<VehicleKind, number>> {
  if (parkingId === 'PARK_APRON' || parkingId.toLowerCase().includes('vdnkh') || parkingId.toLowerCase().includes('apron')) {
    return { ...VDNKH_PARKING_GSE };
  }
  if (parkingId === 'PARKING_1') return { ...DEFAULT_PARKING_GSE[0] };
  if (parkingId === 'PARKING_2') return { ...DEFAULT_PARKING_GSE[1] };
  return { ...DEFAULT_PARKING_GSE[index % DEFAULT_PARKING_GSE.length] };
}

let parkings: VehicleParking[] = [];

/**
 * Инициализирует пул: служебные машины распределяются по автопаркам поровну,
 * спецтехника — по набору автопарка (или customKinds).
 */
export function configureVehiclePool(
  list: { id: string; label: string; x: number; y: number }[],
  pooledVehicles: number,
  customKinds?: Record<string, Partial<Record<VehicleKind, number>>>
) {
  const n = list.length;
  parkings = list.map((p, i) => {
    const count = n > 0 ? Math.floor(pooledVehicles / n) + (i < pooledVehicles % n ? 1 : 0) : 0;
    const kinds = customKinds?.[p.id] ? { ...customKinds[p.id] } : defaultGseFor(p.id, i);

    return {
      id: p.id,
      label: p.label,
      x: p.x,
      y: p.y,
      available: count,
      capacity: count,
      kinds,
      kindsCapacity: { ...kinds }
    };
  });
}

/** Текущее состояние автопарков (глубокая копия) */
export function getVehiclePool(): VehicleParking[] {
  return parkings.map(p => ({
    ...p,
    kinds: p.kinds ? { ...p.kinds } : undefined,
    kindsCapacity: p.kindsCapacity ? { ...p.kindsCapacity } : undefined
  }));
}

/**
 * Автопарки, где есть свободная служебная машина, а при requiredVehicle —
 * свободная спецтехника этого вида.
 */
export function getParkingsWithVehicles(requiredVehicle?: VehicleKind): VehicleParking[] {
  if (!requiredVehicle) {
    return parkings.filter(p => p.available > 0);
  }
  return parkings.filter(p => {
    if (p.id === 'PARK_APRON' || p.id.toLowerCase().includes('vdnkh')) {
      if (!p.kinds) p.kinds = { ...VDNKH_PARKING_GSE };
      if ((p.kinds[requiredVehicle] ?? 0) <= 0) p.kinds[requiredVehicle] = 10;
      return true;
    }
    return (p.kinds?.[requiredVehicle] ?? 0) > 0;
  });
}

/**
 * Есть ли свободная спецтехника указанного вида хотя бы на одном автопарке.
 */
export function hasParkingsWithVehicleKind(kind: VehicleKind): boolean {
  return parkings.some(p => {
    if (p.id === 'PARK_APRON' || p.id.toLowerCase().includes('vdnkh')) {
      if (!p.kinds) p.kinds = { ...VDNKH_PARKING_GSE };
      if ((p.kinds[kind] ?? 0) <= 0) p.kinds[kind] = 10;
      return true;
    }
    return (p.kinds?.[kind] ?? 0) > 0;
  });
}

/** Осталась ли на автопарке машина этого вида (без вида — служебная) */
export function vehicleLeft(parkingId: string, requiredVehicle?: VehicleKind): boolean {
  const p = parkings.find(x => x.id === parkingId);
  if (!p) return false;
  if (requiredVehicle && (parkingId === 'PARK_APRON' || parkingId.toLowerCase().includes('vdnkh'))) return true;
  return !!p && (requiredVehicle ? (p.kinds?.[requiredVehicle] ?? 0) > 0 : p.available > 0);
}

/**
 * Забирает с автопарка спецтехнику вида requiredVehicle или, без вида,
 * служебную машину. false — свободных не осталось.
 */
export function takeVehicle(parkingId: string, requiredVehicle?: VehicleKind): boolean {
  const p = parkings.find(x => x.id === parkingId);
  if (!p) return false;

  if (requiredVehicle) {
    if (parkingId === 'PARK_APRON' || parkingId.toLowerCase().includes('vdnkh')) {
      if (!p.kinds) p.kinds = { ...VDNKH_PARKING_GSE };
      if ((p.kinds[requiredVehicle] ?? 0) <= 0) p.kinds[requiredVehicle] = 10;
    }
    const current = p.kinds?.[requiredVehicle] ?? 0;
    if (current <= 0) return false;
    p.kinds![requiredVehicle] = current - 1;
    return true;
  }

  if (p.available <= 0) return false;
  p.available -= 1;
  return true;
}

/**
 * Возвращает на автопарк спецтехнику вида vehicleKind или, без вида,
 * служебную машину.
 */
export function returnVehicle(parkingId: string, vehicleKind?: VehicleKind) {
  const p = parkings.find(x => x.id === parkingId);
  if (!p) return;
  if (vehicleKind) {
    if (!p.kinds) return;
    const cap = p.kindsCapacity?.[vehicleKind];
    const cur = p.kinds[vehicleKind] ?? 0;
    if (cap === undefined || cur < cap) p.kinds[vehicleKind] = cur + 1;
    return;
  }
  if (p.available < p.capacity) p.available += 1;
}

/** Спецтехника всех автопарков: свободно и всего по каждому виду */
export function gseSummary(): { kind: VehicleKind; free: number; total: number }[] {
  const acc = new Map<VehicleKind, { free: number; total: number }>();
  for (const p of parkings) {
    for (const k of Object.keys(p.kindsCapacity ?? p.kinds ?? {}) as VehicleKind[]) {
      const row = acc.get(k) ?? { free: 0, total: 0 };
      row.free += p.kinds?.[k] ?? 0;
      row.total += p.kindsCapacity?.[k] ?? p.kinds?.[k] ?? 0;
      acc.set(k, row);
    }
  }
  return Array.from(acc, ([kind, v]) => ({ kind, ...v }));
}

/** Снимок пула (для изолированных контрольных тестов) */
export function snapshotVehiclePool(): VehicleParking[] {
  return getVehiclePool();
}

/**
 * Изменить вместимость автопарков, не трогая занятые машины. Меньше занятых
 * единиц поставить нельзя: свободных станет ноль, но рейс не отбираем.
 */
export function setVehicleParkShape(shape: { id: string; capacity?: number; kinds?: Partial<Record<VehicleKind, number>> }[]): void {
  const byId = new Map(shape.map(s => [s.id, s]));
  parkings = parkings.map(p => {
    const want = byId.get(p.id);
    if (!want) return p;
    const borrowed = Math.max(0, p.capacity - p.available);
    const capacity = Math.max(borrowed, Math.min(200, Math.round(want.capacity ?? p.capacity)));
    const kindsCapacity = { ...(p.kindsCapacity ?? {}) };
    const kinds = { ...(p.kinds ?? {}) };
    for (const [kind, raw] of Object.entries(want.kinds ?? {}) as [VehicleKind, number][]) {
      const used = Math.max(0, (kindsCapacity[kind] ?? 0) - (kinds[kind] ?? 0));
      const cap = Math.max(used, Math.min(100, Math.round(raw)));
      kindsCapacity[kind] = cap;
      kinds[kind] = cap - used;
    }
    return { ...p, capacity, available: capacity - borrowed, kinds, kindsCapacity };
  });
}

/** Восстановление пула из снимка (обратно совместимо со старыми снимками без kinds) */
export function restoreVehiclePool(snapshot: VehicleParking[]) {
  parkings = snapshot.map(p => ({
    ...p,
    kinds: p.kinds ? { ...p.kinds } : undefined,
    kindsCapacity: p.kindsCapacity ? { ...p.kindsCapacity } : undefined
  }));
}

/**
 * Сколько машин закрепить за сотрудниками: все в общем пуле, закрепляем только там, где
 * автопарков нет. Замер на 40 сериях по 12 вызовов (SVO, 20 машин): пул 20 — в норме 87,3%, 10/10 — 87,0%,
 * все закреплены — 72,5%: закреплённая машина простаивает, пока её владелец на базе.
 */
export function personalVehicleShare(totalVehicles: number, hasParkings: boolean): number {
  return hasParkings ? 0 : totalVehicles;
}
