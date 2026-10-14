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
  FREE_STATIONARY: { label: 'Свободен, на базе', color: 'var(--ok)' },
  FREE_PATROLLING: { label: 'Свободен, на перроне', color: 'var(--ok)' },
  BOARDING_VEHICLE: { label: 'Садится в машину', color: 'var(--accent)' },
  IN_TRANSIT: { label: 'В пути на вызов', color: 'var(--accent)' },
  WORKING_ON_SITE: { label: 'Работает на борту', color: 'var(--warn)' },
  RETURNING_TO_BASE: { label: 'Возвращается', color: 'var(--text-3)' }
};
