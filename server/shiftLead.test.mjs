import { describe, expect, it, afterEach } from 'vitest';
import { openStore } from './store.mjs';
import { ShiftHost, ROLES } from './host.mjs';
import { ShiftEngine } from '../src/engine/ShiftEngine';
import { buildCallTask } from '../src/services/callFactory';

const make = store => new ShiftHost({ store, createEngine: () => new ShiftEngine({ now: () => 0, rand: () => 0.5 }), restoreEngine: s => ShiftEngine.restore(s, { now: () => 0, rand: () => 0.5 }) });

const client = (role, login, acks) => ({ role, login, workerId: null, send: m => { if (m.t === 'ack') acks.push(m); } });

describe('кабинет начальника смены: права и каталог смены', () => {
  let hosts = [];
  afterEach(() => { hosts.forEach(h => h.stop()); hosts = []; });

  it('диспетчер получает shift_lead_only на новых командах, начальник — выполняет', () => {
    const store = openStore();
    const host = make(store);
    hosts.push(host);
    const acks = [];
    const desk = client(ROLES.DISPATCHER, 'dispatcher', acks);
    const lead = client(ROLES.SHIFT_LEAD, 'chief', acks);
    host.addClient(desk);
    host.addClient(lead);
    const faultId = 'fault_chip_detector';

    host.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'SET_FAULT_CATALOG', faultId, patch: { workSec: 900 } } });
    host.onMessage(desk, { t: 'cmd', id: 2, cmd: { type: 'SET_TASK_REQUIRED_CREW', taskId: 'T', requiredCrew: [{ categoryCode: 'A', count: 1 }] } });
    host.onMessage(desk, { t: 'cmd', id: 3, cmd: { type: 'ADD_FAULT', fault: { id: 'custom_x', name: 'Свой дефект', ata: '52', category: 'A', priority: 'URGENT', requiredCrew: [{ categoryCode: 'A', count: 1 }], workSec: 600 } } });
    expect(acks.find(a => a.id === 1)).toMatchObject({ ok: false, error: 'shift_lead_only' });
    expect(acks.find(a => a.id === 2)).toMatchObject({ ok: false, error: 'shift_lead_only' });
    expect(acks.find(a => a.id === 3)).toMatchObject({ ok: false, error: 'shift_lead_only' });

    host.onMessage(lead, { t: 'cmd', id: 4, cmd: { type: 'SET_FAULT_CATALOG', faultId, patch: { workSec: 900 } } });
    expect(acks.find(a => a.id === 4)).toMatchObject({ ok: true });
    expect(host.engine.getState().faultCatalog.overrides[faultId]).toMatchObject({ workSec: 900 });
    expect(store.listEvents({ limit: 20 }).filter(e => e.type === 'command_rejected').length).toBeGreaterThanOrEqual(3);
  });

  it('смены в одном процессе не делят каталог и регламент', () => {
    const store = openStore();
    const a = make(store), b = make(store);
    hosts.push(a, b);
    const acks = [];
    const lead = client(ROLES.SHIFT_LEAD, 'chief', acks);
    a.addClient(lead);
    a.onMessage(lead, { t: 'cmd', id: 1, cmd: { type: 'SET_FAULT_CATALOG', faultId: 'fault_chip_detector', patch: { requiredCrew: [{ categoryCode: 'B2', count: 2 }] } } });
    a.onMessage(lead, { t: 'cmd', id: 2, cmd: { type: 'SET_REGULATION', regulation: { slaMinutes: 25 } } });

    expect(a.engine.getState().faultCatalog.overrides.fault_chip_detector.requiredCrew).toEqual([{ categoryCode: 'B2', count: 2 }]);
    expect(a.engine.getState().regulation.slaMinutes).toBe(25);
    expect(b.engine.getState().faultCatalog.overrides).toEqual({});
    expect(b.engine.getState().regulation.slaMinutes).toBe(15);
  });

  it('парк по автопаркам меняет только свою смену и не отбирает занятые машины', () => {
    const store = openStore();
    const a = make(store), b = make(store);
    hosts.push(a, b);
    const acks = [];
    const desk = client(ROLES.DISPATCHER, 'dispatcher', acks);
    const lead = client(ROLES.SHIFT_LEAD, 'chief', acks);
    a.addClient(desk); a.addClient(lead);
    const parking = a.engine.getState().vehiclePool[0];
    a.onMessage(desk, { t: 'cmd', id: 1, cmd: { type: 'SET_VEHICLE_PARK', parkings: [{ id: parking.id, capacity: 1 }] } });
    expect(acks.find(x => x.id === 1)).toMatchObject({ ok: false, error: 'shift_lead_only' });
    a.onMessage(lead, { t: 'cmd', id: 2, cmd: { type: 'SET_VEHICLE_PARK', parkings: [{ id: parking.id, capacity: 12, kinds: { LIFT: 3 } }] } });
    expect(acks.find(x => x.id === 2)).toMatchObject({ ok: true });
    expect(a.engine.getState().vehiclePool[0]).toMatchObject({ id: parking.id, capacity: 12, kindsCapacity: { LIFT: 3 } });
    expect(b.engine.getState().vehiclePool[0].capacity).toBe(parking.capacity);
  });

  it('вызов, созданный после правки, получает новый состав от команды до назначения', () => {
    const store = openStore();
    const host = make(store);
    hosts.push(host);
    const acks = [];
    const lead = client(ROLES.SHIFT_LEAD, 'chief', acks);
    host.addClient(lead);
    host.onMessage(lead, {
      t: 'cmd', id: 1,
      cmd: { type: 'SET_FAULT_CATALOG', faultId: 'fault_chip_detector', patch: { requiredCrew: [{ categoryCode: 'B1', count: 2 }, { categoryCode: 'B2', count: 1 }] } }
    });
    const state = host.engine.getState();
    const task = buildCallTask({
      id: 'T-AFTER', stand: host.engine.getStands()[0], faultId: 'fault_chip_detector',
      catalog: state.faultCatalog, regulation: state.regulation
    });
    // Автоматическое назначение: проверяем состав бригады, а не ожидание одобрения полуавтомата.
    host.engine.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
    host.onMessage(lead, { t: 'cmd', id: 2, cmd: { type: 'CREATE_CALL', task } });
    const call = host.engine.getState().tasks.find(t => t.id === 'T-AFTER');
    expect(acks.find(a => a.id === 2)).toMatchObject({ ok: true });
    expect(call.requiredCrew).toEqual([{ categoryCode: 'B1', count: 2 }, { categoryCode: 'B2', count: 1 }]);
    expect(call.crew).toHaveLength(3);
  });
});
