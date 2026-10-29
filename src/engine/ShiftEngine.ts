/**
 * ============================================================================
 * ЯДРО СМЕНЫ (SHIFT ENGINE)
 * ----------------------------------------------------------------------------
 * Вся предметная логика смены ОТО в одном классе без React и без DOM:
 * часы симуляции, движение сотрудников по графу, очередь и назначение,
 * уведомления и ответы, сценарии, погода, состав смены.
 *
 * Один и тот же движок работает в двух местах:
 *   — на сервере LineOps: единственный источник истины смены, его состояние
 *     раздаётся диспетчерским и телефонам инженеров;
 *   — в браузере без сервера: статическое демо работает как прежде.
 *
 * Вход только два:
 *   dispatch(команда) — действие человека или системы;
 *   advance(dtSec)    — ход времени (реальные секунды; ускорение — simSpeed).
 * Выход: getState() и события (подписка on()).
 *
 * Модули dijkstra / vehiclePool хранят часть состояния глобально (погода,
 * пул машин, схема своего полигона). Поэтому в одном процессе работает один
 * движок; это осознанное ограничение, снимок движка эти части сохраняет.
 * ============================================================================
 */

import {
  Worker, OtoTask, WorkerStatus, TaskPriority, TaskCrewMember, CategoryCode, DispatchStat, WeatherMode, DayPart,
  AirportElement, AirportConnection, AirfieldMode, Stand, Facility, CrewNotification, PartPlan, PriorityActor, PriorityChange
} from '../types/index';
import { SVO_STANDS, REAL_SVO_FACILITIES, DEFECT_TYPES } from '../constants/index';
import {
  getSvoPatrolWaypoints,
  svoWaypointsFrom,
  calculateWorkerToStandEta,
  findNaiveNearestWorkerOfCategory,
  applyWeatherOverrides,
  resetWeatherOverrides,
  getWeatherSpeeds,
  restoreWeatherSpeeds,
  configureCustomAirport
} from '../services/dijkstra';
import {
  extractCustomStands,
  extractCustomFacilities,
  calculateModularWorkerEta,
  getCustomPatrolWaypoints,
  getCustomReturnToBaseWaypoints,
  computeCustomAirfieldRoute
} from '../services/airfieldGraph';
import { spawnAirfieldShift } from '../services/shiftSpawner';
import { getVehiclePool, returnVehicle, snapshotVehiclePool, restoreVehiclePool, takeVehicle, VehicleParking } from '../services/vehiclePool';
import { canServe } from '../core/qualification';
import { computeDispatchPlan, pathSpeedFor, candidateKey } from '../core/dispatcher';
import { runAlgorithmBenchmark, AlgorithmBenchmarkResult } from '../services/algorithmBenchmark';
import { formatSimClock } from '../utils/time';
import { callCounts, computeStandHeat, heatWeight } from '../services/standHeat';
import { canMoveWorker } from '../utils/workerStatus';
import { WEATHER_PROFILES } from '../core/weather';
import { SVO_STAND_GROUPS } from '../constants';
import { DAY_PART_PROFILES, DEFAULT_SHIFT_START_HOUR, adjustSpeed, dayPartAt, shiftStartFor, timeOfDay } from '../core/dayPart';
import { diffCrewNotifications, applyAutoAck, DECLINE_COOLDOWN_SEC } from '../services/crewNotifications';
import { Courier, DEFAULT_COURIERS, PART_PICKUP_MIN, SVO_PARTS_STORE_LABEL, partForTask, planPartLogistics, spawnCouriers, speedForPath } from '../services/partsLogistics';
import { buildCallTask } from '../services/callFactory';
import type { VehicleKind } from '../types';
import { calculateDriveVia, calculateWorkerViaPointEta, vertexCoord } from '../services/dijkstra';
import { partNoteFor } from '../services/crewNotifications';

import { NO_REPLY_TIMEOUT_SEC, AOG_REPLY_TIMEOUT_SEC, replyTimeoutSec } from '../core/replyTimeouts';
export { NO_REPLY_TIMEOUT_SEC, AOG_REPLY_TIMEOUT_SEC };

export interface ShiftCounts { b1: number; b2: number; catA: number; vehicles: number; /** Шаттлы ЗИП */ couriers?: number }
export interface RoiMetrics { completedCount: number; systemEtaSumMinutes: number; intuitiveEtaSumMinutes: number }

/** Команды смены: всё, что может изменить состояние, проходит через dispatch */
export type EngineCommand =
  /** auto — вызов сценария: без сообщения диспетчеру и без снятия паузы */
  | { type: 'CREATE_CALL'; task: OtoTask; auto?: boolean }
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
  | { type: 'MANUAL_ASSIGN'; taskId: string; workerId: string }
  | { type: 'UPDATE_WORKER'; workerId: string; updates: Partial<Worker> }
  /** Диспетчер перетащил свободного сотрудника: он идёт оттуда на базу, оставаясь доступным для вызовов */
  | { type: 'MOVE_WORKER'; workerId: string; x: number; y: number }
  | { type: 'CONFIGURE_SHIFT'; b1: number; b2: number; catA: number; vehicles: number; couriers?: number }
  | { type: 'RUN_SCENARIO'; scenarioId: string }
  /** source — откуда погода: «METAR UUEE 141930Z …»; без него — выбрана вручную */
  | { type: 'SET_WEATHER'; mode: WeatherMode; source?: string }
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
  | { type: 'logistics'; simSec: number; taskId: string; plan: PartPlan };

/** Всё, что показывает интерфейс */
export interface EngineState {
  simClockSec: number;
  simSpeed: number;
  isPaused: boolean;
  weatherMode: WeatherMode;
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
}

interface AirfieldSnapshot {
  workers: Worker[];
  tasks: OtoTask[];
  allHistoricalTasks: OtoTask[];
  stats: DispatchStat[];
  roiMetrics: RoiMetrics;
  simClockSec: number;
  scenarioName: string;
}

/** Полный снимок для сохранения и восстановления (в том числе глобальных частей) */
export interface EngineSnapshot {
  v: 1;
  state: EngineState;
  customElements: AirportElement[];
  customConnections: AirportConnection[];
  lastSeenTasks: OtoTask[];
  lastStressSpawnSimSec: number;
  standCooldowns: [string, number][];
  deficitActive: boolean;
  scenarioWeather: boolean;
  scheduled: { atSimSec: number; command: EngineCommand }[];
  modeSnapshots: { SVO?: AirfieldSnapshot; CUSTOM?: AirfieldSnapshot };
  weatherSpeeds: ReturnType<typeof getWeatherSpeeds>;
  vehiclePool: VehicleParking[];
  scenarioSilent?: string[];
  demo?: DemoState | null;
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

const ZERO_ROI: RoiMetrics = { completedCount: 0, systemEtaSumMinutes: 0, intuitiveEtaSumMinutes: 0 };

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
  standard: 'Обычный вызов',
  night: 'Наступление ночи',
  faultSpecialVehicle: 'Спецтехника по неисправности',
  part: 'Деталь со склада',
  shuttles: 'Шаттлов меньше, чем заявок',
  aogSilent: 'AOG без ответа',
  series: 'Серия вызовов',
  peak: 'Час пик (10 бортов)',
  hellish: 'Экстремальная нагрузка',
  aog: 'Перехват AOG',
  deficit: 'Кадровый дефицит',
  snow: 'Снегопад',
  remote: 'Удалённые стоянки',
  slaBreach: 'Превышение SLA',
  aogDefect: 'AOG-дефект',
  reset: 'Базовый режим'
};

/**
 * Ядро, чьё окружение сейчас лежит в общих модулях: скорости по погоде
 * (dijkstra), пул машин на автопарках (vehiclePool), схема своего полигона.
 * На сервере несколько смен живут в одном процессе — перед любым действием
 * ядро возвращает своё окружение (enter), а прежнее сохраняет себе. С одним
 * ядром (браузер) переключений нет.
 */
let activeEngine: ShiftEngine | null = null;

const sameLayout = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * Сдвиг вдоль ломаной на budget (% карты): остаток хода переносится на
 * следующие отрезки, поэтому на поворотах нет ни прыжков, ни потерь скорости.
 */
function followPath(x: number, y: number, wp: { x: number; y: number }[], idx: number, budget: number) {
  while (budget > 1e-9 && idx < wp.length - 1) {
    const t = wp[idx + 1];
    const d = Math.hypot(t.x - x, t.y - y);
    if (d <= budget) { x = t.x; y = t.y; idx++; budget -= d; }
    else { x += (t.x - x) * (budget / d); y += (t.y - y) * (budget / d); budget = 0; }
  }
  return { x, y, idx, done: idx >= wp.length - 1 };
}

/** Новый маршрут начинается с того места, где сотрудник стоит, а не с ближайшей точки ребра */
function startFromHere(x: number, y: number, wp: { x: number; y: number }[]) {
  return wp.length > 0 && Math.hypot(wp[0].x - x, wp[0].y - y) > 0.01 ? [{ x, y }, ...wp] : wp;
}

export class ShiftEngine {
  // --- конфигурация полигона
  private airfieldMode: AirfieldMode;
  private customElements: AirportElement[];
  private customConnections: AirportConnection[];
  private activeStands: Stand[] = SVO_STANDS;
  private activeFacilities: Facility[] = REAL_SVO_FACILITIES;
  private standById = new Map<string, Stand>();

  // --- состояние смены
  private simClockSec = 0;
  private simSpeed: number;
  private isPaused = false;
  private weatherMode: WeatherMode = 'CLEAR';
  private dayPart: DayPart = 'DAY';
  private shiftStartHour = DEFAULT_SHIFT_START_HOUR;
  /** Час старта смены при создании ядра: к нему часы возвращаются после сброса */
  private baseShiftStartHour = DEFAULT_SHIFT_START_HOUR;
  private shiftCounts: ShiftCounts;
  private workers: Worker[];
  private tasks: OtoTask[] = [];
  private archivedTasks: OtoTask[] = [];
  private allHistoricalTasks: OtoTask[] = [];
  private notifications: CrewNotification[] = [];
  private lastSeenTasks: OtoTask[] = [];
  private stats: DispatchStat[] = [];
  private roi: RoiMetrics = { ...ZERO_ROI };
  private scenarioName = 'Оперативный план';
  private stressActive = false;
  private lastStressSpawnSimSec = 0;
  private standCooldowns = new Map<string, number>();
  private manualAck: ReadonlySet<string> = new Set();
  private deficitActive = false;
  private scenarioWeather = false;
  private modeSnapshots: { SVO?: AirfieldSnapshot; CUSTOM?: AirfieldSnapshot } = {};
  /** Действия сценариев, отложенные по симуляционному времени */
  private scheduled: { atSimSec: number; command: EngineCommand }[] = [];
  /** Накопленное реальное время для сверки уведомлений раз в 100 мс */
  private notifyAccumSec = 0;
  private couriers: Courier[] = [];
  /** Сценарий «AOG без ответа»: эти сотрудники не подтверждают вызов сами */
  private scenarioSilent = new Set<string>();
  /** Сценарий «Показ с телефоном»: какой шаг идёт, чей телефон, какой вызов ждём */
  private demo: DemoState | null = null;

  /** Растёт при каждом изменении — хост решает, когда публиковать */
  version = 0;

  private listeners = new Set<(e: EngineEvent) => void>();
  private readonly now: () => number;
  private readonly rand: () => number;

  /** Окружение этого ядра, пока активно другое */
  private ctxWeather: ReturnType<typeof getWeatherSpeeds> | null = null;
  private ctxPool: VehicleParking[] = [];

  private enter() {
    if (activeEngine === this) return;
    activeEngine?.saveContext();
    activeEngine = this;
    configureCustomAirport(this.customElements, this.customConnections);
    if (this.ctxWeather) restoreWeatherSpeeds(this.ctxWeather); else resetWeatherOverrides();
    restoreVehiclePool(this.ctxPool);
  }

  private saveContext() {
    this.ctxWeather = getWeatherSpeeds();
    this.ctxPool = snapshotVehiclePool();
  }

  constructor(opts: EngineOptions = {}) {
    // Новое ядро при уже работающем другом: окружение того сохраняется, у этого — чистое
    if (activeEngine && activeEngine !== this) {
      activeEngine.saveContext();
      resetWeatherOverrides();
    }
    activeEngine = this;
    this.airfieldMode = opts.airfieldMode ?? 'SVO';
    this.customElements = opts.customElements ?? [];
    this.customConnections = opts.customConnections ?? [];
    this.shiftCounts = opts.shiftCounts ?? { b1: 22, b2: 12, catA: 6, vehicles: 20 };
    this.simSpeed = opts.simSpeed ?? 5;
    this.baseShiftStartHour = this.shiftStartHour = opts.shiftStartHour ?? DEFAULT_SHIFT_START_HOUR;
    this.dayPart = dayPartAt(this.shiftStartHour, 0);
    this.now = opts.now ?? Date.now;
    this.rand = opts.rand ?? Math.random;
    configureCustomAirport(this.customElements, this.customConnections);
    this.applyEnvironment();
    this.recomputeAirfield();
    this.workers = this.spawnShift();
    this.couriers = this.spawnCouriersForAirfield();
  }

  // ===========================================================================
  // Публичный интерфейс
  // ===========================================================================

