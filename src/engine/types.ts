/** Типы ядра смены: команды, события, состояние для интерфейса, снимок для сохранения, параметры */
import type { Role } from '../core/roles';
import type { DecisionBoard } from '../services/decisionBoard';
import {
  Closure, ClosureFor, Emergency, EmergencyKind, EmergencyZone, Worker, OtoTask, TaskPriority, DispatchStat, WeatherMode, DayPart,
  DefectRequest, CustomFaultType, AirportElement, AirportConnection, AirfieldMode, CategoryCode, CrewNotification, PartPlan, PriorityActor, Stand, CrewRequirement, VehicleKind,
  DeferredDefect, MccFinding, MelCategory
} from '../types/index';
import type { MccDecisionInput } from '../services/mcc';
import type { FaultCatalogEntry, FaultCatalogState, FaultPatch } from '../constants/faultCatalog';
import type { getWeatherSpeeds } from '../services/dijkstra';
import type { VehicleParking } from '../services/vehiclePool';
import type { Courier, PartsStock } from '../services/partsLogistics';
import type { NewWorkerInput, Roster } from './roster';
import type { Regulation } from '../services/regulation';

export interface ShiftCounts { b1: number; b2: number; catA: number; vehicles: number; /** Шаттлы ЗИП */ couriers?: number }
export interface RoiMetrics { completedCount: number; systemEtaSumMinutes: number; intuitiveEtaSumMinutes: number }

export interface ShiftOperatorInfo {
  fullName: string;
  shortName: string;
  tabNo: string;
  role: 'SHIFT_LEAD' | 'DISPATCHER';
  deviceId?: string;
}

export interface ShiftOperatorsState {
  shiftLead?: ShiftOperatorInfo;
  dispatcher?: ShiftOperatorInfo;
}

