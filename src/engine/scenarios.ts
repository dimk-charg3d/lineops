/**
 * ============================================================================
 * СЦЕНАРИИ СМЕНЫ
 * ----------------------------------------------------------------------------
 * Готовые ситуации для проверки и показа: обычный вызов, серия, AOG, дефицит
 * людей, снегопад, ночь, поток вызовов, «Показ с телефоном» по шагам.
 * Сценарий только создаёт вызовы и меняет условия — назначает их то же ядро,
 * что и в работе. С ядром смены сценарии говорят через ScenarioHost.
 * ============================================================================
 */
import { siblingAircraftType, canServe } from '../core/qualification';
import { Worker, OtoTask, TaskPriority, TaskCrewMember, CategoryCode, WeatherMode, DayPart, Stand, CrewNotification, Facility, AirfieldMode } from '../types/index';
import { DEFECT_TYPES, SVO_STAND_GROUPS } from '../constants/index';
import { callCounts, computeStandHeat, heatWeight } from '../services/standHeat';
import { buildCallTask } from '../services/callFactory';
import { calculateWorkerViaPointEta } from '../services/dijkstra';
import { makeNotification } from '../services/crewNotifications';
import { pathSpeedFor } from '../core/dispatcher';
import { activePartsStores, partsStoreLabel } from '../services/partsLogistics';
import { getParkingsWithVehicles } from '../services/vehiclePool';
import { DemoState, EngineCommand, SCENARIO_NAMES, ShiftCounts } from './types';

/** Что сценариям нужно от ядра смены: состояние для чтения и действия, которые проходят через ядро */
export interface ScenarioHost {
  readonly simClockSec: number;
  readonly simSpeed: number;
  tasks: OtoTask[];
  readonly workers: Worker[];
  readonly notifications: CrewNotification[];
  readonly manualAck: ReadonlySet<string>;
  readonly activeStands: Stand[];
  readonly standById: Map<string, Stand>;
  readonly isCustomMode: boolean;
  readonly airfieldMode?: AirfieldMode;
  readonly allHistoricalTasks: OtoTask[];
  readonly standCooldowns: Map<string, number>;
  readonly dayPart: DayPart;
  scenarioName: string;
  shiftCounts: ShiftCounts;
  isPaused: boolean;
  readonly activeFacilities?: readonly Facility[];
  now(): number;
  rand(): number;
  toast(message: string, durationMs?: number): void;
  touch(): void;
  dispatch(cmd: EngineCommand): void;
  calculateEta(w: Worker, s: Stand): TaskCrewMember;
  submitTask(task: OtoTask): void;
  insertTask(task: OtoTask, assignTo?: string): void;
  cancelTask(taskId: string, reason?: string): void;
  archiveCurrentTasks(): void;
  resetShiftToOptimal(showToast: boolean): void;
  applyWeather(mode: WeatherMode): void;
  applyShiftConfig(b1: number, b2: number, catA: number, vehicles: number, couriers?: number): void;
  setTimeOfDay(hour: number): void;
  syncHistoricalTasks(list: OtoTask[]): void;
  drainQueue(): void;
  /** Сценарий начинается с открытых дорог и стоянок */
  clearClosures(): void;
  /** Снять действующую ЧС без отбоя в журнал: сценарий начинается с чистого листа */
  clearEmergency(): void;
}

/**
 * Режим «Поток вызовов»: не все стоянки сразу, а ровный реалистичный поток.
 * Одновременно открыто не больше FLOW_MAX_OPEN вызовов; целевой уровень плавает
 * вокруг FLOW_CENTER, как волна рейсов, поэтому медиана числа открытых вызовов
 * держится около 6–7, а пики доходят до десяти.
 */
export const FLOW_MAX_OPEN = 10;
export const FLOW_MIN_OPEN = 4;
export const FLOW_CENTER = 6;
/** Сколько вызовов приходит сразу при запуске, дальше поток наращивается сам */
export const FLOW_START_CALLS = 4;
/** Доли приоритетов в потоке: AOG редок (как в расчёте экономики — 10%) */
const FLOW_PRIORITY_MIX: [TaskPriority, number][] = [['AOG', 0.1], ['URGENT', 0.3], ['ROUTINE', 0.6]];

export class ScenarioDirector {
  /** Поток вызовов включён */
  stressActive = false;
  lastStressSpawnSimSec = 0;
  /** Целевое число одновременно открытых вызовов; плавает от FLOW_MIN_OPEN до FLOW_MAX_OPEN */
  flowLevel = Math.round(FLOW_CENTER);
  private nextFlowLevelAtSimSec = 0;
  private nextFlowSpawnAtSimSec = 0;
  /** Идёт урезанная смена сценария «Кадровый дефицит» */
  deficitActive = false;
  /** Погоду включил сценарий: следующий сценарий вернёт ясно */
  scenarioWeather = false;
  /** Действия сценариев, отложенные по симуляционному времени */
  scheduled: { atSimSec: number; command: EngineCommand }[] = [];
  /** Сценарий «AOG без ответа»: эти сотрудники не подтверждают вызов сами */
  scenarioSilent = new Set<string>();
  /** Сценарий «Показ с телефоном»: какой шаг идёт, чей телефон, какой вызов ждём */
  demo: DemoState | null = null;

  constructor(private readonly host: ScenarioHost) {}

  /** Поток вызовов и отложенные вызовы прекращаются (сброс смены) */
  clearFlow() {
    this.stressActive = false;
    this.scheduled = [];
  }

  runScheduled() {
    if (this.scheduled.length === 0) return;
    const due = this.scheduled.filter(s => s.atSimSec <= this.host.simClockSec);
    if (due.length === 0) return;
    this.scheduled = this.scheduled.filter(s => s.atSimSec > this.host.simClockSec);
    for (const s of due) this.host.dispatch(s.command);
  }

  // ===========================================================================
  // Сценарий «Показ с телефоном»
  // ===========================================================================

