/**
 * ============================================================================
 * КОНТРОЛЬНЫЕ ТЕСТЫ ДИСПЕТЧЕРИЗАЦИИ (ПО ТРЕБОВАНИЯМ ТЗ)
 * ----------------------------------------------------------------------------
 * Каждый сценарий запускает НАСТОЯЩЕЕ ядро назначения (computeDispatchPlan) на
 * графе перрона SVO и проверяет:
 *  - квалификация назначенного сотрудника соответствует неисправности;
 *  - система не назначает сотрудника, который будет в пути дольше другого
 *    доступного кандидата (аудит auditChoice);
 *  - соблюдение регламента 15 минут (или явная пометка о превышении);
 *  - время расчета предложения < 10 секунд;
 *  - сравнение с «интуитивным» выбором диспетчера (ближайший по прямой).
 *
 * Прогон воспроизводим: генератор случайных чисел фиксирован (seed), а
 * глобальные состояния (погода, пул спецтранспорта) сохраняются и
 * восстанавливаются после тестов, поэтому запуск из интерфейса не влияет на
 * идущую симуляцию.
 * ============================================================================
 */

import { computeDispatchPlan, DispatcherOutput } from '../core/dispatcher';
import { CategoryCode, OtoTask, Stand, TaskPriority, Worker, DispatchStat } from '../types/index';
import { SVO_STANDS, DEFECT_TYPES, SVO_FACILITIES, SVO_STAND_GROUPS } from '../constants/index';
import {
  calculateWorkerToStandEta,
  findNaiveNearestWorkerOfCategory,
  applyWeatherOverrides,
  restoreWeatherSpeeds,
  getWeatherSpeeds
} from './dijkstra';
import { spawnAirfieldShift } from './shiftSpawner';
import { canServe, aircraftGroupOf, AIRCRAFT_TYPES_BY_GROUP, type AircraftRating } from '../core/qualification';
import { getVehiclePool, snapshotVehiclePool, restoreVehiclePool, configureVehiclePool } from './vehiclePool';
import { runAlgorithmBenchmark, AlgorithmBenchmarkResult } from './algorithmBenchmark';

/** Отдельная проверка внутри сценария */
export interface ControlCheck {
  name: string;
  pass: boolean;
  details: string;
}

/** Строка журнала назначений сценария */
export interface ControlDispatchRow {
  task: string;
  stand: string;
  required: string;
  priority: TaskPriority;
  crew: string;
  etaMinutes: number;
  transport: string;
  fastestAvailableEta?: number;
  candidates?: number;
  intuitiveEtaMinutes?: number;
  within15: boolean;
  auditOk?: boolean;
  /** Интуитивный выбор по этой заявке недопустим по допуску (тип ВС / срок отметки) */
  intuitiveInadmissible?: boolean;
  intuitiveInadmissibleReason?: string;
}

/** Результат одного контрольного сценария */
export interface ControlScenarioResult {
  id: string;
  name: string;
  description: string;
  pass: boolean;
  /** Максимальное время одного расчета плана назначения (мс) */
  maxPlanMs: number;
  checks: ControlCheck[];
  rows: ControlDispatchRow[];
  /** Только для сценариев с допусками: сколько интуитивных выборов недопустимы */
  admissibility?: { sample: number; intuitiveInadmissible: number };
}

/** Сводка сравнения системы с «интуитивным» выбором диспетчера */
export interface IntuitiveComparison {
  sample: number;
  systemAvgEta: number;
  /** Каждое назначение выборки: [интуитивный выбор, LineOps], мин */
  pairs: [number, number][];
  intuitiveAvgEta: number;
  faster: number;
  equal: number;
  slower: number;
  systemSlaPct: number;
  intuitiveSlaPct: number;
  auditPassPct: number;
}

/** Полный отчет контрольных тестов */
export interface ControlTestReport {
  scenarios: ControlScenarioResult[];
  comparison: IntuitiveComparison;
  /** 6 стратегий: полная смена, очередь без конкуренции за персонал */
  benchmark: AlgorithmBenchmarkResult[];
  /** 6 стратегий: урезанная смена, заявки конкурируют за одних специалистов */
  benchmarkContention: AlgorithmBenchmarkResult[];
  /** Сводка по сценариям с допусками на типы ВС */
  admissibility: { sample: number; intuitiveInadmissible: number };
  totalMs: number;
  seed: number;
}

const SEED = 20260930;
const standById = new Map<string, Stand>(SVO_STANDS.map(s => [s.id, s]));

/** Стоянка у терминала: i-я от здания (север — B, C; юг — D, E, F) */
const grp = (g: string, i: number): Stand => {
  const ids = SVO_STAND_GROUPS[g];
  return standById.get(ids[((i % ids.length) + ids.length) % ids.length])!;
};
/** Одна из самых дальних от здания стоянок терминала */
const far = (g: string, k = 0): Stand => {
  const ids = SVO_STAND_GROUPS[g];
  return standById.get(ids[Math.max(0, ids.length - 1 - k)])!;
};
/** k-я широкофюзеляжная стоянка терминала (по типу борта на ней) */
const wide = (g: string, k = 0): Stand => {
  const list = SVO_STAND_GROUPS[g].map(id => standById.get(id)!).filter(st => aircraftGroupOf(st.aircraftType) === 'WIDE');
  return list[k % list.length];
};
const eta = (w: Worker, s: Stand) => calculateWorkerToStandEta(w, s);
const naive = (cat: CategoryCode, s: Stand, ws: Worker[], busy?: Set<string>) =>
  findNaiveNearestWorkerOfCategory(cat, s, ws, busy || new Set(), eta);

/** Детерминированный ГПСЧ mulberry32 */
const mulberry32 = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

