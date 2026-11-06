/**
 * ============================================================================
 * МОДУЛЬ АНАЛИЗА ГОТОВНОСТИ ПЕРРОНА И АВТОПЕРЕСТАНОВКИ ДЕЖУРНЫХ (COVERAGE)
 * ----------------------------------------------------------------------------
 * Проактивная подсистема для оценки доступности стоянок перрона в регламент
 * прибытия SLA (15 минут) по трем квалификационным категориям: B1, B2, A.
 *
 * Диспетчеризация обычно реактивна — вызов поступил, ищем инженера.
 * Данный модуль заранее оценивает:
 * 1. computeCoverage — какие стоянки покрыты свободными допущенными
 *    специалистами в регламентное время (slaMin = 15).
 * 2. coverageScore — общая доля пар «стоянка × категория», достижимых в регламент,
 *    и перечень непокрытых пар.
 * 3. suggestRepositioning — жадный/локальный поиск оптимальной перестановки
 *    дежурных по базам/постам для максимизации покрытия без ухудшения счета.
 * ============================================================================
 */

import { canServe } from '../core/qualification';
import { Stand, Worker, CategoryCode, Facility, TaskCrewMember } from '../types/index';
import { calculateWorkerToStandEta } from './dijkstra';
import { walkFactorOf } from './regulation';

export const COVERAGE_CATEGORIES: CategoryCode[] = ['B1', 'B2', 'A'];

export interface StandCategoryCoverage {
  categoryCode: CategoryCode;
  covered: boolean;
  bestWorker: Worker | null;
  bestEta: number;
}

export interface StandCoverageResult {
  stand: Stand;
  categories: Record<CategoryCode, StandCategoryCoverage>;
  allCovered: boolean;
  worstEta: number;
  /** Оценка статуса для отображения: 'ok' | 'warning' | 'danger' */
  status: 'ok' | 'warning' | 'danger';
}

export interface CoverageScoreResult {
  score: number; // 0..1
  coveredCount: number;
  totalCount: number;
  uncoveredPairs: {
    standId: string;
    standLabel: string;
    categoryCode: CategoryCode;
    aircraftType: string;
    bestEta: number;
  }[];
  standCoverages: StandCoverageResult[];
}

export interface ComputeCoverageParams {
  stands: Stand[];
  workers: Worker[];
  busyIds?: Set<string>;
  slaMin?: number;
  calculateEta?: (worker: Worker, stand: Stand) => TaskCrewMember;
}

/**
 * Фильтрует свободных сотрудников для расчета готовности:
 * статус FREE_STATIONARY или FREE_PATROLLING, не в busyIds, не на паузе.
 */
export function getAvailableWorkers(workers: Worker[], busyIds?: Set<string>): Worker[] {
  return workers.filter(w => {
    if (busyIds && busyIds.has(w.id)) return false;
    if (w.status !== 'FREE_STATIONARY' && w.status !== 'FREE_PATROLLING') return false;
    return true;
  });
}

/**
 * Рассчитывает готовность перрона для всех стоянок и категорий (B1, B2, A).
 * Для каждой стоянки и категории находит лучшего свободного допущенного сотрудника
 * (с наименьшим ETA) и определяет, укладывается ли он в регламент (slaMin).
 */
export function computeCoverage({
  stands,
  workers,
  busyIds,
  slaMin = 15,
  calculateEta = calculateWorkerToStandEta
}: ComputeCoverageParams): StandCoverageResult[] {
  const freeWorkers = getAvailableWorkers(workers, busyIds);

  return stands.map(stand => {
    const categoriesResult: Record<CategoryCode, StandCategoryCoverage> = {
      B1: { categoryCode: 'B1', covered: false, bestWorker: null, bestEta: Infinity },
      B2: { categoryCode: 'B2', covered: false, bestWorker: null, bestEta: Infinity },
      A: { categoryCode: 'A', covered: false, bestWorker: null, bestEta: Infinity }
    };

    let maxBestEta = 0;
    let allCovered = true;
    // Время в пути не зависит от категории: считаем один раз на сотрудника и стоянку
    const etaOf = new Map<string, number>();
    const etaFor = (worker: Worker): number => {
      let v = etaOf.get(worker.id);
      if (v === undefined) { v = calculateEta(worker, stand).etaMinutes; etaOf.set(worker.id, v); }
      return v;
    };

    for (const cat of COVERAGE_CATEGORIES) {
      let bestWorker: Worker | null = null;
      let minEta = Infinity;

      for (const worker of freeWorkers) {
        if (!canServe(worker, cat, stand.aircraftType)) {
          continue;
        }

        const candidateEta = etaFor(worker);
        if (candidateEta < minEta) {
          minEta = candidateEta;
          bestWorker = worker;
        }
      }

      const covered = minEta <= slaMin;
      if (!covered) {
        allCovered = false;
      }
      if (minEta > maxBestEta) {
        maxBestEta = minEta;
      }

      categoriesResult[cat] = {
        categoryCode: cat,
        covered,
        bestWorker,
        bestEta: minEta
      };
    }

    // Статус стоянки по худшей категории:
    // ok: worstEta <= slaMin - 3 (с запасом, например <= 12)
    // warning: worstEta <= slaMin (на грани, 12..15)
    // danger: worstEta > slaMin (не успевают)
    let status: 'ok' | 'warning' | 'danger' = 'ok';
    if (!allCovered || maxBestEta > slaMin) {
      status = 'danger';
    } else if (maxBestEta > slaMin - 3) {
      status = 'warning';
    }

    return {
      stand,
      categories: categoriesResult,
      allCovered,
      worstEta: maxBestEta,
      status
    };
  });
}

