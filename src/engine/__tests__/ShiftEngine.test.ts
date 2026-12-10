import type { CrewNotification, OtoTask, Stand, Worker } from '../../types';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ShiftEngine, EngineEvent, NO_REPLY_TIMEOUT_SEC, AOG_REPLY_TIMEOUT_SEC } from '../ShiftEngine';
import { resetWeatherOverrides } from '../../services/dijkstra';
import { buildCallTask } from '../../services/callFactory';

const mulberry = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Детерминированный движок: свои часы, своя случайность, Math.random тоже зафиксирован */
const makeEngine = () => {
  let clock = 1_760_000_000_000;
  const engine = new ShiftEngine({ now: () => clock, rand: mulberry(42), simSpeed: 5, airfieldMode: 'SVO' });
  engine.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
  const events: EngineEvent[] = [];
  engine.on(e => events.push(e));
  const run = (realSec: number) => {
    for (let t = 0; t < realSec; t += 0.5) { clock += 500; engine.advance(0.5); }
  };
  return { engine, events, run };
};

/** Прогон до условия с ограничением по времени (реальные секунды) */
const runUntil = (run: (s: number) => void, cond: () => boolean, maxRealSec = 600) => {
  for (let t = 0; t < maxRealSec && !cond(); t += 1) run(1);
  return cond();
};