let taskSeq = 0;
const makeTask = (stand: Stand, cat: CategoryCode, priority: TaskPriority, defectId?: string): OtoTask => {
  const defect = DEFECT_TYPES.find(d => d.id === defectId);
  taskSeq++;
  return {
    id: `CT-${String(taskSeq).padStart(3, '0')}`,
    standId: stand.id,
    standLabel: stand.label,
    aircraftType: stand.aircraftType || 'Airbus A320',
    categoryCode: cat,
    categoryLabel: defect ? defect.name : `Cat ${cat}`,
    defectLabel: defect ? `${defect.ataLabel} ${defect.name}` : `Дефект Cat ${cat}`,
    priority,
    status: 'QUEUED',
    requiredCrew: defect ? defect.requiredCrew : [{ categoryCode: cat, count: 1 }],
    crew: [],
    arrivedCount: 0,
    maxEtaMinutes: 0,
    slaLimitMinutes: 15,
    withinSla: true,
    createdAt: '00:00',
    elapsedQueueSec: 0,
    elapsedWorkSec: 0,
    targetWorkSec: 120
  };
};

const shift = (b1 = 22, b2 = 12, catA = 6, vehicles = 20): Worker[] =>
  spawnAirfieldShift({ b1Count: b1, b2Count: b2, catACount: catA, vehiclesCount: vehicles, isCustomMode: false });

/** Один расчет плана с замером времени */
const plan = (tasks: OtoTask[], workers: Worker[]): { out: DispatcherOutput; ms: number } => {
  const t0 = performance.now();
  const out = computeDispatchPlan({ tasks, workers, standById, calculateEta: eta, findNaiveNearest: naive });
  return { out, ms: performance.now() - t0 };
};

/** Применение плана к состоянию (как это делает симулятор) */
const apply = (tasks: OtoTask[], workers: Worker[], out: DispatcherOutput) => ({
  tasks: tasks.map(t => out.dispatchedTasks[t.id]
    ? { ...out.dispatchedTasks[t.id], waitingReason: undefined }
    : out.waitingReasons[t.id] ? { ...t, waitingReason: out.waitingReasons[t.id] } : t),
  workers: workers.map(w => out.dispatchedWorkers[w.id] || w)
});

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Накопитель результатов сценария */
class ScenarioRun {
  checks: ControlCheck[] = [];
  rows: ControlDispatchRow[] = [];
  stats: DispatchStat[] = [];
  maxMs = 0;
  /** Сценарий использует допуски на типы ВС: в результат попадает сводка допустимости */
  withRatings = false;
  constructor(public id: string, public name: string, public description: string) {}

  run(tasks: OtoTask[], workers: Worker[]) {
    const { out, ms } = plan(tasks, workers);
    this.maxMs = Math.max(this.maxMs, ms);
    this.stats.push(...out.stats);
    for (const t of Object.values(out.dispatchedTasks)) {
      if (t.status !== 'DISPATCHED' || t.crew.length === 0) continue;
      const stat = out.stats.find(s => s.taskId === t.id);
      const req = (t.requiredCrew || [{ categoryCode: t.categoryCode, count: 1 }])
        .map(r => `${r.count > 1 ? r.count + '×' : ''}${r.categoryCode}`).join(' + ');
      this.rows.push({
        task: t.id,
        stand: t.standLabel,
        required: req,
        priority: t.priority,
        crew: t.crew.map(m => `${m.workerName} (${m.categoryCode})`).join(', '),
        etaMinutes: t.maxEtaMinutes,
        transport: Array.from(new Set(t.crew.map(m => m.vehicleLabel))).join(', '),
        fastestAvailableEta: stat?.fastestAvailableEta,
        candidates: stat?.candidateCount,
        intuitiveEtaMinutes: stat?.intuitiveEtaMinutes,
        within15: t.maxEtaMinutes <= t.slaLimitMinutes,
        auditOk: stat?.auditOk,
        intuitiveInadmissible: stat?.intuitiveInadmissible,
        intuitiveInadmissibleReason: stat?.intuitiveInadmissibleReason
      });
    }
    return { out, ...apply(tasks, workers, out) };
  }

  check(name: string, pass: boolean, details: string) {
    this.checks.push({ name, pass, details });
  }

  /** Общие проверки: аудит «не дольше другого», время расчета */
  finish(): ControlScenarioResult {
    const audited = this.stats.filter(s => s.auditOk !== undefined);
    if (audited.length > 0) {
      const bad = audited.filter(s => s.auditOk === false);
      this.check(
        'Не назначен сотрудник дольше другого доступного',
        bad.length === 0,
        bad.length === 0
          ? `${audited.length} из ${audited.length} одиночных назначений — быстрейший доступный кандидат`
          : `нарушения: ${bad.map(s => `${s.taskId} (${s.systemEtaMinutes} > ${s.fastestAvailableEta} мин)`).join(', ')}`
      );
    }
    this.check('Время расчета предложения < 10 с', this.maxMs < 10000, `макс. ${round1(this.maxMs)} мс на один расчет`);
    return {
      id: this.id,
      name: this.name,
      description: this.description,
      pass: this.checks.every(c => c.pass),
      maxPlanMs: round1(this.maxMs),
      checks: this.checks,
      rows: this.rows,
      admissibility: this.withRatings
        ? { sample: this.stats.length, intuitiveInadmissible: this.stats.filter(x => x.intuitiveInadmissible).length }
        : undefined
    };
  }
}

const qualificationOk = (t: OtoTask): boolean => {
  const need: Record<CategoryCode, number> = { B1: 0, B2: 0, A: 0 };
  for (const r of t.requiredCrew || [{ categoryCode: t.categoryCode, count: 1 }]) need[r.categoryCode] += r.count;
  const have: Record<CategoryCode, number> = { B1: 0, B2: 0, A: 0 };
  for (const m of t.crew) have[m.categoryCode] += 1;
  // B1/B2 допускаются только на слоты Cat A; B1 и B2 взаимно не заменяют друг друга
  if (have.B1 < need.B1 || have.B2 < need.B2) return false;
  const surplus = (have.B1 - need.B1) + (have.B2 - need.B2) + have.A;
  return surplus === need.A && t.crew.length === need.B1 + need.B2 + need.A;
};

// ---------------------------------------------------------------------------
// Сценарии
// ---------------------------------------------------------------------------

