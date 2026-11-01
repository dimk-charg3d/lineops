import { describe, it, expect } from 'vitest';
import { explainCandidates } from '../candidateExplain';
import type { OtoTask, Worker } from '../../types/index';

const STAND = { aircraftType: 'Boeing 777-300ER' };

const mkWorker = (id: string, over: Partial<Worker> = {}): Worker =>
  ({
    id,
    name: `Сотрудник ${id}`,
    category: 'B1',
    categoryCode: 'B1',
    status: 'FREE_STATIONARY',
    baseId: 'PTO',
    x: 0,
    y: 0,
    vehicle: 'FOOT',
    ...over
  }) as unknown as Worker;

const mkTask = (id: string, workerId: string, over: Partial<OtoTask> = {}): OtoTask =>
  ({
    id,
    standId: 'S1',
    standLabel: 'Стоянка 101',
    aircraftType: 'Airbus A320-200',
    categoryCode: 'B1',
    status: 'WORKING',
    requiredCrew: [{ categoryCode: 'B1', count: 1 }],
    crew: [{ workerId, workerName: workerId, categoryCode: 'B1' }],
    elapsedWorkSec: 30,
    targetWorkSec: 100,
    ...over
  }) as unknown as OtoTask;

const valid = [{ aircraftTypes: ['Boeing 777-300ER'], validUntil: '2027-06-30' }];
const expired = [{ aircraftTypes: ['Boeing 777-300ER'], validUntil: '2026-09-30' }];
const narrowOnly = [{ aircraftTypes: ['Airbus A320-200'], validUntil: '2027-06-30' }];

describe('explainCandidates', () => {
  it('просроченный допуск попадает в rejected с причиной об истечении отметки', () => {
    const w = mkWorker('W1', { ratings: expired });
    const r = explainCandidates({ catCode: 'B1', stand: STAND, workers: [w], tasks: [], simClockSec: 0 });
    expect(r.rejected).toHaveLength(1);
    expect(r.rejected[0].code).toBe('EXPIRED');
    expect(r.rejected[0].reason).toBe('отметка B1.1 на Boeing 777-300ER истекла 2026-09-30');
  });

  it('отсутствие допуска на тип ВС даёт NO_TYPE_RATING', () => {
    const w = mkWorker('W1', { ratings: narrowOnly });
    const r = explainCandidates({ catCode: 'B1', stand: STAND, workers: [w], tasks: [], simClockSec: 0 });
    expect(r.rejected[0].code).toBe('NO_TYPE_RATING');
    expect(r.rejected[0].reason).toContain('без допуска на Boeing 777-300ER');
  });

  it('чужая категория отклоняется с WRONG_CATEGORY', () => {
    const w = mkWorker('W1', { categoryCode: 'B2', category: 'B2' as Worker['category'] });
    const r = explainCandidates({ catCode: 'B1', stand: STAND, workers: [w], tasks: [], simClockSec: 0 });
    expect(r.rejected[0].code).toBe('WRONG_CATEGORY');
    expect(r.busyQualified).toHaveLength(0);
  });

  it('занятый с допуском попадает в busyQualified с оценкой освобождения для WORKING', () => {
    const w = mkWorker('W1', { ratings: valid, status: 'WORKING_ON_SITE' });
    const t = mkTask('T1', 'W1');
    const r = explainCandidates({ catCode: 'B1', stand: STAND, workers: [w], tasks: [t], simClockSec: 500 });
    expect(r.rejected).toHaveLength(0);
    expect(r.busyQualified).toHaveLength(1);
    expect(r.busyQualified[0].busyUntilSimSec).toBe(500 + 70);
    expect(r.busyQualified[0].standLabel).toBe('Стоянка 101');
  });

  it('для DISPATCHED время освобождения не выдумывается', () => {
    const w = mkWorker('W1', { ratings: valid, status: 'IN_TRANSIT' });
    const t = mkTask('T1', 'W1', { status: 'DISPATCHED' });
    const r = explainCandidates({ catCode: 'B1', stand: STAND, workers: [w], tasks: [t], simClockSec: 0 });
    expect(r.busyQualified[0].busyUntilSimSec).toBeUndefined();
  });

  it('недопущенный занятый не попадает в busyQualified', () => {
    const w = mkWorker('W1', { ratings: expired, status: 'WORKING_ON_SITE' });
    const t = mkTask('T1', 'W1');
    const r = explainCandidates({ catCode: 'B1', stand: STAND, workers: [w], tasks: [t], simClockSec: 0 });
    expect(r.busyQualified).toHaveLength(0);
    expect(r.rejected).toHaveLength(1);
  });

  it('временно недоступный свободный попадает в offDuty, свободный допущенный нигде', () => {
    const away = mkWorker('W1', { ratings: valid, unavailableUntilSimSec: 900 });
    const ready = mkWorker('W2', { ratings: valid });
    const r = explainCandidates({ catCode: 'B1', stand: STAND, workers: [away, ready], tasks: [], simClockSec: 100 });
    expect(r.offDuty.map(o => o.workerId)).toEqual(['W1']);
    expect(r.rejected).toHaveLength(0);
    expect(r.busyQualified).toHaveLength(0);
  });
});