  /** Инженер с телефоном: подключённый, свободный; без телефона показ ждёт */
  private demoWorker(): Worker | undefined {
    const free = (w: Worker) => w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING' || w.status === 'RETURNING_TO_BASE';
    const preferred = this.demo?.workerId ? this.host.workers.find(w => w.id === this.demo!.workerId && this.host.manualAck.has(w.id)) : undefined;
    return preferred ?? this.host.workers.find(w => this.host.manualAck.has(w.id) && free(w));
  }

  /**
   * Стоянка для показа: ближайшая к инженеру с телефоном по времени пути, где он и в работе был бы
   * первым кандидатом (никто свободный его категории не быстрее). Вызов назначается ему сразу,
   * как ручным назначением диспетчера: на показе вызов должен прийти именно на этот телефон
   */
  private demoStandFor(w: Worker): Stand | undefined {
    const busy = new Set(this.host.tasks.filter(t => t.status !== 'COMPLETED').map(t => t.standId));
    const rivals = this.host.workers.filter(o => o.id !== w.id && o.categoryCode === w.categoryCode
      && (o.status === 'FREE_STATIONARY' || o.status === 'FREE_PATROLLING'));
    const options = this.host.activeStands
      .filter(s => !busy.has(s.id))
      .map(s => ({ s, eta: this.host.calculateEta(w, s).etaMinutes }))
      .filter(o => Number.isFinite(o.eta) && o.eta >= 0)
      .sort((a, b) => a.eta - b.eta)
      .slice(0, 25);
    for (const o of options) {
      if (rivals.every(r => this.host.calculateEta(r, o.s).etaMinutes > o.eta + 0.5)) return o.s;
    }
    return options[0]?.s;
  }

  /** Неисправность по категории инженера: одной его квалификации хватает */
  private demoCall(w: Worker, priority: TaskPriority): string | undefined {
    // Ещё сдаёт машину на автопарк: назначить его нельзя, вызов ушёл бы другому. Показ ждёт
    if (w.status !== 'FREE_STATIONARY' && w.status !== 'FREE_PATROLLING') return undefined;
    const stand = this.demoStandFor(w);
    if (!stand) return undefined;
    const defect = w.categoryCode === 'B1' ? 'ATA32' : w.categoryCode === 'B2' ? 'ATA34' : undefined;
    return this.enqueueAutoTask(stand.id, w.categoryCode, priority, defect, w.id);
  }

  /**
   * Остановить сценарий и полностью очистить перрон: поток вызовов, шаги показа и
   * отложенные вызовы прекращаются, все заявки снимаются, сотрудники свободны.
   */
  private stopScenario() {
    const was = this.host.scenarioName;
    this.stressActive = false;
    this.demo = null;
    this.scheduled = [];
    this.scenarioSilent = new Set();
    if (this.deficitActive) { this.deficitActive = false; this.host.resetShiftToOptimal(false); }
    this.host.archiveCurrentTasks();
    this.host.clearClosures();
    this.host.clearEmergency();
    this.host.scenarioName = 'Оперативный план';
    this.host.toast(was && was !== SCENARIO_NAMES.reset ? `Сценарий «${was}» остановлен. Перрон полностью очищен от заявок.` : 'Перрон очищен от заявок.', 5000);
    this.host.touch();
  }

  /** Шаги показа: каждый начинается, когда инженер закончил предыдущий (или отказался) */
  demoTick() {
    const d = this.demo;
    if (!d) return;
    const now = this.host.simClockSec;
    const taskOf = (id?: string) => (id ? this.host.tasks.find(t => t.id === id) : undefined);
    const mine = (id?: string) => {
      const t = taskOf(id);
      return !!t && t.status !== 'COMPLETED' && t.crew.some(m => m.workerId === d.workerId);
    };
    const noteOf = (id?: string) => this.host.notifications.find(n => n.taskId === id && n.workerId === d.workerId);
    const next = (stage: DemoState['stage'], pause = 20) => { this.demo = { ...d, stage, since: now + pause, taskId: undefined }; };

    switch (d.stage) {
      case 'WAIT_PHONE': {
        const w = this.demoWorker();
        if (!w) {
          // напоминание раз в минуту модели, пока телефон не подключён
          if (now - d.since > 60) { this.demo = { ...d, since: now }; this.host.toast('Показ ждёт телефон инженера: приложение → код смены → вход.', 6000); }
          return;
        }
        const id = this.demoCall(w, 'URGENT');
        if (!id) return;
        this.demo = { stage: 'CALL', since: now, workerId: w.id, taskId: id };
        this.host.toast(`Показ, шаг 1 из 3: вызов на стоянку ${taskOf(id)?.standLabel.replace(/^Стоянка\s*/, '') ?? ''} пришёл на телефон — ${w.name}. Нажмите «Принял», дальше маршрут и работы у борта.`, 9000);
        return;
      }
      case 'CALL':
        if (!mine(d.taskId)) {
          const t = taskOf(d.taskId);
          if (t && t.status !== 'COMPLETED') this.host.toast(`Отказ принят: вызов ушёл ${t.crew.map(m => m.workerName).join(', ') || 'в очередь'} — так же, как в работе.`, 7000);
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
        this.host.toast('Показ, шаг 2 из 3: AOG — борт не может вылететь. На телефоне сирена и таймер: без ответа за 60 с вызов уйдёт другому.', 9000);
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
        this.host.toast('Показ, шаг 3 из 3: плановый вызов. Примите его — через полминуты диспетчер его снимет.', 8000);
        return;
      }
      case 'CANCEL': {
        const n = noteOf(d.taskId);
        if (!mine(d.taskId)) {
          this.demo = null;
          this.host.scenarioName = 'Оперативный план';
          this.host.toast('Показ завершён.', 5000);
          return;
        }
        if (n?.status === 'ACCEPTED' && n.respondedAtSimSec != null && now - n.respondedAtSimSec >= 30) {
          this.host.cancelTask(d.taskId!, 'борт переставили на другую стоянку');
          this.demo = null;
          this.host.scenarioName = 'Оперативный план';
          this.host.toast('Показ завершён: вызов снят диспетчером — на телефоне причина отмены, инженер возвращается на базу.', 8000);
        }
        return;
      }
    }
  }

