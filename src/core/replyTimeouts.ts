import type { TaskPriority } from '../types/index';
import { getRegulation } from '../services/regulation';

export const NO_REPLY_TIMEOUT_SEC = 180;

export const AOG_REPLY_TIMEOUT_SEC = 60;

/** Значения по умолчанию выше; диспетчер меняет их в регламенте */
export function replyTimeoutSec(priority: TaskPriority | undefined): number {
  const reg = getRegulation();
  return priority === 'AOG' ? reg.aogReplySec : reg.replySec;
}