describe('ядро смены: жизненный цикл вызова', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(7)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  it('смена расставлена, вызовов нет, часы на нуле', () => {
    const { engine } = makeEngine();
    const s = engine.getState();
    expect(s.workers).toHaveLength(44);
    expect(s.tasks).toHaveLength(0);
    expect(s.simClockSec).toBe(0);
  });

  it('вызов → назначение → уведомление → подтверждение → работы → завершение', () => {
    const { engine, events, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'aogDefect' });
    const task = engine.getState().tasks[0];
    expect(task.status).toBe('DISPATCHED');
    expect(task.crew.length).toBeGreaterThan(0);
    expect(events.some(e => e.type === 'decision' && e.task.id === task.id)).toBe(true);

    run(1);
    const sent = engine.getState().notifications.filter(n => n.taskId === task.id);
    expect(sent.length).toBe(task.crew.length);

    // Симулированные сотрудники подтверждают сами
    expect(runUntil(run, () => engine.getState().notifications.filter(n => n.taskId === task.id).every(n => n.status === 'ACCEPTED'))).toBe(true);
    expect(runUntil(run, () => engine.getState().tasks.find(t => t.id === task.id)?.status === 'COMPLETED')).toBe(true);

    const s = engine.getState();
    expect(s.roiMetrics.completedCount).toBe(1);
    for (const m of task.crew) {
      const w = s.workers.find(x => x.id === m.workerId)!;
      expect(w.currentTaskId).toBeUndefined();
    }
  });

  it('живой инженер: без ответа вызов ждёт, «Принял» отправляет в путь', () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'aogDefect' });
    const task = engine.getState().tasks[0];
    const human = task.crew[0].workerId;
    engine.dispatch({ type: 'SET_MANUAL_ACK', workerIds: [human] });
    // 20 сим-секунд: меньше таймаута AOG — вызов ещё ждёт ответа
    run(4);
    const n = engine.getState().notifications.find(x => x.taskId === task.id && x.workerId === human)!;
    expect(n.status).toBe('SENT');
    engine.dispatch({ type: 'RESPOND', notificationId: n.id, accept: true });
    expect(engine.getState().notifications.find(x => x.id === n.id)!.status).toBe('ACCEPTED');
  });

  it('«Не могу»: вызов уходит другому, отказавшийся временно выбывает', () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'aogDefect' });
    const task = engine.getState().tasks[0];
    const human = task.crew[0].workerId;
    engine.dispatch({ type: 'SET_MANUAL_ACK', workerIds: [human] });
    run(1);
    const n = engine.getState().notifications.find(x => x.taskId === task.id && x.workerId === human)!;
    engine.dispatch({ type: 'RESPOND', notificationId: n.id, accept: false });

    const s = engine.getState();
    const t = s.tasks.find(x => x.id === task.id)!;
    expect(t.crew.some(m => m.workerId === human)).toBe(false);
    expect(s.workers.find(w => w.id === human)!.unavailableUntilSimSec).toBeGreaterThan(s.simClockSec);
    expect(s.notifications.find(x => x.id === n.id)!.status).toBe('DECLINED');
  });

  it(`плановый вызов: нет ответа ${NO_REPLY_TIMEOUT_SEC} сим-секунд — вызов передаётся другому`, () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'series' });
    const task = engine.getState().tasks[0];
    expect(task.priority).toBe('ROUTINE');
    const human = task.crew[0].workerId;
    engine.dispatch({ type: 'SET_MANUAL_ACK', workerIds: [human] });
    // 180 сим-секунд при скорости ×5 — 36 реальных
    run(45);
    const t = engine.getState().tasks.find(x => x.id === task.id)!;
    expect(t.crew.some(m => m.workerId === human)).toBe(false);
  });

  it(`тревога AOG без ответа ${AOG_REPLY_TIMEOUT_SEC} сим-секунд: вызов другому и эскалация диспетчеру`, () => {
    const { engine, events, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'aogDefect' });
    const task = engine.getState().tasks[0];
    expect(task.priority).toBe('AOG');
    const human = task.crew[0].workerId;
    engine.dispatch({ type: 'SET_MANUAL_ACK', workerIds: [human] });
    // 60 сим-секунд при ×5 — 12 реальных; с запасом 14
    run(14);
    const t = engine.getState().tasks.find(x => x.id === task.id)!;
    expect(t.crew.some(m => m.workerId === human)).toBe(false);
    const alert = events.find(e => e.type === 'alert');
    expect(alert).toMatchObject({ kind: 'AOG_NO_REPLY', taskId: task.id, workerId: human });
    expect(events.some(e => e.type === 'toast' && e.message.includes('не ответил на тревогу'))).toBe(true);
    // В истории инженера молчание не выдаётся за отказ
    const n = engine.getState().notifications.find(x => x.taskId === task.id && x.workerId === human)!;
    expect(n.closeReason).toBe('нет ответа на тревогу AOG');
  });

  it('плановый вызов за те же 30 сим-секунд не снимается и не эскалируется', () => {
    const { engine, events, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'series' });
    engine.dispatch({ type: 'SET_PAUSED', paused: false });
    const task = engine.getState().tasks[0];
    expect(task.priority).toBe('ROUTINE');
    const human = task.crew[0].workerId;
    engine.dispatch({ type: 'SET_MANUAL_ACK', workerIds: [human] });
    run(8);
    const t = engine.getState().tasks.find(x => x.id === task.id)!;
    expect(t.crew.some(m => m.workerId === human)).toBe(true);
    expect(events.some(e => e.type === 'alert')).toBe(false);
  });

  it('снятие исполнителя диспетчером: уведомление отменено, причина сохранена', () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'aogDefect' });
    const task = engine.getState().tasks[0];
    const victim = task.crew[0].workerId;
    engine.dispatch({ type: 'SET_MANUAL_ACK', workerIds: [victim] });
    run(1);
    engine.dispatch({ type: 'UNASSIGN', taskId: task.id, workerId: victim, reason: 'нужен на другом борту' });
    const s = engine.getState();
    const t = s.tasks.find(x => x.id === task.id)!;
    expect(t.removedWorkers?.[0]).toMatchObject({ workerId: victim, reason: 'нужен на другом борту' });
    expect(s.notifications.find(n => n.taskId === task.id && n.workerId === victim)!.status).toBe('CANCELLED');
  });

  it('отмена вызова убирает задачу и освобождает бригаду', () => {
    const { engine } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'aogDefect' });
    const task = engine.getState().tasks[0];
    engine.dispatch({ type: 'CANCEL_CALL', taskId: task.id });
    expect(engine.getState().tasks.find(t => t.id === task.id)).toBeUndefined();
  });

  it('сценарий «Серия вызовов»: отложенные вызовы приходят по симуляционному времени', () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'series' });
    expect(engine.getState().tasks).toHaveLength(1);
    expect(engine.snapshot().scheduled).toHaveLength(3);
    run(10);
    expect(engine.getState().tasks.length).toBe(4);
  });

  it('пауза: часы стоят, ход возобновляется', () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'SET_PAUSED', paused: true });
    run(5);
    expect(engine.getState().simClockSec).toBe(0);
    engine.dispatch({ type: 'SET_PAUSED', paused: false });
    run(2);
    expect(engine.getState().simClockSec).toBeCloseTo(10, 5);
  });

  it('состав смены меняется командой', () => {
    const { engine } = makeEngine();
    engine.dispatch({ type: 'CONFIGURE_SHIFT', b1: 5, b2: 3, catA: 2, vehicles: 4 });
    expect(engine.getState().workers).toHaveLength(10);
  });

  it('пересчёт смены не воскрешает завершённые вызовы', () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'aogDefect' });
    const id = engine.getState().tasks[0].id;
    expect(runUntil(run, () => engine.getState().tasks.find(t => t.id === id)?.status === 'COMPLETED')).toBe(true);
    engine.dispatch({ type: 'CONFIGURE_SHIFT', b1: 5, b2: 3, catA: 2, vehicles: 4 });
    expect(engine.getState().tasks.find(t => t.id === id)?.status).toBe('COMPLETED');
  });

  it('та же схема полигона — без изменений состояния', () => {
    const { engine } = makeEngine();
    const v = engine.version;
    engine.dispatch({ type: 'SET_AIRFIELD', mode: 'SVO', customElements: [], customConnections: [] });
    expect(engine.version).toBe(v);
  });

  it('длинный промежуток отрабатывается короткими шагами и ограничен догонянием', () => {
    const { engine } = makeEngine();
    engine.advance(5);
    expect(engine.getState().simClockSec).toBeCloseTo(25, 5);
    engine.advance(1000, 30);
    expect(engine.getState().simClockSec).toBeCloseTo(25 + 150, 5);
  });
});

