import { describe, expect, it } from 'vitest';
import { ShiftEngine } from '../ShiftEngine';
import { buildCallTask } from '../../services/callFactory';
import { FAULT_CATALOG, faultsOf, setFaultCatalog } from '../../constants/faultCatalog';

const engine = () => {
  const e = new ShiftEngine({ now: () => 0, rand: () => 0.5, airfieldMode: 'SVO' });
  e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
  return e;
};
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('каталог неисправностей как данные смены', () => {
  it('правка состава бригады переживает снимок и назначение нового вызова', () => {
    const e = engine();
    const faultId = 'fault_chip_detector';
    e.dispatch({
      type: 'SET_FAULT_CATALOG',
      faultId,
      patch: { requiredCrew: [{ categoryCode: 'B1', count: 2 }, { categoryCode: 'B2', count: 1 }], workSec: 900 }
    });
    const state = e.getState();
    expect(state.faultCatalog.overrides[faultId]).toMatchObject({ workSec: 900 });

    const restored = ShiftEngine.restore(clone(e.snapshot()));
    expect(restored.getState().faultCatalog.overrides[faultId]).toMatchObject({ workSec: 900 });

    // Так форма и бот получают действующий каталог смены
    setFaultCatalog(state.faultCatalog);
    try {
      const task = buildCallTask({ id: 'T-NEW', stand: e.getStands()[0], faultId, catalog: state.faultCatalog, regulation: state.regulation })!;
      expect(task.requiredCrew).toEqual([{ categoryCode: 'B1', count: 2 }, { categoryCode: 'B2', count: 1 }]);
      expect(task.targetWorkSec).toBe(225);
      e.dispatch({ type: 'CREATE_CALL', task });
      const call = e.getState().tasks.find(t => t.id === 'T-NEW')!;
      expect(call.crew).toHaveLength(3);
      expect(call.crew.every(m => m.categoryCode === 'B1' || m.categoryCode === 'B2')).toBe(true);
    } finally {
      setFaultCatalog({ overrides: {}, custom: [] });
    }
  });

  it('добавленный тип, скрытие и сброс действуют только на свою смену', () => {
    const a = engine();
    const b = engine();
    a.dispatch({
      type: 'ADD_FAULT',
      fault: {
        id: 'custom_floor', name: 'Стук в районе грузового люка', ata: '52', category: 'B1',
        specialization: 'авиатехник', priority: 'URGENT', requiredCrew: [{ categoryCode: 'B1', count: 1 }],
        workSec: 600, part: null, action: 'Осмотр люка.', keywords: 'люк стук'
      }
    });
    a.dispatch({ type: 'REMOVE_FAULT', faultId: 'fault_chip_detector' });

    const sa = a.getState();
    const sb = b.getState();
    expect(sa.faultCatalog.custom.map(f => f.id)).toContain('custom_floor');
    expect(faultsOf(sa.faultCatalog).some(f => f.id === 'fault_chip_detector')).toBe(false);
    expect(sb.faultCatalog.custom).toHaveLength(0);
    expect(faultsOf(sb.faultCatalog).some(f => f.id === 'fault_chip_detector')).toBe(true);
    expect(FAULT_CATALOG.some(f => f.id === 'fault_chip_detector')).toBe(true);

    a.dispatch({ type: 'RESET_FAULT_CATALOG' });
    expect(a.getState().faultCatalog).toEqual({ overrides: {}, custom: [] });
    b.dispatch({ type: 'RESET_FAULT_CATALOG' });
    expect(faultsOf(b.getState().faultCatalog).length).toBe(FAULT_CATALOG.length);
  });

  it('старый снимок без нового поля поднимается: добавленные типы не теряются', () => {
    const e = engine();
    const snap = clone(e.snapshot());
    const legacy = snap.state as unknown as Record<string, unknown>;
    delete legacy.faultCatalog;
    legacy.customFaults = [{ id: 'custom_old', name: 'Старый тип', ata: '52', category: 'A' }];
    const state = ShiftEngine.restore(snap).getState();
    expect(state.customFaults).toEqual([{ id: 'custom_old', name: 'Старый тип', ata: '52', category: 'A' }]);
    expect(state.faultCatalog.custom[0]).toMatchObject({ id: 'custom_old', name: 'Старый тип', category: 'A' });
  });

  it('едущую бригаду можно усилить свободным исполнителем', () => {
    const e = engine();
    const task = buildCallTask({ id: 'T-MORE', stand: e.getStands()[0], faultId: 'fault_engine_cowling_latch' })!;
    e.dispatch({ type: 'CREATE_CALL', task });
    const before = e.getState().tasks.find(t => t.id === 'T-MORE')!;
    expect(before.status).toBe('DISPATCHED');
    const busy = new Set(before.crew.map(m => m.workerId));
    const free = e.getState().workers.find(w => !busy.has(w.id) && !w.offShift && (w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING'))!;
    e.dispatch({ type: 'MANUAL_ASSIGN', taskId: 'T-MORE', workerId: free.id, reason: 'усиление' });
    const after = e.getState().tasks.find(t => t.id === 'T-MORE')!;
    expect(after.status).toBe('DISPATCHED');
    expect(after.crew).toHaveLength(before.crew.length + 1);
    expect(after.crew.some(m => m.workerId === free.id)).toBe(true);
    expect(e.getState().workers.find(w => w.id === free.id)?.currentTaskId).toBe('T-MORE');
  });

  it('состав идущего вызова меняется только явно; работы у борта не пересобираются молча', () => {
    const e = engine();
    const task = buildCallTask({ id: 'T-RUN', stand: e.getStands()[0], faultId: 'fault_chip_detector' })!;
    e.dispatch({ type: 'CREATE_CALL', task });
    const before = e.getState().tasks[0];
    e.dispatch({ type: 'SET_TASK_REQUIRED_CREW', taskId: 'T-RUN', requiredCrew: [{ categoryCode: 'A', count: 2 }] });
    const after = e.getState().tasks[0];
    expect(after.requiredCrew).toEqual([{ categoryCode: 'A', count: 2 }]);
    expect(after.crew.map(m => m.workerId)).toEqual(before.crew.map(m => m.workerId));
    expect(after.waitingReason).toMatch(/бригада в пути продолжает/i);
  });
});
