export type Role = 'DISPATCHER' | 'SHIFT_LEAD';

export type RoleAction =
  | 'CREATE_CALL'
  | 'CANCEL_CALL'
  | 'MANUAL_ASSIGN'
  | 'UNASSIGN_WORKER'
  | 'CONFIGURE_SHIFT'
  | 'EDIT_FAULT_CATALOG'
  | 'EDIT_TASK_CREW'
  /** Решение MCC по дефекту: отложить по MEL, устранить, AOG — дежурный инженер MCC, у нас начальник смены */
  | 'MCC_DECISION';

export const ROLE_LABEL: Record<Role, string> = {
  DISPATCHER: 'Диспетчер',
  SHIFT_LEAD: 'Начальник смены'
};

/** Переопределение решения системы — за начальником смены; настройки (состав, параметры) доступны и диспетчеру */
const SHIFT_LEAD_ONLY: ReadonlySet<RoleAction> = new Set<RoleAction>([
  'MANUAL_ASSIGN',
  'UNASSIGN_WORKER',
  // Каталог и состав идущего вызова меняют только из кабинета начальника смены
  'EDIT_FAULT_CATALOG',
  'EDIT_TASK_CREW',
  'MCC_DECISION'
]);

export function can(role: Role, action: RoleAction): boolean {
  if (role === 'SHIFT_LEAD') return true;
  return !SHIFT_LEAD_ONLY.has(action);
}

export function deniedReason(role: Role, action: RoleAction): string | null {
  if (can(role, action)) return null;
  return `Действие доступно начальнику смены. Роль «${ROLE_LABEL[role]}» может передать его через эскалацию.`;
}