describe('ядро смены: снимок и восстановление', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(9)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  it('смена восстанавливается из снимка вместе с отложенными вызовами и погодой', () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'snow' });
    run(2);
    const snap = JSON.parse(JSON.stringify(engine.snapshot()));
    const restored = ShiftEngine.restore(snap, { now: () => 0, rand: mulberry(1) });

    const a = engine.getState();
    const b = restored.getState();
    expect(b.simClockSec).toBe(a.simClockSec);
    expect(b.weatherMode).toBe('BLIZZARD');
    expect(b.tasks.map(t => [t.id, t.status])).toEqual(a.tasks.map(t => [t.id, t.status]));
    expect(b.workers.map(w => [w.id, w.status, w.x, w.y])).toEqual(a.workers.map(w => [w.id, w.status, w.x, w.y]));
    expect(b.notifications).toEqual(a.notifications);
    expect(restored.snapshot().scheduled).toEqual(engine.snapshot().scheduled);
  });

  it('снимок — чистые данные: переживает JSON без потерь', () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'series' });
    run(3);
    const snap = engine.snapshot();
    expect(JSON.parse(JSON.stringify(snap))).toEqual(snap);
  });
});

describe('ядро смены: плавное движение', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(21)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  it('за шаг 0.1 с никто не перемещается дальше физически возможного (нет телепортов на поворотах)', () => {
    const engine = new ShiftEngine({ rand: mulberry(5), simSpeed: 5 });
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'series' });
    let prev = new Map(engine.getState().workers.map(w => [w.id, w]));
    let maxJump = 0;
    for (let i = 0; i < 1200; i++) {
      engine.advance(0.1);
      const now = engine.getState().workers;
      for (const w of now) {
        const p = prev.get(w.id);
        // Страховочное «прибытие» по таймауту — единственный законный скачок
        if (!p || (p.status === 'IN_TRANSIT' && w.status === 'WORKING_ON_SITE' && !w.pathWaypoints)) continue;
        maxJump = Math.max(maxJump, Math.hypot(w.x - p.x, w.y - p.y));
      }
      prev = new Map(now.map(w => [w.id, w]));
    }
    // Тоннельный шаттл 40 км/ч × ускорение ×5 × 0.1 с ≈ 0.14 % карты по X
    expect(maxJump).toBeLessThan(0.4);
  });
});

describe('ядро смены: отказ после подтверждения', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(13)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  it('трое едут, один отказывается — двое продолжают, его место занимает ближайший подходящий', () => {
    const { engine, events, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'standard' });
    // 400 мс задержки сценария + автоподтверждение
    expect(runUntil(run, () => {
      const t = engine.getState().tasks[0];
      return !!t && t.status === 'DISPATCHED' && t.crew.length === 3 &&
        engine.getState().notifications.filter(n => n.taskId === t.id && n.status === 'ACCEPTED').length === 3;
    }, 60)).toBe(true);
    run(1);
    const before = engine.getState();
    const task = before.tasks[0];
    const quitter = task.crew.find(m => m.categoryCode === 'B1')!;
    const stayers = task.crew.filter(m => m.workerId !== quitter.workerId).map(m => m.workerId);
    const stayerPos = new Map(stayers.map(id => [id, before.workers.find(w => w.id === id)!]));
    const n = before.notifications.find(x => x.taskId === task.id && x.workerId === quitter.workerId)!;

    engine.dispatch({ type: 'WITHDRAW', notificationId: n.id, reason: 'поломка машины' });
    const after = engine.getState();
    const t = after.tasks.find(x => x.id === task.id)!;

    // Заявка не пересобиралась: остальные на месте, в пути, их уведомления «принято»
    expect(t.status).toBe('DISPATCHED');
    for (const id of stayers) {
      expect(t.crew.some(m => m.workerId === id)).toBe(true);
      const w = after.workers.find(x => x.id === id)!;
      expect(w.pathWaypoints).toEqual(stayerPos.get(id)!.pathWaypoints);
      expect(after.notifications.find(x => x.taskId === task.id && x.workerId === id)!.status).toBe('ACCEPTED');
    }
    // Отказавшийся снят, выбыл из подбора, причина сохранена
    expect(t.crew.some(m => m.workerId === quitter.workerId)).toBe(false);
    const q = after.workers.find(w => w.id === quitter.workerId)!;
    expect(q.currentTaskId).toBeUndefined();
    expect(q.unavailableUntilSimSec).toBeGreaterThan(after.simClockSec);
    expect(after.notifications.find(x => x.id === n.id)).toMatchObject({ status: 'DECLINED', closeReason: 'отказ после подтверждения: поломка машины' });
    expect(t.removedWorkers?.some(r => r.workerId === quitter.workerId)).toBe(true);

    // Замена — B1 и ближайший из свободных B1
    const newcomer = t.crew.find(m => !stayers.includes(m.workerId))!;
    expect(newcomer.categoryCode).toBe('B1');
    const freeB1 = before.workers.filter(w => w.categoryCode === 'B1' && w.id !== quitter.workerId &&
      (w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING') && !stayers.includes(w.id));
    expect(freeB1.some(w => w.id === newcomer.workerId)).toBe(true);
    expect(after.workers.find(w => w.id === newcomer.workerId)!.status).toBe('IN_TRANSIT');
    expect(events.some(e => e.type === 'toast' && e.message.includes('Его место занял'))).toBe(true);

    // Новому сразу уходит уведомление
    run(1);
    expect(engine.getState().notifications.some(x => x.taskId === task.id && x.workerId === newcomer.workerId)).toBe(true);
  });

  it('до подтверждения «отказ после подтверждения» не применяется', () => {
    const { engine } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'aogDefect' });
    const task = engine.getState().tasks[0];
    engine.dispatch({ type: 'SET_MANUAL_ACK', workerIds: task.crew.map(m => m.workerId) });
    const { run } = { run: (s: number) => { for (let i = 0; i < s * 4; i++) engine.advance(0.25); } };
    run(1);
    const n = engine.getState().notifications.find(x => x.taskId === task.id)!;
    expect(n.status).toBe('SENT');
    engine.dispatch({ type: 'WITHDRAW', notificationId: n.id });
    expect(engine.getState().tasks[0].crew.map(m => m.workerId)).toEqual(task.crew.map(m => m.workerId));
  });
});

