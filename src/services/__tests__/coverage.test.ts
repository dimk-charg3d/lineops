import { describe, it, expect } from 'vitest';
import {
  computeCoverage,
  coverageScore,
  suggestRepositioning,
  StandCoverageResult
} from '../coverage';
import { SVO_STANDS, REAL_SVO_FACILITIES } from '../../constants/index';
import { Stand, Worker } from '../../types/index';
import { spawnAirfieldShift } from '../shiftSpawner';
import { calculateWorkerToStandEta } from '../dijkstra';

describe('Coverage Service (Ready Map & Auto-Repositioning)', () => {
  // Тестовые данные для малой смены
  // Настоящие стоянки графа: маршрут ищется по id вершины, координаты выдуманной стоянки не учитываются
  const near = (x: number, y: number) => SVO_STANDS.reduce((a, s) => (Math.hypot(s.x - x, s.y - y) < Math.hypot(a.x - x, a.y - y) ? s : a));
  const standNorth: Stand = { ...near(26, 28), complex: 'NORTH', aircraftType: 'Airbus A320-200' };
  const standSouth: Stand = { ...near(38, 70), complex: 'SOUTH', aircraftType: 'Airbus A320-200' };

  const pto1 = REAL_SVO_FACILITIES.find(f => f.id === 'PTO_1')!;
  const pto2 = REAL_SVO_FACILITIES.find(f => f.id === 'PTO_2')!;

  it('1. Calculates coverage accurately for a small shift', () => {
    // 1 сотрудник B1 на ПТО-1 (Север)
    const workerB1North: Worker = {
      id: 'W_B1',
      name: 'Иванов И. И.',
      category: 'ENGINES_AIRFRAME',
      categoryCode: 'B1',
      status: 'FREE_STATIONARY',
      baseId: 'PTO_1',
      x: pto1.x,
      y: pto1.y,
      vehicle: 'APRON_VEHICLE'
    };

    // 1 сотрудник B2 на ПТО-1 (Север)
    const workerB2North: Worker = {
      id: 'W_B2',
      name: 'Петров П. П.',
      category: 'AVIONICS',
      categoryCode: 'B2',
      status: 'FREE_STATIONARY',
      baseId: 'PTO_1',
      x: pto1.x,
      y: pto1.y,
      vehicle: 'APRON_VEHICLE'
    };

    // 1 линейный техник A на ПТО-1 (Север)
    const workerANorth: Worker = {
      id: 'W_A',
      name: 'Сидоров С. С.',
      category: 'GENERAL_MECHANIC',
      categoryCode: 'A',
      status: 'FREE_STATIONARY',
      baseId: 'PTO_1',
      x: pto1.x,
      y: pto1.y,
      vehicle: 'APRON_VEHICLE'
    };

    const workers = [workerB1North, workerB2North, workerANorth];
    const results = computeCoverage({
      stands: [standNorth],
      workers,
      slaMin: 15
    });

    expect(results).toHaveLength(1);
    const r = results[0];
    expect(r.categories.B1.covered).toBe(true);
    expect(r.categories.B2.covered).toBe(true);
    expect(r.categories.A.covered).toBe(true);
    expect(r.allCovered).toBe(true);
    expect(r.status).toBe('ok');
    expect(r.categories.B1.bestEta).toBeLessThanOrEqual(15);
  });

  it('2. Unqualified or expired rating worker does not cover stand', () => {
    // Сотрудник с допуском только на Boeing 737-800, а стоянка — Airbus A320-200
    const workerBoeingOnly: Worker = {
      id: 'W_BOEING',
      name: 'Боингов Б. Б.',
      category: 'ENGINES_AIRFRAME',
      categoryCode: 'B1',
      status: 'FREE_STATIONARY',
      baseId: 'PTO_1',
      x: pto1.x,
      y: pto1.y,
      vehicle: 'APRON_VEHICLE',
      ratings: [{
        aircraftTypes: ['Boeing 737-800'],
        validUntil: '2026-12-31'
      }]
    };

    const results = computeCoverage({
      stands: [standNorth], // A320
      workers: [workerBoeingOnly],
      slaMin: 15
    });

    expect(results[0].categories.B1.covered).toBe(false);
    expect(results[0].categories.B1.bestWorker).toBeNull();
    expect(results[0].allCovered).toBe(false);
    expect(results[0].status).toBe('danger');
  });

  it('3. Respects busyIds and does not count busy workers as coverage', () => {
    const workerB1North: Worker = {
      id: 'W_B1',
      name: 'Иванов И. И.',
      category: 'ENGINES_AIRFRAME',
      categoryCode: 'B1',
      status: 'FREE_STATIONARY',
      baseId: 'PTO_1',
      x: pto1.x,
      y: pto1.y,
      vehicle: 'APRON_VEHICLE'
    };

    const busyIds = new Set(['W_B1']);
    const scoreRes = coverageScore({
      stands: [standNorth],
      workers: [workerB1North],
      busyIds,
      slaMin: 15
    });

    expect(scoreRes.score).toBe(0);
    expect(scoreRes.uncoveredPairs).toHaveLength(3); // B1, B2, A
  });

  it('4. suggestRepositioning NEVER worsens the score', () => {
    // Создаем ситуацию с перекосом: все сотрудники на Севере (ПТО-1),
    // а стоянка на Юге (STAND_D12) пешком не успевает или не покрыта в 15 минут
    const workersOnNorth: Worker[] = [
      {
        id: 'W1',
        name: 'Техник 1',
        category: 'ENGINES_AIRFRAME',
        categoryCode: 'B1',
        status: 'FREE_STATIONARY',
        baseId: 'PTO_1',
        x: pto1.x,
        y: pto1.y,
        vehicle: 'WALK' // пешком через тоннель на Юг не успеет в 15 мин
      },
      {
        id: 'W2',
        name: 'Техник 2',
        category: 'AVIONICS',
        categoryCode: 'B2',
        status: 'FREE_STATIONARY',
        baseId: 'PTO_1',
        x: pto1.x,
        y: pto1.y,
        vehicle: 'WALK'
      },
      {
        id: 'W3',
        name: 'Техник 3',
        category: 'GENERAL_MECHANIC',
        categoryCode: 'A',
        status: 'FREE_STATIONARY',
        baseId: 'PTO_1',
        x: pto1.x,
        y: pto1.y,
        vehicle: 'WALK'
      }
    ];

    const stands = [standNorth, standSouth];
    const facilities = [pto1, pto2];

    const initialScore = coverageScore({ stands, workers: workersOnNorth, slaMin: 15 }).score;
    const moves = suggestRepositioning({
      stands,
      workers: workersOnNorth,
      facilities,
      slaMin: 15
    });

    for (const move of moves) {
      expect(move.scoreAfter).toBeGreaterThan(move.scoreBefore);
      expect(move.scoreAfter).toBeGreaterThanOrEqual(initialScore);
    }
  });

  it('5. Is completely deterministic given the same inputs', () => {
    const shift = spawnAirfieldShift({
      b1Count: 10,
      b2Count: 5,
      catACount: 3,
      vehiclesCount: 8,
      withRatings: true
    });

    const res1 = coverageScore({ stands: SVO_STANDS, workers: shift, slaMin: 15 });
    const res2 = coverageScore({ stands: SVO_STANDS, workers: shift, slaMin: 15 });

    expect(res1.score).toBe(res2.score);
    expect(res1.coveredCount).toBe(res2.coveredCount);
    expect(res1.uncoveredPairs).toEqual(res2.uncoveredPairs);

    const moves1 = suggestRepositioning({ stands: SVO_STANDS, workers: shift, facilities: REAL_SVO_FACILITIES });
    const moves2 = suggestRepositioning({ stands: SVO_STANDS, workers: shift, facilities: REAL_SVO_FACILITIES });

    expect(moves1).toEqual(moves2);
  });

  it('6. Executes in about a second on full shift 22/12/6 (40 workers, 143 stands)', () => {
    const shift = spawnAirfieldShift({
      b1Count: 22,
      b2Count: 12,
      catACount: 6,
      vehiclesCount: 20,
      withRatings: true
    });

    const tStart = performance.now();
    const scoreRes = coverageScore({
      stands: SVO_STANDS,
      workers: shift,
      slaMin: 15
    });

    const moves = suggestRepositioning({
      stands: SVO_STANDS,
      workers: shift,
      facilities: REAL_SVO_FACILITIES,
      maxSuggestions: 3
    });

    const durationMs = performance.now() - tStart;
    expect(scoreRes.totalCount).toBe(SVO_STANDS.length * 3);
    // интерактивный предел: слой «Готовность» пересчитывается на живой смене
    expect(durationMs).toBeLessThan(2500);
  });
});
