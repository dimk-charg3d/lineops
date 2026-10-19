/**
 * ============================================================================
 * ПУЛ СПЕЦТРАНСПОРТА НА АВТОПАРКАХ (VEHICLE POOL)
 * ----------------------------------------------------------------------------
 * Часть спецавтомобилей закреплена за сотрудниками, остальные стоят на
 * автопарках (PARKING) и выдаются по вызову. Для пешего сотрудника ETA
 * считается двумя способами, и выбирается быстрейший:
 *   1) пешком по дорожному графу напрямую к стоянке ВС;
 *   2) пешком до автопарка со свободной машиной + посадка + езда до стоянки.
 *
 * Если для устранения дефекта требуется специализированный спецтранспорт
 * (LIFT, BORESCOPE_CART, AVIONICS_TEST_SET, OIL_TRUCK, FUEL_TRUCK),
 * маршрут строится ТОЛЬКО через автопарк с машиной нужного типа. При
 * отсутствии машины нужного типа вызов помечается NO_VEHICLE и эскалируется
 * начальнику смены.
 * ============================================================================
 */

import type { VehicleKind } from '../types';

/** Автопарк спецтранспорта */
export interface VehicleParking {
  id: string;
  label: string;
  x: number;
  y: number;
  /** Свободные машины на автопарке */
  available: number;
  /** Всего машин, приписанных к автопарку */
  capacity: number;
  /** Распределение свободных машин по типам спецтранспорта */
  kinds?: Partial<Record<VehicleKind, number>>;
}

/** Время получения ключей, инструмента и посадки в машину (мин) */
export const VEHICLE_BOARDING_MIN = 1.0;

/** Базовое распределение специализированной техники для автопарков Шереметьево */
export const DEFAULT_SVO_PARKING_KINDS: Record<string, Partial<Record<VehicleKind, number>>> = {
  PARKING_1: {
    LIFT: 2,
    AVIONICS_TEST_SET: 1,
    OIL_TRUCK: 1,
    BORESCOPE_CART: 1
  },
  PARKING_2: {
    LIFT: 1,
    AVIONICS_TEST_SET: 1,
    FUEL_TRUCK: 1,
    OIL_TRUCK: 1,
    BORESCOPE_CART: 1
  }
};

/** Шаблоны типов спецтехники для автопарков при произвольном количестве машин */
function defaultKindsForCount(parkingId: string, count: number): Partial<Record<VehicleKind, number>> {
  if (count <= 0) return {};
  const template: VehicleKind[] = parkingId === 'PARKING_1'
    ? ['LIFT', 'AVIONICS_TEST_SET', 'BORESCOPE_CART', 'OIL_TRUCK', 'LIFT']
    : ['LIFT', 'AVIONICS_TEST_SET', 'FUEL_TRUCK', 'OIL_TRUCK', 'BORESCOPE_CART'];

  const res: Partial<Record<VehicleKind, number>> = {};
  for (let i = 0; i < count; i++) {
    const kind = template[i % template.length];
    res[kind] = (res[kind] ?? 0) + 1;
  }
  return res;
}

let parkings: VehicleParking[] = [];

/**
 * Инициализирует пул: машины распределяются по автопаркам поровну.
 * Для автопарков SVO задается разумное распределение типов (kinds).
 */
export function configureVehiclePool(
  list: { id: string; label: string; x: number; y: number }[],
  pooledVehicles: number,
  customKinds?: Record<string, Partial<Record<VehicleKind, number>>>
) {
  const n = list.length;
  parkings = list.map((p, i) => {
    const count = n > 0 ? Math.floor(pooledVehicles / n) + (i < pooledVehicles % n ? 1 : 0) : 0;
    const kinds = customKinds?.[p.id]
      ? { ...customKinds[p.id] }
      : (p.id === 'PARKING_1' || p.id === 'PARKING_2' ? defaultKindsForCount(p.id, count) : undefined);

    return {
      id: p.id,
      label: p.label,
      x: p.x,
      y: p.y,
      available: count,
      capacity: count,
      kinds
    };
  });
}

/** Текущее состояние автопарков (глубокая копия) */
export function getVehiclePool(): VehicleParking[] {
  return parkings.map(p => ({
    ...p,
    kinds: p.kinds ? { ...p.kinds } : undefined
  }));
}

/**
 * Автопарки, где есть хотя бы одна свободная машина.
 * Если указан requiredVehicle — возвращаются только те, где свободна машина данного типа.
 */
export function getParkingsWithVehicles(requiredVehicle?: VehicleKind): VehicleParking[] {
  if (!requiredVehicle) {
    return parkings.filter(p => p.available > 0);
  }
  return parkings.filter(p => p.available > 0 && (p.kinds?.[requiredVehicle] ?? 0) > 0);
}

/**
 * Проверяет, доступен ли хотя бы один автомобиль указанного типа на любом из автопарков.
 */
export function hasParkingsWithVehicleKind(kind: VehicleKind): boolean {
  return parkings.some(p => p.available > 0 && (p.kinds?.[kind] ?? 0) > 0);
}

/**
 * Забирает машину с автопарка. Если передан requiredVehicle, списывает единицу этого типа.
 * false — машин (или машин нужного типа) не осталось.
 */
export function takeVehicle(parkingId: string, requiredVehicle?: VehicleKind): boolean {
  const p = parkings.find(x => x.id === parkingId);
  if (!p || p.available <= 0) return false;

  if (requiredVehicle) {
    const current = p.kinds?.[requiredVehicle] ?? 0;
    if (current <= 0) return false;
    p.kinds![requiredVehicle] = current - 1;
  } else if (p.kinds) {
    // Без типа: списываем первую доступную единицу из видов, сохраняя согласованность
    const availableKind = (Object.keys(p.kinds) as VehicleKind[]).find(k => (p.kinds![k] ?? 0) > 0);
    if (availableKind) {
      p.kinds[availableKind] = (p.kinds[availableKind] ?? 0) - 1;
    }
  }

  p.available -= 1;
  return true;
}

/**
 * Возвращает машину на автопарк (с восстановлением типа, если указан).
 */
export function returnVehicle(parkingId: string, vehicleKind?: VehicleKind) {
  const p = parkings.find(x => x.id === parkingId);
  if (p && p.available < p.capacity) {
    p.available += 1;
    if (vehicleKind && p.kinds) {
      p.kinds[vehicleKind] = (p.kinds[vehicleKind] ?? 0) + 1;
    }
  }
}

/** Снимок пула (для изолированных контрольных тестов) */
export function snapshotVehiclePool(): VehicleParking[] {
  return getVehiclePool();
}

/** Восстановление пула из снимка (обратно совместимо со старыми снимками без kinds) */
export function restoreVehiclePool(snapshot: VehicleParking[]) {
  parkings = snapshot.map(p => ({
    ...p,
    kinds: p.kinds ? { ...p.kinds } : undefined
  }));
}

/** Сколько машин из общего парка закрепить за сотрудниками (остальные — на автопарках) */
export function personalVehicleShare(totalVehicles: number, hasParkings: boolean): number {
  return hasParkings ? Math.ceil(totalVehicles / 2) : totalVehicles;
}
