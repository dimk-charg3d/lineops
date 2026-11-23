import type { TaskPriority, Worker } from '../types';
import { workerStatusOf } from '../utils/workerStatus';

export const PRIORITY_LABEL: Record<TaskPriority, string> = {
  AOG: 'AOG',
  URGENT: 'Срочный',
  ROUTINE: 'Плановый'
};

export const TASK_STATUS_LABEL: Record<string, string> = {
  QUEUED: 'Не назначен',
  DISPATCHED: 'Назначен (в пути)',
  WORKING: 'В работе',
  AWAITING_CLOSE: 'Ожидает закрытия (CRS)',
  COMPLETED: 'Выполнено'
};

export function workerStatusLabel(w: Worker): string {
  if (w.offShift) return 'не на смене';
  if (w.awaitingAck) return 'не ответил';
  return workerStatusOf(w)?.label ?? w.status;
}
