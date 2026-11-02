import type { TaskPriority, Worker } from '../types';
import { WORKER_STATUS } from '../utils/workerStatus';

export const PRIORITY_LABEL: Record<TaskPriority, string> = {
  AOG: 'AOG',
  URGENT: 'Срочный',
  ROUTINE: 'Плановый'
};

export const TASK_STATUS_LABEL: Record<string, string> = {
  QUEUED: 'Ждёт бригаду',
  DISPATCHED: 'Бригада в пути',
  WORKING: 'Работы у борта',
  COMPLETED: 'Завершён'
};

export function workerStatusLabel(w: Worker): string {
  if (w.offShift) return 'не на смене';
  if (w.awaitingAck) return 'не ответил';
  return WORKER_STATUS[w.status]?.label ?? w.status;
}
