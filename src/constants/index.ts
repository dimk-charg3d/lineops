/**
 * ============================================================================
 * КОНСТАНТЫ И НОРМАТИВНЫЕ ДАННЫЕ ОТО («LINEOPS» / SVO CONSTANTS)
 * ----------------------------------------------------------------------------
 * Содержит базовые топологические, операционные и экономические параметры:
 * - Метрические габариты летного поля Шереметьево (4000м х 2800м).
 * - Геометрические координаты терминалов B, C, D, E, F и ВПП.
 * - Каталог типовых дефектов по стандарту ATA Spec 100 с регламентным составом бригады.
 * - Нормативы скоростей техники и пешеходов.
 * - Демонстрационная ставка стоимости минуты простоя ВС (13 500 ₽/мин).
 * ============================================================================
 */

import { Facility, Stand, CategoryCode, CrewRequirement } from '../types/index';

// Реэкспорт для обратной совместимости
export type { CrewRequirement };

/** Метрические размеры летного поля перрона Шереметьево (в метрах) */
export const SVO_MAP_METERS = {
  width: 4000,
  height: 2800
};


// Шереметьево: модель по официальной схеме АО «МАШ» (терминалы, ВПП, стоянки, дороги, тоннель).
// Данные создают scripts/svo/extract_official.py и build.ts, подробности и допущения — в шапке svo/uuee.ts.
/** Версия модели: смена, сохранённая на другой модели, не восстанавливается — её координаты к этой карте не относятся */
export const SVO_SCHEME = 'mash-4-02-2025';
import { SVO_BUILDINGS, SVO_FACILITY_DEFS, SVO_NODE_DEFS, SVO_EDGE_DEFS, SVO_RUNWAY_MID_Y, SVO_STAND_GROUPS, SVO_BASE_POSTS, SVO_APRONS, SVO_TAXIWAYS, SVO_CONTEXT_BUILDINGS, SVO_STAND_GEOMS } from './svo/uuee';
export { SVO_BUILDINGS, SVO_RUNWAY_MID_Y, SVO_STAND_GROUPS, SVO_BASE_POSTS, SVO_APRONS, SVO_TAXIWAYS, SVO_CONTEXT_BUILDINGS, SVO_STAND_GEOMS };
export const SVO_FACILITIES = SVO_FACILITY_DEFS;
export const SVO_NODES = SVO_NODE_DEFS;
export const SVO_EDGES = SVO_EDGE_DEFS;

export const REAL_SVO_FACILITIES: Facility[] = SVO_FACILITIES.map(f => ({
  id: f.id,
  name: f.name,
  code: f.code,
  complex: f.y < SVO_RUNWAY_MID_Y ? 'NORTH' : 'SOUTH',
  x: f.x,
  y: f.y,
  type: f.type === 'HANGAR' ? 'HANGAR_BASE' : 'DUTY_STATION'
}));

export const SVO_STANDS: Stand[] = SVO_NODES.filter(n => n.type === 'STAND').map(s => ({
  id: s.id,
  label: s.label,
  complex: s.y < SVO_RUNWAY_MID_Y ? 'NORTH' : 'SOUTH',
  x: s.x,
  y: s.y,
  aircraftType: s.aircraftType || 'Airbus A320-200',
  airline: 'ПАО «Аэрофлот»'
}));

// Скорости машин — норматив (приказ Минтранса № 82, п. 17): по перрону 20 км/ч, в остальных
// зонах аэродрома 40 км/ч, у борта 5 км/ч. Смена 12 ч, 4 бригады (вакансии «Аэрофлот Техникс»
// в SVO). Пропорция квалификаций строго по эталону экспертов ПАО «Аэрофлот»: 3 : 6 : 2 (Cat A : B1 : B2).
// При смене в 44 человека: Cat A = 12, B1 = 24, B2 = 8.
export const REALISTIC_SVO_CONFIG = {
  totalWorkersInShift: 44,
  qualificationsRatio: {
    ENGINES_AIRFRAME: 6 / 11, // B1: ~54.55%
    AVIONICS: 2 / 11,         // B2: ~18.18%
    GENERAL_MECHANIC: 3 / 11  // Cat A: ~27.27%
  },
  availableVehicles: 20,
  reglamentMaxTimeMinutes: 15.0,
  speeds: {
    pedestrianKmH: 5.0,
    apronVehicleKmH: 20.0,
    interTerminalShuttleKmH: 40.0
  },
  penaltiesSec: {
    pedestrian: 0,
    apronVehicle: 10,
    interTerminalShuttle: 120
  }
};

