/**
 * Аудит ядра назначения: переброска в пути (шаг 3) и каскадное снятие с
 * работ (шаг 4) соблюдают те же ограничения, что и основное назначение, —
 * допуск на тип ВС и честное «сколько осталось ехать».
 */
import { describe, it, expect } from 'vitest';
import { calculateWorkerToStandEta, findNaiveNearestWorkerOfCategory } from '../dijkstra';
import { spawnAirfieldShift } from '../shiftSpawner';
import { computeDispatchPlan } from '../../core/dispatcher';
import { canServe, AIRCRAFT_TYPES_BY_GROUP } from '../../core/qualification';
import { SVO_STANDS } from '../../constants/index';
import { OtoTask, Stand, Worker } from '../../types/index';

const standMap = new Map<string, Stand>(SVO_STANDS.map(s => [s.id, s]));
const wide = SVO_STANDS.find(s => AIRCRAFT_TYPES_BY_GROUP.WIDE.includes(s.aircraftType))!;
const narrow = SVO_STANDS.find(s => AIRCRAFT_TYPES_BY_GROUP.NARROW.includes(s.aircraftType) && Math.hypot(s.x - wide.x, s.y - wide.y) > 30)!;
const NARROW_ONLY = [{ aircraftTypes: [...AIRCRAFT_TYPES_BY_GROUP.NARROW], validUntil: '2027-12-31' }];
const ALL_TYPES = [{ aircraftTypes: [...AIRCRAFT_TYPES_BY_GROUP.NARROW, ...AIRCRAFT_TYPES_BY_GROUP.WIDE, ...AIRCRAFT_TYPES_BY_GROUP.REGIONAL], validUntil: '2027-12-31' }];

const task = (stand: Stand, over: Partial<OtoTask> = {}): OtoTask => ({
  id: `T-${stand.id}`, standId: stand.id, standLabel: stand.label, aircraftType: stand.aircraftType,
  categoryCode: 'B1', categoryLabel: 'B1', defectLabel: 'ATA 32 — Шасси и тормоза', priority: 'ROUTINE',
  status: 'QUEUED', createdAt: '10:00', requiredCrew: [{ categoryCode: 'B1', count: 1 }], crew: [], arrivedCount: 0,
  maxEtaMinutes: 0, slaLimitMinutes: 15, withinSla: true, elapsedWorkSec: 0, targetWorkSec: 40, ...over
});

const plan = (tasks: OtoTask[], workers: Worker[]) => computeDispatchPlan({
  tasks, workers, standById: standMap,
  calculateEta: (w: Worker, s: Stand) => calculateWorkerToStandEta(w, s),
  findNaiveNearest: (cat: any, s: Stand, wrks: Worker[], busy?: Set<string>) => findNaiveNearestWorkerOfCategory(cat, s, wrks, busy || new Set())
});

const b1s = (n: number) => spawnAirfieldShift({ b1Count: n, b2Count: 0, catACount: 0, vehiclesCount: 0 }).filter(w => w.categoryCode === 'B1');
const at = (w: Worker, s: Stand, over: Partial<Worker> = {}): Worker => ({ ...w, x: s.x, y: s.y, vehicle: 'WALKING' as any, ...over });

describe('шаг 3: переброска в пути', () => {
  it('не меняет инженера с допуском на ближнего без допуска на тип ВС', () => {
    const [far, near] = b1s(2);
    const farW = at(far, narrow, { status: 'IN_TRANSIT', ratings: ALL_TYPES, currentTaskId: `T-${wide.id}` });
    const member = calculateWorkerToStandEta(farW, wide);
    expect(member.etaMinutes).toBeGreaterThan(4); // иначе переброска не рассматривается вовсе
    const nearW = at(near, wide, { status: 'FREE_STATIONARY', ratings: NARROW_ONLY });
    expect(canServe(nearW, 'B1', wide.aircraftType)).toBe(false);
    const t = task(wide, { status: 'DISPATCHED', crew: [member], maxEtaMinutes: member.etaMinutes });
    const out = plan([t], [farW, nearW]);
    const crew = out.dispatchedTasks[t.id]?.crew ?? t.crew;
    expect(crew.map(m => m.workerId)).toEqual([farW.id]);
  });

  it('оставшийся путь считается от того, где инженер сейчас, а не по старой ETA', () => {
    const [a, b, free] = b1s(3);
    // A почти у борта; его ETA при выезде была 12 мин, а счётчик пути обнулила прошлая переброска
    const aW = at(a, wide, { status: 'IN_TRANSIT', ratings: ALL_TYPES, currentTaskId: `T-${wide.id}`, x: wide.x + 0.3 });
    const aMember = { ...calculateWorkerToStandEta(aW, wide), etaMinutes: 12 };
    const bW = at(b, wide, { status: 'WORKING_ON_SITE', ratings: ALL_TYPES, currentTaskId: `T-${wide.id}` });
    const bMember = calculateWorkerToStandEta(bW, wide);
    // Свободный — в нескольких минутах: ближе «12 мин», но дальше настоящего положения A
    // (стоянка в стороне, но с коротким путём по дорогам: на полной карте соседняя по прямой может быть за пирсом)
    const mid = SVO_STANDS.filter(s => { const d = Math.hypot(s.x - wide.x, s.y - wide.y); return d > 8 && d < 20; })
      .map(s => ({ s, eta: calculateWorkerToStandEta(at(free, s, { status: 'FREE_STATIONARY', ratings: ALL_TYPES }), wide).etaMinutes }))
      .sort((x, y) => x.eta - y.eta)[0].s;
    const freeW = at(free, mid, { status: 'FREE_STATIONARY', ratings: ALL_TYPES });
    const freeEta = calculateWorkerToStandEta(freeW, wide).etaMinutes;
    expect(freeEta).toBeLessThan(10);
    const t = task(wide, {
      status: 'DISPATCHED', crew: [aMember, bMember], requiredCrew: [{ categoryCode: 'B1', count: 2 }],
      maxEtaMinutes: 12, elapsedTransitSec: 0, arrivedCount: 1
    });
    const out = plan([t], [aW, bW, freeW]);
    const crew = out.dispatchedTasks[t.id]?.crew ?? t.crew;
    expect(crew.map(m => m.workerId).sort()).toEqual([aW.id, bW.id].sort());
  });
});

