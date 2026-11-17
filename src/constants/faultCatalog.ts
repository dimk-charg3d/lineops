/**
 * ============================================================================
 * КАТАЛОГ НЕИСПРАВНОСТЕЙ, СПЕЦИАЛИЗАЦИЙ И СПЕЦТРАНСПОРТА (ОТО)
 * ----------------------------------------------------------------------------
 * Типовые дефекты оперативного ТО (Line Maintenance) узко- и широкофюзеляжных
 * ВС по главам ATA iSpec 2200 / Spec 100. Для каждой позиции заданы:
 *   - глава ATA и система (группа в интерфейсе);
 *   - приоритет: AOG — вылет невозможен и отложить нельзя, URGENT — устранить
 *     до вылета или отложить по MEL, ROUTINE — не влияет на вылет;
 *   - категория MEL, если дефект можно отложить (A/B/C/D);
 *   - состав бригады по категориям свидетельства (B1/B2/A) и специализация;
 *   - спецтранспорт, деталь ЗИП и норматив работ;
 *   - типовые выполненные работы — текст для записи в журнал ТО;
 *   - фраза для голосового распознавания.
 *
 * Категории MEL и составы бригад — обобщение типового MMEL/AMM для
 * семейства A320 и B737, а не выписка из документации конкретного эксплуатанта.
 *
 * Каждая позиция привязана к одной из пяти групп назначения DEFECT_TYPES:
 * группы используют бенчмарки и случайная генерация вызовов, поэтому
 * расширение каталога не меняет контрольные метрики.
 * ============================================================================
 */

import type { CustomFaultType, CategoryCode, CompanyAuthorization, CrewRequirement, TaskPart, TaskPriority, EngineerSpecialization, VehicleKind, MelCategory } from '../types';
export type { EngineerSpecialization, VehicleKind, MelCategory, CompanyAuthorization };

export const VEHICLE_KIND_LABELS: Record<VehicleKind, string> = {
  FUEL_TRUCK: 'ТЗА (топливозаправщик)',
  OIL_TRUCK: 'Маслозаправщик',
  LIFT: 'Автовышка (гидроподъёмник)',
  AVIONICS_TEST_SET: 'Лаборатория авионики (КПА)',
  BORESCOPE_CART: 'Тележка бороскопа',
  GPU: 'АПА (аэродромный источник питания)',
  NITROGEN_CART: 'Азотозарядная станция',
  HYDRAULIC_CART: 'Гидроустановка наземная',
  OXYGEN_CART: 'Кислородозарядная станция',
  WHEEL_CHANGE_TRUCK: 'Машина замены колёс (домкраты)',
  AIR_START_UNIT: 'Установка воздушного запуска (УВЗ)'
};

/** Главы ATA, встречающиеся в каталоге */
export const ATA_CHAPTER_NAMES: Record<string, string> = {
  '05': 'Внеплановые осмотры',
  '21': 'Кондиционирование',
  '22': 'Автопилот',
  '23': 'Связь',
  '24': 'Электроснабжение',
  '25': 'Оборудование и интерьер',
  '26': 'Противопожарная защита',
  '27': 'Управление полётом',
  '28': 'Топливная система',
  '29': 'Гидросистема',
  '30': 'Защита от обледенения и дождя',
  '31': 'Индикация и регистрация',
  '32': 'Шасси',
  '33': 'Освещение',
  '34': 'Навигация',
  '35': 'Кислородная система',
  '36': 'Пневмосистема',
  '38': 'Водоснабжение и удаление отходов',
  '49': 'ВСУ',
  '52': 'Двери',
  '56': 'Окна',
  '71': 'Силовая установка',
  '72': 'Двигатель',
  '73': 'Топливо и управление двигателем',
  '74': 'Зажигание',
  '77': 'Индикация двигателя',
  '78': 'Реверс тяги',
  '79': 'Маслосистема двигателя',
  '80': 'Запуск двигателя'
};

/** Срок устранения отложенного дефекта по категории MEL */
export const MEL_INTERVAL_LABEL: Record<MelCategory, string> = {
  A: 'срок по пункту MEL',
  B: '3 суток',
  C: '10 суток',
  D: '120 суток'
};

/** Системы ВС — группы каталога в интерфейсе диспетчера */
export interface FaultSystem {
  id: string;
  name: string;
  chapters: string[];
}

export const FAULT_SYSTEMS: FaultSystem[] = [
  { id: 'POWERPLANT', name: 'Двигатели и ВСУ', chapters: ['49', '71', '72', '73', '74', '77', '78', '79', '80'] },
  { id: 'GEAR', name: 'Шасси, тормоза, гидросистема', chapters: ['29', '32'] },
  { id: 'AIRFRAME', name: 'Планер и системы ВС', chapters: ['21', '25', '26', '27', '28', '30', '35', '36', '38', '52', '56'] },
  { id: 'ELECTRICAL', name: 'Электроснабжение и освещение', chapters: ['24', '33'] },
  { id: 'AVIONICS', name: 'Авионика, связь, навигация', chapters: ['22', '23', '31', '34'] },
  { id: 'INSPECTION', name: 'Внеплановые осмотры и прочее', chapters: ['05'] }
];

export interface FaultType {
  id: string;
  name: string;
  /** Глава ATA («32») */
  ata: string;
  /** Группа назначения из DEFECT_TYPES (ATA24/32/34/49/72) — для генерации и бенчмарков */
  defectId: string;
  /** Категория, чей специалист подписывает допуск к эксплуатации (CRS) */
  category: CategoryCode;
  specialization: EngineerSpecialization;
  priority: TaskPriority;
  /** Категория MEL, если дефект можно отложить; не задано — нельзя */
  mel?: MelCategory;
  requiredCrew: CrewRequirement[];
  requiredVehicle?: VehicleKind;
  /** Специальный допуск ФАП-285, требуемый для выполнения работы */
  requiredAuthorization?: CompanyAuthorization;
  workSec: number;
  part?: TaskPart | null;
  /** Комплект оснастки со склада ЗИП (возвращается после работ) */
  tool?: TaskPart | null;
  /** Типовые выполненные работы — для записи в журнал ТО */
  action: string;
  /** Бытовые слова и синонимы, по которым диспетчер ищет дефект («течь», «дымит», «лампочка») */
  keywords?: string;
  /** Голосовая фраза (распознавание диспетчерской команды) */
  voice?: RegExp;
}

/**
 * Правка позиции каталога. Пустое поле не меняется; null у необязательного
 * поля убирает его (спецтехника, MEL), null у part — «деталь не нужна».
 */
export interface FaultPatch {
  name?: string;
  ata?: string;
  category?: CategoryCode;
  priority?: TaskPriority;
  mel?: MelCategory | null;
  requiredCrew?: CrewRequirement[];
  requiredVehicle?: VehicleKind | null;
  requiredAuthorization?: CompanyAuthorization | null;
  workSec?: number;
  part?: TaskPart | null;
  action?: string;
  keywords?: string;
  specialization?: EngineerSpecialization;
  /** Скрыть позицию в форме вызова, не удаляя её из каталога */
  hidden?: boolean;
}

/** Позиция каталога без голосового шаблона: её можно сохранить в снимке смены */
export type FaultCatalogEntry = Omit<FaultType, 'defectId' | 'voice'>;

/**
 * Каталог смены: базовые позиции остаются в коде, изменения и добавленные типы
 * лежат в состоянии смены. На сервере у каждой смены свой каталог.
 */
export interface FaultCatalogState {
  /** id базовой позиции → изменённые поля */
  overrides: Record<string, FaultPatch>;
  /** Типы, добавленные начальником смены */
  custom: FaultCatalogEntry[];
}

export const EMPTY_FAULT_CATALOG: FaultCatalogState = { overrides: {}, custom: [] };

// Составы бригад
const B1: CrewRequirement[] = [{ categoryCode: 'B1', count: 1 }];
const B2: CrewRequirement[] = [{ categoryCode: 'B2', count: 1 }];
const A: CrewRequirement[] = [{ categoryCode: 'A', count: 1 }];
const B1_A: CrewRequirement[] = [{ categoryCode: 'B1', count: 1 }, { categoryCode: 'A', count: 1 }];
const B2_A: CrewRequirement[] = [{ categoryCode: 'B2', count: 1 }, { categoryCode: 'A', count: 1 }];
const B1_B2: CrewRequirement[] = [{ categoryCode: 'B1', count: 1 }, { categoryCode: 'B2', count: 1 }];
const B1x2_A: CrewRequirement[] = [{ categoryCode: 'B1', count: 2 }, { categoryCode: 'A', count: 1 }];

const POWERPLANT_CHAPTERS = new Set(['71', '72', '73', '74', '77', '78', '79', '80']);

/** Группа назначения DEFECT_TYPES по главе и категории */
export function dispatchGroupOf(ata: string, category: CategoryCode): string {
  if (ata === '49') return 'ATA49';
  if (POWERPLANT_CHAPTERS.has(ata)) return 'ATA72';
  if (category === 'B2') return ata === '24' || ata === '33' ? 'ATA24' : 'ATA34';
  return 'ATA32';
}

type RawFault = Omit<FaultType, 'defectId'>;