describe('ядро смены: отказ на слоте линейного техника', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(13)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  it('вместо техника A встаёт техник A, а не дефицитный B1, если A успевает в регламент', () => {
    const { engine, run } = makeEngine();
    // вызов на стоянку у автопарка, где стоят техники A: они успевают в регламент
    const park = engine.getState().vehiclePool[0];
    const stand = engine.getStands().filter(x => x.aircraftType.startsWith('Airbus A320')).reduce((a, b) => (Math.hypot(a.x - park.x, a.y - park.y) < Math.hypot(b.x - park.x, b.y - park.y) ? a : b));
    const call = buildCallTask({ id: 'T-ENG', stand, defectId: 'ATA72' })!;
    engine.dispatch({ type: 'CREATE_CALL', task: call });
    expect(runUntil(run, () => {
      const t = engine.getState().tasks[0];
      return !!t && t.crew.length === 3 && engine.getState().notifications.filter(n => n.taskId === t.id && n.status === 'ACCEPTED').length === 3;
    }, 60)).toBe(true);
    engine.dispatch({ type: 'SET_PAUSED', paused: true });
    const st = engine.getState();
    const task = st.tasks[0];
    const tech = task.crew.find(m => m.categoryCode === 'A')!;
    const n = st.notifications.find(x => x.taskId === task.id && x.workerId === tech.workerId)!;
    engine.dispatch({ type: 'WITHDRAW', notificationId: n.id });
    const t = engine.getState().tasks[0];
    const newcomer = t.crew.find(m => !task.crew.some(x => x.workerId === m.workerId))!;
    expect(newcomer.categoryCode).toBe('A');
    expect(newcomer.etaMinutes).toBeLessThanOrEqual(15);
  });
});

describe('ядро смены: несколько вызовов на одну стоянку', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(21)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  it('вызовы независимы: у каждого своя бригада, люди не повторяются, один можно отменить', () => {
    const { engine, run } = makeEngine();
    const stand = engine.getStands().find(x => x.aircraftType.startsWith('Airbus A320'))!;
    const oil = buildCallTask({ id: 'T-OIL', stand, faultId: 'fault_engine_oil_low' })!;
    const tire = buildCallTask({ id: 'T-TIRE', stand, faultId: 'fault_tire_pressure' })!;
    engine.dispatch({ type: 'CREATE_CALL', task: oil });
    engine.dispatch({ type: 'CREATE_CALL', task: tire });
    expect(runUntil(run, () => engine.getState().tasks.every(t => t.crew.length > 0), 60)).toBe(true);
    const tasks = engine.getState().tasks;
    expect(tasks.filter(t => t.standId === stand.id)).toHaveLength(2);
    const ids = tasks.flatMap(t => t.crew.map(m => m.workerId));
    expect(new Set(ids).size).toBe(ids.length);
    engine.dispatch({ type: 'CANCEL_CALL', taskId: 'T-OIL' });
    const left = engine.getState().tasks.filter(t => t.standId === stand.id && t.status !== 'COMPLETED');
    expect(left.map(t => t.id)).toContain('T-TIRE');
  });
});

