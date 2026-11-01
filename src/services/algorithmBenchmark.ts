/**
 * ============================================================================
 * ВОСПРОИЗВОДИМЫЙ БЕНЧМАРК АЛГОРИТМОВ ДИСПЕТЧЕРИЗАЦИИ ОТО
 * ----------------------------------------------------------------------------
 * Предоставляет инструментарий для строгого сравнительного анализа эффективности
 * 6 стратегий назначения бригад на абсолютно идентичном снимке (snapshot)
 * входящей очереди дефектов и текущего состояния персонала перрона.
 * 
 * Сравниваемые стратегии:
 * 1. «LineOps» (Global Min-Cost):
 *    Глобальная оптимизация через венгерский алгоритм с лексикографической
 *    целевой функцией: приоритет → уровень квалификации/SLA → ETA; усталость и
 *    защита баз используются только как tie-break при равном ETA.
 * 
 * 2. «Greedy Graph» (Локально-жадный по графу дорог):
 *    Выбор ближайшего инженера по кратчайшему пути дорожного графа
 *    без оптимизации всей очереди.
 * 
 * 3. «Greedy Baseline» (Ближайший по прямой):
 *    Локально-жадный выбор ближайшего подходящего инженера по евклидовой прямой.
 * 
 * 4. «FIFO Dispatch» (Первый свободный по очереди):
 *    Назначение первого освободившегося специалиста нужной квалификации
 *    в порядке очереди заявок, без учета геопозиции и расстояний.
 * 
 * 5. «Sector/Zone-First» (Зональный приоритет):
 *    Сначала привлекаются инженеры, приписанные к базе, ближайшей к стоянке
 *    (зона ответственности базы), даже если у соседней базы есть более близкий специалист.
 * 
 * 6. «Manual Radio Dispatch» (Ручное распределение с radio-latency):
 *    Экспертное распределение диспетчером с задержкой на радиообмен (+2 мин).
 * ============================================================================
 */

import { categoryAllows } from '../core/qualification';
import { computeDispatchPlan, DispatcherContext, candidateTier } from '../core/dispatcher';
import { CategoryCode, OtoTask, Stand, TaskCrewMember, Worker } from '../types/index';
import { snapshotVehiclePool, restoreVehiclePool, takeVehicle } from './vehiclePool';
import { getRegulation, withRegulation } from './regulation';

/** Результаты сравнительного бенчмарка для одного алгоритма */
export interface AlgorithmBenchmarkResult {
  /** Уникальный идентификатор алгоритма */
  id: string;
  /** Человекочитаемое название алгоритма */
  name: string;
  /** Общее число задач в тестовой выборке */
  sampleSize: number;
  /** Число успешно укомплектованных и отправленных задач */
  dispatchedCount: number;
  /** Среднее время прибытия бригады к борту (мин) */
  averageEtaMinutes: number | null;
  /** Медианное время прибытия бригады (мин) */
  medianEtaMinutes: number | null;
  /** 95-й процентиль времени прибытия P95 (мин) */
  p95EtaMinutes: number | null;
  /** Процент соблюдения норматива прибытия до 15 минут (% SLA) */
  slaCompliancePct: number | null;
  /** Средняя пройденная дистанция на одного сотрудника (м) */
  averageDistanceMeters: number | null;
  /** Время выполнения вычислений алгоритма (мс) */
  calculationMs: number;
  /** Краткая пояснительная записка по результатам */
  note: string;
}

/** Контекст выполнения бенчмарка */
export interface BenchmarkContext extends DispatcherContext {
  /** Опциональный калькулятор прямолинейного ETA для baseline */
  calculateDirectEta?: (worker: Worker, stand: Stand) => number;
  /** Базы аэродрома — задают зоны ответственности для стратегии Zone-First */
  facilities?: { id: string; x: number; y: number }[];
}

/** Внутренняя структура распределения задачи */
interface Assignment {
  task: OtoTask;
  workers: Worker[];
  members: TaskCrewMember[];
}

/** Проверяет, свободен ли сотрудник для нового назначения */
const isFree = (worker: Worker): boolean =>
  worker.status === 'FREE_STATIONARY' || worker.status === 'FREE_PATROLLING';

