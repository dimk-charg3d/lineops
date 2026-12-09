import { describe, it, expect, afterEach } from 'vitest';
import { ShiftEngine } from '../ShiftEngine';
import { buildCallTask } from '../../services/callFactory';
import { SVO_STANDS } from '../../constants';
import { filterFaults } from '../../constants/faultCatalog';
import { calculateWorkerToStandEta, resetWeatherOverrides } from '../../services/dijkstra';
import { aircraftGroupOf, evaluateWorker, normalizeAircraftType, siblingAircraftType } from '../../core/qualification';
import { explainCandidates } from '../../services/candidateExplain';
import type { Worker } from '../../types';

const engine = () => {
  const e = new ShiftEngine({ now: () => 0, rand: () => 0.5, airfieldMode: 'SVO' });
  e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
  return e;
};
const stand = SVO_STANDS[5];
const faultId = filterFaults('')[0].id;
const call = (id: string) => buildCallTask({ id, stand, faultId });

describe('сотрудник: смена, допуски, своя скорость', () => {
  afterEach(() => resetWeatherOverrides());

  it('снятый со смены не получает вызов, а вернувшийся получает', () => {
    const e = engine();
    const task = call('T-A')!;
    const all = e.getState().workers;
    for (const w of all) e.dispatch({ type: 'UPDATE_WORKER', workerId: w.id, updates: { offShift: true } });
    e.dispatch({ type: 'CREATE_CALL', task });
    expect(e.getState().tasks.find(t => t.id === 'T-A')!.status).toBe('QUEUED');
    for (const w of all) e.dispatch({ type: 'UPDATE_WORKER', workerId: w.id, updates: { offShift: false } });
    e.advance(1);
    expect(e.getState().tasks.find(t => t.id === 'T-A')!.crew.length).toBeGreaterThan(0);
  });

  it('на вызове со смены не снять', () => {
    const e = engine();
    const task = call('T-B')!;
    e.dispatch({ type: 'CREATE_CALL', task });
    const id = e.getState().tasks.find(t => t.id === 'T-B')!.crew[0].workerId;
    e.dispatch({ type: 'UPDATE_WORKER', workerId: id, updates: { offShift: true } });
    expect(e.getState().workers.find(w => w.id === id)!.offShift).toBeFalsy();
  });

  it('своя скорость меняет время пешком пропорционально', () => {
    const w = { id: 'w', name: 'w', category: 'ENGINES_AIRFRAME', categoryCode: 'B1', status: 'FREE_STATIONARY', x: stand.x + 3, y: stand.y + 3, baseId: 'PTO_1', vehicle: 'WALK', isPatrolPreference: false, dispatchedCount: 0 } as unknown as Worker;
    const base = calculateWorkerToStandEta(w, stand);
    const fast = calculateWorkerToStandEta({ ...w, walkKmH: 8 }, stand);
    const slow = calculateWorkerToStandEta({ ...w, walkKmH: 2 }, stand);
    expect(fast.etaMinutes).toBeLessThanOrEqual(base.etaMinutes);
    expect(slow.etaMinutes).toBeGreaterThan(base.etaMinutes);
  });

  it('правка допуска действует сразу: снятый допуск и истёкшая отметка', () => {
    const e = engine();
    const w = e.getState().workers[0];
    e.dispatch({ type: 'UPDATE_WORKER', workerId: w.id, updates: { ratings: [{ aircraftTypes: ['Superjet 100'], validUntil: '2030-01-01' }] } });
    const now = e.getState().workers[0];
    expect(evaluateWorker(now, { cat: now.categoryCode, aircraftType: 'Superjet 100' }).ok).toBe(true);
    expect(evaluateWorker(now, { cat: now.categoryCode, aircraftType: 'Boeing 777-300ER' })).toMatchObject({ code: 'NO_TYPE_RATING' });
    e.dispatch({ type: 'UPDATE_WORKER', workerId: w.id, updates: { ratings: [{ aircraftTypes: ['Superjet 100'], validUntil: '2020-01-01' }] } });
    expect(evaluateWorker(e.getState().workers[0], { cat: now.categoryCode, aircraftType: 'Superjet 100' })).toMatchObject({ code: 'EXPIRED' });
  });

  it('объяснение отбора показывает снятого со смены', () => {
    const e = engine();
    const w = e.getState().workers[0];
    e.dispatch({ type: 'UPDATE_WORKER', workerId: w.id, updates: { offShift: true, ratings: [] } });
    const s = e.getState();
    const res = explainCandidates({ catCode: w.categoryCode, stand: { aircraftType: 'Superjet 100' }, workers: s.workers, tasks: s.tasks, simClockSec: s.simClockSec });
    expect(res.offDuty.find(o => o.workerId === w.id)?.offShift).toBe(true);
  });
});

