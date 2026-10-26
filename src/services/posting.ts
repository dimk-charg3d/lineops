/**
 * Расстановка дежурных по постам: куда поставить свободных техников, чтобы к
 * как можно большему числу стоянок успевал подходящий по допуску сотрудник за
 * регламентные 15 минут.
 *
 * Это задача размещения (p-медиана с покрытием) на графе перрона. В отличие от
 * `suggestRepositioning` (до трёх жадных ходов по текущей картине) здесь
 * решается вся расстановка сразу, а точность проверяется перебором на малых
 * примерах (см. posting.test.ts).
 *
 * Что оптимизируется, в порядке важности:
 *   1. вес покрытых пар «стоянка — категория» (B1, B2, A), куда есть кому доехать за slaMin;
 *   2. сумма лучших времён доезда по всем парам (с потолком CAP): когда покрытие
 *      уже полное или не растёт, расстановка всё равно сокращает путь.
 *
 * Переставляются только свободные стационарные дежурные. Патрульные и те, кто
 * на вызове или с чужой машиной, остаются как есть и учитываются в покрытии
 * по текущему положению.
 *
 * Метод: из нескольких начальных расстановок (ближайшие к текущим постам и
 * случайные с фиксированным seed) идёт поиск наискорейшего подъёма: на каждом
 * шаге выбирается лучший перенос одного сотрудника на любой пост. Лучший и
 * второй по времени сотрудник каждой пары хранятся заранее, поэтому оценка
 * переноса стоит O(пар), а не O(пар × сотрудников).
 */
import { canServe } from '../core/qualification';
import { Facility, Stand, Worker } from '../types/index';
import { calculateWorkerToStandEta } from './dijkstra';
import { COVERAGE_CATEGORIES, getAvailableWorkers } from './coverage';

/** Потолок времени в сумме: дальше 60 минут разница уже не важна */
const CAP = 60;

export interface PostCandidate {
  id: string;
  kind: 'STAND' | 'BASE';
  label: string;
  x: number;
  y: number;
}

export interface PostingScore {
  /** Доля покрытых пар «стоянка — категория» с учётом весов, 0..1 */
  share: number;
  coveredPairs: number;
  totalPairs: number;
  /** Среднее по парам время доезда лучшего сотрудника, мин (с потолком) */
  meanEta: number;
}

export interface PostingMove {
  workerId: string;
  workerName: string;
  categoryCode: Worker['categoryCode'];
  to: PostCandidate;
}

export interface PostingResult {
  moves: PostingMove[];
  before: PostingScore;
  after: PostingScore;
  /** Сколько вариантов расстановки оценено (для отчёта и тестов) */
  evaluated: number;
}

export interface PostingParams {
  stands: Stand[];
  workers: Worker[];
  facilities: Facility[];
  slaMin?: number;
  /** Вес стоянки (частота вызовов); по умолчанию у всех 1 */
  weights?: Record<string, number>;
  /** Сколько сотрудников могут стоять на одной стоянке-посту */
  maxPerStand?: number;
  restarts?: number;
  seed?: number;
  calculateEta?: (worker: Worker, stand: Stand) => { etaMinutes: number };
}

const mulberry32 = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Сотрудник, которого можно переставить: свободен, стоит на посту, а не патрулирует */
export const isMovableForPosting = (w: Worker): boolean =>
  w.status === 'FREE_STATIONARY' && !w.isPatrolPreference && !w.borrowedVehicleFrom && !w.currentTaskId;

export function postCandidates(stands: Stand[], facilities: Facility[]): PostCandidate[] {
  return [
    ...stands.map(s => ({ id: s.id, kind: 'STAND' as const, label: `стоянка ${s.label}`, x: s.x, y: s.y })),
    ...facilities
      .filter(f => f.type === 'DUTY_STATION' || f.type === 'HANGAR_BASE')
      .map(f => ({ id: f.id, kind: 'BASE' as const, label: f.name, x: f.x, y: f.y }))
  ];
}

