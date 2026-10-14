/**
 * Сколько ждать ответа сотрудника на вызов, прежде чем передать вызов другому.
 * Общее для ядра смены и экрана инженера (обратный отсчёт тревоги AOG).
 */
import type { TaskPriority } from '../types/index';

/** Обычный вызов: 90 сим-секунд */
export const NO_REPLY_TIMEOUT_SEC = 90;

/**
 * AOG — борт не может вылететь, каждая минута стоит денег и стыковок.
 * Без ответа за 30 сим-секунд вызов передаётся другому, а диспетчер получает
 * эскалацию.
 */
export const AOG_REPLY_TIMEOUT_SEC = 30;

export function replyTimeoutSec(priority: TaskPriority | undefined): number {
  return priority === 'AOG' ? AOG_REPLY_TIMEOUT_SEC : NO_REPLY_TIMEOUT_SEC;
}
