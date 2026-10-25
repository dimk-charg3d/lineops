/**
 * Данные для слайда «алгоритм» короткой колоды (docs/presentation_xi/build/build_short.py).
 *
 * Перебирает случайные очереди из трёх вызовов (AOG, URGENT, ROUTINE) в урезанной
 * смене с допусками на графе SVO и берёт ту, где жадный выбор «по очереди» проигрывает
 * сильнее всего (и где виден отсев по допуску). Для неё сохраняет граф перрона, маршруты и ETA двух решений:
 * настоящего computeDispatchPlan и жадного (каждый вызов по приоритету берёт
 * быстрейшего свободного допущенного). Пишет файл только с WRITE_SLIDES=1.
 */
import { describe, it, expect } from 'vitest';
import { writeFileSync } from 'fs';
import { computeDispatchPlan, candidateTier } from '../../core/dispatcher';
import { canServe, evaluateWorker } from '../../core/qualification';
import { SVO_STANDS, SVO_NODES, SVO_EDGES, SVO_BUILDINGS, SVO_FACILITIES } from '../../constants/index';
import { calculateWorkerToStandEta, findNaiveNearestWorkerOfCategory } from '../dijkstra';
import { spawnAirfieldShift } from '../shiftSpawner';
import type { CategoryCode, OtoTask, Stand, TaskPriority, Worker } from '../../types/index';

const standById = new Map<string, Stand>(SVO_STANDS.map(s => [s.id, s]));
const eta = (w: Worker, s: Stand) => calculateWorkerToStandEta(w, s);
const naive = (cat: CategoryCode, s: Stand, ws: Worker[], busy?: Set<string>) =>
  findNaiveNearestWorkerOfCategory(cat, s, ws, busy || new Set(), eta);
const rng = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const task = (i: number, stand: Stand, cat: CategoryCode, priority: TaskPriority): OtoTask => ({
  id: `S-${i}`, standId: stand.id, standLabel: stand.label, aircraftType: stand.aircraftType || 'Airbus A320',
  categoryCode: cat, categoryLabel: `Cat ${cat}`, defectLabel: `Cat ${cat}`, priority, status: 'QUEUED',
  requiredCrew: [{ categoryCode: cat, count: 1 }], crew: [], arrivedCount: 0, maxEtaMinutes: 0, slaLimitMinutes: 15,
  withinSla: true, createdAt: '00:00', elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 120
});
const free = (w: Worker) => w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING';
const PRIO: Record<TaskPriority, number> = { AOG: 0, URGENT: 1, ROUTINE: 2 };

function greedy(tasks: OtoTask[], workers: Worker[]) {
  const used = new Set<string>();
  return [...tasks].sort((a, b) => PRIO[a.priority] - PRIO[b.priority]).map(t => {
    const stand = standById.get(t.standId)!;
    let best: { w: Worker; m: ReturnType<typeof eta> } | null = null;
    for (const w of workers) {
      if (!free(w) || used.has(w.id) || !canServe(w, t.categoryCode, t.aircraftType)) continue;
      const m = eta(w, stand);
      if (!best || m.etaMinutes < best.m.etaMinutes) best = { w, m };
    }
    if (best) used.add(best.w.id);
    return { taskId: t.id, worker: best?.w, member: best?.m };
  });
}

function scenario(seed: number) {
  const r = rng(seed);
  const workers = spawnAirfieldShift({ b1Count: 5, b2Count: 3, catACount: 2, vehiclesCount: 4, isCustomMode: false, withRatings: true });
  const cats: CategoryCode[] = ['B1', 'B1', 'B1'];
  const tasks = (['AOG', 'URGENT', 'ROUTINE'] as TaskPriority[]).map((p, i) =>
    task(i, SVO_STANDS[Math.floor(r() * SVO_STANDS.length)], cats[i], p));
  if (new Set(tasks.map(t => t.standId)).size < 3) return null;
  const t0 = performance.now();
  const out = computeDispatchPlan({ tasks, workers, standById, calculateEta: eta, findNaiveNearest: naive });
  const ms = performance.now() - t0;
  const g = greedy(tasks, workers);
  const ours = tasks.map(t => out.dispatchedTasks[t.id]?.crew[0]);
  if (ours.some(m => !m) || g.some(x => !x.member)) return null;
  const sumOurs = ours.reduce((s, m) => s + m!.etaMinutes, 0);
  const sumGreedy = g.reduce((s, x) => s + x.member!.etaMinutes, 0);
  return { seed, tasks, workers, ours, g, sumOurs, sumGreedy, ms };
}

