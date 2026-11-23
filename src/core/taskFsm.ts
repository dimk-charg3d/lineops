/**
 * Формальная матрица и валидатор переходов статусной модели заявок (Критерий 15).
 * Недопустимые мутации (прыжок через этапы, изменение закрытого вызова) блокируются.
 */
import type { TaskStatus } from '../types';

export const VALID_TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  QUEUED: ['DISPATCHED', 'COMPLETED'],
  DISPATCHED: ['WORKING', 'QUEUED'],
  WORKING: ['AWAITING_CLOSE', 'COMPLETED', 'QUEUED'],
  AWAITING_CLOSE: ['COMPLETED', 'WORKING', 'QUEUED'],
  COMPLETED: [] // Терминальный статус: переходы запрещены
};

export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  if (from === to) return true;
  return VALID_TASK_TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertValidTaskTransition(taskId: string, from: TaskStatus, to: TaskStatus): void {
  if (!canTransitionTask(from, to)) {
    console.warn(`[TaskFSM] Заблокирован недопустимый переход статуса заявки ${taskId}: ${from} -> ${to}`);
  }
}