describe('ядро смены: перетаскивание сотрудника', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(7)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  it('брошенный вне базы не стоит: идёт на свою базу и доходит до неё', () => {
    const { engine, run } = makeEngine();
    const w = engine.getState().workers.find(x => x.status === 'FREE_STATIONARY')!;
    const base = engine.getFacilities().find(f => f.id === w.baseId)!;
    engine.dispatch({ type: 'MOVE_WORKER', workerId: w.id, x: 50, y: 60 });
    const moved = engine.getState().workers.find(x => x.id === w.id)!;
    expect(moved.status).toBe('FREE_PATROLLING');
    expect(moved.homingToBase).toBe(true);
    expect(moved.pathWaypoints![0]).toEqual({ x: 50, y: 60 });
    // машины у него нет, идёт пешком: путь неблизкий
    expect(runUntil(run, () => engine.getState().workers.find(x => x.id === w.id)!.status === 'FREE_STATIONARY', 3000)).toBe(true);
    const home = engine.getState().workers.find(x => x.id === w.id)!;
    expect(Math.hypot(home.x - base.x, home.y - base.y)).toBeLessThan(1);
    expect(home.homingToBase).toBeUndefined();
  });

  it('по дороге на базу его можно отправить на вызов', () => {
    const { engine, run } = makeEngine();
    // узкофюзеляжный борт: у первого сотрудника демо-допуск на широкие просрочен
    const stand = engine.getStands().find(st => st.aircraftType === 'Airbus A320-200')!;
    // Все, кроме одного B1, заняты переводом смены в «одного механика»
    engine.dispatch({ type: 'CONFIGURE_SHIFT', b1: 1, b2: 0, catA: 0, vehicles: 0 });
    const w = engine.getState().workers[0];
    engine.dispatch({ type: 'MOVE_WORKER', workerId: w.id, x: stand.x + 3, y: stand.y + 3 });
    engine.dispatch({ type: 'CREATE_CALL', task: {
      id: 'T-MOVE', standId: stand.id, standLabel: `Стоянка ${stand.label}`, aircraftType: stand.aircraftType, categoryCode: 'B1',
      categoryLabel: 'ATA 32', defectLabel: 'Шасси и тормоза', priority: 'URGENT', status: 'QUEUED', crew: [], arrivedCount: 0,
      maxEtaMinutes: 0, withinSla: true, slaLimitMinutes: 15, createdAt: '', elapsedWorkSec: 0, targetWorkSec: 40,
      requiredCrew: [{ categoryCode: 'B1', count: 1 }]
    } });
    run(1);
    const t = engine.getState().tasks.find(x => x.id === 'T-MOVE')!;
    expect(t.crew.map(m => m.workerId)).toEqual([w.id]);
  });

  it('того, кто идёт на вызов, переместить нельзя', () => {
    const { engine, run } = makeEngine();
    const stand = engine.getStands()[0];
    engine.dispatch({ type: 'CREATE_CALL', task: {
      id: 'T-BUSY', standId: stand.id, standLabel: `Стоянка ${stand.label}`, aircraftType: stand.aircraftType, categoryCode: 'B1',
      categoryLabel: 'ATA 32', defectLabel: 'Шасси и тормоза', priority: 'URGENT', status: 'QUEUED', crew: [], arrivedCount: 0,
      maxEtaMinutes: 0, withinSla: true, slaLimitMinutes: 15, createdAt: '', elapsedWorkSec: 0, targetWorkSec: 40,
      requiredCrew: [{ categoryCode: 'B1', count: 1 }]
    } });
    run(5);
    const busy = engine.getState().workers.find(x => x.currentTaskId === 'T-BUSY')!;
    const before = { x: busy.x, y: busy.y, status: busy.status };
    engine.dispatch({ type: 'MOVE_WORKER', workerId: busy.id, x: 5, y: 5 });
    const after = engine.getState().workers.find(x => x.id === busy.id)!;
    expect({ x: after.x, y: after.y, status: after.status }).toEqual(before);
  });
});

describe('ядро смены: спецтехника и журнал ТО на Шереметьево', () => {
  it('«Спецтехника по неисправности»: бригада едет на тележке бороскопа, вызов закрывается, в журнале — CRS', async () => {
    const { buildTechLog } = await import('../../services/techLog');
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'faultSpecialVehicle' });
    run(1);
    const task = () => engine.getState().tasks.find(t => t.faultId === 'fault_chip_detector')!;
    expect(task().noVehicle).toBeFalsy();
    expect(task().escalation?.reason).not.toBe('NO_VEHICLE');
    expect(runUntil(run, () => task().crew.some(m => m.borrowedVehicleKind === 'BORESCOPE_CART'))).toBe(true);
    expect(runUntil(run, () => task().status === 'COMPLETED', 1200)).toBe(true);

    const t = task();
    expect(t.arrivedAtSimSec).toBeGreaterThan(t.createdAtSimSec!);
    expect(t.workStartedAtSimSec).toBeGreaterThanOrEqual(t.arrivedAtSimSec!);
    const [entry] = buildTechLog([t], engine.getState().notifications);
    expect(entry.status).toBe('CLOSED');
    expect(entry.crs?.category).toBe('B1');
    expect(entry.equipment).toContain('Тележка бороскопа');
  });
});