describe('данные слайда «алгоритм»', () => {
  it('находит очередь, где жадный выбор проигрывает', () => {
    const origRandom = Math.random;
    let best: NonNullable<ReturnType<typeof scenario>> | null = null;
    try {
      for (let seed = 1; seed <= (process.env.WRITE_SLIDES ? 600 : 40); seed++) {
        Math.random = rng(seed * 7919);
        const s = scenario(seed);
        if (!s) continue;
        const aogOk = s.ours[0]!.etaMinutes <= 15;
        // нужен виден отсев по допуску: хотя бы на один вызов есть свободный, но не допущенный
        const filtered = s.tasks.some(t => s.workers.some(w => free(w) && w.categoryCode === t.categoryCode && !canServe(w, t.categoryCode, t.aircraftType)));
        if (!filtered) continue;
        if (aogOk && (!best || s.sumGreedy - s.sumOurs > best.sumGreedy - best.sumOurs)) best = s;
      }
    } finally { Math.random = origRandom; }
    expect(best).not.toBeNull();
    expect(best!.sumOurs).toBeLessThanOrEqual(best!.sumGreedy);
    if (!process.env.WRITE_SLIDES) return;
    const b = best!;
    const pick = (w: Worker | undefined) => w && ({ id: w.id, name: w.name, cat: w.categoryCode, x: w.x, y: w.y, vehicle: w.vehicle });
    const mem = (m: ReturnType<typeof eta> | undefined) => m && ({ workerId: m.workerId, name: m.workerName, cat: m.categoryCode, eta: m.etaMinutes,
      distance: Math.round(m.distanceMeters), vehicle: m.vehicleLabel, waypoints: m.waypoints });
    const data = {
      seed: b.seed, calcMs: Math.round(b.ms * 10) / 10,
      graph: {
        nodes: SVO_NODES.map(n => ({ id: n.id, x: n.x, y: n.y, type: n.type, label: n.label })),
        edges: SVO_EDGES.map(e => ({ from: e.from, to: e.to, type: e.type })),
        buildings: SVO_BUILDINGS, facilities: SVO_FACILITIES.map(f => ({ id: f.id, code: f.code, x: f.x, y: f.y, type: f.type }))
      },
      workers: b.workers.map(w => ({ ...pick(w), free: free(w), ratings: w.ratings ?? null })),
      tasks: b.tasks.map((t, i) => {
        const stand = standById.get(t.standId)!;
        const freeCat = b.workers.filter(w => free(w) && w.categoryCode === t.categoryCode);
        return {
          id: t.id, priority: t.priority, cat: t.categoryCode, stand: stand.label, standId: stand.id, x: stand.x, y: stand.y,
          aircraft: t.aircraftType, freeOfCategory: freeCat.length,
          admitted: freeCat.filter(w => canServe(w, t.categoryCode, t.aircraftType)).length,
          lineops: mem(b.ours[i]!), greedy: mem(b.g.find(x => x.taskId === t.id)!.member),
          // строка матрицы стоимостей: ETA каждого свободного сотрудника нужной категории, null — нет допуска
          row: freeCat.map(w => ({ id: w.id, name: w.name, eta: canServe(w, t.categoryCode, t.aircraftType) ? eta(w, stand).etaMinutes : null }))
        };
      }),
      sumLineops: Math.round(b.sumOurs * 10) / 10, sumGreedy: Math.round(b.sumGreedy * 10) / 10
    };
    writeFileSync('docs/presentation_xi/build/slide_run.json', JSON.stringify(data));
  });

  it('большая матрица: шесть вызовов разных категорий × вся свободная урезанная смена', () => {
    const origRandom = Math.random;
    type Big = { seed: number; tasks: OtoTask[]; workers: Worker[]; ours: (string | undefined)[]; g: ReturnType<typeof greedy>; gain: number; ms: number; sumOurs: number; sumGreedy: number };
    let best: Big | null = null;
    const plan: [TaskPriority, CategoryCode][] = [['AOG', 'B1'], ['URGENT', 'B2'], ['URGENT', 'B1'], ['ROUTINE', 'A'], ['ROUTINE', 'B1'], ['AOG', 'B2']];
    try {
      for (let seed = 1; seed <= (process.env.WRITE_SLIDES ? 400 : 20); seed++) {
        Math.random = rng(seed * 104729);
        const r = rng(seed);
        const workers = spawnAirfieldShift({ b1Count: 8, b2Count: 5, catACount: 3, vehiclesCount: 6, isCustomMode: false, withRatings: true });
        const tasks = plan.map(([p, c], i) => task(i, SVO_STANDS[Math.floor(r() * SVO_STANDS.length)], c, p));
        if (new Set(tasks.map(t => t.standId)).size < tasks.length) continue;
        const t0 = performance.now();
        const out = computeDispatchPlan({ tasks, workers, standById, calculateEta: eta, findNaiveNearest: naive });
        const ms = performance.now() - t0;
        const g = greedy(tasks, workers);
        const ours = tasks.map(t => out.dispatchedTasks[t.id]?.crew[0]?.workerId);
        if (ours.some(x => !x) || g.some(x => !x.member)) continue;
        const sumOurs = tasks.reduce((s, t) => s + out.dispatchedTasks[t.id].crew[0].etaMinutes, 0);
        const sumGreedy = g.reduce((s, x) => s + x.member!.etaMinutes, 0);
        // очередь, где LineOps укладывает в норматив все вызовы: разница с жадным видна без экстремальных случаев
        const aogOk = tasks.every(t => out.dispatchedTasks[t.id].crew[0].etaMinutes <= 15);
        if (aogOk && (!best || sumGreedy - sumOurs > best.gain)) best = { seed, tasks, workers, ours, g, gain: sumGreedy - sumOurs, ms, sumOurs, sumGreedy };
      }
    } finally { Math.random = origRandom; }
    expect(best).not.toBeNull();
    expect(best!.sumOurs).toBeLessThanOrEqual(best!.sumGreedy + 1e-9);
    if (!process.env.WRITE_SLIDES) return;
    const b = best!;
    const cols = b.workers.filter(free);
    const data = {
      seed: b.seed, calcMs: Math.round(b.ms * 10) / 10,
      sumLineops: Math.round(b.sumOurs * 10) / 10, sumGreedy: Math.round(b.sumGreedy * 10) / 10,
      workers: cols.map(w => ({ id: w.id, name: w.name, cat: w.categoryCode, vehicle: w.vehicle })),
      tasks: b.tasks.map((t, i) => {
        const stand = standById.get(t.standId)!;
        return {
          id: t.id, priority: t.priority, cat: t.categoryCode, stand: stand.label, aircraft: t.aircraftType,
          lineops: b.ours[i], greedy: b.g.find(x => x.taskId === t.id)!.worker!.id,
          cells: cols.map(w => {
            const ev = evaluateWorker(w, { cat: t.categoryCode, aircraftType: t.aircraftType });
            if (!ev.ok) return { ok: false, code: ev.code };
            const e = eta(w, stand).etaMinutes;
            return { ok: true, eta: e, tier: candidateTier(t.categoryCode, w.categoryCode, e, 15) };
          })
        };
      })
    };
    writeFileSync('docs/presentation_xi/build/slide_matrix.json', JSON.stringify(data));
  });
});
