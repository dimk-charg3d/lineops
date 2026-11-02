import { describe, it, expect } from 'vitest';
import { can, deniedReason, Role, RoleAction } from '../roles';

const ALL: RoleAction[] = ['CREATE_CALL', 'CANCEL_CALL', 'MANUAL_ASSIGN', 'UNASSIGN_WORKER', 'CONFIGURE_SHIFT', 'EDIT_FAULT_CATALOG', 'EDIT_TASK_CREW'];

describe('роли диспетчерской', () => {
  it('начальник смены может всё', () => {
    for (const a of ALL) expect(can('SHIFT_LEAD', a)).toBe(true);
  });

  it('диспетчер ведёт поток вызовов', () => {
    expect(can('DISPATCHER', 'CREATE_CALL')).toBe(true);
    expect(can('DISPATCHER', 'CANCEL_CALL')).toBe(true);
  });

  it('диспетчер не переопределяет решение системы и не снимает исполнителя', () => {
    expect(can('DISPATCHER', 'MANUAL_ASSIGN')).toBe(false);
    expect(can('DISPATCHER', 'UNASSIGN_WORKER')).toBe(false);
  });

  it('каталог и состав идущего вызова — только у начальника смены', () => {
    expect(can('DISPATCHER', 'EDIT_FAULT_CATALOG')).toBe(false);
    expect(can('DISPATCHER', 'EDIT_TASK_CREW')).toBe(false);
    expect(can('SHIFT_LEAD', 'EDIT_FAULT_CATALOG')).toBe(true);
    expect(can('SHIFT_LEAD', 'EDIT_TASK_CREW')).toBe(true);
  });

  it('диспетчер настраивает смену: состав и параметры', () => {
    expect(can('DISPATCHER', 'CONFIGURE_SHIFT')).toBe(true);
  });

  it('причина отказа есть ровно там, где действие запрещено', () => {
    const roles: Role[] = ['DISPATCHER', 'SHIFT_LEAD'];
    for (const r of roles) for (const a of ALL) {
      expect(deniedReason(r, a) === null).toBe(can(r, a));
    }
  });
});