const RAW_CATALOG: RawFault[] = [
  // ---------------------------------------------------------------------------
  // Двигатели (ATA 71–80)
  // ---------------------------------------------------------------------------
  {
    id: 'fault_chip_detector',
    name: 'Стружка в маслофильтре двигателя',
    ata: '79', category: 'B1', specialization: 'техник по двигателям',
    priority: 'AOG', requiredCrew: B1_A, requiredVehicle: 'BORESCOPE_CART',
    workSec: 1800, part: { name: 'масляный фильтр и уплотнения' },
    action: 'Осмотр магнитной пробки, анализ стружки, замена фильтроэлемента. Опробование двигателя, повторный осмотр — стружки нет.',
    voice: /стружк.*(?:масл.*фильтр|фильтр)|маслофильтр.*стружк|чип.*детектор|chip.*detector/i
  },
  {
    id: 'fault_engine_oil_low',
    name: 'Долив масла в маслосистему двигателя',
    ata: '79', category: 'A', specialization: 'заправка топливо/масло/кислород',
    priority: 'URGENT', requiredCrew: A, requiredVehicle: 'OIL_TRUCK',
    workSec: 600, part: null,
    action: 'Долив масла до нормы по указателю уровня, осмотр на течь — течи нет.',
    voice: /долив.*масл.*двиг|долить.*масл.*двиг|масло.*двигател.*низк|уровень.*масла.*двиг/i
  },
  {
    id: 'fault_fan_blade_nick',
    name: 'Забоина лопатки вентилятора (FOD)',
    ata: '72', category: 'B1', specialization: 'инспектор целостности и герметичности',
    priority: 'AOG', requiredCrew: B1x2_A, requiredVehicle: 'BORESCOPE_CART',
    workSec: 1200, part: null,
    action: 'Замер забоины по пределам AMM, бороскопия первых ступеней компрессора. Забоина в пределах допуска, зачищена.',
    voice: /забоин.*лопатк|поврежден.*лопатк|вент.*лопатк|fod/i
  },
  {
    id: 'fault_engine_cowling_latch',
    name: 'Люфт замков капота двигателя',
    ata: '71', category: 'B1', specialization: 'авиатехник',
    priority: 'URGENT', requiredCrew: B1,
    workSec: 900, part: null,
    action: 'Регулировка натяжения замков капота вентилятора, проверка закрытия и фиксации.',
    voice: /замок.*капот|замк.*капот|люфт.*капот/i
  },
  {
    id: 'fault_thrust_reverser',
    name: 'Отказ датчика створок реверса тяги',
    ata: '78', category: 'B1', specialization: 'техник по двигателям',
    priority: 'URGENT', mel: 'C', requiredCrew: B1_A, requiredVehicle: 'LIFT',
    workSec: 1500, part: { name: 'концевой выключатель реверса' },
    action: 'Замена концевого выключателя створки реверса, проверка срабатывания реверса на земле.',
    voice: /створк.*реверс|датчик.*реверс/i
  },
  {
    id: 'fault_egt_overlimit',
    name: 'Заброс температуры газов (EGT) при запуске',
    ata: '77', category: 'B1', specialization: 'техник по двигателям',
    priority: 'AOG', requiredCrew: B1_B2, requiredVehicle: 'BORESCOPE_CART',
    workSec: 1800, part: null,
    action: 'Считывание данных блока управления двигателем, бороскопия горячей части. Заброс в пределах, разрешающих дальнейшую эксплуатацию.',
    voice: /заброс.*(?:температур|egt)|egt|температур.*газ/i
  },
  {
    id: 'fault_engine_vibration',
    name: 'Повышенная вибрация двигателя',
    ata: '77', category: 'B1', specialization: 'техник по двигателям',
    priority: 'URGENT', requiredCrew: B1_B2,
    workSec: 1500, part: null,
    action: 'Осмотр вентилятора и смазка замков лопаток, проверка датчика вибрации. Вибрация в норме на опробовании.',
    voice: /вибрац.*двиг|двиг.*вибрац|повышенн.*вибрац/i
  },
  {
    id: 'fault_start_valve',
    name: 'Отказ клапана стартера двигателя',
    ata: '80', category: 'B1', specialization: 'техник по двигателям',
    priority: 'URGENT', mel: 'C', requiredCrew: B1_A,
    workSec: 1500, part: { name: 'клапан воздушного стартера' },
    action: 'Замена клапана воздушного стартера, проверка запуска двигателя.',
    voice: /клапан.*стартер|стартер.*клапан|не запускается двигатель/i
  },
  {
    id: 'fault_ignition',
    name: 'Отказ системы зажигания двигателя (свеча)',
    ata: '74', category: 'B1', specialization: 'техник по двигателям',
    priority: 'URGENT', mel: 'C', requiredCrew: B1,
    workSec: 1200, part: { name: 'свеча зажигания' },
    action: 'Замена свечи зажигания, проверка обоих каналов зажигания.',
    voice: /зажиган|свеч/i
  },
  {
    id: 'fault_fuel_filter_clog',
    name: 'Засорение топливного фильтра двигателя',
    ata: '73', category: 'B1', specialization: 'техник по двигателям',
    priority: 'URGENT', requiredCrew: B1,
    workSec: 1500, part: { name: 'фильтроэлемент топливного фильтра' },
    action: 'Замена фильтроэлемента топливного фильтра, осмотр на загрязнение, опробование — сигнализация не повторилась.',
    voice: /топливн.*фильтр|засор.*фильтр/i
  },

  // ---------------------------------------------------------------------------
  // ВСУ (ATA 49) и пневмосистема (ATA 36)
  // ---------------------------------------------------------------------------
  {
    id: 'fault_apu_oil_low',
    name: 'Низкий уровень масла ВСУ (APU)',
    ata: '49', category: 'A', specialization: 'заправка топливо/масло/кислород',
    priority: 'URGENT', requiredCrew: A, requiredVehicle: 'OIL_TRUCK',
    workSec: 600, part: null,
    action: 'Долив масла в бак ВСУ до нормы, осмотр на течь — течи нет.',
    voice: /масл.*(?:всу|apu)|уровень.*масл.*(?:всу|apu)/i
  },
  {
    id: 'fault_apu_start_fail',
    name: 'Срыв повторного запуска ВСУ',
    ata: '49', category: 'B1', specialization: 'техник по двигателям',
    priority: 'URGENT', mel: 'C', requiredCrew: B1_A, requiredVehicle: 'LIFT',
    workSec: 1500, part: { name: 'блок управления зажиганием ВСУ' },
    action: 'Считывание кодов блока управления ВСУ, замена блока зажигания, три успешных запуска.',
    voice: /(?:срыв|сбой|отказ).*запуск.*(?:всу|apu)|(?:всу|apu).*(?:не запускается|не стартует)/i
  },
  {
    id: 'fault_apu_inlet_door',
    name: 'Заклинивание створки воздухозаборника ВСУ',
    ata: '49', category: 'B1', specialization: 'авиатехник',
    priority: 'URGENT', mel: 'C', requiredCrew: B1_A, requiredVehicle: 'LIFT',
    workSec: 1200, part: null,
    action: 'Осмотр привода створки, очистка и смазка направляющих, проверка открытия и закрытия.',
    voice: /воздухозаборник.*(?:всу|apu)|створк.*(?:всу|apu)/i
  },
  {
    id: 'fault_apu_bleed',
    name: 'Отказ отбора воздуха от ВСУ (APU BLEED)',
    ata: '36', category: 'B1', specialization: 'техник по двигателям',
    priority: 'URGENT', mel: 'C', requiredCrew: B1, requiredVehicle: 'AIR_START_UNIT',
    workSec: 1200, part: { name: 'клапан отбора воздуха ВСУ' },
    action: 'Запуск двигателей от наземной установки воздушного запуска, замена клапана отбора воздуха ВСУ, проверка подачи.',
    voice: /отбор.*воздух.*(?:всу|apu)|apu bleed/i
  },
  {
    id: 'fault_engine_bleed',
    name: 'Отказ клапана отбора воздуха от двигателя',
    ata: '36', category: 'B1', specialization: 'техник по двигателям',
    priority: 'URGENT', mel: 'C', requiredCrew: B1,
    workSec: 1500, part: { name: 'клапан регулирования давления отбора' },
    action: 'Замена клапана регулирования давления, проверка системы отбора на опробовании.',
    voice: /отбор.*воздух.*двиг|bleed/i
  },

  // ---------------------------------------------------------------------------
  // Шасси и тормоза (ATA 32)
  // ---------------------------------------------------------------------------
  {
    id: 'fault_tire_pressure',
    name: 'Падение давления в шинах основной стойки',
    ata: '32', category: 'A', specialization: 'авиатехник',
    priority: 'URGENT', requiredCrew: A, requiredVehicle: 'NITROGEN_CART',
    workSec: 600, part: null,
    action: 'Замер давления, дозарядка шин азотом до нормы, осмотр на порезы и утечку — норма.',
    keywords: 'спустило спущено колесо шина давление подкачать низкое',
    voice: /давлен.*шин|давлен.*колес|подкач.*шин|подкач.*колес|спустил.*колес/i
  },
  {
    id: 'fault_brake_wear',
    name: 'Предельный износ индикатора пакета тормозов',
    ata: '32', category: 'B1', specialization: 'авиатехник',
    priority: 'URGENT', requiredCrew: B1_A, requiredVehicle: 'WHEEL_CHANGE_TRUCK',
    workSec: 1800, part: { name: 'колесно-тормозной агрегат' },
    action: 'Замена тормоза в сборе с колесом, проверка торможения и герметичности.',
    voice: /износ.*тормоз|пакет.*тормоз|индикатор.*тормоз/i
  },
  {
    id: 'fault_tire_cut',
    name: 'Порез протектора шины сверх нормы',
    ata: '32', category: 'B1', specialization: 'авиатехник',
    priority: 'AOG', requiredCrew: B1_A, requiredVehicle: 'WHEEL_CHANGE_TRUCK',
    workSec: 1800, part: { name: 'колесо в сборе с шиной' },
    action: 'Замена колеса в сборе, затяжка гайки, контровка, проверка давления.',
    keywords: 'пробита пробило прокол порез разрыв лопнула шина колесо протектор',
    voice: /порез.*(?:шин|протектор)|замен.*колес|износ.*шин/i
  },
  {
    id: 'fault_gear_door_seal',
    name: 'Повреждение уплотнения створок шасси',
    ata: '32', category: 'B1', specialization: 'инспектор целостности и герметичности',
    priority: 'ROUTINE', mel: 'D', requiredCrew: B1,
    workSec: 900, part: null,
    action: 'Осмотр уплотнения по пределам повреждений, временный ремонт.',
    voice: /уплотнен.*створок.*шасси|герметич.*створок.*шасси/i
  },
  {
    id: 'fault_hydraulic_leak_gear',
    name: 'Течь гидравлики стойки шасси',
    ata: '32', category: 'B1', specialization: 'инспектор целостности и герметичности',
    priority: 'URGENT', requiredCrew: B1, requiredVehicle: 'HYDRAULIC_CART',
    workSec: 1200, part: { name: 'комплект уплотнительных колец' },
    action: 'Замена уплотнений, проверка на герметичность под давлением от наземной гидроустановки — течи нет.',
    voice: /течь.*гидравлик|утечк.*гидравлик/i
  },
  {
    id: 'fault_strut_servicing',
    name: 'Просадка амортстойки шасси',
    ata: '32', category: 'B1', specialization: 'заправка топливо/масло/кислород',
    priority: 'URGENT', requiredCrew: B1, requiredVehicle: 'NITROGEN_CART',
    workSec: 1200, part: null,
    action: 'Замер выхода штока, дозарядка амортстойки азотом по графику AMM.',
    voice: /просадк.*(?:стойк|аморт)|амортстойк|выход.*шток/i
  },
  {
    id: 'fault_nose_steering',
    name: 'Отказ управления передней стойкой',
    ata: '32', category: 'B1', specialization: 'авиатехник',
    priority: 'AOG', requiredCrew: B1_B2, requiredVehicle: 'HYDRAULIC_CART',
    workSec: 1800, part: null,
    action: 'Поиск отказа по кодам блока шасси, проверка управления передней стойкой от наземной гидроустановки.',
    voice: /передн.*стойк|разворот.*колес|steering/i
  },
  {
    id: 'fault_brake_temp',
    name: 'Отказ датчика температуры тормоза',
    ata: '32', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2,
    workSec: 900, part: { name: 'датчик температуры тормоза' },
    action: 'Замена датчика температуры тормоза, проверка индикации в кабине.',
    voice: /температур.*тормоз|перегрев.*тормоз/i
  },
  {
    id: 'fault_antiskid',
    name: 'Отказ системы антиюза',
    ata: '32', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2,
    workSec: 1200, part: { name: 'тахометрический датчик колеса' },
    action: 'Тест системы торможения, замена тахометрического датчика колеса.',
    voice: /антиюз|anti.?skid/i
  },
  {
    id: 'fault_gear_proximity',
    name: 'Сбой датчика положения шасси',
    ata: '32', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2,
    workSec: 900, part: { name: 'датчик приближения' },
    action: 'Регулировка зазора датчика приближения, тест блока управления шасси.',
    voice: /датчик.*(?:положени|выпуск).*шасси|концевик.*шасси/i
  },

  // ---------------------------------------------------------------------------
  // Гидросистема (ATA 29)
  // ---------------------------------------------------------------------------
  {
    id: 'fault_hyd_pump',
    name: 'Отказ гидронасоса с приводом от двигателя',
    ata: '29', category: 'B1', specialization: 'авиатехник',
    priority: 'AOG', requiredCrew: B1_A, requiredVehicle: 'HYDRAULIC_CART',
    workSec: 1800, part: { name: 'гидронасос двигателя' },
    action: 'Замена гидронасоса, удаление воздуха из системы, проверка давления и герметичности.',
    voice: /гидронасос|насос.*гидро/i
  },
  {
    id: 'fault_hyd_low_level',
    name: 'Низкий уровень жидкости в гидробаке',
    ata: '29', category: 'A', specialization: 'заправка топливо/масло/кислород',
    priority: 'URGENT', requiredCrew: A, requiredVehicle: 'HYDRAULIC_CART',
    workSec: 600, part: null,
    action: 'Дозаправка гидробака до нормы, осмотр системы на течь — течи нет.',
    voice: /уровень.*гидро|гидробак|долив.*гидр/i
  },

  // ---------------------------------------------------------------------------
  // Управление полётом (ATA 27)
  // ---------------------------------------------------------------------------
  {
    id: 'fault_flaps',
    name: 'Отказ механизации крыла (закрылки/предкрылки)',
    ata: '27', category: 'B1', specialization: 'авиатехник',
    priority: 'AOG', requiredCrew: B1_B2, requiredVehicle: 'LIFT',
    workSec: 1800, part: null,
    action: 'Считывание кодов блока управления механизацией, осмотр трансмиссии, проверка выпуска и уборки.',
    voice: /закрылк|предкрылк|механизац/i
  },
  {
    id: 'fault_spoiler',
    name: 'Отказ интерцептора',
    ata: '27', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B1_B2, requiredVehicle: 'LIFT',
    workSec: 1500, part: { name: 'сервопривод интерцептора' },
    action: 'Замена сервопривода интерцептора, проверка отклонения от органов управления.',
    voice: /интерцептор|спойлер/i
  },

  // ---------------------------------------------------------------------------
  // Топливная система (ATA 28)
  // ---------------------------------------------------------------------------
  {
    id: 'fault_fuel_refuel_panel',
    name: 'Сбой панели централизованной заправки топливом',
    ata: '28', category: 'B2', specialization: 'заправка топливо/масло/кислород',
    priority: 'URGENT', mel: 'C', requiredCrew: B2, requiredVehicle: 'FUEL_TRUCK',
    workSec: 1200, part: null,
    action: 'Проверка панели заправки, контрольная заправка с ТЗА, сверка количества топлива.',
    voice: /панел.*заправк|заправк.*топлив/i
  },
  {
    id: 'fault_fuel_leak',
    name: 'Течь топлива из-под панели крыла',
    ata: '28', category: 'B1', specialization: 'инспектор целостности и герметичности',
    priority: 'AOG', requiredCrew: B1_A,
    workSec: 1800, part: { name: 'уплотнение лючка топливного бака' },
    action: 'Классификация течи по AMM, замена уплотнения лючка, проверка на герметичность.',
    voice: /течь.*топлив|утечк.*топлив|подтекан.*топлив/i
  },
  {
    id: 'fault_fuel_pump',
    name: 'Отказ подкачивающего насоса топливного бака',
    ata: '28', category: 'B1', specialization: 'авиатехник',
    priority: 'URGENT', mel: 'C', requiredCrew: B1_B2,
    workSec: 1500, part: { name: 'подкачивающий насос' },
    action: 'Замена подкачивающего насоса, проверка давления и сигнализации.',
    voice: /подкачива|топливн.*насос/i
  },
  {
    id: 'fault_fuel_quantity',
    name: 'Сбой индикации количества топлива',
    ata: '28', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 1200, part: null,
    action: 'Тест системы измерения топлива, проверка датчиков с КПА, сверка с замером.',
    voice: /количеств.*топлив|топливомер/i
  },

  // ---------------------------------------------------------------------------
  // Кондиционирование (ATA 21)
  // ---------------------------------------------------------------------------
  {
    id: 'fault_pack',
    name: 'Отказ установки кондиционирования (PACK)',
    ata: '21', category: 'B1', specialization: 'авиатехник',
    priority: 'URGENT', mel: 'C', requiredCrew: B1_B2,
    workSec: 1500, part: { name: 'клапан регулирования расхода' },
    action: 'Тест системы кондиционирования, замена клапана регулирования расхода.',
    voice: /кондицион|pack/i
  },
  {
    id: 'fault_cabin_pressure',
    name: 'Отказ регулятора давления в кабине',
    ata: '21', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 1200, part: { name: 'блок регулирования давления' },
    action: 'Замена блока регулирования давления, тест системы герметизации.',
    voice: /давлен.*(?:кабин|салон)|герметизац|наддув/i
  },
  {
    id: 'fault_avionics_vent',
    name: 'Отказ вентиляции отсека авионики',
    ata: '21', category: 'B2', specialization: 'инженер по авионике',
    priority: 'AOG', requiredCrew: B2,
    workSec: 900, part: { name: 'вентилятор охлаждения авионики' },
    action: 'Замена вентилятора охлаждения, проверка системы вентиляции отсека.',
    voice: /вентиляц.*авионик|охлажден.*авионик/i
  },

  // ---------------------------------------------------------------------------
  // Противопожарная защита (ATA 26)
  // ---------------------------------------------------------------------------
  {
    id: 'fault_fire_loop',
    name: 'Неисправность контура пожарной сигнализации двигателя',
    ata: '26', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 1200, part: null,
    action: 'Проверка сопротивления контура, очистка разъёмов, тест сигнализации — норма.',
    voice: /пожарн.*сигнал|контур.*пожар|fire.*loop/i
  },
  {
    id: 'fault_extinguisher',
    name: 'Низкое давление в огнетушителе двигателя',
    ata: '26', category: 'B1', specialization: 'авиатехник',
    priority: 'AOG', requiredCrew: B1_B2,
    workSec: 1500, part: { name: 'баллон огнетушителя' },
    action: 'Замена баллона огнетушителя, проверка пиропатрона и цепи сигнализации.',
    voice: /огнетушител/i
  },
  {
    id: 'fault_lav_smoke',
    name: 'Ложное срабатывание датчика дыма в туалете',
    ata: '26', category: 'B2', specialization: 'обработка замечаний экипажа',
    priority: 'URGENT', mel: 'A', requiredCrew: B2,
    workSec: 900, part: { name: 'датчик дыма' },
    action: 'Тест датчика дыма, замена датчика, проверка сигнализации в кабине.',
    voice: /датчик.*дым|дым.*туалет/i
  },

  // ---------------------------------------------------------------------------
  // Защита от обледенения и дождя (ATA 30)
  // ---------------------------------------------------------------------------
  {
    id: 'fault_pitot_heater',
    name: 'Отказ обогрева трубки ПВД',
    ata: '30', category: 'B2', specialization: 'инженер по авионике',
    priority: 'AOG', requiredCrew: B2, requiredVehicle: 'LIFT',
    workSec: 900, part: { name: 'приемник воздушного давления ПВД' },
    action: 'Замена приёмника воздушного давления, проверка обогрева и герметичности линий.',
    voice: /обогрев.*пвд|трубк.*пвд|обогрев.*трубк/i
  },
  {
    id: 'fault_window_heat',
    name: 'Отказ обогрева лобового стекла',
    ata: '30', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2,
    workSec: 900, part: { name: 'блок управления обогревом стёкол' },
    action: 'Замена блока управления обогревом, проверка обогрева стекла.',
    voice: /обогрев.*стекл/i
  },
  {
    id: 'fault_wing_anti_ice',
    name: 'Отказ клапана противообледенительной системы крыла',
    ata: '30', category: 'B1', specialization: 'авиатехник',
    priority: 'URGENT', mel: 'C', requiredCrew: B1,
    workSec: 1200, part: { name: 'клапан ПОС крыла' },
    action: 'Замена клапана ПОС крыла, проверка открытия по сигнализации.',
    voice: /обледен|(?<![а-яё])пос(?![а-яё])|anti.?ice/i
  },
  {
    id: 'fault_wiper',
    name: 'Отказ стеклоочистителя кабины экипажа',
    ata: '30', category: 'B1', specialization: 'обработка замечаний экипажа',
    priority: 'ROUTINE', mel: 'C', requiredCrew: B1,
    workSec: 900, part: { name: 'щётка стеклоочистителя' },
    action: 'Замена щётки и регулировка прижатия, проверка работы на всех режимах.',
    voice: /стеклоочистител|дворник/i
  },

  // ---------------------------------------------------------------------------
  // Кислородная система (ATA 35)
  // ---------------------------------------------------------------------------
  {
    id: 'fault_crew_oxygen',
    name: 'Низкое давление кислорода экипажа',
    ata: '35', category: 'B1', specialization: 'заправка топливо/масло/кислород',
    priority: 'AOG', requiredCrew: B1, requiredVehicle: 'OXYGEN_CART',
    workSec: 900, part: null,
    action: 'Дозарядка баллона кислорода экипажа до нормы с поправкой на температуру, проверка на утечку.',
    voice: /кислород.*экипаж|давлен.*кислород|зарядк.*кислород/i
  },
  {
    id: 'fault_pax_oxygen_mask',
    name: 'Выпадение кислородной маски пассажира',
    ata: '35', category: 'A', specialization: 'обработка замечаний экипажа',
    priority: 'ROUTINE', mel: 'C', requiredCrew: A,
    workSec: 600, part: null,
    action: 'Укладка маски, проверка замка контейнера.',
    voice: /кислородн.*маск|маск.*выпал/i
  },

  // ---------------------------------------------------------------------------
  // Двери, окна, интерьер, водоснабжение (ATA 25, 38, 52, 56)
  // ---------------------------------------------------------------------------
  {
    id: 'fault_cargo_door',
    name: 'Отказ привода грузового люка',
    ata: '52', category: 'B1', specialization: 'авиатехник',
    priority: 'AOG', requiredCrew: B1_B2, requiredVehicle: 'HYDRAULIC_CART',
    workSec: 1800, part: null,
    action: 'Открытие люка от ручного насоса, поиск отказа в цепи управления, проверка работы привода.',
    voice: /грузов.*люк|багажн.*люк|cargo/i
  },
  {
    id: 'fault_door_seal',
    name: 'Повреждение уплотнения пассажирской двери',
    ata: '52', category: 'B1', specialization: 'инспектор целостности и герметичности',
    priority: 'URGENT', requiredCrew: B1,
    workSec: 1200, part: { name: 'уплотнение двери' },
    action: 'Замена уплотнения двери, проверка закрытия и сигнализации.',
    voice: /уплотнен.*двер|двер.*свист/i
  },
  {
    id: 'fault_slide_pressure',
    name: 'Низкое давление в баллоне аварийного трапа',
    ata: '25', category: 'B1', specialization: 'инспектор целостности и герметичности',
    priority: 'URGENT', mel: 'A', requiredCrew: B1,
    workSec: 1500, part: { name: 'надувной трап с баллоном' },
    action: 'Замена трапа в сборе, проверка давления баллона и взведения.',
    voice: /трап|аварийн.*выход/i
  },
  {
    id: 'fault_windshield_crack',
    name: 'Трещина наружного слоя лобового стекла',
    ata: '56', category: 'B1', specialization: 'инспектор целостности и герметичности',
    priority: 'URGENT', requiredCrew: B1, requiredVehicle: 'LIFT',
    workSec: 1200, part: null,
    action: 'Осмотр трещины по пределам AMM: наружный неконструкционный слой, эксплуатация разрешена, назначен повторный осмотр.',
    voice: /трещин.*стекл|лобов.*стекл/i
  },
  {
    id: 'fault_pax_seat',
    name: 'Неисправность пассажирского кресла',
    ata: '25', category: 'A', specialization: 'обработка замечаний экипажа',
    priority: 'ROUTINE', mel: 'C', requiredCrew: A,
    workSec: 600, part: null,
    action: 'Регулировка механизма откидывания спинки и замка ремня.',
    voice: /кресл|ремень.*безопас/i
  },
  {
    id: 'fault_galley_oven',
    name: 'Отказ печи на кухне',
    ata: '25', category: 'B2', specialization: 'обработка замечаний экипажа',
    priority: 'ROUTINE', mel: 'D', requiredCrew: B2,
    workSec: 900, part: null,
    action: 'Проверка цепи питания кухни, сброс защиты; печь работает.',
    voice: /печ.*кухн|кухн|galley/i
  },
  {
    id: 'fault_water_leak',
    name: 'Течь в системе водоснабжения',
    ata: '38', category: 'B1', specialization: 'авиатехник',
    priority: 'ROUTINE', mel: 'C', requiredCrew: B1,
    workSec: 900, part: null,
    action: 'Подтяжка соединения трубопровода, проверка под давлением — течи нет.',
    voice: /течь.*вод|водоснабж/i
  },
  {
    id: 'fault_vacuum_toilet',
    name: 'Отказ вакуумного туалета',
    ata: '38', category: 'B1', specialization: 'обработка замечаний экипажа',
    priority: 'ROUTINE', mel: 'C', requiredCrew: B1,
    workSec: 900, part: null,
    action: 'Очистка клапана смыва, проверка работы вакуумной системы.',
    voice: /туалет|унитаз|смыв/i
  },

  // ---------------------------------------------------------------------------
  // Электроснабжение (ATA 24) и освещение (ATA 33)
  // ---------------------------------------------------------------------------
  {
    id: 'fault_idg_oil_temp',
    name: 'Перегрев интегрального привод-генератора (IDG)',
    ata: '24', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B1_B2,
    workSec: 1500, part: { name: 'привод-генератор IDG' },
    action: 'Проверка уровня масла IDG и кодов блока управления генератором, замена IDG, проверка под нагрузкой.',
    voice: /перегрев.*idg|генератор.*idg|idg/i
  },
  {
    id: 'fault_battery_charger',
    name: 'Сбой зарядного устройства аккумуляторных батарей',
    ata: '24', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', requiredCrew: B2, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 900, part: null,
    action: 'Тест зарядного устройства с КПА, проверка напряжения батарей — норма.',
    voice: /зарядн.*устройств|аккумулятор|акб/i
  },
  {
    id: 'fault_apu_generator',
    name: 'Отказ генератора ВСУ',
    ata: '24', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2, requiredVehicle: 'GPU',
    workSec: 1200, part: { name: 'генератор ВСУ' },
    action: 'Питание борта от АПА, замена генератора ВСУ, проверка параметров под нагрузкой.',
    voice: /генератор.*(?:всу|apu)/i
  },
  {
    id: 'fault_ext_power',
    name: 'Неисправность разъёма наземного питания',
    ata: '24', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', requiredCrew: B2, requiredVehicle: 'GPU',
    workSec: 900, part: { name: 'разъём наземного питания' },
    action: 'Замена разъёма, проверка подключения и параметров питания от АПА.',
    voice: /наземн.*питан|разъ[её]м.*питан|(?<![а-яё])апа(?![а-яё])/i
  },
  {
    id: 'fault_tru',
    name: 'Отказ выпрямительного блока',
    ata: '24', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2, requiredVehicle: 'GPU',
    workSec: 1200, part: { name: 'выпрямительный блок' },
    action: 'Замена выпрямительного блока, проверка напряжения шин постоянного тока.',
    voice: /выпрямит/i
  },
  {
    id: 'fault_nav_light',
    name: 'Не горит аэронавигационный огонь',
    ata: '33', category: 'A', specialization: 'авиатехник',
    priority: 'URGENT', requiredCrew: A, requiredVehicle: 'LIFT',
    workSec: 600, part: { name: 'лампа АНО' },
    action: 'Замена лампы аэронавигационного огня, проверка работы.',
    voice: /аэронавигационн|(?<![а-яё])ано(?![а-яё])|навигационн.*огн/i
  },
  {
    id: 'fault_beacon',
    name: 'Отказ проблескового маяка',
    ata: '33', category: 'B2', specialization: 'инженер по авионике',
    priority: 'AOG', requiredCrew: B2, requiredVehicle: 'LIFT',
    workSec: 900, part: { name: 'проблесковый маяк' },
    action: 'Замена проблескового маяка, проверка работы.',
    voice: /маяк/i
  },
  {
    id: 'fault_landing_light',
    name: 'Отказ посадочной фары',
    ata: '33', category: 'B2', specialization: 'инженер по авионике',
    priority: 'ROUTINE', mel: 'C', requiredCrew: B2,
    workSec: 900, part: { name: 'посадочная фара' },
    action: 'Замена лампы посадочной фары, проверка выпуска и включения.',
    voice: /(?<![а-яё])фар[аыу]/i
  },
  {
    id: 'fault_cabin_light',
    name: 'Отказ освещения секции салона',
    ata: '33', category: 'B2', specialization: 'обработка замечаний экипажа',
    priority: 'ROUTINE', mel: 'D', requiredCrew: B2,
    workSec: 600, part: null,
    action: 'Проверка цепи, замена балласта светильника.',
    voice: /освещен.*салон|свет.*салон/i
  },

  // ---------------------------------------------------------------------------
  // Авионика, связь, навигация (ATA 22, 23, 31, 34)
  // ---------------------------------------------------------------------------
  {
    id: 'fault_adiru_drift',
    name: 'Уход гироскопа инерциальной системы (ADIRU)',
    ata: '34', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 1800, part: { name: 'блок инерциальной навигации (ADIRU)' },
    action: 'Замена блока инерциальной навигации, выставка и тест системы.',
    voice: /адиру|adiru|уход.*гироскоп|инерциальн/i
  },
  {
    id: 'fault_display_flicker',
    name: 'Мерцание пилотажного дисплея (DU) в кабине',
    ata: '31', category: 'B2', specialization: 'обработка замечаний экипажа',
    priority: 'URGENT', mel: 'C', requiredCrew: B2,
    workSec: 900, part: { name: 'блок дисплея DU' },
    action: 'Перестановка дисплеев для локализации, замена блока DU, тест индикации.',
    voice: /сбой.*индикац|мерцан.*диспле|мерцан.*du|сбой.*диспле/i
  },
  {
    id: 'fault_radio_altimeter',
    name: 'Сбой радиовысотомера при заходе',
    ata: '34', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 1200, part: null,
    action: 'Проверка антенн и фидеров, тест радиовысотомера с КПА — норма.',
    voice: /радиовысотомер/i
  },
  {
    id: 'fault_weather_radar',
    name: 'Отказ метеорадиолокатора',
    ata: '34', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2_A, requiredVehicle: 'LIFT',
    workSec: 1500, part: { name: 'приёмопередатчик метеорадара' },
    action: 'Открытие обтекателя, замена приёмопередатчика метеорадара, тест.',
    voice: /метеорад|радар/i
  },
  {
    id: 'fault_tcas',
    name: 'Отказ системы предупреждения столкновений (TCAS)',
    ata: '34', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'A', requiredCrew: B2, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 1200, part: { name: 'блок TCAS' },
    action: 'Замена блока TCAS, тест системы с КПА.',
    voice: /tcas|предупрежден.*столкновен/i
  },
  {
    id: 'fault_transponder',
    name: 'Отказ ответчика УВД',
    ata: '34', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 1200, part: { name: 'ответчик УВД' },
    action: 'Замена ответчика, проверка режимов с КПА.',
    voice: /ответчик|транспондер|xpdr/i
  },
  {
    id: 'fault_ils',
    name: 'Сбой курсо-глиссадного приёмника (ILS)',
    ata: '34', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 1200, part: null,
    action: 'Проверка антенны и разъёмов, тест приёмника с КПА — норма.',
    voice: /ils|курсо.?глиссад|глиссад/i
  },
  {
    id: 'fault_vhf',
    name: 'Отказ УКВ-радиостанции',
    ata: '23', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 900, part: { name: 'УКВ-радиостанция' },
    action: 'Замена радиостанции, проверка связи на всех каналах.',
    voice: /радиостанц|(?<![а-яё])укв|vhf|(?<![а-яё])связь/i
  },
  {
    id: 'fault_autopilot',
    name: 'Самопроизвольное отключение автопилота',
    ata: '22', category: 'B2', specialization: 'обработка замечаний экипажа',
    priority: 'URGENT', mel: 'C', requiredCrew: B2, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 1500, part: null,
    action: 'Считывание отказов вычислителя автопилота, тест системы — отказ не подтвердился.',
    voice: /автопилот/i
  },
  {
    id: 'fault_fdr',
    name: 'Отказ бортового регистратора полётных данных',
    ata: '31', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'A', requiredCrew: B2,
    workSec: 1200, part: { name: 'регистратор полётных данных' },
    action: 'Замена регистратора, проверка записи параметров.',
    voice: /регистратор|черн.*ящик/i
  },

  // ---------------------------------------------------------------------------
  // Внеплановые осмотры (ATA 05) и прочее
  // ---------------------------------------------------------------------------
  {
    id: 'fault_bird_strike',
    name: 'Столкновение с птицей — внеплановый осмотр',
    ata: '05', category: 'B1', specialization: 'инспектор целостности и герметичности',
    priority: 'AOG', requiredCrew: B1_A, requiredVehicle: 'BORESCOPE_CART',
    workSec: 1800, part: null,
    action: 'Осмотр мест попадания, бороскопия двигателя. Повреждений сверх допуска нет.',
    voice: /птиц|bird/i
  },
  {
    id: 'fault_hard_landing',
    name: 'Грубая посадка — внеплановый осмотр',
    ata: '05', category: 'B1', specialization: 'инспектор целостности и герметичности',
    priority: 'AOG', requiredCrew: B1_B2, requiredVehicle: 'LIFT',
    workSec: 2400, part: null,
    action: 'Анализ перегрузки по данным регистратора, осмотр по первой фазе программы AMM — повреждений нет.',
    voice: /груб.*посадк|hard.*landing/i
  },
  {
    id: 'fault_lightning_strike',
    name: 'Попадание молнии — внеплановый осмотр',
    ata: '05', category: 'B1', specialization: 'инспектор целостности и герметичности',
    priority: 'AOG', requiredCrew: B1_B2, requiredVehicle: 'LIFT',
    workSec: 2400, part: null,
    action: 'Осмотр точек входа и выхода разряда, проверка разрядников и навигационного оборудования — допуск по AMM.',
    voice: /молни/i
  },
  // ---------------------------------------------------------------------------
  // Расширение каталога: типовые поломки линейного ТО (поиск по ключевым словам)
  // ---------------------------------------------------------------------------
  // Двигатели и ВСУ
  {
    id: 'fault_oil_pressure_low',
    name: 'Низкое давление масла двигателя',
    ata: '79', category: 'B1', specialization: 'техник по двигателям',
    priority: 'AOG', requiredCrew: B1_A, requiredVehicle: 'BORESCOPE_CART',
    workSec: 2100, part: { name: 'датчик давления масла' },
    action: 'Проверка датчика и магистрали, замена датчика давления масла, опробование двигателя — давление в норме.',
    keywords: 'масло давление падает лампа красная oil pressure'
  },
  {
    id: 'fault_oil_temp_high',
    name: 'Высокая температура масла двигателя',
    ata: '79', category: 'B1', specialization: 'техник по двигателям',
    priority: 'URGENT', requiredCrew: B1_A,
    workSec: 1500, part: null,
    action: 'Проверка датчика температуры, топливо-масляного радиатора и уровня масла. Опробование — температура в норме.',
    keywords: 'перегрев масла греется горячее oil temp'
  },
  {
    id: 'fault_oil_cooler_leak',
    name: 'Течь топливо-масляного радиатора',
    ata: '79', category: 'B1', specialization: 'техник по двигателям',
    priority: 'URGENT', requiredCrew: B1_A, requiredVehicle: 'LIFT',
    workSec: 2400, part: { name: 'топливо-масляный радиатор' },
    action: 'Замена радиатора и уплотнений, долив масла, проверка на течь после опробования.',
    keywords: 'течь подтекает капает масло лужа радиатор'
  },
  {
    id: 'fault_fuel_nozzle_coking',
    name: 'Закоксовывание топливной форсунки',
    ata: '73', category: 'B1', specialization: 'техник по двигателям',
    priority: 'URGENT', requiredCrew: B1_A, requiredVehicle: 'BORESCOPE_CART',
    workSec: 2700, part: { name: 'топливная форсунка' },
    action: 'Бороскопия камеры сгорания, замена форсунки, опробование — температура газов ровная.',
    keywords: 'нагар форсунка камера сгорания неравномерная температура'
  },
  {
    id: 'fault_fadec_channel',
    name: 'Отказ канала электронного регулятора двигателя (FADEC)',
    ata: '73', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2_A, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 2400, part: { name: 'блок FADEC' },
    action: 'Считывание отказов через КПА, замена блока, тест каналов — отказов нет.',
    keywords: 'фадек регулятор канал отказ engine control EEC'
  },
  {
    id: 'fault_n1_sensor',
    name: 'Отказ датчика частоты вращения вентилятора',
    ata: '77', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'B', requiredCrew: B2_A,
    workSec: 1500, part: { name: 'датчик частоты вращения' },
    action: 'Замена датчика, проверка показаний при опробовании — расхождения нет.',
    keywords: 'обороты тахометр n1 показания скачут'
  },
  {
    id: 'fault_egt_probe',
    name: 'Отказ термопары температуры газов',
    ata: '77', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2_A,
    workSec: 1800, part: { name: 'термопара EGT' },
    action: 'Замена термопары, проверка цепи, опробование — показания в норме.',
    keywords: 'температура газов нет показаний egt обрыв'
  },
  {
    id: 'fault_ignition_channel',
    name: 'Отказ канала системы зажигания',
    ata: '74', category: 'B1', specialization: 'техник по двигателям',
    priority: 'URGENT', mel: 'B', requiredCrew: B1_A,
    workSec: 1500, part: { name: 'блок зажигания' },
    action: 'Замена блока зажигания и проверка искры на обоих каналах.',
    keywords: 'свеча искра не запускается запуск зажигание'
  },
  {
    id: 'fault_start_duct_leak',
    name: 'Утечка воздуха из трубопровода запуска',
    ata: '80', category: 'B1', specialization: 'техник по двигателям',
    priority: 'URGENT', requiredCrew: B1_A, requiredVehicle: 'AIR_START_UNIT',
    workSec: 1800, part: { name: 'хомут и уплотнение трубопровода' },
    action: 'Замена хомута и уплотнения, проверка герметичности воздухом от УВЗ.',
    keywords: 'свист воздух утечка запуск трубопровод шипит'
  },
  {
    id: 'fault_starter_failed',
    name: 'Отказ воздушного стартера',
    ata: '80', category: 'B1', specialization: 'техник по двигателям',
    priority: 'AOG', requiredCrew: B1_A, requiredVehicle: 'AIR_START_UNIT',
    workSec: 3000, part: { name: 'воздушный стартер' },
    action: 'Замена стартера, пробный запуск от УВЗ — раскрутка и выход на режим в норме.',
    keywords: 'не запускается стартер не крутит запуск двигатель'
  },
  {
    id: 'fault_reverser_stuck',
    name: 'Заедание привода реверса тяги',
    ata: '78', category: 'B1', specialization: 'техник по двигателям',
    priority: 'AOG', requiredCrew: B1_A, requiredVehicle: 'LIFT',
    workSec: 3300, part: { name: 'привод реверса' },
    action: 'Замена привода, функциональная проверка выпуска и уборки створок.',
    keywords: 'реверс не открывается створки заклинило тяга'
  },
  {
    id: 'fault_compressor_stall',
    name: 'Помпаж компрессора',
    ata: '72', category: 'B1', specialization: 'техник по двигателям',
    priority: 'AOG', requiredCrew: B1_B2, requiredVehicle: 'BORESCOPE_CART',
    workSec: 3600, part: null,
    action: 'Бороскопия проточной части, проверка клапанов перепуска и обработка данных. Дальнейшая эксплуатация разрешена.',
    keywords: 'хлопок выстрел помпаж срыв компрессор пламя'
  },
  {
    id: 'fault_turbine_burn',
    name: 'Прогар лопаток турбины',
    ata: '72', category: 'B1', specialization: 'инспектор целостности и герметичности',
    priority: 'AOG', requiredCrew: B1x2_A, requiredVehicle: 'BORESCOPE_CART',
    workSec: 3600, part: null,
    action: 'Бороскопия турбины, оценка повреждений по AMM, заключение о замене модуля.',
    keywords: 'турбина прогар перегрев лопатки горячая часть'
  },
  {
    id: 'fault_bleed_valve_stuck',
    name: 'Заедание клапана перепуска воздуха компрессора',
    ata: '72', category: 'B1', specialization: 'техник по двигателям',
    priority: 'URGENT', mel: 'C', requiredCrew: B1_A,
    workSec: 2100, part: { name: 'клапан перепуска' },
    action: 'Замена клапана, проверка хода и сигнализации при опробовании.',
    keywords: 'клапан перепуск заклинило стучит'
  },
  {
    id: 'fault_apu_egt_high',
    name: 'Перегрев ВСУ по температуре газов',
    ata: '49', category: 'B1', specialization: 'техник по двигателям',
    priority: 'URGENT', mel: 'C', requiredCrew: B1_A,
    workSec: 1800, part: null,
    action: 'Проверка термопар и воздухозаборника ВСУ, очистка, опробование — температура в норме.',
    keywords: 'всу греется перегрев apu горячая'
  },
  {
    id: 'fault_apu_fuel_leak',
    name: 'Течь топлива из ВСУ',
    ata: '49', category: 'B1', specialization: 'техник по двигателям',
    priority: 'AOG', requiredCrew: B1_A,
    workSec: 2400, part: { name: 'топливный клапан ВСУ' },
    action: 'Выявление места течи, замена клапана и уплотнений, проверка на герметичность.',
    keywords: 'всу течь керосин топливо капает пахнет'
  },
  {
    id: 'fault_apu_auto_shutdown',
    name: 'Самопроизвольное выключение ВСУ',
    ata: '49', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2_A, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 2100, part: null,
    action: 'Считывание причины останова блоком управления ВСУ, устранение, повторный запуск — отказов нет.',
    keywords: 'всу глохнет вырубается останавливается сама apu shutdown'
  },
  // Шасси, тормоза, гидросистема
  {
    id: 'fault_wheel_overheat',
    name: 'Перегрев подшипника колеса',
    ata: '32', category: 'B1', specialization: 'авиатехник',
    priority: 'AOG', requiredCrew: B1_A, requiredVehicle: 'WHEEL_CHANGE_TRUCK',
    workSec: 2700, part: { name: 'колесо в сборе' },
    action: 'Замена колеса, проверка подшипника и тормозного пакета на соседних колёсах.',
    keywords: 'колесо горячее греется дымит подшипник'
  },
  {
    id: 'fault_nlg_shimmy',
    name: 'Шимми носовой стойки',
    ata: '32', category: 'B1', specialization: 'авиатехник',
    priority: 'URGENT', requiredCrew: B1_A,
    workSec: 2100, part: { name: 'демпфер шимми' },
    action: 'Проверка люфтов и замена демпфера шимми, проверка при рулении.',
    keywords: 'тряска носовая стойка вибрация при рулении колебания'
  },
  {
    id: 'fault_brake_hose_leak',
    name: 'Течь тормозного шланга',
    ata: '32', category: 'B1', specialization: 'авиатехник',
    priority: 'AOG', requiredCrew: B1_A, requiredVehicle: 'HYDRAULIC_CART',
    workSec: 2100, part: { name: 'тормозной шланг' },
    action: 'Замена шланга, прокачка тормозной системы, проверка герметичности.',
    keywords: 'течь тормоза жидкость шланг капает гидравлика'
  },
  {
    id: 'fault_brake_disc_crack',
    name: 'Трещина тормозного диска',
    ata: '32', category: 'B1', specialization: 'инспектор целостности и герметичности',
    priority: 'AOG', requiredCrew: B1_A, requiredVehicle: 'WHEEL_CHANGE_TRUCK',
    workSec: 3000, part: { name: 'тормозной пакет' },
    action: 'Замена тормозного пакета и колеса, дефектоскопия соседних дисков.',
    keywords: 'тормоз диск трещина дефект износ пакет'
  },
  {
    id: 'fault_tire_flat_spot',
    name: 'Плоское пятно на шине после юза',
    ata: '32', category: 'B1', specialization: 'авиатехник',
    priority: 'URGENT', requiredCrew: B1_A, requiredVehicle: 'WHEEL_CHANGE_TRUCK',
    workSec: 1800, part: { name: 'шина' },
    action: 'Замер износа, замена шины по пределам AMM, проверка давления.',
    keywords: 'шина юз стёрта лысая протектор пятно'
  },
  {
    id: 'fault_gear_position_light',
    name: 'Ложная сигнализация положения шасси',
    ata: '32', category: 'B1', specialization: 'авиатехник',
    priority: 'URGENT', mel: 'B', requiredCrew: B1_B2,
    workSec: 1800, part: { name: 'датчик положения шасси' },
    action: 'Регулировка и замена датчика положения, проверка индикации в кабине.',
    keywords: 'шасси лампа горит зелёная красная индикация не выпущено'
  },
  {
    id: 'fault_tpms_sensor',
    name: 'Отказ датчика давления в шине',
    ata: '32', category: 'B2', specialization: 'инженер по авионике',
    priority: 'ROUTINE', mel: 'B', requiredCrew: B2,
    workSec: 1200, part: { name: 'датчик давления шины' },
    action: 'Замена датчика, проверка передачи давления на дисплей.',
    keywords: 'давление шины нет показаний датчик колесо индикация'
  },
  {
    id: 'fault_hyd_accumulator',
    name: 'Низкое давление азота в гидроаккумуляторе',
    ata: '29', category: 'A', specialization: 'авиатехник',
    priority: 'URGENT', requiredCrew: A, requiredVehicle: 'NITROGEN_CART',
    workSec: 900, part: null,
    action: 'Зарядка азотом до нормы по таблице, проверка на утечку.',
    keywords: 'гидросистема аккумулятор азот давление мало подзарядка'
  },
  {
    id: 'fault_hyd_filter_indicator',
    name: 'Сработал индикатор засорения гидрофильтра',
    ata: '29', category: 'B1', specialization: 'авиатехник',
    priority: 'URGENT', mel: 'C', requiredCrew: B1_A, requiredVehicle: 'HYDRAULIC_CART',
    workSec: 1500, part: { name: 'фильтроэлемент гидросистемы' },
    action: 'Замена фильтроэлемента, проверка уровня и отсутствия течи.',
    keywords: 'гидравлика фильтр засорён выскочил индикатор красный'
  },
  {
    id: 'fault_hyd_ptu',
    name: 'Отказ силового преобразователя гидросистем',
    ata: '29', category: 'B1', specialization: 'авиатехник',
    priority: 'URGENT', mel: 'C', requiredCrew: B1_A, requiredVehicle: 'HYDRAULIC_CART',
    workSec: 3000, part: { name: 'преобразователь PTU' },
    action: 'Замена агрегата, функциональная проверка передачи давления между системами.',
    keywords: 'гидро преобразователь ptu шум воет не работает'
  },
  {
    id: 'fault_hyd_overheat',
    name: 'Перегрев гидрожидкости',
    ata: '29', category: 'B1', specialization: 'авиатехник',
    priority: 'URGENT', requiredCrew: B1_A, requiredVehicle: 'HYDRAULIC_CART',
    workSec: 2100, part: { name: 'датчик температуры гидросистемы' },
    action: 'Проверка насоса и теплообменника, замена датчика, контроль температуры при опробовании.',
    keywords: 'гидравлика греется горячая температура жидкость'
  },
  // Планер и системы ВС
  {
    id: 'fault_pack_overheat',
    name: 'Перегрев воздушной системы кондиционирования',
    ata: '21', category: 'B1', specialization: 'авиатехник',
    priority: 'URGENT', mel: 'C', requiredCrew: B1_A,
    workSec: 2100, part: { name: 'датчик температуры и клапан регулирования' },
    action: 'Проверка теплообменника и клапана, замена датчика, функциональная проверка.',
    keywords: 'кондиционер жарко температура пак греется духота'
  },
  {
    id: 'fault_recirc_fan',
    name: 'Отказ вентилятора рециркуляции',
    ata: '21', category: 'B1', specialization: 'авиатехник',
    priority: 'ROUTINE', mel: 'C', requiredCrew: B1,
    workSec: 1500, part: { name: 'вентилятор рециркуляции' },
    action: 'Замена вентилятора, проверка работы и вибрации.',
    keywords: 'вентилятор шумит гудит воздух кабина'
  },
  {
    id: 'fault_outflow_valve',
    name: 'Отказ выпускного клапана кабинного давления',
    ata: '21', category: 'B1', specialization: 'авиатехник',
    priority: 'URGENT', mel: 'C', requiredCrew: B1_A,
    workSec: 2100, part: { name: 'клапан сброса' },
    action: 'Проверка привода и замена клапана, тест регулирования давления.',
    keywords: 'давление кабина клапан заедает уши разгерметизация'
  },
  {
    id: 'fault_cabin_burning_smell',
    name: 'Запах гари в кабине',
    ata: '21', category: 'B1', specialization: 'инспектор целостности и герметичности',
    priority: 'AOG', requiredCrew: B1_B2,
    workSec: 3000, part: null,
    action: 'Поиск источника запаха по системам кондиционирования и электрооборудования, устранение, проверка воздуха.',
    keywords: 'запах гарь дым дымит кабина горелым пахнет'
  },
  {
    id: 'fault_seat_belt',
    name: 'Неисправен ремень безопасности пассажирского кресла',
    ata: '25', category: 'A', specialization: 'обработка замечаний экипажа',
    priority: 'ROUTINE', requiredCrew: A,
    workSec: 600, part: { name: 'ремень в сборе' },
    action: 'Замена ремня в сборе, проверка замка и вытяжки.',
    keywords: 'ремень замок кресло не застёгивается пристёжной'
  },
  {
    id: 'fault_overhead_bin',
    name: 'Не закрывается багажная полка',
    ata: '25', category: 'A', specialization: 'обработка замечаний экипажа',
    priority: 'ROUTINE', requiredCrew: A,
    workSec: 600, part: null,
    action: 'Регулировка замка и демпфера, проверка закрытия под нагрузкой.',
    keywords: 'полка багажная замок не закрывается крышка сломана'
  },
  {
    id: 'fault_emergency_light',
    name: 'Не горит аварийное освещение салона',
    ata: '25', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'B', requiredCrew: B2,
    workSec: 900, part: { name: 'аварийный светильник' },
    action: 'Замена светильника или батареи, проверка включения по тесту.',
    keywords: 'аварийный свет лампа табло выход не горит освещение'
  },
  {
    id: 'fault_ife_inop',
    name: 'Не работает развлекательная система в салоне',
    ata: '25', category: 'B2', specialization: 'инженер по авионике',
    priority: 'ROUTINE', mel: 'D', requiredCrew: B2,
    workSec: 1200, part: null,
    action: 'Перезагрузка сервера и блоков, замена неисправного монитора.',
    keywords: 'экран монитор кино развлечения подголовник не включается'
  },
  {
    id: 'fault_galley_coffee',
    name: 'Неисправна кофемашина в бортовой кухне',
    ata: '25', category: 'A', specialization: 'обработка замечаний экипажа',
    priority: 'ROUTINE', mel: 'D', requiredCrew: A,
    workSec: 600, part: null,
    action: 'Замена кофемашины из ЗИП, проверка электропитания.',
    keywords: 'кухня галлей кофе чай кипятильник не греет'
  },
  {
    id: 'fault_cargo_smoke_detector',
    name: 'Сигнал дыма в грузовом отсеке',
    ata: '26', category: 'B1', specialization: 'инспектор целостности и герметичности',
    priority: 'AOG', requiredCrew: B1_B2,
    workSec: 2400, part: { name: 'датчик дыма' },
    action: 'Осмотр отсека, проверка и замена датчика, тест контура — ложных срабатываний нет.',
    keywords: 'дым пожар грузовой отсек сигнал пожарный датчик'
  },
  {
    id: 'fault_aileron_play',
    name: 'Люфт элерона',
    ata: '27', category: 'B1', specialization: 'инспектор целостности и герметичности',
    priority: 'URGENT', requiredCrew: B1_A, requiredVehicle: 'LIFT',
    workSec: 2400, part: { name: 'подшипник навески' },
    action: 'Замер люфта, замена подшипника навески, проверка свободного хода.',
    keywords: 'элерон люфт болтается шатается закрылок крыло'
  },
  {
    id: 'fault_slat_asymmetry',
    name: 'Рассогласование предкрылков',
    ata: '27', category: 'B1', specialization: 'авиатехник',
    priority: 'AOG', requiredCrew: B1_B2, requiredVehicle: 'LIFT',
    workSec: 3600, part: { name: 'датчик положения предкрылков' },
    action: 'Проверка рассогласования, регулировка и замена датчика, функциональная проверка.',
    keywords: 'предкрылки асимметрия не выпускаются рассогласование механизация'
  },
  {
    id: 'fault_stab_trim',
    name: 'Заклинивание привода триммера стабилизатора',
    ata: '27', category: 'B1', specialization: 'авиатехник',
    priority: 'AOG', requiredCrew: B1_B2,
    workSec: 3600, part: { name: 'привод триммера' },
    action: 'Замена привода, проверка диапазона и скорости перекладки.',
    keywords: 'триммер стабилизатор заклинило тангаж не двигается'
  },
  {
    id: 'fault_yaw_damper',
    name: 'Отказ демпфера рыскания',
    ata: '27', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2_A, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 2100, part: { name: 'блок демпфера рыскания' },
    action: 'Тест через КПА, замена блока, проверка работы демпфера.',
    keywords: 'рыскание демпфер руль направления болтанка'
  },
  {
    id: 'fault_fuel_cap',
    name: 'Негерметична крышка заливной горловины',
    ata: '28', category: 'A', specialization: 'заправка топливо/масло/кислород',
    priority: 'URGENT', requiredCrew: A, requiredVehicle: 'FUEL_TRUCK',
    workSec: 600, part: { name: 'крышка горловины и уплотнение' },
    action: 'Замена уплотнения крышки, проверка герметичности после заправки.',
    keywords: 'крышка бак топливо подтёк горловина крыло'
  },
  {
    id: 'fault_fuel_water',
    name: 'Вода в топливе при отстое',
    ata: '28', category: 'A', specialization: 'заправка топливо/масло/кислород',
    priority: 'AOG', requiredCrew: A, requiredVehicle: 'FUEL_TRUCK',
    workSec: 1800, part: null,
    action: 'Слив отстоя, анализ топлива, при необходимости замена партии. Вода в пределах нормы.',
    keywords: 'вода топливо отстой слив керосин загрязнение'
  },
  {
    id: 'fault_fuel_drain_valve',
    name: 'Течь дренажного клапана бака',
    ata: '28', category: 'B1', specialization: 'авиатехник',
    priority: 'URGENT', requiredCrew: B1_A,
    workSec: 1500, part: { name: 'дренажный клапан' },
    action: 'Замена клапана и уплотнений, проверка на герметичность.',
    keywords: 'течёт бак крыло дренаж капает топливо клапан'
  },
  {
    id: 'fault_engine_anti_ice',
    name: 'Отказ противообледенительной системы воздухозаборника',
    ata: '30', category: 'B1', specialization: 'авиатехник',
    priority: 'URGENT', mel: 'C', requiredCrew: B1_A,
    workSec: 2100, part: { name: 'клапан ПОС' },
    action: 'Замена клапана, проверка включения и температуры при опробовании.',
    keywords: 'обледенение лёд противообледенительная не греет воздухозаборник'
  },
  {
    id: 'fault_aoa_heater',
    name: 'Отказ обогрева датчика угла атаки',
    ata: '30', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'B', requiredCrew: B2,
    workSec: 1200, part: { name: 'датчик угла атаки' },
    action: 'Замена датчика, проверка тока обогрева.',
    keywords: 'обогрев датчик угла атаки лёд не греется'
  },
  {
    id: 'fault_oxygen_bottle_low',
    name: 'Низкое давление в кислородном баллоне экипажа',
    ata: '35', category: 'A', specialization: 'заправка топливо/масло/кислород',
    priority: 'URGENT', requiredCrew: A, requiredVehicle: 'OXYGEN_CART',
    workSec: 900, part: null,
    action: 'Зарядка баллона до нормы, проверка на утечку.',
    keywords: 'кислород баллон давление мало зарядка'
  },
  {
    id: 'fault_bleed_duct_leak',
    name: 'Утечка воздуха из магистрали отбора',
    ata: '36', category: 'B1', specialization: 'авиатехник',
    priority: 'AOG', requiredCrew: B1_A,
    workSec: 2700, part: { name: 'хомут и компенсатор магистрали' },
    action: 'Поиск места утечки, замена компенсатора, проверка на герметичность.',
    keywords: 'горячий воздух утечка свист магистраль отбор пневмосистема'
  },
  {
    id: 'fault_lav_faucet',
    name: 'Не работает кран умывальника',
    ata: '38', category: 'A', specialization: 'обработка замечаний экипажа',
    priority: 'ROUTINE', mel: 'D', requiredCrew: A,
    workSec: 600, part: null,
    action: 'Замена смесителя или клапана, проверка расхода воды.',
    keywords: 'туалет вода кран раковина не течёт санузел'
  },
  {
    id: 'fault_waste_tank_full',
    name: 'Переполнение бака туалетных отходов',
    ata: '38', category: 'A', specialization: 'обработка замечаний экипажа',
    priority: 'ROUTINE', requiredCrew: A,
    workSec: 900, part: null,
    action: 'Слив и промывка бака, проверка датчика уровня.',
    keywords: 'туалет бак отходы переполнен слив запах'
  },
  {
    id: 'fault_door_warning',
    name: 'Сигнализация незакрытой двери при закрытой двери',
    ata: '52', category: 'B1', specialization: 'авиатехник',
    priority: 'URGENT', requiredCrew: B1,
    workSec: 1200, part: { name: 'датчик положения двери' },
    action: 'Регулировка и замена датчика положения, проверка индикации в кабине.',
    keywords: 'дверь не закрыта лампа горит датчик сигнализация'
  },
  {
    id: 'fault_door_handle',
    name: 'Заедание ручки аварийного выхода',
    ata: '52', category: 'B1', specialization: 'авиатехник',
    priority: 'AOG', requiredCrew: B1_A,
    workSec: 1800, part: { name: 'механизм ручки' },
    action: 'Смазка и регулировка механизма, при необходимости замена. Проверка открытия и закрытия.',
    keywords: 'аварийный выход дверь ручка туго не открывается заедает'
  },
  {
    id: 'fault_window_scratch',
    name: 'Царапина на пассажирском иллюминаторе',
    ata: '56', category: 'B1', specialization: 'инспектор целостности и герметичности',
    priority: 'ROUTINE', requiredCrew: B1,
    workSec: 900, part: { name: 'внутреннее стекло иллюминатора' },
    action: 'Осмотр и замер царапины. Повреждение внутреннего стекла, замена по AMM.',
    keywords: 'окно стекло иллюминатор царапина трещина треснуло'
  },
  // Электроснабжение и освещение
  {
    id: 'fault_gcu_fault',
    name: 'Отказ блока управления генератором',
    ata: '24', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2_A, requiredVehicle: 'GPU',
    workSec: 2100, part: { name: 'блок GCU' },
    action: 'Замена блока управления, проверка включения генератора на шину.',
    keywords: 'генератор отключился напряжение электричество гену не держит'
  },
  {
    id: 'fault_battery_hot',
    name: 'Перегрев аккумуляторной батареи',
    ata: '24', category: 'B2', specialization: 'инженер по авионике',
    priority: 'AOG', requiredCrew: B2_A, requiredVehicle: 'GPU',
    workSec: 2400, part: { name: 'аккумуляторная батарея' },
    action: 'Замена батареи, проверка зарядного устройства и температуры.',
    keywords: 'аккумулятор батарея греется горячий вздулся дымит'
  },
  {
    id: 'fault_breaker_trip',
    name: 'Выбивает автомат защиты сети',
    ata: '24', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', requiredCrew: B2, requiredVehicle: 'GPU',
    workSec: 1500, part: null,
    action: 'Поиск замыкания или перегруза по цепи, устранение, повторное включение — автомат держит.',
    keywords: 'автомат выбивает предохранитель короткое замыкание вылетает сеть'
  },
  {
    id: 'fault_bus_tie',
    name: 'Отказ контактора шин электропитания',
    ata: '24', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2_A, requiredVehicle: 'GPU',
    workSec: 2100, part: { name: 'контактор шин' },
    action: 'Замена контактора, проверка перекрёстного питания шин.',
    keywords: 'шина электропитание контактор отключается пропадает питание'
  },
  {
    id: 'fault_cockpit_panel_light',
    name: 'Не горит подсветка панелей кабины экипажа',
    ata: '33', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'B', requiredCrew: B2,
    workSec: 900, part: { name: 'блок подсветки' },
    action: 'Замена блока подсветки, проверка яркости по всем панелям.',
    keywords: 'подсветка панель кабина тёмная лампочка не горит свет'
  },
  {
    id: 'fault_strobe_light',
    name: 'Не работает проблесковый огонь',
    ata: '33', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'B', requiredCrew: B2,
    workSec: 900, part: { name: 'импульсная лампа' },
    action: 'Замена лампы и блока питания, проверка работы всех огней.',
    keywords: 'мигалка проблесковый огонь strobe крыло лампа не мигает'
  },
  {
    id: 'fault_taxi_light',
    name: 'Не горит фара руления',
    ata: '33', category: 'B2', specialization: 'инженер по авионике',
    priority: 'ROUTINE', mel: 'B', requiredCrew: B2,
    workSec: 900, part: { name: 'лампа фары' },
    action: 'Замена лампы, проверка включения.',
    keywords: 'фара руление лампа не горит свет нос'
  },
  {
    id: 'fault_exit_sign',
    name: 'Не светится табло «Выход»',
    ata: '33', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'B', requiredCrew: B2,
    workSec: 600, part: { name: 'светильник табло' },
    action: 'Замена светильника, проверка питания от аварийной батареи.',
    keywords: 'табло выход exit светильник подсветка надпись'
  },
  // Авионика, связь, навигация
  {
    id: 'fault_flight_director',
    name: 'Отказ директорного режима',
    ata: '22', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2_A, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 2100, part: null,
    action: 'Тест системы через КПА, переустановка модуля, проверка индикации.',
    keywords: 'директор автопилот планки пропали flight director'
  },
  {
    id: 'fault_acars',
    name: 'Нет связи по системе передачи данных (ACARS)',
    ata: '23', category: 'B2', specialization: 'инженер по авионике',
    priority: 'ROUTINE', mel: 'C', requiredCrew: B2,
    workSec: 1500, part: null,
    action: 'Проверка антенны и блока, перезагрузка, тестовое сообщение прошло.',
    keywords: 'акарс данные сообщения связь нет канала'
  },
  {
    id: 'fault_hf_radio',
    name: 'Отказ высокочастотной радиостанции',
    ata: '23', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2,
    workSec: 1800, part: { name: 'блок ВЧ-радиостанции' },
    action: 'Проверка антенного согласующего устройства, замена блока, тест связи.',
    keywords: 'радио рация связь вч hf шум помехи не работает'
  },
  {
    id: 'fault_crew_headset',
    name: 'Шум и помехи в гарнитуре экипажа',
    ata: '23', category: 'B2', specialization: 'инженер по авионике',
    priority: 'ROUTINE', requiredCrew: B2,
    workSec: 600, part: { name: 'гарнитура' },
    action: 'Замена гарнитуры и разъёма, проверка слышимости в обоих каналах.',
    keywords: 'наушники микрофон гарнитура шум треск не слышно'
  },
  {
    id: 'fault_cvr',
    name: 'Отказ речевого самописца',
    ata: '31', category: 'B2', specialization: 'инженер по авионике',
    priority: 'AOG', requiredCrew: B2_A, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 2400, part: { name: 'речевой самописец' },
    action: 'Замена самописца, тест записи и воспроизведения.',
    keywords: 'самописец чёрный ящик cvr запись микрофон'
  },
  {
    id: 'fault_gpws',
    name: 'Отказ системы предупреждения о близости земли',
    ata: '34', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2_A, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 2100, part: { name: 'блок GPWS' },
    action: 'Замена блока, самотест системы и проверка голосовых сообщений.',
    keywords: 'gpws земля предупреждение пишет ошибка терраин'
  },
  {
    id: 'fault_gps',
    name: 'Нет сигнала спутниковой навигации',
    ata: '34', category: 'B2', specialization: 'инженер по авионике',
    priority: 'URGENT', mel: 'C', requiredCrew: B2,
    workSec: 1500, part: { name: 'антенна GPS' },
    action: 'Проверка антенны и кабеля, замена приёмника, проверка видимости спутников.',
    keywords: 'gps спутник навигация координаты нет сигнала позиция'
  },
  {
    id: 'fault_nav_database',
    name: 'Устаревшая навигационная база данных',
    ata: '34', category: 'B2', specialization: 'инженер по авионике',
    priority: 'ROUTINE', requiredCrew: B2, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 1200, part: null,
    action: 'Загрузка актуального цикла базы данных, проверка контрольных сумм.',
    keywords: 'база данных навигация цикл обновление airac устарела'
  },
  {
    id: 'fault_air_data_disagree',
    name: 'Расхождение показаний скорости и высоты',
    ata: '34', category: 'B2', specialization: 'инженер по авионике',
    priority: 'AOG', requiredCrew: B2_A, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 2700, part: null,
    action: 'Проверка статических портов и ППД на герметичность и засорение, тест блоков воздушных сигналов.',
    keywords: 'скорость высота расходятся приборы врут ппд трубка засор'
  },
  {
    id: 'fault_standby_compass',
    name: 'Неисправен запасной компас',
    ata: '34', category: 'B2', specialization: 'инженер по авионике',
    priority: 'ROUTINE', mel: 'C', requiredCrew: B2,
    workSec: 900, part: { name: 'запасной компас' },
    action: 'Замена компаса, проверка по пути и девиационной карте.',
    keywords: 'компас запасной магнитный курс показывает не то'
  },
  {
    id: 'fault_ecam_message',
    name: 'Повторяющееся сообщение на дисплее системных предупреждений',
    ata: '31', category: 'B2', specialization: 'обработка замечаний экипажа',
    priority: 'URGENT', requiredCrew: B2, requiredVehicle: 'AVIONICS_TEST_SET',
    workSec: 1500, part: null,
    action: 'Считывание сообщений бортовой системой обслуживания, устранение причины, сброс.',
    keywords: 'сообщение предупреждение дисплей ecam eicas ошибка пишет'
  },
  {
    id: 'fault_other',
    name: 'Другое (неклассифицированное замечание экипажа)',
    ata: '05', category: 'B1', specialization: 'обработка замечаний экипажа',
    priority: 'URGENT', requiredCrew: B1,
    workSec: 600, part: null,
    action: 'Проверка по замечанию экипажа, неисправность устранена.'
  }
];