describe('ядро смены: приоритет вызова в обе стороны', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(7)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  /** Плановый вызов серии с назначенным живым инженером, который ещё не ответил */
  const routineWithHuman = () => {
    const ctx = makeEngine();
    ctx.engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'series' });
    ctx.engine.dispatch({ type: 'SET_PAUSED', paused: false });
    const task = ctx.engine.getState().tasks[0];
    const human = task.crew[0].workerId;
    ctx.engine.dispatch({ type: 'SET_MANUAL_ACK', workerIds: [human] });
    ctx.run(1); // уведомления рождаются на тике
    return { ...ctx, task, human };
  };
  const taskOf = (e: ShiftEngine, id: string) => e.getState().tasks.find(t => t.id === id)!;
  const noteOf = (e: ShiftEngine, id: string, worker: string) => e.getState().notifications.find(n => n.taskId === id && n.workerId === worker)!;
  const accept = (e: ShiftEngine, id: string, worker: string) => e.dispatch({ type: 'RESPOND', notificationId: noteOf(e, id, worker).id, accept: true });

  it('инженер объявляет AOG: приоритет вызова и его уведомления меняются, прежний запоминается, диспетчер видит кто', () => {
    const { engine, events, task, human } = routineWithHuman();
    expect(task.priority).toBe('ROUTINE');
    accept(engine, task.id, human);
    engine.dispatch({ type: 'SET_PRIORITY', taskId: task.id, priority: 'AOG', by: 'ENGINEER', workerId: human });

    const t = taskOf(engine, task.id);
    expect(t.priority).toBe('AOG');
    expect(t.basePriority).toBe('ROUTINE');
    expect(t.priorityLog).toEqual([expect.objectContaining({ from: 'ROUTINE', to: 'AOG', by: 'ENGINEER', workerName: expect.any(String) })]);
    expect(noteOf(engine, task.id, human).priority).toBe('AOG');
    expect(events.find(e => e.type === 'alert' && e.kind === 'PRIORITY_CHANGED')).toMatchObject({ taskId: task.id, to: 'AOG', by: 'ENGINEER' });
    expect(events.some(e => e.type === 'toast' && e.message.includes('объявил инженер'))).toBe(true);
  });

  it('снятие AOG возвращает прежний приоритет; диспетчер делает то же в обратную сторону', () => {
    const { engine, task, human } = routineWithHuman();
    accept(engine, task.id, human);
    engine.dispatch({ type: 'SET_PRIORITY', taskId: task.id, priority: 'AOG', by: 'DISPATCHER' });
    expect(taskOf(engine, task.id).priority).toBe('AOG');
    // инженер снимает тревогу, которую объявил диспетчер
    engine.dispatch({ type: 'SET_PRIORITY', taskId: task.id, priority: taskOf(engine, task.id).basePriority!, by: 'ENGINEER', workerId: human });
    const t = taskOf(engine, task.id);
    expect(t.priority).toBe('ROUTINE');
    expect(t.basePriority).toBeUndefined();
    expect(noteOf(engine, task.id, human).priority).toBe('ROUTINE');
    expect(t.priorityLog!.map(c => `${c.from}>${c.to}:${c.by}`)).toEqual(['ROUTINE>AOG:DISPATCHER', 'AOG>ROUTINE:ENGINEER']);
  });

  it('окно ответа AOG отсчитывается заново с объявления: не отвечавший 20 с не теряет вызов сразу', () => {
    const { engine, run, task, human } = routineWithHuman();
    run(9); // с тиком подготовки — 50 сим-секунд молчания по плановому вызову (лимит 180)
    expect(noteOf(engine, task.id, human).status).toBe('SENT');
    engine.dispatch({ type: 'SET_PRIORITY', taskId: task.id, priority: 'AOG', by: 'DISPATCHER' });
    run(6); // ещё 30: от старой отметки это уже 80 > 60, от нового окна — 30
    expect(taskOf(engine, task.id).crew.some(m => m.workerId === human)).toBe(true);
    run(8); // 70 > 60 от объявления: тревога без ответа передана другому
    expect(taskOf(engine, task.id).crew.some(m => m.workerId === human)).toBe(false);
  });

  it('тот же приоритет и завершённый вызов не меняются и не попадают в журнал', () => {
    const { engine, events, task, human } = routineWithHuman();
    engine.dispatch({ type: 'SET_PRIORITY', taskId: task.id, priority: 'ROUTINE', by: 'ENGINEER', workerId: human });
    engine.dispatch({ type: 'SET_PRIORITY', taskId: 'нет-такого', priority: 'AOG', by: 'DISPATCHER' });
    expect(taskOf(engine, task.id).priorityLog).toBeUndefined();
    expect(events.some(e => e.type === 'alert')).toBe(false);
  });

  it('AOG объявляет только принявший вызов: до «Принял» команда инженера ничего не меняет', () => {
    const { engine, events, task, human } = routineWithHuman();
    expect(noteOf(engine, task.id, human).status).toBe('SENT');
    engine.dispatch({ type: 'SET_PRIORITY', taskId: task.id, priority: 'AOG', by: 'ENGINEER', workerId: human });
    expect(taskOf(engine, task.id).priority).toBe('ROUTINE');
    expect(events.some(e => e.type === 'alert')).toBe(false);
  });

  it('объявленный инженером AOG — это AOG везде: вызов, уведомления бригады; тревога у остальных, у объявившего нет', () => {
    const { engine, task, human } = routineWithHuman();
    accept(engine, task.id, human);
    // второй из бригады, тоже принявший вызов (как если бы бригада была из двух)
    const other = engine.getState().workers.find(w => w.id !== human)!;
    const mine = noteOf(engine, task.id, human);
    (engine as unknown as { notifications: CrewNotification[] }).notifications.push({ ...mine, id: 'N-OTHER', workerId: other.id, workerName: other.name, status: 'ACCEPTED' });
    engine.dispatch({ type: 'SET_PRIORITY', taskId: task.id, priority: 'AOG', by: 'ENGINEER', workerId: human });
    expect(taskOf(engine, task.id).priority).toBe('AOG');
    const st = engine.getState();
    const otherNote = st.notifications.find(n => n.id === 'N-OTHER')!;
    expect(otherNote.priority).toBe('AOG');
    expect(otherNote.aogRaisedAtSimSec).toBeDefined();
    expect(otherNote.aogRaisedBy).toBe(engine.getState().workers.find(w => w.id === human)!.name);
    const own = noteOf(engine, task.id, human);
    expect(own.priority).toBe('AOG');
    expect(own.aogRaisedAtSimSec).toBeUndefined();
  });

  it('отказ от вызова: вызов сразу уходит другому сотруднику', () => {
    const { engine, run, task, human } = routineWithHuman();
    engine.dispatch({ type: 'RESPOND', notificationId: noteOf(engine, task.id, human).id, accept: false });
    run(2);
    const t = taskOf(engine, task.id);
    expect(t.crew.some(m => m.workerId === human)).toBe(false);
    expect(t.crew.length).toBeGreaterThan(0);
  });

  it('прежняя команда PROMOTE_AOG работает как объявление AOG диспетчером', () => {
    const { engine, task } = routineWithHuman();
    engine.dispatch({ type: 'PROMOTE_AOG', taskId: task.id });
    const t = taskOf(engine, task.id);
    expect(t.priority).toBe('AOG');
    expect(t.priorityLog![0].by).toBe('DISPATCHER');
  });
});

