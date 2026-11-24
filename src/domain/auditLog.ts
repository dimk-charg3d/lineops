/**
 * Доменный журнал событий (Критерий 22 ТЗ).
 * Обеспечивает строго русскоязычный экспорт журнала событий с точностью до миллисекунды,
 * неизменяемость и соответствие перечню событий п. 3.2.
 */

export const AUDIT_EVENT_RU: Record<string, string> = {
  // События п. 3.2 ТЗ
  route_recalculated: 'Пересчёт маршрута',
  route_via_stops: 'Маршрут через промежуточные точки (2 точки)',
  data_discrepancy: 'Рассогласование данных (п. 6.2.1)',
  process_anomaly: 'Аномалия процесса (п. 6.2.1)',
  sla_risk_warning: 'Предупреждение риска SLA',
  sla_breached: 'Нарушение норматива SLA',
  gps_lost: 'Потеря сигнала GPS',
  gps_recovered: 'Восстановление сигнала GPS',
  fsm_transition_blocked: 'Блокировка перехода FSM',
  track_fix: 'Приём геопозиции',
  track_error: 'Ошибка приёма данных',
  candidates_computed: 'Расчёт кандидатов',
  candidate_list: 'Формирование списка кандидатов',
  DECISION: 'Назначение исполнителя',
  CREATE_CALL: 'Создание вызова',
  RESPOND: 'Принятие наряда',
  WITHDRAW: 'Снятие исполнителя',
  SUBMIT_REQUEST: 'Регистрация замечания',
  REJECT_REQUEST: 'Отклонение замечания',
  CANCEL_CALL: 'Отмена вызова',
  SET_PRIORITY: 'Смена приоритета',
  MANUAL_ASSIGN: 'Ручное назначение',
  APPROVE_CREW: 'Утверждение бригады',
  UNASSIGN: 'Снятие исполнителя',
  CASCADE_DECISION: 'Каскадное решение',
  MCC_DECISION: 'Решение MCC',
  MCC_FINDING: 'Результат осмотра',
  FINISH_WORK: 'Завершение работ',
  APPROVE_COMPLETION: 'Оформление CRS',
  REJECT_COMPLETION: 'Отклонение закрытия',
  DECLARE_EMERGENCY: 'Объявление ЧС',
  CLEAR_EMERGENCY: 'Отбой ЧС',
  EMERGENCY_ACK: 'Подтверждение ЧС',
  ADD_CLOSURE: 'Закрытие участка аэродрома',
  CLEAR_CLOSURE: 'Открытие участка аэродрома',
  login: 'Вход в систему',
  login_failed: 'Ошибка авторизации',
  connect: 'Подключение устройства',
  disconnect: 'Отключение устройства',
  command_rejected: 'Команда отклонена',
  command_failed: 'Сбой выполнения команды',
  shift_started: 'Запуск смены',
  shift_resumed: 'Возобновление смены',
  room_opened: 'Открытие смены',
  room_closed: 'Закрытие смены'
};

export const AUDIT_KIND_RU: Record<string, string> = {
  command: 'Команда',
  decision: 'Решение назначения',
  event: 'Служебное событие'
};

export const AUDIT_ROLE_RU: Record<string, string> = {
  DISPATCHER: 'Диспетчер',
  SHIFT_LEAD: 'Начальник смены',
  ENGINEER: 'Инженер',
  REPORTER: 'Заявитель'
};

export function ruEventType(type: string): string {
  return AUDIT_EVENT_RU[type] || type;
}

export function ruEventKind(kind: string): string {
  return AUDIT_KIND_RU[kind] || kind;
}

export function ruEventRole(role?: string): string {
  return role ? (AUDIT_ROLE_RU[role] || role) : '';
}

export { exportAuditLogToCsv } from '../services/odsExport';
export type { AuditLogRow } from '../services/odsExport';