/**
 * Комплекты оснастки, которые хранятся на складах ЗИП и выдаются под работу: ручной инструмент
 * и переносные тестеры. Крупное оборудование (вышка, КПА, бороскоп, домкраты) — спецтехника
 * на автопарках (requiredVehicle). Комплект после работ возвращается на склад.
 */
export const TOOL_KITS = {
  WHEEL: 'комплект замены колеса (динамометрический ключ, съёмник)',
  PDL: 'загрузчик ПО бортового оборудования (PDL)',
  PITOT: 'тестер системы ПВД (ADTS)',
  HYD_SEALS: 'комплект для замены уплотнений гидросистемы',
  IGNITION: 'тестер системы зажигания',
  FIRE_LOOP: 'тестер пожарной сигнализации',
  FUEL_GAUGE: 'тестер топливомера',
  ELECTRIC: 'электроизмерительный комплект (мегаомметр, мультиметр)',
  RIGGING: 'комплект регулировки рулей (угломер, шаблоны)'
} as const;

/** Какой неисправности какой комплект нужен: остальным — только деталь или ничего */
export const TOOL_BY_FAULT: Record<string, string> = {
  fault_brake_wear: TOOL_KITS.WHEEL,
  fault_tire_cut: TOOL_KITS.WHEEL,
  fault_wheel_overheat: TOOL_KITS.WHEEL,
  fault_brake_disc_crack: TOOL_KITS.WHEEL,
  fault_tire_flat_spot: TOOL_KITS.WHEEL,
  fault_adiru_drift: TOOL_KITS.PDL,
  fault_fadec_channel: TOOL_KITS.PDL,
  fault_fdr: TOOL_KITS.PDL,
  fault_pitot_heater: TOOL_KITS.PITOT,
  fault_hydraulic_leak_gear: TOOL_KITS.HYD_SEALS,
  fault_brake_hose_leak: TOOL_KITS.HYD_SEALS,
  fault_ignition: TOOL_KITS.IGNITION,
  fault_ignition_channel: TOOL_KITS.IGNITION,
  fault_fire_loop: TOOL_KITS.FIRE_LOOP,
  fault_fuel_quantity: TOOL_KITS.FUEL_GAUGE,
  fault_tru: TOOL_KITS.ELECTRIC,
  fault_ext_power: TOOL_KITS.ELECTRIC,
  fault_battery_charger: TOOL_KITS.ELECTRIC,
  fault_aileron_play: TOOL_KITS.RIGGING,
  fault_stab_trim: TOOL_KITS.RIGGING
};