/** Возвращает регламентный состав бригады для задачи */
const requirements = (task: OtoTask) =>
  task.requiredCrew && task.requiredCrew.length > 0
    ? task.requiredCrew
    : [{ categoryCode: task.categoryCode, count: 1 }];

/** Весовые ранги приоритетов для предварительной сортировки */
const priorityRank: Record<OtoTask['priority'], number> = {
  AOG: 0,
  URGENT: 1,
  ROUTINE: 2
};

/** Сортирует задачи очереди по приоритету (AOG -> URGENT -> ROUTINE) */
const orderedTasks = (tasks: OtoTask[]): OtoTask[] =>
  tasks
    .filter(task => task.status === 'QUEUED')
    .slice()
    .sort((a, b) => priorityRank[a.priority] - priorityRank[b.priority]);

const r2 = (v: number) => Math.round(v * 100) / 100;

/**
 * Агрегирует статистические метрики по результатам назначений
 */
const metric = (
  id: string,
  name: string,
  sample: OtoTask[],
  assignments: Assignment[],
  startedAt: number,
  note: string
): AlgorithmBenchmarkResult => {
  // Для каждой задачи определяющим является максимальный ETA среди членов ее бригады (критический путь)
  const etas = assignments
    .map(item => Math.max(...item.members.map(member => member.etaMinutes)))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);

  const distances = assignments
    .map(item => item.members.reduce((sum, member) => sum + member.distanceMeters, 0))
    .filter(Number.isFinite);

  const percentile = (values: number[], p: number): number | null =>
    values.length === 0 ? null : values[Math.min(values.length - 1, Math.ceil(values.length * p) - 1)];

  return {
    id,
    name,
    sampleSize: sample.length,
    dispatchedCount: assignments.length,
    averageEtaMinutes: etas.length ? r2(etas.reduce((sum, value) => sum + value, 0) / etas.length) : null,
    medianEtaMinutes: percentile(etas, 0.5),
    p95EtaMinutes: percentile(etas, 0.95),
    slaCompliancePct: etas.length ? r2((etas.filter(value => value <= 15).length / etas.length) * 100) : null,
    averageDistanceMeters: distances.length ? Math.round(distances.reduce((sum, value) => sum + value, 0) / distances.length) : null,
    calculationMs: Math.round((performance.now() - startedAt) * 100) / 100,
    note
  };
};

/**
 * Выполняет распределение по эвристическим стратегиям (GREEDY_GRAPH, GREEDY_DIRECT, FIFO, ZONE, MANUAL_RADIO)
 */
