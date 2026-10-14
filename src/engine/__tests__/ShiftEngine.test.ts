import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ShiftEngine, EngineEvent, NO_REPLY_TIMEOUT_SEC, AOG_REPLY_TIMEOUT_SEC } from '../ShiftEngine';
import { resetWeatherOverrides } from '../../services/dijkstra';

const mulberry = (seed: number) => () => {
  seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Детерминированный движок: свои часы, своя случайность, Math.random тоже зафиксирован */
const makeEngine = () => {
  let clock = 1_760_000_000_000;
  const engine = new ShiftEngine({ now: () => clock, rand: mulberry(42), simSpeed: 5 });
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
    expect(s.workers).toHaveLength(40);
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
    // 90 сим-секунд при скорости ×5 — 18 реальных
    run(25);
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
    // 30 сим-секунд при ×5 — 6 реальных; с запасом 8
    run(8);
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
