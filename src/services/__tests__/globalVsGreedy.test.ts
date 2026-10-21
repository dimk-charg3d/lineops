import { describe, expect, it } from 'vitest';
import { runAlgorithmBenchmark } from '../algorithmBenchmark';
import { contentionSweep } from '../controlTests';
import { OtoTask, Stand, TaskCrewMember, Worker } from '../../types/index';

/**
 * Где глобальное назначение действительно нужно: заявки конкурируют за одного
 * близкого сотрудника. Жадная стратегия отдаёт его первой по порядку заявке
 * и оставляет вторую с дальним сотрудником; глобальная — минимизирует сумму.
 * ETA заданы таблицей, чтобы сценарий не зависел от геометрии перрона.
 */
const stand = (id: string): Stand =>
  ({ id, label: id, complex: 'NORTH', x: 50, y: 50, aircraftType: 'A320' }) as Stand;

const worker = (id: string): Worker => ({
  id, name: id, category: 'ENGINES_AIRFRAME', categoryCode: 'B1', status: 'FREE_STATIONARY',
  baseId: 'PTO', x: 10, y: 10, vehicle: 'WALK', dispatchedCount: 0
}) as Worker;

const task = (id: string, standId: string, priority: OtoTask['priority']): OtoTask => ({
  id, standId, standLabel: standId, aircraftType: 'A320', categoryCode: 'B1', categoryLabel: 'ATA 32',
  priority, status: 'QUEUED', crew: [], arrivedCount: 0, maxEtaMinutes: 15, slaLimitMinutes: 15,
  withinSla: true, createdAt: '12:00', elapsedWorkSec: 0, targetWorkSec: 40
}) as OtoTask;

// ETA (мин): W1 близок к обеим стоянкам, W2 близок только к A и очень далеко от B
const ETA: Record<string, Record<string, number>> = {
  W1: { A: 2, B: 3 },
  W2: { A: 3, B: 20 }
};

const run = () => {
  const stands = new Map([['A', stand('A')], ['B', stand('B')]]);
  const results = runAlgorithmBenchmark({
    tasks: [task('t-a', 'A', 'ROUTINE'), task('t-b', 'B', 'ROUTINE')],
    workers: [worker('W1'), worker('W2')],
    standById: stands,
    calculateEta: (w, s): TaskCrewMember => ({
      workerId: w.id, workerName: w.name, categoryCode: 'B1', startLocationText: '', vehicle: 'WALK',
      vehicleLabel: 'Пешком', distanceMeters: ETA[w.id][s.id] * 80, etaMinutes: ETA[w.id][s.id],
      waypoints: [{ x: 0, y: 0 }, { x: 1, y: 1 }]
    }),
    findNaiveNearest: () => null
  });
  return Object.fromEntries(results.map(r => [r.id, r]));
};

describe('глобальное назначение против жадного выбора', () => {
  it('при конкуренции за одного близкого сотрудника LineOps выигрывает и по ETA, и по SLA', () => {
    const r = run();
    // Жадный: t-a → W1 (2 мин), t-b → W2 (20 мин). Глобальный: t-a → W2 (3), t-b → W1 (3).
    expect(r.GREEDY_GRAPH.averageEtaMinutes).toBe(11);
    expect(r.GREEDY_GRAPH.slaCompliancePct).toBe(50);
    expect(r.LINEOPS.averageEtaMinutes).toBe(3);
    expect(r.LINEOPS.slaCompliancePct).toBe(100);
  });
});

describe('на реальном графе SVO: выигрыш растёт с нагрузкой', () => {
  const REDUCED = { b1: 8, b2: 5, catA: 3, vehicles: 6 };
  const FULL = { b1: 22, b2: 12, catA: 6, vehicles: 20 };

  it('при дефиците персонала LineOps лучше жадного почти в каждой очереди и не хуже по SLA', () => {
    const r = contentionSweep(30, 20, REDUCED);
    expect(r.better / r.queues).toBeGreaterThanOrEqual(0.8);
    expect(r.worse / r.queues).toBeLessThanOrEqual(0.05);
    expect(r.lineopsAvgEta).toBeLessThan(r.greedyGraphAvgEta - 1);
    expect(r.lineopsSlaPct).toBeGreaterThan(r.greedyGraphSlaPct);
  }, 120_000);

  it('при полной смене разница мала: выигрыш не выдаётся за кратный', () => {
    const r = contentionSweep(30, 12, FULL);
    // на настоящих расстояниях в одной очереди из 30 глобальный выбор может выйти хуже жадного
    expect(r.worse / r.queues).toBeLessThanOrEqual(0.05);
    expect(r.greedyGraphAvgEta - r.lineopsAvgEta).toBeLessThan(0.3);
  }, 120_000);

  it('серия воспроизводима', () => {
    expect(contentionSweep(5, 12, REDUCED)).toEqual(contentionSweep(5, 12, REDUCED));
  }, 60_000);
});
