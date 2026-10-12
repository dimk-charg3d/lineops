/**
 * ============================================================================
 * РОЛИ ДИСПЕТЧЕРСКОЙ (ROLES)
 * ----------------------------------------------------------------------------
 * Две роли рабочего места и перечень действий, которые им разрешены.
 * Модуль не знает про React: правило одно и то же для кнопок, подсказок и тестов.
 *
 *   DISPATCHER  — ведёт поток вызовов: регистрирует и отменяет вызовы,
 *                 видит эскалации, но решение системы не переопределяет.
 *   SHIFT_LEAD  — начальник смены: всё, что диспетчер, плюс переопределение
 *                 решения системы, снятие исполнителя, настройка смены.
 *
 * Роль инженера — отдельный экран «Телефон инженера» (/engineer), в
 * диспетчерской он не работает.
 * ============================================================================
 */

export type Role = 'DISPATCHER' | 'SHIFT_LEAD';

export type RoleAction =
  | 'CREATE_CALL'
  | 'CANCEL_CALL'
  | 'MANUAL_ASSIGN'
  | 'UNASSIGN_WORKER'
  | 'CONFIGURE_SHIFT';

export const ROLE_LABEL: Record<Role, string> = {
  DISPATCHER: 'Диспетчер',
  SHIFT_LEAD: 'Начальник смены'
};

const SHIFT_LEAD_ONLY: ReadonlySet<RoleAction> = new Set<RoleAction>([
  'MANUAL_ASSIGN',
  'UNASSIGN_WORKER',
  'CONFIGURE_SHIFT'
]);

/** Разрешено ли роли действие */
export function can(role: Role, action: RoleAction): boolean {
  if (role === 'SHIFT_LEAD') return true;
  return !SHIFT_LEAD_ONLY.has(action);
}

/** Почему действие недоступно — текст для подсказки; null, если доступно */
export function deniedReason(role: Role, action: RoleAction): string | null {
  if (can(role, action)) return null;
  return `Действие доступно начальнику смены. Роль «${ROLE_LABEL[role]}» может передать его через эскалацию.`;
}