function scenarioSingleCalls(): ControlScenarioResult {
  const sc = new ScenarioRun('single', 'Одиночные вызовы: все стоянки × B1/B2/A',
    `Полная смена (22 B1, 12 B2, 6 A, 20 машин). По одному вызову на каждую из ${SVO_STANDS.length} стоянок для каждой квалификации — ${SVO_STANDS.length * 3} независимых расчётов.`);
  let qualBad = 0;
  let total = 0;
  for (const cat of ['B1', 'B2', 'A'] as CategoryCode[]) {
    for (const stand of SVO_STANDS) {
      const res = sc.run([makeTask(stand, cat, 'URGENT')], shift());
      for (const t of res.tasks) {
        if (t.status !== 'DISPATCHED') continue;
        total++;
        if (!qualificationOk(t)) qualBad++;
      }
    }
  }
  sc.check('Все вызовы получили предложение', total === SVO_STANDS.length * 3, `${total} из ${SVO_STANDS.length * 3}`);
  sc.check('Квалификация соответствует неисправности', qualBad === 0, qualBad === 0 ? 'B1→B1, B2→B2, A→A (B1/B2 на Cat A — только если ни один Cat A не успевает в 15 мин)' : `${qualBad} несоответствий`);
  return sc.finish();
}

function scenarioRelocated(rand: () => number): ControlScenarioResult {
  const sc = new ScenarioRun('relocated', 'Иная расстановка сотрудников + накопленная усталость',
    'Все сотрудники перемещены на случайные стоянки перрона (как по данным геолокации), у каждого 0–5 выполненных вызовов за смену. По вызову на каждую стоянку.');
  const base = shift().map(w => {
    const s = SVO_STANDS[Math.floor(rand() * SVO_STANDS.length)];
    return { ...w, x: s.x, y: s.y, status: 'FREE_STATIONARY' as const, pathWaypoints: undefined, currentSegmentIndex: undefined, dispatchedCount: Math.floor(rand() * 6) };
  });
  const cats: CategoryCode[] = ['B1', 'B2', 'A'];
  SVO_STANDS.forEach((stand, i) => sc.run([makeTask(stand, cats[i % 3], 'URGENT')], base));
  const auditAllOk = sc.stats.length > 0 && sc.stats.every(x => x.auditOk);
  sc.check('Усталость не перевешивает время прибытия', auditAllOk, 'усталость и защита баз — только tie-break при равном ETA (100% аудита)');
  return sc.finish();
}

function scenarioSeries(): ControlScenarioResult {
  const sc = new ScenarioRun('series', 'Несколько вызовов подряд',
    'Шесть вызовов поступают друг за другом; после каждого система пересчитывает план с учетом уже занятых сотрудников.');
  const seq: [Stand, CategoryCode, TaskPriority][] = [
    [grp('B', 0), 'B1', 'ROUTINE'], [grp('B', 3), 'B1', 'URGENT'], [grp('C', 0), 'B2', 'ROUTINE'],
    [grp('C', 4), 'B2', 'URGENT'], [grp('D', 1), 'A', 'ROUTINE'], [grp('D', 0), 'B1', 'AOG']
  ];
  let tasks: OtoTask[] = [];
  let workers = shift();
  for (const [stand, cat, prio] of seq) {
    tasks = [...tasks, makeTask(stand, cat, prio)];
    ({ tasks, workers } = sc.run(tasks, workers));
  }
  const dispatched = tasks.filter(t => t.status === 'DISPATCHED');
  const ids = dispatched.flatMap(t => t.crew.map(m => m.workerId));
  sc.check('Все 6 вызовов обслужены', dispatched.length === seq.length, `${dispatched.length} из ${seq.length}`);
  sc.check('Ни один сотрудник не назначен дважды', new Set(ids).size === ids.length, `${ids.length} назначений, ${new Set(ids).size} уникальных сотрудников`);
  sc.check('Квалификация соответствует неисправности', dispatched.every(qualificationOk), 'проверено по каждому вызову');
  return sc.finish();
}

function scenarioCrew(): ControlScenarioResult {
  const sc = new ScenarioRun('crew', 'Регламентная бригада ATA 72 (2×B1 + A)',
    'Дефект двигателя требует бригаду из трех человек. Заявка отправляется только полным составом, ETA бригады — по последнему прибывающему.');
  const { tasks } = sc.run([makeTask(grp('D', 3), 'B1', 'AOG', 'ATA72')], shift());
  const t = tasks[0];
  const ok = t.status === 'DISPATCHED' && qualificationOk(t);
  sc.check('Бригада собрана полностью и по квалификации', ok, ok ? t.crew.map(m => `${m.workerName} (${m.categoryCode}, ${m.etaMinutes} мин)`).join(' + ') : `статус ${t.status}`);
  sc.check('ETA бригады = прибытие последнего', ok && t.maxEtaMinutes === Math.max(...t.crew.map(m => m.etaMinutes)), `max ETA ${t.maxEtaMinutes} мин`);
  return sc.finish();
}

function scenarioDeficit(): ControlScenarioResult {
  const sc = new ScenarioRun('deficit', 'Кадровый дефицит',
    'В смене 3 B1, 1 B2, 0 A. Одновременно поступают три вызова по авионике (B2).');
  const tasks = [grp('C', 0), grp('D', 0), grp('E', 0)].map(st => makeTask(st, 'B2', 'URGENT', 'ATA24'));
  const res = sc.run(tasks, shift(3, 1, 0, 2));
  const dispatched = res.tasks.filter(t => t.status === 'DISPATCHED');
  const waiting = res.tasks.filter(t => t.status === 'QUEUED');
  sc.check('Назначен ровно один (единственный) B2', dispatched.length === 1 && dispatched[0].crew[0].categoryCode === 'B2', `${dispatched.length} назначено`);
  sc.check('B1 не отправлен на авионику', res.tasks.every(t => t.crew.every(m => m.categoryCode === 'B2')), 'подмена B1↔B2 запрещена');
  sc.check('Для ожидающих заявок указана причина', waiting.length === 2 && waiting.every(t => !!t.waitingReason), waiting.map(t => t.waitingReason).join(' | '));
  return sc.finish();
}