describe('борт не закреплён за стоянкой', () => {
  const narrowStand = SVO_STANDS.find(s => !/777|A330|A350|767/.test(s.aircraftType))!;

  it('допуски проверяются по борту из вызова, а не по типу стоянки', () => {
    const e = engine();
    for (const w of e.getState().workers) {
      e.dispatch({ type: 'UPDATE_WORKER', workerId: w.id, updates: { ratings: [{ aircraftTypes: [narrowStand.aircraftType], validUntil: '2030-01-01' }] } });
    }
    const wide = buildCallTask({ id: 'T-W', stand: narrowStand, aircraftType: 'Boeing 777-300ER', tailNumber: 'RA-73001', faultId })!;
    e.dispatch({ type: 'CREATE_CALL', task: wide });
    const t = e.getState().tasks.find(x => x.id === 'T-W')!;
    expect(t.tailNumber).toBe('RA-73001');
    expect(t.status).toBe('QUEUED');                  // на 777 допуска ни у кого нет
    e.dispatch({ type: 'CANCEL_CALL', taskId: 'T-W' });
    const same = buildCallTask({ id: 'T-N', stand: narrowStand, faultId })!;
    e.dispatch({ type: 'CREATE_CALL', task: same });
    expect(e.getState().tasks.find(x => x.id === 'T-N')!.crew.length).toBeGreaterThan(0);
  }, 30_000);

  it('тип с номером рейса из сценария не теряет допуски', () => {
    expect(normalizeAircraftType('Airbus A320-200 (Рейс SU-1234)')).toBe('Airbus A320-200');
  });

  it('другой борт того же класса: широкий остаётся широким', () => {
    for (let i = 0; i < 20; i++) expect(aircraftGroupOf(siblingAircraftType('Boeing 777-300ER', () => i / 20))).toBe('WIDE');
  });
});

describe('выбор кандидата и прогноз', () => {
  const singleFault = filterFaults('').find(f => {
    const t = buildCallTask({ id: 'X', stand, faultId: f.id })!;
    return (t.requiredCrew?.reduce((n, r) => n + r.count, 0) ?? 1) === 1 && !t.requiredVehicle;
  })!;
  const single = (id: string, over: object = {}) => ({ ...buildCallTask({ id, stand, faultId: singleFault.id })!, ...over });

  it('предпросмотр даёт всех свободных по времени, предложенный — первый или равный ему', () => {
    const e = engine();
    const p = e.previewDispatch(single('D'));
    expect(p.candidates!.length).toBeGreaterThan(1);
    const etas = p.candidates!.map(c => c.etaMinutes);
    expect([...etas].sort((a, b) => a - b)).toEqual(etas);
    expect(p.crew[0].etaMinutes).toBeLessThanOrEqual(etas[0] + 0.05);
  });

  it('выбранный вручную едет, причина остаётся в вызове', () => {
    const e = engine();
    const p = e.previewDispatch(single('D'));
    const other = p.candidates!.at(-1)!;
    e.dispatch({ type: 'CREATE_CALL', task: single('T-P', { pinnedWorkerId: other.workerId, overrideReason: 'знает этот борт' }) });
    const t = e.getState().tasks.find(x => x.id === 'T-P')!;
    expect(t.crew.map(c => c.workerId)).toEqual([other.workerId]);
    expect(t.overrideReason).toBe('знает этот борт');
    expect(t.pinnedWorkerId).toBeUndefined();
    e.advance(0.5);
    expect(e.getState().notifications.some(n => n.taskId === 'T-P' && n.workerId === other.workerId)).toBe(true);
  });

  it('выбранный оказался не на смене — вызов разбирает система', () => {
    const e = engine();
    const other = e.previewDispatch(single('D')).candidates!.at(-1)!;
    e.dispatch({ type: 'UPDATE_WORKER', workerId: other.workerId, updates: { offShift: true } });
    e.dispatch({ type: 'CREATE_CALL', task: single('T-Q', { pinnedWorkerId: other.workerId, overrideReason: 'причина' }) });
    expect(e.getState().tasks.find(x => x.id === 'T-Q')!.crew.map(c => c.workerId)).not.toContain(other.workerId);
  });

  it('вызов в очереди показывает прогноз: кто и когда освободится и будет у борта', () => {
    let clock = 0;
    const e = new ShiftEngine({ now: () => clock, rand: () => 0.5, simSpeed: 5, airfieldMode: 'SVO' });
    e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
    e.dispatch({ type: 'CREATE_CALL', task: single('T-1') });
    const busyId = e.getState().tasks.find(t => t.id === 'T-1')!.crew[0].workerId;
    for (const w of e.getState().workers) if (w.id !== busyId) e.dispatch({ type: 'UPDATE_WORKER', workerId: w.id, updates: { offShift: true } });
    for (let i = 0; i < 40000 && e.getState().tasks.find(t => t.id === 'T-1')!.status !== 'WORKING'; i++) { clock += 100; e.advance(0.1); }
    expect(e.getState().tasks.find(t => t.id === 'T-1')!.status).toBe('WORKING');
    e.dispatch({ type: 'CREATE_CALL', task: { ...single('T-2'), standId: SVO_STANDS[9].id, standLabel: `Стоянка ${SVO_STANDS[9].label}` } });
    const t2 = e.getState().tasks.find(t => t.id === 'T-2')!;
    expect(t2.status).toBe('QUEUED');
    expect(t2.waitingReason ?? '').toMatch(/у борта через ~\d+ мин|завершает ТО/);
  });
});
