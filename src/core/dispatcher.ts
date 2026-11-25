import { canServe, categoryAllows, evaluateWorker, normalizeAircraftType } from './qualification';
import { CascadeProposal, Worker, OtoTask, TaskCrewMember, WorkerStatus, CategoryCode, Stand, DispatchStat, TaskPriority, CrewRequirement, AirportElement, AirportConnection, VehicleKind, VehicleType } from '../types/index';
import { solveAssignment } from './assignment';
import { takeVehicle, returnVehicle, hasParkingsWithVehicleKind, vehicleLeft } from '../services/vehiclePool';
import { nextVehicleNo } from '../services/vehicleRoster';
import { VEHICLE_KIND_LABELS } from '../constants/faultCatalog';
import { buildEscalation } from './escalation';
import { getRegulation } from '../services/regulation';
import { getTuning } from './dispatchTuning';
import { repairStarted } from './workStage';

const INF = 1e6;

const TIER_GAP = 1000;

const PRIORITY_BONUS: Record<TaskPriority, number> = { AOG: 20000, URGENT: 8000, ROUTINE: 0 };

/** Приоритет меньше шага яруса (TIER_GAP): вызов, который успевает в норматив, не уступает AOG, который не успевает */
const SLA_FIRST_BONUS: Record<TaskPriority, number> = { AOG: 300, URGENT: 120, ROUTINE: 0 };

const priorityBonus = (p: TaskPriority): number =>
  (getRegulation().priorityMode === 'SLA_FIRST' ? SLA_FIRST_BONUS : PRIORITY_BONUS)[p];

const TIE_BUDGET = 0.09;
const FATIGUE_CAP = 5;

const reqOf = (t: OtoTask): CrewRequirement[] =>
  t.requiredCrew && t.requiredCrew.length > 0
    ? t.requiredCrew
    : [{ categoryCode: t.categoryCode, count: 1 }];

const totalSlots = (reqs: CrewRequirement[]): number =>
  reqs.reduce((s, r) => s + r.count, 0);

const hasUsableRoute = (member: TaskCrewMember): boolean =>
  Number.isFinite(member.etaMinutes) && member.waypoints.length > 0;

/** Доступен ли сотрудник для назначения на вызов (включая тех, кто физически возвращается на базу) */
export const isAvailableWorker = (w: Worker): boolean =>
  w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING' || w.status === 'RETURNING_TO_BASE';

const overqualAllowed = categoryAllows;

export const candidateTier = (reqCat: CategoryCode, workerCat: CategoryCode, arrivalMin: number, slaLimit: number): number => {
  if (arrivalMin > slaLimit) return 2;
  if (!getTuning().preferExactCategory) return 0;
  return reqCat === workerCat ? 0 : 1;
};

export const candidateKey = (reqCat: CategoryCode, workerCat: CategoryCode, arrivalMin: number, slaLimit: number, distanceMeters?: number): number => {
  const tier = candidateTier(reqCat, workerCat, arrivalMin, slaLimit);
  let metric = arrivalMin;
  if (getTuning().minDistanceWithinSla && tier === 0) {
    const distKm = (distanceMeters ?? 0) / 1000;
    metric = distKm * 1.5 + arrivalMin * 0.1;
  }
  return tier * TIER_GAP + metric;
};

export interface ChoiceAudit {
  ok: boolean;

  chosenEta: number;

  bestEta: number;

  bestWorkerName?: string;

  candidates: number;
}

export function auditChoice(
  reqCat: CategoryCode,
  slaLimit: number,
  chosen: TaskCrewMember,
  alternatives: TaskCrewMember[]
): ChoiceAudit {
  const pool = alternatives.filter(m =>
    overqualAllowed(reqCat, m.categoryCode) && hasUsableRoute(m) && m.workerId !== chosen.workerId);
  const chosenKey = candidateKey(reqCat, chosen.categoryCode, chosen.etaMinutes, slaLimit, chosen.distanceMeters);
  let best: TaskCrewMember = chosen;
  let bestKey = chosenKey;
  for (const m of pool) {
    const k = candidateKey(reqCat, m.categoryCode, m.etaMinutes, slaLimit, m.distanceMeters);
    if (k < bestKey) { bestKey = k; best = m; }
  }
  return {
    ok: chosenKey <= bestKey + 0.05,
    chosenEta: chosen.etaMinutes,
    bestEta: best.etaMinutes,
    bestWorkerName: best.workerName,
    candidates: pool.length + 1
  };
}

export interface DispatcherContext {

  tasks: OtoTask[];

  workers: Worker[];

  standById: Map<string, Stand>;

  calculateEta: (w: Worker, stand: Stand, customElements?: AirportElement[], customConnections?: AirportConnection[], requiredVehicle?: VehicleKind) => TaskCrewMember;

  findNaiveNearest: (catCode: CategoryCode, stand: Stand, workers: Worker[], busyIds?: Set<string>) => TaskCrewMember | null;

  /** Базы аэродрома: по ним определяется зона стоянки для алгоритма «Зоны ответственности» */
  facilities?: { id: string; x: number; y: number }[];

  /** Текущее время смены (сек) для фиксации в истории снятий */
  simClockSec?: number;
}

export interface DispatcherOutput {

  dispatchedTasks: Record<string, OtoTask>;

  dispatchedWorkers: Record<string, Worker>;

  stats: DispatchStat[];

  notifications: string[];

  waitingReasons: Record<string, string>;

  /** Снятия с работы, которые ждут решения начальника смены (режим cascadeConfirm) */
  cascadeProposals: Record<string, CascadeProposal>;

  changed: boolean;
}

export function sortQueuedBySla(
  taskList: OtoTask[],
  workerIdx: Map<string, Worker>,
  busy: Set<string>,
  standById: Map<string, Stand>,
  calculateEta: (w: Worker, stand: Stand) => TaskCrewMember
): OtoTask[] {
  const scored = taskList.map(q => {
    const stand = standById.get(q.standId);
    let minEta = Infinity;
    if (stand) {
      if (q.crew.length > 0) {
        const members = q.crew.map(m => workerIdx.get(m.workerId)).filter((w): w is Worker => !!w);
        const allFree = members.length === q.crew.length &&
          members.every(w => !busy.has(w.id) && isAvailableWorker(w));
        if (allFree) {
          minEta = Math.max(...members.map(w => calculateEta(w, stand).etaMinutes));
        }
      } else {
        for (const w of workerIdx.values()) {
          if (busy.has(w.id)) continue;
          if (!canServe(w, q.categoryCode, stand.aircraftType)) continue;
          if (isAvailableWorker(w)) {
            const eta = calculateEta(w, stand).etaMinutes;
            if (eta < minEta) minEta = eta;
          }
        }
      }
    }
    const slack = minEta === Infinity
      ? 1e6 - (q.elapsedQueueSec || 0) / 60
      : q.slaLimitMinutes - (q.elapsedQueueSec || 0) / 60 - minEta;
    const base = q.priority === 'AOG' ? -1e9 : 0;
    return { q, score: base + slack };
  });
  return scored.sort((a, b) => a.score - b.score).map(s => s.q);
}

export function pathSpeedFor(member: TaskCrewMember): number {
  let totalPct = 0;
  for (let i = 0; i < member.waypoints.length - 1; i++) {
    totalPct += Math.hypot(
      member.waypoints[i + 1].x - member.waypoints[i].x,
      member.waypoints[i + 1].y - member.waypoints[i].y
    );
  }
  const etaSimSec = Math.max(1, member.etaMinutes * 60);
  return Math.max(0.01, totalPct / etaSimSec);
}

/**
 * Борт не закреплён за стоянкой: на время вызова стоянка несёт тип того борта, что на ней стоит.
 * Так допуски проверяются по настоящему типу во всех ветках назначения.
 */
function withCallAircraft(stands: Map<string, Stand>, tasks: OtoTask[]): Map<string, Stand> {
  let out: Map<string, Stand> | null = null;
  for (const t of tasks) {
    if (t.status === 'COMPLETED' || !t.aircraftType) continue;
    const st = stands.get(t.standId);
    const type = normalizeAircraftType(t.aircraftType);
    if (!st || normalizeAircraftType(st.aircraftType) === type) continue;
    out ??= new Map(stands);
    out.set(t.standId, { ...st, aircraftType: type });
  }
  return out ?? stands;
}