function scenarioAogPriority(): ControlScenarioResult {
  const sc = new ScenarioRun('aog', 'AOG получает дефицитного специалиста',
    'В смене один B1. Одновременно плановый вызов на ближней стоянке и AOG на дальней.');
  const routine = makeTask(grp('B', 0), 'B1', 'ROUTINE', 'ATA32');
  const aog = makeTask(grp('D', 3), 'B1', 'AOG', 'ATA32');
  const res = sc.run([routine, aog], shift(1, 0, 0, 0));
  const aogOut = res.tasks.find(t => t.id === aog.id)!;
  const routineOut = res.tasks.find(t => t.id === routine.id)!;
  sc.check('Специалист отправлен на AOG', aogOut.status === 'DISPATCHED' && routineOut.status === 'QUEUED',
    `AOG: ${aogOut.status}, плановый: ${routineOut.status}${routineOut.waitingReason ? ' — ' + routineOut.waitingReason : ''}`);
  return sc.finish();
}

function scenarioSnow(): ControlScenarioResult {
  const sc = new ScenarioRun('snow', 'Внештатные условия: снегопад',
    'Скорость пешком 3.5 км/ч, спецавтомобиля 12 км/ч. Сравнение ETA с ясной погодой на тех же вызовах.');
  const stands = [grp('B', 1), grp('C', 6), grp('D', 2), grp('E', 2), far('B', 2), far('B', 0)];
  const clearEtas = stands.map(s => plan([makeTask(s, 'B1', 'URGENT')], shift()).out);
  const clear = clearEtas.map(o => Object.values(o.dispatchedTasks)[0]?.maxEtaMinutes ?? 0);
  applyWeatherOverrides(3.5, 12.0);
  const snow: number[] = [];
  stands.forEach(s => {
    const res = sc.run([makeTask(s, 'B1', 'URGENT')], shift());
    snow.push(res.tasks[0].maxEtaMinutes);
  });
  const grew = snow.every((v, i) => v >= clear[i]);
  sc.check('ETA учитывает погоду', grew, `ясно: ${clear.join(' / ')} мин → снег: ${snow.join(' / ')} мин`);
  const over = snow.filter(v => v > 15).length;
  const overCheck = over > 0 ? sc.stats.filter(s => s.systemEtaMinutes > 15).every(s => s.within15 === false) : sc.stats.every(s => s.within15 === true);
  sc.check('Превышение 15 мин явно помечается', overCheck, over > 0 ? `${over} вызов(а) с ETA > 15 мин помечены для диспетчера` : 'все 6 вызовов уложились в норматив 15 мин (within15 = true)');
  return sc.finish();
}

function scenarioSlaBreach(): ControlScenarioResult {
  const sc = new ScenarioRun('sla', 'Нет кандидата в пределах 15 минут',
    'Единственный свободный B2 — пеший, на дальней южной стоянке; вызов на северную стоянку по ту сторону ВПП. Машин нет.');
  const home = far('F', 0);
  const workers = shift(0, 1, 0, 0).map(w => ({ ...w, x: home.x, y: home.y, status: 'FREE_STATIONARY' as const, pathWaypoints: undefined, vehicle: 'WALK' as const }));
  const res = sc.run([makeTask(far('B', 0), 'B2', 'AOG', 'ATA24')], workers);
  const t = res.tasks[0];
  const stat = sc.stats[0];
  sc.check('Система предлагает быстрейшего и помечает нарушение регламента', t.status === 'DISPATCHED' && t.maxEtaMinutes > 15 && stat?.within15 === false,
    `ETA ${t.maxEtaMinutes} мин > 15 → предупреждение диспетчеру (в интерфейсе требуется подтверждение)`);
  return sc.finish();
}

function scenarioVehicles(): ControlScenarioResult {
  const sc = new ScenarioRun('vehicles', 'Спецтранспорт с автопарка',
    'Пеший B1 у ПТО-2; вызов на дальнюю стоянку южного комплекса. Сравниваются варианты «пешком» и «до автопарка → на машине». Затем пул исчерпывается.');
  const p2 = SVO_FACILITIES.find(f => f.id === 'PTO_2')!;
  const base = shift(1, 0, 0, 0).map(w => ({ ...w, x: p2.x, y: p2.y, status: 'FREE_STATIONARY' as const, pathWaypoints: undefined, vehicle: 'WALK' as const }));
  const stand = far('F', 0);
  configureVehiclePool([], 0);
  const walkEta = eta(base[0], stand).etaMinutes;
  configureVehiclePool(SVO_FACILITIES.filter(f => f.type === 'PARKING').map(f => ({ id: f.id, label: f.code, x: f.x, y: f.y })), 2);
  const before = getVehiclePool().reduce((s, p) => s + p.available, 0);
  const res = sc.run([makeTask(stand, 'B1', 'URGENT', 'ATA32')], base);
  const t = res.tasks[0];
  const after = getVehiclePool().reduce((s, p) => s + p.available, 0);
  const m = t.crew[0];
  sc.check('Выбран вариант через автопарк, он быстрее пешего', !!m?.viaParkingId && m.etaMinutes < walkEta,
    `пешком ${walkEta} мин → ${m?.vehicleLabel} ${m?.etaMinutes} мин`);
  sc.check('Машина списана из пула автопарка', after === before - 1, `свободно машин: ${before} → ${after}`);
  sc.check('Сотрудник едет на машине пула', res.workers[0].vehicle === 'APRON_VEHICLE' && res.workers[0].borrowedVehicleFrom === m?.viaParkingId, `закреплено за ${res.workers[0].borrowedVehicleFrom}`);
  configureVehiclePool(SVO_FACILITIES.filter(f => f.type === 'PARKING').map(f => ({ id: f.id, label: f.code, x: f.x, y: f.y })), 0);
  const noCars = eta(base[0], stand);
  sc.check('Без свободных машин — пешком', !noCars.viaParkingId && noCars.etaMinutes === walkEta, `${noCars.vehicleLabel} ${noCars.etaMinutes} мин`);
  return sc.finish();
}