/** Названия комплектов: на складе это позиции, которые возвращаются, а не расходуются */
export const TOOL_NAMES: ReadonlySet<string> = new Set(Object.values(TOOL_KITS));

export const FAULT_CATALOG: FaultType[] = RAW_CATALOG.map(f => ({
  ...f, defectId: dispatchGroupOf(f.ata, f.category),
  ...(TOOL_BY_FAULT[f.id] ? { tool: { name: TOOL_BY_FAULT[f.id] } } : {})
}));

/** Система ВС (группа интерфейса) по главе ATA */
export function systemOfAta(ata: string): FaultSystem | undefined {
  return FAULT_SYSTEMS.find(s => s.chapters.includes(ata));
}

const BASE_FAULT_IDS = new Set(FAULT_CATALOG.map(f => f.id));
const CATEGORY_CODES: CategoryCode[] = ['B1', 'B2', 'A'];
const PRIORITIES: TaskPriority[] = ['AOG', 'URGENT', 'ROUTINE'];
const MEL_CODES: MelCategory[] = ['A', 'B', 'C', 'D'];

const copyCrew = (list: CrewRequirement[]): CrewRequirement[] =>
  list.map(r => ({ categoryCode: r.categoryCode, count: r.count }));

/** Правка из состояния смены → допустимый вид; мусор отбрасывается, а не ломает каталог */
function cleanPatch(raw: FaultPatch | null | undefined): FaultPatch {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: FaultPatch = {};
  if (typeof src.name === 'string' && src.name.trim()) out.name = src.name.trim().slice(0, 200);
  if (typeof src.ata === 'string' && /^\d{2}$/.test(src.ata)) out.ata = src.ata;
  if (CATEGORY_CODES.includes(src.category as CategoryCode)) out.category = src.category as CategoryCode;
  if (PRIORITIES.includes(src.priority as TaskPriority)) out.priority = src.priority as TaskPriority;
  if (src.mel === null) out.mel = null;
  else if (MEL_CODES.includes(src.mel as MelCategory)) out.mel = src.mel as MelCategory;
  if (Array.isArray(src.requiredCrew)) {
    const crew = (src.requiredCrew as unknown[])
      .filter((r): r is CrewRequirement => !!r && typeof r === 'object'
        && CATEGORY_CODES.includes((r as CrewRequirement).categoryCode)
        && Number.isInteger((r as CrewRequirement).count)
        && (r as CrewRequirement).count >= 1 && (r as CrewRequirement).count <= 20)
      .map(r => ({ categoryCode: r.categoryCode, count: r.count }));
    if (crew.length > 0) out.requiredCrew = crew;
  }
  if (src.requiredVehicle === null) out.requiredVehicle = null;
  else if (typeof src.requiredVehicle === 'string' && VEHICLE_KIND_LABELS[src.requiredVehicle as VehicleKind]) {
    out.requiredVehicle = src.requiredVehicle as VehicleKind;
  }
  if (typeof src.workSec === 'number' && Number.isFinite(src.workSec)) out.workSec = Math.max(10, Math.min(8 * 3600, Math.round(src.workSec)));
  if (src.part === null) out.part = null;
  else if (src.part && typeof src.part === 'object' && typeof (src.part as TaskPart).name === 'string') {
    out.part = { ...(src.part as TaskPart), name: String((src.part as TaskPart).name).trim().slice(0, 200) };
  }
  if (typeof src.action === 'string') out.action = src.action.slice(0, 1000);
  if (typeof src.keywords === 'string') out.keywords = src.keywords.slice(0, 500);
  if (typeof src.specialization === 'string') out.specialization = src.specialization.slice(0, 80) as EngineerSpecialization;
  if (typeof src.hidden === 'boolean') out.hidden = src.hidden;
  return out;
}

