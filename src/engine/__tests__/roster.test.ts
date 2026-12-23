import { describe, it, expect, afterEach, vi } from 'vitest';
import { ShiftEngine, EngineEvent } from '../ShiftEngine';
import { resetWeatherOverrides } from '../../services/dijkstra';
import { NewWorkerInput, nextWorkerId, shortName, validateNewWorker } from '../roster';
import { REAL_SVO_FACILITIES } from '../../constants';

const makeEngine = () => {
  let clock = 1_760_000_000_000;
  const engine = new ShiftEngine({ now: () => clock, rand: () => 0.42, simSpeed: 5, airfieldMode: 'SVO' });
  engine.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
  const toasts: string[] = [];
  engine.on((e: EngineEvent) => { if (e.type === 'toast') toasts.push(e.message); });
  const run = (sec: number) => { for (let t = 0; t < sec; t += 0.5) { clock += 500; engine.advance(0.5); } };
  return { engine, toasts, run };
};

const base = REAL_SVO_FACILITIES.find(f => f.type !== 'PARKING')!;
const hire = (over: Partial<NewWorkerInput> = {}): NewWorkerInput => ({
  lastName: 'Соколова', firstName: 'Анна', middleName: 'Петровна', position: 'Ведущий инженер по авионике (B2)',
  phone: '+7 916 123-45-67', categoryCode: 'B2', baseId: base.id, vehicle: 'WALK', ...over
});