  private heatCache: { stands: Stand[]; calls: number; heat: Record<string, number> } | null = null;
  /** Жар стоянок текущего аэродрома: модель плюс настоящие вызовы смены; пересчёт — когда вызовов стало больше */
  private standHeat(): Record<string, number> {
    const calls = this.host.allHistoricalTasks.length;
    if (!this.heatCache || this.heatCache.stands !== this.host.activeStands || this.heatCache.calls !== calls) {
      this.heatCache = { stands: this.host.activeStands, calls, heat: computeStandHeat(this.host.activeStands, [], 0, 0, callCounts(this.host.allHistoricalTasks)).byStand };
    }
    return this.heatCache.heat;
  }

  /**
   * Поток вызовов: держит число открытых вызовов у целевого уровня, который
   * медленно плавает (4–10). Новый вызов приходит не чаще, чем раз в 6–20 сим-секунд,
   * на стоянку без открытых работ.
   */
  stressGenerator() {
    if (!this.stressActive) return;
    const now = this.host.simClockSec;
    const rand = this.host.rand;
    if (now >= this.nextFlowLevelAtSimSec) {
      // Возврат к центру плюс случайный шаг: уровень гуляет, но не уходит в крайности
      const step = (rand() + rand() - 1) * 3;
      this.flowLevel = Math.max(FLOW_MIN_OPEN, Math.min(FLOW_MAX_OPEN, Math.round(this.flowLevel + (FLOW_CENTER - this.flowLevel) * 0.4 + step)));
      this.nextFlowLevelAtSimSec = now + 120 + rand() * 180;
    }
    if (now < this.nextFlowSpawnAtSimSec) return;
    const open = this.host.tasks.filter(t => t.status !== 'COMPLETED').length;
    if (open >= Math.min(this.flowLevel, FLOW_MAX_OPEN)) return;
    if (this.spawnFlowCall()) {
      this.lastStressSpawnSimSec = now;
      this.nextFlowSpawnAtSimSec = now + 6 + rand() * 14;
    }
  }

  /** Один вызов потока: горячие стоянки вызывают чаще, занятые и «остывающие» — реже */
  private spawnFlowCall(): boolean {
    const activeStandIds = new Set(this.host.tasks.filter(t => t.status !== 'COMPLETED').map(t => t.standId));
    const free = this.host.activeStands.filter(s => !activeStandIds.has(s.id));
    // Реалистичный интервал: не раньше 45 сим-секунд после прошлых работ на этой стоянке
    const rested = free.filter(s => (this.host.simClockSec - (this.host.standCooldowns.get(s.id) || 0)) >= 45);
    const candidates = rested.length > 0 ? rested : free;
    if (candidates.length === 0) return false;
    const rand = this.host.rand;
    const pick = <T,>(arr: T[]) => arr[Math.floor(rand() * arr.length)];
    const heat = this.standHeat();
    const weights = candidates.map(c => heatWeight(heat[c.id] ?? 0));
    let roll = rand() * weights.reduce((a, b) => a + b, 0);
    let stand = candidates[candidates.length - 1];
    for (let i = 0; i < candidates.length; i++) { roll -= weights[i]; if (roll <= 0) { stand = candidates[i]; break; } }
    let pr = rand();
    const priority = (FLOW_PRIORITY_MIX.find(([, share]) => (pr -= share) < 0) ?? FLOW_PRIORITY_MIX[FLOW_PRIORITY_MIX.length - 1])[0];
    const defect = pick(DEFECT_TYPES);
    const cat = pick<CategoryCode>(['B1', 'B2', 'A']);
    return this.enqueueAutoTask(stand.id, cat, priority, defect.id) != null;
  }

  private nextTaskId(prefix: string) {
    return `${prefix}-${this.host.now().toString().slice(-6)}-${Math.floor(this.host.rand() * 90 + 10)}`;
  }

  private enqueueAutoTask(standId: string, categoryCode: CategoryCode, priority: TaskPriority, defectId?: string, assignTo?: string): string | undefined {
    const stand = this.host.activeStands.find(s => s.id === standId) || this.host.activeStands[0];
    if (!stand) return;
    const defect = DEFECT_TYPES.find(d => d.id === defectId);
    const task: OtoTask = {
      id: this.nextTaskId('T'),
      standId: stand.id,
      standLabel: `Стоянка ${stand.label}`,
      aircraftType: `${siblingAircraftType(stand.aircraftType, this.host.rand)} (Рейс SU-${1000 + Math.floor(this.host.rand() * 900)})`,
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
      createdAt: new Date(this.host.now()).toLocaleTimeString('ru-RU', { hour12: false }),
      createdAtSimSec: this.host.simClockSec,
      dayPart: this.host.dayPart,
      elapsedQueueSec: 0,
      elapsedWorkSec: 0,
      targetWorkSec: 40
    };
    this.host.insertTask(task, assignTo);
    return task.id;
  }