/** Полная позиция добавленного типа: недостающее берётся у «Другое» */
function cleanEntry(raw: Partial<FaultCatalogEntry> | null | undefined): FaultCatalogEntry | null {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (typeof src.id !== 'string' || !/^[A-Za-z0-9_-]{3,64}$/.test(src.id)) return null;
  if (typeof src.name !== 'string' || src.name.trim().length < 3) return null;
  if (typeof src.ata !== 'string' || !/^\d{2}$/.test(src.ata)) return null;
  if (!CATEGORY_CODES.includes(src.category as CategoryCode)) return null;
  const crew = Array.isArray(src.requiredCrew) ? cleanPatch({ requiredCrew: src.requiredCrew as CrewRequirement[] }).requiredCrew : undefined;
  return {
    id: src.id,
    name: src.name.trim().slice(0, 200),
    ata: src.ata,
    category: src.category as CategoryCode,
    specialization: (typeof src.specialization === 'string' ? src.specialization.slice(0, 80) : 'авиатехник') as EngineerSpecialization,
    priority: PRIORITIES.includes(src.priority as TaskPriority) ? src.priority as TaskPriority : 'URGENT',
    ...(MEL_CODES.includes(src.mel as MelCategory) ? { mel: src.mel as MelCategory } : {}),
    requiredCrew: crew ?? [{ categoryCode: src.category as CategoryCode, count: 1 }],
    ...(typeof src.requiredVehicle === 'string' && VEHICLE_KIND_LABELS[src.requiredVehicle as VehicleKind] ? { requiredVehicle: src.requiredVehicle as VehicleKind } : {}),
    workSec: typeof src.workSec === 'number' && Number.isFinite(src.workSec) ? Math.max(10, Math.min(8 * 3600, Math.round(src.workSec))) : 600,
    part: src.part && typeof src.part === 'object' && typeof (src.part as TaskPart).name === 'string'
      ? { ...(src.part as TaskPart), name: String((src.part as TaskPart).name).slice(0, 200) }
      : null,
    action: typeof src.action === 'string' && src.action.trim() ? src.action.slice(0, 1000) : 'Проверка по замечанию, неисправность устранена.',
    keywords: typeof src.keywords === 'string' && src.keywords.trim()
      ? src.keywords.slice(0, 500)
      : (typeof src.name === 'string' ? src.name.trim().toLowerCase() : '')
  };
}