describe('ядро смены: отмена вызова', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(7)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  const started = () => {
    const ctx = makeEngine();
    ctx.engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'series' });
    ctx.engine.dispatch({ type: 'SET_PAUSED', paused: false });
    const task = ctx.engine.getState().tasks[0];
    const human = task.crew[0].workerId;
    ctx.engine.dispatch({ type: 'SET_MANUAL_ACK', workerIds: [human] });
    ctx.run(1);
    return { ...ctx, task, human };
  };

  it('отмена с причиной: вызов уходит из активных, но остаётся в истории с причиной и временем', () => {
    const { engine, task, human } = started();
    engine.dispatch({ type: 'CANCEL_CALL', taskId: task.id, reason: 'ложный вызов' });
    const s = engine.getState();
    expect(s.tasks.some(t => t.id === task.id)).toBe(false);
    const saved = s.allHistoricalTasks.find(t => t.id === task.id)!;
    expect(saved.cancelReason).toBe('ложный вызов');
    expect(saved.cancelledAtSimSec).toBeCloseTo(s.simClockSec, 5);
    // уведомление сотрудника закрыто с той же причиной, а не молчит
    const n = s.notifications.find(x => x.taskId === task.id && x.workerId === human)!;
    expect(n).toMatchObject({ status: 'CANCELLED', closeReason: 'ложный вызов' });
  });

  it('бригада в пути идёт на базу, свободные остаются свободными; без причины тоже работает', () => {
    const { engine, task } = started();
    engine.dispatch({ type: 'RESPOND', notificationId: engine.getState().notifications.find(n => n.taskId === task.id)!.id, accept: true });
    engine.dispatch({ type: 'CANCEL_CALL', taskId: task.id });
    const s = engine.getState();
    for (const m of task.crew) {
      const w = s.workers.find(x => x.id === m.workerId)!;
      expect(w.currentTaskId).toBeUndefined();
    }
    expect(s.allHistoricalTasks.find(t => t.id === task.id)!.cancelReason).toBeUndefined();
  });

  it('отмена несуществующего и повторная — без последствий', () => {
    const { engine, task } = started();
    engine.dispatch({ type: 'CANCEL_CALL', taskId: 'нет-такого', reason: 'x' });
    engine.dispatch({ type: 'CANCEL_CALL', taskId: task.id, reason: 'первая' });
    engine.dispatch({ type: 'CANCEL_CALL', taskId: task.id, reason: 'вторая' });
    expect(engine.getState().allHistoricalTasks.find(t => t.id === task.id)!.cancelReason).toBe('первая');
  });
});

describe('сценарий «Показ с телефоном»', () => {
  afterEach(() => { resetWeatherOverrides(); });

  it('три шага на подключённый телефон: срочный вызов, AOG, отмена диспетчером; без потока вызовов', () => {
    const { engine, events, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'phoneDemo' });
    run(2);
    // телефона нет — вызовов нет, показ ждёт
    expect(engine.getState().tasks.filter(t => t.status !== 'COMPLETED')).toHaveLength(0);

    const phone = engine.getState().workers.find(w => w.categoryCode === 'B1')!.id;
    engine.dispatch({ type: 'SET_MANUAL_ACK', workerIds: [phone] });
    const open = () => engine.getState().tasks.filter(t => t.status !== 'COMPLETED');
    const myNote = () => engine.getState().notifications.find(n => n.workerId === phone && n.status === 'SENT');
    const answer = () => { const n = myNote(); if (n) engine.dispatch({ type: 'RESPOND', notificationId: n.id, accept: true }); return !!n; };

    // шаг 1: срочный вызов — система сама выбирает инженера с телефоном
    expect(runUntil(run, () => !!myNote(), 30)).toBe(true);
    expect(open()).toHaveLength(1);
    expect(open()[0]).toMatchObject({ priority: 'URGENT' });
    answer();
    expect(runUntil(run, () => open().length === 0, 900)).toBe(true);

    // шаг 2: AOG после паузы — тоже на него
    expect(runUntil(run, () => !!myNote(), 120)).toBe(true);
    expect(myNote()!.priority).toBe('AOG');
    answer();
    expect(runUntil(run, () => open().length === 0, 900)).toBe(true);

    // шаг 3: плановый вызов, через полминуты после «Принял» диспетчер снимает его с причиной
    expect(runUntil(run, () => !!myNote(), 120)).toBe(true);
    expect(myNote()!.priority).toBe('ROUTINE');
    answer();
    expect(runUntil(run, () => engine.getState().notifications.some(n => n.workerId === phone && n.status === 'CANCELLED'), 120)).toBe(true);
    const cancelled = engine.getState().notifications.find(n => n.workerId === phone && n.status === 'CANCELLED')!;
    expect(cancelled.closeReason).toContain('переставили');
    expect(events.some(e => e.type === 'toast' && e.message.startsWith('Показ завершён'))).toBe(true);
    // всего три вызова за показ
    expect(engine.getState().allHistoricalTasks.length).toBe(3);
    // сценарий завершён — статус в модели возвращается в оперативный план
    expect(engine.getState().activeScenarioName).toBe('Оперативный план');
  }, 60000);
});