export const TECHNICIAN_NAMES = [
  'Иванов А. В.', 'Петров С. И.', 'Сидоров М. Е.', 'Смирнов Д. А.', 'Кузнецов В. П.',
  'Попов Е. В.', 'Васильев Н. О.', 'Соколов И. К.', 'Михайлов А. Г.', 'Новиков П. Д.',
  'Федоров С. С.', 'Морозов А. И.', 'Волков В. В.', 'Алексеев Д. М.', 'Лебедев К. А.',
  'Семенов Р. Ю.', 'Егоров Л. Н.', 'Павлов Г. С.', 'Козлов Т. А.', 'Степанов О. В.',
  'Николаев Ю. П.', 'Орлов М. Д.', 'Андреев В. К.', 'Макаров И. С.', 'Никитин А. Е.',
  'Захаров Е. Л.', 'Зайцев П. А.', 'Соловьев Н. В.', 'Борисов Д. И.', 'Яковлев С. Г.',
  'Григорьев К. М.', 'Романов А. Т.', 'Воробьев Р. С.', 'Сергеев В. Н.', 'Кузьмин Ф. А.',
  'Фролов Г. В.', 'Александров Б. Е.', 'Дмитриев О. И.', 'Королев М. П.', 'Гусев Л. А.',
  'Киселев В. Р.', 'Ильин Д. С.', 'Максимов Е. О.', 'Поляков А. Н.', 'Сорокин И. Ю.'
];

// Каталог типов неисправностей ВС -> требуемая квалификация
// По стандарту ATA Specification 100 (главы 24/32/34/49/72).
// categoryCode — основная квалификация для диспетчера; requiredCrew — полный
// регламентный состав бригады для данной главы ATA (количество по каждой Cat).
export interface DefectType {
  id: string;
  name: string;
  ataLabel: string;
  categoryCode: CategoryCode;
  requiredCrew: CrewRequirement[];
  description: string;
}

export const DEFECT_TYPES: DefectType[] = [
  {
    id: 'ATA24', name: 'Электрическое питание / генераторы', ataLabel: 'ATA 24',
    categoryCode: 'B2', requiredCrew: [{ categoryCode: 'B2', count: 1 }],
    description: 'Бортовая сеть, ВСУ, генераторы — требуется B2 Авионика'
  },
  {
    id: 'ATA32', name: 'Шасси и тормоза', ataLabel: 'ATA 32',
    categoryCode: 'B1', requiredCrew: [{ categoryCode: 'B1', count: 1 }],
    description: 'Стойки, колеса, тормозная система — требуется B1 Механика'
  },
  {
    id: 'ATA34', name: 'Навигация и авионика', ataLabel: 'ATA 34',
    categoryCode: 'B2', requiredCrew: [{ categoryCode: 'B2', count: 1 }],
    description: 'Электроника, дисплеи, системы навигации — требуется B2 Авионика'
  },
  {
    id: 'ATA49', name: 'Аварийный ВСУ (APU Emergency)', ataLabel: 'ATA 49',
    categoryCode: 'B1', requiredCrew: [{ categoryCode: 'B1', count: 1 }, { categoryCode: 'A', count: 1 }],
    description: 'Вспомогательная силовая установка — требуется B1 + Cat A'
  },
  {
    id: 'ATA72', name: 'Работа двигателя', ataLabel: 'ATA 72',
    categoryCode: 'B1', requiredCrew: [{ categoryCode: 'B1', count: 2 }, { categoryCode: 'A', count: 1 }],
    description: 'Силовая установка, узлы крепления — требуется 2× B1 + Cat A'
  }
];