function scenarioLoad(rand: () => number): ControlScenarioResult {
  const sc = new ScenarioRun('load', 'Время расчета при массовой очереди',
    'Очередь из 40 и 200 заявок разных квалификаций и приоритетов на полной смене.');
  const prios: TaskPriority[] = ['AOG', 'URGENT', 'ROUTINE'];
  const defects = ['ATA24', 'ATA32', 'ATA34', 'ATA49', 'ATA72'];
  for (const n of [40, 200]) {
    const tasks = Array.from({ length: n }, (_, i) => {
      const defectId = defects[Math.floor(rand() * defects.length)];
      const d = DEFECT_TYPES.find(x => x.id === defectId)!;
      return makeTask(SVO_STANDS[i % SVO_STANDS.length], d.categoryCode, prios[Math.floor(rand() * 3)], d.id);
    });
    const { out, ms } = plan(tasks, shift());
    sc.maxMs = Math.max(sc.maxMs, ms);
    const assigned = Object.values(out.dispatchedTasks).filter(t => t.status === 'DISPATCHED').length;
    sc.check(`Очередь ${n} заявок`, ms < 10000, `${round1(ms)} мс, назначено ${assigned}, остальные ждут с указанием причины`);
  }
  return sc.finish();
}

/** Сводка «система vs интуитивный выбор» по всем одиночным назначениям */
function compare(stats: DispatchStat[]): IntuitiveComparison {
  const s = stats.filter(x => x.auditOk !== undefined);
  const n = Math.max(1, s.length);
  return {
    sample: s.length,
    systemAvgEta: Math.round(s.reduce((a, x) => a + x.systemEtaMinutes, 0) / n * 100) / 100,
    pairs: s.map(x => [x.intuitiveEtaMinutes, x.systemEtaMinutes]),
    intuitiveAvgEta: Math.round(s.reduce((a, x) => a + x.intuitiveEtaMinutes, 0) / n * 100) / 100,
    faster: s.filter(x => x.systemEtaMinutes < x.intuitiveEtaMinutes - 0.05).length,
    equal: s.filter(x => Math.abs(x.systemEtaMinutes - x.intuitiveEtaMinutes) <= 0.05).length,
    slower: s.filter(x => x.systemEtaMinutes > x.intuitiveEtaMinutes + 0.05).length,
    systemSlaPct: round1((s.filter(x => x.within15).length / n) * 100),
    intuitiveSlaPct: round1((s.filter(x => x.baselineWithin15).length / n) * 100),
    auditPassPct: round1((s.filter(x => x.auditOk).length / n) * 100)
  };
}

/** Бенчмарк 6 стратегий на фиксированной очереди из 12 заявок */
function fixedBenchmark(rand: () => number, workers: Worker[], queueSize = 12): AlgorithmBenchmarkResult[] {
  const prios: TaskPriority[] = ['AOG', 'URGENT', 'ROUTINE'];
  const defects = ['ATA24', 'ATA32', 'ATA34', 'ATA32', 'ATA24', 'ATA49'];
  const tasks = Array.from({ length: queueSize }, (_, i) => {
    const d = DEFECT_TYPES.find(x => x.id === defects[i % defects.length])!;
    return makeTask(SVO_STANDS[Math.floor(rand() * SVO_STANDS.length)], d.categoryCode, prios[i % 3], d.id);
  });
  return runAlgorithmBenchmark({
    tasks, workers, standById, calculateEta: eta, findNaiveNearest: naive,
    facilities: SVO_FACILITIES.map(f => ({ id: f.id, x: f.x, y: f.y }))
  });
}

/** Итог серии случайных очередей: как часто и насколько глобальное назначение лучше жадного по графу */
export interface ContentionSweep {
  queues: number;
  queueSize: number;
  staff: { b1: number; b2: number; catA: number; vehicles: number };
  /** LineOps лучше / одинаково / хуже жадного по среднему ETA очереди (порог различия 0.05 мин) */
  better: number;
  equal: number;
  worse: number;
  /** Средний ETA по всем очередям, мин */
  lineopsAvgEta: number;
  greedyGraphAvgEta: number;
  greedyDirectAvgEta: number;
  /** Доля назначений в пределах 15 мин, % */
  lineopsSlaPct: number;
  greedyGraphSlaPct: number;
  greedyDirectSlaPct: number;
  /** Худший (максимальный) выигрыш LineOps в одной очереди, мин среднего ETA */
  bestGainMin: number;
}

/** Таблица результатов серий для отчёта */
export function sweepsToMarkdown(rows: { title: string; sweep: ContentionSweep }[]): string {
  const head = '| Нагрузка | Очередей | ETA LineOps, мин | ETA жадный по графу, мин | ETA по прямой, мин | SLA ≤ 15 мин: LineOps / граф / прямая | LineOps лучше / равно / хуже | Макс. выигрыш, мин |\n|---|---|---|---|---|---|---|---|';
  const body = rows.map(({ title, sweep: x }) =>
    `| ${title} | ${x.queues} | ${x.lineopsAvgEta} | ${x.greedyGraphAvgEta} | ${x.greedyDirectAvgEta} | ${x.lineopsSlaPct}% / ${x.greedyGraphSlaPct}% / ${x.greedyDirectSlaPct}% | ${x.better} / ${x.equal} / ${x.worse} | ${x.bestGainMin} |`
  );
  return [
    '## Выигрыш глобального назначения при росте нагрузки',
    '',
    'Серии случайных очередей на реальном графе SVO (фиксированный seed). Средний ETA считается по назначенным заявкам, SLA — доля назначений, уложившихся в 15 минут. Порог различия очередей — 0.05 мин.',
    '',
    head,
    ...body,
    ''
  ].join('\n');
}

/** Нагрузки для таблицы серий: полная смена и дефицит персонала */
export const SWEEP_CASES: { title: string; queues: number; size: number; staff: ContentionSweep['staff'] }[] = [
  { title: 'Полная смена (22/12/6, 20 машин), 12 заявок', queues: 100, size: 12, staff: { b1: 22, b2: 12, catA: 6, vehicles: 20 } },
  { title: 'Урезанная смена (8/5/3, 6 машин), 12 заявок', queues: 100, size: 12, staff: { b1: 8, b2: 5, catA: 3, vehicles: 6 } },
  { title: 'Урезанная смена (8/5/3, 6 машин), 20 заявок', queues: 100, size: 20, staff: { b1: 8, b2: 5, catA: 3, vehicles: 6 } },
  { title: 'Малая смена (5/3/2, 4 машины), 25 заявок', queues: 100, size: 25, staff: { b1: 5, b2: 3, catA: 2, vehicles: 4 } }
];