  private triggerStressTest() {
    if (this.host.activeStands.length === 0) {
      this.host.toast('Стресс-тест невозможен: на полигоне нет стоянок.');
      return;
    }
    // Каждая стоянка, но не меньше 10 вызовов для маленьких полигонов
    const count = Math.max(10, this.host.activeStands.length);
    const priorities: TaskPriority[] = ['AOG', 'AOG', 'URGENT', 'URGENT', 'URGENT', 'ROUTINE', 'ROUTINE', 'ROUTINE', 'ROUTINE', 'ROUTINE'];
    const stamp = this.host.now().toString().slice(-6);
    const created: OtoTask[] = [];
    for (let idx = 0; idx < count; idx++) {
      const stand = this.host.activeStands[idx % this.host.activeStands.length];
      const priority = priorities[idx % priorities.length];
      created.push({
        id: `STRESS-${stamp}-${idx + 1}`,
        standId: stand.id,
        standLabel: `Стоянка ${stand.label}`,
        aircraftType: `${siblingAircraftType(stand.aircraftType, this.host.rand)} (Рейс SU-${1000 + idx})`,
        categoryCode: idx % 2 === 0 ? 'B1' : 'B2',
        categoryLabel: `ОТО (${priority})`,
        priority,
        status: 'QUEUED',
        crew: [],
        arrivedCount: 0,
        maxEtaMinutes: 12.0,
        slaLimitMinutes: 15.0,
        withinSla: true,
        createdAt: new Date(this.host.now()).toLocaleTimeString('ru-RU', { hour12: false }),
        createdAtSimSec: this.host.simClockSec,
        dayPart: this.host.dayPart,
        elapsedQueueSec: 0,
        elapsedWorkSec: 0,
        targetWorkSec: 40
      });
    }
    this.host.tasks = [...created, ...this.host.tasks];
    this.host.syncHistoricalTasks(this.host.tasks);
    this.host.touch();
    this.host.drainQueue();
    this.host.toast(`СТРЕСС-ТЕСТ: Сгенерировано ${created.length} вызовов на ${this.host.activeStands.length} стоянках! Персонал выехал по приоритету AOG > URGENT > ROUTINE.`);
  }

  /** Отложить действие сценария на delayMs (в реальном времени при текущей скорости) */
  private later(delayMs: number, command: EngineCommand) {
    this.scheduled.push({ atSimSec: this.host.simClockSec + (delayMs / 1000) * Math.max(1, this.host.simSpeed), command });
  }

