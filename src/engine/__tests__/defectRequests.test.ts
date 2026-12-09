import { describe, expect, it } from 'vitest';
import { ShiftEngine } from '../ShiftEngine';
import { suggestFaults, FAULT_CATALOG, filterFaults, setCustomFaults } from '../../constants/faultCatalog';
import { buildCallTask } from '../../services/callFactory';

const engine = () => {
  const e = new ShiftEngine({ now: () => 0, rand: () => 0.5, airfieldMode: 'SVO' });
  e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
  return e;
};

describe('заявка о неисправности извне', () => {
  const submit = (e: ShiftEngine) => {
    const stand = e.getStands()[0];
    e.dispatch({ type: 'SUBMIT_REQUEST', request: { id: 'R1', source: 'PILOT', standId: stand.id, standLabel: stand.label, text: 'Запах гари в кабине' } });
    return stand;
  };

  it('заявка не создаёт вызов и не трогает инженеров: сначала разбор диспетчером', () => {
    const e = engine();
    submit(e);
    const s = e.getState();
    expect(s.requests).toMatchObject([{ id: 'R1', status: 'NEW' }]);
    expect(s.tasks).toHaveLength(0);
    expect(s.notifications).toHaveLength(0);
  });

  it('принятая заявка становится вызовом со ссылкой на неё, повторно не принимается', () => {
    const e = engine();
    const stand = submit(e);
    const task = buildCallTask({ id: 'T1', stand, faultId: FAULT_CATALOG[0].id })!;
    e.dispatch({ type: 'CREATE_CALL', task: { ...task, requestId: 'R1' } });
    e.dispatch({ type: 'CREATE_CALL', task: { ...task, id: 'T2', requestId: 'R1' } });
    const s = e.getState();
    expect(s.requests[0]).toMatchObject({ status: 'ACCEPTED', taskId: 'T1' });
    expect(s.tasks.map(t => t.id)).toEqual(['T1']);
    expect(s.tasks[0].requestId).toBe('R1');
  });

  it('отклонённая заявка хранит причину и не создаёт вызов', () => {
    const e = engine();
    submit(e);
    e.dispatch({ type: 'REJECT_REQUEST', requestId: 'R1', reason: 'Дубль' });
    expect(e.getState().requests[0]).toMatchObject({ status: 'REJECTED', rejectReason: 'Дубль' });
    expect(e.getState().tasks).toHaveLength(0);
  });

  it('заявка переживает сохранение смены', () => {
    const e = engine();
    submit(e);
    expect(ShiftEngine.restore(e.snapshot()).getState().requests[0].id).toBe('R1');
  });
});

describe('неисправность вне каталога', () => {
  it('вызов со своим описанием: глава ATA и допуск заданы, вызов назначается как обычный', () => {
    const e = engine();
    const task = buildCallTask({ id: 'F1', stand: e.getStands()[0], freeText: { name: 'Стук в районе люка', ata: '52', categoryCode: 'B1' } })!;
    expect(task).toMatchObject({ defectLabel: 'Стук в районе люка', ata: '52', categoryCode: 'B1', categoryLabel: 'ATA 52', priority: 'URGENT', part: null });
    expect(task.faultId).toBeUndefined();
    expect(task.requiredCrew).toEqual([{ categoryCode: 'B1', count: 1 }]);
    e.dispatch({ type: 'CREATE_CALL', task });
    expect(e.getState().tasks[0].crew.length).toBeGreaterThan(0);
  });

  it('подсказка из каталога находит неисправность по части слов длинной фразы', () => {
    const hits = suggestFaults('на стоянке заметили течь гидрожидкости под крылом');
    expect(hits[0].ata).toBe('29');
    expect(suggestFaults('')).toEqual([]);
  });
});

describe('новый тип неисправности', () => {
  it('добавляется один раз, ищется в каталоге и подставляется в вызов', () => {
    const e = engine();
    e.dispatch({ type: 'ADD_FAULT_TYPE', name: 'Стук в районе грузового люка', ata: '52', category: 'B1' });
    e.dispatch({ type: 'ADD_FAULT_TYPE', name: 'стук в районе грузового люка ', ata: '52', category: 'B1' });
    const list = e.getState().customFaults;
    expect(list).toHaveLength(1);
    setCustomFaults(list);
    try {
      expect(filterFaults('грузового люка стук')[0].id).toBe(list[0].id);
      const task = buildCallTask({ id: 'C', stand: e.getStands()[0], faultId: list[0].id })!;
      expect(task).toMatchObject({ defectLabel: 'Стук в районе грузового люка', ata: '52', categoryCode: 'B1', requiredCrew: [{ categoryCode: 'B1', count: 1 }] });
      expect(ShiftEngine.restore(e.snapshot()).getState().customFaults).toEqual(list);
    } finally {
      setCustomFaults([]);
    }
  });
});
