import { describe, it, expect, vi } from 'vitest';
import { ShiftScheduler } from './scheduler.mjs';

describe('ShiftScheduler (Контроль 15-мин регламента прибытия к борту)', () => {
  it('1. Не фиксирует нарушение, если бригада уже прибыла к борту (WORKING)', () => {
    const events = [];
    const alerts = [];
    const fakeHost = {
      engine: {
        getState: () => ({
          simClockSec: 1500, // 25 минут прошло от старта смены
          tasks: [
            { id: 'T_WORK', standId: '104', status: 'WORKING', createdAtSimSec: 0, withinSla: true, maxEtaMinutes: 8 }
          ]
        })
      },
      store: {
        addEvent: (...args) => events.push(args)
      },
      broadcastAlert: (msg) => alerts.push(msg)
    };

    const scheduler = new ShiftScheduler({ host: fakeHost, now: () => 1000, slaThresholdSec: 900 });
    scheduler.audit();

    expect(events.length).toBe(0);
    expect(alerts.length).toBe(0);
  });

  it('2. Фиксирует нарушение SLA прибытия, если заявка в QUEUED/DISPATCHED дольше 900 с', () => {
    const events = [];
    const alerts = [];
    const fakeHost = {
      engine: {
        getState: () => ({
          simClockSec: 1000, // 1000 с прошло
          tasks: [
            { id: 'T_DELAYED', standId: '105', status: 'DISPATCHED', createdAtSimSec: 50, withinSla: true, maxEtaMinutes: 16 }
          ]
        })
      },
      store: {
        addEvent: (ts, actor, type, data) => events.push({ ts, actor, type, data })
      },
      broadcastAlert: (msg) => alerts.push(msg)
    };

    const scheduler = new ShiftScheduler({ host: fakeHost, now: () => 1000, slaThresholdSec: 900 });
    scheduler.audit();

    expect(events.length).toBe(1);
    expect(events[0].type).toBe('sla_breach');
    expect(events[0].data.taskId).toBe('T_DELAYED');
    expect(events[0].data.elapsedSec).toBe(950);
    expect(alerts.length).toBe(1);
    expect(alerts[0].t).toBe('sla_breach');

    // Повторный вызов audit() не должен дублировать алерт
    scheduler.audit();
    expect(events.length).toBe(1);
    expect(alerts.length).toBe(1);
  });

  it('3. Фиксирует нарушение SLA, если движок пометил withinSla=false (ETA > 15 мин)', () => {
    const events = [];
    const alerts = [];
    const fakeHost = {
      engine: {
        getState: () => ({
          simClockSec: 200,
          tasks: [
            { id: 'T_FAR', standId: '302', status: 'DISPATCHED', createdAtSimSec: 100, withinSla: false, maxEtaMinutes: 18 }
          ]
        })
      },
      store: {
        addEvent: (ts, actor, type, data) => events.push({ ts, actor, type, data })
      },
      broadcastAlert: (msg) => alerts.push(msg)
    };

    const scheduler = new ShiftScheduler({ host: fakeHost, now: () => 2000, slaThresholdSec: 900 });
    scheduler.audit();

    expect(events.length).toBe(1);
    expect(events[0].type).toBe('sla_breach');
    expect(events[0].data.reason).toBe('eta_exceeded');
  });
});