export function computeDispatchPlan(ctx: DispatcherContext): DispatcherOutput {
  const tStart = performance.now();
  const { tasks, workers, calculateEta, findNaiveNearest } = ctx;
  const standById = withCallAircraft(ctx.standById, tasks);

  const queuedAll = tasks.filter(t => t.status === 'QUEUED');

  const dispatchedTasks: Record<string, OtoTask> = {};
  const dispatchedWorkers: Record<string, Worker> = {};
  const newStats: DispatchStat[] = [];
  const notifications: string[] = [];
  const cascadeProposals: Record<string, CascadeProposal> = {};
  const waitingReasons: Record<string, string> = {};

  const naiveEtaByTask: Record<string, number> = {};

  const workerById = new Map<string, Worker>();
  for (const w of workers) workerById.set(w.id, w);

  const busy = new Set<string>();
  const load: Record<string, number> = {};
  for (const t of tasks) {
    if (t.status === 'DISPATCHED' || t.status === 'WORKING' || t.status === 'AWAITING_CLOSE') {
      for (const m of t.crew) {
        busy.add(m.workerId);
        load[m.workerId] = (load[m.workerId] || 0) + 1;
      }
    }
  }

  const etaMemo = new Map<string, TaskCrewMember>();
  const fastCalculateEta = (w: Worker, stand: Stand, reqVeh?: VehicleKind): TaskCrewMember => {
    const key = `${w.id}_${stand.id}_${Math.round(w.x * 10)}_${Math.round(w.y * 10)}_${reqVeh || ''}`;
    let cached = etaMemo.get(key);
    if (!cached) {
      cached = calculateEta(w, stand, undefined, undefined, reqVeh);
      etaMemo.set(key, cached);
    }
    return cached;
  };

  // Фиксация назначения сотрудника. Если маршрут идет через автопарк, машина
  // списывается из общего пула; если последнюю машину уже забрали в этом же
  // цикле — маршрут пересчитывается с актуальным состоянием пула.
  const commitWorker = (w: Worker, member: TaskCrewMember, stand: Stand, taskId: string, reqVeh?: VehicleKind): TaskCrewMember => {
    let final = member;
    let vehicle = w.vehicle;
    let borrowedVehicleFrom = w.borrowedVehicleFrom;
    let borrowedVehicleKind = w.borrowedVehicleKind;
    let borrowedVehicleNo = w.borrowedVehicleNo;
    let ownVehicleParked = w.ownVehicleParked;
    if (member.viaParkingId) {
      if (!takeVehicle(member.viaParkingId, reqVeh)) {
        final = calculateEta(w, stand, undefined, undefined, reqVeh);
        if (final.viaParkingId && !takeVehicle(final.viaParkingId, reqVeh)) final = { ...final, viaParkingId: undefined };
      }
      if (final.viaParkingId) {
        // Взятое раньше сдаётся на автопарке: в руках одна машина
        if (w.borrowedVehicleFrom) returnVehicle(w.borrowedVehicleFrom, w.borrowedVehicleKind);
        else if (w.vehicle === 'APRON_VEHICLE') ownVehicleParked = true;
        vehicle = 'APRON_VEHICLE';
        borrowedVehicleFrom = final.viaParkingId;
        borrowedVehicleKind = reqVeh;
        borrowedVehicleNo = nextVehicleNo(workers.map(x => dispatchedWorkers[x.id] ?? x).filter(x => x.id !== w.id), final.viaParkingId, reqVeh);
      }
      etaMemo.clear(); // пул изменился — кэш ETA для пеших больше не актуален
    }
    dispatchedWorkers[w.id] = {
      ...w,
      vehicle,
      borrowedVehicleFrom,
      borrowedVehicleKind,
      borrowedVehicleNo,
      ownVehicleParked,
      // Путь через МТК оставляет свою машину у портала; путь, который её забирает, — освобождает
      carAtMtk: final.leavesCarAtMtk ?? (final.reclaimsCarAtMtk ? undefined : w.carAtMtk),
      status: 'IN_TRANSIT' as WorkerStatus,
      currentTaskId: taskId,
      pathWaypoints: final.waypoints,
      pathSpeedPctPerSimSec: pathSpeedFor(final),
      currentSegmentIndex: 0,
      dispatchedCount: (w.dispatchedCount || 0) + 1
    };
    return final;
  };

  // Item 1: SLA-aware ordering (AOG first, then by slack-to-deadline)
  const ordered = sortQueuedBySla(queuedAll, workerById, busy, standById, fastCalculateEta);

  // ---- Выбранный алгоритм (регламент: algorithm, см. core/assignment.ts) ----
  // Ярус кандидата (успевает в норматив, точная квалификация) общий для всех алгоритмов;
  // алгоритм определяет, по чему сравнивать внутри яруса и как раздавать (оптимум или по очереди)
  const algorithm = getRegulation().algorithm;
  const workerRank = new Map(workers.map(w => w.id).sort().map((id, i) => [id, i] as const));
  const zoneCache = new Map<string, string | null>();
  const zoneOf = (stand: Stand): string | null => {
    if (!ctx.facilities || ctx.facilities.length === 0) return null;
    if (!zoneCache.has(stand.id)) {
      let best: string | null = null;
      let bestD = Infinity;
      for (const f of ctx.facilities) {
        const d = Math.hypot(f.x - stand.x, f.y - stand.y);
        if (d < bestD) { bestD = d; best = f.id; }
      }
      zoneCache.set(stand.id, best);
    }
    return zoneCache.get(stand.id) ?? null;
  };
  /** Норматив для яруса: весь или его остаток за вычетом прождённого (тюнинг queueAwareSla) */
  const limitOf = (q: OtoTask): number =>
    getTuning().queueAwareSla ? q.slaLimitMinutes - (q.elapsedQueueSec || 0) / 60 : q.slaLimitMinutes;
  const slotKey = (reqCat: CategoryCode, w: Worker, arrival: number, q: OtoTask, stand: Stand, delay: number, distanceMeters?: number): number => {
    const limit = limitOf(q);
    const tier = candidateTier(reqCat, w.categoryCode, arrival, limit);
    let metric = arrival;
    // Опоздание сверх норматива дорожает квадратично: оптимум делит его между вызовами
    const late = arrival - limit;
    const overdue = getTuning().overdueWeight;
    if (overdue > 0 && late > 0) metric += overdue * late * late;
    if (algorithm === 'DIRECT') metric = Math.hypot(w.x - stand.x, w.y - stand.y) + delay;
    else if (algorithm === 'ZONE') { const z = zoneOf(stand); metric = arrival + (z && w.baseId !== z ? 500 : 0); }
    else if (algorithm === 'FIFO') metric = workerRank.get(w.id) ?? 0;
    else if (getTuning().minDistanceWithinSla && tier === 0) {
      // Двухкритериальная оптимизация ресурса: внутри окна норматива минимизируем пробег техники
      const distKm = (distanceMeters ?? 0) / 1000;
      metric = distKm * 1.5 + arrival * 0.1;
    }
    return tier * TIER_GAP + Math.min(TIER_GAP - 1, Math.max(0, metric));
  };
  /** Порядок раздачи для последовательных алгоритмов: FIFO — по давности вызова, остальные — как в матрице (по срочности) */
  const rowOrderFor = (rowTasks: OtoTask[]): number[] | undefined =>
    algorithm === 'FIFO'
      ? rowTasks.map((_, i) => i).sort((a, b) => (rowTasks[b].elapsedQueueSec || 0) - (rowTasks[a].elapsedQueueSec || 0))
      : undefined;

  // Свободные на начало цикла сотрудники — база для аудита «не дольше любого
  // другого доступного кандидата».
  const initialFree: Worker[] = workers.filter(w =>
    !busy.has(w.id) && isAvailableWorker(w));
  // Одиночные назначения этого цикла, которые будут проверены аудитом в конце
  const auditQueue: { stat: DispatchStat; q: OtoTask; member: TaskCrewMember }[] = [];

  // «Интуитивный» диспетчер: для каждого слота регламентного состава берет
  // ближайшего по прямой свободного сотрудника (как по бумажной схеме);
  // ETA бригады = прибытие последнего члена (как и у системы).
  const naiveCrewFor = (q: OtoTask, stand: Stand, systemWorkerIds: string[]) => {
    const baselineBusy = new Set(busy);
    systemWorkerIds.forEach(workerId => baselineBusy.delete(workerId));
    let maxEta = 0;
    let distance = 0;
    let inadmissible = false;
    let inadmissibleReason: string | undefined;

    for (const r of reqOf(q)) {
      for (let k = 0; k < r.count; k++) {
        const pick = findNaiveNearest(r.categoryCode, stand, workers, baselineBusy);
        if (!pick) return null;
        baselineBusy.add(pick.workerId);
        maxEta = Math.max(maxEta, pick.etaMinutes);
        distance += pick.distanceMeters;

        if (!inadmissible) {
          const w = workerById.get(pick.workerId);
          if (w) {
            const verdict = evaluateWorker(w, { cat: r.categoryCode, aircraftType: stand.aircraftType });
            if (!verdict.ok) {
              inadmissible = true;
              inadmissibleReason = `${w.name}: ${verdict.reason}`;
            }
          }
        }
      }
    }
    return {
      etaMinutes: maxEta,
      distanceMeters: distance,
      inadmissible,
      inadmissibleReason
    };
  };

  const pushStat = (
    q: OtoTask,
    systemEta: number,
    systemDistanceMeters: number,
    systemWorkerIds: string[] = [],
    singleMember?: TaskCrewMember
  ) => {
    const targetStand = standById.get(q.standId);
    if (!targetStand) return undefined;
    const naive = naiveCrewFor(q, targetStand, systemWorkerIds);
    if (!naive) return undefined;
    naiveEtaByTask[q.id] = naive.etaMinutes;
    // Без обрезки нулем: если система медленнее базового метода, это видно в статистике
    const saved = Math.round((naive.etaMinutes - systemEta) * 10) / 10;
    const tEnd = performance.now();
    const algoDurationMs = Number(Math.max(0.01, tEnd - tStart).toFixed(2));
    const now = new Date();
    const createdAt = `${now.toLocaleTimeString('ru-RU', { hour12: false })}.${String(now.getMilliseconds()).padStart(3, '0')}`;
    const stat: DispatchStat = {
      taskId: q.id,
      standLabel: q.standLabel,
      categoryCode: q.categoryCode,
      defectLabel: q.defectLabel,
      intuitiveEtaMinutes: naive.etaMinutes,
      systemEtaMinutes: systemEta,
      intuitiveDistanceMeters: naive.distanceMeters,
      systemDistanceMeters,
      savedMinutes: saved,
      within15: systemEta <= q.slaLimitMinutes,
      baselineWithin15: naive.etaMinutes <= q.slaLimitMinutes,
      crewSize: systemWorkerIds.length || 1,
      intuitiveInadmissible: naive.inadmissible || undefined,
      intuitiveInadmissibleReason: naive.inadmissibleReason,
      algoDurationMs,
      createdAt
    };
    newStats.push(stat);
    if (singleMember) auditQueue.push({ stat, q, member: singleMember });
    return {
      intuitiveEtaMinutes: naive.etaMinutes,
      intuitiveDistanceMeters: naive.distanceMeters,
      algoDurationMs
    };
  };

  // ---- Step 1: manual (user-assembled) crews, in SLA order ----
  for (const qTask of ordered) {
    if (qTask.crew.length === 0) continue;
    const targetStand = standById.get(qTask.standId);
    if (!targetStand) continue;
    if (!qTask.crew.every(hasUsableRoute)) continue;

    let allAvailable = true;
    for (const member of qTask.crew) {
      const w = workerById.get(member.workerId);
      if (!w || busy.has(w.id) || !isAvailableWorker(w)) {
        allAvailable = false;
        break;
      }
    }
    if (!allAvailable) continue;

    const freshMembers: TaskCrewMember[] = qTask.crew.map(member => {
      const w = workerById.get(member.workerId)!;
      busy.add(w.id);
      load[w.id] = (load[w.id] || 0) + 1;
      // Маршрут и ETA пересчитываются на текущий момент (сотрудник мог сдвинуться)
      return commitWorker(w, fastCalculateEta(w, targetStand, qTask.requiredVehicle), targetStand, qTask.id, qTask.requiredVehicle);
    });

    const maxEtaMinutes = Math.max(...freshMembers.map(m => m.etaMinutes));
    const comparison = pushStat(
      qTask,
      maxEtaMinutes,
      freshMembers.reduce((sum, member) => sum + member.distanceMeters, 0),
      freshMembers.map(member => member.workerId)
    );
    dispatchedTasks[qTask.id] = {
      ...qTask,
      status: 'DISPATCHED' as const,
      crew: freshMembers,
      arrivedCount: 0,
      maxEtaMinutes,
      withinSla: maxEtaMinutes <= qTask.slaLimitMinutes,
      intuitiveEtaMinutes: comparison?.intuitiveEtaMinutes,
      intuitiveDistanceMeters: comparison?.intuitiveDistanceMeters,
      reservedWorkerId: undefined
    };
  }

  // ---- Step 2: auto tasks → GLOBAL MIN-COST ASSIGNMENT ----
  // Instead of greedy nearest-first (which collapses a shift when 3-5 calls
  // arrive at once), build a cost matrix and solve with the Hungarian algorithm.
  // Two shapes:
  //  * SINGLE-member calls (crew of exactly one) keep the classic (task × worker)
  //    assignment, including LOOKAHEAD reservations for engineers about to finish
  //    maintenance.
  //  * MULTI-member calls (a regulation crew, e.g. 2×B1 + 1×A for ATA 72) are
  //    assembled by a two-phase flow: first each task's CRITICAL slot — the
  //    required qualification whose nearest free engineer is farthest, i.e. the
  //    member that sets the crew's max ETA — is anchored via Hungarian across
  //    all tasks sharing that qualification; then the remaining slots are filled
  //    with the nearest free engineers of the matching skill. A task dispatches
  //    only with its FULL crew, otherwise it stays QUEUED (no half-crew
  //    maintenance).
  // Cost = ETA × over-qualification + fatigue (rotation fairness) + zone guard
  // + active-load (lookahead) + SLA penalty − priority bonus (see costOf).
  // Проверка наличия требуемого спецтранспорта: если его нигде нет, вызов получает пометку NO_VEHICLE
  const noVehicleIds = new Set<string>();
  for (const q of queuedAll) {
    if (q.requiredVehicle && !hasParkingsWithVehicleKind(q.requiredVehicle)) {
      noVehicleIds.add(q.id);
      const vLabel = VEHICLE_KIND_LABELS[q.requiredVehicle] || q.requiredVehicle;
      const escalation = buildEscalation({
        slaLimitMinutes: q.slaLimitMinutes,
        bestEtaMinutes: null,
        busyQualified: 0,
        notQualified: 0,
        noVehicle: true,
        vehicleLabel: vLabel
      }) ?? undefined;
      waitingReasons[q.id] = `В автопарках нет свободного спецтранспорта (${vLabel}).`;
      dispatchedTasks[q.id] = {
        ...q,
        noVehicle: true,
        escalation,
        waitingReason: waitingReasons[q.id]
      };
    }
  }

  // Проверка досягаемости стоянки: если проезд заблокирован перекрытием дорог, вызов получает пометку NO_ROUTE
  const noRouteIds = new Set<string>();
  const qualifiedByTask = new Map<string, Worker[]>();
  const routeExistsByTask = new Map<string, boolean>();
  const clearedNoRouteTasks = new Map<string, OtoTask>();
  for (const q of queuedAll) {
    if (noVehicleIds.has(q.id)) continue;
    const stand = standById.get(q.standId);
    if (!stand) continue;
    const qualifiedOnShift = workers.filter(w => !w.offShift && canServe(w, q.categoryCode, stand.aircraftType));
    qualifiedByTask.set(q.id, qualifiedOnShift);
    const anyRouteExists = qualifiedOnShift.length > 0
      ? qualifiedOnShift.some(w => hasUsableRoute(fastCalculateEta(w, stand, q.requiredVehicle)))
      : workers.some(w => !w.offShift && hasUsableRoute(fastCalculateEta(w, stand, q.requiredVehicle)));
    routeExistsByTask.set(q.id, anyRouteExists);
    if (!anyRouteExists && workers.length > 0) {
      noRouteIds.add(q.id);
      const escalation = buildEscalation({
        slaLimitMinutes: q.slaLimitMinutes,
        bestEtaMinutes: null,
        busyQualified: 0,
        notQualified: workers.length - qualifiedOnShift.length,
        noRoute: true
      }) ?? undefined;
      waitingReasons[q.id] = 'Проезд заблокирован: нет маршрута к стоянке из-за перекрытия дорог.';
      dispatchedTasks[q.id] = {
        ...q,
        noRoute: true,
        escalation,
        waitingReason: waitingReasons[q.id]
      };
    } else if (q.noRoute) {
      const { noRoute: _nr, escalation: prevEsc, ...rest } = q;
      const nextEsc = prevEsc?.reason === 'NO_ROUTE' ? undefined : prevEsc;
      clearedNoRouteTasks.set(q.id, {
        ...rest,
        ...(nextEsc ? { escalation: nextEsc } : {})
      });
    }
  }

  const autoTasks = ordered
    .filter(t => t.crew.length === 0 && !noRouteIds.has(t.id) && !noVehicleIds.has(t.id))
    .map(t => clearedNoRouteTasks.get(t.id) ?? t);
  if (autoTasks.length > 0) {
    const freeByBase = new Map<string, number>();
    for (const w of workers) {
      if (busy.has(w.id)) continue;
      if (isAvailableWorker(w)) {
        freeByBase.set(w.baseId, (freeByBase.get(w.baseId) || 0) + 1);
      }
    }

    // Valid reservations: a reserved engineer is still mid-maintenance and
    // will finish + travel in `eta`. A reservation only HARD-BLOCKS its task
    // against engineers that are genuinely farther away — a closer free
    // engineer takes over immediately instead of waiting for the south guy.
    const reservation = new Map<string, { w: Worker; eta: number }>();
    for (const q of autoTasks) {
      if (!q.reservedWorkerId) continue;
      const rw = workerById.get(q.reservedWorkerId);
      if (!rw || rw.status !== 'WORKING_ON_SITE') continue;
      const active = tasks.find(t => t.id === rw.currentTaskId && (t.status === 'WORKING' || t.status === 'AWAITING_CLOSE'));
      if (!active) continue;
      const stand = standById.get(q.standId);
      if (!stand) continue;
      const remainingSimMin = Math.max(0, ((active.targetWorkSec || 120) - (active.elapsedWorkSec || 0)) / 60);
      const travel = fastCalculateEta(rw, stand).etaMinutes;
      reservation.set(q.id, { w: rw, eta: remainingSimMin + travel });
    }

    // Лексикографическая стоимость: −приоритет, уровень кандидата, ETA и
    // tie-break (усталость, защита баз, загрузка) с весом не более
    // TIE_BUDGET / rows на строку — сумма tie-break по всей матрице меньше 0.1 мин
    // и не может перевесить реальную разницу ETA.
    const costOf = (arrival: number, w: Worker, q: OtoTask, delay: number, reqCat: CategoryCode, rows: number, stand: Stand, distanceMeters?: number): number => {
      const fatigue = getTuning().fatigueTieBreak ? Math.min(w.dispatchedCount || 0, FATIGUE_CAP) / FATIGUE_CAP : 0;
      const zone = delay === 0 && (freeByBase.get(w.baseId) || 0) - 1 < 2 ? 1 : 0;
      const activeLoad = delay > 0 ? Math.min(1, (load[w.id] || 0) / 3) : 0;
      const tie = ((fatigue * 0.5 + zone * 0.3 + activeLoad * 0.2) * TIE_BUDGET) / Math.max(1, rows);
      return slotKey(reqCat, w, arrival, q, stand, delay, distanceMeters) + tie - priorityBonus(q.priority);
    };

    // ---- Step 2: Priority-tiered dispatch (AOG -> URGENT -> ROUTINE) ----
    // Ни одна плановая задача не имеет права отобрать ресурс у критической (AOG/URGENT).
    // Внутри каждого приоритета сначала комплектуются дефицитные многосоставные бригады,
    // затем венгерским алгоритмом оптимизируются одиночные назначения.
    const reservedNow = new Set<string>();

    const dispatchSingleBatch = (singleTasks: OtoTask[]) => {
      let pendingSingles = singleTasks.filter(t => !dispatchedTasks[t.id]);
      for (let round = 0; round < 12 && pendingSingles.length > 0; round++) {
        const deferred: OtoTask[] = [];
        interface CandidateCol { w: Worker; delay: number; member: TaskCrewMember | null; }
        const candidates: CandidateCol[] = [];
        for (const w of workerById.values()) {
          if (isAvailableWorker(w)) {
            if (busy.has(w.id)) continue;
            candidates.push({ w, delay: 0, member: null });
          } else if (w.status === 'WORKING_ON_SITE' && getTuning().lookahead) {
            // Lookahead column: engineer finishing maintenance is an almost-free
            // candidate. Cost = remaining work + travel.
            const active = tasks.find(t => t.id === w.currentTaskId && (t.status === 'WORKING' || t.status === 'AWAITING_CLOSE'));
            if (!active || reservedNow.has(w.id)) continue;
            const remainingSimMin = Math.max(0, ((active.targetWorkSec || 120) - (active.elapsedWorkSec || 0)) / 60);
            candidates.push({ w, delay: remainingSimMin, member: null });
          }
        }

        // Only tasks with at least ONE eligible candidate enter the matrix.
        const matrixTasks: { task: OtoTask; eligible: number[] }[] = [];
        for (const q of pendingSingles) {
          const stand = standById.get(q.standId);
          if (!stand) continue;
          const eligible: number[] = [];
          for (let ci = 0; ci < candidates.length; ci++) {
            const { w } = candidates[ci];
            if (canServe(w, q.categoryCode, stand.aircraftType)) eligible.push(ci);
          }
          if (eligible.length > 0) matrixTasks.push({ task: q, eligible });
        }

        const costMatrix: number[][] = [];
        const etaCache: (TaskCrewMember | null)[][] = matrixTasks.map(() => new Array(candidates.length).fill(null));

        for (let ti = 0; ti < matrixTasks.length; ti++) {
          const q = matrixTasks[ti].task;
          const stand = standById.get(q.standId);
          const row: number[] = [];
          for (let ci = 0; ci < candidates.length; ci++) {
            const { w, delay } = candidates[ci];
            if (!stand || !canServe(w, q.categoryCode, stand.aircraftType)) { row.push(INF); continue; }
            const member = fastCalculateEta(w, stand, q.requiredVehicle);
            etaCache[ti][ci] = member;
            row.push(hasUsableRoute(member)
              ? costOf(delay + member.etaMinutes, w, q, delay, q.categoryCode, matrixTasks.length, stand, member.distanceMeters)
              : INF);
          }
          costMatrix.push(row);
        }

        const assignment = solveAssignment(costMatrix, algorithm, rowOrderFor(matrixTasks.map(m => m.task)));
        for (let ti = 0; ti < assignment.length; ti++) {
          const ci = assignment[ti];
          if (ci < 0 || ci >= candidates.length) continue;
          const q = matrixTasks[ti].task;
          const cand = candidates[ci];
          const member = cand.member || etaCache[ti][ci];
          if (!member || !hasUsableRoute(member)) continue;

          const targetStand = standById.get(q.standId);
          if (!targetStand) continue;

          if (cand.delay > 0) {
            // Lookahead wins → reserve the call for the engineer who is about to finish
            if (dispatchedTasks[q.id]) continue;
            dispatchedTasks[q.id] = { ...q, reservedWorkerId: cand.w.id };
            reservedNow.add(cand.w.id);
            if (!reservation.has(q.id)) {
              notifications.push(`Задача ${q.id} (${q.priority}) зарезервирована за ${cand.w.name} — закончит ТО и выедет сразу, не возвращаясь в базу.`);
            }
            continue;
          }

          // Машину на этот маршрут уже забрали в этом круге: вызов решается заново
          if (member.viaParkingId && !vehicleLeft(member.viaParkingId, q.requiredVehicle)) { deferred.push(q); continue; }

          const committed = commitWorker(cand.w, member, targetStand, q.id, q.requiredVehicle);
          busy.add(cand.w.id);
          load[cand.w.id] = (load[cand.w.id] || 0) + 1;

          const comparison = pushStat(q, committed.etaMinutes, committed.distanceMeters, [committed.workerId], committed);
          dispatchedTasks[q.id] = {
            ...q,
            status: 'DISPATCHED' as const,
            crew: [committed],
            arrivedCount: 0,
            maxEtaMinutes: committed.etaMinutes,
            withinSla: committed.etaMinutes <= q.slaLimitMinutes,
            intuitiveEtaMinutes: comparison?.intuitiveEtaMinutes,
            intuitiveDistanceMeters: comparison?.intuitiveDistanceMeters,
            reservedWorkerId: undefined
          };
        }
        // Без единого назначения за круг дальше считать незачем: вызовы ждут следующего шага
        if (deferred.length === pendingSingles.length) break;
        pendingSingles = deferred;
      }
    };

    const dispatchMultiBatch = (multiTasks: OtoTask[]) => {
      const activeMulti = multiTasks.filter(t => !dispatchedTasks[t.id]);
      if (activeMulti.length === 0) return;

      // A crew starts only when EVERY member is free, so lookahead reservations
      // never apply here — candidates are strictly the currently free engineers.
      const freePool: Worker[] = [];
      for (const w of workerById.values()) {
        if (isAvailableWorker(w)) {
          if (!busy.has(w.id)) freePool.push(w);
        }
      }
      const usedIds = new Set<string>();

      // Спецтехника одна на бригаду: её везёт специалист категории, которая
      // подписывает допуск (CRS), остальные едут своим ходом
      const gseCatOf = (q: OtoTask): CategoryCode | null => {
        if (!q.requiredVehicle) return null;
        const reqs = reqOf(q);
        return reqs.some(r => r.categoryCode === q.categoryCode) ? q.categoryCode : reqs[0].categoryCode;
      };

      const pickNearestFor = (cat: CategoryCode, q: OtoTask, stand: Stand, withGse = false): { w: Worker; member: TaskCrewMember; eff: number } | null => {
        let best: { w: Worker; member: TaskCrewMember; eff: number } | null = null;
        for (const w of freePool) {
          if (usedIds.has(w.id)) continue;
          if (!canServe(w, cat, stand.aircraftType)) continue;
          const m = fastCalculateEta(w, stand, withGse ? q.requiredVehicle : undefined);
          if (!hasUsableRoute(m)) continue;
          const eff = slotKey(cat, w, m.etaMinutes, q, stand, 0, m.distanceMeters);
          if (!best || eff < best.eff) best = { w, member: m, eff };
        }
        return best;
      };

      // Critical slot: the required qualification with the WORST best-achievable
      // ETA is the binding member (it sets the crew's max). Anchor it globally.
      const critByTask = new Map<string, { cat: CategoryCode; stand: Stand }>();
      for (const q of activeMulti) {
        const stand = standById.get(q.standId);
        if (!stand) continue;
        let worstCat: CategoryCode | null = null;
        let worstEta = -Infinity;
        let feasible = true;
        for (const r of reqOf(q)) {
          const p = pickNearestFor(r.categoryCode, q, stand, r.categoryCode === gseCatOf(q));
          if (!p) { feasible = false; break; }
          if (p.eff > worstEta) { worstEta = p.eff; worstCat = r.categoryCode; }
        }
        if (feasible && worstCat) critByTask.set(q.id, { cat: worstCat, stand });
      }

      const cats = ['B1', 'B2', 'A'] as CategoryCode[];
      const tasksByCrit = new Map<CategoryCode, OtoTask[]>();
      for (const q of activeMulti) {
        const c = critByTask.get(q.id);
        if (!c) continue;
        const arr = tasksByCrit.get(c.cat) || [];
        arr.push(q);
        tasksByCrit.set(c.cat, arr);
      }
      // Process the scarcest critical qualification first, so its engineers are
      // locked in before a Cat-A task can spend them at +30% over-qualification.
      const critOrder = cats.filter(c => tasksByCrit.has(c)).sort((a, b) => {
        const ca = tasksByCrit.get(a)!.length;
        const cb = tasksByCrit.get(b)!.length;
        let na = 0, nb = 0;
        for (const w of freePool) {
          if (usedIds.has(w.id)) continue;
          if (overqualAllowed(a, w.categoryCode)) na++;
          if (overqualAllowed(b, w.categoryCode)) nb++;
        }
        return na / Math.max(1, ca) - nb / Math.max(1, cb);
      });

      const criticalAssignments = new Map<string, { w: Worker; member: TaskCrewMember }>();
      for (const cat of critOrder) {
        const group = tasksByCrit.get(cat)!.filter(q => !dispatchedTasks[q.id]);
        if (group.length === 0) continue;
        const cols: Worker[] = [];
        for (const w of freePool) {
          if (usedIds.has(w.id)) continue;
          if (overqualAllowed(cat, w.categoryCode)) cols.push(w);
        }
        if (cols.length === 0) continue;

        const costMatrix: number[][] = [];
        const etaCache: (TaskCrewMember | null)[][] = group.map(() => new Array(cols.length).fill(null));
        for (let ri = 0; ri < group.length; ri++) {
          const q = group[ri];
          const stand = critByTask.get(q.id)!.stand;
          const row: number[] = [];
          for (let ci = 0; ci < cols.length; ci++) {
            const w = cols[ci];
            if (!canServe(w, cat, stand.aircraftType)) { row.push(INF); continue; }
            const member = fastCalculateEta(w, stand, cat === gseCatOf(q) ? q.requiredVehicle : undefined);
            etaCache[ri][ci] = member;
            row.push(hasUsableRoute(member) ? costOf(member.etaMinutes, w, q, 0, cat, group.length, stand, member.distanceMeters) : INF);
          }
          costMatrix.push(row);
        }
        const assignment = solveAssignment(costMatrix, algorithm, rowOrderFor(group));
        for (let ri = 0; ri < assignment.length; ri++) {
          const ci = assignment[ri];
          if (ci < 0 || ci >= cols.length) continue;
          const q = group[ri];
          const w = cols[ci];
          const member = etaCache[ri][ci];
          if (!member || !hasUsableRoute(member)) continue;
          usedIds.add(w.id);
          criticalAssignments.set(q.id, { w, member });
        }
      }

      // Fill the remaining slots (all-or-nothing), best tasks first.
      const orderedMulti = activeMulti.slice().sort((a, b) => {
        const ra = a.priority === 'AOG' ? 0 : a.priority === 'URGENT' ? 1 : 2;
        const rb = b.priority === 'AOG' ? 0 : b.priority === 'URGENT' ? 1 : 2;
        if (ra !== rb) return ra - rb;
        return (b.elapsedQueueSec || 0) - (a.elapsedQueueSec || 0);
      });

      for (const q of orderedMulti) {
        if (dispatchedTasks[q.id]) continue;
        const stand = critByTask.get(q.id)?.stand;
        if (!stand) continue;

        const need: Record<CategoryCode, number> = { B1: 0, B2: 0, A: 0 };
        for (const r of reqOf(q)) need[r.categoryCode] += r.count;
        const picked: { w: Worker; member: TaskCrewMember; gse?: boolean }[] = [];
        const crit = criticalAssignments.get(q.id);
        const critCat = critByTask.get(q.id)?.cat;
        const gseCat = gseCatOf(q);
        let gseAssigned = false;
        if (crit && critCat) {
          gseAssigned = critCat === gseCat;
          picked.push({ ...crit, gse: gseAssigned });
          // Слот, который закрывает критический член, — это критическая КАТЕГОРИЯ
          need[critCat] -= 1;
        }

        let ok = true;
        for (const cat of cats) {
          for (let k = 0; k < need[cat]; k++) {
            const withGse = !gseAssigned && cat === gseCat;
            const p = pickNearestFor(cat, q, stand, withGse);
            if (!p) { ok = false; break; }
            usedIds.add(p.w.id);
            if (withGse) gseAssigned = true;
            picked.push({ w: p.w, member: p.member, gse: withGse });
          }
          if (!ok) break;
        }

        if (!ok || picked.length !== totalSlots(reqOf(q))) {
          for (const p of picked) usedIds.delete(p.w.id);
          continue;
        }

        const vehicleMissing = picked.some(p =>
          p.member.viaParkingId && !vehicleLeft(p.member.viaParkingId, p.gse ? q.requiredVehicle : undefined)
        );
        if (vehicleMissing) {
          for (const p of picked) usedIds.delete(p.w.id);
          continue;
        }

        const crew: TaskCrewMember[] = [];
        for (const p of picked) {
          busy.add(p.w.id);
          load[p.w.id] = (load[p.w.id] || 0) + 1;
          crew.push(commitWorker(p.w, p.member, stand, q.id, p.gse ? q.requiredVehicle : undefined));
        }
        const maxEta = Math.max(...crew.map(m => m.etaMinutes));
        const comparison = pushStat(
          q,
          maxEta,
          crew.reduce((sum, member) => sum + member.distanceMeters, 0),
          crew.map(member => member.workerId)
        );
        dispatchedTasks[q.id] = {
          ...q,
          status: 'DISPATCHED' as const,
          crew,
          arrivedCount: 0,
          maxEtaMinutes: maxEta,
          withinSla: maxEta <= q.slaLimitMinutes,
          intuitiveEtaMinutes: comparison?.intuitiveEtaMinutes,
          intuitiveDistanceMeters: comparison?.intuitiveDistanceMeters,
          reservedWorkerId: undefined
        };
        notifications.push(`Бригада собрана: ${crew.map(c => `${c.workerName} (Cat ${c.categoryCode}, ${c.etaMinutes} мин)`).join(' + ')} → ${q.standLabel} (max ETA ${maxEta} мин).`);
      }
    };

    const PRIORITY_TIERS: TaskPriority[] = ['AOG', 'URGENT', 'ROUTINE'];
    for (const priorityTier of PRIORITY_TIERS) {
      const tierTasks = autoTasks.filter(t => t.priority === priorityTier && !dispatchedTasks[t.id]);
      if (tierTasks.length === 0) continue;

      // 1. Сначала многосоставные бригады в рамках данного приоритета
      dispatchMultiBatch(tierTasks.filter(t => totalSlots(reqOf(t)) > 1));

      // 2. Затем одиночные назначения данного приоритета через венгерский алгоритм
      dispatchSingleBatch(tierTasks.filter(t => totalSlots(reqOf(t)) === 1));
    }
  }

  // ---- Step 3: re-dispatch in-flight tasks whose crew is still far away ----
  // The "one guy walks across the apron while free people stand near the
  // target" case: an already-DISPATCHED task may have a crew member still
  // IN_TRANSIT while a FREE worker of the right category is now closer.
  // Any not-yet-arrived member is replaceable (even if a colleague already
  // reached the aircraft); only fully-arrived crews are left alone. Only switch
  // when the gain is meaningful (REASSIGN_GAIN_MIN) to avoid churning workers
  // back and forth on every completion — near/over the SLA deadline the
  // threshold tightens so any real improvement is grabbed.
  const { reassignGainMin: REASSIGN_GAIN_MIN, reassignGainTightMin: REASSIGN_GAIN_MIN_TIGHT } = getTuning();
  for (const task of getTuning().reassign ? tasks : []) {
    // Человека выбрал начальник смены с причиной: система его не подменяет
    if (task.overrideReason) continue;
    if (task.status !== 'DISPATCHED') continue;
    if (dispatchedTasks[task.id]) continue; // just assigned this pass
    if (task.crew.length === 0) continue;
    // Everything already arrived → maintenance is running, nothing to swap.
    if ((task.arrivedCount || 0) >= task.crew.length) continue;

    const stand = standById.get(task.standId);
    if (!stand) continue;

    // Самый дальний из ещё едущих — кандидат на замену. Оставшийся путь
    // считается от того места, где он сейчас: ETA при выезде и счётчик пути
    // задачи устаревают (прошлая переброска обнуляет счётчик для всей бригады,
    // и почти доехавший выглядел бы «в 12 минутах»).
    let slowestMember: TaskCrewMember | null = null;
    let remainingTransit = -Infinity;
    for (const m of task.crew) {
      const w = workerById.get(m.workerId);
      if (!w || w.status !== 'IN_TRANSIT') continue;
      const live = fastCalculateEta(w, stand);
      const left = hasUsableRoute(live) ? live.etaMinutes : Math.max(0, m.etaMinutes - (task.elapsedTransitSec || 0) / 60);
      if (left > remainingTransit) { remainingTransit = left; slowestMember = m; }
    }
    if (!slowestMember) continue;

    // Find the closest FREE worker (matching category) who beats the slowest
    // member's remaining transit by a meaningful margin
    const gainRequired = (task.maxEtaMinutes || 0) > task.slaLimitMinutes ? REASSIGN_GAIN_MIN_TIGHT : REASSIGN_GAIN_MIN;
    let bestFree: Worker | null = null;
    let bestMember: TaskCrewMember | null = null;
    // Замена только той же квалификацией, что у заменяемого члена бригады.
    // Переход между секторами (тоннель) уже учтен в ETA по дорожному графу.
    for (const w of workerById.values()) {
      if (busy.has(w.id)) continue;
      if (!isAvailableWorker(w)) continue;
      if (w.categoryCode !== slowestMember.categoryCode) continue;
      // Те же ограничения, что при назначении: допуск на тип ВС этой стоянки
      if (!canServe(w, slowestMember.categoryCode, stand.aircraftType)) continue;
      const member = fastCalculateEta(w, stand, slowestMember.borrowedVehicleKind);
      if (!hasUsableRoute(member)) continue;
      if (member.etaMinutes >= remainingTransit - gainRequired) continue;
      if (!bestMember || member.etaMinutes < bestMember.etaMinutes) {
        bestFree = w;
        bestMember = member;
      }
    }
    if (!bestFree || !bestMember) continue;

    // Switch: the free worker takes the task, the old far one stops and idles
    busy.add(bestFree.id);
    load[bestFree.id] = (load[bestFree.id] || 0) + 1;
    const swapped = commitWorker(bestFree, bestMember, stand, task.id, slowestMember.borrowedVehicleKind);

    const oldWorker = workerById.get(slowestMember.workerId);
    if (oldWorker) {
      if (oldWorker.borrowedVehicleFrom) {
        returnVehicle(oldWorker.borrowedVehicleFrom, oldWorker.borrowedVehicleKind);
        etaMemo.clear();
      }
      dispatchedWorkers[oldWorker.id] = {
        ...oldWorker,
        status: oldWorker.isPatrolPreference ? 'FREE_PATROLLING' as WorkerStatus : 'FREE_STATIONARY' as WorkerStatus,
        currentTaskId: undefined,
        pathWaypoints: undefined,
        pathSpeedPctPerSimSec: undefined,
        currentSegmentIndex: 0,
        ...(oldWorker.borrowedVehicleFrom ? {
          vehicle: (oldWorker.ownVehicleParked ? 'APRON_VEHICLE' : 'WALK') as VehicleType,
          borrowedVehicleFrom: undefined,
          borrowedVehicleKind: undefined,
          borrowedVehicleNo: undefined,
          ownVehicleParked: undefined
        } : {})
      };
    }

    const newCrew = task.crew.map(m =>
      m.workerId === slowestMember.workerId ? swapped : m
    );
    const newMaxEta = Math.max(...newCrew.map(m => m.etaMinutes));
    const comparison = pushStat(task, newMaxEta, newCrew.reduce((sum, member) => sum + member.distanceMeters, 0), newCrew.map(member => member.workerId));
    dispatchedTasks[task.id] = {
      ...task,
      crew: newCrew,
      arrivedCount: 0,
      maxEtaMinutes: newMaxEta,
      withinSla: newMaxEta <= task.slaLimitMinutes,
      intuitiveEtaMinutes: comparison?.intuitiveEtaMinutes,
      intuitiveDistanceMeters: comparison?.intuitiveDistanceMeters,
      elapsedTransitSec: 0,
      reservedWorkerId: undefined
    };
    notifications.push(`Задача ${task.id} перекинута на ${bestFree.name} — он ближе к стоянке, чем ${slowestMember.workerName}.`);
  }

  // ---- Step 4: priority preemption / cascade reassignment ----
  // "КАСКАДНАЯ ПЕРЕБРОСКА": if a critical call (AOG / 777 about to depart, or
  // an URGENT call already near its deadline) cannot be staffed by ANY free
  // worker within SLA, yank an engineer off a low-priority single-engineer
  // maintenance task that still has real work left, and send him to the
  // critical stand instead. The low-priority task reverts to QUEUED and is
  // re-staffed on the next drain. Guards: only preempt single-member tasks,
  // never tasks near completion, never AOG, and only when the reassignment
  // truly saves the high SLA (no pointless churn). Инженера, который уже начал
  // ремонт (осмотр позади), система сама не снимает: только предложение начальнику смены.
  const aircraftWeight = (task: OtoTask): number => {
    const t = task.aircraftType || '';
    if (t.includes('777') || t.includes('A350') || t.includes('777-300ER')) return 3.0;
    if (t.includes('A320') || t.includes('A321') || t.includes('737') || t.includes('A330')) return 1.5;
    return 1.0; // Superjet 100 / прочие
  };
  const defectSeverity = (task: OtoTask): number => {
    const d = (task.defectLabel || '') + ' ' + (task.categoryLabel || '');
    if (d.includes('двигател') || d.includes('Электрическое') || d.includes('ATA 72') || d.includes('ATA 24')) return 2.0;
    if (d.includes('Шасси') || d.includes('Навигация') || d.includes('ВСУ')) return 1.0;
    return 0.5;
  };
  // P = AircraftWeight × DefectSeverity × (15 / max(1, minutesToDeparture))
  const priorityScore = (task: OtoTask): number => {
    const minutesToDeparture = Math.max(1, (task.slaLimitMinutes || 15) - (task.elapsedQueueSec || 0) / 60);
    const sev = task.priority === 'AOG' ? Math.max(2.5, defectSeverity(task)) : defectSeverity(task);
    return (aircraftWeight(task) * sev * 15) / minutesToDeparture;
  };
  // Пороги каскада — см. dispatchTuning.ts и docs/economics/METRICS_RATIONALE.md
  const {
    preemptAogScore: PREEMPT_HIGH_MIN, preemptUrgentScore: PREEMPT_HIGH_MIN_URGENT,
    preemptLowMax: PREEMPT_LOW_MAX, preemptAlmostDone: PREEMPT_ALMOST_DONE
  } = getTuning();

  /** Через сколько минут зарезервированный инженер будет у борта: остаток работ + путь */
  const reservedArrival = (workerId: string, stand: Stand): number => {
    const w = workerById.get(workerId);
    if (!w || w.status !== 'WORKING_ON_SITE') return Infinity;
    const active = tasks.find(t => t.id === w.currentTaskId && (t.status === 'WORKING' || t.status === 'AWAITING_CLOSE'));
    const remaining = active ? Math.max(0, ((active.targetWorkSec || 120) - (active.elapsedWorkSec || 0)) / 60) : 0;
    return remaining + fastCalculateEta(w, stand).etaMinutes;
  };

  /**
   * Ремонт начат: осмотр позади, идёт устранение (борт вскрыт). С такой работы система
   * сама не снимает — только предлагает начальнику смены. Пока бригада на осмотре или ждёт
   * деталь, ремонт не начат.
   */
  const inspectPct = getRegulation().mccInspectPct;
  const proposedVictimWorkerIds = new Set<string>();

  for (const highTask of getTuning().cascade ? ordered : []) {
    if (highTask.status !== 'QUEUED') continue;
    const prior = dispatchedTasks[highTask.id];
    if (prior) {
      // Уже назначен — каскад не нужен. Резерв «доделает и поедет» тоже годится,
      // но только если инженер успеет в норматив: иначе критический вызов ждал бы
      // конца чужих плановых работ, а каскад его бы спас
      if (!(prior.status === 'QUEUED' && prior.reservedWorkerId)) continue;
      const stand = standById.get(highTask.standId);
      if (!stand || reservedArrival(prior.reservedWorkerId, stand) <= highTask.slaLimitMinutes) continue;
    }
    const highEnough = highTask.priority === 'AOG'
      ? priorityScore(highTask) >= PREEMPT_HIGH_MIN
      : highTask.priority === 'URGENT' && priorityScore(highTask) >= PREEMPT_HIGH_MIN_URGENT;
    if (!highEnough) continue; // only critical AOG / near-deadline URGENT may cascade

    const highStand = standById.get(highTask.standId);
    if (!highStand) continue;

    // Best achievable ETA with a FREE worker; if someone can still make SLA,
    // no need to preempt — Hungarian already staffed or will staff them.
    let bestFreeEta = Infinity;
    let bestFreeMember: TaskCrewMember | null = null;
    for (const w of workerById.values()) {
      if (busy.has(w.id)) continue;
      if (!isAvailableWorker(w)) continue;
      // Только тот, кого можно назначить (категория и допуск на тип ВС): иначе
      // свободный без допуска «успевал бы в норматив» и отменял нужный каскад
      if (!canServe(w, highTask.categoryCode, highStand.aircraftType)) continue;
      const member = fastCalculateEta(w, highStand, highTask.requiredVehicle);
      if (member.etaMinutes < bestFreeEta) { bestFreeEta = member.etaMinutes; bestFreeMember = member; }
    }
    // Free workers can still meet the SLA → the normal dispatcher is enough.
    if (bestFreeEta <= highTask.slaLimitMinutes) continue;

    // No free worker meets SLA → look for a low-priority single-engineer
    // WORKING or DISPATCHED task whose engineer is close to the critical stand.
    const allowDispatched = getTuning().cascadeDispatched;
    let bestVictim: { lowTask: OtoTask; worker: Worker; member: TaskCrewMember; started: boolean; isDispatched: boolean } | null = null;
    for (const lowTask of tasks) {
      const isDispatched = lowTask.status === 'DISPATCHED';
      if (lowTask.status !== 'WORKING' && (!allowDispatched || !isDispatched)) continue;
      if (dispatchedTasks[lowTask.id]) continue;
      if (lowTask.priority === 'AOG') continue;
      if (lowTask.crew.length !== 1) continue; // multi-engineer crews are not yanked
      if (lowTask.overrideReason) continue;
      if (priorityScore(lowTask) > PREEMPT_LOW_MAX) continue;
      // Don't yank someone who is almost done with maintenance (wasteful)
      const progress = isDispatched ? 0 : (lowTask.elapsedWorkSec || 0) / (lowTask.targetWorkSec || 120);
      if (progress > PREEMPT_ALMOST_DONE) continue;

      const victimWorker = workerById.get(lowTask.crew[0].workerId);
      if (!victimWorker) continue;
      if (proposedVictimWorkerIds.has(victimWorker.id)) continue;
      if (!isDispatched && victimWorker.status !== 'WORKING_ON_SITE') continue;
      if (highTask.cascadeDeclinedWorkerIds?.includes(victimWorker.id)) continue;
      if (highTask.cascadeApprovedWorkerId && highTask.cascadeApprovedWorkerId !== victimWorker.id) continue;
      if (!canServe(victimWorker, highTask.categoryCode, highStand.aircraftType)) continue;

      const member = fastCalculateEta(victimWorker, highStand, highTask.requiredVehicle);
      if (!hasUsableRoute(member)) continue;
      // Must beat the best free worker by a meaningful margin AND still make SLA
      if (member.etaMinutes > highTask.slaLimitMinutes) continue;
      if (member.etaMinutes >= bestFreeEta) continue;

      // Сначала те, кто ещё в пути (isDispatched, минимальный ущерб процессу),
      // затем те, кто ещё не начал ремонт (осмотр/деталь),
      // затем начавшие ремонт. Среди равных — кто раньше у борта.
      const started = isDispatched ? false : repairStarted(lowTask, inspectPct);
      const tier = isDispatched ? 0 : (started ? 2 : 1);
      const bestTier = bestVictim ? (bestVictim.isDispatched ? 0 : (bestVictim.started ? 2 : 1)) : 999;
      if (!bestVictim || tier < bestTier
        || (tier === bestTier && member.etaMinutes < bestVictim.member.etaMinutes)) {
        bestVictim = { lowTask, worker: victimWorker, member, started, isDispatched };
      }
    }
    if (!bestVictim) continue;

    const { lowTask, worker, member, started, isDispatched } = bestVictim;
    // Режим с подтверждением или инженер уже у борта (WORKING / AWAITING_CLOSE):
    // снятие с вызова после перехода «В работе» требует обязательного подтверждения старшего смены (Кр. 15)
    const onSite = lowTask.status === 'WORKING' || lowTask.status === 'AWAITING_CLOSE';
    if ((getTuning().cascadeConfirm || started || onSite) && highTask.cascadeApprovedWorkerId !== worker.id) {
      cascadeProposals[highTask.id] = {
        workerId: worker.id,
        workerName: worker.name,
        lowTaskId: lowTask.id,
        lowStandLabel: lowTask.standLabel,
        progressPct: isDispatched ? 0 : Math.round(100 * (lowTask.elapsedWorkSec || 0) / (lowTask.targetWorkSec || 120)),
        etaMinutes: member.etaMinutes,
        ...(started ? { repairStarted: true } : {})
      };
      proposedVictimWorkerIds.add(worker.id);
      continue;
    }
    // Резерв, который заменяет каскад, больше не объявляется
    for (let i = notifications.length - 1; i >= 0; i--) {
      if (notifications[i].startsWith(`Задача ${highTask.id} (`) && notifications[i].includes('зарезервирована')) notifications.splice(i, 1);
    }

    // CASCADE: reassign the engineer to the critical task
    proposedVictimWorkerIds.add(worker.id);
    const preempted = commitWorker(worker, member, highStand, highTask.id, highTask.requiredVehicle);

    // High task becomes DISPATCHED with the preempted engineer
    const comparison = pushStat(highTask, preempted.etaMinutes, preempted.distanceMeters, [preempted.workerId], preempted);
    dispatchedTasks[highTask.id] = {
      ...highTask,
      status: 'DISPATCHED' as const,
      crew: [preempted],
      arrivedCount: 0,
      maxEtaMinutes: preempted.etaMinutes,
      withinSla: preempted.etaMinutes <= highTask.slaLimitMinutes,
      intuitiveEtaMinutes: comparison?.intuitiveEtaMinutes,
      intuitiveDistanceMeters: comparison?.intuitiveDistanceMeters,
      reservedWorkerId: undefined
    };

    // Low task reverts to QUEUED and will be re-staffed on the next drain.
    // Начатый ремонт не обнуляется: борт уже вскрыт, следующий инженер продолжает
    dispatchedTasks[lowTask.id] = {
      ...lowTask,
      status: 'QUEUED' as const,
      crew: [],
      arrivedCount: 0,
      maxEtaMinutes: 12.0,
      elapsedWorkSec: started ? lowTask.elapsedWorkSec : 0,
      elapsedTransitSec: 0,
      reservedWorkerId: undefined,
      partPlan: lowTask.partPlan?.mode === 'VIA_STORE' ? undefined : lowTask.partPlan,
      removedWorkers: [
        ...(lowTask.removedWorkers || []),
        { workerId: worker.id, workerName: worker.name, reason: `Каскадное снятие на ${highTask.id} (${highTask.priority})`, atSimSec: ctx.simClockSec ?? 0 }
      ]
    };
    waitingReasons[lowTask.id] = `Инженер ${worker.name} перенаправлен на вызов ${highTask.id} (${highTask.priority}). Ожидание бригады.`;
    if (dispatchedWorkers[worker.id]) {
      workerById.set(worker.id, dispatchedWorkers[worker.id]);
    }

    const fromAction = isDispatched ? `снят с пути на ${lowTask.standLabel}` : `снят с ${lowTask.id}`;
    notifications.push(`КАСКАДНОЕ ПЕРЕНАЗНАЧЕНИЕ: ${worker.name} ${fromAction} и направлен на ${highTask.standLabel} (${highTask.aircraftType}) — критический вызов ${highTask.id}.`);
  }

  // ---- Step 5: proactive hot-standby repositioning ----
  // ПРЕДИКТИВНАЯ РАССТАНОВКА: in idle time (no queued calls), redistribute
  // FREE_STATIONARY engineers from over-covered bases toward under-covered
  // apron zones, so a future call at a remote stand is answered from a nearby
  // duty post instead of a 15-minute walk across the apron. Runs only when the
  // queue is empty (so it never competes with real dispatch), moves at most a
  // couple engineers per pass, and only when the coverage gap is meaningful.
  const queuedAfter = tasks.filter(t => t.status === 'QUEUED');
  if (queuedAfter.length === 0 && getTuning().reposition) {
    const STATIONARY_MIN_PER_BASE = 1;  // keep at least this many idle per base
    const REPOSITION_GAIN_MIN = getTuning().repositionGainMin;
    const MAX_REPOSITIONS = 2;

    // Group FREE_STATIONARY workers by base; skip patrol-preferred (they roam).
    const stationaryByBase = new Map<string, Worker[]>();
    for (const w of workerById.values()) {
      if (busy.has(w.id)) continue;
      if (w.status !== 'FREE_STATIONARY') continue;
      if (w.isPatrolPreference) continue;
      const arr = stationaryByBase.get(w.baseId) || [];
      arr.push(w);
      stationaryByBase.set(w.baseId, arr);
    }

    // Candidate stands for coverage: every remote/under-covered corner plus
    // duty posts. For each base, pick the stand with the WORST coverage from
    // the current free workforce.
    const allStands = Array.from(standById.values());
    let repositioned = 0;

    for (const [baseId, pool] of stationaryByBase) {
      if (repositioned >= MAX_REPOSITIONS) break;
      if (pool.length <= STATIONARY_MIN_PER_BASE) continue; // don't strip a base

      // Coverage = distance from the pool to each stand (min over pool).
      let worstStand: Stand | null = null;
      let worstCoverage = -Infinity;
      for (const stand of allStands) {
        let nearestEta = Infinity;
        for (const w of pool) {
          const eta = fastCalculateEta(w, stand).etaMinutes;
          if (eta < nearestEta) nearestEta = eta;
        }
        if (nearestEta > worstCoverage) {
          worstCoverage = nearestEta;
          worstStand = stand;
        }
      }
      if (!worstStand || worstCoverage < REPOSITION_GAIN_MIN) continue;

      // The engineer closest to that under-covered stand moves to its duty post
      // (or to the stand itself) and idles there as hot-standby.
      let mover: Worker | null = null;
      let moverEta = Infinity;
      for (const w of pool) {
        const eta = fastCalculateEta(w, worstStand).etaMinutes;
        if (eta < moverEta) { moverEta = eta; mover = w; }
      }
      if (!mover) continue;

      const moverMember = fastCalculateEta(mover, worstStand);
      if (moverMember.etaMinutes < REPOSITION_GAIN_MIN * 0.5) continue; // already close enough
      if (moverMember.viaParkingId) continue; // машины пула — только под реальные вызовы

      dispatchedWorkers[mover.id] = {
        ...mover,
        status: 'RETURNING_TO_BASE' as WorkerStatus,
        currentTaskId: undefined,
        pathWaypoints: moverMember.waypoints,
        pathSpeedPctPerSimSec: pathSpeedFor(moverMember),
        currentSegmentIndex: 0
      };
      repositioned++;
      notifications.push(`Предиктивная расстановка: ${mover.name} передислоцирован к стоянке ${worstStand.label} — зона без прикрытия.`);
    }
  }

  // ---- Step 6: waiting reasons (explainability) + naive ETA attachment ----
  // Every task still QUEUED after all steps gets a human-readable explanation of
  // WHY it cannot be staffed right now ("не хватает 1× Cat A", "нет свободного
  // B1"), so the demo shows the intelligence instead of a silent queue. Also
  // attach the naive (manual) dispatcher ETA to each dispatched task for the
  // live system-vs-manual ROI comparison.
  // waitingReasons declared above
  const freeAfter: Worker[] = [];
  for (const w of workerById.values()) {
    if (isAvailableWorker(w) && !busy.has(w.id)) {
      freeAfter.push(w);
    }
  }

  for (const q of queuedAll) {
    if (noVehicleIds.has(q.id)) continue;
    const out = dispatchedTasks[q.id];
    const stillQueued = out ? out.status === 'QUEUED' : true;
    if (!stillQueued) continue;
    if (clearedNoRouteTasks.has(q.id)) {
      dispatchedTasks[q.id] = clearedNoRouteTasks.get(q.id)!;
    }
    const stand = standById.get(q.standId);
    if (!stand) continue;

    // Lookahead reservation: explain that a specific engineer is about to finish
    if (q.reservedWorkerId) {
      const rw = workerById.get(q.reservedWorkerId);
      if (rw && rw.status === 'WORKING_ON_SITE') {
        const active = tasks.find(t => t.id === rw.currentTaskId && (t.status === 'WORKING' || t.status === 'AWAITING_CLOSE'));
        const remaining = active ? Math.max(0, ((active.targetWorkSec || 120) - (active.elapsedWorkSec || 0)) / 60) : 0;
        waitingReasons[q.id] = `Резерв: ${rw.name} завершает ТО (≈${Math.ceil(remaining)} мин) и выедет сразу, без возврата на базу.`;
        continue;
      }
    }

    if (noRouteIds.has(q.id)) {
      waitingReasons[q.id] = 'Проезд заблокирован: нет маршрута к стоянке из-за перекрытия дорог.';
      continue;
    }
    const qualifiedWorkers = qualifiedByTask.get(q.id) ?? workers.filter(w => !w.offShift && canServe(w, q.categoryCode, stand.aircraftType));
    const anyRouteExists = routeExistsByTask.has(q.id)
      ? routeExistsByTask.get(q.id)!
      : (qualifiedWorkers.length > 0
        ? qualifiedWorkers.some(w => hasUsableRoute(fastCalculateEta(w, stand, q.requiredVehicle)))
        : workers.some(w => !w.offShift && hasUsableRoute(fastCalculateEta(w, stand, q.requiredVehicle))));
    if (!anyRouteExists && workers.length > 0) {
      waitingReasons[q.id] = 'Проезд заблокирован: нет маршрута к стоянке из-за перекрытия дорог.';
      continue;
    }

    if (qualifiedWorkers.length === 0 && workers.length > 0) {
      waitingReasons[q.id] = `В смене нет сотрудников с допуском на тип ВС ${stand.aircraftType} (${q.categoryCode}).`;
      continue;
    }

    // Which required qualification is blocking the crew?
    const missing: string[] = [];
    for (const r of reqOf(q)) {
      const exact = freeAfter.filter(w => w.categoryCode === r.categoryCode && canServe(w, r.categoryCode, stand.aircraftType));
      let avail = exact.length;
      const bestEta = exact.length > 0
        ? Math.min(...exact.map(w => fastCalculateEta(w, stand).etaMinutes))
        : Infinity;
      if (r.categoryCode === 'A' && avail < r.count) {
        // Слот Cat-A может закрыть B1: его отметка включает полномочия A
        avail += freeAfter.filter(w => w.categoryCode === 'B1' && canServe(w, 'A', stand.aircraftType)).length;
      }
      if (avail < r.count) {
        const short = r.count - avail;
        let msg = short >= r.count
          ? `нет свободного Cat ${r.categoryCode}`
          : `не хватает ${short}× Cat ${r.categoryCode}`;
        if (Number.isFinite(bestEta) && bestEta > (q.slaLimitMinutes || 15)) {
          msg += ` (ближайший в ${bestEta} мин > SLA ${q.slaLimitMinutes} мин)`;
        }
        missing.push(msg);
      }
    }
    // Прогноз: кто с допуском освободится раньше всех и когда он будет у борта
    let forecast = '';
    let soonest = Infinity;
    for (const w of workerById.values()) {
      if (w.status !== 'WORKING_ON_SITE' || !canServe(w, q.categoryCode, stand.aircraftType)) continue;
      const active = tasks.find(t => t.id === w.currentTaskId && (t.status === 'WORKING' || t.status === 'AWAITING_CLOSE'));
      if (!active) continue;
      const left = Math.max(0, ((active.targetWorkSec || 120) - (active.elapsedWorkSec || 0)) / 60);
      const arrive = left + fastCalculateEta(w, stand, q.requiredVehicle).etaMinutes;
      if (arrive < soonest) {
        soonest = arrive;
        forecast = ` (${w.name} у борта через ~${Math.ceil(arrive)} мин)`;
      }
    }
    const reasonText = missing.length > 0
      ? `Не хватает: ${missing.join('; ')}.`
      : 'Нет свободных специалистов.';
    waitingReasons[q.id] = reasonText + forecast;
  }

  // ---- Step 7: аудит одиночных назначений ----
  // Доступные альтернативы = свободные на начало цикла сотрудники, которых
  // не забрали другие заявки этого же цикла.
  const takenBy = new Map<string, string>();
  for (const w of Object.values(dispatchedWorkers)) {
    if (w.currentTaskId && w.status === 'IN_TRANSIT') takenBy.set(w.id, w.currentTaskId);
  }
  for (const { stat, q, member } of auditQueue) {
    const stand = standById.get(q.standId);
    if (!stand) continue;
    const alternatives = initialFree
      .filter(w => { const owner = takenBy.get(w.id); return !owner || owner === q.id; })
      .filter(w => canServe(w, q.categoryCode, stand.aircraftType))
      // Сравнение на равных: альтернатива тоже заезжает за нужной спецтехникой
      .map(w => fastCalculateEta(w, stand, member.borrowedVehicleKind));
    const audit = auditChoice(q.categoryCode, limitOf(q), member, alternatives);
    stat.auditOk = audit.ok;
    stat.fastestAvailableEta = audit.bestEta;
    stat.candidateCount = audit.candidates;
  }

  for (const id of Object.keys(dispatchedTasks)) {
    const t = dispatchedTasks[id];
    const stat = newStats.find(s => s.taskId === id);
    if (t) {
      dispatchedTasks[id] = {
        ...t,
        ...(naiveEtaByTask[id] != null ? { intuitiveEtaMinutes: naiveEtaByTask[id] } : {}),
        ...(stat?.algoDurationMs != null ? { algoDurationMs: stat.algoDurationMs } : {})
      };
    }
  }

  return {
    dispatchedTasks,
    dispatchedWorkers,
    stats: newStats,
    notifications,
    waitingReasons,
    cascadeProposals,
    changed: Object.keys(dispatchedTasks).length > 0
  };
}