/** Команды смены: всё, что может изменить состояние, проходит через dispatch */
export type EngineCommand =
  /** Оператор устройства заступил на смену: ФИО, таб. № и роль для подписи CRS и журнала */
  | { type: 'SET_SHIFT_OPERATOR'; profile: ShiftOperatorInfo }
  /** auto — вызов сценария: без сообщения диспетчеру и без снятия паузы */
  | { type: 'CREATE_CALL'; task: OtoTask; auto?: boolean }
  /** Заявка извне попадает в разбор диспетчерской, вызова и инженера ещё нет */
  /** Точка с телефона инженера в единицах карты: на сервере только про свой телефон */
  | { type: 'GPS_FIX'; workerId: string; x: number; y: number; accuracyM: number; relative?: boolean }
  | { type: 'GPS_CLEAR'; workerId: string }
  /** Живой рабочий: подключен через PWA /engineer или шлёт внешний GPS трекинг */
  | { type: 'SET_LIVE_WORKER'; workerId: string; live?: boolean }
  /** Новый тип неисправности: дальше ищется в каталоге этой смены */
  | { type: 'ADD_FAULT_TYPE'; name: string; ata: string; category: CategoryCode; requiredCrew?: CrewRequirement[] }
  | { type: 'SUBMIT_REQUEST'; request: Omit<DefectRequest, 'status' | 'reportedAtSimSec'> }
  | { type: 'REJECT_REQUEST'; requestId: string; reason: string }
  /** reason — почему отменяют: видят инженер на телефоне, журнал ТО и диаграмма Ганта */
  | { type: 'CANCEL_CALL'; taskId: string; reason?: string }
  | { type: 'PROMOTE_AOG'; taskId: string }
  /**
   * Смена приоритета вызова в обе стороны: диспетчер задаёт любой, инженер —
   * AOG или возврат к прежнему. by и workerId проставляет сервер по роли, а не клиент
   */
  | { type: 'SET_PRIORITY'; taskId: string; priority: TaskPriority; by?: PriorityActor; workerId?: string }
  | { type: 'RESPOND'; notificationId: string; accept: boolean }
  /** Инженер уже подтвердил вызов, но не может продолжить: его место занимает ближайший подходящий */
  | { type: 'WITHDRAW'; notificationId: string; reason?: string }
  | { type: 'UNASSIGN'; taskId: string; workerId: string; reason: string }
  | { type: 'MANUAL_ASSIGN'; taskId: string; workerId: string; reason?: string }
  /** Полуавтомат: диспетчер одобрил бригаду. workerIds пуст — отдать вызов ядру; edited — состав изменён против предложения */
  | { type: 'APPROVE_CREW'; taskId: string; workerIds: string[]; edited?: boolean; walkWorkerIds?: string[]; by?: string; device?: string }
  /** Начальник смены решает, снимать ли инженера с плановой работы ради критичного вызова */
  | { type: 'CASCADE_DECISION'; taskId: string; workerId: string; approve: boolean; role?: Role }
  | { type: 'UPDATE_WORKER'; workerId: string; updates: Partial<Worker> }
  /** Диспетчер перетащил свободного сотрудника: он идёт оттуда на базу, оставаясь доступным для вызовов */
  | { type: 'MOVE_WORKER'; workerId: string; x: number; y: number }
  /** Остановка/пауза движения агента без сброса маршрута (п. 3.1 ТЗ ИТ-2026) */
  | { type: 'TOGGLE_WORKER_MOVEMENT_PAUSE'; workerId: string; paused?: boolean }
  /** Изменение таймера заявки: сократить время или ускорить (п. 3.2 ТЗ ИТ-2026) */
  | { type: 'ADJUST_TASK_TIMER'; taskId: string; deltaSec?: number; setRemainingSec?: number }
  | { type: 'VEHICLE_GPS_FIX'; vehicleId: string; x: number; y: number; accuracyM?: number }
  | { type: 'AIRCRAFT_GPS_FIX'; aircraftId: string; x: number; y: number; accuracyM?: number }
  | { type: 'CONFIGURE_SHIFT'; b1: number; b2: number; catA: number; vehicles: number; couriers?: number }
  /** Парк по автопаркам: служебные машины и спецтехника по видам, не трогая занятые */
  | { type: 'SET_VEHICLE_PARK'; parkings: { id: string; capacity?: number; kinds?: Partial<Record<VehicleKind, number>> }[] }
  /** Принять сотрудника на смену по анкете: ФИО, должность, категория, база, транспорт, телефон */
  | { type: 'ADD_WORKER'; worker: NewWorkerInput }
  /** Снять сотрудника со смены (только свободного) */
  | { type: 'REMOVE_WORKER'; workerId: string }
  /** Борт вне стоянки: поставить фантомную стоянку в точке поля (x, y — проценты карты) */
  | { type: 'PLACE_PHANTOM'; id: string; x: number; y: number; aircraftType: string }
  /** Убрать фантом, на котором нет открытого вызова (диспетчер передумал) */
  | { type: 'REMOVE_PHANTOM'; id: string }
  /** Изменить регламент смены: норматив, приоритет, ожидание ответа, правила назначения (только изменённые поля) */
  | { type: 'SET_REGULATION'; regulation: Partial<Regulation> }
  /** Каталог этой смены: правка позиции действует на новые вызовы, идущие не пересчитываются */
  | { type: 'SET_FAULT_CATALOG'; faultId: string; patch: FaultPatch; reason?: string }
  | { type: 'ADD_FAULT'; fault: FaultCatalogEntry; reason?: string }
  | { type: 'REMOVE_FAULT'; faultId: string; reason?: string }
  /** Без faultId — сбросить весь каталог к исходному */
  | { type: 'RESET_FAULT_CATALOG'; faultId?: string; reason?: string }
  /** Состав бригады идущего вызова: меняет требования; пересборка — только явно */
  /** Система ТОиР сообщила, что работы по вызову закончены */
  /** Инженер прибыл к стоянке по ручной отметке в телефоне */
  | { type: 'ARRIVED_ON_SITE'; taskId: string; workerId?: string }
  | { type: 'FINISH_WORK'; taskId: string; reference?: string; note?: string }
  /** Диспетчер одобрил завершение работ (оформление CRS и перевод в COMPLETED) */
  | { type: 'APPROVE_COMPLETION'; taskId: string; by?: string; note?: string }
  /** Диспетчер вернул вызов на доработку (перевод обратно в WORKING) */
  | { type: 'REJECT_COMPLETION'; taskId: string; reason: string; extraWorkSec?: number }
  /** Складская система сообщила свободные остатки */
  | { type: 'SET_PARTS_STOCK'; items: { storeId: string; partName: string; qty: number }[] }
  | { type: 'SET_TASK_REQUIRED_CREW'; taskId: string; requiredCrew: CrewRequirement[]; rebuild?: boolean; reason?: string }
  | { type: 'RUN_SCENARIO'; scenarioId: string }
  /** source — откуда погода: «METAR UUEE 141930Z …»; без него — выбрана вручную */
  | { type: 'SET_WEATHER'; mode: WeatherMode; source?: string }
  /** Временно закрыть участок дороги или стоянку; без срока — пока не откроют вручную */
  | { type: 'ADD_CLOSURE'; kind: Closure['kind']; targets: string[]; label: string; reason: string; durationMin?: number; for?: ClosureFor; source?: Closure['source']; sourceDetail?: Record<string, any> }
  | { type: 'CLEAR_CLOSURE'; id: string }
  /** Сценарий показа: перекрыть участок на пути бригады этого вызова */
  | { type: 'CLOSE_ON_ROUTE'; taskId: string }
  /** ЧС: люди из зоны уходят в укрытия, вызовы в зоне на паузе без штрафа, перекличка до отбоя */
  | { type: 'DECLARE_EMERGENCY'; kind: EmergencyKind; zone: EmergencyZone; reason?: string }
  | { type: 'CLEAR_EMERGENCY' }
  /** С телефона: тревогу получил; sheltered — уже в укрытии. workerId на сервере ставится по входу */
  | { type: 'EMERGENCY_ACK'; workerId: string; sheltered?: boolean }
  /** Инженер после осмотра: что нашёл. workerId на сервере ставится по входу; без него — от диспетчерской или API */
  | { type: 'MCC_FINDING'; taskId: string; finding: MccFinding; workerId?: string; note?: string; melCategory?: MelCategory; dueDays?: number }
  /** Решение MCC по дефекту: устранить, отложить по MEL, AOG, не подтвердился. by — кто решил (логин) */
  | ({ type: 'MCC_DECISION'; taskId: string; by?: string } & MccDecisionInput)
  | { type: 'SET_SPEED'; speed: number }
  | { type: 'SET_PAUSED'; paused: boolean }
  | { type: 'SET_MANUAL_ACK'; workerIds: string[] }
  | { type: 'SET_AIRFIELD'; mode: AirfieldMode; customElements: AirportElement[]; customConnections: AirportConnection[] };

