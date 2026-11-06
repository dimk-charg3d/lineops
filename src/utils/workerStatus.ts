import type { CategoryCode, Worker } from '../types';

/** Что делает специалист категории */
export const CATEGORY_NAME: Record<CategoryCode, string> = {
  B1: 'планер и двигатели',
  B2: 'авионика',
  A: 'линейный техник'
};

/** Подпись закреплённого транспорта */
export const VEHICLE_LABEL: Record<Worker['vehicle'], string> = {
  PEDESTRIAN: 'Пешком',
  WALK: 'Пешком',
  APRON_VEHICLE: 'Спецавтомобиль',
  SHUTTLE: 'Шаттл'
};

/** Подпись и цвет статуса сотрудника — общие для диспетчерской и страницы сотрудника */
export const WORKER_STATUS: Record<Worker['status'], { label: string; color: string }> = {
  FREE_STATIONARY: { label: 'Свободен, на базе', color: 'var(--st-free)' },
  FREE_PATROLLING: { label: 'Свободен, на перроне', color: 'var(--st-free)' },
  BOARDING_VEHICLE: { label: 'Садится в машину', color: 'var(--st-transit)' },
  IN_TRANSIT: { label: 'В пути на вызов', color: 'var(--st-transit)' },
  WORKING_ON_SITE: { label: 'Работает на борту', color: 'var(--st-work)' },
  RETURNING_TO_BASE: { label: 'Возвращается', color: 'var(--st-return)' }
};

/** Статус с учётом ЧС: «Идёт в укрытие ПТО-1», «В укрытии ПТО-1» */
export function workerStatusOf(w: Pick<Worker, 'status' | 'emergencyShelter'>): { label: string; color: string } {
  if (w.emergencyShelter) {
    return w.status === 'RETURNING_TO_BASE'
      ? { label: `Идёт в укрытие ${w.emergencyShelter}`, color: 'var(--danger)' }
      : { label: `В укрытии ${w.emergencyShelter}`, color: 'var(--danger)' };
  }
  return WORKER_STATUS[w.status];
}

/**
 * Можно ли перетащить сотрудника на карте: только не занятого вызовом —
 * свободного или возвращающегося на базу (кроме машины пула, её надо сдать).
 */
export function canMoveWorker(w: Pick<Worker, 'status' | 'currentTaskId' | 'borrowedVehicleFrom' | 'emergencyShelter'>): boolean {
  // В перекличке ЧС: путь в укрытие задаёт система, перетаскивать нельзя
  if (w.currentTaskId || w.emergencyShelter) return false;
  if (w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING') return true;
  return w.status === 'RETURNING_TO_BASE' && !w.borrowedVehicleFrom;
}
