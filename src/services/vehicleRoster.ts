/**
 * Машины поимённо: пул на автопарках хранит счётчики (vehiclePool.ts), а диспетчеру нужно
 * видеть конкретную машину. Позывной: буквы вида, номер автопарка и номер машины на нём
 * («АВ-12» — автовышка, автопарк 1, вторая). За машиной закреплён тот, кто её взял
 * (borrowedVehicleNo): пока он в рейсе, позывной не меняется.
 */
import type { VehicleKind, Worker } from '../types';
import { VEHICLE_KIND_LABELS } from '../constants/faultCatalog';
import { getVehiclePool, type VehicleParking } from './vehiclePool';

const PREFIX: Record<VehicleKind, string> = {
  FUEL_TRUCK: 'ТЗ', OIL_TRUCK: 'МЗ', LIFT: 'АВ', AVIONICS_TEST_SET: 'КПА', BORESCOPE_CART: 'БР', GPU: 'АПА',
  NITROGEN_CART: 'АЗ', HYDRAULIC_CART: 'ГУ', OXYGEN_CART: 'КС', WHEEL_CHANGE_TRUCK: 'МК', AIR_START_UNIT: 'УВЗ'
};
const SERVICE_PREFIX = 'С';
const SERVICE_LABEL = 'Служебная машина';

const callsign = (kind: VehicleKind | undefined, parkingIndex: number, no: number) =>
  `${kind ? PREFIX[kind] : SERVICE_PREFIX}-${parkingIndex + 1}${no}`;

export interface RosterVehicle {
  callsign: string;
  kind?: VehicleKind;
  label: string;
  parkingId?: string;
  parkingLabel?: string;
  x?: number;
  y?: number;
  /** У кого машина сейчас; нет — стоит свободной на автопарке */
  holderId?: string;
  /** Закреплена за сотрудником, а не из пула */
  own?: boolean;
}

/** Свободный номер машины этого вида на автопарке: меньший из тех, что не на руках */
export function nextVehicleNo(workers: Worker[], parkingId: string, kind?: VehicleKind): number {
  const used = new Set(workers.filter(w => w.borrowedVehicleFrom === parkingId && w.borrowedVehicleKind === kind).map(w => w.borrowedVehicleNo));
  let no = 1;
  while (used.has(no)) no++;
  return no;
}

/** Своя машина сотрудника: номер из его кода, w-b1-15 → М-115 */
function ownCallsign(w: Worker): string {
  const m = /([ab])(\d?)-(\d+)$/i.exec(w.id);
  if (m) return `М-${m[1].toLowerCase() === 'a' ? 3 : m[2] || 1}${m[3]}`;
  let h = 0;
  for (const ch of w.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `М-${h % 1000}`;
}

/** Позывной машины, на которой едет сотрудник; null — он пешком */
export function workerCallsign(w: Worker, pool: VehicleParking[] = getVehiclePool()): string | null {
  if (w.borrowedVehicleFrom) {
    const i = pool.findIndex(p => p.id === w.borrowedVehicleFrom);
    return i >= 0 ? callsign(w.borrowedVehicleKind, i, w.borrowedVehicleNo ?? 1) : null;
  }
  return w.vehicle === 'APRON_VEHICLE' ? ownCallsign(w) : null;
}

/** Весь транспорт смены: машины автопарков (свободные и на руках) и закреплённые за сотрудниками */
export function buildVehicleRoster(pool: VehicleParking[], workers: Worker[]): RosterVehicle[] {
  const out: RosterVehicle[] = [];
  pool.forEach((p, i) => {
    const classes: Array<[VehicleKind | undefined, number]> = [
      [undefined, p.capacity],
      ...(Object.entries(p.kindsCapacity ?? {}) as Array<[VehicleKind, number]>)
    ];
    for (const [kind, capacity] of classes) {
      const holders = workers.filter(w => w.borrowedVehicleFrom === p.id && w.borrowedVehicleKind === kind);
      for (let no = 1; no <= capacity; no++) {
        const holder = holders.find(w => (w.borrowedVehicleNo ?? 1) === no);
        out.push({
          callsign: callsign(kind, i, no), kind, label: kind ? VEHICLE_KIND_LABELS[kind] : SERVICE_LABEL,
          parkingId: p.id, parkingLabel: p.label, x: p.x, y: p.y, holderId: holder?.id
        });
      }
    }
  });
  for (const w of workers) {
    if (w.vehicle === 'APRON_VEHICLE' && !w.borrowedVehicleFrom) out.push({ callsign: ownCallsign(w), label: 'Закреплённая машина', holderId: w.id, own: true });
  }
  return out;
}