/**
 * Рассчитывает агрегированный счет готовности (0..1) и список непокрытых пар.
 */
export function coverageScore(params: ComputeCoverageParams): CoverageScoreResult {
  const standCoverages = computeCoverage(params);
  const totalCount = params.stands.length * COVERAGE_CATEGORIES.length;

  if (totalCount === 0) {
    return {
      score: 1,
      coveredCount: 0,
      totalCount: 0,
      uncoveredPairs: [],
      standCoverages: []
    };
  }

  let coveredCount = 0;
  const uncoveredPairs: CoverageScoreResult['uncoveredPairs'] = [];

  for (const sc of standCoverages) {
    for (const cat of COVERAGE_CATEGORIES) {
      const cov = sc.categories[cat];
      if (cov.covered) {
        coveredCount++;
      } else {
        uncoveredPairs.push({
          standId: sc.stand.id,
          standLabel: sc.stand.label,
          categoryCode: cat,
          aircraftType: sc.stand.aircraftType,
          bestEta: cov.bestEta
        });
      }
    }
  }

  const score = Math.round((coveredCount / totalCount) * 1000) / 1000;

  return {
    score,
    coveredCount,
    totalCount,
    uncoveredPairs,
    standCoverages
  };
}

export interface RepositionMove {
  workerId: string;
  workerName: string;
  categoryCode: CategoryCode;
  fromBaseId: string;
  fromBaseName: string;
  toBaseId: string;
  toBaseName: string;
  scoreBefore: number;
  scoreAfter: number;
}

export interface SuggestRepositioningParams extends ComputeCoverageParams {
  facilities: Facility[];
  maxSuggestions?: number;
}

/**
 * Предлагает перестановку свободных дежурных между базами/постами,
 * чтобы повысить coverageScore.
 *
 * Жадный поиск:
 * 1. Считаем текущий coverageScore.
 * 2. Если уже 1.0 — перестановка не требуется.
 * 3. Ищем свободного сотрудника и целевую базу, перемещение на которую дает
 *    максимальный прирост coverageScore (строго положительный).
 * 4. НИКОГДА не предлагаем ход, ухудшающий счет (scoreAfter < scoreBefore).
 * 5. Рассчитывается << 1 с даже при 40 сотрудниках и ~17 стоянках.
 */