/** Любое состояние снимка → каталог смены; старые снимки без поля поднимаются пустыми */
export function normalizeFaultCatalog(raw: Partial<FaultCatalogState> | null | undefined): FaultCatalogState {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const overrides: Record<string, FaultPatch> = {};
  const srcOverrides = src.overrides && typeof src.overrides === 'object' && !Array.isArray(src.overrides) ? src.overrides as Record<string, FaultPatch> : {};
  for (const [id, patch] of Object.entries(srcOverrides)) {
    if (!BASE_FAULT_IDS.has(id)) continue;
    const clean = cleanPatch(patch);
    if (Object.keys(clean).length > 0) overrides[id] = clean;
  }
  const seen = new Set<string>();
  const custom: FaultCatalogEntry[] = [];
  for (const item of Array.isArray(src.custom) ? src.custom : []) {
    const entry = cleanEntry(item as Partial<FaultCatalogEntry>);
    if (!entry || BASE_FAULT_IDS.has(entry.id) || seen.has(entry.id)) continue;
    seen.add(entry.id);
    custom.push(entry);
  }
  return { overrides, custom };
}

/** Действующая позиция: базовая с правкой или добавленная */
function applyPatch(base: FaultCatalogEntry, patch: FaultPatch): FaultCatalogEntry {
  const { mel, requiredVehicle, requiredAuthorization, part, requiredCrew, ...rest } = patch;
  const out: FaultCatalogEntry = {
    ...base,
    ...rest,
    requiredCrew: requiredCrew ? copyCrew(requiredCrew) : copyCrew(base.requiredCrew)
  };
  if (part !== undefined) out.part = part;
  if (requiredVehicle !== undefined) {
    if (requiredVehicle === null) delete out.requiredVehicle;
    else out.requiredVehicle = requiredVehicle;
  }
  if (requiredAuthorization !== undefined) {
    if (requiredAuthorization === null) delete out.requiredAuthorization;
    else out.requiredAuthorization = requiredAuthorization;
  }
  if (mel !== undefined) {
    if (mel === null) delete out.mel;
    else out.mel = mel;
  }
  return out;
}

