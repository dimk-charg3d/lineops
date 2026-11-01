import { describe, it, expect, afterEach } from 'vitest';
import { ShiftEngine } from '../ShiftEngine';
import { buildCallTask } from '../../services/callFactory';
import { SVO_STANDS } from '../../constants';
import { filterFaults } from '../../constants/faultCatalog';
import { calculateWorkerToStandEta, resetWeatherOverrides } from '../../services/dijkstra';
import { aircraftGroupOf, evaluateWorker, normalizeAircraftType, siblingAircraftType } from '../../core/qualification';
import { explainCandidates } from '../../services/candidateExplain';
import type { Worker } from '../../types';

const engine = () => new ShiftEngine({ now: () => 0, rand: () => 0.5 });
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
  });

  it('тип с номером рейса из сценария не теряет допуски', () => {
    expect(normalizeAircraftType('Airbus A320-200 (Рейс SU-1234)')).toBe('Airbus A320-200');
  });

  it('другой борт того же класса: широкий остаётся широким', () => {
    for (let i = 0; i < 20; i++) expect(aircraftGroupOf(siblingAircraftType('Boeing 777-300ER', () => i / 20))).toBe('WIDE');
  });
});