  /** Вызов сценария как команда: попадает в журнал так же, как ручной вызов */
  private autoCall(standId: string, cat: CategoryCode, priority: TaskPriority, defectId: string, delayMs = 0) {
    if (delayMs === 0) return this.enqueueAutoTask(standId, cat, priority, defectId);
    const stand = this.host.activeStands.find(s => s.id === standId) || this.host.activeStands[0];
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
        aircraftType: `${siblingAircraftType(stand.aircraftType, this.host.rand)} (Рейс SU-${1000 + Math.floor(this.host.rand() * 900)})`,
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

  runScenario(scenarioId: string) {
    if (scenarioId === 'stop') return this.stopScenario();
    // Сценарий, запущенный на паузе, выглядел бы зависшим: часы стоят, никто не едет
    this.host.isPaused = false;
    this.host.archiveCurrentTasks();
    this.scheduled = [];
    this.scenarioSilent = new Set();
    const standAt = (idx: number, fallbackId: string) =>
      this.host.activeStands.length > 0 ? this.host.activeStands[((idx % this.host.activeStands.length) + this.host.activeStands.length) % this.host.activeStands.length].id : fallbackId;

    // Шереметьево: стоянки сценария выбираются по терминалам (B, C — север; D, E, F — юг),
    // а не по порядку номеров — иначе все вызовы легли бы на соседние стоянки одного ряда.
    // На своём полигоне работает прежний выбор по индексу.
    const svo = !this.host.isCustomMode;
    // Закрытые диспетчером стоянки сценарий обходит: берёт следующую открытую того же терминала
    const open = new Set(this.host.activeStands.map(s => s.id));
    const openFrom = (list: string[], start: number, step: 1 | -1, customIdx: number): string => {
      for (let k = 0; k < list.length; k++) {
        const id = list[(((start + step * k) % list.length) + list.length) % list.length];
        if (open.has(id)) return id;
      }
      return standAt(customIdx, '');
    };
    const pick = (group: string, i: number, customIdx: number): string => {
      const list = SVO_STAND_GROUPS[group];
      return svo && list?.length ? openFrom(list, i, 1, customIdx) : standAt(customIdx, '');
    };
    /** Одна из самых дальних от здания стоянок терминала */
    const far = (group: string, k: number, customIdx: number): string => {
      const list = SVO_STAND_GROUPS[group];
      return svo && list?.length ? openFrom(list, Math.max(0, list.length - 1 - k), -1, customIdx) : standAt(customIdx, '');
    };

    this.host.scenarioName = SCENARIO_NAMES[scenarioId] || 'Оперативный план';
    if (scenarioId !== 'hellish') this.stressActive = false;
    this.demo = null;
    // Сценарии, временно меняющие смену или погоду, не должны «протекать» в следующий
    if (this.deficitActive && scenarioId !== 'deficit' && scenarioId !== 'reset' && scenarioId !== 'standard') {
      this.deficitActive = false;
      this.host.resetShiftToOptimal(false);
    }
    if (this.scenarioWeather && scenarioId !== 'snow') {
      this.scenarioWeather = false;
      this.host.applyWeather('CLEAR');
    }

    // Ограничения диспетчера — факт с перрона: сценарий их не снимает, вызовы и маршруты их учитывают.
    // Чистый лист — только «Сброс»
    if (scenarioId === 'reset') this.host.clearClosures();

    if (this.host.airfieldMode === 'VDNKH' && (scenarioId === 'walkStoreCall' || scenarioId === 'vehicleStoreCall')) {
      this.host.toast('Сценарии с ЗИП временно отключены для учебного полигона.', 4000);
      return;
    }

    switch (scenarioId) {
      case 'phoneDemo':
        // Без потока вызовов: один инженер с телефоном проходит путь вызова по шагам, следующий шаг — когда он закончил прошлый
        this.deficitActive = false;
        this.host.resetShiftToOptimal(false);
        this.demo = { stage: 'WAIT_PHONE', since: this.host.simClockSec };
        this.host.toast('Показ с телефоном: откройте приложение инженера, войдите по коду смены — первый вызов придёт на этот телефон.', 8000);
        break;
      case 'walkStoreCall': {
        this.deficitActive = false;
        this.host.resetShiftToOptimal(false);

        const stands = this.host.activeStands;
        const stand = this.host.standById.get('MS-04')
          || this.host.standById.get('MS-02')
          || this.host.standById.get('STAND_146')
          || this.host.standById.get(pick('B', 1, 0))
          || stands[0];
        if (!stand) break;

        const stores = activePartsStores();
        const storeId = stores[0]?.id || (this.host.isCustomMode ? 'STORE_1' : 'AK_4');
        const storeLabel = partsStoreLabel(storeId) || (this.host.isCustomMode ? 'Склад №1' : 'АК-СЗ');

        const workers = this.host.workers;
        let engineer = workers.find(w => !w.offShift && canServe(w, 'B1'));
        if (!engineer) engineer = workers[0];
        if (!engineer) break;

        const base = this.host.activeFacilities?.find(f => f.id === 'DUTY_MAIN' || f.id === 'PTO_1')
          || (this.host.activeFacilities && this.host.activeFacilities.length > 0 ? this.host.activeFacilities[0] : undefined);
        const startX = base ? base.x : engineer.x;
        const startY = base ? base.y : engineer.y;

        const viaMember = calculateWorkerViaPointEta(
          { ...engineer, x: startX, y: startY, vehicle: 'WALK' },
          storeId,
          stand,
          0.5
        );
        if (!viaMember) break;

        this.host.dispatch({
          type: 'UPDATE_WORKER',
          workerId: engineer.id,
          updates: {
            vehicle: 'WALK',
            status: 'FREE_STATIONARY',
            borrowedVehicleFrom: undefined,
            borrowedVehicleKind: undefined,
            borrowedVehicleNo: undefined,
            ownVehicleParked: undefined,
            x: startX,
            y: startY,
            baseId: base ? base.id : engineer.baseId,
            pathWaypoints: undefined,
            currentSegmentIndex: undefined,
            currentTaskId: undefined,
            awaitingAck: false
          }
        });

        const partName = 'блок тормозного гидроклапана';
        const task = buildCallTask({
          id: `TASK-${Date.now().toString().slice(-4)}`,
          stand,
          defectId: 'ATA32',
          needPart: true,
          partName,
          requiredCrew: [{ categoryCode: 'B1', count: 1 }]
        });
        if (task) {
          task.pinnedWorkerId = engineer.id;
          this.host.submitTask(task);

          const targetTask = this.host.tasks.find(t => t.id === task.id);
          if (targetTask) {
            targetTask.status = 'DISPATCHED';
            targetTask.startedAtSimSec = this.host.simClockSec;
            targetTask.crew = [viaMember];
            targetTask.maxEtaMinutes = viaMember.etaMinutes;
            targetTask.partPlan = {
              mode: 'VIA_STORE',
              partName,
              storeId,
              storeLabel,
              carrierWorkerId: engineer.id,
              carrierName: engineer.name,
              partEtaMin: viaMember.etaMinutes,
              crewEtaMin: viaMember.etaMinutes,
              readyEtaMin: viaMember.etaMinutes,
              alternativeEtaMin: null,
              delivered: false,
              plannedAtSimSec: this.host.simClockSec,
              explanation: `«${partName}» забирает ${engineer.name} на складе ЗИП ${storeLabel} по пути к борту. Готовность ${viaMember.etaMinutes} мин.`
            };
          }
          this.host.dispatch({
            type: 'UPDATE_WORKER',
            workerId: engineer.id,
            updates: {
              status: 'IN_TRANSIT',
              currentTaskId: task.id,
              pathWaypoints: viaMember.waypoints,
              pathSpeedPctPerSimSec: pathSpeedFor(viaMember),
              currentSegmentIndex: 0
            }
          });
          const note: CrewNotification = {
            ...makeNotification(targetTask ?? task, viaMember, this.host.simClockSec),
            status: 'ACCEPTED',
            respondedAtSimSec: this.host.simClockSec
          };
          (this.host.notifications as CrewNotification[]).push(note);
          this.host.syncHistoricalTasks(this.host.tasks);
          this.host.touch();
          this.host.toast(`Сценарий «Деталь пешком»: ${engineer.name} бежит на склад ЗИП (${storeLabel}) за деталью, затем к ${stand.label}`);
        }
        break;
      }
      case 'vehicleStoreCall': {
        this.deficitActive = false;
        this.host.resetShiftToOptimal(false);

        const stands = this.host.activeStands;
        const stand = this.host.standById.get('MS-04')
          || this.host.standById.get('MS-02')
          || this.host.standById.get('STAND_146')
          || this.host.standById.get(pick('E', 2, 3))
          || stands[0];
        if (!stand) break;

        const stores = activePartsStores();
        const storeId = stores[0]?.id || (this.host.isCustomMode ? 'STORE_1' : 'AK_4');
        const storeLabel = partsStoreLabel(storeId) || (this.host.isCustomMode ? 'Склад №1' : 'АК-СЗ');

        const workers = this.host.workers;
        let engineer = workers.find(w => !w.offShift && canServe(w, 'B1'));
        if (!engineer) engineer = workers[0];
        if (!engineer) break;

        const base = this.host.activeFacilities?.find(f => f.id === 'DUTY_MAIN' || f.id === 'PTO_1')
          || (this.host.activeFacilities && this.host.activeFacilities.length > 0 ? this.host.activeFacilities[0] : undefined);
        const startX = base ? base.x : engineer.x;
        const startY = base ? base.y : engineer.y;

        // Находим автопарк (промежуточная точка 1)
        const parkings = getParkingsWithVehicles();
        const parkingId = parkings[0]?.id || (this.host.isCustomMode ? 'PARK_APRON' : 'PARKING_1');
        const parkingFacility = this.host.activeFacilities?.find(f => f.id === parkingId)
          || this.host.activeFacilities?.find(f => f.type === 'PARKING' || (f as any).kind === 'PARKING');
        const activeParkingId = parkingFacility?.id || parkingId;

        // Маршрут через 2 промежуточные точки: 1) Автопарк (посадка на спецавто), 2) Склад ЗИП (деталь), затем борт
        const viaMember = calculateWorkerViaPointEta(
          { ...engineer, x: startX, y: startY, vehicle: 'WALK' },
          storeId,
          stand,
          0.5,
          activeParkingId
        );
        if (!viaMember) break;

        this.host.dispatch({
          type: 'UPDATE_WORKER',
          workerId: engineer.id,
          updates: {
            vehicle: 'WALK',
            status: 'FREE_STATIONARY',
            borrowedVehicleFrom: activeParkingId,
            borrowedVehicleKind: undefined,
            borrowedVehicleNo: 1,
            ownVehicleParked: undefined,
            x: startX,
            y: startY,
            baseId: base ? base.id : engineer.baseId,
            pathWaypoints: undefined,
            currentSegmentIndex: undefined,
            currentTaskId: undefined,
            awaitingAck: false
          }
        });

        const partName = 'колесо в сборе с тормозом';
        const task = buildCallTask({
          id: `TASK-${Date.now().toString().slice(-4)}`,
          stand,
          defectId: 'ATA32',
          needPart: true,
          partName,
          requiredCrew: [{ categoryCode: 'B1', count: 1 }]
        });
        if (task) {
          task.pinnedWorkerId = engineer.id;
          this.host.submitTask(task);

          const targetTask = this.host.tasks.find(t => t.id === task.id);
          if (targetTask) {
            targetTask.status = 'DISPATCHED';
            targetTask.startedAtSimSec = this.host.simClockSec;
            targetTask.crew = [viaMember];
            targetTask.maxEtaMinutes = viaMember.etaMinutes;
            targetTask.partPlan = {
              mode: 'VIA_STORE',
              partName,
              storeId,
              storeLabel,
              carrierWorkerId: engineer.id,
              carrierName: engineer.name,
              partEtaMin: viaMember.etaMinutes,
              crewEtaMin: viaMember.etaMinutes,
              readyEtaMin: viaMember.etaMinutes,
              alternativeEtaMin: null,
              delivered: false,
              plannedAtSimSec: this.host.simClockSec,
              explanation: `«${partName}»: маршрут через 2 точки — ${engineer.name} идёт пешком в автопарк, берёт спецавтомобиль, едет на склад ЗИП ${storeLabel} и доставляет деталь к борту. Готовность ${viaMember.etaMinutes} мин.`
            };
          }
          this.host.dispatch({
            type: 'UPDATE_WORKER',
            workerId: engineer.id,
            updates: {
              status: 'IN_TRANSIT',
              currentTaskId: task.id,
              pathWaypoints: viaMember.waypoints,
              pathSpeedPctPerSimSec: pathSpeedFor(viaMember),
              currentSegmentIndex: 0
            }
          });
          const note: CrewNotification = {
            ...makeNotification(targetTask ?? task, viaMember, this.host.simClockSec),
            status: 'ACCEPTED',
            respondedAtSimSec: this.host.simClockSec
          };
          (this.host.notifications as CrewNotification[]).push(note);
          this.host.syncHistoricalTasks(this.host.tasks);
          this.host.touch();
          this.host.toast(`Маршрут через 2 точки: ${engineer.name} пешком в автопарк → на машине на склад ЗИП (${storeLabel}) → ${stand.label}`);
        }
        break;
      }
      case 'dataDiscrepancy': {
        this.deficitActive = false;
        this.host.resetShiftToOptimal(false);

        const stands = this.host.activeStands;
        const stand = this.host.standById.get('MS-04')
          || this.host.standById.get('MS-02')
          || this.host.standById.get('STAND_146')
          || this.host.standById.get(pick('E', 2, 3))
          || stands[0];
        if (!stand) break;

        if (!stand.flightNumber) {
          stand.flightNumber = 'SU-1984';
        }

        const workers = this.host.workers;
        let engineer = workers.find(w => !w.offShift && canServe(w, 'B1'));
        if (!engineer) engineer = workers[0];
        if (!engineer) break;

        const base = this.host.activeFacilities?.find(f => f.id === 'DUTY_MAIN' || f.id === 'PTO_1')
          || (this.host.activeFacilities && this.host.activeFacilities.length > 0 ? this.host.activeFacilities[0] : undefined);
        const startX = base ? base.x : engineer.x;
        const startY = base ? base.y : engineer.y;

        const defectId = 'ATA32';
        const task = buildCallTask({
          id: `TASK-${Date.now().toString().slice(-4)}`,
          stand,
          defectId,
          requiredCrew: [{ categoryCode: 'B1', count: 1 }]
        });

        if (task) {
          task.pinnedWorkerId = engineer.id;
          task.flight = 'SU-1492'; // Не совпадает с SU-1984 на стоянке
          task.tailNumber = 'RA-89115';
          this.host.submitTask(task);

          const targetTask = this.host.tasks.find(t => t.id === task.id);
          if (targetTask) {
            targetTask.status = 'DISPATCHED';
            targetTask.startedAtSimSec = this.host.simClockSec;
            targetTask.flight = 'SU-1492';
            targetTask.tailNumber = 'RA-89115';
          }

          // Имитируем аномалию движения: инженер в пути отклонился от утверждённого маршрута на 65 м, GPS устарел
          this.host.dispatch({
            type: 'UPDATE_WORKER',
            workerId: engineer.id,
            updates: {
              status: 'IN_TRANSIT',
              currentTaskId: task.id,
              x: startX,
              y: startY,
              routeDeviationMeters: 65,
              gpsState: 'OUTDATED'
            }
          });

          const member = targetTask?.crew[0] || this.host.calculateEta(engineer, stand);
          const note: CrewNotification = {
            ...makeNotification(targetTask ?? task, member, this.host.simClockSec),
            status: 'ACCEPTED',
            respondedAtSimSec: this.host.simClockSec
          };
          (this.host.notifications as CrewNotification[]).push(note);
          this.host.syncHistoricalTasks(this.host.tasks);
          this.host.touch();

          this.host.toast(`Сценарий 6.2.1: на стоянке ${stand.label} рассогласование рейса (SU-1492 vs ${stand.flightNumber}) и отклонение инженера ${engineer.name} на 65 м`);
        }
        break;
      }
      case 'specialVehicle':
      case 'specialVehicleDemo':
      case 'faultSpecialVehicle': {
        this.deficitActive = false;
        this.host.resetShiftToOptimal(false);

        const stands = this.host.activeStands;
        const stand = this.host.standById.get('MS-02')
          || this.host.standById.get('MS-04')
          || this.host.standById.get('STAND_146')
          || this.host.standById.get(pick('E', 2, 3))
          || stands[0];
        if (!stand) break;

        const workers = this.host.workers;
        let engineer = workers.find(w => !w.offShift && canServe(w, 'B1'));
        if (!engineer) engineer = workers[0];
        if (!engineer) break;

        const base = this.host.activeFacilities?.find(f => f.id === 'DUTY_MAIN' || f.id === 'PTO_1')
          || (this.host.activeFacilities && this.host.activeFacilities.length > 0 ? this.host.activeFacilities[0] : undefined);
        const startX = base ? base.x : engineer.x;
        const startY = base ? base.y : engineer.y;

        this.host.dispatch({
          type: 'UPDATE_WORKER',
          workerId: engineer.id,
          updates: {
            vehicle: 'WALK',
            status: 'FREE_STATIONARY',
            borrowedVehicleFrom: undefined,
            borrowedVehicleKind: undefined,
            borrowedVehicleNo: undefined,
            ownVehicleParked: undefined,
            x: startX,
            y: startY,
            baseId: base ? base.id : engineer.baseId,
            pathWaypoints: undefined,
            currentSegmentIndex: undefined,
            currentTaskId: undefined,
            awaitingAck: false
          }
        });

        const task = buildCallTask({
          id: `TASK-${Date.now().toString().slice(-4)}`,
          stand,
          faultId: 'fault_chip_detector'
        });
        if (task) {
          task.pinnedWorkerId = engineer.id;
          this.host.submitTask(task);
          this.host.toast(`Сценарий «Спец-авто»: ${engineer.name} бежит на автопарк за тележкой бороскопа, садится в машину и выезжает к ${stand.label}`);
        }
        break;
      }
      case 'pilotRequest': {
        // Цепочка из регламента: заявку подаёт пилот, разбирает диспетчер, AOG объявляет инженер после осмотра
        const stand = this.host.activeStands[Math.floor(this.host.rand() * this.host.activeStands.length)];
        if (stand) {
          this.host.dispatch({ type: 'SUBMIT_REQUEST', request: { id: this.nextTaskId('REQ'), source: 'PILOT', reporter: 'КВС', standId: stand.id, standLabel: stand.label, flight: 'SU1402', text: 'При предполётной подготовке течь гидрожидкости под левым крылом, давление в норме' } });
          this.host.toast(`Заявка от КВС (SU1402, ${stand.label}): течь гидрожидкости под левым крылом`);
        }
        break;
      }
      case 'standard': {
        this.deficitActive = false;
        this.host.resetShiftToOptimal(false);
        const target = this.host.standById.get(pick('C', 0, 0)) ?? this.host.activeStands[0];
        if (target) this.autoCall(target.id, 'B1', 'ROUTINE', 'ATA72', 0);
        this.host.toast(target ? `Симуляция запущена на ${target.label}.` : 'Стандартная симуляция запущена.');
        break;
      }
      case 'part':
        // Блок навигации на дальнюю стоянку: шаттл везёт деталь, бригада идёт напрямую
        this.autoCall(far('F', 0, 4), 'B2', 'URGENT', 'ATA34');
        this.host.toast('Сценарий «Деталь со склада»: ядро выбирает, нести деталь инженеру через склад или везти шаттлом к борту.');
        break;
      case 'shuttles':
        // Четыре замены блока сразу на два шаттла: глобальное распределение и пересмотр на ходу
        this.autoCall(pick('B', 0, 0), 'B1', 'URGENT', 'ATA32');
        this.autoCall(pick('C', 0, 1), 'B2', 'URGENT', 'ATA34');
        this.autoCall(pick('D', 3, 2), 'B2', 'ROUTINE', 'ATA24');
        this.autoCall(far('B', 0, 3), 'B1', 'ROUTINE', 'ATA32');
        this.host.toast('Сценарий «Шаттлов меньше, чем заявок»: смотрите, кому достаются шаттлы и как план пересматривается, когда шаттл освобождается.');
        break;
      case 'aogSilent': {
        // AOG, назначенный сотрудник не отвечает: через 60 с вызов уходит другому
        this.autoCall(pick('B', 3, 2), 'B1', 'AOG', 'ATA32');
        const t = this.host.tasks.find(x => x.priority === 'AOG');
        if (t?.crew[0]) this.scenarioSilent = new Set([t.crew[0].workerId]);
        this.host.toast('Сценарий «AOG без ответа»: назначенный инженер молчит — через 60 с вызов перейдёт другому, диспетчер получит эскалацию.');
        break;
      }
      case 'hellish': {
        // Не все стоянки сразу: несколько вызовов на старте, дальше поток наращивается сам
        this.stressActive = true;
        this.flowLevel = Math.round(FLOW_CENTER);
        this.nextFlowLevelAtSimSec = this.host.simClockSec + 120 + this.host.rand() * 180;
        this.nextFlowSpawnAtSimSec = this.host.simClockSec;
        for (let i = 0; i < FLOW_START_CALLS; i++) this.spawnFlowCall();
        this.nextFlowSpawnAtSimSec = this.host.simClockSec + 6 + this.host.rand() * 14;
        this.host.toast(`Поток вызовов: до ${FLOW_MAX_OPEN} одновременно, обычно 6–7. Вызовы приходят сами; «Остановить сценарий» прекращает поток.`);
        break;
      }
      case 'peak':
        this.triggerStressTest();
        break;
      case 'deficit': {
        // Временная урезанная смена; базовая численность сохраняется
        const base = { ...this.host.shiftCounts };
        this.host.applyShiftConfig(3, 1, 0, 2);
        this.host.shiftCounts = base;
        this.deficitActive = true;
        this.autoCall(pick('B', 0, 0), 'B1', 'AOG', 'ATA32');
        this.autoCall(pick('D', 0, 1), 'B2', 'AOG', 'ATA34', 800);
        this.autoCall(pick('F', 1, 2), 'B1', 'URGENT', 'ATA72', 1600);
        this.autoCall(far('C', 0, 3), 'B2', 'URGENT', 'ATA24', 2400);
        this.host.toast('Сценарий «Кадровый дефицит»: 4 инженера на волну вызовов.');
        break;
      }
      case 'aogWave': {
        // Несколько AOG сразу на урезанную смену: плановая работа уже идёт, к приходу AOG ремонт начат,
        // свободных мало — таблица «Решения» у начальника смены показывает, кто не успевает и кого можно снять
        const base = { ...this.host.shiftCounts };
        this.host.applyShiftConfig(3, 2, 1, 2);
        this.host.shiftCounts = base;
        this.deficitActive = true;
        this.autoCall(pick('C', 2, 0), 'B1', 'ROUTINE', 'ATA72');
        this.autoCall(pick('D', 2, 1), 'B2', 'URGENT', 'ATA34', 1000);
        this.autoCall(far('F', 0, 2), 'B1', 'AOG', 'ATA32', 2500);
        this.autoCall(pick('B', 2, 3), 'B1', 'AOG', 'ATA72', 3500);
        this.autoCall(far('E', 1, 4), 'B2', 'AOG', 'ATA24', 4500);
        this.host.toast('Сценарий «Несколько AOG сразу»: приходят три AOG на урезанную смену. Кабинет начальника смены → «Решения».', 8000);
        break;
      }
      case 'series':
        this.autoCall(pick('B', 0, 0), 'B1', 'ROUTINE', 'ATA72');
        this.autoCall(pick('B', 5, 1), 'B1', 'ROUTINE', 'ATA32', 1000);
        this.autoCall(pick('C', 0, 2), 'B2', 'ROUTINE', 'ATA24', 2000);
        this.autoCall(pick('C', 6, 3), 'B2', 'ROUTINE', 'ATA34', 3000);
        this.host.toast('Сценарий «Серия вызовов»: 4 плановых вызова с реалистичным интервалом.');
        break;
      case 'closure': {
        // Вызов на дальнюю стоянку, бригада выехала, и участок на её пути закрывают
        const stands = this.host.activeStands.filter(s => !s.offStand);
        const stand = stands[Math.floor(stands.length * 0.8)];
        if (!stand) break;
        const id = this.autoCall(stand.id, 'B1', 'URGENT', 'ATA32');
        if (id) this.later(5000, { type: 'CLOSE_ON_ROUTE', taskId: id });
        this.host.toast('Сценарий «Закрытие участка»: бригада выехала, через 5 с участок на её пути закроют.', 7000);
        break;
      }
      case 'airRaid': {
        // Бригады уже в работе и в пути — и объявляют воздушную опасность на весь аэродром
        this.host.clearEmergency();
        this.autoCall(pick('B', 1, 0), 'B1', 'URGENT', 'ATA32');
        this.autoCall(pick('D', 1, 1), 'B2', 'ROUTINE', 'ATA34');
        this.autoCall(far('C', 0, 2), 'B1', 'AOG', 'ATA72');
        this.later(12000, { type: 'DECLARE_EMERGENCY', kind: 'AIR', zone: { kind: 'ALL' }, reason: 'Режим «Ковёр»' });
        this.host.toast('Сценарий «Воздушная опасность»: через 12 с объявят тревогу. Смотрите перекличку на баннере ЧС, отбой — кнопкой на нём.', 8000);
        break;
      }
      case 'aog':
        this.autoCall(pick('C', 4, 0), 'B2', 'ROUTINE', 'ATA34');
        this.autoCall(pick('D', 0, 1), 'B1', 'AOG', 'ATA72', 3500);
        this.autoCall(pick('F', 0, 2), 'A', 'AOG', 'ATA49', 7000);
        this.host.toast('Сценарий «AOG»: рутинный вызов + срочные AOG сверху.');
        break;
      case 'remote':
        this.autoCall(far('B', 0, this.host.activeStands.length - 1), 'B1', 'URGENT', 'ATA32');
        this.autoCall(far('F', 0, this.host.activeStands.length - 2), 'B2', 'URGENT', 'ATA24', 3000);
        this.autoCall(far('D', 0, this.host.activeStands.length - 3), 'B1', 'ROUTINE', 'ATA32', 6000);
        this.host.toast('Сценарий «Удалённые стоянки»: вызовы в дальние зоны.');
        break;
      case 'aogDefect':
        this.autoCall(pick('D', 0, 0), 'B1', 'AOG', 'ATA32');
        this.host.toast('Сценарий «AOG-дефект»: утечка гидравлики → квалификация B1.');
        break;
      case 'night': {
        // За 5 минут до ночи: вызов уходит днём и дорабатывается ночью — виден переход тарифа
        this.host.setTimeOfDay(21 + 55 / 60);
        this.autoCall(pick('C', 2, 2), 'B1', 'URGENT', 'ATA32', 1800);
        this.autoCall(pick('D', 2, 4), 'B2', 'URGENT', 'ATA34', 1200);
        this.host.toast('Сценарий «Наступление ночи»: на часах 21:55. В 22:00 ночь включится сама: скорости ниже, работы дольше, оплата ×1.2.', 7000);
        break;
      }
      case 'snow':
        this.host.applyWeather('BLIZZARD');
        this.scenarioWeather = true;
        this.autoCall(pick('C', 0, 0), 'B2', 'URGENT', 'ATA24');
        this.autoCall(pick('E', 1, 1), 'B1', 'URGENT', 'ATA32', 3000);
        this.host.toast('Сценарий «Снегопад»: скорость пешком 3.5 км/ч, авто 12 км/ч. ETA вызовов выросли.');
        break;
      case 'slaBreach':
        this.autoCall(far('F', 0, this.host.activeStands.length - 1), 'B2', 'AOG', 'ATA24');
        this.host.toast('CRITICAL_SLA_ALERT: вызов на удаленную стоянку, превышение SLA!');
        break;
      case 'reset':
        this.deficitActive = false;
        this.host.resetShiftToOptimal(true);
        this.host.applyWeather('CLEAR');
        break;
      default:
        break;
    }
    this.host.touch();
  }
}