  on(listener: (e: EngineEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  getState(): EngineState {
    this.enter();
    return {
      simClockSec: this.simClockSec,
      simSpeed: this.simSpeed,
      isPaused: this.isPaused,
      weatherMode: this.weatherMode,
      dayPart: this.dayPart,
      shiftStartHour: this.shiftStartHour,
      airfieldMode: this.airfieldMode,
      workers: this.workers,
      tasks: this.tasks,
      archivedTasks: this.archivedTasks,
      allHistoricalTasks: this.allHistoricalTasks,
      notifications: this.notifications,
      dispatchStats: this.stats,
      roiMetrics: this.roi,
      activeScenarioName: this.scenarioName,
      isStressTestActive: this.stressActive,
      manualAckWorkerIds: [...this.manualAck],
      shiftCounts: this.shiftCounts,
      vehiclePool: getVehiclePool(),
      weatherSpeeds: getWeatherSpeeds(),
      customElements: this.customElements,
      customConnections: this.customConnections,
      couriers: this.couriers
    };
  }

  getStands(): Stand[] { return this.activeStands; }
  getFacilities(): Facility[] { return this.activeFacilities; }

  dispatch(cmd: EngineCommand): void {
    this.enter();
    switch (cmd.type) {
      case 'CREATE_CALL': return cmd.auto ? this.insertTask(cmd.task) : this.submitTask(cmd.task);
      case 'CANCEL_CALL': return this.cancelTask(cmd.taskId, cmd.reason);
      case 'PROMOTE_AOG': return this.setTaskPriority(cmd.taskId, 'AOG', 'DISPATCHER');
      case 'SET_PRIORITY': return this.setTaskPriority(cmd.taskId, cmd.priority, cmd.by ?? 'DISPATCHER', cmd.workerId);
      case 'RESPOND': return this.respondToNotification(cmd.notificationId, cmd.accept);
      case 'WITHDRAW': return this.withdrawFromCall(cmd.notificationId, cmd.reason || 'не может продолжить');
      case 'UNASSIGN': return this.declineAssignment(cmd.taskId, cmd.workerId, cmd.reason, true);
      case 'MANUAL_ASSIGN': return this.manuallyAssignTask(cmd.taskId, cmd.workerId);
      case 'UPDATE_WORKER': return this.updateWorker(cmd.workerId, cmd.updates);
      case 'MOVE_WORKER': return this.moveWorker(cmd.workerId, cmd.x, cmd.y);
      case 'CONFIGURE_SHIFT': return this.applyShiftConfig(cmd.b1, cmd.b2, cmd.catA, cmd.vehicles, cmd.couriers);
      case 'RUN_SCENARIO': return this.runScenario(cmd.scenarioId);
      case 'SET_WEATHER': return this.setWeather(cmd.mode, cmd.source);
      case 'SET_SPEED': this.simSpeed = Math.max(0, Math.min(100, cmd.speed)); return this.touch();
      case 'SET_PAUSED': this.isPaused = cmd.paused; return this.touch();
      case 'SET_MANUAL_ACK': return this.setManualAck(cmd.workerIds);
      case 'SET_AIRFIELD': return this.setAirfield(cmd.mode, cmd.customElements, cmd.customConnections);
    }
  }

  /**
   * Ход времени на dtSec реальных секунд. Длинный промежуток (вкладка спала,
   * сервер под нагрузкой) отрабатывается короткими шагами не длиннее 0.1 с,
   * чтобы движение по графу не «прыгало».
   */
  advance(dtSec: number, maxCatchUpSec = 30): void {
    this.enter();
    let remaining = Math.min(maxCatchUpSec, Math.max(0, dtSec));
    while (remaining > 1e-6) {
      const dt = Math.min(0.1, remaining);
      this.step(dt);
      remaining -= dt;
    }
  }

  /**
   * Предпросмотр предложения для формы вызова: то же ядро назначения и тот же
   * выбор доставки детали, что и при реальной отправке; состояние не меняется.
   */
  previewDispatch(task: OtoTask): { crew: TaskCrewMember[]; waitingReason?: string; partPlan?: PartPlan } {
    this.enter();
    const poolSnapshot = snapshotVehiclePool();
    try {
      const draft = this.withPart(task);
      const plan = computeDispatchPlan({
        tasks: [...this.tasks, { ...draft, crew: [], status: 'QUEUED' }],
        workers: this.dispatchableWorkers(),
        standById: this.standById,
        calculateEta: this.calculateEta,
        findNaiveNearest: this.findNaiveNearest
      });
      const out = plan.dispatchedTasks[task.id];
      if (!out || out.status !== 'DISPATCHED') return { crew: [], waitingReason: plan.waitingReasons[task.id] };
      if (!draft.part) return { crew: out.crew };
      const stand = this.standById.get(out.standId);
      const byId = new Map(this.workers.map(w => [w.id, w]));
      const [choice] = stand
        ? planPartLogistics([{ task: { ...out, part: draft.part }, stand, crewWorkers: out.crew.map(m => byId.get(m.workerId)).filter((w): w is Worker => !!w) }], this.couriers, this.simClockSec)
        : [];
      const crew = choice?.carrierMember ? out.crew.map(m => (m.workerId === choice.carrierMember!.workerId ? choice.carrierMember! : m)) : out.crew;
      return { crew, partPlan: choice?.plan };
    } finally {
      restoreVehiclePool(poolSnapshot);
    }
  }

  runBenchmark(): AlgorithmBenchmarkResult[] {
    this.enter();
    return runAlgorithmBenchmark({
      tasks: this.tasks,
      workers: this.workers,
      standById: this.standById,
      calculateEta: this.calculateEta,
      findNaiveNearest: (cat, s, wrks, busy) => findNaiveNearestWorkerOfCategory(cat, s, wrks, busy || new Set(), this.calculateEta),
      facilities: this.activeFacilities
    });
  }

  /** Полный снимок смены для сохранения в БД */
  snapshot(): EngineSnapshot {
    this.enter();
    return JSON.parse(JSON.stringify({
      v: 1,
      state: this.getState(),
      customElements: this.customElements,
      customConnections: this.customConnections,
      lastSeenTasks: this.lastSeenTasks,
      lastStressSpawnSimSec: this.lastStressSpawnSimSec,
      standCooldowns: [...this.standCooldowns],
      deficitActive: this.deficitActive,
      scenarioWeather: this.scenarioWeather,
      scheduled: this.scheduled,
      modeSnapshots: this.modeSnapshots,
      weatherSpeeds: getWeatherSpeeds(),
      vehiclePool: snapshotVehiclePool(),
      scenarioSilent: [...this.scenarioSilent],
      demo: this.demo
    } satisfies EngineSnapshot));
  }

  /** Восстановление смены из снимка (после перезапуска сервера) */
  static restore(snap: EngineSnapshot, opts: Pick<EngineOptions, 'now' | 'rand'> = {}): ShiftEngine {
    const s = snap.state;
    const e = new ShiftEngine({
      airfieldMode: s.airfieldMode,
      customElements: snap.customElements,
      customConnections: snap.customConnections,
      shiftCounts: s.shiftCounts,
      simSpeed: s.simSpeed,
      ...opts
    });
    e.simClockSec = s.simClockSec;
    e.isPaused = s.isPaused;
    // Снимки до разделения погоды и времени суток хранили ночь как режим погоды
    const legacyNight = (s.weatherMode as string) === 'NIGHT';
    e.weatherMode = legacyNight ? 'CLEAR' : s.weatherMode;
    e.shiftStartHour = legacyNight ? shiftStartFor(23, s.simClockSec) : (s.shiftStartHour ?? DEFAULT_SHIFT_START_HOUR);
    e.dayPart = dayPartAt(e.shiftStartHour, s.simClockSec);
    e.workers = s.workers;
    e.tasks = s.tasks;
    e.archivedTasks = s.archivedTasks;
    e.allHistoricalTasks = s.allHistoricalTasks;
    e.notifications = s.notifications;
    e.stats = s.dispatchStats;
    e.roi = s.roiMetrics;
    e.scenarioName = s.activeScenarioName;
    e.stressActive = s.isStressTestActive;
    e.manualAck = new Set(s.manualAckWorkerIds);
    e.lastSeenTasks = snap.lastSeenTasks;
    e.lastStressSpawnSimSec = snap.lastStressSpawnSimSec;
    e.standCooldowns = new Map(snap.standCooldowns);
    e.deficitActive = snap.deficitActive;
    e.scenarioWeather = snap.scenarioWeather;
    e.scheduled = snap.scheduled;
    e.modeSnapshots = snap.modeSnapshots;
    e.couriers = s.couriers ?? e.couriers;
    e.scenarioSilent = new Set(snap.scenarioSilent ?? []);
    e.demo = snap.demo ?? null;
    restoreWeatherSpeeds(snap.weatherSpeeds);
    if (legacyNight) e.applyEnvironment();
    restoreVehiclePool(snap.vehiclePool);
    e.touch();
    return e;
  }

  // ===========================================================================
  // Служебное
  // ===========================================================================

  private touch() {
    this.syncDayPart();
    this.version++;
  }

  private emit(e: EngineEvent) {
    for (const l of this.listeners) l(e);
  }

  private toast(message: string, durationMs = 4000) {
    this.emit({ type: 'toast', message, durationMs });
  }

  private get isCustomMode() { return this.airfieldMode === 'CUSTOM'; }

  private recomputeAirfield() {
    if (this.isCustomMode && this.customElements.length > 0) {
      const cStands = extractCustomStands(this.customElements);
      this.activeStands = cStands.length > 0 ? cStands : SVO_STANDS;
      this.activeFacilities = extractCustomFacilities(this.customElements);
    } else {
      this.activeStands = SVO_STANDS;
      this.activeFacilities = REAL_SVO_FACILITIES;
    }
    this.standById = new Map(this.activeStands.map(s => [s.id, s]));
  }

  private spawnShift(counts: ShiftCounts = this.shiftCounts): Worker[] {
    return spawnAirfieldShift({
      withRatings: true,
      b1Count: counts.b1,
      b2Count: counts.b2,
      catACount: counts.catA,
      vehiclesCount: counts.vehicles,
      customElements: this.customElements,
      customConnections: this.customConnections,
      customFacilities: this.activeFacilities,
      customStands: this.activeStands,
      isCustomMode: this.isCustomMode
    });
  }

  /** Шаттлы ЗИП есть только на Шереметьево: склады своего полигона не размечены */
  private spawnCouriersForAirfield(): Courier[] {
    return this.isCustomMode ? [] : spawnCouriers(this.shiftCounts.couriers ?? DEFAULT_COURIERS);
  }

  /** Деталь нужна только на Шереметьево (там размечены склады ЗИП) */
  private withPart(task: OtoTask): OtoTask {
    if (this.isCustomMode || task.part !== undefined) return task;
    const part = partForTask(task);
    return part ? { ...task, part } : task;
  }

  /** Работы можно начинать: деталь не нужна, уже у борта или её несёт сам инженер бригады */
  private partReady(task: OtoTask): boolean {
    const p = task.partPlan;
    if (task.part && !p) return false;
    if (!p || p.mode === 'NONE') return true;
    if (p.mode === 'COURIER') return p.delivered;
    // Деталь у борта, когда у борта тот, кто её несёт
    return task.crew.some(m => m.workerId === p.carrierWorkerId);
  }

  /**
   * Планы доставки детали для заявок, которым только что назначена бригада.
   * Вызывается сразу после назначения, до рассылки уведомлений: несущий
   * деталь получает уже маршрут через склад.
   */
  private planLogistics() {
    // Ядро назначения может заменить сотрудника в уже назначенной бригаде (рядом
    // освободился более быстрый). Если выбыл тот, кто нёс деталь, план устарел:
    // без пересмотра работы начались бы без детали
    this.tasks = this.tasks.map(t =>
      t.status === 'DISPATCHED' && t.partPlan?.mode === 'VIA_STORE' && !t.crew.some(m => m.workerId === t.partPlan!.carrierWorkerId)
        ? { ...t, partPlan: undefined }
        : t);
    const pending = this.tasks.filter(t => t.status === 'DISPATCHED' && t.part && !t.partPlan);
    if (pending.length === 0) return;
    const workerById = new Map(this.workers.map(w => [w.id, w]));
    const inputs = pending.flatMap(task => {
      const stand = this.standById.get(task.standId);
      if (!stand) return [];
      return [{ task, stand, crewWorkers: task.crew.map(m => workerById.get(m.workerId)).filter((w): w is Worker => !!w) }];
    });
    const choices = planPartLogistics(inputs, this.couriers, this.simClockSec);

    for (const ch of choices) {
      const plan = ch.plan;
      this.tasks = this.tasks.map(t => {
        if (t.id !== ch.taskId) return t;
        const crew = ch.carrierMember ? t.crew.map(m => (m.workerId === ch.carrierMember!.workerId ? ch.carrierMember! : m)) : t.crew;
        return { ...t, partPlan: plan, crew, maxEtaMinutes: Math.max(...crew.map(m => m.etaMinutes)) };
      });
      if (plan.mode === 'VIA_STORE' && ch.carrierMember) {
        const m = ch.carrierMember;
        this.workers = this.workers.map(w => w.id === m.workerId
          ? { ...w, pathWaypoints: m.waypoints, currentSegmentIndex: 0, pathSpeedPctPerSimSec: pathSpeedFor(m) }
          : w);
      }
      if (plan.mode === 'COURIER' && ch.courierRoute) {
        const r = ch.courierRoute;
        this.couriers = this.couriers.map(c => c.id === plan.courierId
          ? { ...c, status: 'DELIVERING', taskId: ch.taskId, pathWaypoints: r.waypoints, currentSegmentIndex: 0,
              speedPctPerSimSec: speedForPath(r.waypoints, r.driveMinutes), loadSecRemaining: PART_PICKUP_MIN * 60 }
          : c);
      }
      this.emit({ type: 'logistics', simSec: this.simClockSec, taskId: ch.taskId, plan });
    }
    this.touch();
  }

  /**
   * Освободился шаттл: пересмотреть заявки, где деталь несёт инженер через
   * склад. Если инженер ещё не дошёл до склада, а шаттл теперь привезёт деталь
   * раньше (минимум на 0.5 мин), инженер идёт к борту напрямую, а деталь
   * везёт шаттл. Заявки рассматриваются по приоритету (AOG первыми).
   */
  private reconsiderViaPlans() {
    let free = this.couriers.filter(c => c.status === 'IDLE' || c.status === 'RETURNING');
    if (free.length === 0) return;
    const rank: Record<TaskPriority, number> = { AOG: 0, URGENT: 1, ROUTINE: 2 };
    const candidates = this.tasks
      .filter(t => t.status === 'DISPATCHED' && t.partPlan?.mode === 'VIA_STORE' && !t.partPlan.delivered)
      .sort((a, b) => rank[a.priority] - rank[b.priority]);

    for (const t of candidates) {
      if (free.length === 0) break;
      const plan = t.partPlan!;
      const carrier = this.workers.find(w => w.id === plan.carrierWorkerId);
      const stand = this.standById.get(t.standId);
      const storeC = plan.storeId ? vertexCoord(plan.storeId) : null;
      if (!carrier || !stand || !storeC || !carrier.pathWaypoints) continue;
      // Инженер уже на складе или прошёл его — пересматривать поздно
      const storeIdx = carrier.pathWaypoints.findIndex(p => Math.hypot(p.x - storeC.x, p.y - storeC.y) < 0.01);
      if (storeIdx < 0 || (carrier.currentSegmentIndex ?? 0) >= storeIdx) continue;

      const elapsedMin = (this.simClockSec - plan.plannedAtSimSec) / 60;
      const othersMax = Math.max(0, ...t.crew.filter(m => m.workerId !== carrier.id).map(m => m.etaMinutes - elapsedMin));
      const viaNow = calculateWorkerViaPointEta(carrier, plan.storeId!, stand, PART_PICKUP_MIN)?.etaMinutes ?? Infinity;
      const readyVia = Math.max(viaNow, othersMax);
      const direct = this.calculateEta(carrier, stand);
      if (!Number.isFinite(direct.etaMinutes) || direct.waypoints.length === 0) continue;

      let best: { c: Courier; partEta: number; ready: number; route: { waypoints: { x: number; y: number }[]; minutes: number } } | null = null;
      for (const c of free) {
        const route = calculateDriveVia({ x: c.x, y: c.y }, c.storeId, stand.id);
        if (!route) continue;
        const partEta = Math.round((route.minutes + PART_PICKUP_MIN) * 10) / 10;
        const ready = Math.max(direct.etaMinutes, othersMax, partEta);
        if (!best || ready < best.ready) best = { c, partEta, ready, route };
      }
      if (!best || best.ready + 0.5 >= readyVia) continue;

      const b = best;
      const storeLabel = SVO_PARTS_STORE_LABEL[b.c.storeId] ?? '';
      const ready = Math.round(b.ready * 10) / 10;
      const was = Math.round(readyVia * 10) / 10;
      const newPlan: PartPlan = {
        mode: 'COURIER', partName: plan.partName, storeId: b.c.storeId, storeLabel,
        courierId: b.c.id, courierLabel: b.c.label,
        partEtaMin: b.partEta, crewEtaMin: Math.round(Math.max(direct.etaMinutes, othersMax) * 10) / 10,
        readyEtaMin: ready, alternativeEtaMin: was, delivered: false, plannedAtSimSec: this.simClockSec, replanned: true,
        explanation: `Перепланировано в ${formatSimClock(this.simClockSec, this.shiftStartHour)}: освободился ${b.c.label}. «${plan.partName}» он привезёт со склада ЗИП ${storeLabel} через ${b.partEta} мин, ` +
          `${carrier.name} идёт к борту напрямую. Готовность ${ready} мин вместо ${was}.`
      };
      this.workers = this.workers.map(w => w.id === carrier.id
        ? { ...w, pathWaypoints: direct.waypoints, currentSegmentIndex: 0, pathSpeedPctPerSimSec: pathSpeedFor(direct) }
        : w);
      this.tasks = this.tasks.map(x => {
        if (x.id !== t.id) return x;
        const crew = x.crew.map(m => (m.workerId === carrier.id ? direct : m));
        const next = { ...x, crew, partPlan: newPlan, maxEtaMinutes: Math.max(...crew.map(m => m.etaMinutes)) };
        return next;
      });
      // Инженер получает новую инструкцию и новый маршрут прямо в своё уведомление
      const updatedTask = this.tasks.find(x => x.id === t.id)!;
      this.notifications = this.notifications.map(n =>
        n.taskId === t.id && (n.status === 'SENT' || n.status === 'ACCEPTED')
          ? { ...n, partNote: partNoteFor(updatedTask, n.workerId), ...(n.workerId === carrier.id ? { waypoints: direct.waypoints, etaMinutes: direct.etaMinutes, distanceMeters: direct.distanceMeters, vehicleLabel: direct.vehicleLabel } : {}) }
          : n);
      this.couriers = this.couriers.map(c => c.id === b.c.id
        ? { ...c, status: 'DELIVERING', taskId: t.id, pathWaypoints: b.route.waypoints, currentSegmentIndex: 0,
            speedPctPerSimSec: speedForPath(b.route.waypoints, b.route.minutes), loadSecRemaining: PART_PICKUP_MIN * 60 }
        : c);
      free = free.filter(c => c.id !== b.c.id);
      this.emit({ type: 'logistics', simSec: this.simClockSec, taskId: t.id, plan: newPlan });
      this.toast(`Стоянка ${t.standLabel.replace(/^Стоянка\s*/i, '')}: ${newPlan.explanation}`, 7000);
      this.touch();
    }
  }

  /** Шаттл возвращается на свой склад */
  private sendCourierHome(c: Courier): Courier {
    const store = this.couriers.find(x => x.id === c.id)?.storeId ?? c.storeId;
    const route = calculateDriveVia({ x: c.x, y: c.y }, null, store);
    if (!route || route.waypoints.length < 2) return { ...c, status: 'IDLE', taskId: undefined, pathWaypoints: undefined, currentSegmentIndex: undefined };
    return {
      ...c, status: 'RETURNING', taskId: undefined, pathWaypoints: route.waypoints, currentSegmentIndex: 0,
      speedPctPerSimSec: speedForPath(route.waypoints, route.minutes), loadSecRemaining: 0
    };
  }

  /** Заявка снята, отменена или пересобирается: её шаттл возвращается, план доставки сбрасывается */
  private releaseCourierOf(taskId: string) {
    if (!this.couriers.some(c => c.taskId === taskId)) return;
    this.couriers = this.couriers.map(c => (c.taskId === taskId ? this.sendCourierHome(c) : c));
    this.reconsiderViaPlans();
  }

  /** Движение шаттлов ЗИП: погрузка, путь к борту, возврат на склад */
  private moveCouriers(dtSec: number) {
    if (this.couriers.length === 0) return;
    const simDt = dtSec * this.simSpeed;
    const delivered: string[] = [];
    this.couriers = this.couriers.map(c => {
      if (c.status === 'IDLE' || !c.pathWaypoints) return c;
      if ((c.loadSecRemaining ?? 0) > 0) return { ...c, loadSecRemaining: Math.max(0, (c.loadSecRemaining ?? 0) - simDt) };
      let { x, y } = c;
      let idx = c.currentSegmentIndex ?? 0;
      let budget = (c.speedPctPerSimSec ?? 0.05) * simDt;
      const wp = c.pathWaypoints;
      while (budget > 0 && idx < wp.length - 1) {
        const target = wp[idx + 1];
        const d = Math.hypot(target.x - x, target.y - y);
        if (d <= budget) { x = target.x; y = target.y; idx++; budget -= d; }
        else { x += (target.x - x) * (budget / d); y += (target.y - y) * (budget / d); budget = 0; }
      }
      if (idx < wp.length - 1) return { ...c, x, y, currentSegmentIndex: idx };
      // Конец пути
      if (c.status === 'DELIVERING' && c.taskId) {
        delivered.push(c.taskId);
        return this.sendCourierHome({ ...c, x, y });
      }
      return { ...c, x, y, status: 'IDLE', pathWaypoints: undefined, currentSegmentIndex: undefined };
    });
    const becameFree = delivered.length > 0;
    if (delivered.length > 0) {
      this.tasks = this.tasks.map(t => (delivered.includes(t.id) && t.partPlan ? { ...t, partPlan: { ...t.partPlan, delivered: true } } : t));
      for (const id of delivered) {
        const t = this.tasks.find(x => x.id === id);
        if (t?.partPlan) this.toast(`Деталь «${t.partPlan.partName}» доставлена к борту на стоянку ${t.standLabel.replace(/^Стоянка\s*/i, '')}.`);
      }
    }
    if (becameFree) this.reconsiderViaPlans();
  }

  private calculateEta = (w: Worker, s: Stand, elements?: AirportElement[], connections?: AirportConnection[], reqVeh?: VehicleKind): TaskCrewMember =>
    this.isCustomMode
      ? calculateModularWorkerEta(w, s, this.customElements, this.customConnections, reqVeh)
      : calculateWorkerToStandEta(w, s, undefined, undefined, reqVeh);

  /** «Интуитивный» диспетчер одинаков для обоих режимов: выбор по прямой, ETA — по дорогам */
  private findNaiveNearest = (cat: CategoryCode, s: Stand, wrks: Worker[], busy?: Set<string>) =>
    findNaiveNearestWorkerOfCategory(cat, s, wrks, busy, this.calculateEta);

  /** Сотрудники, доступные ядру назначения (без отказавшихся от вызова) */
  private dispatchableWorkers() {
    return this.workers.filter(w => !(w.unavailableUntilSimSec && w.unavailableUntilSimSec > this.simClockSec));
  }

  private setManualAck(ids: readonly string[]) {
    const next = new Set(ids);
    const prev = this.manualAck;
    if (next.size === prev.size && [...next].every(id => prev.has(id))) return;
    this.manualAck = next;
    this.touch();
  }

  /** Погода и время суток вместе задают скорости пешком, на машине и в тоннеле */
  private applyEnvironment() {
    const w = WEATHER_PROFILES[this.weatherMode] ?? WEATHER_PROFILES.CLEAR;
    const d = DAY_PART_PROFILES[this.dayPart];
    restoreWeatherSpeeds({
      pedestrianKmH: adjustSpeed(w.pedestrianKmH, d.pedestrianFactor),
      vehicleKmH: adjustSpeed(w.vehicleKmH, d.vehicleFactor),
      tunnelVehicleKmH: adjustSpeed(w.tunnelVehicleKmH, d.tunnelFactor)
    });
  }

  private applyWeather(mode: WeatherMode) {
    this.weatherMode = WEATHER_PROFILES[mode] ? mode : 'CLEAR';
    this.applyEnvironment();
  }

  /**
   * День и ночь сменяют друг друга по часам смены. Скорости новых расчётов и
   * темп работ меняются сразу; уже назначенные бригады едут по прежнему
   * маршруту, а оплата с 22:00 идёт по ночному тарифу (см. updateTasks).
   */
  private syncDayPart() {
    const next = dayPartAt(this.shiftStartHour, this.simClockSec);
    if (next === this.dayPart) return;
    this.dayPart = next;
    this.applyEnvironment();
    const p = DAY_PART_PROFILES[next];
    this.toast(`${timeOfDay(this.shiftStartHour, this.simClockSec)}: ${p.label.toLowerCase()} (${p.hours}). ${p.effect}.`, 6000);
  }

  /** Новая смена: часы с нуля, время суток снова как при старте */
  private restartClock() {
    this.simClockSec = 0;
    this.shiftStartHour = this.baseShiftStartHour;
    this.dayPart = dayPartAt(this.shiftStartHour, 0);
    this.applyEnvironment();
  }

  /** Перевести часы смены на время суток hour, не трогая вызовы и бригады */
  private setTimeOfDay(hour: number) {
    this.shiftStartHour = shiftStartFor(hour, this.simClockSec);
    this.dayPart = dayPartAt(this.shiftStartHour, this.simClockSec);
    this.applyEnvironment();
  }

  private setWeather(mode: WeatherMode, source?: string) {
    this.applyWeather(mode);
    const p = WEATHER_PROFILES[this.weatherMode];
    this.toast(`${source ? `Погода по ${source}: ` : ''}${p.label} — ${p.effect}. Время прибытия новых вызовов пересчитано.`, 6000);
    this.touch();
  }

  // ===========================================================================
  // Полигон: смена аэродрома и правка схемы
  // ===========================================================================

  private setAirfield(mode: AirfieldMode, elements: AirportElement[], connections: AirportConnection[]) {
    const modeChanged = mode !== this.airfieldMode;
    const layoutChanged = !sameLayout(elements, this.customElements) || !sameLayout(connections, this.customConnections);
    if (!modeChanged && !layoutChanged) return;

    const prevMode = this.airfieldMode;
    this.customElements = elements;
    this.customConnections = connections;
    configureCustomAirport(elements, connections);

    if (modeChanged) {
      // 1. Снимок покидаемого режима
      this.modeSnapshots[prevMode] = {
        workers: [...this.workers],
        tasks: [...this.tasks],
        allHistoricalTasks: [...this.allHistoricalTasks],
        stats: [...this.stats],
        roiMetrics: { ...this.roi },
        simClockSec: this.simClockSec,
        scenarioName: this.scenarioName
      };
      this.airfieldMode = mode;
      this.recomputeAirfield();

      // 2. Восстановление целевого режима или новая расстановка смены
      const saved = this.modeSnapshots[mode];
      if (saved) {
        this.workers = saved.workers;
        this.tasks = saved.tasks;
        this.allHistoricalTasks = saved.allHistoricalTasks;
        this.stats = saved.stats;
        this.roi = saved.roiMetrics;
        this.simClockSec = saved.simClockSec;
        this.scenarioName = saved.scenarioName;
        this.toast(mode === 'CUSTOM' ? 'Свой полигон: состояние восстановлено.' : 'Шереметьево: состояние восстановлено.');
      } else {
        this.workers = this.spawnShift();
        this.tasks = [];
        this.allHistoricalTasks = [];
        this.stats = [];
        this.roi = { ...ZERO_ROI };
        this.restartClock();
        this.scenarioName = 'Оперативный план';
        this.toast(mode === 'CUSTOM' ? 'Свой полигон: смена расставлена по базам.' : 'Шереметьево: смена расставлена по базам.');
      }
      this.couriers = this.spawnCouriersForAirfield();
      // Журнал уведомлений относится к прежней карте
      this.notifications = [];
      this.lastSeenTasks = this.tasks;
    } else {
      this.recomputeAirfield();
    }

    // Схема своего полигона изменена: прежние позиции, маршруты и вызовы
    // относятся к старой схеме, поэтому смена расставляется заново
    if (layoutChanged) {
      this.modeSnapshots.CUSTOM = undefined;
      if (this.airfieldMode === 'CUSTOM') {
        this.resetShiftToOptimal(false);
        this.archivedTasks = [];
        this.scenarioName = 'Оперативный план';
        this.toast('Схема полигона применена: смена расставлена по базам.');
      }
    }
    this.touch();
  }

  // ===========================================================================
  // Назначение
  // ===========================================================================

  /** Маршрут возврата: сотрудник с машиной из пула сначала пригоняет её на автопарк */
  private buildReturnWaypoints(w: Worker, homeId: string): { x: number; y: number }[] {
    const parking = w.borrowedVehicleFrom ? getVehiclePool().find(p => p.id === w.borrowedVehicleFrom) : undefined;
    if (this.isCustomMode && this.customElements.length > 0) {
      if (parking) {
        const route = computeCustomAirfieldRoute({ x: w.x, y: w.y }, { x: parking.x, y: parking.y }, this.customElements, this.customConnections);
        if (route.reachable && route.waypoints.length >= 2) return route.waypoints;
      }
      return getCustomReturnToBaseWaypoints(w, this.customElements, this.customConnections);
    }
    // От того ребра, где сотрудник стоит, а не от ближайшего узла: иначе путь начинался по прямой через перрон
    return svoWaypointsFrom({ x: w.x, y: w.y }, parking ? parking.id : homeId);
  }

  /** Глобальное назначение очереди на свободных сотрудников (ядро computeDispatchPlan) */
  private drainQueue() {
    const plan = computeDispatchPlan({
      tasks: this.tasks,
      workers: this.dispatchableWorkers(),
      standById: this.standById,
      calculateEta: this.calculateEta,
      findNaiveNearest: this.findNaiveNearest
    });

    if (!plan.changed && Object.keys(plan.waitingReasons).length === 0) return;

    plan.notifications.forEach(msg => this.toast(msg, 5000));

    this.tasks = this.tasks.map(t => {
      const dt = plan.dispatchedTasks[t.id];
      if (dt) {
        const startedAtSimSec = dt.status === 'DISPATCHED' && !dt.startedAtSimSec ? this.simClockSec : dt.startedAtSimSec;
        return { ...dt, startedAtSimSec, waitingReason: dt.status === 'DISPATCHED' ? undefined : dt.waitingReason };
      }
      const wr = plan.waitingReasons[t.id];
      return wr ? { ...t, waitingReason: wr } : t;
    });
    this.workers = this.workers.map(w => plan.dispatchedWorkers[w.id] || w);

    if (plan.stats.length > 0) {
      // Один вызов — одна строка статистики: переброска в пути заменяет прежнее
      // решение, а не добавляет второе (иначе аналитика считала бы вызов дважды).
      // В журнал решений уходят все — это история, а не итог
      const renewed = new Set(plan.stats.map(st => st.taskId));
      this.stats = [...plan.stats, ...this.stats.filter(st => !renewed.has(st.taskId))].slice(0, 100);
      for (const stat of plan.stats) {
        const task = this.tasks.find(t => t.id === stat.taskId);
        if (task) this.emit({ type: 'decision', simSec: this.simClockSec, stat, task });
      }
    }
    this.planLogistics();
    this.touch();
  }

  // ===========================================================================
  // Уведомления и ответы
  // ===========================================================================

  /**
   * Сотрудник отказался от вызова или не ответил: он снимается с задачи и на
   * DECLINE_COOLDOWN_SEC выбывает из подбора, задача возвращается в очередь,
   * ядро назначения сразу подбирает замену.
   */
  private declineAssignment(taskId: string, workerId: string, reason: string, byDispatcher = false) {
    const task = this.tasks.find(t => t.id === taskId);
    if (!task || task.status !== 'DISPATCHED' || !task.crew.some(m => m.workerId === workerId)) return;
    const crewIds = new Set(task.crew.map(m => m.workerId));
    const now = this.simClockSec;
    const decliner = this.workers.find(w => w.id === workerId);

    this.workers = this.workers.map(w => {
      if (!crewIds.has(w.id)) return w;
      const freed: Worker = {
        ...w,
        status: w.isPatrolPreference ? 'FREE_PATROLLING' : 'FREE_STATIONARY',
        currentTaskId: undefined,
        pathWaypoints: undefined,
        pathSpeedPctPerSimSec: undefined,
        currentSegmentIndex: undefined,
        awaitingAck: false
      };
      if (w.id !== workerId) return freed;
      // Отказавшийся ещё не трогался с места: машина из пула возвращается на автопарк
      if (w.borrowedVehicleFrom) {
        returnVehicle(w.borrowedVehicleFrom, w.borrowedVehicleKind);
        freed.vehicle = w.ownVehicleParked ? 'APRON_VEHICLE' : 'WALK';
        freed.borrowedVehicleFrom = undefined;
        freed.borrowedVehicleKind = undefined;
        freed.ownVehicleParked = undefined;
      }
      freed.unavailableUntilSimSec = now + DECLINE_COOLDOWN_SEC;
      freed.dispatchedCount = Math.max(0, (w.dispatchedCount || 1) - 1);
      return freed;
    });

    this.tasks = this.tasks.map(t => t.id === taskId
      ? {
          ...t,
          status: 'QUEUED' as const,
          crew: [],
          arrivedCount: 0,
          elapsedTransitSec: 0,
          reservedWorkerId: undefined,
          partPlan: undefined,
          waitingReason: byDispatcher
            ? `${decliner?.name || 'Сотрудник'} снят с вызова: ${reason}. Бригада пересобирается.`
            : `${decliner?.name || 'Сотрудник'}: ${reason}. Подбирается замена.`,
          removedWorkers: byDispatcher
            ? [...(t.removedWorkers || []), { workerId, workerName: decliner?.name || workerId, reason, atSimSec: now }]
            : t.removedWorkers
        }
      : t);

    this.notifications = this.notifications.map(n =>
      n.taskId === taskId && n.workerId === workerId && n.status === 'SENT'
        ? { ...n, status: byDispatcher ? ('CANCELLED' as const) : ('DECLINED' as const), respondedAtSimSec: now, closeReason: reason }
        : n);

    this.releaseCourierOf(taskId);
    const stand = task.standLabel.replace(/^Стоянка\s*/i, '');
    this.toast(byDispatcher
      ? `${decliner?.name || 'Сотрудник'} снят с вызова на стоянку ${stand}: ${reason}. Бригада пересобирается.`
      : `${decliner?.name || 'Сотрудник'}: ${reason}. Вызов на стоянку ${stand} передается другому.`, 5000);
    this.touch();
    this.drainQueue();
  }

  /**
   * Сверяет журнал уведомлений с текущим составом бригад: создаёт уведомления
   * новым членам бригады, отменяет снятым, применяет автоподтверждение и
   * держит флаг awaitingAck у сотрудников в актуальном состоянии.
   */
  private syncCrewNotifications() {
    const now = this.simClockSec;
    const before = this.notifications;

    const diff = diffCrewNotifications(this.lastSeenTasks, this.tasks, before, now);
    this.lastSeenTasks = this.tasks;
    const manual = this.scenarioSilent.size > 0 ? new Set([...this.manualAck, ...this.scenarioSilent]) : this.manualAck;
    const acked = applyAutoAck(diff.notifications, now, manual);
    this.notifications = acked.notifications;

    // Нет ответа дольше допустимого (AOG — 60 с, иначе 180 с; меняется в регламенте) — вызов передаётся
    // другому сотруднику; неотвеченный AOG дополнительно эскалируется диспетчеру
    const overdue = this.notifications.find(n => n.status === 'SENT' && now - n.sentAtSimSec > replyTimeoutSec(n.priority));
    if (overdue) {
      if (overdue.priority === 'AOG') {
        const stand = overdue.standLabel.replace(/^Стоянка\s*/i, '');
        this.emit({
          type: 'alert', kind: 'AOG_NO_REPLY', simSec: now, taskId: overdue.taskId,
          workerId: overdue.workerId, workerName: overdue.workerName, standLabel: overdue.standLabel
        });
        this.toast(`AOG на стоянке ${stand}: ${overdue.workerName} не ответил на тревогу за ${replyTimeoutSec('AOG')} с. Вызов передаётся другому.`, 8000);
      }
      this.declineAssignment(overdue.taskId, overdue.workerId,
        overdue.priority === 'AOG' ? 'нет ответа на тревогу AOG' : 'нет ответа на уведомление');
    }

    const pending = new Set(this.notifications.filter(n => n.status === 'SENT').map(n => n.workerId));
    if (this.workers.some(w => !!w.awaitingAck !== pending.has(w.id))) {
      this.workers = this.workers.map(w =>
        !!w.awaitingAck !== pending.has(w.id) ? { ...w, awaitingAck: pending.has(w.id) } : w);
      this.touch();
    }
    if (this.notifications !== before) this.touch();
  }

  /** Ответ сотрудника на уведомление */
  private respondToNotification(notificationId: string, accept: boolean) {
    const n = this.notifications.find(x => x.id === notificationId);
    if (!n || n.status !== 'SENT') return;
    if (accept) {
      this.notifications = this.notifications.map(x =>
        x.id === notificationId ? { ...x, status: 'ACCEPTED' as const, respondedAtSimSec: this.simClockSec } : x);
      this.touch();
      this.syncCrewNotifications();
    } else {
      this.declineAssignment(n.taskId, n.workerId, 'отказ от вызова');
    }
  }

  /**
   * Отказ после подтверждения: сотрудник уже едет, но продолжить не может
   * (поломка, другое поручение). Бригада не пересобирается: остальные
   * продолжают путь, а на его место встаёт ближайший свободный сотрудник
   * нужной квалификации с допуском на этот тип ВС. Отказавшийся на
   * DECLINE_COOLDOWN_SEC выбывает из подбора. Работы у борта уже идут —
   * отказ не принимается.
   */
  private withdrawFromCall(notificationId: string, reason: string) {
    const n = this.notifications.find(x => x.id === notificationId);
    if (!n || n.status !== 'ACCEPTED') return;
    const task = this.tasks.find(t => t.id === n.taskId);
    if (!task || task.status !== 'DISPATCHED') return;
    const member = task.crew.find(m => m.workerId === n.workerId);
    const stand = this.standById.get(task.standId);
    const decliner = this.workers.find(w => w.id === n.workerId);
    if (!member || !stand || !decliner) return;

    // Слот: точная квалификация из регламента, иначе — слот линейного техника
    const reqs = task.requiredCrew && task.requiredCrew.length > 0 ? task.requiredCrew : [{ categoryCode: task.categoryCode, count: 1 }];
    const slot: CategoryCode = reqs.some(r => r.categoryCode === member.categoryCode) ? member.categoryCode : 'A';

    // Ближайший свободный с допуском — до любых изменений состояния
    const busy = new Set(this.tasks.filter(t => t.status === 'DISPATCHED' || t.status === 'WORKING').flatMap(t => t.crew.map(m => m.workerId)));
    let best: { w: Worker; m: TaskCrewMember; key: number } | null = null;
    for (const w of this.dispatchableWorkers()) {
      if (w.id === decliner.id || busy.has(w.id)) continue;
      if (w.status !== 'FREE_STATIONARY' && w.status !== 'FREE_PATROLLING') continue;
      if (!canServe(w, slot, stand.aircraftType)) continue;
      const m = this.calculateEta(w, stand, undefined, undefined, task.requiredVehicle);
      if (!Number.isFinite(m.etaMinutes) || m.waypoints.length === 0) continue;
      // То же правило, что у ядра: на слот A сначала техник A, B1/B2 — только
      // если ни один A не успевает в регламент; дальше — по времени прибытия
      const key = candidateKey(slot, w.categoryCode, m.etaMinutes, task.slaLimitMinutes || 15);
      if (!best || key < best.key) best = { w, m, key };
    }

    const closeReason = `отказ после подтверждения: ${reason}`;
    if (!best) {
      // Заменить некем — заявка пересобирается целиком и ждёт в очереди
      this.notifications = this.notifications.map(x => (x.id === notificationId ? { ...x, status: 'SENT' as const } : x));
      this.declineAssignment(task.id, decliner.id, closeReason);
      return;
    }

    const now = this.simClockSec;
    // Отказавшийся останавливается там, где он есть; машину из пула возвращает
    if (decliner.borrowedVehicleFrom) returnVehicle(decliner.borrowedVehicleFrom, decliner.borrowedVehicleKind);
    let m = best.m;
    let vehicle = best.w.vehicle;
    let borrowedVehicleFrom = best.w.borrowedVehicleFrom;
    let borrowedVehicleKind = best.w.borrowedVehicleKind;
    let ownVehicleParked = best.w.ownVehicleParked;
    if (m.viaParkingId) {
      if (!takeVehicle(m.viaParkingId, task.requiredVehicle)) {
        m = this.calculateEta(best.w, stand, undefined, undefined, task.requiredVehicle);
        if (m.viaParkingId && !takeVehicle(m.viaParkingId, task.requiredVehicle)) m = { ...m, viaParkingId: undefined };
      }
      if (m.viaParkingId) {
        if (best.w.borrowedVehicleFrom) returnVehicle(best.w.borrowedVehicleFrom, best.w.borrowedVehicleKind);
        else if (best.w.vehicle === 'APRON_VEHICLE') ownVehicleParked = true;
        vehicle = 'APRON_VEHICLE'; borrowedVehicleFrom = m.viaParkingId; borrowedVehicleKind = task.requiredVehicle;
      }
    }
    const replacement = best.w;
    const finalMember = m;

    this.workers = this.workers.map(w => {
      if (w.id === decliner.id) {
        return {
          ...w,
          status: w.isPatrolPreference ? 'FREE_PATROLLING' : 'FREE_STATIONARY',
          currentTaskId: undefined, pathWaypoints: undefined, pathSpeedPctPerSimSec: undefined, currentSegmentIndex: undefined,
          awaitingAck: false,
          vehicle: w.borrowedVehicleFrom ? (w.ownVehicleParked ? 'APRON_VEHICLE' : 'WALK') : w.vehicle,
          borrowedVehicleFrom: undefined,
          borrowedVehicleKind: undefined,
          ownVehicleParked: undefined,
          unavailableUntilSimSec: now + DECLINE_COOLDOWN_SEC,
          dispatchedCount: Math.max(0, (w.dispatchedCount || 1) - 1)
        };
      }
      if (w.id === replacement.id) {
        return {
          ...w, vehicle, borrowedVehicleFrom, borrowedVehicleKind, ownVehicleParked,
          status: 'IN_TRANSIT' as WorkerStatus,
          currentTaskId: task.id,
          pathWaypoints: finalMember.waypoints,
          pathSpeedPctPerSimSec: pathSpeedFor(finalMember),
          currentSegmentIndex: 0,
          dispatchedCount: (w.dispatchedCount || 0) + 1
        };
      }
      return w;
    });
    this.tasks = this.tasks.map(t => {
      if (t.id !== task.id) return t;
      const crew = t.crew.map(x => (x.workerId === decliner.id ? finalMember : x));
      return {
        ...t, crew, maxEtaMinutes: Math.max(...crew.map(x => x.etaMinutes)),
        removedWorkers: [...(t.removedWorkers || []), { workerId: decliner.id, workerName: decliner.name, reason: closeReason, atSimSec: now }]
      };
    });
    this.notifications = this.notifications.map(x =>
      x.id === notificationId ? { ...x, status: 'DECLINED' as const, respondedAtSimSec: now, closeReason } : x);
    // Если он нёс деталь через склад — план доставки составится заново
    this.planLogistics();
    this.toast(`${decliner.name} отказался от вызова на стоянку ${task.standLabel.replace(/^Стоянка\s*/i, '')} (${reason}). ` +
      `Его место занял ${replacement.name}: ${finalMember.etaMinutes} мин. Остальные продолжают путь.`, 6000);
    this.touch();
  }

  // ===========================================================================
  // Ход времени
  // ===========================================================================

  private step(dtSec: number) {
    if (!this.isPaused) {
      this.simClockSec += dtSec * this.simSpeed;
      this.runScheduled();
      this.stressGenerator();
      this.demoTick();
      this.moveWorkers(dtSec);
      this.moveCouriers(dtSec);
      this.updateTasks(dtSec);
      this.touch();
    }
    // Уведомления сверяются и на паузе: вызов, созданный на паузе, сразу
    // появляется на телефоне инженера
    this.notifyAccumSec += dtSec;
    if (this.notifyAccumSec >= 0.1) {
      this.notifyAccumSec = 0;
      this.syncCrewNotifications();
    }
  }

  private runScheduled() {
    if (this.scheduled.length === 0) return;
    const due = this.scheduled.filter(s => s.atSimSec <= this.simClockSec);
    if (due.length === 0) return;
    this.scheduled = this.scheduled.filter(s => s.atSimSec > this.simClockSec);
    for (const s of due) this.dispatch(s.command);
  }

  // ===========================================================================
  // Сценарий «Показ с телефоном»
  // ===========================================================================

  /** Инженер с телефоном: подключённый, свободный; без телефона показ ждёт */
  private demoWorker(): Worker | undefined {
    const free = (w: Worker) => w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING' || w.status === 'RETURNING_TO_BASE';
    const preferred = this.demo?.workerId ? this.workers.find(w => w.id === this.demo!.workerId && this.manualAck.has(w.id)) : undefined;
    return preferred ?? this.workers.find(w => this.manualAck.has(w.id) && free(w));
  }

  /**
   * Стоянка для показа: ближайшая к инженеру с телефоном по времени пути, где он и в работе был бы
   * первым кандидатом (никто свободный его категории не быстрее). Вызов назначается ему сразу,
   * как ручным назначением диспетчера: на показе вызов должен прийти именно на этот телефон
   */
  private demoStandFor(w: Worker): Stand | undefined {
    const busy = new Set(this.tasks.filter(t => t.status !== 'COMPLETED').map(t => t.standId));
    const rivals = this.workers.filter(o => o.id !== w.id && o.categoryCode === w.categoryCode
      && (o.status === 'FREE_STATIONARY' || o.status === 'FREE_PATROLLING'));
    const options = this.activeStands
      .filter(s => !busy.has(s.id))
      .map(s => ({ s, eta: this.calculateEta(w, s).etaMinutes }))
      .filter(o => Number.isFinite(o.eta) && o.eta >= 2)
      .sort((a, b) => a.eta - b.eta)
      .slice(0, 25);
    for (const o of options) {
      if (rivals.every(r => this.calculateEta(r, o.s).etaMinutes > o.eta + 0.5)) return o.s;
    }
    return options[0]?.s;
  }

  /** Неисправность по категории инженера: одной его квалификации хватает */
  private demoCall(w: Worker, priority: TaskPriority): string | undefined {
    const stand = this.demoStandFor(w);
    if (!stand) return undefined;
    const defect = w.categoryCode === 'B1' ? 'ATA32' : w.categoryCode === 'B2' ? 'ATA34' : undefined;
    return this.enqueueAutoTask(stand.id, w.categoryCode, priority, defect, w.id);
  }

  /**
   * Остановить сценарий: поток вызовов, шаги показа и отложенные вызовы прекращаются, урезанная смена
   * возвращается к полной. Уже созданные вызовы остаются — их доводят до конца как обычные
   */
  private stopScenario() {
    const was = this.scenarioName;
    this.stressActive = false;
    this.demo = null;
    this.scheduled = [];
    this.scenarioSilent = new Set();
    if (this.deficitActive) { this.deficitActive = false; this.resetShiftToOptimal(false); }
    this.scenarioName = SCENARIO_NAMES.reset;
    this.toast(was && was !== SCENARIO_NAMES.reset ? `Сценарий «${was}» остановлен. Начатые вызовы доводятся до конца.` : 'Сценарий не запущен.', 5000);
    this.touch();
  }

  /** Шаги показа: каждый начинается, когда инженер закончил предыдущий (или отказался) */
  private demoTick() {
    const d = this.demo;
    if (!d) return;
    const now = this.simClockSec;
    const taskOf = (id?: string) => (id ? this.tasks.find(t => t.id === id) : undefined);
    const mine = (id?: string) => {
      const t = taskOf(id);
      return !!t && t.status !== 'COMPLETED' && t.crew.some(m => m.workerId === d.workerId);
    };
    const noteOf = (id?: string) => this.notifications.find(n => n.taskId === id && n.workerId === d.workerId);
    const next = (stage: DemoState['stage'], pause = 20) => { this.demo = { ...d, stage, since: now + pause, taskId: undefined }; };

    switch (d.stage) {
      case 'WAIT_PHONE': {
        const w = this.demoWorker();
        if (!w) {
          // напоминание раз в минуту модели, пока телефон не подключён
          if (now - d.since > 60) { this.demo = { ...d, since: now }; this.toast('Показ ждёт телефон инженера: приложение → код смены → вход.', 6000); }
          return;
        }
        const id = this.demoCall(w, 'URGENT');
        if (!id) return;
        this.demo = { stage: 'CALL', since: now, workerId: w.id, taskId: id };
        this.toast(`Показ, шаг 1 из 3: вызов на стоянку ${taskOf(id)?.standLabel.replace(/^Стоянка\s*/, '') ?? ''} пришёл на телефон — ${w.name}. Нажмите «Принял», дальше маршрут и работы у борта.`, 9000);
        return;
      }
      case 'CALL':
        if (!mine(d.taskId)) {
          const t = taskOf(d.taskId);
          if (t && t.status !== 'COMPLETED') this.toast(`Отказ принят: вызов ушёл ${t.crew.map(m => m.workerName).join(', ') || 'в очередь'} — так же, как в работе.`, 7000);
          next('PAUSE_AOG');
        }
        return;
      case 'PAUSE_AOG': {
        if (now < d.since) return;
        const w = this.demoWorker();
        if (!w) return;
        const id = this.demoCall(w, 'AOG');
        if (!id) return;
        this.demo = { stage: 'AOG', since: now, workerId: w.id, taskId: id };
        this.toast('Показ, шаг 2 из 3: AOG — борт не может вылететь. На телефоне сирена и таймер: без ответа за 60 с вызов уйдёт другому.', 9000);
        return;
      }
      case 'AOG':
        if (!mine(d.taskId)) next('PAUSE_CANCEL');
        return;
      case 'PAUSE_CANCEL': {
        if (now < d.since) return;
        const w = this.demoWorker();
        if (!w) return;
        const id = this.demoCall(w, 'ROUTINE');
        if (!id) return;
        this.demo = { stage: 'CANCEL', since: now, workerId: w.id, taskId: id };
        this.toast('Показ, шаг 3 из 3: плановый вызов. Примите его — через полминуты диспетчер его снимет.', 8000);
        return;
      }
      case 'CANCEL': {
        const n = noteOf(d.taskId);
        if (!mine(d.taskId)) { this.demo = null; this.toast('Показ завершён.', 5000); return; }
        if (n?.status === 'ACCEPTED' && n.respondedAtSimSec != null && now - n.respondedAtSimSec >= 30) {
          this.cancelTask(d.taskId!, 'борт переставили на другую стоянку');
          this.demo = null;
          this.toast('Показ завершён: вызов снят диспетчером — на телефоне причина отмены, инженер возвращается на базу.', 8000);
        }
        return;
      }
    }
  }

  private heatCache: { stands: Stand[]; calls: number; heat: Record<string, number> } | null = null;
  /** Жар стоянок текущего аэродрома: модель плюс настоящие вызовы смены; пересчёт — когда вызовов стало больше */
  private standHeat(): Record<string, number> {
    const calls = this.allHistoricalTasks.length;
    if (!this.heatCache || this.heatCache.stands !== this.activeStands || this.heatCache.calls !== calls) {
      this.heatCache = { stands: this.activeStands, calls, heat: computeStandHeat(this.activeStands, [], 0, 0, callCounts(this.allHistoricalTasks)).byStand };
    }
    return this.heatCache.heat;
  }

  /** Постоянный поток вызовов в сценарии «Экстремальная нагрузка» (2–4 активные заявки) */
  private stressGenerator() {
    if (!this.stressActive || this.simClockSec - this.lastStressSpawnSimSec < 8.0) return;
    const queued = this.tasks.filter(t => t.status === 'QUEUED');
    if (queued.length >= 3) return;
    this.lastStressSpawnSimSec = this.simClockSec;
    const activeStandIds = new Set(this.tasks.filter(t => t.status !== 'COMPLETED').map(t => t.standId));
    const available = this.activeStands.filter(s => {
      if (activeStandIds.has(s.id)) return false;
      const lastDone = this.standCooldowns.get(s.id) || 0;
      // Реалистичный интервал: не раньше 45 сим-секунд после прошлых работ на этой стоянке
      return (this.simClockSec - lastDone) >= 45;
    });
    const candidates = available.length > 0 ? available : this.activeStands.filter(s => !activeStandIds.has(s.id));
    if (candidates.length === 0) return;
    const pick = <T,>(arr: T[]) => arr[Math.floor(this.rand() * arr.length)];
    // Горячие стоянки (густой ряд у пирса, широкофюзеляжные, у полосы) вызывают чаще
    const heat = this.standHeat();
    const weights = candidates.map(c => heatWeight(heat[c.id] ?? 0));
    let roll = this.rand() * weights.reduce((a, b) => a + b, 0);
    let stand = candidates[candidates.length - 1];
    for (let i = 0; i < candidates.length; i++) { roll -= weights[i]; if (roll <= 0) { stand = candidates[i]; break; } }
    const defect = pick(DEFECT_TYPES);
    const priority = pick<TaskPriority>(['AOG', 'URGENT', 'ROUTINE', 'ROUTINE']);
    const cat = pick<CategoryCode>(['B1', 'B2', 'A']);
    this.enqueueAutoTask(stand.id, cat, priority, defect.id);
  }

  /** Движение сотрудников: посадка, путь по графу, возврат, обход сектора */
  private moveWorkers(dtSec: number) {
    const simSpeed = this.simSpeed;
    const nextWorkers = this.workers.map((worker): Worker => {
      // Уведомление отправлено, но сотрудник ещё не подтвердил выезд — стоит на месте
      if (worker.awaitingAck && (worker.status === 'BOARDING_VEHICLE' || worker.status === 'IN_TRANSIT')) return worker;

      // Посадка и получение инструмента
      if (worker.status === 'BOARDING_VEHICLE') {
        const remaining = (worker.boardingSecRemaining ?? 30) - dtSec * simSpeed;
        if (remaining <= 0) return { ...worker, status: 'IN_TRANSIT', boardingSecRemaining: undefined };
        return { ...worker, boardingSecRemaining: remaining };
      }

      if (worker.status === 'IN_TRANSIT' || worker.status === 'RETURNING_TO_BASE') {
        const finalStatus: WorkerStatus = worker.status === 'IN_TRANSIT' ? 'WORKING_ON_SITE' : 'FREE_STATIONARY';
        // Нет маршрута — сотрудник считается прибывшим
        if (!worker.pathWaypoints || worker.pathWaypoints.length <= 1) {
          const lastPt = worker.pathWaypoints && worker.pathWaypoints.length > 0 ? worker.pathWaypoints[0] : { x: worker.x, y: worker.y };
          return { ...worker, x: lastPt.x, y: lastPt.y, status: finalStatus, pathWaypoints: undefined, currentSegmentIndex: undefined };
        }
        const currIdx = worker.currentSegmentIndex || 0;
        const targetPt = worker.pathWaypoints[currIdx + 1];
        if (currIdx >= worker.pathWaypoints.length - 1 || !targetPt) {
          const lastPt = worker.pathWaypoints[worker.pathWaypoints.length - 1];
          return {
            ...worker,
            x: lastPt ? lastPt.x : worker.x,
            y: lastPt ? lastPt.y : worker.y,
            status: finalStatus,
            pathWaypoints: undefined,
            currentSegmentIndex: undefined
          };
        }

        const distPct = Math.hypot(targetPt.x - worker.x, targetPt.y - worker.y);

        // Разгон и торможение спецмашины
        const ws = getWeatherSpeeds();
        const fallbackSpeedKmH = worker.vehicle === 'APRON_VEHICLE' ? ws.vehicleKmH : ws.pedestrianKmH;
        let accelFactor = 1.0;
        if (worker.vehicle === 'APRON_VEHICLE') {
          const isFirstSeg = currIdx === 0;
          const isFinalSeg = currIdx >= worker.pathWaypoints.length - 2;
          if (isFirstSeg && distPct > 2.0) accelFactor = 0.65;
          else if (isFinalSeg && distPct < 3.5) accelFactor = 0.55;
        }
        const pctPerSec = (worker.pathSpeedPctPerSimSec != null
          ? worker.pathSpeedPctPerSimSec
          : ((fallbackSpeedKmH * 1000 / 3600) / 4000) * 100
        ) * accelFactor * simSpeed;
        const moved = followPath(worker.x, worker.y, worker.pathWaypoints, currIdx, pctPerSec * dtSec);
        if (moved.done) {
          return { ...worker, x: moved.x, y: moved.y, status: finalStatus, pathWaypoints: undefined, currentSegmentIndex: undefined };
        }
        return { ...worker, x: moved.x, y: moved.y, currentSegmentIndex: moved.idx };
      }

      // Обход своего сектора строго по дорожному графу
      if (worker.status === 'FREE_PATROLLING') {
        const pathDone = !worker.pathWaypoints || worker.pathWaypoints.length < 2 || (worker.currentSegmentIndex || 0) >= worker.pathWaypoints.length - 1;
        // Перетащенный дошёл до базы: остаётся там (или, если так привык, уходит на обход)
        if (pathDone && worker.homingToBase && !worker.isPatrolPreference) {
          return { ...worker, status: 'FREE_STATIONARY' as WorkerStatus, homingToBase: undefined, pathWaypoints: undefined, currentSegmentIndex: undefined };
        }
        if (pathDone || !worker.pathWaypoints) {
          const waypoints = this.isCustomMode && this.customElements.length > 0
            ? getCustomPatrolWaypoints(worker, this.customElements, this.customConnections)
            : getSvoPatrolWaypoints({ x: worker.x, y: worker.y }, worker.baseId);
          if (waypoints.length < 2) {
            return { ...worker, status: 'FREE_STATIONARY' as WorkerStatus, homingToBase: undefined, pathWaypoints: undefined, currentSegmentIndex: undefined };
          }
          return { ...worker, homingToBase: undefined, pathWaypoints: startFromHere(worker.x, worker.y, waypoints), currentSegmentIndex: 0 };
        }
        const ws = getWeatherSpeeds();
        const speedMetersPerSec = worker.vehicle === 'APRON_VEHICLE' ? ws.vehicleKmH / 3.6 : ws.pedestrianKmH / 3.6;
        const moved = followPath(worker.x, worker.y, worker.pathWaypoints, worker.currentSegmentIndex || 0, (speedMetersPerSec / 4000) * 100 * simSpeed * dtSec);
        return { ...worker, x: moved.x, y: moved.y, currentSegmentIndex: moved.idx };
      }

      return worker;
    });

    // Возврат машины из пула: сотрудник доехал до автопарка
    const pool = getVehiclePool();
    for (let i = 0; i < nextWorkers.length; i++) {
      const w = nextWorkers[i];
      const prev = this.workers[i];
      if (!w.borrowedVehicleFrom || !prev || prev.status !== 'RETURNING_TO_BASE' || w.status !== 'FREE_STATIONARY') continue;
      const parking = pool.find(p => p.id === w.borrowedVehicleFrom);
      if (!parking || Math.hypot(parking.x - w.x, parking.y - w.y) > 3) continue;
      returnVehicle(parking.id, w.borrowedVehicleKind);
      nextWorkers[i] = {
        ...w,
        vehicle: w.ownVehicleParked ? 'APRON_VEHICLE' : 'WALK',
        borrowedVehicleFrom: undefined,
        borrowedVehicleKind: undefined,
        ownVehicleParked: undefined,
        status: w.isPatrolPreference ? 'FREE_PATROLLING' : 'FREE_STATIONARY',
        pathWaypoints: undefined,
        currentSegmentIndex: undefined
      };
    }
    this.workers = nextWorkers;
  }

  /** Прибытие бригад, таймеры работ, завершение задач и освобождение сотрудников */
  private updateTasks(dtSec: number) {
    if (this.tasks.length === 0) return;
    const simSpeed = this.simSpeed;
    const workerIdx = new Map(this.workers.map(w => [w.id, w]));
    const completedTaskIds: string[] = [];

    const nextTasks = this.tasks.map(task => {
      if (task.status === 'COMPLETED') return task;
      const currentTransitSec = task.elapsedTransitSec || 0;
      const currentWorkSec = task.elapsedWorkSec || 0;
      const isAllArrived = task.crew.length > 0 && task.crew.every(m => workerIdx.get(m.workerId)?.status === 'WORKING_ON_SITE');
      const arrivedCount = task.crew.filter(m => workerIdx.get(m.workerId)?.status === 'WORKING_ON_SITE').length;

      let status = task.status;
      let elapsedWorkSec = currentWorkSec;
      let elapsedTransitSec = task.elapsedTransitSec;

      // Работы не начинаются, пока бригада не подтвердила вызов: инженер, уже
      // стоящий у борта, иначе «приступал» бы без подтверждения, а его отказ
      // («Не могу») игнорировался бы
      const crewAwaitingAckAtArrival = task.crew.some(m =>
        !this.notifications.some(n => n.taskId === task.id && n.workerId === m.workerId && n.status === 'ACCEPTED'));
      // …и пока у борта нет детали, если её везёт шаттл
      if (task.status === 'DISPATCHED' && isAllArrived && !crewAwaitingAckAtArrival && this.partReady(task)) status = 'WORKING';

      if (status === 'WORKING') {
        elapsedWorkSec += (dtSec * simSpeed) / ((WEATHER_PROFILES[this.weatherMode]?.workFactor ?? 1) * DAY_PART_PROFILES[this.dayPart].workFactor);
        if (elapsedWorkSec >= (task.targetWorkSec || 40.0)) completedTaskIds.push(task.id);
      } else if (status === 'DISPATCHED') {
        const failsafeTransitSec = Math.max(60, Math.max(task.maxEtaMinutes || 10, task.partPlan?.readyEtaMin ?? 0) * 60 * 1.5);
        const crewAwaitingAck = task.crew.some(m => workerIdx.get(m.workerId)?.awaitingAck);
        if (currentTransitSec > failsafeTransitSec && !crewAwaitingAck) {
          // Страховка: бригада не доехала за полторы расчётные ETA — считаем прибывшей (если застряла без маршрута)
          const standObj = this.activeStands.find(s => s.id === task.standId);
          const forced = new Map<string, Worker>();
          task.crew.forEach(member => {
            const w = workerIdx.get(member.workerId);
            // Сажаем только тех, кто застрял без маршрута. Кто ещё идёт по дороге, дойдёт сам:
            // принудительное прибытие «через всё поле» телепортировало бы его (до 330 м в «hellish»)
            const stillWalking = !!w?.pathWaypoints && w.pathWaypoints.length >= 2;
            if (w && w.status === 'IN_TRANSIT' && !stillWalking) {
              forced.set(w.id, { ...w, x: standObj ? standObj.x : w.x, y: standObj ? standObj.y : w.y, status: 'WORKING_ON_SITE', pathWaypoints: undefined });
            }
          });
          if (forced.size > 0) {
            this.workers = this.workers.map(w => forced.get(w.id) || w);
            forced.forEach((w, id) => workerIdx.set(id, w));
          }
          if (this.partReady(task)) status = 'WORKING';
        }
        elapsedTransitSec = currentTransitSec + dtSec * simSpeed;
      }

      // Отметки для журнала ТО; вызов, вернувшийся в очередь, их теряет
      const requeued = status === 'QUEUED';
      const arrivedAtSimSec = requeued ? undefined : task.arrivedAtSimSec ?? (isAllArrived ? this.simClockSec : undefined);
      const workStartedAtSimSec = requeued ? undefined : task.workStartedAtSimSec ?? (status === 'WORKING' ? this.simClockSec : undefined);

      // Оплаченное время: с выезда до конца работ; ночные секунды — по ночному тарифу
      const paying = status === 'WORKING' || status === 'DISPATCHED';
      const paidSec = (task.paidSec ?? 0) + (paying ? dtSec * simSpeed : 0);
      const nightPaidSec = (task.nightPaidSec ?? 0) + (paying && this.dayPart === 'NIGHT' ? dtSec * simSpeed : 0);

      return { ...task, arrivedCount: isAllArrived ? task.crew.length : arrivedCount, elapsedWorkSec, elapsedTransitSec, status, arrivedAtSimSec, workStartedAtSimSec, paidSec, nightPaidSec };
    });

    if (completedTaskIds.length === 0) {
      this.tasks = nextTasks;
      return;
    }

    const completedAtSim = this.simClockSec;
    const completedTasks = nextTasks.map(t =>
      completedTaskIds.includes(t.id)
        ? { ...t, status: 'COMPLETED' as const, completedAtSimSec: completedAtSim, completedAtMs: this.now() }
        : t);

    // Все сотрудники, освобождённые завершёнными задачами
    const freedWorkers: Worker[] = [];
    completedTaskIds.forEach(cId => {
      const doneTask = this.tasks.find(t => t.id === cId);
      if (!doneTask) return;
      this.standCooldowns.set(doneTask.standId, completedAtSim);
      const durMin = doneTask.startedAtSimSec != null ? ((completedAtSim - doneTask.startedAtSimSec) / 60).toFixed(1) : null;
      this.toast(`ТО завершено на стоянке ${doneTask.standLabel} (${formatSimClock(completedAtSim, this.shiftStartHour)}). ${durMin ? `Цикл задачи: ${durMin} мин. ` : ''}Инженеры освобождены.`);
      this.roi = {
        completedCount: this.roi.completedCount + 1,
        systemEtaSumMinutes: this.roi.systemEtaSumMinutes + (doneTask.maxEtaMinutes || 0),
        intuitiveEtaSumMinutes: this.roi.intuitiveEtaSumMinutes + (doneTask.intuitiveEtaMinutes || doneTask.maxEtaMinutes || 0)
      };
      doneTask.crew.forEach(m => {
        const w = workerIdx.get(m.workerId);
        if (w && !freedWorkers.some(f => f.id === w.id)) freedWorkers.push(w);
      });
    });

    // Освобождённые уходят на обход своего сектора или возвращаются на базу
    const freed = new Map<string, Worker>();
    freedWorkers.forEach(w => {
      if (w.isPatrolPreference && !w.borrowedVehicleFrom) {
        const patrol = this.isCustomMode && this.customElements.length > 0
          ? getCustomPatrolWaypoints(w, this.customElements, this.customConnections)
          : getSvoPatrolWaypoints({ x: w.x, y: w.y }, w.baseId);
        freed.set(w.id, patrol.length >= 2
          ? { ...w, status: 'FREE_PATROLLING', homingToBase: undefined, currentTaskId: undefined, pathWaypoints: startFromHere(w.x, w.y, patrol), pathSpeedPctPerSimSec: undefined, currentSegmentIndex: 0 }
          : { ...w, status: 'FREE_STATIONARY', currentTaskId: undefined, pathWaypoints: undefined, pathSpeedPctPerSimSec: undefined, currentSegmentIndex: undefined });
      } else {
        freed.set(w.id, {
          ...w,
          status: 'RETURNING_TO_BASE',
          homingToBase: undefined,
          currentTaskId: undefined,
          pathWaypoints: this.buildReturnWaypoints(w, w.dutyStandId || w.baseId),
          pathSpeedPctPerSimSec: undefined,
          currentSegmentIndex: 0
        });
      }
    });
    this.workers = this.workers.map(w => freed.get(w.id) || w);

    // Журнал завершённых вызовов хранит все вызовы смены: без лимита, чтобы архив был полным
    this.tasks = completedTasks;
    this.syncHistoricalTasks(this.tasks);
    this.drainQueue();
  }

  // ===========================================================================
  // Действия диспетчерской
  // ===========================================================================

  private submitTask(newTask: OtoTask) {
    // Новый вызов снимает паузу — иначе уведомление не будет подтверждено и бригада не тронется
    this.isPaused = false;
    const queued: OtoTask = {
      ...this.withPart(newTask),
      status: 'QUEUED',
      createdAt: newTask.createdAt || new Date(this.now()).toLocaleTimeString('ru-RU', { hour12: false }),
      createdAtSimSec: newTask.createdAtSimSec ?? this.simClockSec,
      dayPart: newTask.dayPart ?? this.dayPart,
      elapsedQueueSec: 0,
      arrivedCount: 0
    };
    this.tasks = [queued, ...this.tasks];
    this.syncHistoricalTasks(this.tasks);
    this.touch();
    this.drainQueue();

    const check = this.tasks.find(t => t.id === newTask.id);
    if (check && check.status === 'DISPATCHED') {
      this.toast(`Задача ${check.id} (${check.priority}) запущена! Инженеры выехали на стоянку ${check.standLabel}.`);
    } else {
      this.toast(`Задача ${newTask.id} (${newTask.priority}) поставлена в Приоритетную Очередь (Ожидание кадров).`);
    }
  }

  /**
   * Отмена вызова диспетчерской. Бригада в пути или у борта возвращается на базу,
   * зарезервированные освобождаются, шаттл с деталью отзывается. Вызов не пропадает
   * бесследно: его снимок с причиной и временем остаётся в истории смены (журнал ТО,
   * диаграмма Ганта), а уведомления бригады закрываются с той же причиной.
   */
  private cancelTask(taskId: string, reason?: string) {
    const target = this.tasks.find(t => t.id === taskId);
    if (!target) return;
    const now = this.simClockSec;
    const why = reason?.trim() || undefined;
    this.syncHistoricalTasks([{ ...target, cancelledAtSimSec: now, cancelReason: why }]);
    this.notifications = this.notifications.map(n =>
      n.taskId === taskId && (n.status === 'SENT' || n.status === 'ACCEPTED')
        ? { ...n, status: 'CANCELLED' as const, respondedAtSimSec: now, closeReason: why }
        : n);
    const crewIds = new Set(target.crew.map(c => c.workerId));
    this.workers = this.workers.map(w => {
      if (!crewIds.has(w.id)) return w;
      // Домой отправляются только те, кто уже занят этой задачей; зарезервированный
      // под задачу в очереди остаётся свободным
      if (w.status === 'IN_TRANSIT' || w.status === 'WORKING_ON_SITE') {
        return {
          ...w,
          status: 'RETURNING_TO_BASE',
          currentTaskId: undefined,
          pathWaypoints: this.buildReturnWaypoints(w, w.baseId),
          pathSpeedPctPerSimSec: undefined,
          currentSegmentIndex: 0
        };
      }
      return { ...w, currentTaskId: undefined };
    });
    this.tasks = this.tasks.filter(t => t.id !== taskId);
    this.releaseCourierOf(taskId);
    this.toast(`Задача ${taskId} отменена${why ? `: ${why}` : ''}.`);
    this.touch();
    this.drainQueue();
  }

  /**
   * Смена приоритета вызова. Объявление AOG запоминает прежний приоритет, снятие
   * возвращает к нему. Дальше всё пересчитывается: уведомления бригады получают
   * новый приоритет (у AOG окно ответа — заново, тревога на телефоне), очередь
   * и каскад перехвата разбирают вызов уже с новым весом. Кто и когда менял — в журнале вызова.
   */
  private setTaskPriority(taskId: string, priority: TaskPriority, by: PriorityActor, workerId?: string) {
    const task = this.tasks.find(t => t.id === taskId);
    if (!task || task.status === 'COMPLETED' || task.priority === priority) return;
    // Инженер меняет приоритет только на вызове, который принял
    if (by === 'ENGINEER' && !this.notifications.some(n => n.taskId === taskId && n.workerId === workerId && n.status === 'ACCEPTED')) return;
    const now = this.simClockSec;
    const worker = workerId ? this.workers.find(w => w.id === workerId) : undefined;
    const from = task.priority;
    const raised = priority === 'AOG';
    const change: PriorityChange = { atSimSec: now, from, to: priority, by, ...(by === 'ENGINEER' && worker ? { workerName: worker.name } : {}) };

    this.tasks = this.tasks.map(t => t.id === taskId ? {
      ...t,
      priority,
      basePriority: raised ? t.priority : undefined,
      priorityLog: [...(t.priorityLog ?? []), change]
    } : t);
    const raisedBy = by === 'ENGINEER' ? (worker?.name ?? 'инженер') : 'диспетчер';
    this.notifications = this.notifications.map(n => {
      if (n.taskId !== taskId || (n.status !== 'SENT' && n.status !== 'ACCEPTED')) return n;
      if (!raised) return { ...n, priority, aogRaisedAtSimSec: undefined, aogRaisedBy: undefined };
      // Принявшим вызов — пометка «стал AOG» (по ней звучит тревога); объявившему инженеру — нет
      const notice = n.status === 'ACCEPTED' && n.workerId !== workerId ? { aogRaisedAtSimSec: now, aogRaisedBy: raisedBy } : {};
      return { ...n, priority, ...(n.status === 'SENT' ? { sentAtSimSec: now } : {}), ...notice };
    });

    const stand = task.standLabel.replace(/^Стоянка\s*/i, '');
    const who = by === 'ENGINEER' ? `инженер${worker ? ` ${worker.name}` : ''}` : 'диспетчер';
    this.emit({ type: 'alert', kind: 'PRIORITY_CHANGED', simSec: now, taskId, standLabel: task.standLabel, from, to: priority, by, workerName: change.workerName });
    this.toast(raised
      ? `AOG на стоянке ${stand}: объявил ${who}. Очередь и назначения пересчитаны.`
      : `AOG на стоянке ${stand} снят (${who}): приоритет ${priority === 'URGENT' ? 'срочный' : 'плановый'}.`, 6000);
    this.touch();
    this.drainQueue();
  }

  private manuallyAssignTask(taskId: string, workerId: string, quiet = false) {
    const task = this.tasks.find(t => t.id === taskId);
    const worker = this.workers.find(w => w.id === workerId);
    const stand = task ? this.standById.get(task.standId) : undefined;
    if (!task || !worker || !stand || task.status !== 'QUEUED') return;
    if (worker.status !== 'FREE_STATIONARY' && worker.status !== 'FREE_PATROLLING') return;

    const member = this.calculateEta(worker, stand);
    if (!Number.isFinite(member.etaMinutes) || member.waypoints.length === 0) {
      this.toast(`Для задачи ${task.id} нет доступного маршрута до ${task.standLabel}.`);
      return;
    }
    this.workers = this.workers.map(w => w.id === workerId ? {
      ...worker,
      status: 'IN_TRANSIT' as const,
      currentTaskId: task.id,
      pathWaypoints: member.waypoints,
      pathSpeedPctPerSimSec: pathSpeedFor(member),
      currentSegmentIndex: 0,
      dispatchedCount: (worker.dispatchedCount || 0) + 1
    } : w);
    this.tasks = this.tasks.map(t => t.id === taskId ? {
      ...task,
      status: 'DISPATCHED' as const,
      crew: [member],
      arrivedCount: 0,
      maxEtaMinutes: member.etaMinutes,
      waitingReason: undefined,
      startedAtSimSec: task.startedAtSimSec ?? this.simClockSec
    } : t);
    // Деталь к вызову: тот же план доставки, что после назначения ядром — иначе работы не начались бы
    this.planLogistics();
    if (!quiet) this.toast(`Ручное назначение: ${worker.name} направлен на ${task.standLabel}.`);
    this.touch();
  }

  /**
   * Перетаскивание на карте. Двигать можно только того, кто не на вызове:
   * свободного или возвращающегося на базу (не с машиной пула — её надо сдать).
   * С новой точки он сразу идёт на свою базу по дорогам — сначала к ближайшей
   * дороге — и всё это время считается свободным: система может отправить
   * его на вызов прямо отсюда.
   */
  private moveWorker(workerId: string, x: number, y: number) {
    const w = this.workers.find(v => v.id === workerId);
    if (!w || w.currentTaskId || !canMoveWorker(w)) return;
    const px = Math.max(0, Math.min(100, x));
    const py = Math.max(0, Math.min(100, y));
    const placed: Worker = { ...w, x: px, y: py };
    // Домой — туда же, куда он возвращается после вызова: на пост у стоянки или на базу
    const homeId = w.dutyStandId || w.baseId;
    const path = this.buildReturnWaypoints(placed, homeId);
    const atHome = path.length < 2 || Math.hypot(path[path.length - 1].x - px, path[path.length - 1].y - py) < 0.3;
    this.workers = this.workers.map(v => v.id !== workerId ? v : atHome
      ? { ...placed, status: w.isPatrolPreference ? 'FREE_PATROLLING' : 'FREE_STATIONARY', homingToBase: undefined, pathWaypoints: undefined, pathSpeedPctPerSimSec: undefined, currentSegmentIndex: undefined }
      : { ...placed, status: 'FREE_PATROLLING', homingToBase: true, pathWaypoints: startFromHere(px, py, path), pathSpeedPctPerSimSec: undefined, currentSegmentIndex: 0 });
    const stand = w.dutyStandId ? this.activeStands.find(st => st.id === w.dutyStandId) : undefined;
    const home = stand ? `пост у стоянки ${stand.label}` : this.activeFacilities.find(f => f.id === w.baseId)?.name || 'базу';
    this.toast(atHome ? `${w.name} на месте.` : `${w.name} перемещён и идёт на ${home}. По пути может получить вызов.`, 3000);
    this.touch();
    this.drainQueue();
  }

  private updateWorker(workerId: string, updates: Partial<Worker>) {
    this.workers = this.workers.map(w => w.id === workerId ? { ...w, ...updates } : w);
    this.toast(`Параметры специалиста ${workerId} сохранены.`);
    this.touch();
  }

  private applyShiftConfig(b1: number, b2: number, catA: number, vehicles: number, couriers?: number) {
    this.shiftCounts = { b1, b2, catA, vehicles, couriers: couriers ?? this.shiftCounts.couriers ?? DEFAULT_COURIERS };
    this.workers = this.spawnShift();
    // Прежних сотрудников больше нет: все задачи возвращаются в очередь
    // с пустой бригадой, и очередь собирается заново из новой смены
    this.tasks = this.tasks.map(t => ({ ...t, status: 'QUEUED' as const, crew: [], arrivedCount: 0, elapsedTransitSec: 0, elapsedWorkSec: 0, paidSec: 0, nightPaidSec: 0, partPlan: undefined }));
    this.couriers = this.spawnCouriersForAirfield();
    this.touch();
    this.drainQueue();
    this.roi = { ...ZERO_ROI };
    this.restartClock();
    this.toast(`Смена пересчитана! ${b1 + b2 + catA} инженеров, ${vehicles} авто и ${this.couriers.length} шаттла ЗИП распределены по базам.`);
  }

  private nextTaskId(prefix: string) {
    return `${prefix}-${this.now().toString().slice(-6)}-${Math.floor(this.rand() * 90 + 10)}`;
  }

  private enqueueAutoTask(standId: string, categoryCode: CategoryCode, priority: TaskPriority, defectId?: string, assignTo?: string): string | undefined {
    const stand = this.activeStands.find(s => s.id === standId) || this.activeStands[0];
    if (!stand) return;
    const defect = DEFECT_TYPES.find(d => d.id === defectId);
    const task: OtoTask = {
      id: this.nextTaskId('T'),
      standId: stand.id,
      standLabel: `Стоянка ${stand.label}`,
      aircraftType: `${stand.aircraftType} (Рейс SU-${1000 + Math.floor(this.rand() * 900)})`,
      categoryCode,
      categoryLabel: defect ? `ОТО · ${defect.name}` : `ОТО (${priority})`,
      defectLabel: defect?.name,
      priority,
      status: 'QUEUED',
      crew: [],
      requiredCrew: defect ? defect.requiredCrew : [{ categoryCode, count: 1 }],
      arrivedCount: 0,
      maxEtaMinutes: 12.0,
      slaLimitMinutes: 15.0,
      withinSla: true,
      createdAt: new Date(this.now()).toLocaleTimeString('ru-RU', { hour12: false }),
      createdAtSimSec: this.simClockSec,
      dayPart: this.dayPart,
      elapsedQueueSec: 0,
      elapsedWorkSec: 0,
      targetWorkSec: 40
    };
    this.insertTask(task, assignTo);
    return task.id;
  }

  /** Вставка вызова в очередь и немедленное назначение */
  private insertTask(task: OtoTask, assignTo?: string) {
    const queued: OtoTask = {
      ...this.withPart(task),
      status: 'QUEUED',
      createdAt: task.createdAt || new Date(this.now()).toLocaleTimeString('ru-RU', { hour12: false }),
      createdAtSimSec: task.createdAtSimSec ?? this.simClockSec,
      dayPart: task.dayPart ?? this.dayPart
    };
    this.tasks = [queued, ...this.tasks];
    this.syncHistoricalTasks(this.tasks);
    this.touch();
    // Показ: вызов сразу назначается выбранному сотруднику, как ручное назначение диспетчером
    if (assignTo) this.manuallyAssignTask(queued.id, assignTo, true);
    this.drainQueue();
  }

  private triggerStressTest() {
    if (this.activeStands.length === 0) {
      this.toast('Стресс-тест невозможен: на полигоне нет стоянок.');
      return;
    }
    // Каждая стоянка, но не меньше 10 вызовов для маленьких полигонов
    const count = Math.max(10, this.activeStands.length);
    const priorities: TaskPriority[] = ['AOG', 'AOG', 'URGENT', 'URGENT', 'URGENT', 'ROUTINE', 'ROUTINE', 'ROUTINE', 'ROUTINE', 'ROUTINE'];
    const stamp = this.now().toString().slice(-6);
    const created: OtoTask[] = [];
    for (let idx = 0; idx < count; idx++) {
      const stand = this.activeStands[idx % this.activeStands.length];
      const priority = priorities[idx % priorities.length];
      created.push({
        id: `STRESS-${stamp}-${idx + 1}`,
        standId: stand.id,
        standLabel: `Стоянка ${stand.label}`,
        aircraftType: `${stand.aircraftType} (Рейс SU-${1000 + idx})`,
        categoryCode: idx % 2 === 0 ? 'B1' : 'B2',
        categoryLabel: `ОТО (${priority})`,
        priority,
        status: 'QUEUED',
        crew: [],
        arrivedCount: 0,
        maxEtaMinutes: 12.0,
        slaLimitMinutes: 15.0,
        withinSla: true,
        createdAt: new Date(this.now()).toLocaleTimeString('ru-RU', { hour12: false }),
        createdAtSimSec: this.simClockSec,
        dayPart: this.dayPart,
        elapsedQueueSec: 0,
        elapsedWorkSec: 0,
        targetWorkSec: 40
      });
    }
    this.tasks = [...created, ...this.tasks];
    this.syncHistoricalTasks(this.tasks);
    this.touch();
    this.drainQueue();
    this.toast(`СТРЕСС-ТЕСТ: Сгенерировано ${created.length} вызовов на ${this.activeStands.length} стоянках! Персонал выехал по приоритету AOG > URGENT > ROUTINE.`);
  }

  /** Смена на базах, вызовы и аналитика очищены */
  private resetShiftToOptimal(showToast: boolean) {
    const { b1, b2, catA } = this.shiftCounts;
    this.workers = this.spawnShift();
    this.archiveCurrentTasks();
    this.stats = [];
    this.roi = { ...ZERO_ROI };
    this.restartClock();
    this.stressActive = false;
    this.scheduled = [];
    this.applyWeather('CLEAR');
    this.touch();
    if (showToast) this.toast(`Сброс: ${b1 + b2 + catA} инженеров на базах ПТО, все вызовы очищены.`);
  }

  private syncHistoricalTasks(list: OtoTask[]) {
    if (list.length === 0) return;
    const map = new Map<string, OtoTask>();
    this.allHistoricalTasks.forEach(t => map.set(t.id, t));
    list.forEach(t => map.set(t.id, t));
    this.allHistoricalTasks = Array.from(map.values());
  }

  private archiveCurrentTasks() {
    if (this.tasks.length === 0) return;
    this.syncHistoricalTasks(this.tasks);
    const aMap = new Map<string, OtoTask>();
    this.archivedTasks.forEach(t => aMap.set(t.id, t));
    this.tasks.forEach(t => aMap.set(t.id, t));
    this.archivedTasks = Array.from(aMap.values());
    // Все сотрудники сразу свободны и готовы к вызовам нового сценария
    this.workers = this.workers.map(w => ({
      ...w,
      status: w.isPatrolPreference ? ('FREE_PATROLLING' as const) : ('FREE_STATIONARY' as const),
      currentTaskId: undefined,
      pathWaypoints: undefined,
      pathSpeedPctPerSimSec: undefined,
      currentSegmentIndex: undefined
    }));
    this.tasks = [];
    this.couriers = this.spawnCouriersForAirfield();
  }

  /** Отложить действие сценария на delayMs (в реальном времени при текущей скорости) */
  private later(delayMs: number, command: EngineCommand) {
    this.scheduled.push({ atSimSec: this.simClockSec + (delayMs / 1000) * Math.max(1, this.simSpeed), command });
  }

  /** Вызов сценария как команда: попадает в журнал так же, как ручной вызов */
  private autoCall(standId: string, cat: CategoryCode, priority: TaskPriority, defectId: string, delayMs = 0) {
    if (delayMs === 0) return this.enqueueAutoTask(standId, cat, priority, defectId);
    const stand = this.activeStands.find(s => s.id === standId) || this.activeStands[0];
    if (!stand) return;
    const defect = DEFECT_TYPES.find(d => d.id === defectId);
    // Отложенный вызов хранится как готовая задача: снимок смены его переживёт
    this.later(delayMs, {
      type: 'CREATE_CALL',
      auto: true,
      task: {
        id: this.nextTaskId('T'),
        standId: stand.id,
        standLabel: `Стоянка ${stand.label}`,
        aircraftType: `${stand.aircraftType} (Рейс SU-${1000 + Math.floor(this.rand() * 900)})`,
        categoryCode: cat,
        categoryLabel: defect ? `ОТО · ${defect.name}` : `ОТО (${priority})`,
        defectLabel: defect?.name,
        priority,
        status: 'QUEUED',
        crew: [],
        requiredCrew: defect ? defect.requiredCrew : [{ categoryCode: cat, count: 1 }],
        arrivedCount: 0,
        maxEtaMinutes: 12.0,
        slaLimitMinutes: 15.0,
        withinSla: true,
        createdAt: '',
        elapsedQueueSec: 0,
        elapsedWorkSec: 0,
        targetWorkSec: 40
      }
    });
  }

  private runScenario(scenarioId: string) {
    if (scenarioId === 'stop') return this.stopScenario();
    // Сценарий, запущенный на паузе, выглядел бы зависшим: часы стоят, никто не едет
    this.isPaused = false;
    this.archiveCurrentTasks();
    this.scheduled = [];
    this.scenarioSilent = new Set();
    const standAt = (idx: number, fallbackId: string) =>
      this.activeStands.length > 0 ? this.activeStands[((idx % this.activeStands.length) + this.activeStands.length) % this.activeStands.length].id : fallbackId;

    // Шереметьево: стоянки сценария выбираются по терминалам (B, C — север; D, E, F — юг),
    // а не по порядку номеров — иначе все вызовы легли бы на соседние стоянки одного ряда.
    // На своём полигоне работает прежний выбор по индексу.
    const svo = !this.isCustomMode;
    const pick = (group: string, i: number, customIdx: number): string => {
      const list = SVO_STAND_GROUPS[group];
      return svo && list?.length ? list[((i % list.length) + list.length) % list.length] : standAt(customIdx, '');
    };
    /** Одна из самых дальних от здания стоянок терминала */
    const far = (group: string, k: number, customIdx: number): string => {
      const list = SVO_STAND_GROUPS[group];
      return svo && list?.length ? list[Math.max(0, list.length - 1 - k)] : standAt(customIdx, '');
    };

    this.scenarioName = SCENARIO_NAMES[scenarioId] || 'Оперативный план';
    if (scenarioId !== 'hellish') this.stressActive = false;
    this.demo = null;
    // Сценарии, временно меняющие смену или погоду, не должны «протекать» в следующий
    if (this.deficitActive && scenarioId !== 'deficit' && scenarioId !== 'reset' && scenarioId !== 'standard') {
      this.deficitActive = false;
      this.resetShiftToOptimal(false);
    }
    if (this.scenarioWeather && scenarioId !== 'snow') {
      this.scenarioWeather = false;
      this.applyWeather('CLEAR');
    }

    switch (scenarioId) {
      case 'phoneDemo':
        // Без потока вызовов: один инженер с телефоном проходит путь вызова по шагам, следующий шаг — когда он закончил прошлый
        this.deficitActive = false;
        this.resetShiftToOptimal(false);
        this.demo = { stage: 'WAIT_PHONE', since: this.simClockSec };
        this.toast('Показ с телефоном: откройте приложение инженера, войдите по коду смены — первый вызов придёт на этот телефон.', 8000);
        break;
      case 'faultSpecialVehicle': {
        const stand = this.standById.get(pick('E', 2, 3)) || this.activeStands[0];
        const task = buildCallTask({
          id: `TASK-${Date.now().toString().slice(-4)}`,
          stand,
          faultId: 'fault_chip_detector'
        });
        if (task) {
          this.submitTask(task);
          this.toast(`Сценарий «Спецтехника по неисправности»: вызов на стоянку ${stand.label} с тележкой бороскопа`);
        }
        break;
      }
      case 'standard': {
        this.deficitActive = false;
        this.resetShiftToOptimal(false);
        const target = this.standById.get(pick('C', 0, 0)) ?? this.activeStands[0];
        if (target) this.autoCall(target.id, 'B1', 'ROUTINE', 'ATA72', 400);
        this.toast(target ? `Симуляция запущена на ${target.label}.` : 'Стандартная симуляция запущена.');
        break;
      }
      case 'part':
        // Блок навигации на дальнюю стоянку: шаттл везёт деталь, бригада идёт напрямую
        this.autoCall(far('F', 0, 4), 'B2', 'URGENT', 'ATA34');
        this.toast('Сценарий «Деталь со склада»: ядро выбирает, нести деталь инженеру через склад или везти шаттлом к борту.');
        break;
      case 'shuttles':
        // Четыре замены блока сразу на два шаттла: глобальное распределение и пересмотр на ходу
        this.autoCall(pick('B', 0, 0), 'B1', 'URGENT', 'ATA32');
        this.autoCall(pick('C', 0, 1), 'B2', 'URGENT', 'ATA34');
        this.autoCall(pick('D', 3, 2), 'B2', 'ROUTINE', 'ATA24');
        this.autoCall(far('B', 0, 3), 'B1', 'ROUTINE', 'ATA32');
        this.toast('Сценарий «Шаттлов меньше, чем заявок»: смотрите, кому достаются шаттлы и как план пересматривается, когда шаттл освобождается.');
        break;
      case 'aogSilent': {
        // AOG, назначенный сотрудник не отвечает: через 60 с вызов уходит другому
        this.autoCall(pick('B', 3, 2), 'B1', 'AOG', 'ATA32');
        const t = this.tasks.find(x => x.priority === 'AOG');
        if (t?.crew[0]) this.scenarioSilent = new Set([t.crew[0].workerId]);
        this.toast('Сценарий «AOG без ответа»: назначенный инженер молчит — через 60 с вызов перейдёт другому, диспетчер получит эскалацию.');
        break;
      }
      case 'hellish':
        this.stressActive = true;
        this.triggerStressTest();
        this.toast('ПОСТЕПЕННЫЙ СТРЕСС-ТЕСТ: Симулятор автоматически поддерживает задачи в очереди с реалистичными интервалами!');
        break;
      case 'peak':
        this.triggerStressTest();
        break;
      case 'deficit': {
        // Временная урезанная смена; базовая численность сохраняется
        const base = { ...this.shiftCounts };
        this.applyShiftConfig(3, 1, 0, 2);
        this.shiftCounts = base;
        this.deficitActive = true;
        this.autoCall(pick('B', 0, 0), 'B1', 'AOG', 'ATA32');
        this.autoCall(pick('D', 0, 1), 'B2', 'AOG', 'ATA34', 2000);
        this.autoCall(pick('F', 1, 2), 'B1', 'URGENT', 'ATA72', 4500);
        this.autoCall(far('C', 0, 3), 'B2', 'URGENT', 'ATA24', 7000);
        this.toast('Сценарий «Кадровый дефицит»: 4 инженера на волну вызовов.');
        break;
      }
      case 'series':
        this.autoCall(pick('B', 0, 0), 'B1', 'ROUTINE', 'ATA72');
        this.autoCall(pick('B', 5, 1), 'B1', 'ROUTINE', 'ATA32', 3000);
        this.autoCall(pick('C', 0, 2), 'B2', 'ROUTINE', 'ATA24', 6000);
        this.autoCall(pick('C', 6, 3), 'B2', 'ROUTINE', 'ATA34', 9000);
        this.toast('Сценарий «Серия вызовов»: 4 плановых вызова с реалистичным интервалом.');
        break;
      case 'aog':
        this.autoCall(pick('C', 4, 0), 'B2', 'ROUTINE', 'ATA34');
        this.autoCall(pick('D', 0, 1), 'B1', 'AOG', 'ATA72', 3500);
        this.autoCall(pick('F', 0, 2), 'A', 'AOG', 'ATA49', 7000);
        this.toast('Сценарий «AOG»: рутинный вызов + срочные AOG сверху.');
        break;
      case 'remote':
        this.autoCall(far('B', 0, this.activeStands.length - 1), 'B1', 'URGENT', 'ATA32');
        this.autoCall(far('F', 0, this.activeStands.length - 2), 'B2', 'URGENT', 'ATA24', 3000);
        this.autoCall(far('D', 0, this.activeStands.length - 3), 'B1', 'ROUTINE', 'ATA32', 6000);
        this.toast('Сценарий «Удалённые стоянки»: вызовы в дальние зоны.');
        break;
      case 'aogDefect':
        this.autoCall(pick('D', 0, 0), 'B1', 'AOG', 'ATA32');
        this.toast('Сценарий «AOG-дефект»: утечка гидравлики → квалификация B1.');
        break;
      case 'night': {
        // За 5 минут до ночи: вызов уходит днём и дорабатывается ночью — виден переход тарифа
        this.setTimeOfDay(21 + 55 / 60);
        this.autoCall(pick('C', 2, 2), 'B1', 'URGENT', 'ATA32', 1800);
        this.autoCall(pick('D', 2, 4), 'B2', 'URGENT', 'ATA34', 1200);
        this.toast('Сценарий «Наступление ночи»: на часах 21:55. В 22:00 ночь включится сама: скорости ниже, работы дольше, оплата ×1.2.', 7000);
        break;
      }
      case 'snow':
        this.applyWeather('BLIZZARD');
        this.scenarioWeather = true;
        this.autoCall(pick('C', 0, 0), 'B2', 'URGENT', 'ATA24');
        this.autoCall(pick('E', 1, 1), 'B1', 'URGENT', 'ATA32', 3000);
        this.toast('Сценарий «Снегопад»: скорость пешком 3.5 км/ч, авто 12 км/ч. ETA вызовов выросли.');
        break;
      case 'slaBreach':
        this.autoCall(far('F', 0, this.activeStands.length - 1), 'B2', 'AOG', 'ATA24');
        this.toast('CRITICAL_SLA_ALERT: вызов на удаленную стоянку, превышение SLA!');
        break;
      case 'reset':
        this.deficitActive = false;
        this.resetShiftToOptimal(true);
        this.applyWeather('CLEAR');
        break;
      default:
        break;
    }
    this.touch();
  }
}