/** Базовые позиции + добавленные, с правками смены; скрытые не попадают */
export function faultsOf(catalog?: Partial<FaultCatalogState> | null): FaultType[] {
  return faultsForAdmin(catalog).filter(r => !r.hidden).map(r => r.fault);
}

export interface FaultAdminRow {
  fault: FaultType;
  hidden: boolean;
  source: 'BASE' | 'CUSTOM';
  overridden: boolean;
}

/** Все позиции для редактора каталога, включая скрытые: иначе скрытую не вернуть */
export function faultsForAdmin(catalog?: Partial<FaultCatalogState> | null): FaultAdminRow[] {
  const state = catalog === undefined ? currentCatalog : normalizeFaultCatalog(catalog);
  const out: FaultAdminRow[] = [];
  for (const base of FAULT_CATALOG) {
    const patch = state.overrides[base.id];
    const entry = patch ? applyPatch(base, patch) : base;
    out.push({
      fault: { ...entry, defectId: dispatchGroupOf(entry.ata, entry.category) },
      hidden: patch?.hidden === true,
      source: 'BASE',
      overridden: !!patch
    });
  }
  for (const custom of state.custom) {
    out.push({
      fault: { ...custom, defectId: dispatchGroupOf(custom.ata, custom.category) },
      hidden: false,
      source: 'CUSTOM',
      overridden: false
    });
  }
  return out;
}

let currentCatalog: FaultCatalogState = { overrides: {}, custom: [] };
const allFaults = () => faultsOf(currentCatalog);

/** Клиентская смена включила свой каталог: правки приходят в состоянии и действуют на форму и голос */
export function setFaultCatalog(catalog: Partial<FaultCatalogState> | null | undefined): void {
  currentCatalog = normalizeFaultCatalog(catalog);
  voiceIndex = null;
}

export function getFaultCatalog(): FaultCatalogState {
  return currentCatalog;
}

/** Совместимость с прежними вызовами: список добавленных типов без правок */
export function setCustomFaults(list: CustomFaultType[]): void {
  setFaultCatalog({
    overrides: {},
    custom: list.map(c => cleanEntry({
      id: c.id, name: c.name, ata: c.ata, category: c.category,
      requiredCrew: [{ categoryCode: c.category, count: 1 }], keywords: 'добавлено диспетчером'
    })).filter((x): x is FaultCatalogEntry => !!x)
  });
}

export function getFaultById(id: string, catalog?: Partial<FaultCatalogState> | null): FaultType | undefined {
  return faultsOf(catalog).find(f => f.id === id);
}

/** Неисправности системы (группы интерфейса); catalog — для серверной смены без общих переменных */
export function getFaultsBySystem(systemId: string, catalog?: Partial<FaultCatalogState> | null): FaultType[] {
  const sys = FAULT_SYSTEMS.find(s => s.id === systemId);
  return sys ? faultsOf(catalog).filter(f => sys.chapters.includes(f.ata)) : [];
}

/** Неисправности одной главы ATA («32») */
export function getFaultsByAta(ata: string, catalog?: Partial<FaultCatalogState> | null): FaultType[] {
  return faultsOf(catalog).filter(f => f.ata === ata);
}

/** Что именно изменено в базовой позиции: для журнала и кнопки «сбросить» */
export function faultOverrideOf(catalog: Partial<FaultCatalogState> | null | undefined, id: string): FaultPatch | undefined {
  return normalizeFaultCatalog(catalog).overrides[id];
}

/** Применить правку к каталогу, не трогая базовый код */
export function patchFaultCatalog(
  catalog: Partial<FaultCatalogState> | null | undefined,
  id: string,
  patch: FaultPatch
): FaultCatalogState {
  const state = normalizeFaultCatalog(catalog);
  const clean = cleanPatch(patch);
  if (BASE_FAULT_IDS.has(id)) {
    state.overrides[id] = cleanPatch({ ...state.overrides[id], ...clean });
  } else {
    state.custom = state.custom.map(f => (f.id === id ? applyPatch(f, clean) : f));
  }
  return state;
}


/**
 * Поиск неисправности по текстовому запросу (название, ключевые слова)
 */
export function findFaultBySearch(query: string): FaultType | undefined {
  const q = query.trim().toLowerCase();
  if (!q) return undefined;
  const exact = allFaults().find(f =>
    f.name.toLowerCase().includes(q) ||
    f.id.toLowerCase().includes(q) ||
    f.specialization.toLowerCase().includes(q)
  );
  if (exact) return exact;

  const tokens = q.split(/\s+/).filter(w => w.length > 2).map(w => w.slice(0, 4));
  if (tokens.length > 0) {
    return allFaults().find(f => {
      const text = (f.name + ' ' + f.id + ' ' + f.specialization + ' ATA ' + f.ata).toLowerCase();
      return tokens.every(t => text.includes(t));
    });
  }
  return undefined;
}

const normalize = (t: string) => t.toLowerCase().replace(/ё/g, 'е');

/** Основа слова: «течь», «течи», «течью» → «теч»; короткие слова остаются как есть */
function stem(token: string): string {
  if (token.length >= 6) return token.slice(0, -2);
  if (token.length >= 4) return token.slice(0, -1);
  return token;
}

/**
 * Фильтр каталога для строки поиска в интерфейсе. Слова запроса ищутся по названию,
 * главе ATA, специализации, ключевым словам, работам, детали и спецтранспорту;
 * все слова должны найтись. Совпадения в названии идут выше остальных.
 */
export function filterFaults(query: string): FaultType[] {
  const tokens = normalize(query).trim().split(/\s+/).filter(Boolean).map(stem);
  if (tokens.length === 0) return allFaults();
  const hits: { fault: FaultType; inName: number }[] = [];
  for (const fault of allFaults()) {
    const name = normalize(fault.name);
    const text = normalize([
      fault.name, 'ata', fault.ata, ATA_CHAPTER_NAMES[fault.ata], fault.specialization,
      fault.keywords, fault.action, fault.part?.name, fault.requiredVehicle && VEHICLE_KIND_LABELS[fault.requiredVehicle]
    ].filter(Boolean).join(' '));
    if (tokens.every(t => text.includes(t))) hits.push({ fault, inName: tokens.filter(t => name.includes(t)).length });
  }
  return hits.sort((a, b) => b.inName - a.inName).map(h => h.fault);
}

