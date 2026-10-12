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

    for (const cat of COVERAGE_CATEGORIES) {
      let bestWorker: Worker | null = null;
      let minEta = Infinity;

      for (const worker of freeWorkers) {
        if (!canServe(worker, cat, stand.aircraftType)) {
          continue;
        }

        const candidateEta = calculateEta(worker, stand).etaMinutes;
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
 *    максимальный прирост coverageScore (или улучшение среднего ETA непокрытых при равном приросте).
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
  const moves: RepositionMove[] = [];
  let workingWorkers = [...workers];

  for (let step = 0; step < maxSuggestions; step++) {
    const freeWorkers = getAvailableWorkers(workingWorkers, busyIds);
    if (freeWorkers.length === 0) break;

    let bestMove: RepositionMove | null = null;
    let bestScoreGain = 0;
    let bestWorkerIdx = -1;
    let bestUpdatedWorker: Worker | null = null;

    for (let wIdx = 0; wIdx < workingWorkers.length; wIdx++) {
      const worker = workingWorkers[wIdx];
      // Проверяем только свободных
      if (busyIds && busyIds.has(worker.id)) continue;
      if (worker.status !== 'FREE_STATIONARY' && worker.status !== 'FREE_PATROLLING') continue;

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

        const testWorkers = [...workingWorkers];
        testWorkers[wIdx] = virtualWorker;

        const candidateScoreResult = coverageScore({
          stands,
          workers: testWorkers,
          busyIds,
          slaMin,
          calculateEta
        });

        const scoreGain = candidateScoreResult.score - currentScore;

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
            scoreAfter: candidateScoreResult.score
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