describe('состав смены: приём и снятие сотрудников', () => {
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  it('анкета проверяется: ФИО буквами, база — ПТО или ангар, телефон по формату', () => {
    expect(validateNewWorker(hire(), REAL_SVO_FACILITIES)).toBeNull();
    expect(validateNewWorker(hire({ lastName: '' }), REAL_SVO_FACILITIES)).toMatch(/Фамилия/);
    expect(validateNewWorker(hire({ firstName: 'Анна1' }), REAL_SVO_FACILITIES)).toMatch(/Имя/);
    expect(validateNewWorker(hire({ phone: 'позвонить' }), REAL_SVO_FACILITIES)).toMatch(/Телефон/);
    expect(validateNewWorker(hire({ phone: '' }), REAL_SVO_FACILITIES)).toBeNull();
    // На своём полигоне автопарк — отдельный тип: дежурной базой он быть не может
    const withParking = [...REAL_SVO_FACILITIES, { ...base, id: 'P1', code: 'Автопарк', type: 'PARKING' as const }];
    expect(validateNewWorker(hire({ baseId: 'P1' }), withParking)).toMatch(/База/);
    expect(validateNewWorker(hire({ baseId: 'NOPE' }), REAL_SVO_FACILITIES)).toMatch(/База/);
  });

  it('«Иванов И. И.» из ФИО, табельный номер с 51 без пересечений', () => {
    expect(shortName('Иванов', 'иван', 'Иванович')).toBe('Иванов И. И.');
    expect(shortName('Иванов', 'Иван')).toBe('Иванов И.');
    expect(nextWorkerId('B2', ['w-b2-01', 'w-b2-12'])).toBe('w-b2-51');
    expect(nextWorkerId('B2', ['w-b2-51', 'w-b2-52'])).toBe('w-b2-53');
  });

  it('принятый встаёт свободным на свою базу с ФИО, должностью и телефоном', () => {
    const { engine } = makeEngine();
    const before = engine.getState().workers.length;
    engine.dispatch({ type: 'ADD_WORKER', worker: hire() });
    const ws = engine.getState().workers;
    expect(ws).toHaveLength(before + 1);
    const w = ws.find(x => x.id === 'w-b2-51')!;
    expect(w).toMatchObject({
      name: 'Соколова А. П.', fullName: 'Соколова Анна Петровна', position: 'Ведущий инженер по авионике (B2)',
      phone: '+7 916 123-45-67', categoryCode: 'B2', category: 'AVIONICS', status: 'FREE_STATIONARY', baseId: base.id, x: base.x, y: base.y
    });
  });

  it('без должности — должность по категории; допуск на часть типов ВС — с отметкой и сроком', () => {
    const { engine } = makeEngine();
    engine.dispatch({ type: 'ADD_WORKER', worker: hire({ position: '', categoryCode: 'A', aircraftGroups: ['REGIONAL'], ratingsValidUntil: '2027-01-31' }) });
    const w = engine.getState().workers.find(x => x.id === 'w-a-51')!;
    expect(w.position).toBe('Авиатехник линейного ТО');
    expect(w.ratings).toEqual([{ aircraftTypes: ['Superjet 100'], validUntil: '2027-01-31' }]);
  });

  it('неверная анкета не принимается, диспетчер видит причину', () => {
    const { engine, toasts } = makeEngine();
    const before = engine.getState().workers.length;
    engine.dispatch({ type: 'ADD_WORKER', worker: hire({ lastName: '42' }) });
    expect(engine.getState().workers).toHaveLength(before);
    expect(toasts.at(-1)).toMatch(/не принят: Фамилия/);
  });

  it('принятый сразу берёт вызов из очереди, которому не хватало людей', () => {
    const { engine } = makeEngine();
    // смена без авионщиков: вызов B2 ждёт в очереди
    engine.dispatch({ type: 'CONFIGURE_SHIFT', b1: 2, b2: 0, catA: 0, vehicles: 0 });
    const stand = engine.getStands()[0];
    engine.dispatch({ type: 'CREATE_CALL', task: {
      id: 'T-B2', standId: stand.id, standLabel: `Стоянка ${stand.label}`, aircraftType: stand.aircraftType, categoryCode: 'B2', categoryLabel: 'ОТО',
      priority: 'URGENT', status: 'QUEUED', crew: [], requiredCrew: [{ categoryCode: 'B2', count: 1 }], arrivedCount: 0, maxEtaMinutes: 0,
      slaLimitMinutes: 15, withinSla: true, createdAt: '', elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 40
    } });
    expect(engine.getState().tasks.find(t => t.id === 'T-B2')?.status).toBe('QUEUED');
    engine.dispatch({ type: 'ADD_WORKER', worker: hire() });
    const task = engine.getState().tasks.find(t => t.id === 'T-B2')!;
    expect(task.status).toBe('DISPATCHED');
    expect(task.crew[0].workerId).toBe('w-b2-51');
  });

  it('после сброса и сценария принятые на месте, снятые не возвращаются', () => {
    const { engine } = makeEngine();
    engine.dispatch({ type: 'ADD_WORKER', worker: hire() });
    const gone = engine.getState().workers.find(w => w.categoryCode === 'B1' && w.status === 'FREE_STATIONARY')!;
    engine.dispatch({ type: 'REMOVE_WORKER', workerId: gone.id });
    expect(engine.getState().workers.some(w => w.id === gone.id)).toBe(false);
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'reset' });
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'standard' });
    engine.dispatch({ type: 'CONFIGURE_SHIFT', b1: 22, b2: 12, catA: 6, vehicles: 20 });
    const ws = engine.getState().workers;
    expect(ws.some(w => w.id === 'w-b2-51' && w.fullName === 'Соколова Анна Петровна')).toBe(true);
    expect(ws.some(w => w.id === gone.id)).toBe(false);
  });

  it('занятого со смены не снять; снятый принятый больше не возвращается', () => {
    const { engine, toasts, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'standard' });
    run(3);
    const busy = engine.getState().workers.find(w => w.currentTaskId)!;
    engine.dispatch({ type: 'REMOVE_WORKER', workerId: busy.id });
    expect(engine.getState().workers.some(w => w.id === busy.id)).toBe(true);
    expect(toasts.at(-1)).toMatch(/на вызове/);

    engine.dispatch({ type: 'ADD_WORKER', worker: hire() });
    engine.dispatch({ type: 'REMOVE_WORKER', workerId: 'w-b2-51' });
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'reset' });
    expect(engine.getState().workers.some(w => w.id === 'w-b2-51')).toBe(false);
  });

  it('правка ФИО, должности и телефона принятого переживает пересборку смены', () => {
    const { engine } = makeEngine();
    engine.dispatch({ type: 'ADD_WORKER', worker: hire() });
    engine.dispatch({ type: 'UPDATE_WORKER', workerId: 'w-b2-51', updates: { fullName: 'Соколова Анна Сергеевна', name: 'Соколова А. С.', position: 'Сменный инженер ПТО', phone: '' } });
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'reset' });
    expect(engine.getState().workers.find(w => w.id === 'w-b2-51')).toMatchObject({ fullName: 'Соколова Анна Сергеевна', position: 'Сменный инженер ПТО', phone: '' });
  });

  it('снимок смены хранит состав: после восстановления и пересборки принятые на месте', () => {
    const { engine } = makeEngine();
    engine.dispatch({ type: 'ADD_WORKER', worker: hire() });
    const restored = ShiftEngine.restore(engine.snapshot());
    expect(restored.getState().workers.some(w => w.id === 'w-b2-51')).toBe(true);
    restored.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'reset' });
    expect(restored.getState().workers.some(w => w.id === 'w-b2-51')).toBe(true);
  });
});

describe('время ожидания вызова', () => {
  it('в очереди растёт от вызова, с назначением замирает', () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'CONFIGURE_SHIFT', b1: 2, b2: 0, catA: 0, vehicles: 0 });
    const stand = engine.getStands()[0];
    engine.dispatch({ type: 'CREATE_CALL', task: {
      id: 'T-W', standId: stand.id, standLabel: `Стоянка ${stand.label}`, aircraftType: stand.aircraftType, categoryCode: 'B2', categoryLabel: 'ОТО',
      priority: 'URGENT', status: 'QUEUED', crew: [], requiredCrew: [{ categoryCode: 'B2', count: 1 }], arrivedCount: 0, maxEtaMinutes: 0,
      slaLimitMinutes: 15, withinSla: true, createdAt: '', elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 40
    } });
    run(20);
    const waited = engine.getState().tasks.find(t => t.id === 'T-W')!.elapsedQueueSec!;
    expect(waited).toBeGreaterThan(60);
    engine.dispatch({ type: 'ADD_WORKER', worker: hire() });
    expect(engine.getState().tasks.find(t => t.id === 'T-W')!.status).toBe('DISPATCHED');
    run(10);
    expect(engine.getState().tasks.find(t => t.id === 'T-W')!.elapsedQueueSec).toBe(waited);
  });
});