export function suggestRepositioning({
  stands,
  workers,
  facilities,
  busyIds,
  slaMin = 15,
  calculateEta = calculateWorkerToStandEta,
  maxSuggestions = 3
}: SuggestRepositioningParams): RepositionMove[] {
  if (stands.length === 0 || facilities.length <= 1) return [];

  const initialScoreResult = coverageScore({ stands, workers, busyIds, slaMin, calculateEta });
  let currentScore = initialScoreResult.score;

  // Если уже 100% покрытие, перестановок не требуется
  if (currentScore >= 1) return [];

  const dutyFacilities = facilities.filter(f => f.type === 'DUTY_STATION' || f.type === 'HANGAR_BASE');
  const validFacilities = dutyFacilities.length > 0 ? dutyFacilities : facilities;

  const facilityMap = new Map(facilities.map(f => [f.id, f]));
  // Сотрудник «на новой базе» доезжает до стоянки одинаково, кто бы он ни был: важны база,
  // чем он передвигается и как быстро ходит. Время запоминается на весь подбор
  const virtualEta = new Map<string, number>();
  const etaAtBase = (w: Worker, stand: Stand): number => {
    if (calculateEta !== calculateWorkerToStandEta) return calculateEta(w, stand).etaMinutes;
    const key = `${w.baseId}|${stand.id}|${w.vehicle}|${w.borrowedVehicleFrom ?? ''}|${w.carAtMtk ?? ''}|${walkFactorOf(w)}`;
    let eta = virtualEta.get(key);
    if (eta === undefined) virtualEta.set(key, eta = calculateEta(w, stand).etaMinutes);
    return eta;
  };
  const moves: RepositionMove[] = [];
  let workingWorkers = [...workers];
  const totalPairs = stands.length * COVERAGE_CATEGORIES.length;

  // Счёт после переезда одного сотрудника считается не заново по всем, а по изменению:
  // по каждой паре «стоянка — категория» лучшим остаётся либо прежний лучший (если это
  // не переезжающий, иначе — второй), либо переезжающий в новой точке. Результат тот же,
  // что при полном пересчёте, но в W × F × S ходов вместо W × F × S × W.
  const isFree = (w: Worker) => !(busyIds && busyIds.has(w.id)) && (w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING');

  for (let step = 0; step < maxSuggestions; step++) {
    const freeIdx: number[] = [];
    workingWorkers.forEach((w, i) => { if (isFree(w)) freeIdx.push(i); });
    if (freeIdx.length === 0) break;

    // Лучший и второй по времени у каждой пары «стоянка — категория»
    const nPairs = totalPairs;
    const best1 = new Float64Array(nPairs).fill(Infinity), best2 = new Float64Array(nPairs).fill(Infinity);
    const who1 = new Int32Array(nPairs).fill(-1);
    stands.forEach((stand, si) => {
      for (const wi of freeIdx) {
        const w = workingWorkers[wi];
        let eta: number | null = null;
        COVERAGE_CATEGORIES.forEach((cat, ci) => {
          if (!canServe(w, cat, stand.aircraftType)) return;
          if (eta === null) eta = calculateEta(w, stand).etaMinutes;
          const k = si * COVERAGE_CATEGORIES.length + ci;
          if (eta < best1[k]) { best2[k] = best1[k]; best1[k] = eta; who1[k] = wi; }
          else if (eta < best2[k]) best2[k] = eta;
        });
      }
    });
    let currentCovered = 0;
    for (let k = 0; k < nPairs; k++) if (best1[k] <= slaMin) currentCovered++;
    currentScore = Math.round((currentCovered / totalPairs) * 1000) / 1000;
    if (currentScore >= 1) break;

    let bestMove: RepositionMove | null = null;
    let bestScoreGain = 0;
    let bestWorkerIdx = -1;
    let bestUpdatedWorker: Worker | null = null;

    for (const wIdx of freeIdx) {
      const worker = workingWorkers[wIdx];
      for (const targetFacility of validFacilities) {
        if (targetFacility.id === worker.baseId) continue;

        // Временная копия сотрудника на новой базе
        const virtualWorker: Worker = {
          ...worker,
          baseId: targetFacility.id,
          x: targetFacility.x,
          y: targetFacility.y,
          status: 'FREE_STATIONARY',
          pathWaypoints: undefined,
          currentSegmentIndex: undefined
        };

        let covered = 0;
        stands.forEach((stand, si) => {
          let eta: number | null = null;
          COVERAGE_CATEGORIES.forEach((cat, ci) => {
            const k = si * COVERAGE_CATEGORIES.length + ci;
            let m = who1[k] === wIdx ? best2[k] : best1[k];
            if (canServe(virtualWorker, cat, stand.aircraftType)) {
              if (eta === null) eta = etaAtBase(virtualWorker, stand);
              if (eta < m) m = eta;
            }
            if (m <= slaMin) covered++;
          });
        });
        const candidateScore = Math.round((covered / totalPairs) * 1000) / 1000;
        const scoreGain = candidateScore - currentScore;

        // Строгое правило: ход должен строго улучшать счет (scoreGain > 0)
        if (scoreGain > bestScoreGain + 1e-6) {
          bestScoreGain = scoreGain;
          bestWorkerIdx = wIdx;
          bestUpdatedWorker = virtualWorker;
          const fromFac = facilityMap.get(worker.baseId);
          const toFac = facilityMap.get(targetFacility.id);

          bestMove = {
            workerId: worker.id,
            workerName: worker.name,
            categoryCode: worker.categoryCode,
            fromBaseId: worker.baseId,
            fromBaseName: fromFac ? fromFac.name : worker.baseId,
            toBaseId: targetFacility.id,
            toBaseName: toFac ? toFac.name : targetFacility.id,
            scoreBefore: currentScore,
            scoreAfter: candidateScore
          };
        }
      }
    }

    if (bestMove && bestWorkerIdx >= 0 && bestUpdatedWorker) {
      moves.push(bestMove);
      workingWorkers[bestWorkerIdx] = bestUpdatedWorker;
      currentScore = bestMove.scoreAfter;
      if (currentScore >= 1) break;
    } else {
      // Больше улучшений не найдено
      break;
    }
  }

  return moves;
}