const runSimplePolicy = (
  tasks: OtoTask[],
  workers: Worker[],
  stands: Map<string, Stand>,
  calculateEta: BenchmarkContext['calculateEta'],
  policy: 'GREEDY_GRAPH' | 'GREEDY_DIRECT' | 'FIFO' | 'ZONE' | 'MANUAL_RADIO',
  facilities: { id: string; x: number; y: number }[] = []
): Assignment[] => {
  const free = workers.filter(isFree).slice();
  const assignments: Assignment[] = [];
  // Правила для всех одни: взятая машина из пула уходит, следующему её уже не посчитать
  const poolBefore = snapshotVehiclePool();
  const queue = policy === 'FIFO' ? tasks.filter(task => task.status === 'QUEUED') : orderedTasks(tasks);

  for (const task of queue) {
    const stand = stands.get(task.standId);
    if (!stand) continue;
    // Зона стоянки = база, ближайшая к ней (зона ответственности базы)
    let standZone: string | null = null;
    let zoneDist = Infinity;
    for (const f of facilities) {
      const d = Math.hypot(f.x - stand.x, f.y - stand.y);
      if (d < zoneDist) { zoneDist = d; standZone = f.id; }
    }
    const selectedWorkers: Worker[] = [];
    const selectedMembers: TaskCrewMember[] = [];
    let complete = true;

    // Сборка полного регламентного состава бригады
    for (const requirement of requirements(task)) {
      for (let slot = 0; slot < requirement.count; slot++) {
        const candidates = free
          .filter(worker => !selectedWorkers.some(selected => selected.id === worker.id))
          .filter(worker => categoryAllows(requirement.categoryCode, worker.categoryCode))
          .map(worker => {
            const rawMember = calculateEta(worker, stand);
            let adjustedEta = rawMember.etaMinutes;
            const adjustedDist = rawMember.distanceMeters;
            // GREEDY_DIRECT выбирает по прямой (как по бумажной схеме), но едет
            // сотрудник все равно по дорогам — поэтому в метрики идет реальный ETA.
            const sortKey = policy === 'GREEDY_DIRECT'
              ? Math.hypot(worker.x - stand.x, worker.y - stand.y)
              : rawMember.etaMinutes;
            if (policy === 'MANUAL_RADIO') {
              adjustedEta = Math.round((rawMember.etaMinutes + 2.0) * 10) / 10;
            }

            return {
              worker,
              sortKey,
              member: {
                ...rawMember,
                etaMinutes: adjustedEta,
                distanceMeters: adjustedDist
              }
            };
          })
          .filter(candidate => Number.isFinite(candidate.member.etaMinutes) && candidate.member.waypoints.length > 0);

        if (candidates.length === 0) {
          complete = false;
          break;
        }

        // Общее для всех стратегий правило квалификации: на слот Cat A сначала
        // Cat A; B1 — только если ни один Cat A не успевает в 15 минут.
        // Дальше — критерий выбора конкретной стратегии.
        const tierOf = (c: { worker: Worker; member: TaskCrewMember }) =>
          candidateTier(requirement.categoryCode, c.worker.categoryCode, c.member.etaMinutes, task.slaLimitMinutes);
        const picked = candidates.sort((a, b) => {
          const ta = tierOf(a);
          const tb = tierOf(b);
          if (ta !== tb) return ta - tb;
          if (policy === 'ZONE' && standZone) {
            const aZone = a.worker.baseId === standZone ? 0 : 1;
            const bZone = b.worker.baseId === standZone ? 0 : 1;
            if (aZone !== bZone) return aZone - bZone;
          }
          return policy === 'FIFO'
            ? a.worker.id.localeCompare(b.worker.id)
            : a.sortKey - b.sortKey;
        })[0];

        if (picked.member.viaParkingId) takeVehicle(picked.member.viaParkingId);
        selectedWorkers.push(picked.worker);
        selectedMembers.push(picked.member);
      }
      if (!complete) break;
    }

    if (!complete) continue;
    assignments.push({ task, workers: selectedWorkers, members: selectedMembers });
    selectedWorkers.forEach(worker => {
      const index = free.findIndex(candidate => candidate.id === worker.id);
      if (index >= 0) free.splice(index, 1);
    });
  }
  restoreVehiclePool(poolBefore);
  return assignments;
};

/**
 * Запускает воспроизводимый бенчмарк всех 6 алгоритмов на текущем состоянии симуляции.
 * 
 * @param context Контекст диспетчеризации с текущими задачами, сотрудниками и картой стоянок
 * @returns Массив результатов тестирования по 6 алгоритмам
 */