describe('остановка сценария', () => {
  afterEach(() => { resetWeatherOverrides(); });
  it('«стоп» прекращает поток вызовов и полностью очищает аэропорт от заявок', () => {
    const { engine, events, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'hellish' });
    run(20);
    const before = engine.getState().allHistoricalTasks.length;
    expect(before).toBeGreaterThan(0);
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'stop' });
    expect(engine.getState().isStressTestActive).toBe(false);
    // перрон полностью очищен от заявок
    expect(engine.getState().tasks.length).toBe(0);
    expect(engine.getState().workers.every(w => !w.currentTaskId)).toBe(true);
    run(60);
    expect(engine.getState().tasks.length).toBe(0);
    expect(events.some(e => e.type === 'toast' && e.message.includes('очищен'))).toBe(true);
  });
});

describe('ядро смены: снятие инженера с подтверждения начальника', () => {
  beforeEach(() => { vi.spyOn(Math, 'random').mockImplementation(mulberry(7)); });
  afterEach(() => { vi.restoreAllMocks(); resetWeatherOverrides(); });

  /** Один B1 работает на плановом вызове, на соседней стоянке появляется горящий AOG */
  const situation = () => {
    const { engine } = makeEngine();
    engine.dispatch({ type: 'SET_REGULATION', regulation: { cascadeConfirm: true } });
    const s = engine.getState();
    const worker = s.workers.find(w => w.categoryCode === 'B1')!;
    for (const w of s.workers) if (w.id !== worker.id) engine.dispatch({ type: 'UPDATE_WORKER', workerId: w.id, updates: { offShift: true } });
    const [lowStand, highStand] = (engine as unknown as { activeStands: Stand[] }).activeStands;
    const e = engine as unknown as { tasks: OtoTask[]; workers: Worker[]; drainQueue(): void };
    e.workers = e.workers.map(w => w.id === worker.id ? { ...w, x: lowStand.x, y: lowStand.y, status: 'WORKING_ON_SITE' as const, currentTaskId: 'LOW', ratings: undefined } : w);
    const base = { aircraftType: 'Boeing 777-300ER', categoryCode: 'B1' as const, categoryLabel: 'Двигатели', defectLabel: 'ATA 72', requiredCrew: [{ categoryCode: 'B1' as const, count: 1 }], arrivedCount: 0, maxEtaMinutes: 0, withinSla: true, createdAt: '00:00', targetWorkSec: 3600 };
    e.tasks = [
      { ...base, id: 'LOW', standId: lowStand.id, standLabel: lowStand.label, aircraftType: 'Sukhoi Superjet 100', defectLabel: 'Салон', categoryLabel: 'Салон', priority: 'ROUTINE', status: 'WORKING', crew: [{ workerId: worker.id, workerName: worker.name, etaMinutes: 0, distanceMeters: 0, waypoints: [] } as unknown as OtoTask['crew'][number]], arrivedCount: 1, slaLimitMinutes: 60, elapsedQueueSec: 0, elapsedWorkSec: 600 },
      { ...base, id: 'HIGH', standId: highStand.id, standLabel: highStand.label, priority: 'AOG', status: 'QUEUED', crew: [], slaLimitMinutes: 15, elapsedQueueSec: 840, elapsedWorkSec: 0 }
    ] as OtoTask[];
    e.drainQueue();
    return { engine, worker };
  };
  const task = (engine: ShiftEngine, id: string) => engine.getState().tasks.find(t => t.id === id)!;

  it('без решения инженер продолжает работу, в карточке предложение', () => {
    const { engine, worker } = situation();
    expect(task(engine, 'HIGH').cascadeProposal?.workerId).toBe(worker.id);
    expect(task(engine, 'LOW').status).toBe('WORKING');
    expect(engine.getState().workers.find(w => w.id === worker.id)?.status).toBe('WORKING_ON_SITE');
  });

  it('«Снять»: инженер уходит на AOG, плановый вызов снова в очереди', () => {
    const { engine, worker } = situation();
    engine.dispatch({ type: 'CASCADE_DECISION', taskId: 'HIGH', workerId: worker.id, approve: true });
    expect(task(engine, 'HIGH').status).toBe('DISPATCHED');
    expect(task(engine, 'HIGH').crew[0].workerId).toBe(worker.id);
    expect(task(engine, 'HIGH').cascadeProposal).toBeUndefined();
    expect(task(engine, 'LOW').status).toBe('QUEUED');
  });

  it('«Не снимать»: работа идёт, того же инженера больше не предлагают', () => {
    const { engine, worker } = situation();
    engine.dispatch({ type: 'CASCADE_DECISION', taskId: 'HIGH', workerId: worker.id, approve: false });
    expect(task(engine, 'LOW').status).toBe('WORKING');
    expect(task(engine, 'HIGH').status).toBe('QUEUED');
    expect(task(engine, 'HIGH').cascadeProposal).toBeUndefined();
  });

  it('решение по устаревшему предложению игнорируется', () => {
    const { engine } = situation();
    engine.dispatch({ type: 'CASCADE_DECISION', taskId: 'HIGH', workerId: 'другой', approve: true });
    expect(task(engine, 'LOW').status).toBe('WORKING');
  });
});