export type EngineCommandType = EngineCommand['type'];

/** События наружу: сообщения диспетчеру, решения назначения и тревоги для журнала */
export type EngineEvent =
  | { type: 'toast'; message: string; durationMs: number }
  | { type: 'decision'; simSec: number; stat: DispatchStat; task: OtoTask }
  | { type: 'alert'; kind: 'AOG_NO_REPLY'; simSec: number; taskId: string; workerId: string; workerName: string; standLabel: string }
  | { type: 'alert'; kind: 'PRIORITY_CHANGED'; simSec: number; taskId: string; standLabel: string; from: TaskPriority; to: TaskPriority; by: PriorityActor; workerName?: string }
  | { type: 'logistics'; simSec: number; taskId: string; plan: PartPlan }
  | { type: 'journal'; kind: 'sla_risk_warning' | 'sla_breached' | 'route_recalculated' | 'fsm_transition_blocked'; simSec: number; data: Record<string, any> };

/** Всё, что показывает интерфейс */
export interface EngineState {
  /** Таблица решений начальника смены: открытые вызовы по риску, кто едет и кто вместо него */
  decisionBoard?: DecisionBoard;
  simClockSec: number;
  simSpeed: number;
  isPaused: boolean;
  weatherMode: WeatherMode;
  /** Действующие временные закрытия участков и стоянок */
  closures: Closure[];
  /** Действующая ЧС: зона, укрытия, перекличка; null — нет */
  emergency: Emergency | null;
  /** Завершённые ЧС смены: хронология для отчёта */
  emergencyLog: Emergency[];
  /** Открытые отложенные дефекты (по MEL): кто, что, до какого срока */
  deferredDefects: DeferredDefect[];
  /** День или ночь по часам смены: наступает сам в 22:00 и 06:00 */
  dayPart: DayPart;
  /** Час суток, с которого стартовала смена (часы симуляции = 0) */
  shiftStartHour: number;
  airfieldMode: AirfieldMode;
  workers: Worker[];
  tasks: OtoTask[];
  archivedTasks: OtoTask[];
  allHistoricalTasks: OtoTask[];
  notifications: CrewNotification[];
  dispatchStats: DispatchStat[];
  roiMetrics: RoiMetrics;
  activeScenarioName: string;
  isStressTestActive: boolean;
  manualAckWorkerIds: string[];
  shiftCounts: ShiftCounts;
  /** Пул машин на автопарках: нужен клиенту, чтобы предпросмотр совпадал с решением */
  vehiclePool: VehicleParking[];
  /** Действующие скорости (погода) — по той же причине */
  weatherSpeeds: ReturnType<typeof getWeatherSpeeds>;
  /** Схема своего полигона: диспетчерская на сервере видит ту же карту */
  customElements: AirportElement[];
  customConnections: AirportConnection[];
  /** Шаттлы ЗИП: везут детали со склада к бортам */
  couriers: Courier[];
  /** Остатки складов ЗИП */
  partsStock?: PartsStock;
  /** Действующий регламент смены: у каждой смены свой, диспетчерская показывает его в «Параметрах» */
  regulation: Regulation;
  /** Фантомные стоянки: борты, вставшие вне стоянки (рулёжка, полоса, перрон) */
  phantoms: Stand[];
  /** Заявки извне: новые ждут разбора диспетчерской */
  requests: DefectRequest[];
  /** Добавленные типы — прежнее поле для старых экранов и снимков */
  customFaults: CustomFaultType[];
  /** Правки и добавления каталога этой смены: на сервере у каждой смены свои */
  faultCatalog: FaultCatalogState;
  /** Операторы рабочих мест: начальник смены и диспетчер (для CRS, журнала ТО и аудита) */
  shiftOperators?: ShiftOperatorsState;
}