export function optimizePosting(params: PostingParams): PostingResult {
  const {
    stands, workers, facilities, slaMin = 15, weights = {}, maxPerStand = 2, restarts = 6, seed = 1,
    calculateEta = calculateWorkerToStandEta
  } = params;
  const nCat = COVERAGE_CATEGORIES.length;
  const nPairs = stands.length * nCat;
  const free = getAvailableWorkers(workers);
  const movable = free.filter(isMovableForPosting);
  const fixed = free.filter(w => !isMovableForPosting(w));
  const cands = postCandidates(stands, facilities);
  const empty: PostingScore = { share: 1, coveredPairs: 0, totalPairs: 0, meanEta: 0 };
  if (nPairs === 0 || movable.length === 0 || cands.length === 0) {
    return { moves: [], before: empty, after: empty, evaluated: 0 };
  }

  const pairStand = (k: number) => Math.floor(k / nCat);
  const wt = new Float64Array(nPairs);
  let totalW = 0;
  for (let k = 0; k < nPairs; k++) { wt[k] = weights[stands[pairStand(k)].id] ?? 1; totalW += wt[k]; }

  const virtualAt = (w: Worker, x: number, y: number): Worker => ({
    ...w, x, y, status: 'FREE_STATIONARY', pathWaypoints: undefined, currentSegmentIndex: undefined
  });

  // Допуски: сотрудник × пара
  const serves = (w: Worker) => {
    const out = new Uint8Array(nPairs);
    stands.forEach((s, si) => COVERAGE_CATEGORIES.forEach((cat, ci) => { if (canServe(w, cat, s.aircraftType)) out[si * nCat + ci] = 1; }));
    return out;
  };
  const serve = movable.map(serves);

  // Время в пути не зависит от допуска, только от способа передвижения: считаем один раз на группу
  const groupOf = movable.map(w => w.vehicle);
  const groups = [...new Set(groupOf)];
  const etaTo = new Map<string, Float32Array[]>(); // группа → [пост][стоянка]
  for (const g of groups) {
    const rep = movable[groupOf.indexOf(g)];
    etaTo.set(g, cands.map(c => {
      const v = virtualAt(rep, c.x, c.y);
      const row = new Float32Array(stands.length);
      stands.forEach((s, si) => { row[si] = calculateEta(v, s).etaMinutes; });
      return row;
    }));
  }
  const etaOf = (wi: number, ci: number, si: number) => etaTo.get(groupOf[wi])![ci][si];

  // Те, кого не переставляем, и текущее положение переставляемых
  const fixedBest = new Float64Array(nPairs).fill(Infinity);
  for (const w of fixed) {
    const sv = serves(w);
    stands.forEach((s, si) => {
      let eta: number | null = null;
      for (let ci = 0; ci < nCat; ci++) {
        if (!sv[si * nCat + ci]) continue;
        if (eta === null) eta = calculateEta(w, s).etaMinutes;
        if (eta < fixedBest[si * nCat + ci]) fixedBest[si * nCat + ci] = eta;
      }
    });
  }
  const nowBest = Float64Array.from(fixedBest);
  movable.forEach((w, wi) => {
    stands.forEach((s, si) => {
      let eta: number | null = null;
      for (let ci = 0; ci < nCat; ci++) {
        const k = si * nCat + ci;
        if (!serve[wi][k]) continue;
        if (eta === null) eta = calculateEta(w, s).etaMinutes;
        if (eta < nowBest[k]) nowBest[k] = eta;
      }
    });
  });

  const summarize = (best: ArrayLike<number>): PostingScore => {
    let covered = 0, cw = 0, sum = 0;
    for (let k = 0; k < nPairs; k++) {
      if (best[k] <= slaMin) { covered++; cw += wt[k]; }
      sum += wt[k] * Math.min(best[k], CAP);
    }
    return { share: cw / totalW, coveredPairs: covered, totalPairs: nPairs, meanEta: sum / totalW };
  };
  const before = summarize(nowBest);

  let evaluated = 0;

  /** Лучший и второй по времени у каждой пары при расстановке `post` */
  const tables = (post: Int32Array) => {
    const b1 = Float64Array.from(fixedBest), b2 = new Float64Array(nPairs).fill(Infinity);
    const who = new Int32Array(nPairs).fill(-1);
    for (let wi = 0; wi < movable.length; wi++) {
      for (let si = 0; si < stands.length; si++) {
        const e = etaOf(wi, post[wi], si);
        for (let ci = 0; ci < nCat; ci++) {
          const k = si * nCat + ci;
          if (!serve[wi][k]) continue;
          if (e < b1[k]) { b2[k] = b1[k]; b1[k] = e; who[k] = wi; } else if (e < b2[k]) b2[k] = e;
        }
      }
    }
    return { b1, b2, who };
  };

  const value = (best: ArrayLike<number>) => {
    let cw = 0, sum = 0;
    for (let k = 0; k < nPairs; k++) { if (best[k] <= slaMin) cw += wt[k]; sum += wt[k] * Math.min(best[k], CAP); }
    return { cw, sum };
  };
  const better = (a: { cw: number; sum: number }, b: { cw: number; sum: number }) =>
    a.cw > b.cw + 1e-9 || (Math.abs(a.cw - b.cw) <= 1e-9 && a.sum < b.sum - 1e-9);

  const climb = (start: Int32Array): { post: Int32Array; val: { cw: number; sum: number } } => {
    const post = Int32Array.from(start);
    const load = new Int32Array(cands.length);
    post.forEach(c => load[c]++);
    const scratch = new Float64Array(nPairs);
    for (let guard = 0; guard < 500; guard++) {
      const { b1, b2, who } = tables(post);
      let cur = value(b1);
      let bestMove: { wi: number; ci: number; val: { cw: number; sum: number } } | null = null;
      for (let wi = 0; wi < movable.length; wi++) {
        for (let ci = 0; ci < cands.length; ci++) {
          if (ci === post[wi]) continue;
          if (cands[ci].kind === 'STAND' && load[ci] >= maxPerStand) continue;
          evaluated++;
          for (let k = 0; k < nPairs; k++) {
            let m = who[k] === wi ? b2[k] : b1[k];
            if (serve[wi][k]) { const e = etaOf(wi, ci, pairStand(k)); if (e < m) m = e; }
            scratch[k] = m;
          }
          const v = value(scratch);
          if (better(v, bestMove ? bestMove.val : cur)) bestMove = { wi, ci, val: v };
        }
      }
      if (!bestMove) break;
      load[post[bestMove.wi]]--; load[bestMove.ci]++;
      post[bestMove.wi] = bestMove.ci;
      cur = bestMove.val;
    }
    return { post, val: value(tables(post).b1) };
  };

  // Старт 0: ближайший к текущему месту пост; остальные случайные с фиксированным seed
  const nearest = movable.map(w => {
    let bi = 0, bd = Infinity;
    cands.forEach((c, i) => { const d = Math.hypot(c.x - w.x, c.y - w.y); if (d < bd) { bd = d; bi = i; } });
    return bi;
  });
  const rand = mulberry32(seed);
  const starts: Int32Array[] = [Int32Array.from(nearest)];
  for (let r = 0; r < restarts; r++) starts.push(Int32Array.from(movable, () => Math.floor(rand() * cands.length)));
  // Стартовые расстановки могут нарушать предел «не больше maxPerStand на стоянке»: лишних уводим на свободный пост
  const baseIdx = cands.findIndex(c => c.kind === 'BASE');
  for (const st of starts) {
    const load = new Int32Array(cands.length);
    st.forEach((c, wi) => {
      let to = c;
      if (cands[to].kind === 'STAND' && load[to] >= maxPerStand) {
        for (let t = 0; t < 100 && cands[to].kind === 'STAND' && load[to] >= maxPerStand; t++) to = Math.floor(rand() * cands.length);
        if (cands[to].kind === 'STAND' && load[to] >= maxPerStand && baseIdx >= 0) to = baseIdx;
      }
      st[wi] = to;
      load[to]++;
    });
  }

  let best: { post: Int32Array; val: { cw: number; sum: number } } | null = null;
  for (const st of starts) {
    const r = climb(st);
    if (!best || better(r.val, best.val)) best = r;
  }

  const tb = tables(best!.post);
  const after = summarize(tb.b1);
  // Расстановка не лучше нынешней — ничего не предлагаем
  if (!(after.share > before.share + 1e-9 || (Math.abs(after.share - before.share) <= 1e-9 && after.meanEta < before.meanEta - 1e-9))) {
    return { moves: [], before, after: before, evaluated };
  }
  const moves: PostingMove[] = [];
  movable.forEach((w, wi) => {
    const c = cands[best!.post[wi]];
    const same = Math.hypot(c.x - w.x, c.y - w.y) < 0.3;
    if (!same) moves.push({ workerId: w.id, workerName: w.name, categoryCode: w.categoryCode, to: c });
  });
  return { moves, before, after, evaluated };
}

