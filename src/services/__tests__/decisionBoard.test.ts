/**
 * Таблица решений начальника смены: порядок по риску, запасной вариант, пометки
 * «ремонт начат» и «почти закончил», вызов, ждущий деталь без бригады. И та же таблица из ядра.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { buildDecisionBoard, type DecisionBoardInput } from '../decisionBoard';
import { ShiftEngine } from '../../engine/ShiftEngine';
import { DEFAULT_REGULATION, activateRegulation } from '../regulation';
import type { OtoTask, Worker } from '../../types/index';

const worker = (id: string, over: Partial<Worker> = {}): Worker => ({
  id, name: id, categoryCode: 'B1', x: 0, y: 0, status: 'FREE_STATIONARY', baseId: 'BASE', ...over
} as Worker);

const call = (id: string, over: Partial<OtoTask> = {}): OtoTask => ({
  id, standId: `S-${id}`, standLabel: `Стоянка ${id}`, aircraftType: 'Airbus A320', categoryCode: 'B1', categoryLabel: 'ОТО', defectLabel: 'Шасси',
  priority: 'URGENT', status: 'QUEUED', crew: [], requiredCrew: [{ categoryCode: 'B1', count: 1 }], arrivedCount: 0, maxEtaMinutes: 10,
  slaLimitMinutes: 15, withinSla: true, createdAt: '', createdAtSimSec: 0, elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 600, ...over
} as OtoTask);

const crewOf = (w: Worker, eta = 5) => [{ workerId: w.id, workerName: w.name, categoryCode: w.categoryCode, etaMinutes: eta } as OtoTask['crew'][number]];

const input = (tasks: OtoTask[], workers: Worker[], over: Partial<DecisionBoardInput> = {}): DecisionBoardInput => ({
  tasks, workers, simClockSec: 600, slaWarnMin: 3, inspectPct: 20, almostDone: 0.6,
  freeCandidates: () => [], etaFrom: () => 4, canServe: () => true, ...over
});

afterEach(() => activateRegulation(DEFAULT_REGULATION));

describe('таблица решений: расчёт', () => {
  it('сверху не успевающие, затем впритык; AOG раньше срочного при равном риске', () => {
    const board = buildDecisionBoard(input([
      call('OK', { createdAtSimSec: 540 }),
      call('LATE', { createdAtSimSec: -400 }),
      call('AOG', { priority: 'AOG', createdAtSimSec: 540 })
    ], []));
    expect(board.rows.map(r => r.taskId)).toEqual(['LATE', 'AOG', 'OK']);
    expect(board.rows[0]).toMatchObject({ risk: 'LATE', rank: 1 });
    expect(board.rows[1].risk).toBe('TIGHT');
    expect(board.late).toBe(1);
  });

  it('в пути: опоздание считается от остатка пути, запасной — свободный, который успевает', () => {
    const w = worker('W1', { status: 'IN_TRANSIT' });
    const t = call('T', { status: 'DISPATCHED', crew: crewOf(w, 12), maxEtaMinutes: 12, createdAtSimSec: 300 });
    const board = buildDecisionBoard(input([t], [w], {
      freeCandidates: () => [{ workerId: 'F1', workerName: 'F1', categoryCode: 'B1', etaMinutes: 6, vehicleLabel: '' }]
    }));
    const row = board.rows[0];
    expect(row.risk).toBe('LATE');
    expect(row.lateMin).toBeGreaterThan(0);
    expect(row.backup).toMatchObject({ workerId: 'F1', kind: 'FREE' });
    expect(row.why).toMatch(/F1 был бы у борта раньше/);
  });

  it('свободные не успевают — занятые с этапом работ: начатый ремонт только решением, почти законченный не снимают', () => {
    const a = worker('A', { status: 'WORKING_ON_SITE', currentTaskId: 'LA' });
    const b = worker('B', { status: 'WORKING_ON_SITE', currentTaskId: 'LB' });
    const c = worker('C', { status: 'WORKING_ON_SITE', currentTaskId: 'LC' });
    const onSite = (id: string, w: Worker, elapsed: number) => call(id, { status: 'WORKING', priority: 'ROUTINE', crew: crewOf(w), arrivedCount: 1, elapsedWorkSec: elapsed });
    const board = buildDecisionBoard(input([
      call('HIGH', { priority: 'AOG', createdAtSimSec: 300 }),
      onSite('LA', a, 60), onSite('LB', b, 300), onSite('LC', c, 500)
    ], [a, b, c]));
    const row = board.rows.find(r => r.taskId === 'HIGH')!;
    const note = (id: string) => row.options.find(o => o.workerId === id)!;
    expect(note('A')).toMatchObject({ kind: 'BUSY', usable: true });
    expect(note('A').note).toMatch(/осмотр.*можно снять/);
    expect(note('B').note).toMatch(/ремонт начат.*только решением начальника/);
    expect(note('C')).toMatchObject({ usable: false });
    expect(note('C').note).toMatch(/почти закончил/);
    // Запасной — тот, кого можно снять без решения начальника
    expect(row.backup?.workerId).toBe('A');
  });

  it('ждёт деталь без бригады — пауза, без срока и вариантов; у борта — норматив выполнен', () => {
    const w = worker('W');
    const board = buildDecisionBoard(input([
      call('HOLD', { partHold: true, createdAtSimSec: -2000, waitingReason: 'Ждёт деталь' }),
      call('SITE', { status: 'WORKING', crew: crewOf(w), arrivedCount: 1 })
    ], [w], { freeCandidates: () => [{ workerId: 'F', workerName: 'F', categoryCode: 'B1', etaMinutes: 3, vehicleLabel: '' }] }));
    const hold = board.rows.find(r => r.taskId === 'HOLD')!;
    expect(hold).toMatchObject({ risk: 'PAUSED', slaLeftMin: null, backup: null, stage: 'ждёт деталь, бригада отпущена' });
    expect(board.rows.find(r => r.taskId === 'SITE')!.risk).toBe('ON_SITE');
    expect(board.rows.map(r => r.taskId)).toEqual(['SITE', 'HOLD']);
  });
});

describe('таблица решений в ядре', () => {
  it('в состоянии смены: открытые вызовы с вариантами от ядра назначения', () => {
    let clock = 1_760_000_000_000;
    const engine = new ShiftEngine({ now: () => clock, simSpeed: 5 });
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'aogWave' });
    for (let i = 0; i < 80; i++) { clock += 500; engine.advance(0.5); }
    const board = engine.getState().decisionBoard!;
    expect(board.rows.length).toBeGreaterThanOrEqual(5);
    expect(board.rows.filter(r => r.priority === 'AOG').length).toBeGreaterThanOrEqual(2);
    expect(board.rows.map(r => r.rank)).toEqual(board.rows.map((_, i) => i + 1));
    // Кто не у борта и не на паузе — с разбором: назначенные или варианты
    for (const r of board.rows.filter(x => x.risk !== 'ON_SITE' && x.risk !== 'PAUSED')) expect(r.options.length + (r.backup ? 0 : 1)).toBeGreaterThan(0);
  });
});