describe('шаг 4: каскадное снятие с работ', () => {
  it('AOG: резерв за инженером, который освободится позже норматива, не блокирует каскад', () => {
    const [v] = b1s(1);
    const victim = at(v, wide, { status: 'WORKING_ON_SITE', ratings: ALL_TYPES, currentTaskId: 'LOW', x: wide.x + 1 });
    const low: OtoTask = { ...task(narrow, { id: 'LOW', status: 'WORKING', elapsedWorkSec: 0, targetWorkSec: 1800 }), crew: [calculateWorkerToStandEta(victim, narrow)] };
    const aog = task(wide, { id: 'AOG', priority: 'AOG', aircraftType: 'Boeing 777-300ER', defectLabel: 'ATA 72 — Двигатель', elapsedQueueSec: 14 * 60 });
    const out = plan([aog, low], [victim]);
    // Инженер уже у борта: система не снимает его сама, а предлагает каскад начальнику смены
    expect(out.cascadeProposals.AOG).toMatchObject({ workerId: victim.id, lowTaskId: 'LOW' });
    expect(out.dispatchedTasks.AOG?.status).toBe('QUEUED');
    expect(out.dispatchedTasks.LOW).toBeUndefined();
    // Каскад только предложен: резерв не снят до решения начальника смены
    expect(out.notifications.some(n => n.includes('зарезервирована'))).toBe(true);
  });

  it('резерв в пределах норматива остаётся: инженер доделает и успеет', () => {
    const [v] = b1s(1);
    const victim = at(v, wide, { status: 'WORKING_ON_SITE', ratings: ALL_TYPES, currentTaskId: 'LOW', x: wide.x + 1 });
    const low: OtoTask = { ...task(narrow, { id: 'LOW', status: 'WORKING', elapsedWorkSec: 0, targetWorkSec: 120 }), crew: [calculateWorkerToStandEta(victim, narrow)] };
    const aog = task(wide, { id: 'AOG', priority: 'AOG', aircraftType: 'Boeing 777-300ER', defectLabel: 'ATA 72 — Двигатель', elapsedQueueSec: 14 * 60 });
    const out = plan([aog, low], [victim]);
    expect(out.dispatchedTasks.AOG?.reservedWorkerId).toBe(victim.id);
    expect(out.dispatchedTasks.LOW).toBeUndefined();
  });

  it('на AOG не снимается инженер без допуска на тип ВС', () => {
    const [v] = b1s(1);
    // Инженер работает на узкофюзеляжном рядом с широкофюзеляжной стоянкой
    const victim = at(v, wide, { status: 'WORKING_ON_SITE', ratings: NARROW_ONLY, currentTaskId: 'LOW' });
    const low: OtoTask = { ...task(narrow, { id: 'LOW', status: 'WORKING', elapsedWorkSec: 0, targetWorkSec: 600 }), crew: [calculateWorkerToStandEta(victim, narrow)] };
    // AOG на широкофюзеляжном, до вылета минута: приоритет каскада высокий
    const aog = task(wide, { id: 'AOG', priority: 'AOG', aircraftType: 'Boeing 777-300ER', defectLabel: 'ATA 72 — Двигатель', elapsedQueueSec: 14 * 60 });
    const out = plan([aog, low], [victim]);
    expect(out.dispatchedTasks.AOG?.status).not.toBe('DISPATCHED');
    expect(out.dispatchedTasks.LOW?.status ?? 'WORKING').toBe('WORKING');
  });

  it('свободный без допуска не считается «успевает в норматив» и не отменяет каскад', () => {
    const [v, f] = b1s(2);
    const victim = at(v, wide, { status: 'WORKING_ON_SITE', ratings: ALL_TYPES, currentTaskId: 'LOW', x: wide.x + 1 });
    // Работы ещё на 30 минут: ждать, пока доделает, — значит сорвать норматив AOG
    const low: OtoTask = { ...task(narrow, { id: 'LOW', status: 'WORKING', elapsedWorkSec: 0, targetWorkSec: 1800 }), crew: [calculateWorkerToStandEta(victim, narrow)] };
    const unrated = at(f, wide, { status: 'FREE_STATIONARY', ratings: NARROW_ONLY });
    const aog = task(wide, { id: 'AOG', priority: 'AOG', aircraftType: 'Boeing 777-300ER', defectLabel: 'ATA 72 — Двигатель', elapsedQueueSec: 14 * 60 });
    const out = plan([aog, low], [victim, unrated]);
    // Шаг 2 вызов оставит в очереди (единственный свободный без допуска) — а вот каскад должен сработать:
    // инженер у борта, поэтому это предложение начальнику смены, а не автоматическое снятие
    expect(out.cascadeProposals.AOG?.workerId).toBe(victim.id);
    expect(out.dispatchedTasks.AOG?.status).toBe('QUEUED');
  });
});
