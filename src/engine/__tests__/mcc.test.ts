/** Осмотр и решение MCC: устранить на месте, отложить по MEL, AOG, дефект не подтвердился */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShiftEngine } from '../ShiftEngine';
import { DEFECT_TYPES, SVO_STANDS } from '../../constants/index';
import { PART_BY_DEFECT, SVO_PARTS_STORES, partForTask } from '../../services/partsLogistics';
import { MCC_FINDING_SEC, mccDecisionError, proposeMccDecision } from '../../services/mcc';
import { DEFAULT_REGULATION, activateRegulation } from '../../services/regulation';
import { resetWeatherOverrides } from '../../services/dijkstra';
import type { MccFinding, MelCategory, OtoTask } from '../../types/index';

const mulberry = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const DAY = 86_400_000;
const START = 1_760_000_000_000;

const makeEngine = () => {
  let clock = START;
  const engine = new ShiftEngine({ now: () => clock, rand: mulberry(42), simSpeed: 5, airfieldMode: 'SVO' });
  engine.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
  const run = (realSec: number) => { for (let t = 0; t < realSec; t += 0.5) { clock += 500; engine.advance(0.5); } };
  return { engine, run, now: () => clock };
};

/** Неисправность с деталью ЗИП и без */
const WITH_PART = 'ATA34';
const NO_PART = DEFECT_TYPES.find(d => !partForTask({ defectLabel: d.name, categoryLabel: '' }))!.id;

const callFor = (id: string, defectId: string, over: Partial<OtoTask> = {}, standIdx = 4): OtoTask => {
  const d = DEFECT_TYPES.find(x => x.id === defectId)!;
  const stand = SVO_STANDS[standIdx];
  return {
    id, standId: stand.id, standLabel: `Стоянка ${stand.label}`, aircraftType: stand.aircraftType || 'Airbus A320',
    categoryCode: d.categoryCode, categoryLabel: `ОТО · ${d.name}`, defectLabel: d.name, priority: 'URGENT', ata: '34',
    status: 'QUEUED', crew: [], requiredCrew: d.requiredCrew, arrivedCount: 0, maxEtaMinutes: 12,
    slaLimitMinutes: 15, withinSla: true, createdAt: '', elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 40, ...over
  } as OtoTask;
};
const task = (e: ShiftEngine, id: string) => e.getState().tasks.find(t => t.id === id) ?? e.getState().allHistoricalTasks.find(t => t.id === id)!;
/** Нужной детали нет ни на одном складе: только заказ, ориентир — регламентные 60 минут */
const noStock = (e: ShiftEngine) => e.dispatch({ type: 'SET_PARTS_STOCK', items: SVO_PARTS_STORES.map(s => ({ storeId: s.id, partName: PART_BY_DEFECT.ATA34, qty: 0 })) });
const runUntil = (run: (s: number) => void, ok: () => boolean, maxRealSec = 1500) => {
  for (let t = 0; t < maxRealSec && !ok(); t += 1) run(1);
  return ok();
};

beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(7)); });
// Регламент смены становится действующим для модуля: тест с выключенным MCC не должен влиять на следующие
afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); activateRegulation(DEFAULT_REGULATION); });

describe('правила MCC (чистые функции)', () => {
  const t = (over: Partial<OtoTask> = {}) => ({ priority: 'URGENT', mel: 'C' as MelCategory, partPlan: undefined, ...over }) as OtoTask;
  it('отложить предлагается, только когда деталь нескоро и пункт MEL допускает отсрочку', () => {
    expect(proposeMccDecision(t(), 'CONFIRMED', 60, 30).decision).toBe('DEFER');
    expect(proposeMccDecision(t(), 'CONFIRMED', 10, 30).decision).toBe('RECTIFY');
    expect(proposeMccDecision(t({ mel: undefined }), 'CONFIRMED', 60, 30).decision).toBe('RECTIFY');
    // AOG по определению не откладывается
    expect(proposeMccDecision(t({ priority: 'AOG' }), 'CONFIRMED', 600, 30).decision).toBe('RECTIFY');
    expect(proposeMccDecision(t(), 'AOG', 0, 30).decision).toBe('AOG');
    expect(proposeMccDecision(t(), 'NOT_CONFIRMED', 600, 30).decision).toBe('NO_FAULT');
    expect(proposeMccDecision(t(), 'CONFIRMED', 60, 30).reason).toMatch(/MEL кат\. C/);
  });

  it('решение до конца осмотра и отсрочка без MEL отклоняются; для категории A нужен срок', () => {
    const base = { status: 'WORKING', priority: 'URGENT', mel: 'C', mcc: { phase: 'PENDING', inspectSec: 8, waitSec: 0 } } as unknown as OtoTask;
    expect(mccDecisionError(base, { decision: 'DEFER' })).toBeNull();
    expect(mccDecisionError({ ...base, mcc: { ...base.mcc!, phase: 'INSPECTING' } }, { decision: 'DEFER' })).toBe('mcc_not_ready');
    expect(mccDecisionError({ ...base, mel: undefined }, { decision: 'DEFER' })).toBe('not_deferrable');
    expect(mccDecisionError({ ...base, priority: 'AOG' }, { decision: 'DEFER' })).toBe('not_deferrable');
    expect(mccDecisionError({ ...base, mel: 'A' }, { decision: 'DEFER' })).toBe('mel_due_required');
    expect(mccDecisionError({ ...base, mel: 'A' }, { decision: 'DEFER', dueDays: 2 })).toBeNull();
    const done = { ...base, mcc: { ...base.mcc!, phase: 'DECIDED', decision: 'NO_FAULT' } } as OtoTask;
    expect(mccDecisionError(done, { decision: 'RECTIFY' })).toBe('mcc_decided');
  });

  it('решение MCC включено по умолчанию', () => {
    expect(DEFAULT_REGULATION.mcc).toBe(true);
  });
});

