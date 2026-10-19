import type { TaskPriority } from '../types/index';

export const NO_REPLY_TIMEOUT_SEC = 90;

export const AOG_REPLY_TIMEOUT_SEC = 30;

export function replyTimeoutSec(priority: TaskPriority | undefined): number {
  return priority === 'AOG' ? AOG_REPLY_TIMEOUT_SEC : NO_REPLY_TIMEOUT_SEC;
}