// Справочная стоимость простоя ВС (₽/мин) для экономического обоснования
// Значение настраиваемое — команда подставляет обоснованную оценку для ПАО «Аэрофлот».
// EUROCONTROL Standard Inputs (ed. 10, цены 2022): тактическая задержка у гейта до 30 мин — €45/мин
// (~90% всех задержек); средняя по всем задержкам — €166/мин. Курс — допущение 95 ₽/€.
export const AIRCRAFT_DOWNTIME_COST_PER_MIN = 45 * 95;
export const AIRCRAFT_DOWNTIME_COST_SOURCE = 'EUROCONTROL Standard Inputs, ed. 10: €45/мин (задержки у гейта < 30 мин), курс 95 ₽/€';

export const DEFAULT_CUSTOM_ELEMENTS = [
  { id: 'CUST-RWY-1', kind: 'RUNWAY' as const, label: 'ВПП 06L/24R', x: 50, y: 12, width: 76, height: 4 },
  { id: 'CUST-TERM-1', kind: 'TERMINAL' as const, label: 'Терминал А', x: 50, y: 26, width: 28, height: 8 },
  { id: 'CUST-PTO-1', kind: 'DUTY_STATION' as const, label: 'ПТО-1', x: 28, y: 64, width: 8, height: 6 },
  { id: 'CUST-PARK-1', kind: 'PARKING' as const, label: 'Автопарк спецтехники', x: 50, y: 68, width: 12, height: 6 },
  { id: 'CUST-HANG-1', kind: 'HANGAR' as const, label: 'Ангар ТОиР', x: 72, y: 64, width: 14, height: 7 },
  { id: 'CUST-ST-1', kind: 'STAND' as const, label: '101', aircraftType: 'Airbus A320-200', x: 18, y: 38, width: 7, height: 5 },
  { id: 'CUST-ST-2', kind: 'STAND' as const, label: '102', aircraftType: 'Boeing 737-800', x: 28, y: 38, width: 7, height: 5 },
  { id: 'CUST-ST-3', kind: 'STAND' as const, label: '103', aircraftType: 'МС-21-300', x: 40, y: 38, width: 7, height: 5 },
  { id: 'CUST-ST-4', kind: 'STAND' as const, label: '104', aircraftType: 'Superjet 100', x: 60, y: 38, width: 7, height: 5 },
  { id: 'CUST-ST-5', kind: 'STAND' as const, label: '105', aircraftType: 'Boeing 777-300ER', x: 72, y: 38, width: 7, height: 5 },
  { id: 'CUST-ST-6', kind: 'STAND' as const, label: '106', aircraftType: 'Airbus A320-200', x: 82, y: 38, width: 7, height: 5 }
];

export const DEFAULT_CUSTOM_CONNECTIONS = [
  { id: 'L-1', from: 'CUST-ST-1', to: 'CUST-ST-2', kind: 'ROAD' as const },
  { id: 'L-2', from: 'CUST-ST-2', to: 'CUST-ST-3', kind: 'ROAD' as const },
  { id: 'L-3', from: 'CUST-ST-3', to: 'CUST-ST-4', kind: 'ROAD' as const },
  { id: 'L-4', from: 'CUST-ST-4', to: 'CUST-ST-5', kind: 'ROAD' as const },
  { id: 'L-5', from: 'CUST-ST-5', to: 'CUST-ST-6', kind: 'ROAD' as const },
  { id: 'L-6', from: 'CUST-ST-2', to: 'CUST-PTO-1', kind: 'ROAD' as const },
  { id: 'L-7', from: 'CUST-ST-3', to: 'CUST-PARK-1', kind: 'ROAD' as const },
  { id: 'L-8', from: 'CUST-ST-4', to: 'CUST-PARK-1', kind: 'ROAD' as const },
  { id: 'L-9', from: 'CUST-ST-5', to: 'CUST-HANG-1', kind: 'ROAD' as const },
  { id: 'L-10', from: 'CUST-PTO-1', to: 'CUST-PARK-1', kind: 'ROAD' as const },
  { id: 'L-11', from: 'CUST-PARK-1', to: 'CUST-HANG-1', kind: 'ROAD' as const }
];

export * from './faultCatalog';
export * from './vdnkh';