describe('осмотр и решение MCC в ядре смены', () => {
  it('без детали: осмотр, инженер сам решает устранить, вызов закрыт как обычно', () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('M1', NO_PART) });
    expect(runUntil(run, () => task(engine, 'M1').status === 'WORKING')).toBe(true);
    expect(task(engine, 'M1').mcc?.phase).toBe('INSPECTING');
    expect(runUntil(run, () => task(engine, 'M1').status === 'COMPLETED')).toBe(true);
    const t = task(engine, 'M1');
    expect(t.closure).toBeUndefined();
    expect(t.mcc).toMatchObject({ phase: 'DECIDED', finding: 'CONFIRMED', findingBy: 'auto', decision: 'RECTIFY', decidedBy: 'engineer' });
    expect(engine.getState().deferredDefects).toHaveLength(0);
  });

  it('деталь на заказе, MEL кат. C: предложение отложить, решение начальника — дефект отложен, бригада свободна, деталь не списана', () => {
    const { engine, run, now } = makeEngine();
    noStock(engine);
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('M2', WITH_PART, { mel: 'C', tailNumber: 'RA-73001' }) });
    expect(task(engine, 'M2').partPlan?.mode).toBe('ORDER');
    expect(runUntil(run, () => task(engine, 'M2').mcc?.phase === 'PENDING')).toBe(true);
    let t = task(engine, 'M2');
    expect(t.status).toBe('WORKING');
    expect(t.mcc!.proposal).toMatchObject({ decision: 'DEFER' });
    expect(t.mcc!.proposal!.reason).toMatch(/заказ/);
    // Ждём решения: работы стоят на осмотре
    run(10);
    expect(task(engine, 'M2').elapsedWorkSec).toBeLessThanOrEqual(t.mcc!.inspectSec);
    const crew = t.crew.map(m => m.workerId);

    engine.dispatch({ type: 'MCC_DECISION', taskId: 'M2', decision: 'DEFER', by: 'chief', melRef: '34-11-01', procedures: { m: true, o: true }, placard: true, comment: 'Деталь на заказе' });
    run(1);
    t = task(engine, 'M2');
    expect(t.status).toBe('COMPLETED');
    expect(t.closure).toBe('DEFERRED');
    expect(t.mcc).toMatchObject({ decision: 'DEFER', decidedBy: 'chief', melRef: '34-11-01', placard: true });
    const dd = engine.getState().deferredDefects;
    expect(dd).toHaveLength(1);
    expect(dd[0]).toMatchObject({ id: 'DD-0001', taskId: 'M2', tailNumber: 'RA-73001', mel: 'C', melRef: '34-11-01', decidedBy: 'chief', procedures: { m: true, o: true } });
    expect(Math.round((dd[0].dueAtMs - now()) / DAY)).toBe(10);
    // Бригада свободна, на этот вызов никто не занят
    const st = engine.getState();
    for (const id of crew) expect(st.workers.find(w => w.id === id)!.currentTaskId).toBeUndefined();
    expect(st.partsStock?.reserved['M2']).toBeUndefined();
    expect(Object.values(st.partsStock?.issued ?? {}).some(s => (s[PART_BY_DEFECT.ATA34] ?? 0) > 0)).toBe(false);
  });

  it('нет решения MCC — дефект устраняют (система сама не откладывает), ждут деталь и закрывают', () => {
    const { engine, run } = makeEngine();
    noStock(engine);
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('M3', WITH_PART, { mel: 'C' }) });
    expect(runUntil(run, () => task(engine, 'M3').mcc?.phase === 'PENDING')).toBe(true);
    run(DEFAULT_REGULATION.mccDecisionSec + 2);
    const t = task(engine, 'M3');
    expect(t.mcc).toMatchObject({ phase: 'DECIDED', decision: 'RECTIFY', decidedBy: 'timeout' });
    expect(t.closure).toBeUndefined();
    expect(engine.getState().deferredDefects).toHaveLength(0);
    // Устранение — с деталью: заказ приходит по сроку поставки, а бригада до тех пор свободна
    expect(t.status).toBe('QUEUED');
    expect(t.partHold).toBe(true);
    expect(runUntil(run, () => task(engine, 'M3').status === 'COMPLETED', 3000)).toBe(true);
    expect(task(engine, 'M3').closure).toBeUndefined();
  });

  it('деталь нескоро: после осмотра бригада отпущена, вызов ждёт деталь вне подбора и назначается снова к её приходу', () => {
    const { engine, run } = makeEngine();
    noStock(engine);
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('H1', WITH_PART) });
    expect(runUntil(run, () => task(engine, 'H1').mcc?.phase === 'DECIDED')).toBe(true);
    const first = task(engine, 'H1');
    const crew = first.crew.map(m => m.workerId);
    run(1);
    let t = task(engine, 'H1');
    expect(t).toMatchObject({ status: 'QUEUED', partHold: true, crew: [] });
    expect(t.waitingReason).toMatch(/Бригада отпущена/);
    const st = engine.getState();
    for (const id of crew) expect(st.workers.find(w => w.id === id)!.currentTaskId).toBeUndefined();
    expect(st.notifications.filter(n => n.taskId === 'H1' && (n.status === 'SENT' || n.status === 'ACCEPTED'))).toHaveLength(0);
    // Пока ждёт деталь — вне подбора, норматив не идёт
    const queued = t.elapsedQueueSec;
    run(60);
    t = task(engine, 'H1');
    expect(t).toMatchObject({ status: 'QUEUED', partHold: true, crew: [], elapsedQueueSec: queued });
    expect(t.escalation).toBeUndefined();
    // К приходу детали вызов снова в подборе; осмотр не повторяют, решение MCC остаётся
    expect(runUntil(run, () => task(engine, 'H1').status === 'DISPATCHED', 3000)).toBe(true);
    t = task(engine, 'H1');
    expect(t.partHold).toBeUndefined();
    expect(t.reportedAtSimSec).toBe(first.createdAtSimSec);
    expect(t.mcc).toMatchObject({ phase: 'DECIDED', decision: 'RECTIFY' });
    expect(runUntil(run, () => task(engine, 'H1').status === 'COMPLETED', 3000)).toBe(true);
    expect(task(engine, 'H1').closure).toBeUndefined();
  });

  it('без MEL отложить нельзя: деталь нескоро, но устраняют, решение «отложить» не принимается', () => {
    const { engine, run } = makeEngine();
    noStock(engine);
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('M4', WITH_PART) });
    expect(runUntil(run, () => task(engine, 'M4').mcc?.phase === 'DECIDED')).toBe(true);
    expect(task(engine, 'M4').mcc).toMatchObject({ decision: 'RECTIFY', decidedBy: 'engineer' });
    engine.dispatch({ type: 'MCC_DECISION', taskId: 'M4', decision: 'DEFER', by: 'chief' });
    run(1);
    expect(task(engine, 'M4').closure).toBeUndefined();
    // Устраняют, но деталь нескоро: бригаду отпустили до её прихода
    expect(task(engine, 'M4')).toMatchObject({ status: 'QUEUED', partHold: true });
  });

  it('устраняют, а деталь задерживается: начальник может отложить и после решения «устранить»', () => {
    const { engine, run } = makeEngine();
    noStock(engine);
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('M5', WITH_PART, { mel: 'B' }) });
    expect(runUntil(run, () => task(engine, 'M5').mcc?.phase === 'PENDING')).toBe(true);
    engine.dispatch({ type: 'MCC_DECISION', taskId: 'M5', decision: 'RECTIFY', by: 'chief' });
    run(1);
    expect(task(engine, 'M5').mcc).toMatchObject({ phase: 'DECIDED', decision: 'RECTIFY' });
    engine.dispatch({ type: 'MCC_DECISION', taskId: 'M5', decision: 'DEFER', by: 'chief' });
    run(1);
    expect(task(engine, 'M5').closure).toBe('DEFERRED');
    expect(engine.getState().deferredDefects[0].mel).toBe('B');
  });

  it.each<[MccFinding, string]>([['NOT_CONFIRMED', 'дефект не подтвердился'], ['AOG', 'AOG от инженера']])('осмотр: %s — %s', finding => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('M6', WITH_PART, { mel: 'C', scriptedFinding: finding }) });
    expect(runUntil(run, () => task(engine, 'M6').mcc?.phase === 'DECIDED' || task(engine, 'M6').status === 'COMPLETED')).toBe(true);
    if (finding === 'NOT_CONFIRMED') {
      run(1);
      const t = task(engine, 'M6');
      expect(t.status).toBe('COMPLETED');
      expect(t.closure).toBe('NO_FAULT');
      expect(Object.values(engine.getState().partsStock?.issued ?? {}).some(s => (s[PART_BY_DEFECT.ATA34] ?? 0) > 0)).toBe(false);
    } else {
      const t = task(engine, 'M6');
      expect(t.priority).toBe('AOG');
      expect(t.priorityLog?.at(-1)).toMatchObject({ to: 'AOG', by: 'ENGINEER' });
      expect(t.mcc).toMatchObject({ decision: 'AOG', decidedBy: 'engineer' });
    }
  });

  it('инженер с телефоном сам сообщает находку; не ответил — дефект считается подтверждённым', () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('M7', NO_PART) });
    expect(runUntil(run, () => task(engine, 'M7').status === 'WORKING')).toBe(true);
    const crew = task(engine, 'M7').crew.map(m => m.workerId);
    engine.dispatch({ type: 'SET_MANUAL_ACK', workerIds: crew });
    expect(runUntil(run, () => task(engine, 'M7').mcc?.phase === 'FINDING')).toBe(true);
    run(5);
    expect(task(engine, 'M7').mcc?.phase).toBe('FINDING');
    engine.dispatch({ type: 'MCC_FINDING', taskId: 'M7', finding: 'NOT_CONFIRMED', workerId: crew[0], note: 'Ложное срабатывание' });
    run(1);
    expect(task(engine, 'M7')).toMatchObject({ status: 'COMPLETED', closure: 'NO_FAULT' });
    expect(task(engine, 'M7').mcc).toMatchObject({ findingBy: crew[0], findingNote: 'Ложное срабатывание' });

    // Второй вызов: телефон молчит — по таймауту «подтверждён», дальше устранение
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('M8', NO_PART, {}, 9) });
    expect(runUntil(run, () => task(engine, 'M8').mcc?.phase === 'FINDING' || task(engine, 'M8').mcc?.phase === 'DECIDED', 3000)).toBe(true);
    if (task(engine, 'M8').mcc?.phase === 'FINDING') {
      run(MCC_FINDING_SEC + 2);
      expect(task(engine, 'M8').mcc).toMatchObject({ finding: 'CONFIRMED', findingBy: 'timeout' });
    }
  });

  it('MCC выключен в регламенте: работы ждут деталь, как без осмотра', () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'SET_REGULATION', regulation: { mcc: false } });
    noStock(engine);
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('M9', WITH_PART, { mel: 'C' }) });
    for (let i = 0; i < 300; i++) {
      run(1);
      const t = task(engine, 'M9');
      if (t.partPlan?.delivered) break;
      expect(t.status).not.toBe('WORKING');
      expect(t.mcc).toBeUndefined();
    }
  });

  it('снимок смены хранит осмотр, решение и отложенные дефекты', () => {
    const { engine, run } = makeEngine();
    noStock(engine);
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('S1', WITH_PART, { mel: 'D' }) });
    expect(runUntil(run, () => task(engine, 'S1').mcc?.phase === 'PENDING')).toBe(true);
    engine.dispatch({ type: 'MCC_DECISION', taskId: 'S1', decision: 'DEFER', by: 'chief' });
    run(1);
    engine.dispatch({ type: 'CREATE_CALL', task: callFor('S2', WITH_PART, { mel: 'C' }, 9) });
    expect(runUntil(run, () => task(engine, 'S2').mcc?.phase === 'PENDING')).toBe(true);
    const back = ShiftEngine.restore(JSON.parse(JSON.stringify(engine.snapshot())), { now: () => START });
    const st = back.getState();
    expect(st.deferredDefects.map(d => d.id)).toEqual(['DD-0001']);
    expect(st.tasks.find(t => t.id === 'S2')!.mcc?.phase).toBe('PENDING');
    // Нумерация продолжается после подъёма
    back.dispatch({ type: 'MCC_DECISION', taskId: 'S2', decision: 'DEFER', by: 'chief' });
    expect(back.getState().deferredDefects.map(d => d.id)).toEqual(['DD-0001', 'DD-0002']);
  });

});