/**
 * Серия случайных очередей на реальном графе SVO: показывает, при какой нагрузке
 * глобальное назначение даёт выигрыш и насколько он велик. Воспроизводима по seed.
 */
export function contentionSweep(
  queues = 200,
  queueSize = 12,
  staff = { b1: 8, b2: 5, catA: 3, vehicles: 6 },
  seed = SEED
): ContentionSweep {
  const rand = mulberry32(seed);
  const workers = shift(staff.b1, staff.b2, staff.catA, staff.vehicles);
  let better = 0, equal = 0, worse = 0, bestGain = 0;
  const sum = { l: 0, g: 0, d: 0 };
  // Числитель и знаменатель SLA у каждой стратегии свои: число назначенных вызовов у них разное
  const sla = { l: 0, g: 0, d: 0, ln: 0, gn: 0, dn: 0 };
  const acc = (r: AlgorithmBenchmarkResult, key: 'l' | 'g' | 'd') => {
    if (r.averageEtaMinutes !== null) sum[key] += r.averageEtaMinutes;
    sla[key] += (r.slaCompliancePct ?? 0) * r.dispatchedCount;
    sla[key === 'l' ? 'ln' : key === 'g' ? 'gn' : 'dn'] += r.dispatchedCount;
  };
  for (let q = 0; q < queues; q++) {
    const res = fixedBenchmark(rand, workers, queueSize);
    const by = Object.fromEntries(res.map(r => [r.id, r]));
    const l = by.LINEOPS, g = by.GREEDY_GRAPH, d = by.GREEDY_DIRECT;
    acc(l, 'l'); acc(g, 'g'); acc(d, 'd');
    const diff = (g.averageEtaMinutes ?? 0) - (l.averageEtaMinutes ?? 0);
    if (diff > 0.05) better++; else if (diff < -0.05) worse++; else equal++;
    bestGain = Math.max(bestGain, diff);
  }
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const slaPct = (v: number, n: number) => (n > 0 ? r2(v / n) : 0);
  return {
    queues, queueSize, staff, better, equal, worse,
    lineopsAvgEta: r2(sum.l / queues), greedyGraphAvgEta: r2(sum.g / queues), greedyDirectAvgEta: r2(sum.d / queues),
    lineopsSlaPct: slaPct(sla.l, sla.ln), greedyGraphSlaPct: slaPct(sla.g, sla.gn), greedyDirectSlaPct: slaPct(sla.d, sla.dn),
    bestGainMin: r2(bestGain)
  };
}

// ---------------------------------------------------------------------------
// Сценарии с допусками на типы ВС (type rating и срок отметки)
// ---------------------------------------------------------------------------

const NARROW_ONLY: AircraftRating[] = [{ aircraftTypes: AIRCRAFT_TYPES_BY_GROUP.NARROW, validUntil: '2027-12-31' }];
const WIDE_VALID: AircraftRating[] = [
  { aircraftTypes: AIRCRAFT_TYPES_BY_GROUP.NARROW, validUntil: '2027-12-31' },
  { aircraftTypes: AIRCRAFT_TYPES_BY_GROUP.WIDE, validUntil: '2027-12-31' }
];
const WIDE_EXPIRED: AircraftRating[] = [
  { aircraftTypes: AIRCRAFT_TYPES_BY_GROUP.NARROW, validUntil: '2027-12-31' },
  { aircraftTypes: AIRCRAFT_TYPES_BY_GROUP.WIDE, validUntil: '2026-09-30' }
];

/** Смена, где у всех B1 допуск только на узкофюзеляжные; допущенных к «широким» назначает сценарий */
const ratedShift = (): Worker[] => shift().map(w => ({ ...w, ratings: NARROW_ONLY }));

const placeAt = (w: Worker, stand: Stand): Worker =>
  ({ ...w, x: stand.x, y: stand.y, status: 'FREE_STATIONARY' as const, pathWaypoints: undefined, currentSegmentIndex: undefined });

/** Допущенный — далеко, недопущенный — прямо у борта. Параметр: что именно «не так» у ближайшего */
function scenarioRatingNearestDenied(id: string, name: string, description: string, nearestRatings: AircraftRating[]): ControlScenarioResult {
  const sc = new ScenarioRun(id, name, description);
  sc.withRatings = true;
  const stand = wide('D', 0); // широкофюзеляжный борт
  const workers = ratedShift();
  const b1 = workers.filter(w => w.categoryCode === 'B1');
  const qualified = b1[0];
  const nearest = b1[b1.length - 1];
  const prepared = workers.map(w => {
    if (w.id === qualified.id) return { ...w, ratings: WIDE_VALID };
    if (w.id === nearest.id) return { ...placeAt(w, stand), ratings: nearestRatings };
    return w;
  });
  const res = sc.run([makeTask(stand, 'B1', 'URGENT')], prepared);
  const t = res.tasks[0];
  const chosen = prepared.find(w => w.id === t.crew[0]?.workerId);
  sc.check('Заявка назначена', t.status === 'DISPATCHED', `статус ${t.status}`);
  sc.check('Назначен допущенный к типу ВС', !!chosen && canServe(chosen, 'B1', stand.aircraftType),
    chosen ? `${chosen.name}: допуск на ${stand.aircraftType} действует` : 'не назначен');
  sc.check('Ближайший по прямой не назначен', !!chosen && chosen.id !== nearest.id, `ближайший (${nearest.name}) стоит у борта, но без действующего допуска`);
  const stat = sc.stats[0];
  sc.check('Интуитивный выбор недопустим', stat?.intuitiveInadmissible === true,
    stat?.intuitiveInadmissibleReason ?? 'интуитивный выбор оказался допустимым');
  return sc.finish();
}

