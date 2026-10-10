/**
 * ============================================================================
 * ПУЛ СПЕЦТРАНСПОРТА НА АВТОПАРКАХ (VEHICLE POOL)
 * ----------------------------------------------------------------------------
 * Часть спецавтомобилей закреплена за сотрудниками, остальные стоят на
 * автопарках (PARKING) и выдаются по вызову. Для пешего сотрудника ETA
 * считается двумя способами, и выбирается быстрейший:
 *   1) пешком по дорожному графу напрямую к стоянке ВС;
 *   2) пешком до автопарка со свободной машиной + посадка + езда до стоянки.
 * Машина списывается из пула в момент назначения и возвращается на
 * автопарк, когда сотрудник пригоняет ее обратно после работ.
 * ============================================================================
 */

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
}

/** Время получения ключей, инструмента и посадки в машину (мин) */
export const VEHICLE_BOARDING_MIN = 1.0;

let parkings: VehicleParking[] = [];

/**
 * Инициализирует пул: машины распределяются по автопаркам поровну.
 */
export function configureVehiclePool(list: { id: string; label: string; x: number; y: number }[], pooledVehicles: number) {
  const n = list.length;
  parkings = list.map((p, i) => {
    const count = n > 0 ? Math.floor(pooledVehicles / n) + (i < pooledVehicles % n ? 1 : 0) : 0;
    return { id: p.id, label: p.label, x: p.x, y: p.y, available: count, capacity: count };
  });
}

/** Текущее состояние автопарков (копия) */
export function getVehiclePool(): VehicleParking[] {
  return parkings.map(p => ({ ...p }));
}

/** Автопарки, где есть хотя бы одна свободная машина */
export function getParkingsWithVehicles(): VehicleParking[] {
  return parkings.filter(p => p.available > 0);
}

/** Забирает машину с автопарка. false — машин не осталось. */
export function takeVehicle(parkingId: string): boolean {
  const p = parkings.find(x => x.id === parkingId);
  if (!p || p.available <= 0) return false;
  p.available -= 1;
  return true;
}

/** Возвращает машину на автопарк */
export function returnVehicle(parkingId: string) {
  const p = parkings.find(x => x.id === parkingId);
  if (p && p.available < p.capacity) p.available += 1;
}

/** Снимок пула (для изолированных контрольных тестов) */
export function snapshotVehiclePool(): VehicleParking[] {
  return getVehiclePool();
}

/** Восстановление пула из снимка */
export function restoreVehiclePool(snapshot: VehicleParking[]) {
  parkings = snapshot.map(p => ({ ...p }));
}

/** Сколько машин из общего парка закрепить за сотрудниками (остальные — на автопарках) */
export function personalVehicleShare(totalVehicles: number, hasParkings: boolean): number {
  return hasParkings ? Math.ceil(totalVehicles / 2) : totalVehicles;
}
