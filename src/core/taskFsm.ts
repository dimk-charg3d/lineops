/**
 * Формальная матрица и валидатор переходов статусной модели заявок (Критерий 15 ТЗ).
 * Недопустимые мутации (прыжок через этапы, снятие без подтверждения старшего) блокируются.
 */
import type { TaskStatus } from '../types';

export const VALID_TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  // Заявка из очереди не может сразу стать завершённой — только назначена
  QUEUED: ['DISPATCHED'],
  DISPATCHED: ['WORKING', 'QUEUED'],
  // Снятие после статуса «В работе» требует решения начальника смены
  WORKING: ['AWAITING_CLOSE', 'COMPLETED', 'QUEUED'],
  AWAITING_CLOSE: ['COMPLETED', 'WORKING'],
  COMPLETED: [] // Терминальный статус: переходы запрещены
};

export interface TaskTransitionVerdict {
  allowed: boolean;
  reason?: string;
}

export function canTransitionTask(from: TaskStatus, to: TaskStatus, isShiftLead = false): boolean {
  return checkTaskTransition(from, to, isShiftLead).allowed;
}

export function checkTaskTransition(from: TaskStatus, to: TaskStatus, isShiftLead = false): TaskTransitionVerdict {
  if (from === to) return { allowed: true };
  const allowed = VALID_TASK_TRANSITIONS[from];
  if (!allowed || !allowed.includes(to)) {
    return {
      allowed: false,
      reason: `Прыжок из статуса «${from}» в «${to}» запрещён статусной моделью (п. 15 ТЗ). Необходимы последовательные этапы.`
    };
  }
  if (from === 'WORKING' && to === 'QUEUED' && !isShiftLead) {
    return {
      allowed: false,
      reason: `Снятие исполнителя после перехода в статус «В работе» допускается только решением начальника смены (п. 15 ТЗ).`
    };
  }
  return { allowed: true };
}

export function assertValidTaskTransition(taskId: string, from: TaskStatus, to: TaskStatus, isShiftLead = false): void {
  const res = checkTaskTransition(from, to, isShiftLead);
  if (!res.allowed) {
    console.warn(`[TaskFSM] Заблокирован недопустимый переход статуса заявки ${taskId}: ${from} -> ${to}. Причина: ${res.reason}`);
    throw new Error(`[TaskFSM] ${taskId}: ${res.reason}`);
  }
}
