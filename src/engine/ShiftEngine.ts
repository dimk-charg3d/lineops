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
 * Рядом: types.ts — команды, события, состояние и снимок; scenarios.ts — готовые
 * сценарии и «Показ с телефоном» (работают через ScenarioHost); partsDesk.ts —
 * логистика ЗИП (через PartsHost); motion.ts — шаг вдоль маршрута.
 *
 * Модули dijkstra / vehiclePool хранят часть состояния глобально (погода,
 * пул машин, схема своего полигона). Поэтому в одном процессе работает один
 * движок; это осознанное ограничение, снимок движка эти части сохраняет.
 * ============================================================================
 */

import {
  Worker, OtoTask, WorkerStatus, TaskPriority, TaskCrewMember, CategoryCode, DispatchStat, WeatherMode, DayPart,
  DefectRequest, CustomFaultType, AirportElement, AirportConnection, AirfieldMode, Stand, Facility, CrewNotification, PartPlan, PriorityActor, PriorityChange, CrewRequirement,
  DeferredDefect, MccFinding, MccReview, MelCategory, TaskClosure, VehicleType
} from '../types/index';
import { MCC_FINDING_SEC, MCC_DECISION_LABEL, defaultMelRef, mccDecisionError, melDueAtMs, partRemainingMin, proposeMccDecision, type MccDecisionInput } from '../services/mcc';
import { SVO_STANDS, REAL_SVO_FACILITIES, SVO_RUNWAY_MID_Y, SVO_SCHEME, VDNKH_ELEMENTS, VDNKH_CONNECTIONS, VDNKH_DECOR, VDNKH_GEO, VDNKH_STANDS, VDNKH_FACILITIES, VDNKH_SERVICE_ZONES, VDNKH_PARTS_STORES } from '../constants/index';
import { checkTaskTransition } from '../core/taskFsm';
import {
  getSvoPatrolWaypoints,
  svoWaypointsFrom,
  calculateWorkerToStandEta,
  findNaiveNearestWorkerOfCategory,
  resetWeatherOverrides,
  setCustomRouting,
  setSvoClosedEdges,
  setSvoClosedEdgesByMode,
  svoDriverHomeWaypoints,
  isMtkSegment,
  mtkSegmentPctPerSec,
  carAtMtkAfter,
  vertexCoord,
  svoRoadSectionAt,
  isMtkRunning,
  mtkTunnelKeys,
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
import { buildVehicleRoster, nextVehicleNo } from '../services/vehicleRoster';
import { buildShiftAnomalies, type RouteWatch } from '../services/shiftAnomalies';
import { getVehiclePool, returnVehicle, snapshotVehiclePool, restoreVehiclePool, setVehicleParkShape, takeVehicle, VehicleParking } from '../services/vehiclePool';
import { canServe } from '../core/qualification';
import { getTuning } from '../core/dispatchTuning';
import { buildDecisionBoard, type DecisionBoard } from '../services/decisionBoard';
import { computeDispatchPlan, pathSpeedFor, candidateKey } from '../core/dispatcher';
import { runAlgorithmBenchmark, AlgorithmBenchmarkResult } from '../services/algorithmBenchmark';
import { formatSimClock } from '../utils/time';
import { canMoveWorker } from '../utils/workerStatus';
import { calculateTaskTransitProgressPct, resetTaskTransitProgress } from '../utils/progress';
import { WEATHER_PROFILES } from '../core/weather';
import { DAY_PART_PROFILES, DEFAULT_SHIFT_START_HOUR, adjustSpeed, dayPartAt, shiftStartFor, timeOfDay } from '../core/dayPart';
import { diffCrewNotifications, applyAutoAck } from '../services/crewNotifications';
import { activePartsStores, setActivePartsStores, storesOfLayout, courierPhase, Courier, DEFAULT_COURIERS, emptyPartsStock, PartsStock, planPartLogistics, SVO_PARTS_STORES, spawnCouriers, stockQty, incomingQty } from '../services/partsLogistics';
import type { CascadeProposal, Closure, Emergency, EmergencyKind, EmergencyRollEntry, EmergencyZone, VehicleKind } from '../types';
import { EMERGENCY_PRESETS, inEmergencyZone, pathMeters, metersBetween, rollSummary, sheltersFor, zoneLabel } from '../services/emergency';

import { NO_REPLY_TIMEOUT_SEC, AOG_REPLY_TIMEOUT_SEC, replyTimeoutSec } from '../core/replyTimeouts';
import {
  AirfieldSnapshot, EngineCommand, EngineEvent, EngineOptions, EngineSnapshot, EngineState, RoiMetrics, ShiftCounts, ZERO_ROI,
  DispatchCandidate,
  CrewOption,
  CrewOptions,
  ShiftOperatorInfo,
  ShiftOperatorsState
} from './types';
import { followPath, sameLayout, startFromHere, vehicleKinematicFactor } from './motion';
import { ScenarioDirector, ScenarioHost } from './scenarios';
import { PartsDesk, PartsHost } from './partsDesk';
import { SlaRisk, slaRisks } from '../services/slaRisk';
import { snapToVdnkhRoads } from '../services/gpsTracker';
import { latLonToMap, mapToLatLon } from '../constants/svo/geo';
import { customGeoOf } from '../services/customGeo';
import { buildCallTask } from '../services/callFactory';
import { EMPTY_FAULT_CATALOG, FAULT_SYSTEMS, filterFaults, faultsOf, getFaultById, setFaultCatalog, getFaultCatalog, suggestFaults } from '../constants/faultCatalog';
import { getRegulation, activateRegulation, normalizeRegulation, describeRegulationChanges, Regulation, REGULATION_PARAMS, walkFactorOf } from '../services/regulation';
import { FAULT_CATALOG, FaultCatalogEntry, FaultCatalogState, FaultPatch, normalizeFaultCatalog, patchFaultCatalog, VEHICLE_KIND_LABELS } from '../constants/faultCatalog';
import { airportKeyOf, rememberAirport } from './airports';
import { classifySvoPoint, customPlace } from '../services/offStand';
import { registerPhantom, unregisterPhantom } from '../services/dijkstra';
import { applyRoster, buildHire, canRemove, NewWorkerInput, Roster, validateNewWorker } from './roster';
export { NO_REPLY_TIMEOUT_SEC, AOG_REPLY_TIMEOUT_SEC };
export * from './types';


/**
 * Ядро, чьё окружение сейчас лежит в общих модулях: скорости по погоде
 * (dijkstra), пул машин на автопарках (vehiclePool), схема своего полигона.
 * На сервере несколько смен живут в одном процессе — перед любым действием
 * ядро возвращает своё окружение (enter), а прежнее сохраняет себе. С одним
 * ядром (браузер) переключений нет.
 */
let activeEngine: ShiftEngine | null = null;

/**
 * Состояние смены уходит клиентам несколько раз в секунду и каждые 10 с пишется снимком,
 * поэтому закрытые вызовы в нём не копятся: длинная смена иначе выбирает память сервера.
 * В работе остаются открытые и последние COMPLETED_KEEP закрытых, в истории — последние
 * HISTORY_MAX; маршруты бригад закрытых вызовов не нужны никому и не хранятся.
 */
const COMPLETED_KEEP = 30;
/** Причина ожидания вызова в полуавтомате */
const AWAITING_APPROVAL = 'Ждёт решения диспетчера: одобрить бригаду';
const HISTORY_MAX = 1000;
/** Таблица решений пересчитывается не чаще этого (реальное время) */
const BOARD_REFRESH_MS = 1000;
/** За сколько минут до прихода детали вызов, ждущий её без бригады, снова в подборе: примерно путь инженера к борту */
const PART_RESUME_LEAD_MIN = 8;
const withoutRoutes = (t: OtoTask): OtoTask => (t.crew.some(c => c.waypoints?.length)
  ? { ...t, crew: t.crew.map(c => (c.waypoints?.length ? { ...c, waypoints: [] } : c)) }
  : t);
function compactHistory(list: OtoTask[] | undefined): OtoTask[] {
  if (!list) return [];
  return (list.length > HISTORY_MAX ? list.slice(-HISTORY_MAX) : list).map(withoutRoutes);
}
function trimCompleted(list: OtoTask[]): OtoTask[] {
  const done = list.filter(t => t.status === 'COMPLETED');
  const latest = done.length > COMPLETED_KEEP
    ? new Set(done.sort((a, b) => (b.completedAtSimSec ?? 0) - (a.completedAtSimSec ?? 0)).slice(0, COMPLETED_KEEP).map(t => t.id))
    : null;
  return list.filter(t => t.status !== 'COMPLETED' || !latest || latest.has(t.id)).map(t => (t.status === 'COMPLETED' ? withoutRoutes(t) : t));
}

/** Без новых точек дольше этого сигнал считается потерянным */
const GPS_LOST_MS = 30_000;
/** Если координаты GPS не меняются дольше этого порога при движении по вызову — переходим на расчётное движение */
const GPS_STATIONARY_GRACE_MS = 5_000;
/** Порог смещения (м), выше которого GPS-точка считается реальным перемещением */
const GPS_MOVE_DEADBAND_M = 1.5;
/** Телефон ближе этого к концу маршрута: инженер прибыл (порог 15 м, чтобы подходить вплотную к борту) */
const GPS_ARRIVED_M = 10;
/** id базовых позиций: по ним отличаем правку от добавленного типа */
const FAULT_IDS = new Set(FAULT_CATALOG.map(f => f.id));

export class ShiftEngine {
  // --- конфигурация полигона
  private airfieldMode: AirfieldMode = 'VDNKH';
  private customElements: AirportElement[] = VDNKH_ELEMENTS;
  private customConnections: AirportConnection[] = VDNKH_CONNECTIONS;
  private requests: DefectRequest[] = [];
  /** Каталог смены: правки базовых позиций и добавленные типы (constants/faultCatalog) */
  private faultCatalog: FaultCatalogState = { overrides: {}, custom: [] };
  /** Последние точки с телефонов: в снимок не идут, после перезапуска свежих точек всё равно нет */
  private gpsFixes = new Map<string, { x: number; y: number; accuracyM: number; relative?: boolean; at: number; atMs?: number; movedAt: number; anchorX: number; anchorY: number }>();
  private activeStands: Stand[] = VDNKH_STANDS;
  private activeFacilities: Facility[] = VDNKH_FACILITIES;
  private standById = new Map<string, Stand>();

  // --- состояние смены
  private simClockSec = 0;
  private simSpeed: number;
  private isPaused = false;
  private weatherMode: WeatherMode = 'CLEAR';
  private closures: Closure[] = [];
  private closureSeq = 0;
  /** Действующая ЧС и завершённые за смену */
  private emergency: Emergency | null = null;
  private emergencyLog: Emergency[] = [];
  private emergencySeq = 0;
  /** Открытые отложенные дефекты (решение MCC «отложить по MEL») */
  private deferredDefects: DeferredDefect[] = [];
  private deferredSeq = 0;
  /** Инженер сообщил AOG при осмотре: приоритет поднимается после прохода по вызовам */
  private pendingAogRaise: { taskId: string; workerId?: string; by: PriorityActor }[] = [];
  /** Соединения своей схемы, которые перекрыты закрытием, а не галочкой в конструкторе */
  private closureConnectionIds = new Set<string>();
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
  private standCooldowns = new Map<string, number>();
  private manualAck: ReadonlySet<string> = new Set();
  /** С какого момента не уменьшается остаток пути: только для аномалий, в снимок не входит */
  private routeWatch: RouteWatch = {};
  private slaWarnedTasks = new Set<string>();
  private slaBreachedTasks = new Set<string>();
  /** Смены покинутых аэропортов (engine/airports.ts): вернулись — смена та же */
  private airports: Record<string, AirfieldSnapshot> = {};
  /** Какой аэропорт сейчас: 'VDNKH', 'SVO' или отпечаток схемы своего полигона */
  private airportKey = 'VDNKH';
  /** Фантомные стоянки: борты, вставшие вне стоянки (services/offStand.ts) */
  private phantoms: Stand[] = [];
  /** Накопленное реальное время для сверки уведомлений раз в 100 мс */
  private notifyAccumSec = 0;
  private couriers: Courier[] = [];
  /** Остатки складов ЗИП смены */
  private partsStock: PartsStock = emptyPartsStock();
  /** Принятые и снятые сверх сгенерированной смены (roster.ts) */
  private roster: Roster = { added: [], removed: [] };
  /** Регламент этой смены: при каждом обращении к ядру становится действующим (на сервере смен несколько) */
  private regulation: Regulation = getRegulation();
  /** Операторы рабочих мест: начальник смены и диспетчер */
  private shiftOperators: ShiftOperatorsState = {};

  /** Растёт при каждом изменении — хост решает, когда публиковать */
  version = 0;
  private board: DecisionBoard | null = null;
  private boardAt = 0;
  private boardVersion = -1;

  private listeners = new Set<(e: EngineEvent) => void>();
  private readonly now: () => number;
  private readonly rand: () => number;

  /** Окружение этого ядра, пока активно другое */
  private ctxWeather: ReturnType<typeof getWeatherSpeeds> | null = null;
  private ctxPool: VehicleParking[] = [];

  /** Сценарии: готовые ситуации, «Показ с телефоном», поток вызовов (scenarios.ts) */
  private readonly scenarios = new ScenarioDirector(this.scenarioHost());
  /** Логистика ЗИП: деталь через склад или шаттлом, движение шаттлов (partsDesk.ts) */
  private readonly parts = new PartsDesk(this.partsHost());

  private enter() {
    activateRegulation(this.regulation);
    if (activeEngine === this) return;
    activeEngine?.saveContext();
    activeEngine = this;
    configureCustomAirport(this.customElements, this.customConnections);
    this.activateAirfieldModules();
    this.applySvoClosures();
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
    this.airfieldMode = opts.airfieldMode ?? 'VDNKH';
    if (this.airfieldMode === 'VDNKH') {
      this.customElements = opts.customElements && opts.customElements.length > 0 ? opts.customElements : VDNKH_ELEMENTS;
      this.customConnections = opts.customConnections && opts.customConnections.length > 0 ? opts.customConnections : VDNKH_CONNECTIONS;
      this.regulation = {
        ...this.regulation,
        walkKmH: 5.0,
        vehicleKmH: 20.0,
        vehicleBoardingMin: 10 / 60,
        partPickupMin: 30 / 60,
        slaMinutes: 15
      };
    } else {
      this.customElements = opts.customElements ?? [];
      this.customConnections = opts.customConnections ?? [];
    }
    activateRegulation(this.regulation);
    this.airportKey = airportKeyOf(this.airfieldMode, this.customElements, this.customConnections);
    // Дефолтная смена: для ВДНХ ровно 7 человек по геоданным финала (B1: 4, B2: 1, Cat A: 2, 3 машины), для SVO — 44 (24, 8, 12)
    const defaultShiftCounts: ShiftCounts = this.airfieldMode === 'VDNKH'
      ? { b1: 4, b2: 1, catA: 2, vehicles: 3 }
      : { b1: 24, b2: 8, catA: 12, vehicles: 20 };
    this.shiftCounts = opts.shiftCounts ?? defaultShiftCounts;
    this.simSpeed = opts.simSpeed ?? 5;
    this.baseShiftStartHour = this.shiftStartHour = opts.shiftStartHour ?? DEFAULT_SHIFT_START_HOUR;
    this.dayPart = dayPartAt(this.shiftStartHour, 0);
    this.now = opts.now ?? Date.now;
    this.rand = opts.rand ?? Math.random;
    configureCustomAirport(this.customElements, this.customConnections);
    this.activateAirfieldModules();
    setSvoClosedEdges([]);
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

  /**
   * Таблица решений начальника смены: пересчёт не чаще раза в секунду и только при изменениях —
   * в ней время прибытия всех свободных к каждому открытому вызову
   */
  decisionBoard(): DecisionBoard {
    this.enter();
    const at = this.now();
    if (this.board && (this.boardVersion === this.version || at - this.boardAt < BOARD_REFRESH_MS)) return this.board;
    const standOf = (t: OtoTask) => this.standById.get(t.standId);
    this.board = buildDecisionBoard({
      tasks: this.tasks,
      workers: this.workers,
      simClockSec: this.simClockSec,
      slaWarnMin: this.regulation.slaWarnMin,
      inspectPct: this.regulation.mccInspectPct,
      almostDone: getTuning().preemptAlmostDone,
      freeCandidates: t => this.candidatesFor(t),
      etaFrom: (w, t) => {
        const stand = standOf(t);
        if (!stand) return null;
        const m = this.calculateEta(w, stand, undefined, undefined, t.requiredVehicle);
        return Number.isFinite(m.etaMinutes) && m.waypoints.length > 0 ? m.etaMinutes : null;
      },
      canServe: (w, t) => canServe(w, t.categoryCode, t.aircraftType || standOf(t)?.aircraftType)
    });
    this.boardAt = at;
    this.boardVersion = this.version;
    return this.board;
  }

  getState(): EngineState {
    this.enter();
    return {
      decisionBoard: this.decisionBoard(),
      simClockSec: this.simClockSec,
      simSpeed: this.simSpeed,
      isPaused: this.isPaused,
      weatherMode: this.weatherMode,
      closures: this.closures,
      emergency: this.emergency,
      emergencyLog: this.emergencyLog,
      deferredDefects: this.deferredDefects,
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
      isStressTestActive: this.scenarios.stressActive,
      manualAckWorkerIds: [...this.manualAck],
      shiftCounts: this.shiftCounts,
      vehiclePool: getVehiclePool(),
      weatherSpeeds: getWeatherSpeeds(),
      customElements: this.customElements,
      customConnections: this.customConnections,
      couriers: this.couriers,
      partsStock: this.partsStock,
      regulation: this.regulation,
      phantoms: this.phantoms,
      requests: this.requests,
      customFaults: this.faultCatalog.custom.map(f => ({ id: f.id, name: f.name, ata: f.ata, category: f.category })),
      faultCatalog: this.faultCatalog,
      shiftOperators: this.shiftOperators
    };
  }

  /** Решение MCC допустимо? Код отказа или null: сервер отвечает им, интерфейс прячет кнопки */
  checkMccDecision(taskId: string, input: MccDecisionInput): string | null {
    this.enter();
    return mccDecisionError(this.tasks.find(t => t.id === taskId), input);
  }

  /** Сообщить находку можно, пока идёт осмотр или его итог ждёт ответа инженера */
  checkMccFinding(taskId: string, workerId?: string): string | null {
    const t = this.tasks.find(x => x.id === taskId);
    if (!t || t.status === 'COMPLETED') return 'unknown_task';
    if (t.status !== 'WORKING' || !t.mcc || (t.mcc.phase !== 'INSPECTING' && t.mcc.phase !== 'FINDING')) return 'not_inspecting';
    if (workerId && !t.crew.some(m => m.workerId === workerId)) return 'not_yours';
    return null;
  }

  /** Стоянки аэродрома и фантомные (борт вне стоянки): на любую из них можно создать вызов */
  getStands(): Stand[] { return this.phantoms.length ? [...this.activeStands, ...this.phantoms] : this.activeStands; }
  getFacilities(): Facility[] { return this.activeFacilities; }

  dispatch(cmd: EngineCommand): void {
    this.enter();
    switch (cmd.type) {
      case 'SET_SHIFT_OPERATOR': return this.setShiftOperator(cmd.profile);
      case 'CREATE_CALL': return cmd.auto ? this.insertTask(cmd.task) : this.submitTask(cmd.task);
      case 'GPS_FIX': return this.gpsFix(cmd);
      case 'GPS_CLEAR': return this.clearGpsFix(cmd.workerId);
      case 'VEHICLE_GPS_FIX': return this.vehicleGpsFix(cmd);
      case 'AIRCRAFT_GPS_FIX': return this.aircraftGpsFix(cmd);
      case 'ADD_FAULT_TYPE': return this.addFaultType(cmd.name, cmd.ata, cmd.category);
      case 'SUBMIT_REQUEST': return this.submitRequest(cmd.request);
      case 'REJECT_REQUEST': return this.rejectRequest(cmd.requestId, cmd.reason);
      case 'CANCEL_CALL': return this.cancelTask(cmd.taskId, cmd.reason);
      case 'PROMOTE_AOG': return this.setTaskPriority(cmd.taskId, 'AOG', 'DISPATCHER');
      case 'SET_PRIORITY': return this.setTaskPriority(cmd.taskId, cmd.priority, cmd.by ?? 'DISPATCHER', cmd.workerId);
      case 'RESPOND': return this.respondToNotification(cmd.notificationId, cmd.accept);
      case 'WITHDRAW': return this.withdrawFromCall(cmd.notificationId, cmd.reason || 'не может продолжить');
      case 'UNASSIGN': return this.declineAssignment(cmd.taskId, cmd.workerId, cmd.reason, true);
      case 'MANUAL_ASSIGN': return this.manuallyAssignTask(cmd.taskId, cmd.workerId, false, cmd.reason);
      case 'APPROVE_CREW': return this.approveCrew(cmd.taskId, cmd.workerIds, cmd.edited === true, cmd.by ?? 'dispatcher', cmd.device, cmd.walkWorkerIds);
      case 'CASCADE_DECISION': return this.decideCascade(cmd.taskId, cmd.workerId, cmd.approve);
      case 'UPDATE_WORKER': return this.updateWorker(cmd.workerId, cmd.updates);
      case 'MOVE_WORKER': return this.moveWorker(cmd.workerId, cmd.x, cmd.y);
      case 'TOGGLE_WORKER_MOVEMENT_PAUSE': return this.toggleWorkerMovementPause(cmd.workerId, cmd.paused);
      case 'ADJUST_TASK_TIMER': return this.adjustTaskTimer(cmd.taskId, cmd.deltaSec, cmd.setRemainingSec);
      case 'CONFIGURE_SHIFT': return this.applyShiftConfig(cmd.b1, cmd.b2, cmd.catA, cmd.vehicles, cmd.couriers);
      case 'SET_VEHICLE_PARK': return this.setVehiclePark(cmd.parkings);
      case 'ADD_WORKER': return this.addWorker(cmd.worker);
      case 'REMOVE_WORKER': return this.removeWorker(cmd.workerId);
      case 'SET_REGULATION': return this.setRegulation(cmd.regulation);
      case 'SET_PARTS_STOCK': return this.parts.setStock(cmd.items);
      case 'SET_LIVE_WORKER': return this.setLiveWorker(cmd.workerId, cmd.live);
      case 'ARRIVED_ON_SITE': return this.arrivedOnSite(cmd.taskId, cmd.workerId);
      case 'FINISH_WORK': return this.finishWork(cmd.taskId);
      case 'APPROVE_COMPLETION': return this.approveCompletion(cmd.taskId, cmd.by, cmd.note);
      case 'REJECT_COMPLETION': return this.rejectCompletion(cmd.taskId, cmd.reason, cmd.extraWorkSec);
      case 'MCC_FINDING': return this.mccFinding(cmd);
      case 'MCC_DECISION': return this.mccDecision(cmd);
      case 'SET_FAULT_CATALOG': return this.setFaultCatalog(cmd.faultId, cmd.patch);
      case 'ADD_FAULT': return this.addCatalogFault(cmd.fault);
      case 'REMOVE_FAULT': return this.removeCatalogFault(cmd.faultId);
      case 'RESET_FAULT_CATALOG': return this.resetFaultCatalog(cmd.faultId);
      case 'SET_TASK_REQUIRED_CREW': return this.setTaskRequiredCrew(cmd.taskId, cmd.requiredCrew, cmd.rebuild === true, cmd.reason);
      case 'PLACE_PHANTOM': return this.placePhantom(cmd.id, cmd.x, cmd.y, cmd.aircraftType);
      case 'REMOVE_PHANTOM': return this.removePhantom(cmd.id);
      case 'RUN_SCENARIO': return this.scenarios.runScenario(cmd.scenarioId);
      case 'SET_WEATHER': return this.setWeather(cmd.mode, cmd.source);
      case 'ADD_CLOSURE': return this.addClosure(cmd);
      case 'CLEAR_CLOSURE': return this.clearClosure(cmd.id);
      case 'CLOSE_ON_ROUTE': return this.closeOnRoute(cmd.taskId);
      case 'DECLARE_EMERGENCY': return this.declareEmergency(cmd.kind, cmd.zone, cmd.reason);
      case 'CLEAR_EMERGENCY': return this.clearEmergency();
      case 'EMERGENCY_ACK': return this.emergencyAck(cmd.workerId, cmd.sheltered === true);
      case 'SET_SPEED': this.simSpeed = Math.max(0, Math.min(100, cmd.speed)); return this.touch();
      case 'SET_PAUSED': this.isPaused = cmd.paused; return this.touch();
      case 'SET_MANUAL_ACK': return this.setManualAck(cmd.workerIds);
      case 'SET_AIRFIELD': return this.setAirfield(cmd.mode, cmd.customElements, cmd.customConnections);
    }
  }

  /** Оператор рабочего места заступил на смену */
  setShiftOperator(profile: ShiftOperatorInfo): void {
    if (profile.role === 'SHIFT_LEAD') {
      this.shiftOperators = { ...this.shiftOperators, shiftLead: profile };
    } else {
      this.shiftOperators = { ...this.shiftOperators, dispatcher: profile };
    }
    this.touch();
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
  previewDispatch(task: OtoTask): { crew: TaskCrewMember[]; waitingReason?: string; partPlan?: PartPlan; candidates?: DispatchCandidate[]; noRoute?: boolean } {
    this.enter();
    const poolSnapshot = snapshotVehiclePool();
    try {
      const closedStands = this.closedStandReasons();
      const closedWhy = closedStands.get(task.standId);
      if (closedWhy) {
        return {
          crew: [],
          waitingReason: closedWhy,
          noRoute: closedWhy.includes('нет маршрута') || closedWhy.includes('заблокирован')
        };
      }
      const draft = this.parts.withPart(task);
      const candidates = this.candidatesFor(task);
      const base = candidates ? { candidates } : {};
      const plan = computeDispatchPlan({
        tasks: [...this.tasks, { ...draft, crew: [], status: 'QUEUED' }],
        workers: this.dispatchableWorkers(),
        standById: this.standById,
        calculateEta: this.calculateEta,
        findNaiveNearest: this.findNaiveNearest,
        facilities: this.activeFacilities
      });
      const out = plan.dispatchedTasks[task.id];
      if (!out || out.status !== 'DISPATCHED') {
        const wr = plan.waitingReasons[task.id];
        return {
          ...base,
          crew: [],
          waitingReason: wr,
          noRoute: wr ? wr.includes('нет маршрута') || wr.includes('Проезд заблокирован') : false
        };
      }
      if (!draft.part && !draft.tool) return { ...base, crew: out.crew };
      const stand = this.standById.get(out.standId);
      const byId = new Map(this.workers.map(w => [w.id, w]));
      const [choice] = stand
        ? planPartLogistics([{ task: { ...out, part: draft.part, tool: draft.tool }, stand, crewWorkers: out.crew.map(m => byId.get(m.workerId)).filter((w): w is Worker => !!w) }], this.couriers, this.simClockSec, this.airfieldMode === 'VDNKH' ? VDNKH_PARTS_STORES : SVO_PARTS_STORES, 'global', (store, part) => stockQty(this.partsStock, store, part))
        : [];
      const crew = choice?.carrierMember ? out.crew.map(m => (m.workerId === choice.carrierMember!.workerId ? choice.carrierMember! : m)) : out.crew;
      return { ...base, crew, partPlan: choice?.plan };
    } finally {
      restoreVehiclePool(poolSnapshot);
    }
  }

  // -------------------------------------------------------------------------
  // Для внешних систем (server/integration): чтение и сборка, без изменения смены
  // -------------------------------------------------------------------------

  /** Риски по норме прибытия: те же, что в кабинете начальника смены */
  slaRisks(): SlaRisk[] {
    this.enter();
    return slaRisks(
      this.tasks,
      this.workers,
      this.simClockSec,
      this.regulation.slaWarnMin,
      (w, standId) => {
        const s = this.standById.get(standId);
        return s ? this.calculateEta(w, s).etaMinutes : null;
      },
      this.standById
    );
  }

  clearGpsFix(workerId: string) {
    this.gpsFixes.delete(workerId);
    this.workers = this.workers.map(w => w.id === workerId ? { ...w, gps: undefined } : w);
    return this.touch();
  }

  setLiveWorker(workerId: string, live = true) {
    this.workers = this.workers.map(w => w.id === workerId ? { ...w, isLiveSession: live, ...(live ? { offShift: false } : {}) } : w);
    return this.touch();
  }

  /** Широта и долгота в единицах карты; на ВДНХ и своем полигоне с привязкой и наложением на граф дорог */
  geoToMap(lat: number, lon: number): { x: number; y: number } | null {
    if (this.airfieldMode === 'VDNKH') {
      const p = VDNKH_GEO.latLonToMap(lat, lon);
      if (p.x < 0 || p.x > 100 || p.y < 0 || p.y > 100) return null;
      return p;
    }
    const p = this.isCustomMode ? customGeoOf(this.customElements)?.toMap(lat, lon) ?? null : latLonToMap(lat, lon);
    if (p && (p.x < 0 || p.x > 100 || p.y < 0 || p.y > 100)) return null;
    return p;
  }

  /** Единицы карты → широта и долгота */
  mapToGeo(x: number, y: number): { lat: number; lon: number } | null {
    if (this.airfieldMode === 'VDNKH') return VDNKH_GEO.mapToLatLon(x, y);
    return this.isCustomMode ? customGeoOf(this.customElements)?.toLatLon(x, y) ?? null : mapToLatLon(x, y);
  }

  /** Проверка попадания точки в зону стоянки (по полигону ВДНХ или радиусу 10 м) */
  isInStandZone(standId: string, pt: { x: number; y: number } | { lat: number; lon: number }): boolean {
    let mapPt: { x: number; y: number } | null = null;
    if ('lat' in pt && 'lon' in pt) {
      mapPt = this.geoToMap(pt.lat, pt.lon);
    } else {
      mapPt = pt;
    }
    if (!mapPt) return false;

    if (this.airfieldMode === 'VDNKH') {
      const zone = VDNKH_SERVICE_ZONES.find(z => z.code === standId || z.label === standId || standId.includes(z.code));
      if (zone) {
        let inside = false;
        const poly = zone.mapPolygon;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
          const xi = poly[i].x, yi = poly[i].y;
          const xj = poly[j].x, yj = poly[j].y;
          const intersect = ((yi > mapPt.y) !== (yj > mapPt.y)) && (mapPt.x < ((xj - xi) * (mapPt.y - yi)) / (yj - yi) + xi);
          if (intersect) inside = !inside;
        }
        if (inside) return true;
      }
    }
    const stand = this.standById.get(standId) || this.getStands().find(s => s.id === standId);
    if (!stand) return false;
    const scaleX = this.airfieldMode === 'VDNKH' ? 22.0 : 40.0;
    const scaleY = this.airfieldMode === 'VDNKH' ? 15.4 : 28.0;
    const distM = Math.hypot((mapPt.x - stand.x) * scaleX, (mapPt.y - stand.y) * scaleY);
    return distM <= 10;
  }

  /** Инженер прибыл к стоянке по ручной отметке «Прибыл к борту» */
  private arrivedOnSite(taskId: string, workerId?: string) {
    const task = this.tasks.find(t => t.id === taskId);
    if (!task) return;
    const standObj = this.standById.get(task.standId) || this.activeStands.find(s => s.id === task.standId);
    this.workers = this.workers.map(w => {
      if (workerId && w.id !== workerId) return w;
      if (!workerId && !task.crew.some(m => m.workerId === w.id)) return w;
      return {
        ...w,
        status: 'WORKING_ON_SITE',
        ...(standObj ? { x: standObj.x, y: standObj.y } : {}),
        pathWaypoints: undefined,
        currentSegmentIndex: undefined
      };
    });
    const isAllArrived = task.crew.every(m => this.workers.find(w => w.id === m.workerId)?.status === 'WORKING_ON_SITE');
    if (isAllArrived && task.status === 'DISPATCHED') {
      const mccOn = this.regulation.mcc ?? true;
      let mcc = task.mcc;
      if (mccOn && !mcc) mcc = this.startInspection(task);
      this.tasks = this.tasks.map(t => t.id === taskId ? { ...t, status: 'WORKING', mcc } : t);
    }
    this.touch();
  }

  /** Работы закончены по сообщению извне (от инженера или системы ТОиР) */
  private finishWork(taskId: string) {
    const task = this.tasks.find(t => t.id === taskId);
    if (!task || (task.status !== 'WORKING' && task.status !== 'AWAITING_CLOSE')) return;

    if (this.regulation.requireCloseApproval !== false) {
      this.tasks = this.tasks.map(t => (t.id === taskId ? {
        ...t,
        status: 'AWAITING_CLOSE' as const,
        awaitingCloseAtSimSec: this.simClockSec,
        elapsedWorkSec: t.targetWorkSec || 40,
        ...(t.mcc && t.mcc.phase !== 'DECIDED' ? { mcc: { ...t.mcc, phase: 'DECIDED' as const, decision: 'RECTIFY' as const, decidedBy: 'engineer', decidedAtSimSec: this.simClockSec } } : {}),
        ...(t.mcc && t.partPlan && !t.partPlan.delivered ? { partPlan: { ...t.partPlan, delivered: true } } : {})
      } : t));
      this.toast(`Бригада доложила об окончании работ по вызову ${taskId}. Ожидается подтверждение закрытия диспетчером.`);
      this.touch();
    } else {
      this.approveCompletion(taskId, 'engineer');
    }
  }

  /** Диспетчер / начальник смены одобряет закрытие заявки и оформляет CRS */
  private approveCompletion(taskId: string, by = 'диспетчер', note?: string) {
    const doneTask = this.tasks.find(t => t.id === taskId);
    if (!doneTask) return;
    if (doneTask.status !== 'AWAITING_CLOSE' && doneTask.status !== 'WORKING') {
      const verdict = checkTaskTransition(doneTask.status, 'COMPLETED', true);
      if (!verdict.allowed) {
        this.emit({
          type: 'journal',
          kind: 'fsm_transition_blocked',
          simSec: this.simClockSec,
          data: { taskId: doneTask.id, from: doneTask.status, to: 'COMPLETED', reason: verdict.reason }
        });
      }
      return;
    }

    const doneTaskWithClosure = doneTask.mcc?.decision === 'DEFER' && !doneTask.closure
      ? { ...doneTask, closure: 'DEFERRED' as const }
      : doneTask;
    const completedAtSim = this.simClockSec;
    const workerIdx = new Map(this.workers.map(w => [w.id, w]));
    const freedWorkers: Worker[] = [];

    if (doneTaskWithClosure.closure) {
      // Отложен по MEL или дефект не подтвердился
    } else {
      this.parts.completeTask(taskId);
    }

    this.standCooldowns.set(doneTask.standId, completedAtSim);
    const durMin = doneTask.startedAtSimSec != null ? ((completedAtSim - doneTask.startedAtSimSec) / 60).toFixed(1) : null;
    this.toast(`Вызов ${doneTask.id} (${doneTask.standLabel}) закрыт (${by}). Оформлен CRS. Инженеры освобождены.`);

    this.roi = {
      completedCount: this.roi.completedCount + 1,
      systemEtaSumMinutes: this.roi.systemEtaSumMinutes + (doneTask.maxEtaMinutes || 0),
      intuitiveEtaSumMinutes: this.roi.intuitiveEtaSumMinutes + (doneTask.intuitiveEtaMinutes || doneTask.maxEtaMinutes || 0)
    };

    doneTask.crew.forEach(m => {
      const w = workerIdx.get(m.workerId);
      if (w && !freedWorkers.some(f => f.id === w.id)) freedWorkers.push(w);
    });

    const freed = new Map(freedWorkers.map(w => [w.id, this.sendToDuty(w)]));
    this.workers = this.workers.map(w => freed.get(w.id) || w);

    const completedTask: OtoTask = {
      ...doneTaskWithClosure,
      status: 'COMPLETED',
      completedAtSimSec: completedAtSim,
      completedAtMs: this.now(),
      closeApproval: { by, atSimSec: completedAtSim, ...(note ? { note } : {}) }
    };

    const nextTasks = this.tasks.map(t => (t.id === taskId ? completedTask : t));
    const recentCompleted = nextTasks.filter(t => t.status === 'COMPLETED');
    this.syncHistoricalTasks(recentCompleted);
    this.tasks = nextTasks.filter(t => t.status !== 'COMPLETED' || ((t as any).completedAtMs && this.now() - (t as any).completedAtMs < 5000));

    this.touch();
    this.drainQueue();
  }

  /** Диспетчер отклоняет закрытие и возвращает вызов на доработку */
  private rejectCompletion(taskId: string, reason: string, extraWorkSec = 60) {
    const task = this.tasks.find(t => t.id === taskId);
    if (!task || task.status !== 'AWAITING_CLOSE') return;

    this.tasks = this.tasks.map(t => (t.id === taskId ? {
      ...t,
      status: 'WORKING' as const,
      awaitingCloseAtSimSec: undefined,
      targetWorkSec: Math.max((t.elapsedWorkSec || 0) + extraWorkSec, (t.targetWorkSec || 40) + extraWorkSec),
      waitingReason: `На доработке: ${reason}`
    } : t));

    this.toast(`Закрытие вызова ${taskId} отклонено: ${reason}. Бригада продолжает устранение.`);
    this.touch();
  }

  /** Справочники для настройки внешней системы */
  referenceData() {
    return {
      faultSystems: FAULT_SYSTEMS.map(s => ({ id: s.id, name: s.name, ataChapters: s.chapters })),
      stores: activePartsStores().map(s => ({ id: s.id, label: s.label })),
      bases: this.activeFacilities.map(f => ({ id: f.id, code: f.code, name: f.name, type: f.type }))
    };
  }

  /** Уведомления бригаде создаются на такте; внешний ответ может прийти раньше него */
  flushNotifications() {
    this.enter();
    this.syncCrewNotifications();
  }

  /** Аномалии смены: то же, что видит начальник смены в кабинете */
  shiftAnomalies() {
    this.enter();
    const { anomalies, routeWatch } = buildShiftAnomalies({
      tasks: this.tasks, workers: this.workers, notifications: this.notifications,
      stands: this.getStands().map(s => ({ id: s.id, label: s.label, aircraftType: s.aircraftType ?? '' })),
      simClockSec: this.simClockSec, regulation: this.regulation, routeWatch: this.routeWatch, emergency: this.emergency
    });
    this.routeWatch = routeWatch;
    return anomalies;
  }

  /** Весь транспорт смены поимённо: машины автопарков и закреплённые за сотрудниками */
  vehicleRoster() {
    this.enter();
    return buildVehicleRoster(getVehiclePool(), this.workers);
  }

  /** Параметры регламента для внешней системы: что можно менять и в каких пределах */
  regulationParams() {
    return REGULATION_PARAMS.map(p => ({
      key: p.key, kind: p.kind, label: p.label,
      ...(p.kind === 'number' ? { min: p.min, max: p.max, step: p.step, unit: p.unit } : {}),
      ...(p.kind === 'choice' ? { options: p.options.map(o => ({ id: o.id, label: o.label })) } : {})
    }));
  }

  /** Поиск по каталогу смены, в том числе по бытовым словам */
  searchFaults(q: string, limit: number) {
    this.enter();
    return this.withCatalog(() => (q ? filterFaults(q) : faultsOf(this.faultCatalog))).slice(0, limit).map(f => ({
      id: f.id, name: f.name, ata: f.ata, category: f.category, specialization: f.specialization, priority: f.priority === 'AOG' ? 'URGENT' : f.priority,
      oftenAog: f.priority === 'AOG', requiredCrew: f.requiredCrew, requiredVehicle: f.requiredVehicle ?? null, workSec: f.workSec, part: f.part?.name ?? null, ...(f.mel ? { mel: f.mel } : {})
    }));
  }

  /**
   * Вызов для внешней системы: неисправность из каталога, своими словами или новая (глава ATA и категория).
   * Описание определяется, только если подсказка однозначна: иначе система переспрашивает, а не гадает с допуском.
   */
  buildExternalCall(i: { id: string; stand: Stand; faultId?: string; text?: string; ata?: string; category?: string; tailNumber?: string; aircraftType?: string; needPart?: boolean; partName?: string; createdAtSimSec?: number }): { task: OtoTask } | { error: string; suggestions?: { id: string; name: string; ata: string; category: string }[] } {
    this.enter();
    return this.withCatalog(() => this.draftExternalCall(i));
  }

  /** Поиск по каталогу читает общий модульный каталог: на сервере смен много, поэтому он подставляется на время вызова */
  private withCatalog<T>(fn: () => T): T {
    const prev = getFaultCatalog();
    setFaultCatalog(this.faultCatalog);
    try { return fn(); } finally { setFaultCatalog(prev); }
  }

  private draftExternalCall(i: Parameters<ShiftEngine['buildExternalCall']>[0]): ReturnType<ShiftEngine['buildExternalCall']> {
    const base = { id: i.id, stand: i.stand, aircraftType: i.aircraftType, tailNumber: i.tailNumber, needPart: i.needPart ?? null, partName: i.partName, catalog: this.faultCatalog, regulation: this.regulation };
    const finish = (t: OtoTask | null) => (t ? { task: { ...t, createdAtSimSec: i.createdAtSimSec ?? this.simClockSec } } : { error: 'fault_unresolved' });
    if (i.faultId) {
      if (!getFaultById(i.faultId, this.faultCatalog)) return { error: 'unknown_fault' };
      return finish(buildCallTask({ ...base, faultId: i.faultId }));
    }
    if (!i.text) return { error: 'fault_required' };
    const [exact] = filterFaults(i.text);
    if (exact && exact.name.toLowerCase() === i.text.toLowerCase()) return finish(buildCallTask({ ...base, faultId: exact.id }));
    if (i.ata && /^\d{2}$/.test(i.ata) && (i.category === 'A' || i.category === 'B1' || i.category === 'B2')) {
      return finish(buildCallTask({ ...base, freeText: { name: i.text, ata: i.ata, categoryCode: i.category } }));
    }
    const suggestions = suggestFaults(i.text, 5).map(f => ({ id: f.id, name: f.name, ata: f.ata, category: f.category }));
    return { error: 'fault_unresolved', suggestions };
  }

  /** Склады, шаттлы и детали: вся номенклатура каталога с остатками; q — отбор по названию */
  partsOverview(q: string) {
    const stock = this.partsStock;
    const match = (n: string) => !q || n.toLowerCase().includes(q.toLowerCase());
    const names = new Set<string>();
    if (!this.isCustomMode) {
      for (const f of faultsOf(this.faultCatalog)) if (f.part?.name && match(f.part.name)) names.add(f.part.name);
      for (const s of Object.values(stock.overrides)) for (const n of Object.keys(s)) if (match(n)) names.add(n);
      for (const t of this.tasks) if (t.part && match(t.part.name)) names.add(t.part.name);
      // Комплекты оснастки — тоже позиции склада
      for (const f of faultsOf(this.faultCatalog)) if (f.tool?.name && match(f.tool.name)) names.add(f.tool.name);
    }
    return {
      stores: activePartsStores().map(s => ({ id: s.id, label: s.label })),
      stock: [...names].sort().map(name => ({
        partName: name,
        qty: Object.fromEntries(activePartsStores().map(s => [s.id, stockQty(stock, s.id, name)])),
        // Пополнение в пути на склад: заказано, когда остаток упал ниже нормы
        incoming: Object.fromEntries(activePartsStores().map(s => [s.id, incomingQty(stock, s.id, name)]))
      })),
      shuttles: this.couriers.map(c => ({ id: c.id, label: c.label, x: c.x, y: c.y, status: c.status, phase: courierPhase(c), homeStoreId: c.storeId, callId: c.taskId ?? null, cargo: c.cargo ?? null })),
      waiting: this.tasks.filter(t => t.partPlan && !t.partPlan.delivered).map(t => ({ callId: t.id, externalRef: t.externalRef ?? null, standLabel: t.standLabel, partName: t.partPlan!.partName, mode: t.partPlan!.mode, etaMin: t.partPlan!.partEtaMin }))
    };
  }

  /** Все свободные с допуском на этот борт по времени прибытия; у бригады из нескольких человек состав подбирает ядро */
  private candidatesFor(task: OtoTask): DispatchCandidate[] | undefined {
    const slots = task.requiredCrew?.reduce((n, r) => n + r.count, 0) ?? 1;
    const stand = this.standById.get(task.standId);
    if (slots !== 1 || !stand) return undefined;
    const out: DispatchCandidate[] = [];
    for (const w of this.dispatchableWorkers()) {
      if (w.status !== 'FREE_STATIONARY' && w.status !== 'FREE_PATROLLING' && w.status !== 'RETURNING_TO_BASE') continue;
      if (!canServe(w, task.categoryCode, task.aircraftType || stand.aircraftType)) continue;
      const m = this.calculateEta(w, stand, undefined, undefined, task.requiredVehicle);
      if (!Number.isFinite(m.etaMinutes) || m.waypoints.length === 0) continue;
      out.push({ workerId: w.id, workerName: w.name, categoryCode: w.categoryCode, etaMinutes: m.etaMinutes, vehicleLabel: m.vehicleLabel });
    }
    return out.sort((a, b) => a.etaMinutes - b.etaMinutes);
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
    return structuredClone({
      v: 1,
      svoScheme: SVO_SCHEME,
      state: this.getState(),
      customElements: this.customElements,
      customConnections: this.customConnections,
      lastSeenTasks: this.lastSeenTasks,
      lastStressSpawnSimSec: this.scenarios.lastStressSpawnSimSec,
      standCooldowns: [...this.standCooldowns],
      deficitActive: this.scenarios.deficitActive,
      scenarioWeather: this.scenarios.scenarioWeather,
      scheduled: this.scenarios.scheduled,
      airports: this.airports,
      weatherSpeeds: getWeatherSpeeds(),
      vehiclePool: snapshotVehiclePool(),
      scenarioSilent: [...this.scenarios.scenarioSilent],
      demo: this.scenarios.demo,
      roster: this.roster
    } satisfies EngineSnapshot);
  }

  /** Восстановление смены из снимка (после перезапуска сервера) */
  static restore(snap: EngineSnapshot, opts: Pick<EngineOptions, 'now' | 'rand'> = {}): ShiftEngine {
    const s = snap.state;
    // Смена на прежней модели Шереметьево: стоянки и люди на другой карте, начинается новая.
    // Своя схема от модели не зависит, но запомненная при ней смена Шереметьево — зависит.
    if (snap.svoScheme !== SVO_SCHEME) {
      if (s.airfieldMode === 'SVO') return new ShiftEngine({ shiftCounts: s.shiftCounts, simSpeed: s.simSpeed, ...opts });
      if (snap.airports) { const { SVO: _stale, ...rest } = snap.airports; snap = { ...snap, airports: rest }; }
      if (snap.modeSnapshots) snap = { ...snap, modeSnapshots: { CUSTOM: snap.modeSnapshots.CUSTOM } };
    }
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
    e.closures = s.closures ?? [];
    e.closureSeq = e.closures.length;
    e.syncClosures();
    e.emergency = s.emergency ?? null;
    e.emergencyLog = s.emergencyLog ?? [];
    e.emergencySeq = e.emergencyLog.length + (e.emergency ? 1 : 0);
    e.deferredDefects = s.deferredDefects ?? [];
    e.deferredSeq = e.deferredDefects.reduce((m, d) => Math.max(m, Number(d.id.replace(/\D/g, '')) || 0), 0);
    const legacyNight = (s.weatherMode as string) === 'NIGHT';
    e.weatherMode = legacyNight ? 'CLEAR' : s.weatherMode;
    e.shiftStartHour = legacyNight ? shiftStartFor(23, s.simClockSec) : (s.shiftStartHour ?? DEFAULT_SHIFT_START_HOUR);
    e.dayPart = dayPartAt(e.shiftStartHour, s.simClockSec);
    e.workers = s.workers;
    if (s.airfieldMode === 'VDNKH') {
      const isStaleVdnkh = s.workers?.some(w => Math.hypot(w.x - 56.1, w.y - 40.2) < 2 || Math.hypot(w.x - 66.5, w.y - 66.5) < 2);
      if (isStaleVdnkh) {
        e.workers = e.spawnShift();
        e.tasks = [];
      }
    }
    e.requests = s.requests ?? [];
    // Новое поле каталога; старый снимок хранил только добавленные типы
    e.faultCatalog = s.faultCatalog
      ? normalizeFaultCatalog(s.faultCatalog)
      : normalizeFaultCatalog({ custom: (s.customFaults ?? []).map(c => ({ ...c, requiredCrew: [{ categoryCode: c.category, count: 1 }], priority: 'URGENT', specialization: 'авиатехник', workSec: 600, part: null, action: 'Проверка по замечанию, неисправность устранена.' })) });
    // старые снимки могли разрастись: при подъёме смены они ужимаются
    let hasRequeuedOrphan = false;
    e.tasks = trimCompleted(s.tasks).map(t => {
      if (t.status === 'DISPATCHED' && !e.workers.some(w => w.currentTaskId === t.id)) {
        hasRequeuedOrphan = true;
        return { ...t, status: 'QUEUED' as const, crew: [], arrivedCount: 0, waitingReason: undefined };
      }
      return t;
    });
    e.archivedTasks = compactHistory(s.archivedTasks);
    e.allHistoricalTasks = compactHistory(s.allHistoricalTasks);
    e.notifications = s.notifications;
    e.stats = s.dispatchStats;
    e.roi = s.roiMetrics;
    e.scenarioName = s.activeScenarioName;
    e.scenarios.stressActive = s.isStressTestActive;
    e.manualAck = new Set(s.manualAckWorkerIds);
    e.lastSeenTasks = trimCompleted(snap.lastSeenTasks);
    e.scenarios.lastStressSpawnSimSec = snap.lastStressSpawnSimSec;
    e.standCooldowns = new Map(snap.standCooldowns);
    e.scenarios.deficitActive = snap.deficitActive;
    e.scenarios.scenarioWeather = snap.scenarioWeather;
    e.scenarios.scheduled = snap.scheduled;
    e.airports = snap.airports ?? Object.fromEntries([
      ...(snap.modeSnapshots?.SVO ? [['SVO', snap.modeSnapshots.SVO]] : []),
      ...(snap.modeSnapshots?.CUSTOM ? [[airportKeyOf('CUSTOM', snap.customElements, snap.customConnections), snap.modeSnapshots.CUSTOM]] : [])
    ]);
    for (const a of Object.values(e.airports)) {
      a.tasks = trimCompleted(a.tasks);
      a.archivedTasks = compactHistory(a.archivedTasks);
      a.allHistoricalTasks = compactHistory(a.allHistoricalTasks);
    }
    e.couriers = s.couriers ?? e.couriers;
    e.partsStock = s.partsStock ?? e.partsStock;
    e.shiftOperators = s.shiftOperators ?? {};
    e.scenarios.scenarioSilent = new Set(snap.scenarioSilent ?? []);
    e.scenarios.demo = snap.demo ?? null;
    e.roster = snap.roster ?? { added: [], removed: [] };
    // Фантомы снова встраиваются в расчёт пути (на Шереметьево), но только те, по которым есть открытый вызов
    const openPhantomStands = new Set(e.tasks.filter(t => t.status !== 'COMPLETED').map(t => t.standId));
    e.phantoms = (s.phantoms ?? []).filter(p => openPhantomStands.has(p.id));
    for (const p of e.phantoms) {
      if (e.airfieldMode !== 'CUSTOM' && p.offStand) registerPhantom(p.id, p.x, p.y, p.offStand.zone);
      e.standById.set(p.id, p);
    }
    // Снимки до регламента у ядра: действуют значения по умолчанию сервера
    if (s.regulation) { e.regulation = normalizeRegulation(s.regulation); activateRegulation(e.regulation); }
    restoreWeatherSpeeds(snap.weatherSpeeds);
    if (legacyNight) e.applyEnvironment();
    restoreVehiclePool(snap.vehiclePool);
    if (hasRequeuedOrphan) e.drainQueue();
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

  private get isCustomMode() { return this.airfieldMode === 'CUSTOM' || this.airfieldMode === 'VDNKH'; }

  private recomputeAirfield() {
    if (this.airfieldMode === 'VDNKH') {
      this.activeStands = VDNKH_STANDS;
      this.activeFacilities = VDNKH_FACILITIES;
    } else if (this.isCustomMode && this.customElements.length > 0) {
      const cStands = extractCustomStands(this.customElements);
      this.activeStands = cStands.length > 0 ? cStands : VDNKH_STANDS;
      this.activeFacilities = extractCustomFacilities(this.customElements);
    } else {
      this.activeStands = SVO_STANDS;
      this.activeFacilities = REAL_SVO_FACILITIES;
    }
    this.standById = new Map([...this.activeStands, ...this.phantoms].map(s => [s.id, s]));
  }

  // ===========================================================================
  // Борт вне стоянки: фантомные стоянки
  // ===========================================================================

  /**
   * Фантом в точке поля: что за место (полоса, рулёжка, перрон), подпись и направление.
   * На Шереметьево точка встраивается в расчёт пути (dijkstra.registerPhantom); свой
   * полигон считает путь по координатам, ему регистрация не нужна.
   */
  private placePhantom(id: string, x: number, y: number, aircraftType: string) {
    const place = this.isCustomMode ? customPlace() : classifySvoPoint(x, y);
    const stand: Stand = {
      id, label: place.label, x, y, aircraftType,
      complex: y < SVO_RUNWAY_MID_Y ? 'NORTH' : 'SOUTH',
      offStand: place
    };
    this.phantoms = [...this.phantoms.filter(p => p.id !== id), stand];
    if (!this.isCustomMode) registerPhantom(id, x, y, place.zone);
    this.standById.set(id, stand);
    this.touch();
  }

  /** Убрать фантом: только если на нём нет открытого вызова */
  private removePhantom(id: string) {
    if (this.tasks.some(t => t.standId === id && t.status !== 'COMPLETED')) return;
    this.phantoms = this.phantoms.filter(p => p.id !== id);
    unregisterPhantom(id);
    this.standById.delete(id);
    this.touch();
  }

  /** Вызов на фантоме закрыт (завершён или отменён) — фантом исчезает вместе с ним */
  private prunePhantoms() {
    if (this.phantoms.length === 0) return;
    const open = new Set(this.tasks.filter(t => t.status !== 'COMPLETED').map(t => t.standId));
    const done = new Set([...this.archivedTasks, ...this.allHistoricalTasks].map(t => t.standId));
    for (const p of this.phantoms) if (!open.has(p.id) && done.has(p.id)) this.removePhantom(p.id);
  }

  /** Сменился аэродром: фантомы прежнего к новому не относятся */
  private clearPhantoms() {
    for (const p of this.phantoms) unregisterPhantom(p.id);
    this.phantoms = [];
  }

  private spawnShift(counts: ShiftCounts = this.shiftCounts): Worker[] {
    return applyRoster(spawnAirfieldShift({
      withRatings: true,
      b1Count: counts.b1,
      b2Count: counts.b2,
      catACount: counts.catA,
      vehiclesCount: counts.vehicles,
      customElements: this.customElements,
      customConnections: this.customConnections,
      customFacilities: this.activeFacilities,
      customStands: this.activeStands,
      isCustomMode: this.isCustomMode,
      crewSeed: this.airportKey
    }), this.roster, this.activeFacilities);
  }

  /** Шаттлы ЗИП есть только на Шереметьево: склады своего полигона не размечены */
  private spawnCouriersForAirfield(): Courier[] {
    this.activateAirfieldModules();
    if (!this.isCustomMode) return spawnCouriers(this.shiftCounts.couriers ?? DEFAULT_COURIERS);
    // На своей схеме шаттлов столько, сколько задано у складов в конструкторе
    const slots = this.customElements.filter(e => e.kind === 'STORE')
      .flatMap(e => Array.from({ length: Math.max(0, e.shuttles ?? 1) }, () => ({ id: e.id, label: e.label })));
    return spawnCouriers(slots.length, slots);
  }


  private calculateEta = (w: Worker, s: Stand, elements?: AirportElement[], connections?: AirportConnection[], reqVeh?: VehicleKind, forceWalk = false): TaskCrewMember => {
    const worker = forceWalk ? { ...w, vehicle: 'WALK' as const } : (this.regulation.forceVehicle ? { ...w, vehicle: 'APRON_VEHICLE' as const } : w);
    return this.isCustomMode
      ? calculateModularWorkerEta(worker, s, this.customElements, this.customConnections, reqVeh, forceWalk)
      : calculateWorkerToStandEta(worker, s, undefined, undefined, reqVeh, forceWalk);
  };

  /** «Интуитивный» диспетчер одинаков для обоих режимов: выбор по прямой, ETA — по дорогам */
  private findNaiveNearest = (cat: CategoryCode, s: Stand, wrks: Worker[], busy?: Set<string>) =>
    findNaiveNearestWorkerOfCategory(cat, s, wrks, busy, this.calculateEta);

  /** Сотрудники, доступные ядру назначения (без отказавшихся от вызова) */
  private dispatchableWorkers() {
    // ЧС: кто из зоны, тот в укрытии до отбоя
    const sheltering = this.emergency ? new Set(this.emergency.roll.map(r => r.workerId)) : null;
    return this.workers.filter(w => !w.offShift && !(w.unavailableUntilSimSec && w.unavailableUntilSimSec > this.simClockSec) && !sheltering?.has(w.id));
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
    // Скорости регламента — для ясного дня; погода и ночь меняют их в той же пропорции
    const walk = this.regulation.walkKmH / WEATHER_PROFILES.CLEAR.pedestrianKmH;
    const drive = this.regulation.vehicleKmH / WEATHER_PROFILES.CLEAR.vehicleKmH;
    restoreWeatherSpeeds({
      pedestrianKmH: adjustSpeed(w.pedestrianKmH, d.pedestrianFactor * walk),
      vehicleKmH: adjustSpeed(w.vehicleKmH, d.vehicleFactor * drive),
      tunnelVehicleKmH: adjustSpeed(w.tunnelVehicleKmH, d.tunnelFactor * drive)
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
    // Часы смены с нуля, ограничения остаются: их сроки сдвигаются вместе с часами
    const shift = this.simClockSec;
    if (shift > 0 && this.closures.length > 0) {
      this.closures = this.closures.map(c => ({
        ...c,
        fromSimSec: c.fromSimSec - shift,
        ...(c.untilSimSec !== undefined ? { untilSimSec: c.untilSimSec - shift } : {})
      }));
    }
    if (shift > 0 && this.emergencyLog.length > 0) {
      this.emergencyLog = this.emergencyLog.map(e => ({
        ...e, declaredSimSec: e.declaredSimSec - shift,
        ...(e.allShelteredSimSec != null ? { allShelteredSimSec: e.allShelteredSimSec - shift } : {}),
        ...(e.clearedSimSec != null ? { clearedSimSec: e.clearedSimSec - shift } : {})
      }));
    }
    // Отложенные дефекты остаются на бортах: сдвигается только отметка по часам смены
    if (shift > 0 && this.deferredDefects.length > 0) {
      this.deferredDefects = this.deferredDefects.map(d => ({ ...d, openedAtSimSec: d.openedAtSimSec - shift }));
    }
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

  /**
   * Смена аэродрома или схемы. У каждого аэропорта своя смена (engine/airports.ts):
   * покидаемый запоминается целиком, на знакомый возвращается его смена, на новом
   * выходит новая — со своими людьми. Перекрытие дороги аэропорт не меняет: та же
   * смена, маршруты новых вызовов строятся в объезд.
   */
  private setAirfield(mode: AirfieldMode, elements: AirportElement[], connections: AirportConnection[]) {
    if (mode === 'VDNKH') {
      if (!elements || elements.length === 0) elements = VDNKH_ELEMENTS;
      if (!connections || connections.length === 0) connections = VDNKH_CONNECTIONS;
    }
    const modeChanged = mode !== this.airfieldMode;
    const layoutChanged = !sameLayout(elements, this.customElements) || !sameLayout(connections, this.customConnections);
    if (!modeChanged && !layoutChanged) return;

    this.customElements = elements;
    this.customConnections = connections;
    configureCustomAirport(elements, connections);
    const key = airportKeyOf(mode, elements, connections);
    // Закрытия относятся к своему аэропорту; правка схемы того же аэропорта их сохраняет
    if (key !== this.airportKey) { this.closures = []; this.emergency = null; }
    this.closureConnectionIds.clear();
    this.activateAirfieldModules(mode);
    this.syncClosures(mode);

    if (key === this.airportKey) {
      this.airfieldMode = mode;
      this.recomputeAirfield();
      this.touch();
      return;
    }

    // Фантомы (борт вне стоянки) относятся к покидаемому аэродрому
    this.clearPhantoms();
    // 1. Смена покидаемого аэропорта — целиком
    this.airports = rememberAirport(this.airports, this.airportKey, {
      workers: [...this.workers],
      tasks: [...this.tasks],
      archivedTasks: [...this.archivedTasks],
      allHistoricalTasks: [...this.allHistoricalTasks],
      stats: [...this.stats],
      roiMetrics: { ...this.roi },
      simClockSec: this.simClockSec,
      scenarioName: this.scenarioName,
      roster: this.roster,
      shiftCounts: this.shiftCounts
    });
    this.airfieldMode = mode;
    this.airportKey = key;
    this.recomputeAirfield();

    // 2. Смена этого аэропорта: знакомого — прежняя, нового — новая со своими людьми
    const saved = this.airports[key];
    const where = mode === 'VDNKH' ? 'ВДНХ (Аэропорт)' : mode === 'CUSTOM' ? 'Свой аэропорт' : 'Шереметьево';
    if (saved) {
      this.workers = saved.workers;
      this.tasks = saved.tasks;
      this.archivedTasks = compactHistory(saved.archivedTasks);
      this.allHistoricalTasks = compactHistory(saved.allHistoricalTasks);
      this.stats = saved.stats;
      this.roi = saved.roiMetrics;
      this.simClockSec = saved.simClockSec;
      this.scenarioName = saved.scenarioName;
      this.roster = saved.roster ?? { added: [], removed: [] };
      if (saved.shiftCounts) this.shiftCounts = saved.shiftCounts;
      this.toast(`${where}: смена этого аэропорта на месте — ${this.workers.length} чел., вызовов в работе ${this.tasks.length}.`);
    } else {
      this.roster = { added: [], removed: [] };
      if (mode === 'VDNKH') {
        this.shiftCounts = { b1: 4, b2: 1, catA: 2, vehicles: 3 };
      }
      this.workers = this.spawnShift();
      this.tasks = [];
      this.archivedTasks = [];
      this.allHistoricalTasks = [];
      this.stats = [];
      this.roi = { ...ZERO_ROI };
      this.restartClock();
      this.scenarioName = 'Оперативный план';
      this.toast(`${where}: своя смена — ${this.workers.length} чел., расставлены по базам.`);
    }
    this.couriers = this.spawnCouriersForAirfield();
    // Журнал уведомлений относится к прежней карте
    this.notifications = [];
    this.lastSeenTasks = this.tasks;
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
    // От того ребра, где сотрудник стоит, а не от ближайшего узла: иначе путь начинался по прямой через перрон.
    // Машина из пула едет на свой автопарк; своя машина — домой, а если она ждёт у портала МТК,
    // то пешком до портала, поездом и дальше за рулём; пеший — пешком (тоннель МТК поездом)
    const here = { x: w.x, y: w.y };
    if (parking) {
      const back = svoWaypointsFrom(here, parking.id, 'VEHICLE');
      return back.length >= 2 ? back : svoWaypointsFrom(here, parking.id, 'WALK');
    }
    if (w.vehicle === 'APRON_VEHICLE') return svoDriverHomeWaypoints(here, homeId);
    return svoWaypointsFrom(here, homeId, 'WALK');
  }


  // ===========================================================================
  // Чрезвычайная ситуация: укрытия, перекличка, пауза вызовов, отбой
  // ===========================================================================

  /** Граница северного и южного комплексов; на своём полигоне север и юг не делятся */
  private emergencyZoneOf(zone: EmergencyZone): EmergencyZone {
    return this.isCustomMode && (zone.kind === 'NORTH' || zone.kind === 'SOUTH') ? { kind: 'ALL' } : zone;
  }

  private inEmergency(p: { x: number; y: number }): boolean {
    return !!this.emergency && inEmergencyZone(this.emergency.zone, p, SVO_RUNWAY_MID_Y);
  }

  private standInEmergency(standId: string): boolean {
    const stand = this.standById.get(standId);
    return !!stand && this.inEmergency(stand);
  }

  private emergencyWaitReason(): string {
    return `ЧС: ${this.emergency?.label ?? 'чрезвычайная ситуация'}. Вызов на паузе до отбоя, норматив не идёт.`;
  }

  /** Ближайшее по дороге укрытие: путь и само укрытие. Машина из пула — на свой автопарк, он тоже укрытие */
  private shelterRoute(w: Worker, shelters: Facility[]): { path: { x: number; y: number }[]; shelter: Facility } {
    if (w.borrowedVehicleFrom) {
      const path = this.buildReturnWaypoints(w, w.baseId);
      const park = this.activeFacilities.find(f => f.id === w.borrowedVehicleFrom);
      const end = path[path.length - 1] ?? w;
      const shelter = park ?? shelters.reduce((a, f) => (metersBetween(f, end) < metersBetween(a, end) ? f : a));
      return { path, shelter };
    }
    // По прямой — три ближайших, из них самый короткий путь по дорогам
    const near = [...shelters].sort((a, b) => metersBetween(a, w) - metersBetween(b, w)).slice(0, 3);
    let best: { path: { x: number; y: number }[]; shelter: Facility; m: number } | null = null;
    for (const f of near) {
      const path = this.buildReturnWaypoints({ ...w, borrowedVehicleFrom: undefined }, f.id);
      if (path.length < 2 && metersBetween(f, w) > 30) continue;
      const m = path.length >= 2 ? pathMeters(path) : 0;
      if (!best || m < best.m) best = { path, shelter: f, m };
    }
    return best ?? { path: [], shelter: near[0] ?? shelters[0] };
  }

  /** Вызов в зоне ЧС на паузу: бригада снимается, сделанная часть работ сохраняется */
  private holdTaskForEmergency(task: OtoTask, why: string) {
    const crewIds = new Set(task.crew.map(m => m.workerId));
    const label = this.emergency?.label ?? 'ЧС';
    this.tasks = this.tasks.map(t => (t.id === task.id
      ? { ...t, status: 'QUEUED' as const, crew: [], arrivedCount: 0, elapsedTransitSec: 0, reservedWorkerId: undefined, partPlan: undefined, emergencyHold: true, waitingReason: why }
      : t));
    this.notifications = this.notifications.map(n => (n.taskId === task.id && crewIds.has(n.workerId) && (n.status === 'SENT' || n.status === 'ACCEPTED')
      ? { ...n, status: 'CANCELLED' as const, respondedAtSimSec: n.respondedAtSimSec ?? this.simClockSec, closeReason: `ЧС: ${label}` }
      : n));
    this.parts.releaseCourierOf(task.id);
    return crewIds;
  }

  private declareEmergency(kind: EmergencyKind, zoneIn: EmergencyZone, reason?: string) {
    if (this.emergency) return;
    const preset = EMERGENCY_PRESETS[kind];
    if (!preset) return;
    const zone = this.emergencyZoneOf(zoneIn);
    const now = this.simClockSec;
    this.emergency = { id: `ЧС-${++this.emergencySeq}`, kind, label: preset.label, zone, ...(reason?.trim() ? { reason: reason.trim().slice(0, 200) } : {}), declaredSimSec: now, roll: [] };
    const why = this.emergencyWaitReason();

    // Вызовы: в зоне или с бригадой в зоне — на паузу
    const freed = new Set<string>();
    const byId = new Map(this.workers.map(w => [w.id, w]));
    let held = 0;
    for (const t of [...this.tasks]) {
      if (t.status === 'COMPLETED') continue;
      if (t.status === 'QUEUED') {
        if (this.standInEmergency(t.standId)) { this.tasks = this.tasks.map(x => (x.id === t.id ? { ...x, emergencyHold: true, waitingReason: why } : x)); held++; }
        continue;
      }
      const crewInZone = t.crew.some(m => { const w = byId.get(m.workerId); return !!w && this.inEmergency(w); });
      if (!this.standInEmergency(t.standId) && !crewInZone) continue;
      this.holdTaskForEmergency(t, why).forEach(id => freed.add(id));
      held++;
    }

    // Люди: из зоны — в укрытие; снятые с вызова вне зоны — на базу
    const shelters = sheltersFor(zone, this.activeFacilities, SVO_RUNWAY_MID_Y);
    const roll: EmergencyRollEntry[] = [];
    this.workers = this.workers.map(w => {
      const wasOnTask = freed.has(w.id);
      const base = wasOnTask ? { ...w, currentTaskId: undefined, awaitingAck: false, boardingSecRemaining: undefined } : w;
      if (w.offShift || !this.inEmergency(w)) {
        if (!wasOnTask) return w;
        return { ...base, status: 'FREE_STATIONARY', pathWaypoints: undefined, pathSpeedPctPerSimSec: undefined, currentSegmentIndex: undefined };
      }
      // Занятые работой вне паузы (такого нет: все вызовы в зоне на паузе) и свободные — все в укрытие
      const { path, shelter } = this.shelterRoute(base, shelters);
      const phone = this.manualAck.has(w.id) || !!w.externalAck;
      const arrived = path.length < 2;
      roll.push({
        workerId: w.id, workerName: w.name, shelterId: shelter.id, shelterLabel: shelter.code || shelter.name,
        state: arrived && !phone ? 'SHELTERED' : 'EN_ROUTE', phone, fromX: w.x, fromY: w.y,
        ...(arrived && !phone ? { shelteredSimSec: now } : {})
      });
      return {
        ...base,
        status: arrived ? 'FREE_STATIONARY' : 'RETURNING_TO_BASE',
        emergencyShelter: shelter.code || shelter.name,
        homingToBase: undefined,
        pathWaypoints: arrived ? undefined : path,
        pathSpeedPctPerSimSec: undefined,
        currentSegmentIndex: 0
      };
    });
    this.emergency = { ...this.emergency, roll, heldTasks: held };
    this.toast(`ЧС: ${preset.label} (${zoneLabel(zone)})${reason?.trim() ? `, ${reason.trim()}` : ''}. ${preset.action}. В укрытие: ${roll.length} чел., вызовов на паузе: ${held}.`, 9000);
    this.updateEmergencyRoll();
    this.drainQueue();
    this.touch();
  }

  /** Перекличка: дошёл до укрытия — в укрытии; у кого телефон — только по его отметке или по GPS */
  private updateEmergencyRoll() {
    const e = this.emergency;
    if (!e) return;
    const byId = new Map(this.workers.map(w => [w.id, w]));
    let changed = false;
    const roll = e.roll.map(r => {
      const w = byId.get(r.workerId);
      if (!w) return r;
      if (r.state === 'SHELTERED') {
        // Телефон с живым GPS ушёл от укрытия: в перекличке снова «в пути», диспетчер это видит
        const f = w.gps?.live ? this.activeFacilities.find(x => x.id === r.shelterId) : undefined;
        if (!f || metersBetween(w, f) <= 300) return r;
        changed = true;
        this.toast(`${w.name} покинул укрытие ${r.shelterLabel}.`, 6000);
        return { ...r, state: 'EN_ROUTE' as const, shelteredSimSec: undefined };
      }
      const arrived = w.status !== 'RETURNING_TO_BASE' && !w.pathWaypoints;
      if (!arrived || (r.phone && !w.gps?.live)) return r;
      // По GPS — только рядом с укрытием, а не там, где он остановился
      const shelter = w.gps?.live ? this.activeFacilities.find(x => x.id === r.shelterId) : undefined;
      if (shelter && metersBetween(w, shelter) > 300) return r;
      changed = true;
      return { ...r, state: 'SHELTERED' as const, shelteredSimSec: this.simClockSec };
    });
    if (!changed && (e.allShelteredSimSec != null || roll.some(r => r.state !== 'SHELTERED'))) return;
    const all = roll.length > 0 && roll.every(r => r.state === 'SHELTERED');
    this.emergency = { ...e, roll, ...(all && e.allShelteredSimSec == null ? { allShelteredSimSec: this.simClockSec } : {}) };
    if (all && e.allShelteredSimSec == null) {
      const min = (this.simClockSec - e.declaredSimSec) / 60;
      this.toast(`Перекличка: все ${roll.length} в укрытии за ${min.toFixed(1)} мин.`, 8000);
    }
    this.touch();
  }

  /** Ответ с телефона: тревогу получил; «Я в укрытии» — отметка в перекличке */
  private emergencyAck(workerId: string, sheltered: boolean) {
    const e = this.emergency;
    const entry = e?.roll.find(r => r.workerId === workerId);
    if (!e || !entry) return;
    const now = this.simClockSec;
    this.emergency = {
      ...e,
      roll: e.roll.map(r => (r.workerId !== workerId ? r : {
        ...r,
        ackSimSec: r.ackSimSec ?? now,
        ...(sheltered && r.state !== 'SHELTERED' ? { state: 'SHELTERED' as const, shelteredSimSec: now } : {})
      }))
    };
    if (sheltered) {
      // Сказал, что в укрытии: без живого GPS он там, где укрытие, а не на середине пути
      this.workers = this.workers.map(w => {
        if (w.id !== workerId || w.gps?.live || w.status !== 'RETURNING_TO_BASE') return w;
        const end = w.pathWaypoints?.[w.pathWaypoints.length - 1] ?? w;
        return { ...w, x: end.x, y: end.y, status: 'FREE_STATIONARY', pathWaypoints: undefined, currentSegmentIndex: undefined };
      });
    }
    // Отметка последнего — «все в укрытии»
    const before = this.emergency.allShelteredSimSec;
    if (this.emergency.roll.every(r => r.state === 'SHELTERED') && before == null) {
      this.emergency = { ...this.emergency, allShelteredSimSec: now };
      this.toast(`Перекличка: все ${this.emergency.roll.length} в укрытии за ${((now - e.declaredSimSec) / 60).toFixed(1)} мин.`, 8000);
    }
    this.touch();
  }

  /** Отбой: вызовы с паузы снова в подборе (норматив без времени ЧС), люди из укрытий — на базы */
  private clearEmergency() {
    const e = this.emergency;
    if (!e) return;
    const now = this.simClockSec;
    let resumed = 0;
    this.tasks = this.tasks.map(t => {
      if (!t.emergencyHold) return t;
      resumed++;
      const pause = Math.max(0, now - Math.max(t.createdAtSimSec ?? e.declaredSimSec, e.declaredSimSec));
      return {
        ...t,
        emergencyHold: undefined,
        waitingReason: undefined,
        emergencyPauseSec: (t.emergencyPauseSec ?? 0) + pause,
        emergencyPauses: [...(t.emergencyPauses ?? []), { fromSimSec: now - pause, toSimSec: now, label: e.label }],
        ...(t.createdAtSimSec != null ? { createdAtSimSec: t.createdAtSimSec + pause, reportedAtSimSec: t.reportedAtSimSec ?? t.createdAtSimSec } : {})
      };
    });
    const inRoll = new Set(e.roll.map(r => r.workerId));
    this.workers = this.workers.map(w0 => {
      if (!inRoll.has(w0.id)) return w0;
      const w = { ...w0, emergencyShelter: undefined };
      if (w.currentTaskId) return w;
      const home = this.buildReturnWaypoints(w, w.dutyStandId || w.baseId);
      // Как перетащенный диспетчером: идёт на базу и всё это время свободен для вызова
      return home.length >= 2
        ? { ...w, status: 'FREE_PATROLLING', homingToBase: true, pathWaypoints: startFromHere(w.x, w.y, home), pathSpeedPctPerSimSec: undefined, currentSegmentIndex: 0 }
        : { ...w, status: w.isPatrolPreference ? 'FREE_PATROLLING' : 'FREE_STATIONARY', pathWaypoints: undefined, currentSegmentIndex: undefined };
    });
    const sum = rollSummary(e);
    const done: Emergency = { ...e, clearedSimSec: now, heldTasks: Math.max(e.heldTasks ?? 0, resumed) };
    this.emergencyLog = [...this.emergencyLog, done].slice(-20);
    this.emergency = null;
    const min = ((now - e.declaredSimSec) / 60).toFixed(0);
    const shelterMin = e.allShelteredSimSec != null ? `, все в укрытии за ${((e.allShelteredSimSec - e.declaredSimSec) / 60).toFixed(1)} мин` : `, в укрытии ${sum.sheltered} из ${sum.total}`;
    this.toast(`Отбой ЧС «${e.label}» через ${min} мин${shelterMin}. Вызовов снова в подборе: ${resumed}, AOG — первыми.`, 9000);
    this.drainQueue();
    this.touch();
  }

  // ===========================================================================
  // Временные закрытия участков и стоянок
  // ===========================================================================

  /** Окружение аэродрома в общих модулях: чьи склады и чьи дороги действуют сейчас */
  private activateAirfieldModules(mode: AirfieldMode = this.airfieldMode) {
    const isCustom = mode === 'CUSTOM' || mode === 'VDNKH';
    setCustomRouting(isCustom);
    if (isCustom) {
      configureCustomAirport(this.customElements, this.customConnections);
    }
    setActivePartsStores(isCustom ? storesOfLayout(this.customElements) : SVO_PARTS_STORES);
  }

  /** Закрытые участки Шереметьево по видам: для пеших и для транспорта (ограничение «для всех» — в оба) */
  private svoClosedEdgesByMode(mode: AirfieldMode = this.airfieldMode): { walk: string[]; vehicle: string[] } {
    if (mode !== 'SVO') return { walk: [], vehicle: [] };
    const roads = this.closures.filter(c => c.kind === 'ROAD');
    return {
      walk: roads.filter(c => (c.for ?? 'ALL') !== 'VEHICLE').flatMap(c => c.targets),
      vehicle: roads.filter(c => (c.for ?? 'ALL') !== 'WALK').flatMap(c => c.targets)
    };
  }

  private applySvoClosures(mode: AirfieldMode = this.airfieldMode) {
    const { walk, vehicle } = this.svoClosedEdgesByMode(mode);
    setSvoClosedEdgesByMode(walk, vehicle);
  }

  /** Непосредственно закрытые стоянки (c.kind === 'STAND') */
  private directlyClosedStandReasons(): Map<string, string> {
    const out = new Map<string, string>();
    for (const c of this.closures) {
      if (c.kind !== 'STAND') continue;
      for (const id of c.targets) out.set(id, `Стоянка закрыта: ${c.reason}. Бригада будет назначена после открытия.`);
    }
    return out;
  }

  /** Закрытые стоянки и что ответить тем, кто ждёт (включая стоянки, отрезанные перекрытием дорог) */
  private closedStandReasons(): Map<string, string> {
    const out = this.directlyClosedStandReasons();
    const roads = this.closures.filter(c => c.kind === 'ROAD');
    if (roads.length > 0 && this.workers.length > 0) {
      for (const s of this.activeStands) {
        if (out.has(s.id)) continue;
        const reachable = this.workers.some(w => {
          const m = this.calculateEta(w, s);
          return Number.isFinite(m.etaMinutes) && m.waypoints.length > 0;
        });
        if (!reachable) {
          const rReason = roads.map(r => r.reason).filter(Boolean)[0];
          const reasonSuffix = rReason ? ` (${rReason})` : '';
          out.set(s.id, `Проезд заблокирован: нет маршрута к стоянке из-за перекрытия дорог${reasonSuffix}. Бригада будет назначена после открытия.`);
        }
      }
    }
    return out;
  }

  private openStands(): Stand[] {
    const closed = this.closedStandReasons();
    return closed.size > 0 ? this.activeStands.filter(s => !closed.has(s.id)) : this.activeStands;
  }

  /** Закрытия действуют на граф: у Шереметьево таблицы путей, у своей схемы перекрытые соединения */
  private syncClosures(mode: AirfieldMode = this.airfieldMode) {
    this.applySvoClosures(mode);
    if (mode !== 'CUSTOM' && mode !== 'VDNKH') return;
    // На своей схеме дороги общие для пеших и машин: перекрывается только ограничение «для всех»
    const wanted = new Set(this.closures.filter(c => c.kind === 'ROAD' && (c.for ?? 'ALL') === 'ALL').flatMap(c => c.targets));
    const held = this.closureConnectionIds;
    // Постоянно перекрытое в конструкторе остаётся перекрытым и после открытия
    this.customConnections = this.customConnections.map(c => {
      if (wanted.has(c.id) && !c.closed) { held.add(c.id); return { ...c, closed: true }; }
      if (!wanted.has(c.id) && held.has(c.id)) { held.delete(c.id); return { ...c, closed: false }; }
      return c;
    });
    configureCustomAirport(this.customElements, this.customConnections);
  }

  private addClosure(cmd: { kind: Closure['kind']; targets: string[]; label: string; reason: string; durationMin?: number; for?: Closure['for']; source?: Closure['source']; sourceDetail?: Record<string, any> }) {
    const who = cmd.kind === 'ROAD' ? cmd.for ?? 'ALL' : 'ALL';
    // Уже закрыто для тех же (или для всех) — повторно не закрывается
    const held = new Set(this.closures.filter(c => c.kind === cmd.kind && ((c.for ?? 'ALL') === 'ALL' || (c.for ?? 'ALL') === who)).flatMap(c => c.targets));
    const targets = cmd.targets.filter(t => !held.has(t));
    if (targets.length === 0) return;
    const closure: Closure = {
      id: `CL-${++this.closureSeq}`,
      kind: cmd.kind,
      targets,
      ...(who !== 'ALL' ? { for: who } : {}),
      label: cmd.label,
      reason: cmd.reason,
      fromSimSec: this.simClockSec,
      ...(cmd.durationMin ? { untilSimSec: this.simClockSec + cmd.durationMin * 60 } : {}),
      ...(cmd.source ? { source: cmd.source } : {}),
      ...(cmd.sourceDetail ? { sourceDetail: cmd.sourceDetail } : {})
    };
    this.closures = [...this.closures, closure];
    const whom = closure.for === 'VEHICLE' ? ' для транспорта' : closure.for === 'WALK' ? ' для пеших' : '';
    this.toast(`Закрыто${whom}: ${closure.label} (${closure.reason})${this.applyClosureChange()}`, 7000);
  }

  /** Найти участок дороги около стоянки для оперативного перекрытия */
  findRoadSectionNearStand(standIdOrLabel: string): { edges: string[]; isTunnel: boolean; nearStandLabel?: string } | null {
    const text = String(standIdOrLabel ?? '').trim();
    const stand = this.activeStands.find(s => s.id === text || s.label === text || s.label.replace(/^Стоянка\s*/i, '') === text);
    if (!stand) return null;
    return svoRoadSectionAt(stand, 120);
  }

  mtkTunnelKeys(): string[] {
    return mtkTunnelKeys();
  }

  isMtkRunning(): boolean {
    return isMtkRunning();
  }

  /** Сценарий показа: участок впереди бригады закрывается, пока она едет */
  private closeOnRoute(taskId: string) {
    const task = this.tasks.find(t => t.id === taskId);
    const worker = task?.crew.map(m => this.workers.find(w => w.id === m.workerId)).find(w => w?.status === 'IN_TRANSIT' && w.pathWaypoints);
    if (!worker?.pathWaypoints || this.airfieldMode !== 'SVO') return;
    const from = worker.currentSegmentIndex ?? 0;
    const left = worker.pathWaypoints.slice(from);
    // Середина оставшегося пути: дальше точки, где бригада уже проехала, и не съезд к самой стоянке
    for (let i = Math.floor(left.length / 2); i + 1 < left.length; i++) {
      const section = svoRoadSectionAt({ x: (left[i].x + left[i + 1].x) / 2, y: (left[i].y + left[i + 1].y) / 2 }, 20);
      if (!section) continue;
      // В тоннеле МТК — поезд: его останавливают для пеших (машинам тоннель закрыт всегда)
      if (section.isTunnel) this.addClosure({ kind: 'ROAD', targets: section.edges, label: 'Поезд МТК', reason: 'Технический сбой поезда', durationMin: 30, for: 'WALK' });
      else this.addClosure({ kind: 'ROAD', targets: section.edges, label: section.nearStandLabel ? `Участок у стоянки ${section.nearStandLabel}` : 'Участок дороги', reason: 'Посторонний предмет (FOD)', durationMin: 30 });
      return;
    }
  }

  private clearClosure(id: string) {
    const closure = this.closures.find(c => c.id === id);
    if (!closure) return;
    this.closures = this.closures.filter(c => c.id !== id);
    this.toast(`Открыто: ${closure.label}${this.applyClosureChange()}`, 6000);
  }

  private expireClosures() {
    const expired = this.closures.filter(c => c.untilSimSec !== undefined && c.untilSimSec <= this.simClockSec);
    if (expired.length === 0) return;
    this.closures = this.closures.filter(c => !expired.includes(c));
    this.toast(`Истёк срок закрытия: ${expired.map(c => c.label).join(', ')}${this.applyClosureChange()}`, 6000);
  }

  /** После любого изменения: граф, бригады в пути, очередь. Возвращает итог для сообщения */
  private applyClosureChange(): string {
    this.syncClosures();
    const summary = this.rerouteForClosures();
    this.parts.rerouteCouriers();
    this.drainQueue();
    this.touch();
    const parts = [
      summary.rerouted ? `Маршрутов пересчитано: ${summary.rerouted}` : '',
      summary.recalled ? `Вызовов передано заново: ${summary.recalled}` : ''
    ].filter(Boolean);
    return parts.length ? `. ${parts.join('. ')}.` : '.';
  }

  /**
   * Бригады в пути: стоянка закрыта или проезда больше нет — вызов возвращается в подбор;
   * иначе маршрут и время прибытия считаются заново от текущей точки. Свободные на пути
   * к базе тоже идут в обход, обходчики выбирают новый маршрут сами.
   */
  private rerouteForClosures(): { rerouted: number; recalled: number } {
    const closedStands = this.closedStandReasons();
    const out = { rerouted: 0, recalled: 0 };
    for (const task of this.tasks) {
      if (task.status !== 'DISPATCHED') continue;
      const stand = this.standById.get(task.standId);
      if (!stand) continue;
      const blocked = closedStands.get(task.standId);
      const moving = task.crew.map(m => this.workers.find(w => w.id === m.workerId)).filter((w): w is Worker => !!w && w.status === 'IN_TRANSIT');
      if (blocked) {
        for (const w of [...task.crew]) this.declineAssignment(task.id, w.workerId, blocked.includes('нет маршрута') ? 'нет проезда: участок закрыт' : 'стоянка закрыта', true, true);
        out.recalled++;
        continue;
      }
      let lost = false;
      const updates = new Map<string, TaskCrewMember>();
      for (const w of moving) {
        const old = task.crew.find(m => m.workerId === w.id)!;
        const next = this.rerouteWorker(w, old, stand, task);
        if (!next) { lost = true; break; }
        updates.set(w.id, next);
      }
      if (lost) {
        for (const w of [...task.crew]) this.declineAssignment(task.id, w.workerId, 'нет проезда: участок закрыт', true, true);
        out.recalled++;
        continue;
      }
      const elapsedMin = (task.elapsedTransitSec || 0) / 60;
      const crew = task.crew.map(m => {
        const u = updates.get(m.workerId);
        if (!u) return m;
        // Прибытие считается от начала пути: к новому остатку прибавляется уже пройденное
        if (Math.abs(u.distanceMeters - (m.distanceMeters ?? 0)) > 5 || u.waypoints.length !== m.waypoints.length) out.rerouted++;
        return { ...u, etaMinutes: Math.round((elapsedMin + u.etaMinutes) * 10) / 10 };
      });
      if (updates.size > 0) {
        this.tasks = this.tasks.map(t => t.id === task.id ? { ...t, crew, maxEtaMinutes: Math.max(...crew.map(m => m.etaMinutes)) } : t);
        this.workers = this.workers.map(w => {
          const u = updates.get(w.id);
          return u ? { ...w, ...this.closureVehicleFields.get(w.id), pathWaypoints: u.waypoints, pathSpeedPctPerSimSec: pathSpeedFor(u), currentSegmentIndex: 0 } : w;
        });
      }
    }
    this.closureVehicleFields.clear();
    this.workers = this.workers.map(w => {
      if (!w.pathWaypoints || w.currentTaskId) return w;
      if (w.status === 'RETURNING_TO_BASE' || w.homingToBase) {
        return { ...w, pathWaypoints: this.buildReturnWaypoints(w, w.dutyStandId || w.baseId), currentSegmentIndex: 0 };
      }
      return w.status === 'FREE_PATROLLING' ? { ...w, pathWaypoints: undefined, currentSegmentIndex: 0 } : w;
    });
    return out;
  }

  /** Поля машины, которые меняет пересчёт: применяются вместе с новым маршрутом */
  private closureVehicleFields = new Map<string, Partial<Worker>>();

  /** Новый остаток пути от текущей точки; null — проезда нет */
  private rerouteWorker(w0: Worker, old: TaskCrewMember, stand: Stand, task: OtoTask): TaskCrewMember | null {
    const ahead = (w0.pathWaypoints ?? []).slice((w0.currentSegmentIndex ?? 0) + 1);
    // Машина «ждёт у портала МТК» с назначения, но портал ещё впереди: она пока с сотрудником
    const portal = w0.carAtMtk ? vertexCoord(w0.carAtMtk) : null;
    const w: Worker = portal && ahead.some(q => Math.hypot(q.x - portal.x, q.y - portal.y) < 0.05) ? { ...w0, carAtMtk: undefined } : w0;
    const keep = (m: TaskCrewMember) => this.closureVehicleFields.set(w.id, { ...this.closureVehicleFields.get(w.id), carAtMtk: carAtMtkAfter(w.carAtMtk, m) });
    // Машину из пула ещё не забрал: автопарк впереди по маршруту, и выбрать его можно заново
    const park = w.borrowedVehicleFrom ? getVehiclePool().find(p => p.id === w.borrowedVehicleFrom) : undefined;
    const notBoarded = !!park && ahead.some(q => Math.hypot(q.x - park.x, q.y - park.y) < 0.05);
    if (!notBoarded) {
      const m = this.calculateEta(w, stand, undefined, undefined, undefined);
      if (!Number.isFinite(m.etaMinutes) || m.waypoints.length === 0) return null;
      keep(m);
      return { ...old, ...m };
    }
    returnVehicle(park!.id, w.borrowedVehicleKind);
    const onFoot: Worker = { ...w, vehicle: w.ownVehicleParked ? 'APRON_VEHICLE' : 'WALK', borrowedVehicleFrom: undefined, borrowedVehicleKind: undefined, ownVehicleParked: undefined };
    const m = this.calculateEta(onFoot, stand, undefined, undefined, task.requiredVehicle);
    if (!Number.isFinite(m.etaMinutes) || m.waypoints.length === 0) {
      takeVehicle(park!.id, w.borrowedVehicleKind);
      return null;
    }
    if (m.viaParkingId && takeVehicle(m.viaParkingId, task.requiredVehicle)) {
      this.closureVehicleFields.set(w.id, {
        vehicle: onFoot.vehicle, borrowedVehicleFrom: m.viaParkingId, borrowedVehicleKind: task.requiredVehicle,
        ownVehicleParked: w.ownVehicleParked
      });
    } else {
      this.closureVehicleFields.set(w.id, { vehicle: onFoot.vehicle, borrowedVehicleFrom: undefined, borrowedVehicleKind: undefined, ownVehicleParked: undefined, borrowedVehicleNo: undefined });
    }
    keep(m);
    return { ...old, ...m };
  }

  /** Обновляет предложения снять инженера: новое показывается один раз, устаревшее исчезает само */
  private applyCascadeProposals(proposals: Record<string, CascadeProposal>): boolean {
    let changed = false;
    this.tasks = this.tasks.map(t => {
      const next = proposals[t.id];
      const prev = t.cascadeProposal;
      if (!next && !prev) return t;
      if (next && prev && next.workerId === prev.workerId && next.lowTaskId === prev.lowTaskId) return t;
      changed = true;
      if (next) this.toast(`Нужно решение: снять ${next.workerName} с вызова ${next.lowTaskId}${next.repairStarted ? ' (ремонт уже начат)' : ''} ради ${t.id} на ${t.standLabel}?`, 7000);
      return { ...t, cascadeProposal: next };
    });
    return changed;
  }

  /** Решение начальника смены по предложению снять инженера с плановой работы */
  private decideCascade(taskId: string, workerId: string, approve: boolean) {
    const task = this.tasks.find(t => t.id === taskId);
    if (!task || task.status !== 'QUEUED' || task.cascadeProposal?.workerId !== workerId) return;
    const answered = { ...task, cascadeProposal: undefined };
    this.tasks = this.tasks.map(t => t.id === taskId ? (approve
      ? { ...answered, cascadeApprovedWorkerId: workerId }
      : { ...answered, cascadeDeclinedWorkerIds: [...(task.cascadeDeclinedWorkerIds ?? []), workerId] }) : t);
    this.drainQueue();
    // Подтверждение действует один подбор: обстановка могла измениться, и снимать уже незачем
    if (approve) {
      const after = this.tasks.find(t => t.id === taskId);
      if (after?.status === 'QUEUED') this.toast(`Снятие ${task.cascadeProposal.workerName} уже не требуется или невозможно: обстановка изменилась.`, 6000);
      this.tasks = this.tasks.map(t => t.id === taskId ? { ...t, cascadeApprovedWorkerId: undefined } : t);
    }
    this.touch();
  }

  /** Глобальное назначение очереди на свободных сотрудников (ядро computeDispatchPlan) */
  private drainQueue() {
    // Вызов на закрытую стоянку ждёт открытия: бригаду туда не отправляют
    const closedStands = this.closedStandReasons();
    this.tasks = this.tasks.map(t => {
      if (t.status !== 'QUEUED') return t;
      const why = closedStands.get(t.standId);
      if (why) {
        return why !== t.waitingReason || !t.noRoute
          ? { ...t, waitingReason: why, noRoute: why.includes('нет маршрута') || why.includes('заблокирован') ? true : t.noRoute }
          : t;
      }
      if (t.noRoute) {
        return {
          ...t,
          noRoute: undefined,
          waitingReason: t.waitingReason?.includes('заблокирован') || t.waitingReason?.includes('нет маршрута') ? undefined : t.waitingReason,
          escalation: t.escalation?.reason === 'NO_ROUTE' ? undefined : t.escalation
        };
      }
      return t;
    });
    // ЧС: новый вызов в зоне тоже ждёт отбоя
    if (this.emergency) {
      const why = this.emergencyWaitReason();
      this.tasks = this.tasks.map(t => (t.status === 'QUEUED' && !t.emergencyHold && this.standInEmergency(t.standId) ? { ...t, emergencyHold: true, waitingReason: why } : t));
    }
    // Полуавтомат: вызов, который ждёт одобрения диспетчера, ядро не разбирает
    const held = (t: OtoTask) => t.status === 'QUEUED' && (closedStands.has(t.standId) || !!t.emergencyHold || !!t.awaitingApproval || !!t.partHold);
    const plan = computeDispatchPlan({
      tasks: this.tasks.some(held) ? this.tasks.filter(t => !held(t)) : this.tasks,
      workers: this.dispatchableWorkers(),
      standById: this.standById,
      calculateEta: this.calculateEta,
      findNaiveNearest: this.findNaiveNearest,
      facilities: this.activeFacilities,
      simClockSec: this.simClockSec
    });

    if (!plan.changed && Object.keys(plan.waitingReasons).length === 0) {
      if (this.applyCascadeProposals(plan.cascadeProposals)) this.touch();
      return;
    }

    plan.notifications.forEach(msg => this.toast(msg, 5000));

    this.tasks = this.tasks.map(t => {
      const dt = plan.dispatchedTasks[t.id];
      if (dt) {
        const startedAtSimSec = dt.status === 'DISPATCHED' && !dt.startedAtSimSec ? this.simClockSec : dt.startedAtSimSec;
        return { ...dt, startedAtSimSec, waitingReason: dt.status === 'DISPATCHED' ? undefined : plan.waitingReasons[t.id] ?? dt.waitingReason };
      }
      const wr = plan.waitingReasons[t.id];
      return wr ? { ...t, waitingReason: wr } : t;
    });
    this.workers = this.workers.map(w => plan.dispatchedWorkers[w.id] || w);
    this.applyCascadeProposals(plan.cascadeProposals);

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
    this.parts.planLogistics();
    this.touch();
  }

  // ===========================================================================
  // Уведомления и ответы
  // ===========================================================================

  /**
   * Сотрудник отказался от вызова или не ответил: он снимается с задачи и на
   * паузу после отказа (регламент) выбывает из подбора, задача возвращается в очередь,
   * ядро назначения сразу подбирает замену.
   */
  private declineAssignment(taskId: string, workerId: string, reason: string, byDispatcher = false, noCooldown = false) {
    const task = this.tasks.find(t => t.id === taskId);
    if (!task || (task.status !== 'DISPATCHED' && task.status !== 'WORKING' && task.status !== 'AWAITING_CLOSE') || !task.crew.some(m => m.workerId === workerId)) return;
    const crewIds = new Set(task.crew.map(m => m.workerId));
    const now = this.simClockSec;
    const decliner = this.workers.find(w => w.id === workerId);

    this.workers = this.workers.map(w => {
      if (!crewIds.has(w.id)) return w;
      const isDecliner = w.id === workerId;
      if (w.borrowedVehicleFrom) {
        returnVehicle(w.borrowedVehicleFrom, w.borrowedVehicleKind);
      }
      const freed: Worker = {
        ...w,
        status: w.isPatrolPreference ? 'FREE_PATROLLING' : 'FREE_STATIONARY',
        currentTaskId: undefined,
        pathWaypoints: undefined,
        pathSpeedPctPerSimSec: undefined,
        currentSegmentIndex: undefined,
        awaitingAck: false,
        ...(w.borrowedVehicleFrom ? {
          vehicle: (w.ownVehicleParked ? 'APRON_VEHICLE' : 'WALK') as VehicleType,
          borrowedVehicleFrom: undefined,
          borrowedVehicleKind: undefined,
          borrowedVehicleNo: undefined,
          ownVehicleParked: undefined
        } : {})
      };
      if (!isDecliner) return freed;
      if (!noCooldown) freed.unavailableUntilSimSec = now + this.regulation.declineCooldownMin * 60;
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
      n.taskId === taskId && crewIds.has(n.workerId) && (n.status === 'SENT' || n.status === 'ACCEPTED')
        ? {
          ...n,
          status: n.workerId === workerId ? (byDispatcher ? ('CANCELLED' as const) : ('DECLINED' as const)) : ('CANCELLED' as const),
          respondedAtSimSec: now,
          closeReason: n.workerId === workerId ? reason : `пересборка бригады: ${reason}`
        }
        : n);

    this.parts.releaseCourierOf(taskId);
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
    const silent = this.scenarios.scenarioSilent;
    const manual = silent.size > 0 ? new Set([...this.manualAck, ...silent]) : this.manualAck;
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
   * паузу после отказа (регламент) выбывает из подбора. Работы у борта уже идут —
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
      if (w.status !== 'FREE_STATIONARY' && w.status !== 'FREE_PATROLLING' && w.status !== 'RETURNING_TO_BASE') continue;
      if (!canServe(w, slot, task.aircraftType || stand.aircraftType)) continue;
      const m = this.calculateEta(w, stand, undefined, undefined, task.requiredVehicle);
      if (!Number.isFinite(m.etaMinutes) || m.waypoints.length === 0) continue;
      // То же правило, что у ядра: на слот A сначала техник A, B1/B2 — только
      // если ни один A не успевает в регламент; дальше — по времени прибытия
      const key = candidateKey(slot, w.categoryCode, m.etaMinutes, task.slaLimitMinutes || 15, m.distanceMeters);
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
    let m = best.m;
    let vehicle = best.w.vehicle;
    let borrowedVehicleFrom = best.w.borrowedVehicleFrom;
    let borrowedVehicleNo = best.w.borrowedVehicleNo;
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
        borrowedVehicleFrom = m.viaParkingId; borrowedVehicleKind = task.requiredVehicle; borrowedVehicleNo = nextVehicleNo(this.workers.filter(x => x.id !== best!.w.id), m.viaParkingId, task.requiredVehicle);
      }
    }
    const replacement = best.w;
    const finalMember = m;

    this.workers = this.workers.map(w => {
      if (w.id === decliner.id) {
        if (w.borrowedVehicleFrom) {
          returnVehicle(w.borrowedVehicleFrom, w.borrowedVehicleKind);
        }
        return {
          ...w,
          status: w.isPatrolPreference ? 'FREE_PATROLLING' : 'FREE_STATIONARY',
          currentTaskId: undefined,
          pathWaypoints: undefined,
          pathSpeedPctPerSimSec: undefined,
          currentSegmentIndex: undefined,
          awaitingAck: false,
          unavailableUntilSimSec: now + this.regulation.declineCooldownMin * 60,
          dispatchedCount: Math.max(0, (w.dispatchedCount || 1) - 1),
          ...(w.borrowedVehicleFrom ? {
            vehicle: (w.ownVehicleParked ? 'APRON_VEHICLE' : 'WALK') as VehicleType,
            borrowedVehicleFrom: undefined,
            borrowedVehicleKind: undefined,
            borrowedVehicleNo: undefined,
            ownVehicleParked: undefined
          } : {})
        };
      }
      if (w.id === replacement.id) {
        return {
          ...w, vehicle, borrowedVehicleFrom, borrowedVehicleKind, borrowedVehicleNo, ownVehicleParked,
          carAtMtk: carAtMtkAfter(w.carAtMtk, finalMember),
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
    this.parts.planLogistics();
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
      this.syncDayPart();
      this.scenarios.runScheduled();
      this.scenarios.stressGenerator();
      this.scenarios.demoTick();
      this.moveWorkers(dtSec);
      this.parts.moveCouriers(dtSec);
      this.updateTasks(dtSec);
      this.holdForPart();
      this.prunePhantoms();
      this.expireClosures();
      this.updateEmergencyRoll();
      this.checkSlaJournal();
      this.checkScenarioCompletion();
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



  private vehicleGpsFix(cmd: { vehicleId: string; x: number; y: number; accuracyM?: number }) {
    const idx = this.couriers.findIndex(c => c.id === cmd.vehicleId);
    if (idx >= 0) {
      this.couriers = this.couriers.map(c => c.id === cmd.vehicleId ? { ...c, x: cmd.x, y: cmd.y } : c);
    } else {
      const storeId = this.airfieldMode === 'VDNKH' ? 'STORE_1' : 'AK_4';
      this.couriers = [
        ...this.couriers,
        { id: cmd.vehicleId, label: cmd.vehicleId, storeId, x: cmd.x, y: cmd.y, status: 'IDLE' }
      ];
    }
    this.touch();
  }

  private aircraftGpsFix(cmd: { aircraftId: string; x: number; y: number; accuracyM?: number }) {
    const targetPhantom = this.phantoms.find(p => p.id === cmd.aircraftId || p.tailNumber === cmd.aircraftId);
    if (targetPhantom) {
      const updated = { ...targetPhantom, x: cmd.x, y: cmd.y };
      this.phantoms = this.phantoms.map(p => (p.id === targetPhantom.id ? updated : p));
      this.standById.set(updated.id, updated);
      this.touch();
      return;
    }
    const targetStand = this.activeStands.find(s => s.id === cmd.aircraftId || s.tailNumber === cmd.aircraftId);
    if (targetStand) {
      const updated = { ...targetStand, x: cmd.x, y: cmd.y };
      this.activeStands = this.activeStands.map(s => (s.id === targetStand.id ? updated : s));
      this.standById.set(updated.id, updated);
      this.touch();
    }
  }

  private checkSlaJournal() {
    const risks = slaRisks(this.tasks, this.workers, this.simClockSec, this.regulation.slaWarnMin);
    for (const r of risks) {
      if (r.slaLeftMin <= 0 && !this.slaBreachedTasks.has(r.taskId)) {
        this.slaBreachedTasks.add(r.taskId);
        this.emit({
          type: 'journal',
          kind: 'sla_breached',
          simSec: this.simClockSec,
          data: { taskId: r.taskId, standId: r.standId, standLabel: r.standLabel, slaLeftMin: r.slaLeftMin }
        });
      } else if (r.slaLeftMin > 0 && !this.slaWarnedTasks.has(r.taskId)) {
        this.slaWarnedTasks.add(r.taskId);
        this.emit({
          type: 'journal',
          kind: 'sla_risk_warning',
          simSec: this.simClockSec,
          data: {
            taskId: r.taskId,
            standId: r.standId,
            standLabel: r.standLabel,
            slaLeftMin: r.slaLeftMin,
            alternativeWorkerName: r.alternativeWorkerName
          }
        });
      }
    }
  }

  /** Движение сотрудников: посадка, путь по графу, возврат, обход сектора */
  private gpsFix(cmd: { workerId: string; x: number; y: number; accuracyM: number; relative?: boolean; atMs?: number }) {
    if (!this.workers.some(w => w.id === cmd.workerId)) return;
    if (Number.isFinite(cmd.accuracyM) && cmd.accuracyM > 250) return;
    const prev = this.gpsFixes.get(cmd.workerId);
    const nowMs = this.now();
    const fixAt = (typeof cmd.atMs === 'number' && Number.isFinite(cmd.atMs)) ? cmd.atMs : nowMs;
    const scaleX = this.airfieldMode === 'VDNKH' ? 22.0 : 40.0;
    const scaleY = this.airfieldMode === 'VDNKH' ? 15.4 : 28.0;
    let distFromAnchor = Infinity;
    if (prev) {
      const distM = Math.hypot((cmd.x - prev.x) * scaleX, (cmd.y - prev.y) * scaleY);
      distFromAnchor = Math.hypot((cmd.x - prev.anchorX) * scaleX, (cmd.y - prev.anchorY) * scaleY);
      const tCur = typeof cmd.atMs === 'number' && Number.isFinite(cmd.atMs) ? cmd.atMs : nowMs;
      const tPrev = typeof prev.atMs === 'number' && Number.isFinite(prev.atMs) ? prev.atMs : prev.at;
      if (tPrev) {
        const dtSec = Math.max(0.1, (tCur - tPrev) / 1000);
        const speed = distM / dtSec;
        // Скачок со сверхчеловеческой скоростью (> 60 м/с при дистанции > 10м; учитывает ускорение x5 во внешнем трекере)
        if (speed > 60.0 && distM > 10.0) {
          return;
        }
      }
    }
    const moved = !prev || distFromAnchor > GPS_MOVE_DEADBAND_M;
    const movedAt = moved ? nowMs : prev.movedAt;
    const anchorX = moved ? cmd.x : prev.anchorX;
    const anchorY = moved ? cmd.y : prev.anchorY;
    this.gpsFixes.set(cmd.workerId, { x: cmd.x, y: cmd.y, accuracyM: cmd.accuracyM, relative: cmd.relative, at: nowMs, atMs: cmd.atMs, movedAt, anchorX, anchorY });
    this.workers = this.workers.map(w => {
      if (w.id !== cmd.workerId) return w;
      const keepSimulatedPos = !moved
        && (w.status === 'IN_TRANSIT' || w.status === 'BOARDING_VEHICLE' || w.status === 'RETURNING_TO_BASE')
        && (nowMs - movedAt > GPS_STATIONARY_GRACE_MS);
      return {
        ...w,
        ...(keepSimulatedPos ? {} : { x: cmd.x, y: cmd.y }),
        isLiveSession: true,
        offShift: false,
        gps: { live: true, accuracyM: cmd.accuracyM, lastAt: fixAt, ...(cmd.relative ? { relative: true } : {}) }
      };
    });
    this.touch();
  }

  /**
   * Инженер с живым GPS стоит там, где телефон: движение по маршруту не считается, остаток пути
   * идёт от его точки. Рядом с концом маршрута остаётся только конец — дальше обычное прибытие.
   * Если координаты GPS не меняются дольше GPS_STATIONARY_GRACE_MS или сигнала нет дольше GPS_LOST_MS:
   * движение считается по маршруту, как у всех. settled — двигать больше не надо.
   */
  private followGps(worker: Worker): { worker: Worker; settled: boolean } {
    const fix = this.gpsFixes.get(worker.id);
    if (!fix) return { worker, settled: false };
    if (this.now() - fix.at > GPS_LOST_MS) {
      return {
        worker: worker.gps?.live
          ? { ...worker, gps: { ...worker.gps, live: false, lastAt: worker.gps.lastAt ?? fix.at } }
          : worker,
        settled: false
      };
    }
    const gpsMeta = { live: true, accuracyM: fix.accuracyM, lastAt: worker.gps?.lastAt ?? fix.at, ...(fix.relative ? { relative: true } : {}) };
    if ((worker.status === 'IN_TRANSIT' || worker.status === 'BOARDING_VEHICLE' || worker.status === 'RETURNING_TO_BASE')
      && this.now() - fix.movedAt > GPS_STATIONARY_GRACE_MS) {
      return {
        worker: { ...worker, isLiveSession: true, offShift: false, gps: gpsMeta },
        settled: false
      };
    }
    const placed: Worker = { ...worker, x: fix.x, y: fix.y, isLiveSession: true, offShift: false, gps: gpsMeta };
    if (!worker.currentTaskId) {
      const freeStatus = worker.isPatrolPreference ? 'FREE_PATROLLING' : 'FREE_STATIONARY';
      const status = (worker.status === 'RETURNING_TO_BASE' || worker.status === 'WORKING_ON_SITE' || worker.status === 'IN_TRANSIT' || worker.status === 'BOARDING_VEHICLE')
        ? freeStatus
        : worker.status;
      return {
        worker: {
          ...placed,
          status,
          homingToBase: undefined,
          pathWaypoints: undefined,
          currentSegmentIndex: undefined
        },
        settled: true
      };
    }
    if (worker.status === 'BOARDING_VEHICLE') return { worker: placed, settled: false };
    if (worker.status !== 'IN_TRANSIT' && worker.status !== 'RETURNING_TO_BASE') return { worker: placed, settled: true };
    const path = worker.pathWaypoints ?? [];
    if (path.length < 2) return { worker: placed, settled: false };
    const end = path[path.length - 1];
    const isVdnkh = this.airfieldMode === 'VDNKH';
    const scaleX = isVdnkh ? 22.0 : 40.0;
    const scaleY = isVdnkh ? 15.4 : 28.0;
    const distM = Math.hypot((end.x - fix.x) * scaleX, (end.y - fix.y) * scaleY);
    const currentTask = worker.currentTaskId ? this.tasks.find(t => t.id === worker.currentTaskId) : undefined;
    const inZone = distM <= GPS_ARRIVED_M || (currentTask ? this.isInStandZone(currentTask.standId, fix) : false);
    if (inZone) {
      return worker.awaitingAck ? { worker: placed, settled: true } : { worker: { ...placed, pathWaypoints: [end] }, settled: false };
    }
    // Остаток пути — от ближайшего к телефону участка маршрута
    let nearest = 1, best = Infinity;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i], dx = b.x - a.x, dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((fix.x - a.x) * dx + (fix.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      const dMeters = Math.hypot((a.x + t * dx - fix.x) * scaleX, (a.y + t * dy - fix.y) * scaleY);
      if (dMeters < best) { best = dMeters; nearest = i; }
    }

    // Если отклонение от планового маршрута > 25 м — выполняем автоматический пересчет Дейкстры от текущих координат
    const deviationM = Math.round(best);
    const targetStand = currentTask ? (this.standById.get(currentTask.standId) || this.activeStands.find(s => s.id === currentTask.standId)) : undefined;
    if (best > 25 && targetStand) {
      const liveWorker: Worker = { ...placed, x: fix.x, y: fix.y, routeDeviationMeters: deviationM };
      const recalculated = this.calculateEta(liveWorker, targetStand, undefined, undefined, currentTask?.requiredVehicle);
      if (recalculated && recalculated.waypoints && recalculated.waypoints.length >= 2) {
        this.emit({
          type: 'journal',
          kind: 'route_recalculated',
          simSec: this.simClockSec,
          data: {
            workerId: placed.id,
            workerName: placed.name,
            standId: targetStand.id,
            standLabel: targetStand.label,
            deviationM,
            reason: 'отклонение от маршрута'
          }
        });
        return {
          worker: {
            ...placed,
            routeDeviationMeters: deviationM,
            pathWaypoints: recalculated.waypoints,
            currentSegmentIndex: 0
          },
          settled: true
        };
      }
    }

    return { worker: { ...placed, routeDeviationMeters: deviationM, pathWaypoints: [{ x: fix.x, y: fix.y }, ...path.slice(nearest)], currentSegmentIndex: 0 }, settled: true };
  }

  private moveWorkers(dtSec: number) {
    if (this.regulation.disableMovement) {
      this.workers = this.workers.map((worker): Worker => {
        if (worker.status === 'IN_TRANSIT' || worker.status === 'BOARDING_VEHICLE') {
          const currentTask = worker.currentTaskId ? this.tasks.find(t => t.id === worker.currentTaskId) : undefined;
          const targetStand = currentTask ? (this.standById.get(currentTask.standId) || this.activeStands.find(s => s.id === currentTask.standId)) : undefined;
          const dest = targetStand ?? (worker.pathWaypoints && worker.pathWaypoints.length > 0 ? worker.pathWaypoints[worker.pathWaypoints.length - 1] : { x: worker.x, y: worker.y });
          return {
            ...worker,
            x: dest.x,
            y: dest.y,
            status: 'WORKING_ON_SITE',
            pathWaypoints: undefined,
            currentSegmentIndex: undefined,
            boardingSecRemaining: undefined,
            awaitingAck: undefined
          };
        }
        if (worker.status === 'RETURNING_TO_BASE' || worker.status === 'FREE_PATROLLING') {
          const base = this.activeFacilities.find(f => f.id === worker.baseId);
          const home = base ? { x: base.x, y: base.y } : { x: worker.x, y: worker.y };
          return {
            ...worker,
            x: home.x,
            y: home.y,
            status: 'FREE_STATIONARY',
            pathWaypoints: undefined,
            currentSegmentIndex: undefined
          };
        }
        return worker;
      });
      return;
    }

    const simSpeed = this.simSpeed;
    const nextWorkers = this.workers.map((original): Worker => {
      if (original.movementPaused) return original;
      const followed = this.followGps(original);
      if (followed.settled) return followed.worker;
      const worker = followed.worker;
      // Уведомление отправлено, но сотрудник ещё не подтвердил выезд — стоит на месте
      if (worker.awaitingAck && (worker.status === 'BOARDING_VEHICLE' || worker.status === 'IN_TRANSIT')) return worker;

      // Посадка и получение инструмента
      if (worker.status === 'BOARDING_VEHICLE') {
        const remaining = (worker.boardingSecRemaining ?? 30) - dtSec * simSpeed;
        if (remaining <= 0) return { ...worker, status: 'IN_TRANSIT', boardingSecRemaining: undefined };
        return { ...worker, boardingSecRemaining: remaining };
      }

      if (worker.status === 'IN_TRANSIT' || worker.status === 'RETURNING_TO_BASE') {
        const finalStatus: WorkerStatus = worker.status === 'IN_TRANSIT' ? 'WORKING_ON_SITE' : (worker.isPatrolPreference ? 'FREE_PATROLLING' : 'FREE_STATIONARY');
        // Вернулся домой через портал, где ждала своя машина: дальше он снова за рулём
        const carPortal = worker.status === 'RETURNING_TO_BASE' && worker.carAtMtk ? vertexCoord(worker.carAtMtk) : null;
        const reclaimed = !!carPortal && (worker.pathWaypoints ?? []).some(q => Math.hypot(q.x - carPortal.x, q.y - carPortal.y) < 0.05);
        const arrived = reclaimed ? { carAtMtk: undefined } : {};
        const releaseBorrowedCar = () => {
          if (worker.status === 'RETURNING_TO_BASE' && worker.borrowedVehicleFrom) {
            returnVehicle(worker.borrowedVehicleFrom, worker.borrowedVehicleKind);
          }
        };
        const returnedVeh = worker.status === 'RETURNING_TO_BASE' && worker.borrowedVehicleFrom ? {
          vehicle: (worker.ownVehicleParked ? 'APRON_VEHICLE' : 'WALK') as VehicleType,
          borrowedVehicleFrom: undefined,
          borrowedVehicleKind: undefined,
          borrowedVehicleNo: undefined,
          ownVehicleParked: undefined,
        } : {};
        // Нет маршрута — сотрудник считается прибывшим только если он действительно у стоянки/цели
        if (!worker.pathWaypoints || worker.pathWaypoints.length <= 1) {
          const currentTask = worker.currentTaskId ? this.tasks.find(t => t.id === worker.currentTaskId) : undefined;
          const targetStand = currentTask ? (this.standById.get(currentTask.standId) || this.activeStands.find(s => s.id === currentTask.standId)) : undefined;
          const isAtDestination = targetStand ? (Math.hypot(worker.x - targetStand.x, worker.y - targetStand.y) < 2.0 || this.isInStandZone(targetStand.id, worker)) : true;
          if (worker.status === 'IN_TRANSIT' && !isAtDestination) {
            // Не у стоянки и нет маршрута — ждёт объезда/пересчёта, не переводим в WORKING_ON_SITE
            return worker;
          }
          releaseBorrowedCar();
          const lastPt = worker.pathWaypoints && worker.pathWaypoints.length > 0 ? worker.pathWaypoints[0] : { x: worker.x, y: worker.y };
          return { ...worker, ...arrived, ...returnedVeh, x: lastPt.x, y: lastPt.y, status: finalStatus, pathWaypoints: undefined, currentSegmentIndex: undefined };
        }
        const currIdx = worker.currentSegmentIndex || 0;
        const targetPt = worker.pathWaypoints[currIdx + 1];
        if (currIdx >= worker.pathWaypoints.length - 1 || !targetPt) {
          releaseBorrowedCar();
          const lastPt = worker.pathWaypoints[worker.pathWaypoints.length - 1];
          return {
            ...worker,
            ...arrived,
            ...returnedVeh,
            x: lastPt ? lastPt.x : worker.x,
            y: lastPt ? lastPt.y : worker.y,
            status: finalStatus,
            pathWaypoints: undefined,
            currentSegmentIndex: undefined
          };
        }

        const distPct = Math.hypot(targetPt.x - worker.x, targetPt.y - worker.y);

        // Плавный разгон, торможение и прохождение поворотов спецмашины
        const isWalkingToParking = worker.vehicle === 'WALK' && !!worker.borrowedVehicleFrom;
        const ws = getWeatherSpeeds();
        const fallbackSpeedKmH = worker.vehicle === 'APRON_VEHICLE' ? ws.vehicleKmH : ws.pedestrianKmH * walkFactorOf(worker);
        let accelFactor = 1.0;
        if (worker.vehicle === 'APRON_VEHICLE') {
          accelFactor = vehicleKinematicFactor(worker.x, worker.y, worker.pathWaypoints, currIdx);
        }
        // Отрезок в тоннеле МТК — поездом: со скоростью поезда (с ожиданием), а не пешком или на машине
        const onTrain = !this.isCustomMode && worker.pathSpeedPctPerSimSec == null
          && isMtkSegment(worker.pathWaypoints[currIdx] ?? worker, targetPt);
        const mapSpanM = this.isCustomMode ? 1800 : 4000;
        const pctPerSec = (onTrain
          ? mtkSegmentPctPerSec()
          : (worker.pathSpeedPctPerSimSec != null && !isWalkingToParking)
            ? worker.pathSpeedPctPerSimSec
            : ((fallbackSpeedKmH * 1000 / 3600) / mapSpanM) * 100
        ) * (onTrain ? 1 : accelFactor) * simSpeed;
        const moved = followPath(worker.x, worker.y, worker.pathWaypoints, currIdx, pctPerSec * dtSec);
        if (moved.done) {
          releaseBorrowedCar();
          return { ...worker, ...arrived, ...returnedVeh, x: moved.x, y: moved.y, status: finalStatus, pathWaypoints: undefined, currentSegmentIndex: undefined };
        }

        // Если пеший сотрудник шёл к автопарку за спецтехникой и дошёл до него
        if (isWalkingToParking && worker.borrowedVehicleFrom) {
          const pool = getVehiclePool();
          const park = pool.find(p => p.id === worker.borrowedVehicleFrom);
          const distToPark = park ? Math.hypot(moved.x - park.x, moved.y - park.y) : Infinity;
          if (park && distToPark <= 2.2) {
            const kindLabel = worker.borrowedVehicleKind ? (VEHICLE_KIND_LABELS[worker.borrowedVehicleKind] || worker.borrowedVehicleKind) : 'спецмашину';
            this.toast(`${worker.name} прибыл на ${park.label}, получает ${kindLabel} и садится за руль.`, 5000);

            // Найти стык маршрута у парковки, чтобы исключить движение назад по недопройденному пешему плечу
            const wp = worker.pathWaypoints ?? [];
            let parkIdx = moved.idx;
            let minD = Infinity;
            for (let i = moved.idx; i < wp.length; i++) {
              const d = Math.hypot(wp[i].x - park.x, wp[i].y - park.y);
              if (d < minD) { minD = d; parkIdx = i; }
            }
            const remainingWaypoints = [{ x: park.x, y: park.y }, ...wp.slice(parkIdx + 1)];

            return {
              ...worker,
              x: park.x,
              y: park.y,
              vehicle: 'APRON_VEHICLE',
              status: 'BOARDING_VEHICLE',
              boardingSecRemaining: Math.max(1, Math.round(getRegulation().vehicleBoardingMin * 60)),
              pathWaypoints: remainingWaypoints.length >= 2 ? remainingWaypoints : worker.pathWaypoints,
              pathSpeedPctPerSimSec: undefined,
              currentSegmentIndex: 0
            };
          }
        }

        return { ...worker, x: moved.x, y: moved.y, currentSegmentIndex: moved.idx };
      }

      // ЧС: в укрытии стоят до отбоя, обхода нет
      if (worker.status === 'FREE_PATROLLING' && worker.emergencyShelter) {
        return { ...worker, status: 'FREE_STATIONARY' as WorkerStatus, homingToBase: undefined, pathWaypoints: undefined, currentSegmentIndex: undefined };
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
            : getSvoPatrolWaypoints({ x: worker.x, y: worker.y }, worker.baseId, worker.vehicle === 'APRON_VEHICLE' && !worker.carAtMtk ? 'VEHICLE' : 'WALK');
          if (waypoints.length < 2) {
            return { ...worker, status: 'FREE_STATIONARY' as WorkerStatus, homingToBase: undefined, pathWaypoints: undefined, currentSegmentIndex: undefined };
          }
          return { ...worker, homingToBase: undefined, pathWaypoints: startFromHere(worker.x, worker.y, waypoints), currentSegmentIndex: 0 };
        }
        const ws = getWeatherSpeeds();
        const speedMetersPerSec = worker.vehicle === 'APRON_VEHICLE' ? ws.vehicleKmH / 3.6 : (ws.pedestrianKmH * walkFactorOf(worker)) / 3.6;
        const mapSpanMeters = this.isCustomMode ? 1800 : 4000;
        const moved = followPath(worker.x, worker.y, worker.pathWaypoints, worker.currentSegmentIndex || 0, (speedMetersPerSec / mapSpanMeters) * 100 * simSpeed * dtSec);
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
        // Сдал машину в автопарке, который служит укрытием при ЧС: остаётся в нём
        status: w.isPatrolPreference && !w.emergencyShelter ? 'FREE_PATROLLING' : 'FREE_STATIONARY',
        pathWaypoints: undefined,
        currentSegmentIndex: undefined
      };
    }
    this.workers = nextWorkers;
  }

  /** Освободившийся инженер остаётся на месте в статусе FREE_STATIONARY (или на обходе сектора), без обратных маршрутов */
  private sendToDuty(w: Worker): Worker {
    if (w.borrowedVehicleFrom) {
      returnVehicle(w.borrowedVehicleFrom, w.borrowedVehicleKind);
    }
    const vehicle = (w.ownVehicleParked ? 'APRON_VEHICLE' : (w.vehicle === 'APRON_VEHICLE' && !w.borrowedVehicleFrom ? 'APRON_VEHICLE' : 'WALK')) as VehicleType;
    if (w.isPatrolPreference && !w.borrowedVehicleFrom) {
      const patrol = this.isCustomMode && this.customElements.length > 0
        ? getCustomPatrolWaypoints(w, this.customElements, this.customConnections)
        : getSvoPatrolWaypoints({ x: w.x, y: w.y }, w.baseId);
      if (patrol.length >= 2) {
        return {
          ...w,
          status: 'FREE_PATROLLING',
          homingToBase: undefined,
          currentTaskId: undefined,
          pathWaypoints: startFromHere(w.x, w.y, patrol),
          pathSpeedPctPerSimSec: undefined,
          currentSegmentIndex: 0,
          vehicle,
          borrowedVehicleFrom: undefined,
          borrowedVehicleKind: undefined,
          borrowedVehicleNo: undefined,
          ownVehicleParked: undefined
        };
      }
    }
    return {
      ...w,
      status: 'FREE_STATIONARY',
      homingToBase: undefined,
      currentTaskId: undefined,
      pathWaypoints: undefined,
      pathSpeedPctPerSimSec: undefined,
      currentSegmentIndex: undefined,
      vehicle,
      borrowedVehicleFrom: undefined,
      borrowedVehicleKind: undefined,
      borrowedVehicleNo: undefined,
      ownVehicleParked: undefined
    };
  }

  /**
   * Бригада не стоит у борта, пока едет деталь. После осмотра и решения «устранить» или AOG,
   * если деталь будет нескоро, инженеры возвращаются в подбор, а вызов ждёт деталь вне подбора
   * (норматив не идёт). Незадолго до прихода детали вызов снова в подборе: едет ближайший
   * свободный, и к его прибытию деталь уже у борта. Работает при включённом решении MCC.
   */
  private holdForPart() {
    const now = this.simClockSec;
    const minWaitMin = Math.max(this.regulation.mccDeferPartMin, PART_RESUME_LEAD_MIN + 10);
    const toPark = this.tasks.filter(t => t.status === 'WORKING' && !t.closure
      && (!this.regulation.mcc || (t.mcc?.phase === 'DECIDED' && (t.mcc.decision === 'RECTIFY' || t.mcc.decision === 'AOG')))
      && !!t.partPlan && t.partPlan.mode !== 'VIA_STORE' && t.partPlan.mode !== 'NONE'
      && !this.parts.partReady(t) && partRemainingMin(t, now, false) > minWaitMin);
    const toResume = this.tasks.filter(t => t.status === 'QUEUED' && t.partHold
      && (this.parts.partReady(t) || partRemainingMin(t, now, false) <= PART_RESUME_LEAD_MIN));
    if (toPark.length === 0 && toResume.length === 0) return;

    for (const t of toPark) {
      const crewIds = new Set(t.crew.map(m => m.workerId));
      const mins = Math.round(partRemainingMin(t, now, false));
      const part = t.partPlan!.partName;
      this.tasks = this.tasks.map(x => (x.id === t.id
        ? {
          ...x, status: 'QUEUED' as const, crew: [], arrivedCount: 0, elapsedTransitSec: 0, reservedWorkerId: undefined, partHold: true,
          waitingReason: `Ждёт деталь «${part}», ~${mins} мин. Бригада отпущена, к приходу детали назначат снова`
        }
        : x));
      this.notifications = this.notifications.map(n => (n.taskId === t.id && crewIds.has(n.workerId) && (n.status === 'SENT' || n.status === 'ACCEPTED')
        ? { ...n, status: 'CANCELLED' as const, respondedAtSimSec: n.respondedAtSimSec ?? now, closeReason: `Деталь «${part}» через ~${mins} мин: вы свободны до её прихода` }
        : n));
      this.workers = this.workers.map(w => (crewIds.has(w.id) ? this.sendToDuty({ ...w, awaitingAck: false }) : w));
      this.toast(`Стоянка ${t.standLabel.replace(/^Стоянка\s*/i, '')}: деталь через ~${mins} мин — бригада отпущена, вызов ждёт деталь.`, 6000);
    }
    for (const t of toResume) {
      this.tasks = this.tasks.map(x => (x.id === t.id
        // Норматив прибытия — заново от этого момента, как после паузы ЧС; настоящее время вызова — reportedAtSimSec
        ? {
          ...x, partHold: undefined, waitingReason: undefined, createdAtSimSec: now, elapsedQueueSec: 0, arrivedAtSimSec: undefined, workStartedAtSimSec: undefined,
          ...(x.createdAtSimSec != null ? { reportedAtSimSec: x.reportedAtSimSec ?? x.createdAtSimSec } : {})
        }
        : x));
      this.toast(`Стоянка ${t.standLabel.replace(/^Стоянка\s*/i, '')}: деталь «${t.partPlan?.partName}» скоро у борта — вызов снова в подборе.`, 6000);
    }
    this.touch();
    this.drainQueue();
  }

  /** Прибытие бригад, таймеры работ, завершение задач и освобождение сотрудников */
  private updateTasks(dtSec: number) {
    if (this.tasks.length === 0) return;
    const simSpeed = this.simSpeed;
    const workerIdx = new Map(this.workers.map(w => [w.id, w]));
    const completedTaskIds: string[] = [];
    const mccOn = this.regulation.mcc;
    const acceptedPairs = new Set<string>();
    for (const n of this.notifications) {
      if (n.status === 'ACCEPTED') acceptedPairs.add(`${n.taskId}:${n.workerId}`);
    }

    const nextTasks = this.tasks.map(task => {
      if (task.status === 'COMPLETED') return task;
      // Решение MCC закрыло вызов (отложен по MEL без (M)-процедуры, либо дефект не подтвердился)
      if (task.closure) {
        if (task.closure === 'NO_FAULT' && this.regulation.requireCloseApproval !== false) {
          if (task.status !== 'AWAITING_CLOSE') {
            this.toast(`Осмотр на стоянке ${task.standLabel}: дефект не подтвердился. Ожидается оформление CRS.`);
          }
          return { ...task, status: 'AWAITING_CLOSE' as const, awaitingCloseAtSimSec: task.awaitingCloseAtSimSec ?? this.simClockSec, elapsedWorkSec: Math.max(task.elapsedWorkSec || 0, task.targetWorkSec || 40) };
        }
        completedTaskIds.push(task.id);
        return { ...task, elapsedWorkSec: Math.max(task.elapsedWorkSec || 0, task.targetWorkSec || 40) };
      }
      const currentTransitSec = task.elapsedTransitSec || 0;
      const currentWorkSec = task.elapsedWorkSec || 0;
      const isAllArrived = task.crew.length > 0 && task.crew.every(m => workerIdx.get(m.workerId)?.status === 'WORKING_ON_SITE');
      const arrivedCount = task.crew.filter(m => workerIdx.get(m.workerId)?.status === 'WORKING_ON_SITE').length;

      let status = task.status;
      let elapsedWorkSec = currentWorkSec;
      let elapsedTransitSec = task.elapsedTransitSec;
      let updatedCrew: TaskCrewMember[] = task.crew;
      let updatedMaxEta: number = task.maxEtaMinutes || 10;
      let taskWaitingReason: string | undefined = task.waitingReason;

      // Работы не начинаются, пока бригада не подтвердила вызов: инженер, уже
      // стоящий у борта, иначе «приступал» бы без подтверждения, а его отказ
      // («Не могу») игнорировался бы
      const crewAwaitingAckAtArrival = task.crew.some(m =>
        !acceptedPairs.has(`${task.id}:${m.workerId}`));
      // …и пока у борта нет детали, если её везёт шаттл. С решением MCC бригада начинает с осмотра,
      // не дожидаясь детали: деталь нужна только для устранения
      const partReady = this.parts.partReady(task);
      if (task.status === 'DISPATCHED' && isAllArrived && !crewAwaitingAckAtArrival && (partReady || mccOn)) status = 'WORKING';

      let mcc = task.mcc;
      let closure: TaskClosure | undefined = task.closure;
      if (status === 'WORKING') {
        const rate = (dtSec * simSpeed) / ((WEATHER_PROFILES[this.weatherMode]?.workFactor ?? 1) * DAY_PART_PROFILES[this.dayPart].workFactor);
        if (task.status !== 'WORKING' && mccOn && !mcc) mcc = this.startInspection(task);
        const hasLiveWorker = task.crew.some(m => workerIdx.get(m.workerId)?.isLiveSession);

        if (mcc) {
          const step = this.stepMcc(task, mcc, rate, dtSec, partReady, mccOn, workerIdx);
          mcc = step.mcc;
          elapsedWorkSec = step.elapsedWorkSec;
          closure = step.closure ?? closure;
          if (step.done) {
            if (this.regulation.requireCloseApproval !== false && !closure) {
              status = 'AWAITING_CLOSE';
              if (task.status !== 'AWAITING_CLOSE') {
                this.toast(`Работы на стоянке ${task.standLabel} завершены бригадой. Ожидается подтверждение закрытия диспетчером.`);
              }
            } else {
              completedTaskIds.push(task.id);
            }
          }
        } else if (hasLiveWorker) {
          // Живой рабочий в PWA: даём время на ручное нажатие «Работы выполнены»,
          // но с предохранителем по времени, чтобы вызов не зависал бесконечно.
          const target = task.targetWorkSec || 40.0;
          elapsedWorkSec += rate;
          if (elapsedWorkSec >= target * 1.5) {
            if (this.regulation.requireCloseApproval !== false) {
              status = 'AWAITING_CLOSE';
              if (task.status !== 'AWAITING_CLOSE') {
                this.toast(`Работы на стоянке ${task.standLabel} завершены бригадой. Ожидается подтверждение закрытия диспетчером.`);
              }
            } else {
              completedTaskIds.push(task.id);
            }
          }
        } else {
          elapsedWorkSec += rate;
          if (elapsedWorkSec >= (task.targetWorkSec || 40.0)) {
            if (this.regulation.requireCloseApproval !== false) {
              status = 'AWAITING_CLOSE';
              if (task.status !== 'AWAITING_CLOSE') {
                this.toast(`Работы на стоянке ${task.standLabel} завершены бригадой. Ожидается подтверждение закрытия диспетчером.`);
              }
            } else {
              completedTaskIds.push(task.id);
            }
          }
        }
      } else if (status === 'DISPATCHED') {
        const failsafeTransitSec = Math.max(60, Math.max(task.maxEtaMinutes || 10, task.partPlan?.readyEtaMin ?? 0) * 60 * 1.5);
        const crewAwaitingAck = task.crew.some(m => workerIdx.get(m.workerId)?.awaitingAck);

        const isTransitDelayed = currentTransitSec > failsafeTransitSec && !crewAwaitingAck;
        const hasBlockedCrew = task.crew.some(member => {
          const w = workerIdx.get(member.workerId);
          const stillWalking = !!w?.pathWaypoints && w.pathWaypoints.length >= 2;
          return w && w.status === 'IN_TRANSIT' && !stillWalking && !crewAwaitingAck;
        });

        if (isTransitDelayed || hasBlockedCrew) {
          // Страховка/сторожевой таймер: предотвращаем телепортацию через лётное поле.
          // Пересчитываем маршрут (re-route) по доступным рёбрам, либо фиксируем задержку/ожидание объезда.
          const standObj = this.activeStands.find(s => s.id === task.standId) || this.standById.get(task.standId);
          const forced = new Map<string, Worker>();
          let reroutedAny = false;
          let blockedAny = false;
          const crewUpdates = new Map<string, TaskCrewMember>();

          for (const member of task.crew) {
            const w = workerIdx.get(member.workerId);
            if (!w || w.status !== 'IN_TRANSIT') continue;

            const distToStand = standObj ? Math.hypot(w.x - standObj.x, w.y - standObj.y) : Infinity;
            if (distToStand < 1.0) {
              // Действительно дошёл до стоянки (в пределах 1 м) — фиксируем прибытие без скачка
              forced.set(w.id, {
                ...w,
                x: standObj ? standObj.x : w.x,
                y: standObj ? standObj.y : w.y,
                status: 'WORKING_ON_SITE',
                pathWaypoints: undefined,
                currentSegmentIndex: undefined
              });
              continue;
            }

            // Находится далеко от стоянки: никакого мгновенного переноса через лётное поле!
            // Пытаемся пересчитать маршрут по доступным рёбрам графа
            const next = standObj ? this.rerouteWorker(w, member, standObj, task) : null;
            if (next && next.waypoints && next.waypoints.length >= 2) {
              const vehFields = this.closureVehicleFields.get(w.id);
              forced.set(w.id, {
                ...w,
                ...vehFields,
                pathWaypoints: next.waypoints,
                pathSpeedPctPerSimSec: pathSpeedFor(next),
                currentSegmentIndex: 0
              });
              this.closureVehicleFields.delete(w.id);
              const elapsedMin = (task.elapsedTransitSec || 0) / 60;
              crewUpdates.set(member.workerId, {
                ...next,
                etaMinutes: Math.round((elapsedMin + next.etaMinutes) * 10) / 10
              });
              reroutedAny = true;
            } else {
              // Проезда нет / путь заблокирован: техник остаётся на своих физических координатах
              blockedAny = true;
              forced.set(w.id, {
                ...w,
                pathWaypoints: undefined,
                currentSegmentIndex: undefined,
                pathSpeedPctPerSimSec: undefined
              });
            }
          }

          if (forced.size > 0) {
            this.workers = this.workers.map(w => forced.get(w.id) || w);
            forced.forEach((w, id) => workerIdx.set(id, w));
          }

          if (crewUpdates.size > 0) {
            updatedCrew = task.crew.map(m => crewUpdates.get(m.workerId) || m);
            updatedMaxEta = Math.max(...updatedCrew.map(m => m.etaMinutes));
          }

          if (reroutedAny || blockedAny) {
            taskWaitingReason = 'Задержка в пути: пересчёт маршрута / объезд препятствия';
            if (task.waitingReason !== taskWaitingReason) {
              this.toast('Задержка в пути: пересчёт маршрута / объезд препятствия', 6000);
            }
          }

          // Работы могут начаться ТОЛЬКО если ВСЯ бригада реально прибыла на стоянку
          const allReallyArrived = task.crew.length > 0 && task.crew.every(m => workerIdx.get(m.workerId)?.status === 'WORKING_ON_SITE');
          if (allReallyArrived && !crewAwaitingAckAtArrival && (partReady || mccOn)) {
            status = 'WORKING';
            taskWaitingReason = undefined;
            if (mccOn && !mcc) mcc = this.startInspection(task);
          }
        }
        elapsedTransitSec = currentTransitSec + dtSec * simSpeed;
      } else if (status === 'QUEUED' && mcc && (mcc.phase === 'INSPECTING' || mcc.phase === 'FINDING')) {
        // Вызов вернулся в очередь до конца осмотра: новая бригада осматривает заново
        mcc = undefined;
      }

      // Отметки для журнала ТО; вызов, вернувшийся в очередь, их теряет
      // (после осмотра и решения MCC — нет: бригада уже была у борта, и вызов ждёт деталь или замену)
      const requeued = status === 'QUEUED';
      const dropMarks = requeued && mcc?.phase !== 'DECIDED';
      // Сколько вызов прождал без бригады: норматив идёт от вызова, поэтому и после отказа
      // (возврат в очередь) счёт продолжается; с назначением замирает, как и пока вызов ждёт деталь
      const elapsedQueueSec = requeued && !task.partHold
        ? (task.elapsedQueueSec ?? 0) + dtSec * simSpeed
        : task.elapsedQueueSec;
      const arrivedAtSimSec = dropMarks ? undefined : task.arrivedAtSimSec ?? (isAllArrived ? this.simClockSec : undefined);
      const workStartedAtSimSec = dropMarks ? undefined : task.workStartedAtSimSec ?? (status === 'WORKING' ? this.simClockSec : undefined);

      // Оплаченное время: с выезда до конца работ; ночные секунды — по ночному тарифу
      const paying = status === 'WORKING' || status === 'DISPATCHED' || status === 'AWAITING_CLOSE';
      const paidSec = (task.paidSec ?? 0) + (paying ? dtSec * simSpeed : 0);
      const nightPaidSec = (task.nightPaidSec ?? 0) + (paying && this.dayPart === 'NIGHT' ? dtSec * simSpeed : 0);
      const transitProgressPct = status === 'WORKING' || status === 'AWAITING_CLOSE'
        ? 100
        : status === 'DISPATCHED'
          ? calculateTaskTransitProgressPct(task, this.workers)
          : 0;

      return {
        ...task,
        crew: updatedCrew,
        maxEtaMinutes: updatedMaxEta,
        transitProgressPct,
        waitingReason: isAllArrived || status === 'WORKING' || status === 'AWAITING_CLOSE' ? undefined : (taskWaitingReason ?? task.waitingReason),
        arrivedCount: isAllArrived ? task.crew.length : arrivedCount,
        elapsedWorkSec,
        elapsedTransitSec,
        elapsedQueueSec,
        status,
        arrivedAtSimSec,
        workStartedAtSimSec,
        paidSec,
        nightPaidSec,
        ...(mcc ? { mcc } : task.mcc ? { mcc: undefined } : {}),
        ...(closure ? { closure } : {})
      };
    });

    if (completedTaskIds.length === 0) {
      this.tasks = nextTasks;
      this.flushAogRaises();
      return;
    }

    const completedAtSim = this.simClockSec;
    const completedTasks = nextTasks.map(t =>
      completedTaskIds.includes(t.id)
        ? { ...t, status: 'COMPLETED' as const, completedAtSimSec: completedAtSim, completedAtMs: this.now() }
        : t);

    // Все сотрудники, освобождённые завершёнными задачами
    const freedWorkers: Worker[] = [];
    const releasedWithoutPart: string[] = [];
    completedTaskIds.forEach(cId => {
      const closed = nextTasks.find(t => t.id === cId);
      // Отложен по MEL или дефект не подтвердился: деталь не ставили — резерв обратно на склад
      if (closed?.closure) releasedWithoutPart.push(cId);
      else this.parts.completeTask(cId);
      const doneTask = this.tasks.find(t => t.id === cId);
      if (!doneTask) return;
      this.standCooldowns.set(doneTask.standId, completedAtSim);
      const durMin = doneTask.startedAtSimSec != null ? ((completedAtSim - doneTask.startedAtSimSec) / 60).toFixed(1) : null;
      if (closed?.closure === 'DEFERRED') {
        const dd = this.deferredDefects.find(d => d.taskId === cId);
        this.toast(`Стоянка ${doneTask.standLabel}: дефект отложен по MEL${dd ? ` кат. ${dd.mel} до ${new Date(dd.dueAtMs).toLocaleDateString('ru-RU')}` : ''}. Инженеры освобождены.`);
      } else if (closed?.closure === 'NO_FAULT') {
        this.toast(`Стоянка ${doneTask.standLabel}: дефект при осмотре не подтвердился, ВС допущено. Инженеры освобождены.`);
      } else {
        this.toast(`ТО завершено на стоянке ${doneTask.standLabel} (${formatSimClock(completedAtSim, this.shiftStartHour)}). ${durMin ? `Цикл задачи: ${durMin} мин. ` : ''}Инженеры освобождены.`);
      }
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
    const freed = new Map(freedWorkers.map(w => [w.id, this.sendToDuty(w)]));
    this.workers = this.workers.map(w => freed.get(w.id) || w);

    // Сначала в историю, потом из работы: закрытые вызовы, вышедшие за предел, остаются в истории
    this.syncHistoricalTasks(completedTasks);
    this.tasks = trimCompleted(completedTasks);
    releasedWithoutPart.forEach(id => this.parts.releaseTask(id));
    // Бригаде — чем закрыт вызов: «отложен по MEL, вы свободны», а не «работы завершены»
    if (releasedWithoutPart.length > 0) {
      const closureOf = new Map(completedTasks.filter(t => t.closure).map(t => [t.id, t.closure!]));
      this.notifications = this.notifications.map(n => (n.status === 'ACCEPTED' && closureOf.has(n.taskId) ? { ...n, closure: closureOf.get(n.taskId) } : n));
    }
    this.flushAogRaises();
    this.drainQueue();
    this.checkScenarioCompletion();
  }

  // ===========================================================================
  // Действия диспетчерской
  // ===========================================================================

  // ===========================================================================
  // Каталог неисправностей смены
  // ===========================================================================

  /** Совместимость: прежняя команда «добавить тип» пишет в каталог смены */
  private addFaultType(name: string, ata: string, category: CategoryCode) {
    let n = this.faultCatalog.custom.length + 1;
    while (this.faultCatalog.custom.some(f => f.id === `custom_${n}`)) n++;
    this.addCatalogFault({
      id: `custom_${n}`, name, ata, category,
      specialization: 'авиатехник', priority: 'URGENT',
      requiredCrew: [{ categoryCode: category, count: 1 }],
      workSec: 600, part: null, action: 'Проверка по замечанию, неисправность устранена.',
      keywords: `${name.toLowerCase()}, добавлено начальником смены`
    });
  }

  /** Правка действует на новые вызовы; уже созданные хранят свой состав и норматив */
  private setFaultCatalog(faultId: string, patch: FaultPatch) {
    if (!faultId || !patch || typeof patch !== 'object') return;
    const known = this.faultCatalog.overrides[faultId] !== undefined || this.faultCatalog.custom.some(f => f.id === faultId)
      || FAULT_IDS.has(faultId);
    if (!known) return;
    this.faultCatalog = patchFaultCatalog(this.faultCatalog, faultId, patch);
    this.touch();
  }

  private addCatalogFault(input: FaultCatalogEntry) {
    if (!input || typeof input !== 'object') return;
    const clean = normalizeFaultCatalog({ overrides: {}, custom: [input] }).custom[0];
    if (!clean) return;
    if (FAULT_IDS.has(clean.id) || this.faultCatalog.custom.some(f => f.id === clean.id)) return;
    if (this.faultCatalog.custom.some(f => f.name.trim().toLowerCase() === clean.name.trim().toLowerCase())) return;
    this.faultCatalog = { ...this.faultCatalog, custom: [...this.faultCatalog.custom, clean] };
    this.touch();
  }

  /** Скрыть базовую позицию; добавленную — убрать совсем */
  private removeCatalogFault(faultId: string) {
    if (this.faultCatalog.custom.some(f => f.id === faultId)) {
      this.faultCatalog = { ...this.faultCatalog, custom: this.faultCatalog.custom.filter(f => f.id !== faultId) };
    } else if (FAULT_IDS.has(faultId)) {
      this.faultCatalog = patchFaultCatalog(this.faultCatalog, faultId, { hidden: true });
    } else return;
    this.touch();
  }

  /** Сброс одной позиции или всего каталога к исходному */
  private resetFaultCatalog(faultId?: string) {
    if (!faultId) {
      this.faultCatalog = { overrides: {}, custom: [] };
    } else if (this.faultCatalog.custom.some(f => f.id === faultId)) {
      this.faultCatalog = { ...this.faultCatalog, custom: this.faultCatalog.custom.filter(f => f.id !== faultId) };
    } else if (this.faultCatalog.overrides[faultId]) {
      const { [faultId]: _drop, ...overrides } = this.faultCatalog.overrides;
      this.faultCatalog = { ...this.faultCatalog, overrides };
    } else return;
    this.touch();
  }

  /**
   * Состав бригады идущего вызова. Требования меняются у этого вызова; если
   * начальник явно просит пересобрать и бригада ещё едет, она снимается и
   * подбирается заново. Работы у борта не прерываются молча.
   */
  private setTaskRequiredCrew(taskId: string, requiredCrew: CrewRequirement[], rebuild: boolean, reason?: string) {
    const task = this.tasks.find(t => t.id === taskId);
    if (!task || requiredCrew.length === 0) return;
    const crew = requiredCrew.map(r => ({ categoryCode: r.categoryCode, count: Math.max(1, Math.min(20, Math.round(r.count))) }));
    const total = crew.reduce((n, r) => n + r.count, 0);
    const why = reason?.trim() ? `: ${reason.trim().slice(0, 120)}` : '';

    if (rebuild && task.status === 'DISPATCHED') {
      const ids = new Set(task.crew.map(m => m.workerId));
      this.workers = this.workers.map(w => {
        if (!ids.has(w.id)) return w;
        if (w.borrowedVehicleFrom) {
          returnVehicle(w.borrowedVehicleFrom, w.borrowedVehicleKind);
        }
        return {
          ...w,
          status: w.isPatrolPreference ? ('FREE_PATROLLING' as const) : ('FREE_STATIONARY' as const),
          currentTaskId: undefined,
          pathWaypoints: undefined,
          pathSpeedPctPerSimSec: undefined,
          currentSegmentIndex: undefined,
          awaitingAck: false,
          ...(w.borrowedVehicleFrom ? {
            vehicle: (w.ownVehicleParked ? 'APRON_VEHICLE' : 'WALK') as VehicleType,
            borrowedVehicleFrom: undefined,
            borrowedVehicleKind: undefined,
            borrowedVehicleNo: undefined,
            ownVehicleParked: undefined
          } : {})
        };
      });
      this.notifications = this.notifications.map(n => n.taskId === taskId && (n.status === 'SENT' || n.status === 'ACCEPTED')
        ? { ...n, status: 'CANCELLED' as const, respondedAtSimSec: this.simClockSec, closeReason: reason?.trim() ? `пересборка бригады: ${reason.trim()}` : 'пересборка бригады' }
        : n);
      this.tasks = this.tasks.map(t => t.id === taskId ? {
        ...t, status: 'QUEUED' as const, crew: [], arrivedCount: 0, elapsedTransitSec: 0, maxEtaMinutes: 0,
        requiredCrew: crew, waitingReason: `Бригада пересобирается по новому составу (${total} чел.)${why}.`,
        removedWorkers: [...(t.removedWorkers ?? []), ...t.crew.map(m => ({ workerId: m.workerId, workerName: m.workerName, reason: `пересборка бригады${why}`, atSimSec: this.simClockSec }))]
      } : t);
      this.parts.releaseCourierOf(taskId);
      this.toast(`Бригада вызова ${taskId} снята и пересобирается: ${total} чел.${why}.`, 6000);
      this.touch();
      this.drainQueue();
      return;
    }

    this.tasks = this.tasks.map(t => t.id === taskId ? {
      ...t,
      requiredCrew: crew,
      waitingReason: t.status === 'QUEUED'
        ? `Состав бригады изменён начальником смены: ${total} чел.${why}. Идёт подбор.`
        : t.status === 'WORKING'
          ? `Требования к бригаде изменены (${total} чел.)${why}; работы у борта продолжают текущие исполнители.`
          : `Требования изменены (${total} чел.)${why}; бригада в пути продолжает по прежнему расчёту.`
    } : t);
    this.toast(`Состав вызова ${taskId}: ${total} чел.${task.status === 'QUEUED' ? ' — очередь пересматривается.' : ' — текущая бригада не пересчитывается.'}`, 5000);
    this.touch();
    if (task.status === 'QUEUED') this.drainQueue();
  }

  private submitRequest(request: Omit<DefectRequest, 'status' | 'reportedAtSimSec'>) {
    if (this.requests.some(r => r.id === request.id)) return;
    this.requests = [{ ...request, status: 'NEW', reportedAtSimSec: this.simClockSec }, ...this.requests];
    this.touch();
  }

  private decideRequest(requestId: string, decision: Pick<DefectRequest, 'status' | 'taskId' | 'rejectReason'>): boolean {
    const known = this.requests.some(r => r.id === requestId && r.status === 'NEW');
    if (known) this.requests = this.requests.map(r => (r.id === requestId ? { ...r, ...decision, decidedAtSimSec: this.simClockSec } : r));
    return known;
  }

  private rejectRequest(requestId: string, reason: string) {
    if (this.decideRequest(requestId, { status: 'REJECTED', rejectReason: reason })) this.touch();
  }

  private submitTask(newTask: OtoTask) {
    resetTaskTransitProgress(newTask.id);
    if (this.directlyClosedStandReasons().has(newTask.standId)) {
      this.toast(`Стоянка ${newTask.standLabel.replace(/^Стоянка\s*/i, '')} временно закрыта: вызов на неё создать нельзя.`, 6000);
      return;
    }
    // Вызов по заявке создаётся один раз: разобранную заявку повторно не принять
    if (newTask.requestId && !this.decideRequest(newTask.requestId, { status: 'ACCEPTED', taskId: newTask.id })) return;
    // Новый вызов снимает паузу — иначе уведомление не будет подтверждено и бригада не тронется
    this.isPaused = false;
    const queued: OtoTask = {
      ...this.parts.withPart(newTask),
      status: 'QUEUED',
      createdAt: newTask.createdAt || timeOfDay(this.shiftStartHour, this.simClockSec),
      createdAtSimSec: newTask.createdAtSimSec ?? this.simClockSec,
      dayPart: newTask.dayPart ?? this.dayPart,
      // Сообщение экипажа могло поступить раньше: норматив идёт от него
      elapsedQueueSec: newTask.createdAtSimSec != null ? Math.max(0, this.simClockSec - newTask.createdAtSimSec) : 0,
      arrivedCount: 0,
      // Полуавтомат: бригаду одобряет диспетчер; человек, выбранный при создании, — уже его решение
      ...(this.regulation.dispatchMode === 'SEMI' && !newTask.pinnedWorkerId ? { awaitingApproval: true, waitingReason: AWAITING_APPROVAL } : {})
    };
    const { pinnedWorkerId: pinned, ...stored } = queued;
    this.tasks = [stored, ...this.tasks];
    this.syncHistoricalTasks(this.tasks);
    this.touch();
    // Начальник смены выбрал человека сам; занят или ушёл — вызов разбирает ядро как обычно
    if (pinned) this.manuallyAssignTask(stored.id, pinned, true, stored.overrideReason);
    this.drainQueue();

    const check = this.tasks.find(t => t.id === newTask.id);
    if (check?.awaitingApproval) {
      this.toast(`Вызов ${check.id} (${check.priority}) ждёт решения: одобрите бригаду или соберите свою.`);
    } else if (check && check.status === 'DISPATCHED') {
      const where = this.standById.get(check.standId)?.offStand ? `к борту вне стоянки: ${check.standLabel}` : `на стоянку ${check.standLabel}`;
      this.toast(`Задача ${check.id} (${check.priority}) запущена! Инженеры выехали ${where}.`);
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
      if (w.status === 'IN_TRANSIT' || w.status === 'WORKING_ON_SITE') {
        if (w.borrowedVehicleFrom) {
          returnVehicle(w.borrowedVehicleFrom, w.borrowedVehicleKind);
        }
        return {
          ...w,
          status: w.isPatrolPreference ? 'FREE_PATROLLING' : 'FREE_STATIONARY',
          currentTaskId: undefined,
          pathWaypoints: undefined,
          pathSpeedPctPerSimSec: undefined,
          currentSegmentIndex: undefined,
          ...(w.borrowedVehicleFrom ? {
            vehicle: (w.ownVehicleParked ? 'APRON_VEHICLE' : 'WALK') as VehicleType,
            borrowedVehicleFrom: undefined,
            borrowedVehicleKind: undefined,
            borrowedVehicleNo: undefined,
            ownVehicleParked: undefined
          } : {})
        };
      }
      return { ...w, currentTaskId: undefined };
    });
    this.tasks = this.tasks.filter(t => t.id !== taskId);
    resetTaskTransitProgress(taskId);
    this.parts.releaseCourierOf(taskId);
    this.prunePhantoms();                                            // и на паузе: фантом уходит вместе с вызовом
    this.toast(`Задача ${taskId} отменена${why ? `: ${why}` : ''}.`);
    this.touch();
    this.drainQueue();
    this.checkScenarioCompletion();
  }

  /**
   * Сценарий завершён, если все вызовы закрыты и больше нет запланированных шагов
   */
  private checkScenarioCompletion() {
    if (this.scenarioName !== 'Оперативный план' && !this.scenarios.stressActive && this.scenarios.demo === null && this.scenarios.scheduled.length === 0) {
      const hasOpen = this.tasks.some(t => t.status !== 'COMPLETED');
      if (!hasOpen) {
        this.scenarioName = 'Оперативный план';
      }
    }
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
    const raisedBy = by === 'ENGINEER' ? (worker?.name ?? 'инженер') : by === 'MCC' ? 'MCC' : 'диспетчер';
    this.notifications = this.notifications.map(n => {
      if (n.taskId !== taskId || (n.status !== 'SENT' && n.status !== 'ACCEPTED')) return n;
      if (!raised) return { ...n, priority, aogRaisedAtSimSec: undefined, aogRaisedBy: undefined };
      // Принявшим вызов — пометка «стал AOG» (по ней звучит тревога); объявившему инженеру — нет
      const notice = n.status === 'ACCEPTED' && n.workerId !== workerId ? { aogRaisedAtSimSec: now, aogRaisedBy: raisedBy } : {};
      return { ...n, priority, ...(n.status === 'SENT' ? { sentAtSimSec: now } : {}), ...notice };
    });

    const stand = task.standLabel.replace(/^Стоянка\s*/i, '');
    const who = by === 'ENGINEER' ? `инженер${worker ? ` ${worker.name}` : ''}` : by === 'MCC' ? 'решение MCC' : 'диспетчер';
    this.emit({ type: 'alert', kind: 'PRIORITY_CHANGED', simSec: now, taskId, standLabel: task.standLabel, from, to: priority, by, workerName: change.workerName });
    this.toast(raised
      ? `AOG на стоянке ${stand}: объявил ${who}. Очередь и назначения пересчитаны.`
      : `AOG на стоянке ${stand} снят (${who}): приоритет ${priority === 'URGENT' ? 'срочный' : 'плановый'}.`, 6000);
    this.touch();
    this.drainQueue();
  }

  // ===========================================================================
  // Осмотр и решение MCC (services/mcc.ts)
  // ===========================================================================

  /** Бригада у борта начинает с осмотра: первая часть работ по регламенту */
  private startInspection(task: OtoTask): MccReview {
    const target = task.targetWorkSec || 40;
    const inspectSec = Math.max(1, Math.min(target, Math.round((target * this.regulation.mccInspectPct) / 100)));
    return { phase: 'INSPECTING', inspectSec, waitSec: 0 };
  }

  /** В бригаде есть инженер с телефоном: что нашёл, сообщает он сам */
  private hasPhoneCrew(task: OtoTask, workerIdx: Map<string, Worker>): boolean {
    return task.crew.some(m => this.manualAck.has(m.workerId) || !!workerIdx.get(m.workerId)?.externalAck);
  }

  /**
   * Один шаг работ под решением MCC: осмотр, ожидание находки и решения, устранение.
   * Ожидание людей считается в реальных секундах (dtSec), работы — по часам модели (rate).
   */
  private stepMcc(task: OtoTask, m0: MccReview, rate: number, dtSec: number, partReady: boolean, mccOn: boolean, workerIdx: Map<string, Worker>): { mcc: MccReview; elapsedWorkSec: number; closure?: TaskClosure; done: boolean } {
    const target = task.targetWorkSec || 40;
    let m = m0;
    let w = task.elapsedWorkSec || 0;
    let closure: TaskClosure | undefined;
    let progressed = false;
    // MCC выключили в регламенте посреди работ: дефект устраняют, как без MCC
    if (!mccOn && m.phase !== 'DECIDED') m = { ...m, phase: 'DECIDED', decision: 'RECTIFY', decidedBy: 'regulation', decidedAtSimSec: this.simClockSec };

    if (m.phase === 'INSPECTING') {
      w = Math.max(w, Math.min(w + rate, m.inspectSec));
      progressed = true;
      if (w >= m.inspectSec) {
        if (this.hasPhoneCrew(task, workerIdx)) {
          m = { ...m, phase: 'FINDING', waitSec: 0 };
        } else {
          ({ mcc: m, closure } = this.applyFinding(task, m, task.scriptedFinding ?? 'CONFIRMED', 'auto'));
        }
      }
    } else if (m.phase === 'FINDING') {
      m = { ...m, waitSec: m.waitSec + dtSec };
      if (m.waitSec >= MCC_FINDING_SEC) ({ mcc: m, closure } = this.applyFinding(task, m, 'CONFIRMED', 'timeout'));
    } else if (m.phase === 'PENDING') {
      m = { ...m, waitSec: m.waitSec + dtSec };
      if (m.waitSec >= this.regulation.mccDecisionSec) {
        m = { ...m, phase: 'DECIDED', decision: 'RECTIFY', decidedBy: 'timeout', decidedAtSimSec: this.simClockSec };
        this.toast(`Нет решения MCC по стоянке ${task.standLabel.replace(/^Стоянка\s*/i, '')}: дефект устраняют.`, 5000);
      }
    }

    if (closure) return { mcc: m, elapsedWorkSec: Math.max(w, target), closure, done: true };
    if (m.phase === 'DECIDED' && !progressed && partReady) w += rate;
    return { mcc: m, elapsedWorkSec: w, done: m.phase === 'DECIDED' && partReady && w >= target };
  }

  /**
   * Инженер сообщил, что нашёл. Устранить на месте, AOG и «не подтвердился» — решает сам;
   * отложить по MEL предлагает система, решает MCC (начальник смены), а без решения — устраняют.
   */
  private applyFinding(task: OtoTask, m: MccReview, finding: MccFinding, by: string, note?: string): { mcc: MccReview; closure?: TaskClosure } {
    const now = this.simClockSec;
    const partMin = partRemainingMin(task, now, this.parts.partReady(task));
    const proposal = proposeMccDecision(task, finding, partMin, this.regulation.mccDeferPartMin);
    const base: MccReview = { ...m, finding, findingBy: by, findingAtSimSec: now, ...(note ? { findingNote: note } : {}), proposal, waitSec: 0 };
    const stand = task.standLabel.replace(/^Стоянка\s*/i, '');
    if (proposal.decision === 'DEFER') {
      this.toast(`Нужно решение MCC — стоянка ${stand}: ${proposal.reason}.`, 7000);
      return { mcc: { ...base, phase: 'PENDING' } };
    }
    const decided: MccReview = { ...base, phase: 'DECIDED', decision: proposal.decision, decidedBy: 'engineer', decidedAtSimSec: now };
    if (proposal.decision === 'AOG') {
      const engineer = by !== 'auto' && by !== 'timeout' && by !== 'desk' ? by : task.crew[0]?.workerId;
      this.pendingAogRaise.push({ taskId: task.id, workerId: engineer, by: 'ENGINEER' });
    }
    return proposal.decision === 'NO_FAULT' ? { mcc: decided, closure: 'NO_FAULT' } : { mcc: decided };
  }

  /** AOG, объявленный при осмотре или решением MCC: тем же путём, что и кнопкой */
  private flushAogRaises() {
    if (this.pendingAogRaise.length === 0) return;
    const list = this.pendingAogRaise;
    this.pendingAogRaise = [];
    for (const r of list) this.setTaskPriority(r.taskId, 'AOG', r.by, r.workerId);
  }

  /** Находка инженера с телефона (или из внешней системы): можно и до конца осмотра */
  private mccFinding(cmd: { taskId: string; finding: MccFinding; workerId?: string; note?: string; melCategory?: MelCategory; dueDays?: number }) {
    const task = this.tasks.find(t => t.id === cmd.taskId);
    const m = task?.mcc;
    if (!task || task.status !== 'WORKING' || !m || (m.phase !== 'INSPECTING' && m.phase !== 'FINDING')) return;
    if (cmd.workerId && !task.crew.some(c => c.workerId === cmd.workerId)) return;
    const note = cmd.note?.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200) || undefined;
    const elapsedWorkSec = Math.max(task.elapsedWorkSec || 0, m.inspectSec);
    let taskForFinding = { ...task, elapsedWorkSec };
    if (cmd.melCategory && cmd.finding === 'CONFIRMED' && task.priority !== 'AOG') {
      const hasPriorAtlb = !!task.tailNumber && !!task.ata && this.deferredDefects.some(d => d.tailNumber === task.tailNumber && d.ata === task.ata);
      if (hasPriorAtlb) {
        this.toast(`ATLB ${task.tailNumber}: по ATA ${task.ata} уже есть отложенный дефект — повторная отсрочка по MEL запрещена.`, 6000);
      } else {
        taskForFinding = { ...taskForFinding, mel: cmd.melCategory };
      }
    }
    const r = this.applyFinding(taskForFinding, m, cmd.finding, cmd.workerId ?? 'desk', note);
    // Если инженер явно запросил отсрочку по MEL и она допустима по ATLB/AOG — передаём на подпись MCC
    const nextMcc = cmd.melCategory && taskForFinding.mel && task.priority !== 'AOG' && r.mcc.phase === 'DECIDED' && r.mcc.decision === 'RECTIFY'
      ? { ...r.mcc, phase: 'PENDING' as const, decision: undefined, decidedBy: undefined, decidedAtSimSec: undefined, proposal: { decision: 'DEFER' as const, reason: `Инженер запросил отсрочку по MEL кат. ${cmd.melCategory}${cmd.dueDays ? ` (${cmd.dueDays} сут)` : ''}` } }
      : r.mcc;
    this.tasks = this.tasks.map(t => (t.id === task.id ? { ...t, mel: taskForFinding.mel, elapsedWorkSec, mcc: nextMcc, ...(r.closure ? { closure: r.closure } : {}) } : t));
    this.syncHistoricalTasks(this.tasks.filter(t => t.id === task.id));
    this.flushAogRaises();
    this.touch();
  }

  /** Решение MCC: устранить, отложить по MEL (запись об отложенном дефекте), AOG, не подтвердился */
  private mccDecision(cmd: { taskId: string; by?: string } & MccDecisionInput) {
    const task = this.tasks.find(t => t.id === cmd.taskId);
    if (mccDecisionError(task, cmd) || !task?.mcc) return;
    const now = this.simClockSec;
    const by = cmd.by?.trim() || 'MCC';
    const comment = cmd.comment?.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200) || undefined;
    let mcc: MccReview = { ...task.mcc, phase: 'DECIDED', decision: cmd.decision, decidedBy: by, decidedAtSimSec: now, waitSec: 0, ...(comment ? { comment } : {}) };
    let closure: TaskClosure | undefined;
    if (cmd.decision === 'DEFER' && task.mel) {
      const dueAtMs = melDueAtMs(task.mel, this.now(), cmd.dueDays) ?? this.now();
      const melRef = cmd.melRef?.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 40) || defaultMelRef(task);
      const procedures = { m: cmd.procedures?.m === true, o: cmd.procedures?.o === true };
      const placard = cmd.placard === true;
      const partName = task.partPlan?.partName ?? task.part?.name;
      mcc = { ...mcc, melRef, procedures, placard, dueAtMs, ...(partName ? { partName } : {}) };
      this.deferredSeq += 1;
      const record: DeferredDefect = {
        id: `DD-${String(this.deferredSeq).padStart(4, '0')}`, taskId: task.id, aircraftType: task.aircraftType, standLabel: task.standLabel,
        defectLabel: task.defectLabel || task.categoryLabel, mel: task.mel, melRef, procedures, placard, openedAtSimSec: now, openedAtMs: this.now(), dueAtMs, decidedBy: by,
        ...(task.tailNumber ? { tailNumber: task.tailNumber } : {}), ...(task.faultId ? { faultId: task.faultId } : {}), ...(task.ata ? { ata: task.ata } : {}),
        ...(partName ? { partName } : {}), ...(comment ? { comment } : {})
      };
      this.deferredDefects = [...this.deferredDefects, record].slice(-200);
      // При технической процедуре (M) инженер выполняет её на борту до закрытия (CRS); при (O) — закрывается сразу
      closure = procedures.m ? undefined : 'DEFERRED';
      if (procedures.m) {
        this.toast(`MEL кат. ${task.mel} (${melRef}): требуется выполнение процедуры (M) на борту.`, 5000);
      }
    } else if (cmd.decision === 'NO_FAULT') {
      closure = 'NO_FAULT';
    } else if (cmd.decision === 'AOG') {
      this.pendingAogRaise.push({ taskId: task.id, by: 'MCC' });
    } else {
      this.toast(`Решение MCC по стоянке ${task.standLabel.replace(/^Стоянка\s*/i, '')}: ${MCC_DECISION_LABEL[cmd.decision].toLowerCase()}.`, 5000);
    }
    this.tasks = this.tasks.map(t => (t.id === task.id ? { ...t, mcc, ...(closure ? { closure } : {}) } : t));
    this.syncHistoricalTasks(this.tasks.filter(t => t.id === task.id));
    this.flushAogRaises();
    this.touch();
  }

  /**
   * Полуавтомат: диспетчер одобрил бригаду в конструкторе. Каждый выбранный назначается как при ручном
   * назначении (маршрут, машина пула, деталь); кого назначить не удалось (занят, нет маршрута) — пропускается.
   * Никого не удалось или список пуст — вызов отдаётся ядру, как в автомате: смена не стоит.
   */
  private approveCrew(taskId: string, workerIds: string[], edited: boolean, by: string, device?: string, walkWorkerIds?: string[]) {
    const task = this.tasks.find(t => t.id === taskId);
    if (!task || (task.status !== 'QUEUED' && task.status !== 'DISPATCHED')) return;
    const ids = [...new Set(workerIds)].slice(0, 20);
    const walkSet = new Set(walkWorkerIds ?? []);
    const reason = edited ? `Выбор диспетчера (${by})` : undefined;
    if (task.status === 'DISPATCHED' && task.crew.length > 0) {
      this.declineAssignment(taskId, task.crew[0].workerId, reason || 'Переназначение бригады', true, true);
    }
    this.tasks = this.tasks.map(t => (t.id === taskId ? { ...t, awaitingApproval: undefined, waitingReason: undefined } : t));
    for (const id of ids) this.manuallyAssignTask(taskId, id, true, reason, walkSet.has(id));
    const after = this.tasks.find(t => t.id === taskId);
    const crewSize = after?.crew.length ?? 0;
    this.tasks = this.tasks.map(t => (t.id === taskId ? { ...t, approval: { by, ...(device ? { device } : {}), atSimSec: this.simClockSec, edited, crewSize } } : t));
    if (crewSize > 0) {
      const names = after!.crew.map(m => m.workerName).join(', ');
      this.toast(`Вызов ${taskId} одобрен${edited ? ' с правками' : ''}: ${names} — на ${after!.standLabel}.`);
    } else {
      this.toast(ids.length ? `Вызов ${taskId}: выбранные заняты, бригаду подберёт система.` : `Вызов ${taskId} передан системе.`, 5000);
    }
    this.touch();
    this.drainQueue();
  }

  /**
   * Варианты для конструктора бригады: что предлагает система (полный состав, как отправила бы в автомате)
   * и все свободные сотрудники с допуском к этому вызову по времени прибытия. Состояние не меняется.
   */
  crewOptions(taskId: string): CrewOptions | null {
    this.enter();
    const task = this.tasks.find(t => t.id === taskId);
    const stand = task ? this.standById.get(task.standId) : undefined;
    if (!task || !stand || task.status === 'COMPLETED') return null;
    const others = this.tasks.filter(t => t.id !== taskId && !t.awaitingApproval);
    const saved = this.tasks;
    let proposal: TaskCrewMember[] = [];
    let waitingReason: string | undefined;
    try {
      this.tasks = others;
      const preview = this.previewDispatch({ ...task, awaitingApproval: undefined });
      proposal = preview.crew;
      waitingReason = preview.waitingReason;
    } finally {
      this.tasks = saved;
    }
    this.enter();
    const poolSnapshot = snapshotVehiclePool();
    try {
      const need = task.requiredCrew?.length ? task.requiredCrew : [{ categoryCode: task.categoryCode, count: 1 }];
      const aircraft = task.aircraftType || stand.aircraftType;
      const workers: CrewOption[] = [];
      for (const w of this.dispatchableWorkers()) {
        if (w.status !== 'FREE_STATIONARY' && w.status !== 'FREE_PATROLLING' && w.status !== 'RETURNING_TO_BASE') continue;
        if (w.offShift || w.emergencyShelter) continue;
        const fits = need.filter(r => canServe(w, r.categoryCode, aircraft)).map(r => r.categoryCode);
        const m = this.calculateEta(w, stand, undefined, undefined, task.requiredVehicle);
        if (!Number.isFinite(m.etaMinutes) || m.waypoints.length === 0) continue;
        workers.push({ workerId: w.id, workerName: w.name, categoryCode: w.categoryCode, etaMinutes: m.etaMinutes, vehicleLabel: m.vehicleLabel, fits: [...new Set(fits)] });
      }
      workers.sort((a, b) => Number(b.fits.length > 0) - Number(a.fits.length > 0) || a.etaMinutes - b.etaMinutes);
      return { taskId, need, proposal: proposal.map(m => m.workerId), waitingReason, workers, slaMinutes: task.slaLimitMinutes ?? this.regulation.slaMinutes };
    } finally {
      restoreVehiclePool(poolSnapshot);
    }
  }

  private manuallyAssignTask(taskId: string, workerId: string, quiet = false, reason?: string, forceWalk = false) {
    const task = this.tasks.find(t => t.id === taskId);
    const worker = this.workers.find(w => w.id === workerId);
    const stand = task ? this.standById.get(task.standId) : undefined;
    if (!task || !worker || !stand) return;
    // ЧС: из укрытия до отбоя никого не отправляют, вызов в зоне ждёт отбоя
    if (worker.emergencyShelter || task.emergencyHold) {
      this.toast(worker.emergencyShelter ? `${worker.name} в укрытии ${worker.emergencyShelter}: назначить можно после отбоя ЧС.` : `Вызов ${task.id} на паузе ЧС: назначить можно после отбоя.`, 5000);
      return;
    }
    // В очередь — назначить бригаду, в путь — усилить едущую бригаду ещё одним исполнителем
    const running = task.status === 'DISPATCHED';
    if (!running && task.status !== 'QUEUED') return;
    if (task.crew.some(m => m.workerId === workerId)) return;
    if (worker.status !== 'FREE_STATIONARY' && worker.status !== 'FREE_PATROLLING') return;
    if (worker.offShift) return;

    const member = this.calculateEta(worker, stand, undefined, undefined, task.requiredVehicle, forceWalk);
    if (!Number.isFinite(member.etaMinutes) || member.waypoints.length === 0) {
      this.toast(`Для задачи ${task.id} нет доступного маршрута до ${task.standLabel}.`);
      return;
    }
    // Маршрут через автопарк: машина берётся из пула и получает позывной, как при назначении ядром
    let carried: Partial<Worker> = forceWalk ? { vehicle: 'WALK' as const } : {};
    if (!forceWalk && member.viaParkingId && takeVehicle(member.viaParkingId, task.requiredVehicle)) {
      if (worker.borrowedVehicleFrom) returnVehicle(worker.borrowedVehicleFrom, worker.borrowedVehicleKind);
      carried = {
        vehicle: worker.vehicle, borrowedVehicleFrom: member.viaParkingId, borrowedVehicleKind: task.requiredVehicle,
        borrowedVehicleNo: nextVehicleNo(this.workers.filter(x => x.id !== workerId), member.viaParkingId, task.requiredVehicle),
        ownVehicleParked: worker.borrowedVehicleFrom ? worker.ownVehicleParked : worker.vehicle === 'APRON_VEHICLE'
      };
    }
    this.workers = this.workers.map(w => w.id === workerId ? {
      ...worker,
      ...carried,
      carAtMtk: carAtMtkAfter(worker.carAtMtk, member),
      status: 'IN_TRANSIT' as const,
      currentTaskId: task.id,
      pathWaypoints: member.waypoints,
      pathSpeedPctPerSimSec: pathSpeedFor(member),
      currentSegmentIndex: 0,
      dispatchedCount: (worker.dispatchedCount || 0) + 1
    } : w);
    const crew = running ? [...task.crew, member] : [member];
    this.tasks = this.tasks.map(t => t.id === taskId ? {
      ...task,
      status: 'DISPATCHED' as const,
      crew,
      arrivedCount: running ? task.arrivedCount : 0,
      maxEtaMinutes: Math.max(...crew.map(m => m.etaMinutes)),
      waitingReason: undefined,
      ...(reason ? { overrideReason: reason } : {}),
      startedAtSimSec: task.startedAtSimSec ?? this.simClockSec
    } : t);
    // Деталь к вызову: тот же план доставки, что после назначения ядром — иначе работы не начались бы
    this.parts.planLogistics();
    if (!quiet) this.toast(running
      ? `Ручное усиление: ${worker.name} направлен на ${task.standLabel}, бригада — ${crew.length} чел.`
      : `Ручное назначение: ${worker.name} направлен на ${task.standLabel}.`);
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

  /** Пауза / возобновление движения агента без сброса маршрута (п. 3.1 ТЗ ИТ-2026) */
  private toggleWorkerMovementPause(workerId: string, paused?: boolean) {
    const w = this.workers.find(v => v.id === workerId);
    if (!w) return;
    const nextPaused = paused !== undefined ? paused : !w.movementPaused;
    this.workers = this.workers.map(v => v.id === workerId ? { ...v, movementPaused: nextPaused } : v);
    this.toast(`${w.name}: движение ${nextPaused ? 'поставлено на паузу' : 'возобновлено'}.`, 4000);
    this.touch();
  }

  /** Изменение таймера заявки: сократить время или ускорить (п. 3.2 ТЗ ИТ-2026) */
  private adjustTaskTimer(taskId: string, deltaSec?: number, setRemainingSec?: number) {
    const task = this.tasks.find(t => t.id === taskId);
    if (!task || task.status === 'COMPLETED') return;
    if (setRemainingSec !== undefined) {
      const target = task.targetWorkSec || 120;
      task.elapsedWorkSec = Math.max(0, target - setRemainingSec);
      if (setRemainingSec <= 0) {
        task.elapsedWorkSec = target;
        this.finishWork(taskId);
        return;
      }
    } else if (deltaSec !== undefined) {
      task.elapsedWorkSec = Math.max(0, (task.elapsedWorkSec || 0) + deltaSec);
    }
    this.toast(`Таймер заявки ${task.defectLabel || task.id} изменён.`, 3000);
    this.touch();
  }

  private updateWorker(workerId: string, updates: Partial<Worker>) {
    // Снять со смены можно только того, кто не на вызове; патрульный останавливается, вернувшись — идёт дальше
    if (updates.offShift && this.workers.find(w => w.id === workerId)?.currentTaskId) {
      this.toast('Сотрудник на вызове: снять со смены можно, когда он освободится.');
      return;
    }
    const shiftMove = (w: Worker): Partial<Worker> => {
      if (updates.offShift === undefined || updates.offShift === !!w.offShift) return {};
      if (updates.offShift) return w.status === 'FREE_PATROLLING' ? { status: 'FREE_STATIONARY', homingToBase: undefined, pathWaypoints: undefined, pathSpeedPctPerSimSec: undefined, currentSegmentIndex: undefined } : {};
      return w.isPatrolPreference && w.status === 'FREE_STATIONARY' ? { status: 'FREE_PATROLLING' } : {};
    };
    this.workers = this.workers.map(w => w.id === workerId ? { ...w, ...updates, ...shiftMove(w) } : w);
    // Принятый вручную: анкета в составе тоже меняется, иначе после пересборки смены правка пропала бы
    const { name, fullName, position, phone, categoryCode, category, baseId, vehicle, ratings, walkKmH } = updates;
    const profile = Object.fromEntries(Object.entries({ name, fullName, position, phone, categoryCode, category, baseId, vehicle, ratings, walkKmH }).filter(([, v]) => v !== undefined));
    this.roster = { ...this.roster, added: this.roster.added.map(w => (w.id === workerId ? { ...w, ...profile } : w)) };
    this.toast(`Параметры специалиста ${workerId} сохранены.`);
    this.touch();
    // Вернулся на смену или получил допуск: вызов из очереди может уйти к нему сразу
    if (updates.offShift === false || updates.ratings) this.drainQueue();
  }

  /** Принять на смену по анкете: встаёт на свою базу свободным и сразу может получить вызов из очереди */
  private addWorker(input: NewWorkerInput) {
    const error = validateNewWorker(input, this.activeFacilities);
    if (error) { this.toast(`Сотрудник не принят: ${error}`, 6000); return; }
    let hire: Worker;
    try {
      hire = buildHire(input, this.activeFacilities, this.workers.map(w => w.id));
    } catch (e) {
      this.toast(`Сотрудник не принят: ${(e as Error).message}`, 6000);
      return;
    }
    this.workers = [...this.workers, hire];
    this.roster = { ...this.roster, added: [...this.roster.added, hire], removed: this.roster.removed.filter(id => id !== hire.id) };
    const base = this.activeFacilities.find(f => f.id === hire.baseId);
    this.toast(`На смену принят ${hire.fullName ?? hire.name} (${hire.categoryCode}, ${hire.position}) — ${base?.code ?? hire.baseId}.`);
    this.touch();
    this.drainQueue();
  }

  /**
   * Новый регламент: норматив и длительность ремонта — для новых вызовов, правила
   * назначения и ожидание ответа — со следующего цикла подбора. Очередь сразу
   * пересматривается: при другом приоритете или нормативе ждущие могут уйти в работу.
   */
  private setRegulation(next: Partial<Regulation>) {
    const prev = this.regulation;
    this.regulation = normalizeRegulation({ ...prev, ...next });
    activateRegulation(this.regulation);
    const changes = describeRegulationChanges(prev, this.regulation);
    if (changes.length === 0) return;
    if (prev.walkKmH !== this.regulation.walkKmH || prev.vehicleKmH !== this.regulation.vehicleKmH) this.applyEnvironment();
    // В автомат: ждущие одобрения вызовы разбирает ядро
    if (this.regulation.dispatchMode === 'AUTO' && this.tasks.some(t => t.awaitingApproval)) {
      this.tasks = this.tasks.map(t => (t.awaitingApproval ? { ...t, awaitingApproval: undefined, waitingReason: undefined } : t));
    }
    this.toast(`Регламент изменён. ${changes.join('; ')}.`, 6000);
    this.touch();
    this.drainQueue();
  }

  /** Снять со смены: только свободного — у занятого есть вызов, его сначала снимают с вызова */
  private removeWorker(workerId: string) {
    const w = this.workers.find(x => x.id === workerId);
    if (!w) return;
    if (!canRemove(w)) { this.toast(`${w.name} сейчас на вызове: сначала снимите его с вызова, затем со смены.`, 6000); return; }
    this.workers = this.workers.filter(x => x.id !== workerId);
    const added = this.roster.added.some(x => x.id === workerId);
    this.roster = added
      ? { ...this.roster, added: this.roster.added.filter(x => x.id !== workerId) }
      : { ...this.roster, removed: [...this.roster.removed, workerId] };
    if (this.manualAck.has(workerId)) this.manualAck = new Set([...this.manualAck].filter(id => id !== workerId));
    this.toast(`${w.fullName ?? w.name} снят со смены.`);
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


  /** Парк смены: новые вместимости, занятые машины остаются в рейсах */
  private setVehiclePark(parkings: { id: string; capacity?: number; kinds?: Partial<Record<VehicleKind, number>> }[]) {
    if (!Array.isArray(parkings) || parkings.length === 0) return;
    setVehicleParkShape(parkings);
    this.toast('Парк смены обновлён: свободные машины и спецтехника пересчитаны по автопаркам.', 5000);
    this.touch();
  }

  /** Что логистике ЗИП видно из смены и что ей можно менять */
  private partsHost(): PartsHost {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const e = this;
    return {
      get isCustomMode() { return e.isCustomMode; },
      get tasks() { return e.tasks; },
      set tasks(v) { e.tasks = v; },
      get workers() { return e.workers; },
      set workers(v) { e.workers = v; },
      get couriers() { return e.couriers; },
      set couriers(v) { e.couriers = v; },
      get stock() { return e.partsStock; },
      set stock(v) { e.partsStock = v; },
      get notifications() { return e.notifications; },
      set notifications(v) { e.notifications = v; },
      get standById() { return e.standById; },
      get simClockSec() { return e.simClockSec; },
      get simSpeed() { return e.simSpeed; },
      get shiftStartHour() { return e.shiftStartHour; },
      calculateEta: (w, st) => e.calculateEta(w, st),
      emit: ev => e.emit(ev),
      toast: (message, durationMs) => e.toast(message, durationMs),
      touch: () => e.touch()
    };
  }

  /** Что сценариям видно из смены и что им можно делать: только через ядро */
  private scenarioHost(): ScenarioHost {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const e = this;
    return {
      get simClockSec() { return e.simClockSec; },
      get simSpeed() { return e.simSpeed; },
      get tasks() { return e.tasks; },
      set tasks(v) { e.tasks = v; },
      get workers() { return e.workers; },
      get notifications() { return e.notifications; },
      get manualAck() { return e.manualAck; },
      // Сценарии и поток не создают вызовов на закрытых стоянках
      get activeStands() { return e.openStands(); },
      get standById() { return e.standById; },
      get isCustomMode() { return e.isCustomMode; },
      get airfieldMode() { return e.airfieldMode; },
      get allHistoricalTasks() { return e.allHistoricalTasks; },
      get standCooldowns() { return e.standCooldowns; },
      get dayPart() { return e.dayPart; },
      get scenarioName() { return e.scenarioName; },
      set scenarioName(v) { e.scenarioName = v; },
      get shiftCounts() { return e.shiftCounts; },
      set shiftCounts(v) { e.shiftCounts = v; },
      get isPaused() { return e.isPaused; },
      set isPaused(v) { e.isPaused = v; },
      now: () => e.now(),
      rand: () => e.rand(),
      toast: (message, durationMs) => e.toast(message, durationMs),
      touch: () => e.touch(),
      dispatch: cmd => e.dispatch(cmd),
      calculateEta: (w, st) => e.calculateEta(w, st),
      submitTask: task => e.submitTask(task),
      insertTask: (task, assignTo) => e.insertTask(task, assignTo),
      cancelTask: (taskId, reason) => e.cancelTask(taskId, reason),
      archiveCurrentTasks: () => e.archiveCurrentTasks(),
      resetShiftToOptimal: showToast => e.resetShiftToOptimal(showToast),
      applyWeather: mode => e.applyWeather(mode),
      applyShiftConfig: (b1, b2, catA, vehicles, couriers) => e.applyShiftConfig(b1, b2, catA, vehicles, couriers),
      setTimeOfDay: hour => e.setTimeOfDay(hour),
      syncHistoricalTasks: list => e.syncHistoricalTasks(list),
      drainQueue: () => e.drainQueue(),
      clearClosures: () => { e.closures = []; e.syncClosures(); },
      clearEmergency: () => { if (e.emergency) e.clearEmergency(); }
    };
  }

  /** Вставка вызова в очередь и немедленное назначение */
  private insertTask(task: OtoTask, assignTo?: string) {
    resetTaskTransitProgress(task.id);
    const queued: OtoTask = {
      ...this.parts.withPart(task),
      status: 'QUEUED',
      createdAt: task.createdAt || timeOfDay(this.shiftStartHour, this.simClockSec),
      createdAtSimSec: task.createdAtSimSec ?? this.simClockSec,
      dayPart: task.dayPart ?? this.dayPart,
      ...(this.regulation.dispatchMode === 'SEMI' && !assignTo ? { awaitingApproval: true, waitingReason: AWAITING_APPROVAL } : {})
    };
    this.tasks = [queued, ...this.tasks];
    this.syncHistoricalTasks(this.tasks);
    this.touch();
    // Показ: вызов сразу назначается выбранному сотруднику, как ручное назначение диспетчером
    if (assignTo) this.manuallyAssignTask(queued.id, assignTo, true);
    this.drainQueue();
  }


  /** Смена на базах, вызовы и аналитика очищены */
  private resetShiftToOptimal(showToast: boolean) {
    if (this.airfieldMode === 'VDNKH') {
      this.shiftCounts = { b1: 4, b2: 1, catA: 2, vehicles: 3 };
    }
    const { b1, b2, catA } = this.shiftCounts;
    // Новая смена на базах: перекличка прежних людей больше ни о ком
    this.emergency = null;
    this.workers = this.spawnShift();
    this.archiveCurrentTasks();
    // Вызовы смены очищены — и отложенные по ним дефекты: показ начинается с чистых бортов
    this.deferredDefects = [];
    this.pendingAogRaise = [];
    this.stats = [];
    this.roi = { ...ZERO_ROI };
    this.restartClock();
    this.scenarios.clearFlow();
    this.applyWeather('CLEAR');
    this.touch();
    if (showToast) this.toast(`Сброс: ${b1 + b2 + catA} инженеров на базах ПТО, все вызовы очищены.`);
  }

  private syncHistoricalTasks(list: OtoTask[]) {
    if (list.length === 0) return;
    const map = new Map<string, OtoTask>();
    this.allHistoricalTasks.forEach(t => map.set(t.id, t));
    list.forEach(t => map.set(t.id, t));
    this.allHistoricalTasks = compactHistory(Array.from(map.values()));
  }

  private archiveCurrentTasks() {
    if (this.tasks.length > 0) {
      this.syncHistoricalTasks(this.tasks);
      const aMap = new Map<string, OtoTask>();
      this.archivedTasks.forEach(t => aMap.set(t.id, t));
      this.tasks.forEach(t => aMap.set(t.id, t));
      this.archivedTasks = compactHistory(Array.from(aMap.values()));
    }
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
    this.requests = [];
    this.notifications = [];
    this.pendingAogRaise = [];
    this.couriers = this.spawnCouriersForAirfield();
    this.partsStock = emptyPartsStock();
  }

}
