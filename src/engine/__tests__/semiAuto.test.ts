/** Полуавтомат: новый вызов ждёт, пока диспетчер одобрит бригаду или соберёт свою */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShiftEngine } from '../ShiftEngine';
import { DEFECT_TYPES, SVO_STANDS } from '../../constants/index';
import { DEFAULT_REGULATION, activateRegulation } from '../../services/regulation';
import { resetWeatherOverrides } from '../../services/dijkstra';
import type { OtoTask } from '../../types/index';

const mulberry = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const makeEngine = () => {
  let clock = 1_760_000_000_000;
  const engine = new ShiftEngine({ now: () => clock, rand: mulberry(42), simSpeed: 5, airfieldMode: 'SVO' });
  const run = (realSec: number) => { for (let t = 0; t < realSec; t += 0.5) { clock += 500; engine.advance(0.5); } };
  return { engine, run };
};

const NO_PART = DEFECT_TYPES.find(d => (d.requiredCrew?.reduce((n, r) => n + r.count, 0) ?? 1) === 1)!;
const callFor = (id: string, standIdx = 4): OtoTask => {
  const d = NO_PART;
  const stand = SVO_STANDS[standIdx];
  return {
    id, standId: stand.id, standLabel: `Стоянка ${stand.label}`, aircraftType: stand.aircraftType || 'Airbus A320',
    categoryCode: d.categoryCode, categoryLabel: `ОТО · ${d.name}`, defectLabel: d.name, priority: 'URGENT', ata: '05',
    status: 'QUEUED', crew: [], requiredCrew: d.requiredCrew, arrivedCount: 0, maxEtaMinutes: 12,
    slaLimitMinutes: 15, withinSla: true, createdAt: '', elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 40
  } as OtoTask;
};
const task = (e: ShiftEngine, id: string) => e.getState().tasks.find(t => t.id === id)!;

beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(7)); });
afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); activateRegulation(DEFAULT_REGULATION); });

describe('режим работы: автомат и полуавтомат', () => {
  it('автомат: бригада уходит сразу', () => {
    const { engine } = makeEngine();
    engine.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('T-A') });
    expect(task(engine, 'T-A').status).toBe('DISPATCHED');
  });

  it('полуавтомат: вызов ждёт, система предлагает бригаду, одобрение как есть — уходит предложенная', () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'SEMI' } });
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('T-S') });
    run(5);
    const t = task(engine, 'T-S');
    expect(t.status).toBe('QUEUED');
    expect(t.awaitingApproval).toBe(true);
    expect(t.waitingReason).toMatch(/диспетчер/);

    const opts = engine.crewOptions('T-S')!;
    expect(opts.proposal.length).toBeGreaterThan(0);
    expect(opts.workers.length).toBeGreaterThan(opts.proposal.length);
    // Сначала подходящие по квалификации, среди них — по времени прибытия
    const fit = opts.workers.filter(w => w.fits.length > 0);
    expect(fit.map(w => w.etaMinutes)).toEqual([...fit.map(w => w.etaMinutes)].sort((a, b) => a - b));

    engine.dispatch({ type: 'APPROVE_CREW', taskId: 'T-S', workerIds: opts.proposal, by: 'ivanov' });
    const done = task(engine, 'T-S');
    expect(done.status).toBe('DISPATCHED');
    expect(done.crew.map(m => m.workerId)).toEqual(opts.proposal);
    expect(done.approval).toMatchObject({ by: 'ivanov', edited: false, crewSize: opts.proposal.length });
    expect(done.awaitingApproval).toBeUndefined();
  });

  it('конструктор: диспетчер меняет и добавляет людей сверх требования', () => {
    const { engine } = makeEngine();
    engine.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'SEMI' } });
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('T-E') });
    const opts = engine.crewOptions('T-E')!;
    const own = opts.workers.filter(w => !opts.proposal.includes(w.workerId)).slice(0, 3).map(w => w.workerId);
    engine.dispatch({ type: 'APPROVE_CREW', taskId: 'T-E', workerIds: own, edited: true });
    const t = task(engine, 'T-E');
    expect(t.status).toBe('DISPATCHED');
    expect(t.crew.map(m => m.workerId).sort()).toEqual([...own].sort());
    expect(t.approval?.edited).toBe(true);
  });

  it('пустое одобрение отдаёт вызов системе; переход в автомат отпускает все ждущие', () => {
    const { engine } = makeEngine();
    engine.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'SEMI' } });
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('T-1', 4) });
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('T-2', 8) });
    engine.dispatch({ type: 'APPROVE_CREW', taskId: 'T-1', workerIds: [] });
    expect(task(engine, 'T-1').status).toBe('DISPATCHED');
    expect(task(engine, 'T-2').status).toBe('QUEUED');
    engine.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
    expect(task(engine, 'T-2').status).toBe('DISPATCHED');
  });

  // TODO(bug): повторное одобрение уже отправленного вызова не идемпотентно и смешивает состав:
  // approveCrew снимает crew[0], но declineAssignment дёргает drainQueue, который в SEMI
  // тут же снова отправляет прежнего исполнителя, а затем добавляются вновь выбранные.
  it.skip('повторное одобрение уже отправленного вызова ничего не меняет', () => {
    const { engine } = makeEngine();
    engine.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'SEMI' } });
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('T-R') });
    const opts = engine.crewOptions('T-R')!;
    engine.dispatch({ type: 'APPROVE_CREW', taskId: 'T-R', workerIds: opts.proposal });
    const crew = task(engine, 'T-R').crew.map(m => m.workerId);
    engine.dispatch({ type: 'APPROVE_CREW', taskId: 'T-R', workerIds: opts.workers.slice(-2).map(w => w.workerId) });
    expect(task(engine, 'T-R').crew.map(m => m.workerId)).toEqual(crew);
    expect(engine.crewOptions('T-R')).toBeNull();
  });
});