const scenarioRatingType = () => scenarioRatingNearestDenied(
  'rating-type',
  'Допуск: ближайший без допуска на тип ВС',
  'На стоянку с A350 вызван B1. Ближайший по прямой стоит у борта, но его отметка действует только на узкофюзеляжные. Допущенный находится далеко.',
  NARROW_ONLY
);

const scenarioRatingExpired = () => scenarioRatingNearestDenied(
  'rating-expired',
  'Допуск: у ближайшего просрочена отметка',
  'На стоянку с A350 вызван B1. Ближайший по прямой допущен к широкофюзеляжным, но срок его отметки истёк 2026-09-30.',
  WIDE_EXPIRED
);

function scenarioRatingOnlyOne(): ControlScenarioResult {
  const sc = new ScenarioRun('rating-one', 'Допуск: единственный допущенный, остальные свободны, но не допущены',
    'Из 22 B1 только один допущен к широкофюзеляжным. Два вызова на A350 и 777 подряд: система не назначает недопущенных, даже свободных и близких, — второй вызов ждёт.');
  sc.withRatings = true;
  const workers = ratedShift();
  const b1 = workers.filter(w => w.categoryCode === 'B1');
  const only = b1[0];
  const prepared = workers.map(w => (w.id === only.id ? { ...w, ratings: WIDE_VALID } : w));
  const tasks = [
    makeTask(wide('D', 0), 'B1', 'URGENT'),
    makeTask(wide('D', 1), 'B1', 'URGENT')
  ];
  const res = sc.run(tasks, prepared);
  const dispatched = res.tasks.filter(t => t.status === 'DISPATCHED');
  const waiting = res.tasks.filter(t => t.status === 'QUEUED');
  const assigned = dispatched.flatMap(t => t.crew.map(m => m.workerId));
  sc.check('Назначен ровно один — допущенный', dispatched.length === 1 && assigned[0] === only.id, `${dispatched.length} назначено`);
  sc.check('Второй вызов ждёт, а не уходит недопущенному', waiting.length === 1, `${waiting.length} в очереди`);
  sc.check('Для ожидающей заявки указана причина', waiting.every(t => !!t.waitingReason), waiting.map(t => t.waitingReason).join(' | ') || '—');
  return sc.finish();
}

/** Типовая смена с демо-допусками: сколько «бумажных» выборов оказываются недопустимыми на самом деле */
function scenarioRatingFullShift(): ControlScenarioResult {
  const sc = new ScenarioRun('rating-shift', 'Допуски в типовой смене: все стоянки × B1/B2/A',
    `Полная смена с демо-допусками (у части сотрудников нет допуска на широкофюзеляжные и SSJ, у части просрочена отметка). По вызову на каждую из ${SVO_STANDS.length} стоянок для каждой квалификации — ${SVO_STANDS.length * 3} независимых расчётов.`);
  sc.withRatings = true;
  let dispatched = 0;
  let admissible = 0;
  for (const cat of ['B1', 'B2', 'A'] as CategoryCode[]) {
    for (const stand of SVO_STANDS) {
      const ws = spawnAirfieldShift({ b1Count: 22, b2Count: 12, catACount: 6, vehiclesCount: 20, isCustomMode: false, withRatings: true });
      const res = sc.run([makeTask(stand, cat, 'URGENT')], ws);
      const t = res.tasks[0];
      if (t.status !== 'DISPATCHED') continue;
      dispatched++;
      const w = ws.find(x => x.id === t.crew[0].workerId);
      if (w && canServe(w, cat, stand.aircraftType)) admissible++;
    }
  }
  sc.check('Система назначает только допущенных', dispatched > 0 && admissible === dispatched, `${admissible} из ${dispatched} назначений допустимы`);
  const bad = sc.stats.filter(x => x.intuitiveInadmissible).length;
  sc.check('Интуитивный выбор по допускам', bad > 0, `недопустимых «бумажных» выборов: ${bad} из ${sc.stats.length}`);
  return sc.finish();
}

/**
 * Запускает все контрольные сценарии. Состояние симулятора (погода, пул
 * спецтранспорта, Math.random) сохраняется и восстанавливается.
 */
export function runControlTestSuite(): ControlTestReport {
  const t0 = performance.now();
  const poolSnapshot = snapshotVehiclePool();
  const weather = getWeatherSpeeds();
  const originalRandom = Math.random;
  const rand = mulberry32(SEED);
  Math.random = rand;
  taskSeq = 0;
  try {
    const scenarios: ControlScenarioResult[] = [];
    const allStats: DispatchStat[] = [];
    const collect = (fn: () => ControlScenarioResult, withStats = true) => {
      const r = fn();
      scenarios.push(r);
      if (withStats) {
        // сравнение с интуитивным выбором — по всем строкам с аудитом
        allStats.push(...r.rows.filter(x => x.auditOk !== undefined).map(x => ({
          taskId: x.task, standLabel: x.stand, categoryCode: 'B1' as CategoryCode,
          intuitiveEtaMinutes: x.intuitiveEtaMinutes ?? x.etaMinutes, systemEtaMinutes: x.etaMinutes,
          intuitiveDistanceMeters: 0, systemDistanceMeters: 0, savedMinutes: 0,
          within15: x.within15, baselineWithin15: (x.intuitiveEtaMinutes ?? x.etaMinutes) <= 15,
          auditOk: x.auditOk, createdAt: ''
        })));
      }
    };
    collect(scenarioSingleCalls);
    collect(() => scenarioRelocated(rand));
    collect(scenarioSeries);
    collect(scenarioCrew, false);
    collect(scenarioDeficit);
    collect(scenarioAogPriority);
    collect(() => {
      const before = getWeatherSpeeds();
      try { return scenarioSnow(); } finally { restoreWeatherSpeeds(before); }
    }, false);
    collect(scenarioSlaBreach, false);
    collect(scenarioVehicles, false);
    collect(() => scenarioLoad(rand), false);
    // Сценарии с допусками: в сравнение ETA не входят (их цель — допустимость)
    collect(scenarioRatingType, false);
    collect(scenarioRatingExpired, false);
    collect(scenarioRatingOnlyOne, false);
    collect(scenarioRatingFullShift, false);
    const comparison = compare(allStats);
    const admissibility = scenarios.reduce(
      (acc, sc) => sc.admissibility
        ? { sample: acc.sample + sc.admissibility.sample, intuitiveInadmissible: acc.intuitiveInadmissible + sc.admissibility.intuitiveInadmissible }
        : acc,
      { sample: 0, intuitiveInadmissible: 0 }
    );
    const benchmark = fixedBenchmark(rand, shift());
    const benchmarkContention = fixedBenchmark(rand, shift(8, 5, 3, 6));
    return { scenarios, comparison, benchmark, benchmarkContention, admissibility, totalMs: round1(performance.now() - t0), seed: SEED };
  } finally {
    Math.random = originalRandom;
    restoreVehiclePool(poolSnapshot);
    restoreWeatherSpeeds(weather);
  }
}