export interface AirfieldSnapshot {
  workers: Worker[];
  tasks: OtoTask[];
  allHistoricalTasks: OtoTask[];
  stats: DispatchStat[];
  roiMetrics: RoiMetrics;
  simClockSec: number;
  scenarioName: string;
  /** Смена аэропорта целиком: вызовы в архиве, принятые и снятые, численность (снимки до разделения смен — без них) */
  archivedTasks?: OtoTask[];
  roster?: Roster;
  shiftCounts?: ShiftCounts;
}

/** Полный снимок для сохранения и восстановления (в том числе глобальных частей) */
export interface EngineSnapshot {
  v: 1;
  /** Какая модель Шереметьево была в ядре (SVO_SCHEME): координаты смены относятся к ней. Нет — модель из OpenStreetMap */
  svoScheme?: string;
  state: EngineState;
  customElements: AirportElement[];
  customConnections: AirportConnection[];
  lastSeenTasks: OtoTask[];
  lastStressSpawnSimSec: number;
  standCooldowns: [string, number][];
  deficitActive: boolean;
  scenarioWeather: boolean;
  scheduled: { atSimSec: number; command: EngineCommand }[];
  /** Смены покинутых аэропортов: ключ — 'SVO' или отпечаток схемы своего полигона (engine/airports.ts) */
  airports?: Record<string, AirfieldSnapshot>;
  /** Снимки до смен по аэропортам: Шереметьево и один свой полигон */
  modeSnapshots?: { SVO?: AirfieldSnapshot; CUSTOM?: AirfieldSnapshot };
  weatherSpeeds: ReturnType<typeof getWeatherSpeeds>;
  vehiclePool: VehicleParking[];
  scenarioSilent?: string[];
  demo?: DemoState | null;
  /** Принятые и снятые сверх сгенерированной смены */
  roster?: Roster;
}