export function runAlgorithmBenchmark(context: BenchmarkContext): AlgorithmBenchmarkResult[] {
  let sample = context.tasks.filter(task => task.status === 'QUEUED');
  
  // Если очередь в данный момент пуста, формируем репрезентативную выборку из 6 стоянок перрона
  if (sample.length === 0) {
    const standsList = Array.from(context.standById.values());
    const defects = [
      { code: 'B1' as CategoryCode, label: 'ATA 72 — Стружка в масле', prio: 'AOG' as const, crew: [{ categoryCode: 'B1' as CategoryCode, count: 1 }] },
      { code: 'B2' as CategoryCode, label: 'ATA 34 — Сбой TCAS', prio: 'URGENT' as const, crew: [{ categoryCode: 'B2' as CategoryCode, count: 1 }] },
      { code: 'B1' as CategoryCode, label: 'ATA 32 — Люфт тормоза', prio: 'ROUTINE' as const, crew: [{ categoryCode: 'B1' as CategoryCode, count: 1 }] },
      { code: 'B2' as CategoryCode, label: 'ATA 24 — Генератор ВСУ', prio: 'URGENT' as const, crew: [{ categoryCode: 'B2' as CategoryCode, count: 1 }] },
      { code: 'A' as CategoryCode, label: 'ATA 12 — Заправка гидросистемы', prio: 'ROUTINE' as const, crew: [{ categoryCode: 'A' as CategoryCode, count: 1 }] },
      { code: 'B1' as CategoryCode, label: 'ATA 49 — Давление ВСУ', prio: 'AOG' as const, crew: [{ categoryCode: 'B1' as CategoryCode, count: 1 }, { categoryCode: 'A' as CategoryCode, count: 1 }] }
    ];
    sample = standsList.slice(0, 6).map((stand, idx) => {
      const def = defects[idx % defects.length];
      return {
        id: `bench-task-${idx + 1}`,
        standId: stand.id,
        standLabel: stand.label,
        aircraftType: stand.aircraftType || 'A320',
        categoryCode: def.code,
        categoryLabel: def.label,
        defectLabel: def.label,
        requiredCrew: def.crew,
        priority: def.prio,
        status: 'QUEUED' as const,
        crew: [],
        arrivedCount: 0,
        maxEtaMinutes: 15,
        slaLimitMinutes: 15,
        withinSla: true,
        createdAt: '12:00',
        elapsedWorkSec: 0,
        targetWorkSec: 40
      };
    });
  }

  const evalContext: BenchmarkContext = {
    ...context,
    tasks: sample
  };

  const results: AlgorithmBenchmarkResult[] = [];

  // 1. Прогон флагманского алгоритма «LineOps» (венгерский алгоритм + SLA-slack + Zone Guard)
  // Бенчмарк не должен менять состояние симуляции: пул машин восстанавливается
  const poolSnapshot = snapshotVehiclePool();
  const optimalStarted = performance.now();
  // Флагман сравнивается всегда в своём виде, какой бы алгоритм ни выбрали рабочим в смене
  const optimal = withRegulation({ ...getRegulation(), algorithm: 'GLOBAL' }, () => computeDispatchPlan(evalContext));
  restoreVehiclePool(poolSnapshot);
  const optimalAssignments: Assignment[] = Object.values(optimal.dispatchedTasks)
    .map(task => {
      const members = task.crew;
      const workers = members
        .map(member => context.workers.find(candidate => candidate.id === member.workerId))
        .filter((worker): worker is Worker => worker !== undefined);
      return members.length > 0 && workers.length === members.length ? { task, workers, members } : null;
    })
    .filter((item): item is Assignment => item !== null);

  results.push(
    metric(
      'LINEOPS',
      'LineOps: global min-cost',
      sample,
      optimalAssignments,
      optimalStarted,
      'Венгерский алгоритм: приоритет → квалификация/SLA → ETA, tie-break усталость/базы'
    )
  );

  // 2. Прогон 5 альтернативных эвристик для всестороннего сравнительного анализа
  const policies: {
    id: string;
    name: string;
    policy: 'GREEDY_GRAPH' | 'GREEDY_DIRECT' | 'FIFO' | 'ZONE' | 'MANUAL_RADIO';
    note: string;
  }[] = [
    {
      id: 'GREEDY_GRAPH',
      name: 'Greedy graph-based',
      policy: 'GREEDY_GRAPH',
      note: 'Локально-жадный выбор по графу дорог (first-available без учета глобального баланса)'
    },
    {
      id: 'GREEDY_DIRECT',
      name: 'Greedy direct baseline',
      policy: 'GREEDY_DIRECT',
      note: 'Выбор ближайшего по прямой (без учета графа); ETA — по реальному маршруту'
    },
    {
      id: 'FIFO_QUALIFICATION',
      name: 'FIFO qualification',
      policy: 'FIFO',
      note: 'Первый свободный сотрудник нужной квалификации в порядке очереди вызовов'
    },
    {
      id: 'ZONE_FIRST',
      name: 'Sector/Zone-first',
      policy: 'ZONE',
      note: 'Приоритет сотрудникам базы, ближайшей к стоянке (зона ответственности)'
    },
    {
      id: 'MANUAL_RADIO',
      name: 'Manual radio dispatch',
      policy: 'MANUAL_RADIO',
      note: 'Ручное распределение диспетчером по радиостанции (+2 мин latency на согласование)'
    }
  ];

  for (const algorithm of policies) {
    const startedAt = performance.now();
    const assignments = runSimplePolicy(
      sample,
      context.workers,
      context.standById,
      context.calculateEta,
      algorithm.policy,
      context.facilities || []
    );
    results.push(metric(algorithm.id, algorithm.name, sample, assignments, startedAt, algorithm.note));
  }

  return results;
}