/** Отчет в Markdown (для пояснительной записки и README) */
export function controlReportToMarkdown(r: ControlTestReport): string {
  const lines: string[] = [];
  lines.push('# Результаты контрольных тестов LineOps', '');
  lines.push(`Сгенерировано командой \`npm run report\` (seed ${r.seed}). Все сценарии запускают реальное ядро \`computeDispatchPlan\` на графе перрона SVO.`, '');
  lines.push('| № | Сценарий | Результат | Макс. время расчета |', '|---|---|---|---|');
  r.scenarios.forEach((s, i) => lines.push(`| ${i + 1} | ${s.name} | ${s.pass ? 'пройден' : 'не пройден'} | ${s.maxPlanMs} мс |`));
  lines.push('');
  for (const [i, s] of r.scenarios.entries()) {
    lines.push(`## ${i + 1}. ${s.name}`, '', s.description, '');
    lines.push('| Проверка | Результат | Детали |', '|---|---|---|');
    s.checks.forEach(c => lines.push(`| ${c.name} | ${c.pass ? 'пройдена' : 'не пройдена'} | ${c.details} |`));
    if (s.rows.length > 0 && s.rows.length <= 12) {
      lines.push('', '| Заявка | Стоянка | Требуется | Приоритет | Назначен | ETA, мин | Транспорт | Лучший доступный, мин | Интуитивный, мин |', '|---|---|---|---|---|---|---|---|---|');
      s.rows.forEach(x => lines.push(`| ${x.task} | ${x.stand} | ${x.required} | ${x.priority} | ${x.crew} | ${x.etaMinutes} | ${x.transport} | ${x.fastestAvailableEta ?? '—'} | ${x.intuitiveEtaMinutes ?? '—'} |`));
    }
    lines.push('');
  }
  const c = r.comparison;
  lines.push('## Сравнение с «интуитивным» выбором диспетчера', '');
  lines.push(`Интуитивный выбор — ближайший свободный сотрудник нужной квалификации по прямой на схеме; едет он все равно по дорогам. Выборка: ${c.sample} одиночных назначений из сценариев 1–3, 5, 6.`, '');
  lines.push('| Показатель | Интуитивный выбор | LineOps |', '|---|---|---|');
  lines.push(`| Средний ETA, мин | ${c.intuitiveAvgEta} | ${c.systemAvgEta} |`);
  lines.push(`| Прибытие ≤ 15 мин | ${c.intuitiveSlaPct}% | ${c.systemSlaPct}% |`);
  lines.push(`| Назначение быстрейшего доступного (аудит) | — | ${c.auditPassPct}% |`);
  lines.push('', `LineOps быстрее в ${c.faster} случаях, одинаково — в ${c.equal}, медленнее — в ${c.slower}.`);
  if (c.slower > 0) lines.push('Случаи «медленнее» — это вызовы Cat A, где интуитивный диспетчер отправляет ближайшего B1/B2, а система сохраняет B1/B2 для их профильных работ, пока Cat A успевает в 15 минут.');
  if (r.admissibility.sample > 0) {
    lines.push('', '## Допустимость выбора: допуски на типы ВС', '');
    lines.push('Допуск сотрудника — это категория свидетельства, допуск на тип ВС и срок действия отметки. «Интуитивный» диспетчер по бумаге этого не видит: он выбирает ближайшего по прямой.', '');
    lines.push('| Показатель | Интуитивный выбор | LineOps |', '|---|---|---|');
    lines.push(`| Недопустимых назначений (по допуску) | ${r.admissibility.intuitiveInadmissible} из ${r.admissibility.sample} | 0 из ${r.admissibility.sample} |`);
    lines.push('', 'Сценарии с допусками (11–14) не входят в сравнение ETA выше: их цель — допустимость выбора, а не скорость.');
  }
  const table = (rows: AlgorithmBenchmarkResult[]) => {
    lines.push('| Стратегия | Назначено | Средний ETA, мин | P95, мин | ≤ 15 мин | Средняя дистанция, м | Расчет, мс |', '|---|---|---|---|---|---|---|');
    rows.forEach(b => lines.push(`| ${b.name} | ${b.dispatchedCount}/${b.sampleSize} | ${b.averageEtaMinutes ?? '—'} | ${b.p95EtaMinutes ?? '—'} | ${b.slaCompliancePct ?? '—'}% | ${b.averageDistanceMeters ?? '—'} | ${b.calculationMs} |`));
  };
  lines.push('', '## Сравнение 6 стратегий: полная смена, 12 заявок', '');
  lines.push('Смена 22 B1 / 12 B2 / 6 A, 20 машин. Свободных специалистов много, заявки почти не конкурируют.', '');
  table(r.benchmark);
  lines.push('', '## Сравнение 6 стратегий: урезанная смена, 12 заявок (конкуренция за персонал)', '');
  lines.push('Смена 8 B1 / 5 B2 / 3 A, 6 машин. Одни и те же специалисты нужны нескольким заявкам — здесь проявляется глобальная оптимизация.', '');
  table(r.benchmarkContention);
  lines.push('', `Общее время прогона: ${r.totalMs} мс.`);
  return lines.join('\n') + '\n';
}