export interface EngineOptions {
  airfieldMode?: AirfieldMode;
  customElements?: AirportElement[];
  customConnections?: AirportConnection[];
  shiftCounts?: ShiftCounts;
  simSpeed?: number;
  /** Час суток старта смены (по умолчанию 08:00); дальше день и ночь сменяются сами */
  shiftStartHour?: number;
  /** Часы реального времени (мс) — для отметок времени и ID; подменяются в тестах */
  now?: () => number;
  /** Источник случайности для сценариев и ID; подменяется в тестах */
  rand?: () => number;
}

export const ZERO_ROI: RoiMetrics = { completedCount: 0, systemEtaSumMinutes: 0, intuitiveEtaSumMinutes: 0 };

/** Шаг сценария «Показ с телефоном» */
export interface DemoState {
  stage: 'WAIT_PHONE' | 'CALL' | 'PAUSE_AOG' | 'AOG' | 'PAUSE_CANCEL' | 'CANCEL';
  /** С какого момента модели шаг идёт (у паузы — когда она кончается) */
  since: number;
  workerId?: string;
  taskId?: string;
}

export const SCENARIO_NAMES: Record<string, string> = {
  phoneDemo: 'Показ с телефоном',
  stop: 'Базовый режим',
  pilotRequest: 'Заявка от пилота',
  standard: 'Обычный вызов',
  night: 'Наступление ночи',
  walkStoreCall: 'Деталь пешком',
  vehicleStoreCall: '2 точки (авто+ЗИП)',
  dataDiscrepancy: 'Рассогласование данных (6.2.1)',
  faultSpecialVehicle: 'Спец-авто',
  specialVehicle: 'Спец-авто',
  specialVehicleDemo: 'Спец-авто',
  part: 'Деталь со склада',
  shuttles: 'Шаттлов меньше, чем заявок',
  aogSilent: 'AOG без ответа',
  series: 'Серия вызовов',
  peak: 'Час пик (10 бортов)',
  hellish: 'Поток вызовов',
  aog: 'Перехват AOG',
  closure: 'Закрытие участка',
  airRaid: 'Воздушная опасность',
  deficit: 'Кадровый дефицит',
  aogWave: 'Несколько AOG сразу',
  snow: 'Снегопад',
  remote: 'Удалённые стоянки',
  slaBreach: 'Превышение SLA',
  aogDefect: 'AOG-дефект',
  reset: 'Базовый режим'
};

/** Кандидат на вызов в форме диспетчера: кто свободен, с допуском, и за сколько доберётся */
/** Сотрудник в конструкторе бригады (полуавтомат): fits — какие требуемые квалификации вызова он закрывает */
export interface CrewOption {
  workerId: string;
  workerName: string;
  categoryCode: CategoryCode;
  etaMinutes: number;
  vehicleLabel: string;
  fits: CategoryCode[];
}

/** Варианты для конструктора: требование вызова, предложение системы и все свободные по времени прибытия */
export interface CrewOptions {
  taskId: string;
  need: { categoryCode: CategoryCode; count: number }[];
  /** Кого отправила бы система в автомате; пусто — сейчас некого (waitingReason) */
  proposal: string[];
  waitingReason?: string;
  workers: CrewOption[];
  slaMinutes: number;
}

export interface DispatchCandidate {
  workerId: string;
  workerName: string;
  categoryCode: CategoryCode;
  etaMinutes: number;
  vehicleLabel: string;
}