/** Перебор всех расстановок: эталон для проверки (только малые примеры) */
export function bruteForcePosting(params: Omit<PostingParams, 'restarts' | 'seed'>): { share: number; meanEta: number } {
  const { stands, workers, facilities, slaMin = 15, weights = {}, maxPerStand = 2, calculateEta = calculateWorkerToStandEta } = params;
  const nCat = COVERAGE_CATEGORIES.length;
  const free = getAvailableWorkers(workers);
  const movable = free.filter(isMovableForPosting);
  const fixed = free.filter(w => !isMovableForPosting(w));
  const cands = postCandidates(stands, facilities);
  const best0 = new Float64Array(stands.length * nCat).fill(Infinity);
  for (const w of fixed) stands.forEach((s, si) => COVERAGE_CATEGORIES.forEach((cat, ci) => {
    if (canServe(w, cat, s.aircraftType)) best0[si * nCat + ci] = Math.min(best0[si * nCat + ci], calculateEta(w, s).etaMinutes);
  }));
  let totalW = 0;
  stands.forEach(s => { totalW += (weights[s.id] ?? 1) * nCat; });
  let bestCw = -1, bestSum = Infinity;
  const pick = new Array<number>(movable.length).fill(0);
  const rec = (i: number) => {
    if (i === movable.length) {
      const load = new Map<number, number>();
      for (const c of pick) if (cands[c].kind === 'STAND') { load.set(c, (load.get(c) ?? 0) + 1); if (load.get(c)! > maxPerStand) return; }
      const best = Float64Array.from(best0);
      movable.forEach((w, wi) => {
        const v = { ...w, x: cands[pick[wi]].x, y: cands[pick[wi]].y };
        stands.forEach((s, si) => COVERAGE_CATEGORIES.forEach((cat, ci) => {
          if (canServe(w, cat, s.aircraftType)) best[si * nCat + ci] = Math.min(best[si * nCat + ci], calculateEta(v, s).etaMinutes);
        }));
      });
      let cw = 0, sum = 0;
      stands.forEach((s, si) => COVERAGE_CATEGORIES.forEach((_, ci) => {
        const k = si * nCat + ci, w = weights[s.id] ?? 1;
        if (best[k] <= slaMin) cw += w;
        sum += w * Math.min(best[k], CAP);
      }));
      if (cw > bestCw + 1e-9 || (Math.abs(cw - bestCw) <= 1e-9 && sum < bestSum)) { bestCw = cw; bestSum = sum; }
      return;
    }
    for (let c = 0; c < cands.length; c++) { pick[i] = c; rec(i + 1); }
  };
  rec(0);
  return { share: bestCw / totalW, meanEta: bestSum / totalW };
}
