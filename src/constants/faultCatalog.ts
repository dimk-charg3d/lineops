/**
 * ============================================================================
 * ДЕТАЛЬНЫЙ КАТАЛОГ НЕИСПРАВНОСТЕЙ, СПЕЦИАЛИЗАЦИЙ И СПЕЦТРАНСПОРТА (ОТО)
 * ----------------------------------------------------------------------------
 * Расширение базового перечня глав ATA 100 для оперативного ТО (Line Maintenance).
 * Каждая позиция привязана к стандартной главе ATA (DEFECT_TYPES), что
 * гарантирует 100% обратную совместимость с подбором допусков, составом
 * бригады и логистикой склада ЗИП.
 * ============================================================================
 */

import type { CategoryCode, CrewRequirement, TaskPart, EngineerSpecialization, VehicleKind } from '../types';
export type { EngineerSpecialization, VehicleKind };
import { DEFECT_TYPES } from './index';



export const VEHICLE_KIND_LABELS: Record<VehicleKind, string> = {
  FUEL_TRUCK: 'ТЗА (топливозаправщик)',
  OIL_TRUCK: 'Маслозаправщик',
  LIFT: 'Автовышка (гидроподъёмник)',
  AVIONICS_TEST_SET: 'Лаборатория авионики (КПА)',
  BORESCOPE_CART: 'Тележка бороскопа'
};

export interface FaultType {
  id: string;
  name: string;
  ataChapter: string;
  category: CategoryCode;
  specialization: EngineerSpecialization;
  requiredVehicle?: VehicleKind;
  requiredCrew?: CrewRequirement[];
  workSec: number;
  part?: TaskPart | null;
}