// ─── Голосовой поиск по всему каталогу ────────────────────────────────────────

/**
 * Класс дефекта (один из пяти типовых, DEFECT_TYPES) по опорным словам речи: «двигатель», «шасси»,
 * «генератор»… Грубо, но надёжно; уточнение до позиции каталога идёт уже внутри класса.
 * Порядок проверок важен: «шина питания» — электрика, а не колесо.
 */
/**
 * Подсказка диспетчеру к описанию своими словами: в отличие от строки поиска, совпасть должно
 * не каждое слово («на посадке потекло масло у второго двигателя»). Редкое слово значит больше частого:
 * «гидрожидкость» говорит о системе, а «течь» встречается во многих главах.
 */
/** Слова заявки, которые говорят об обстановке, а не о неисправности */
const REPORT_NOISE = /^(стоянк|стоян|самолет|борт|заметил|осмотр|посадк|вылет|рейс)/;

export function suggestFaults(text: string, limit = 3): FaultType[] {
  const score = new Map<string, { fault: FaultType; weight: number }>();
  for (const word of normalize(text).split(/[^a-zа-я0-9]+/).filter(w => w.length >= 4 && !REPORT_NOISE.test(w))) {
    const found = filterFaults(word);
    for (const fault of found) {
      const e = score.get(fault.id), weight = 1 / found.length;
      if (e) e.weight += weight; else score.set(fault.id, { fault, weight });
    }
  }
  return [...score.values()].sort((a, b) => b.weight - a.weight).slice(0, limit).map(e => e.fault);
}

export function defectClassByVoice(text: string): string | null {
  const norm = normalize(text);
  // ВСУ: «в с у», «апу», «эй пи ю», «вспомогательная силовая установка»
  if (/(?<![а-яa-z])(?:всу|в\s+с\s+у|апу|apu|эй\s*пи\s*ю)(?![а-яa-z])|аварийный всу|вспомогат/i.test(norm)) return 'ATA49';
  if (/двигател|двигл|движ[оа]к|движки|мотор|силов|турбин|реверс|масл|компрессор|помпаж|лопатк|вентилятор.*двигат|гондол|реактивн|стружк|птиц[ауы]?\s+(?:в|засос)|засосал|посторонн[а-я]*\s+предмет|\bfod\b|\begt\b|тнд|твд|обороты|хлопк[а-я]*\s+(?:в\s+)?двигат|(?:эн|n)\s*(?:1|2|один|два)(?![а-я0-9])/i.test(norm)) return 'ATA72';
  if (/шин[аыу]?\s+(?:питани|электр|генератор|переменн|постоянн)/i.test(norm)) return 'ATA24';
  if (/шасси|колес|колёс|тормоз|стойк|пневматик|покрышк|амортизатор|шимми|антискид|автоторможен|колодк|шин(?:а|ы|у|е|ах|ами)?(?![а-я])|пробит|лопнул[а-я]*\s+(?:колес|шин|покрышк)|давлен.*шин|гидравлик|гидросистем/i.test(norm)) return 'ATA32';
  if (/навигац|авионик|радио|диспле|экран|радар|tcas|тикас|fms|gps|курсоглиссад|\bils\b|\bvor\b|инерциальн|высотомер|автопилот|автомат\s+тяги|транспондер|ответчик|метеорадар|gpws|егпвс|гирокомпас|компас|индикатор|\b(?:pfd|nd|eicas|ecam)\b|эйкас|экам|пито|датчик\s+скорости|связь\s+не|антенн/i.test(norm)) return 'ATA34';
  if (/электр|генератор|питани|сеть|аккумулятор|акб|батаре|инвертор|замыкани|предохранител|автомат\s+защиты|обесточ|напряжен|\bidg\b|привод\s+генератор|розетк|шина/i.test(norm)) return 'ATA24';
  return null;
}

/** Слова команды, которые ничего не говорят о самой неисправности */
const VOICE_STOP = new Set([
  'стоянк', 'стоян', 'борт', 'вызов', 'вызыва', 'заявк', 'задач', 'нужн', 'надо', 'пришлит', 'отправ', 'давай',
  'срочн', 'тревог', 'критическ', 'немедлен', 'экстрен', 'быстр', 'aog', 'бригад', 'команд', 'человек', 'инжене',
  'специалис', 'техник', 'мастер', 'отказ', 'неисправ', 'неиспр', 'сбой', 'проблем', 'поломк', 'сломал', 'слома',
  'ремонт', 'замен', 'чуть', 'опять', 'снова', 'тоже', 'ещ', 'еще', 'там', 'тут', 'это', 'эта', 'этот', 'есть',
  'очен', 'сильн', 'без', 'для', 'при', 'над', 'под', 'про', 'что', 'как', 'или', 'его', 'уже', 'так', 'вот',
  'слуша', 'борту', 'горит', 'загор', 'лампа', 'лампоч', 'табло', 'один', 'одна', 'два', 'две', 'три', 'четыр', 'пят', 'шест', 'сем', 'восем', 'девят', 'деся',
  // «не работает» ничего не говорит о самой неисправности; глаголы команд и роли людей — тоже
  'работ', 'стал', 'ста', 'теперь', 'подним', 'сделай', 'перевед', 'повыс', 'повтор', 'туда', 'механик', 'авионщ', 'пожалуйст', 'короче', 'значит'
]);

/** Служебное слово: основа начинается с основы из списка («проблема» → «пробле» тоже) */
const isStopWord = (t: string) => VOICE_STOP.has(t) || [...VOICE_STOP].some(w => w.length >= 4 && (t.startsWith(w) || w.startsWith(t)) && t.length >= 4);

interface VoiceIndex { fault: FaultType; name: string; kw: string; extra: string; all: string }
let voiceIndex: VoiceIndex[] | null = null;
function getVoiceIndex(catalog?: Partial<FaultCatalogState> | null): VoiceIndex[] {
  if (catalog === undefined) {
    if (voiceIndex) return voiceIndex;
    voiceIndex = allFaults().filter(f => f.id !== 'fault_other').map(fault => {
      const name = normalize(fault.name);
      const kw = normalize([fault.keywords, fault.specialization, fault.part?.name].filter(Boolean).join(' '));
      const extra = normalize([ATA_CHAPTER_NAMES[fault.ata], fault.action].filter(Boolean).join(' '));
      return { fault, name, kw, extra, all: `${name} ${kw} ${extra}` };
    });
    return voiceIndex;
  }
  return faultsOf(catalog).filter(f => f.id !== 'fault_other').map(fault => {
    const name = normalize(fault.name);
    const kw = normalize([fault.keywords, fault.specialization, fault.part?.name].filter(Boolean).join(' '));
    const extra = normalize([ATA_CHAPTER_NAMES[fault.ata], fault.action].filter(Boolean).join(' '));
    return { fault, name, kw, extra, all: `${name} ${kw} ${extra}` };
  });
}

/** Глава, названная прямо: «ATA 29», «ата 29», «глава 29», «двадцать девятая глава» (числа уже цифрами) */
function spokenChapter(text: string): string | null {
  const m = text.match(/(?<![а-яa-z])(?:ata|ата)\s*-?\s*(\d{1,2})(?!\d)|(?<![а-яa-z])глав[а-я]*\s*(\d{1,2})(?!\d)|(?<![\d])(\d{1,2})[-\s]*(?:я|ая|ой)?\s*глав/);
  const n = m && (m[1] || m[2] || m[3]);
  if (!n) return null;
  const ata = n.padStart(2, '0');
  return ATA_CHAPTER_NAMES[ata] ? ata : null;
}

/**
 * Неисправность по голосовой фразе среди всех позиций каталога.
 *  1. Ручной голосовой шаблон позиции (voice), как и раньше, в порядке каталога: шаблоны выверены
 *     на живой речи и уступают, только если человек почти дословно назвал другую позицию
 *     или прямо назвал другую главу ATA.
 *  2. Без шаблона — поиск по всему каталогу. Каждое слово фразы весит тем больше, чем реже оно
 *     встречается в каталоге («форсунка» почти однозначна, «течь» есть у многих); совпадение в
 *     названии важнее, чем в ключевых словах, главе ATA или описании работ.
 * Названная глава («ATA 29») сужает выбор, а без других слов даёт типовую неисправность главы.
 * undefined — в фразе нет ничего про неисправность.
 */
export function matchFaultByVoice(text: string, catalog?: Partial<FaultCatalogState> | null): FaultType | undefined {
  const norm = normalize(text);
  const allList = faultsOf(catalog);

  // Прямое полное совпадение с названием позиции каталога (в т.ч. добавленной пользователем)
  const exact = allList.find(f => {
    if (f.id === 'fault_other') return false;
    const fn = normalize(f.name);
    return fn.length >= 4 && norm.includes(fn);
  });
  if (exact) return exact;

  const index = getVoiceIndex(catalog);
  const words = norm.split(/[^a-zа-я0-9]+/).filter(t => t.length >= 3 && !/^\d/.test(t) && !/^(?:ata|ата|глав)/.test(t)).map(stem);
  // Глава названа номером («ATA 49») или своим названием целиком («вспомогательная силовая установка»);
  // слова названия главы дальше не голосуют за отдельные позиции
  let chapter = spokenChapter(norm);
  // Номер главы назван прямо — ищем только в ней; название главы и «ВСУ» лишь подсказка
  const chapterOnly = chapter;
  let chapterWords: string[] = [];
  // «ВСУ», «APU», «вспомогательная (силовая) установка» — глава 49, а не 71 «силовая установка» и не генератор ВСУ из электрики
  if (!chapter && /(?<![а-яa-z])(?:всу|apu)(?![а-яa-z])|вспомогательн[а-я]*\s+(?:силов[а-я]*\s+)?установк/.test(norm)) {
    chapter = '49';
    chapterWords = ['вспомогательн', 'силов', 'установ'];
  }
  if (!chapter) {
    // Самое полное совпадение: «вспомогательная силовая установка» — это 49, а не 71 «силовая установка»
    for (const [ata, title] of Object.entries(ATA_CHAPTER_NAMES)) {
      const t = normalize(title).split(/[^a-zа-я0-9]+/).filter(w => w.length >= 4).map(stem);
      if (t.length >= 2 && t.length > chapterWords.length && t.every(c => words.some(w => w.startsWith(c) || c.startsWith(w)))) { chapter = ata; chapterWords = t; }
    }
  }
  const stems = [...new Set(words.filter(t => t.length >= 3 && !isStopWord(t) && !chapterWords.some(c => t.startsWith(c) || c.startsWith(t))))];
  // Короткая основа («дым», «всу») — только с начала слова, иначе «без» нашлось бы в «безопасности»
  const has = (field: string, t: string) => t.length >= 4 ? field.includes(t) : new RegExp(`(?<![а-яa-z])${t}`).test(field);
  const weights = stems.map(t => {
    const df = index.filter(x => has(x.all, t)).length;
    return df === 0 ? 0 : Math.log(1 + index.length / df);
  });
  /** Сколько слов названия прозвучало во фразе (служебные вроде «отказ» тоже считаются) и какая это доля */
  const covered = (x: VoiceIndex) => {
    const nameStems = x.name.split(/[^a-zа-я0-9]+/).filter(w => w.length >= 3).map(stem);
    const hit = nameStems.filter(n => words.some(t => n.startsWith(t) || t.startsWith(n))).length;
    return { hit, share: nameStems.length ? hit / nameStems.length : 0 };
  };
  const coverage = (x: VoiceIndex) => covered(x).share;

  // Класс по опорным словам ограничивает выбор: «двигатель трещит» — не «трещина тормозного диска».
  // Названная глава важнее: она сама говорит, где искать
  const cls = chapter ? null : defectClassByVoice(norm);
  let best: { x: VoiceIndex; score: number } | null = null;
  for (const x of index) {
    // …но позицию, названную почти дословно, класс не отсекает («отказ датчика давления в шине» — авионика)
    if (cls && x.fault.defectId !== cls && coverage(x) < 0.75) continue;
    if (chapterOnly && x.fault.ata !== chapterOnly) continue;
    let score = 0;
    stems.forEach((t, i) => {
      if (!weights[i]) return;
      if (has(x.name, t)) score += 1.5 * weights[i];
      else if (has(x.kw, t)) score += weights[i];
      else if (has(x.extra, t)) score += 0.4 * weights[i];
    });
    if (score > 0) score += 2 * coverage(x);
    if (chapter && x.fault.ata === chapter) score += 3;
    if (!best || score > best.score) best = { x, score };
  }

  const templated = allList.find(f => f.voice?.test(norm) && (!chapterOnly || f.ata === chapterOnly));
  if (templated) {
    // Чужое название покрыто полнее, а при равной доле — большим числом слов (оно конкретнее): «ремень кресла», а не «кресло»
    const own = index.find(x => x.fault === templated);
    if (best && best.x.fault !== templated && !best.x.fault.voice) {
      const b = covered(best.x), o = own ? covered(own) : { hit: 0, share: 0 };
      if (b.share >= 0.75 && (b.share > o.share || (b.share === o.share && b.hit > o.hit))) return best.x.fault;
    }
    if (chapter && templated.ata !== chapter && best?.x.fault.ata === chapter) return best.x.fault;
    return templated;
  }
  // Порог: хотя бы одно содержательное слово в названии или ключевых словах либо названная глава
  return best && best.score >= 2 ? best.x.fault : undefined;
}
