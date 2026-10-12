/**
 * ============================================================================
 * ДОПУСК СОТРУДНИКА К РАБОТАМ НА КОНКРЕТНОМ ВОЗДУШНОМ СУДНЕ
 * ----------------------------------------------------------------------------
 * Единая точка истины для вопроса «может ли этот сотрудник работать на этом борту».
 * Раньше проверка категории была размазана по пяти файлам; теперь все они
 * вызывают `canServe` / `evaluateWorker` отсюда.
 *
 * Проверка состоит из трёх независимых условий:
 *   1. категория свидетельства подходит под слот (B1 ≠ B2; на слот Cat A годится любой);
 *   2. тип ВС входит в допуск (type rating) сотрудника;
 *   3. срок действия отметки не истёк на дату вызова.
 *
 * Допуск на тип и срок — необязательны: у сотрудника без `ratings` нет ограничений
 * по типам ВС. Это сохраняет совместимость с прежними данными и тестами.
 *
 * Модуль не зависит от React и не знает о симуляции.
 * ============================================================================
 */

import type { CategoryCode, Worker } from '../types/index';

/** Допуск сотрудника на группу типов ВС с общим сроком действия отметки */
export interface AircraftRating {
  /** Точные названия типов ВС, на которые есть допуск (как в `Stand.aircraftType`) */
  aircraftTypes: string[];
  /** Дата окончания действия отметки, ISO (YYYY-MM-DD), включительно */
  validUntil: string;
}

/** Условная «сегодняшняя» дата симуляции: нужна для воспроизводимости тестов и отчётов */
export const SIM_TODAY = '2026-10-12';

/** Подкатегория типа ВС по ФАП-147 (упрощённо) */
export type AircraftGroup = 'NARROW' | 'WIDE' | 'REGIONAL';

export const AIRCRAFT_GROUP_LABEL: Record<AircraftGroup, string> = {
  NARROW: 'узкофюзеляжные',
  WIDE: 'широкофюзеляжные',
  REGIONAL: 'региональные'
};

/** Типы ВС, встречающиеся на схемах (SVO и шаблоны полигона), по группам */
export const AIRCRAFT_TYPES_BY_GROUP: Record<AircraftGroup, string[]> = {
  NARROW: ['Airbus A320-200', 'Airbus A320neo', 'Airbus A321-200', 'Airbus A321neo', 'Boeing 737-800'],
  WIDE: ['Boeing 777-300ER', 'Airbus A330-300', 'Airbus A350-900'],
  REGIONAL: ['Superjet 100']
};

const GROUP_BY_TYPE: Record<string, AircraftGroup> = {};
for (const group of Object.keys(AIRCRAFT_TYPES_BY_GROUP) as AircraftGroup[]) {
  for (const type of AIRCRAFT_TYPES_BY_GROUP[group]) GROUP_BY_TYPE[type] = group;
}

/** Группа типа ВС; null для неизвестного типа (тогда допуск по типу не применяется) */
export function aircraftGroupOf(aircraftType: string | undefined): AircraftGroup | null {
  if (!aircraftType) return null;
  return GROUP_BY_TYPE[aircraftType] ?? null;
}

/** Код причины отказа в допуске */
export type DenialCode = 'WRONG_CATEGORY' | 'NO_TYPE_RATING' | 'EXPIRED';

export type QualificationVerdict =
  | { ok: true }
  | { ok: false; code: DenialCode; reason: string };

/**
 * Категория слота: B1 и B2 строго разделены (механик B1 не работает с авионикой B2),
 * на слот линейного техника Cat A допускается любой специалист.
 */
export function categoryAllows(required: CategoryCode, workerCat: CategoryCode): boolean {
  return required === workerCat || required === 'A';
}

export interface ServeRequest {
  /** Категория слота */
  cat: CategoryCode;
  /** Тип ВС на стоянке; пусто — проверка по типу не применяется */
  aircraftType?: string;
  /** Дата вызова ISO; по умолчанию `SIM_TODAY` */
  onDate?: string;
}

/**
 * Полная проверка допуска с причиной отказа.
 * Из нескольких неудач выбирается самая «близкая»: так диспетчер видит, что сотрудник
 * почти подходил (просрочка), а не просто «не подходит».
 */
export function evaluateWorker(worker: Pick<Worker, 'categoryCode' | 'ratings'>, req: ServeRequest): QualificationVerdict {
  if (!categoryAllows(req.cat, worker.categoryCode)) {
    return { ok: false, code: 'WRONG_CATEGORY', reason: `нет отметки ${req.cat}` };
  }
  const ratings = worker.ratings;
  // Нет данных о допусках или тип ВС неизвестен — ограничений нет.
  if (!ratings || ratings.length === 0 || !req.aircraftType) return { ok: true };

  const onDate = req.onDate ?? SIM_TODAY;
  let expiredOn: string | null = null;
  for (const rating of ratings) {
    if (!rating.aircraftTypes.includes(req.aircraftType)) continue;
    if (rating.validUntil >= onDate) return { ok: true };
    if (!expiredOn || rating.validUntil > expiredOn) expiredOn = rating.validUntil;
  }
  if (expiredOn) {
    return {
      ok: false,
      code: 'EXPIRED',
      reason: `отметка ${worker.categoryCode} на ${req.aircraftType} истекла ${expiredOn}`
    };
  }
  return {
    ok: false,
    code: 'NO_TYPE_RATING',
    reason: `отметка ${worker.categoryCode} есть, но без допуска на ${req.aircraftType}`
  };
}

/** Короткая проверка «можно ли назначить» без причины */
export function canServe(
  worker: Pick<Worker, 'categoryCode' | 'ratings'>,
  cat: CategoryCode,
  aircraftType?: string,
  onDate?: string
): boolean {
  return evaluateWorker(worker, { cat, aircraftType, onDate }).ok;
}

/**
 * Детерминированный набор допусков для демо-смены.
 * Нужен, чтобы в интерактивной симуляции допуски были видны, а результаты
 * не зависели от случайности. `index` — порядковый номер сотрудника в смене.
 *
 *  - все: узкофюзеляжные и региональные до 2027-06-30;
 *  - каждый 3-й: добавлены широкофюзеляжные;
 *  - каждый 7-й: допуск на широкофюзеляжные просрочен (истёк 2026-09-30);
 *  - каждый 5-й: без допуска на региональные (SSJ).
 */
export function demoRatingsFor(index: number): AircraftRating[] {
  const valid = '2027-06-30';
  const narrow = [...AIRCRAFT_TYPES_BY_GROUP.NARROW];
  const regional = index % 5 === 4 ? [] : [...AIRCRAFT_TYPES_BY_GROUP.REGIONAL];
  const ratings: AircraftRating[] = [{ aircraftTypes: [...narrow, ...regional], validUntil: valid }];
  if (index % 3 === 0) {
    ratings.push({
      aircraftTypes: [...AIRCRAFT_TYPES_BY_GROUP.WIDE],
      validUntil: index % 7 === 0 ? '2026-09-30' : valid
    });
  }
  return ratings;
}