export const FAULT_CATALOG: FaultType[] = [
  // ---------------------------------------------------------------------------
  // ATA 72 — Силовая установка (Двигатели)
  // ---------------------------------------------------------------------------
  {
    id: 'fault_chip_detector',
    name: 'Стружка в маслофильтре двигателя',
    ataChapter: 'ATA72',
    category: 'B1',
    specialization: 'техник по двигателям',
    requiredVehicle: 'BORESCOPE_CART',
    workSec: 1800,
    part: { name: 'масляный фильтр и уплотнения' }
  },
  {
    id: 'fault_engine_oil_low',
    name: 'Долив масла в маслосистему двигателя',
    ataChapter: 'ATA72',
    category: 'B1',
    specialization: 'заправка топливо/масло/кислород',
    requiredVehicle: 'OIL_TRUCK',
    workSec: 600,
    part: null
  },
  {
    id: 'fault_fan_blade_nick',
    name: 'Забоина лопатки вентилятора (FOD)',
    ataChapter: 'ATA72',
    category: 'B1',
    specialization: 'инспектор целостности и герметичности',
    requiredVehicle: 'BORESCOPE_CART',
    workSec: 1200,
    part: null
  },
  {
    id: 'fault_engine_cowling_latch',
    name: 'Люфт замков капота двигателя',
    ataChapter: 'ATA72',
    category: 'B1',
    specialization: 'авиатехник',
    requiredVehicle: 'LIFT',
    workSec: 900,
    part: null
  },
  {
    id: 'fault_thrust_reverser',
    name: 'Отказ датчика створок реверса тяги',
    ataChapter: 'ATA72',
    category: 'B1',
    specialization: 'техник по двигателям',
    requiredVehicle: 'LIFT',
    workSec: 1500,
    part: { name: 'концевой выключатель реверса' }
  },

  // ---------------------------------------------------------------------------
  // ATA 32 — Шасси и тормозная система
  // ---------------------------------------------------------------------------
  {
    id: 'fault_tire_pressure',
    name: 'Падение давления в шинах основной стойки',
    ataChapter: 'ATA32',
    category: 'B1',
    specialization: 'авиатехник',
    workSec: 600,
    part: null
  },
  {
    id: 'fault_brake_wear',
    name: 'Предельный износ индикатора пакета тормозов',
    ataChapter: 'ATA32',
    category: 'B1',
    specialization: 'авиатехник',
    workSec: 1800,
    part: { name: 'колесно-тормозной агрегат' }
  },
  {
    id: 'fault_gear_door_seal',
    name: 'Повреждение уплотнения створок шасси',
    ataChapter: 'ATA32',
    category: 'B1',
    specialization: 'инспектор целостности и герметичности',
    requiredVehicle: 'LIFT',
    workSec: 900,
    part: null
  },
  {
    id: 'fault_hydraulic_leak_gear',
    name: 'Течь гидравлики стойки шасси',
    ataChapter: 'ATA32',
    category: 'B1',
    specialization: 'инспектор целостности и герметичности',
    workSec: 1200,
    part: { name: 'комплект уплотнительных колец' }
  },

  // ---------------------------------------------------------------------------
  // ATA 49 — Вспомогательная силовая установка (ВСУ / APU)
  // ---------------------------------------------------------------------------
  {
    id: 'fault_apu_oil_low',
    name: 'Низкий уровень масла ВСУ (APU)',
    ataChapter: 'ATA49',
    category: 'B1',
    specialization: 'заправка топливо/масло/кислород',
    requiredVehicle: 'OIL_TRUCK',
    workSec: 600,
    part: null
  },
  {
    id: 'fault_apu_start_fail',
    name: 'Срыв повторного запуска ВСУ',
    ataChapter: 'ATA49',
    category: 'B1',
    specialization: 'техник по двигателям',
    requiredVehicle: 'LIFT',
    workSec: 1500,
    part: { name: 'блок управления зажиганием ВСУ' }
  },
  {
    id: 'fault_apu_inlet_door',
    name: 'Заклинивание створки воздухозаборника ВСУ',
    ataChapter: 'ATA49',
    category: 'B1',
    specialization: 'авиатехник',
    requiredVehicle: 'LIFT',
    workSec: 1200,
    part: null
  },

  // ---------------------------------------------------------------------------
  // ATA 34 — Навигация и пилотажные приборы
  // ---------------------------------------------------------------------------
  {
    id: 'fault_adiru_drift',
    name: 'Уход гироскопа инерциальной системы (ADIRU)',
    ataChapter: 'ATA34',
    category: 'B2',
    specialization: 'инженер по авионике',
    requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 1800,
    part: { name: 'блок инерциальной навигации (ADIRU)' }
  },
  {
    id: 'fault_display_flicker',
    name: 'Мерцание пилотажного дисплея (DU) в кабине',
    ataChapter: 'ATA34',
    category: 'B2',
    specialization: 'обработка замечаний экипажа',
    workSec: 900,
    part: { name: 'блок дисплея DU' }
  },
  {
    id: 'fault_radio_altimeter',
    name: 'Сбой радиовысотомера при заходе',
    ataChapter: 'ATA34',
    category: 'B2',
    specialization: 'инженер по авионике',
    requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 1200,
    part: null
  },
  {
    id: 'fault_pitot_heater',
    name: 'Отказ обогрева трубки ПВД',
    ataChapter: 'ATA34',
    category: 'B2',
    specialization: 'инженер по авионике',
    requiredVehicle: 'LIFT',
    workSec: 900,
    part: { name: 'приемник воздушного давления ПВД' }
  },

  // ---------------------------------------------------------------------------
  // ATA 24 — Электроснабжение и бортовая сеть
  // ---------------------------------------------------------------------------
  {
    id: 'fault_idg_oil_temp',
    name: 'Перегрев интегрального привод-генератора (IDG)',
    ataChapter: 'ATA24',
    category: 'B2',
    specialization: 'инженер по авионике',
    requiredVehicle: 'BORESCOPE_CART',
    workSec: 1500,
    part: { name: 'привод-генератор IDG' }
  },
  {
    id: 'fault_battery_charger',
    name: 'Сбой зарядного устройства аккумуляторных батарей',
    ataChapter: 'ATA24',
    category: 'B2',
    specialization: 'инженер по авионике',
    requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 900,
    part: null
  },
  {
    id: 'fault_fuel_refuel_panel',
    name: 'Сбой панели централизованной заправки топливом',
    ataChapter: 'ATA24',
    category: 'B2',
    specialization: 'заправка топливо/масло/кислород',
    requiredVehicle: 'FUEL_TRUCK',
    workSec: 1200,
    part: null
  },

  // ---------------------------------------------------------------------------
  // Общее / Резерв
  // ---------------------------------------------------------------------------
  {
    id: 'fault_other',
    name: 'Другое (неклассифицированное замечание экипажа)',
    ataChapter: 'ATA72',
    category: 'B1',
    specialization: 'обработка замечаний экипажа',
    workSec: 600,
    part: null
  }
];

export function getFaultById(id: string): FaultType | undefined {
  return FAULT_CATALOG.find(f => f.id === id);
}

export function getFaultsByAta(ataChapter: string): FaultType[] {
  return FAULT_CATALOG.filter(f => f.ataChapter === ataChapter);
}

/**
 * Поиск неисправности по текстовому запросу (название, ключевые слова)
 */
export function findFaultBySearch(query: string): FaultType | undefined {
  const q = query.trim().toLowerCase();
  if (!q) return undefined;
  const exact = FAULT_CATALOG.find(f =>
    f.name.toLowerCase().includes(q) ||
    f.id.toLowerCase().includes(q) ||
    f.specialization.toLowerCase().includes(q)
  );
  if (exact) return exact;

  const tokens = q.split(/\s+/).filter(w => w.length > 2).map(w => w.slice(0, 4));
  if (tokens.length > 0) {
    return FAULT_CATALOG.find(f => {
      const text = (f.name + ' ' + f.id + ' ' + f.specialization).toLowerCase();
      return tokens.every(t => text.includes(t));
    });
  }
  return undefined;
}
