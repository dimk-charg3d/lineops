import { describe, it, expect } from 'vitest';
import { buildSnapshot, isSnapshotFresh, parseBridgeMessage, BRIDGE_STALE_MS } from '../engineerBridge';
import { selectEngineerView, recentCancellation } from '../../components/EngineerFeed';
import type { CrewNotification, OtoTask, Worker } from '../../types';

const worker = (id: string): Worker => ({ id, name: `Иванов ${id}`, categoryCode: 'B1', status: 'FREE_STATIONARY', x: 1, y: 2 } as unknown as Worker);
const note = (over: Partial<CrewNotification>): CrewNotification => ({
  id: 'N1', taskId: 'T1', workerId: 'W1', workerName: 'Иванов W1', categoryCode: 'B1', standLabel: 'B14', aircraftType: 'A320',
  defectLabel: 'x', priority: 'ROUTINE', etaMinutes: 3, distanceMeters: 100, vehicleLabel: 'Пешком', startLocationText: 'Автопарк',
  waypoints: [], status: 'SENT', sentAtSimSec: 0, autoAckAtSimSec: 5, ...over
} as CrewNotification);
const task = (over: Partial<OtoTask>): OtoTask => ({ id: 'T1', status: 'DISPATCHED', crew: [{ workerId: 'W1' }], createdAtSimSec: 10, ...over } as unknown as OtoTask);

describe('мост диспетчерская ↔ инженер', () => {
  it('снимок не содержит завершённых задач и тяжёлых полей работника', () => {
    const snap = buildSnapshot([worker('W1')], [task({}), task({ id: 'T2', status: 'COMPLETED' })], [note({})], 42, 1000);
    expect(snap.tasks.map(t => t.id)).toEqual(['T1']);
    // профиль есть, а путевые точки и служебные поля симуляции в снимок не попадают
    expect(Object.keys(snap.workers[0]).sort()).toEqual(['baseId', 'categoryCode', 'dispatchedCount', 'id', 'name', 'ratings', 'status', 'vehicle', 'x', 'y']);
    expect(snap.workers[0]).not.toHaveProperty('pathWaypoints');
    expect(snap.simClockSec).toBe(42);
  });

  it('свежесть снимка: связь теряется после BRIDGE_STALE_MS', () => {
    const snap = buildSnapshot([], [], [], 0, 1000);
    expect(isSnapshotFresh(snap, 1000 + BRIDGE_STALE_MS)).toBe(true);
    expect(isSnapshotFresh(snap, 1000 + BRIDGE_STALE_MS + 1)).toBe(false);
    expect(isSnapshotFresh(null, 0)).toBe(false);
  });

  it('разбор сообщений отбрасывает мусор и принимает корректные ответы', () => {
    expect(parseBridgeMessage(null)).toBeNull();
    expect(parseBridgeMessage({ t: 'respond', notificationId: 5, accept: true })).toBeNull();
    expect(parseBridgeMessage({ t: 'hack' })).toBeNull();
    expect(parseBridgeMessage({ t: 'respond', notificationId: 'N1', accept: false })).toEqual({ t: 'respond', notificationId: 'N1', accept: false });
    expect(parseBridgeMessage({ t: 'hello', workerId: 'W1' })).toEqual({ t: 'hello', workerId: 'W1' });
    expect(parseBridgeMessage({ t: 'snapshot', workers: [], notifications: [], tasks: [] })).toBeNull();
  });

  it('текущий вызов инженера: неотвеченное или принятое по открытой задаче, остальное в истории', () => {
    const w = [worker('W1')];
    const sent = selectEngineerView('W1', w, [note({ status: 'SENT' })], [task({})]);
    expect(sent.current?.id).toBe('N1');
    const accepted = selectEngineerView('W1', w, [note({ status: 'ACCEPTED' })], [task({})]);
    expect(accepted.current?.status).toBe('ACCEPTED');
    const done = selectEngineerView('W1', w, [note({ status: 'ACCEPTED' })], [task({ status: 'COMPLETED' })]);
    expect(done.current).toBeUndefined();
    expect(done.history).toHaveLength(1);
    const cancelled = selectEngineerView('W1', w, [note({ status: 'CANCELLED' })], [task({})]);
    expect(cancelled.current).toBeUndefined();
  });
});

describe('мост: приоритет вызова', () => {
  it('снимок для инженера несёт приоритет, исходный приоритет и кто объявил AOG', () => {
    const aog = task({ priority: 'AOG', basePriority: 'ROUTINE', priorityLog: [{ atSimSec: 5, from: 'ROUTINE', to: 'AOG', by: 'ENGINEER', workerName: 'Иванов W1' }] });
    const [t] = buildSnapshot([worker('W1')], [aog], [note({})], 42, 1000).tasks;
    expect(t).toMatchObject({ priority: 'AOG', basePriority: 'ROUTINE', aogBy: 'ENGINEER' });
    // у вызова без AOG автора нет
    const [plain] = buildSnapshot([worker('W1')], [task({ priority: 'URGENT' })], [note({})], 42, 1000).tasks;
    expect(plain.aogBy).toBeUndefined();
  });

  it('сообщение priority разбирается, мусор и чужие уровни отбрасываются', () => {
    expect(parseBridgeMessage({ t: 'priority', workerId: 'W1', taskId: 'T1', priority: 'AOG' }))
      .toEqual({ t: 'priority', workerId: 'W1', taskId: 'T1', priority: 'AOG' });
    expect(parseBridgeMessage({ t: 'priority', workerId: 'W1', taskId: 'T1', priority: 'СРОЧНО' })).toBeNull();
    expect(parseBridgeMessage({ t: 'priority', taskId: 'T1', priority: 'AOG' })).toBeNull();
  });
});

describe('баннер о снятом вызове', () => {
  const cancelled = (over: Partial<CrewNotification> = {}) => note({ id: 'N9', status: 'CANCELLED', respondedAtSimSec: 100, closeReason: 'ложный вызов', ...over });

  it('показывается для свежего снятия, пока не нажато «Понял»', () => {
    expect(recentCancellation([cancelled()], new Set(), 130)?.id).toBe('N9');
    expect(recentCancellation([cancelled()], new Set(['N9']), 130)).toBeUndefined();
  });

  it('старше 10 минут смены, принятые и отказанные баннера не дают', () => {
    expect(recentCancellation([cancelled()], new Set(), 100 + 601)).toBeUndefined();
    expect(recentCancellation([note({ status: 'ACCEPTED', respondedAtSimSec: 100 }), note({ id: 'N2', status: 'DECLINED', respondedAtSimSec: 100 })], new Set(), 110)).toBeUndefined();
  });

  it('снимок несёт час старта смены: часы на телефоне совпадают с диспетчерской', () => {
    expect(buildSnapshot([], [], [], 0, 1000, 'SVO', 6).shiftStartHour).toBe(6);
    expect('shiftStartHour' in buildSnapshot([], [], [], 0, 1000)).toBe(false);
  });

  it('снимок несёт код комнаты (room) для связи чата и событий', () => {
    expect(buildSnapshot([], [], [], 0, 1000, undefined, undefined, null, 'K7Q2').room).toBe('K7Q2');
  });
});
