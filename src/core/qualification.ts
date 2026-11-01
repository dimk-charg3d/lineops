import type { CategoryCode, Worker } from '../types/index';

export interface AircraftRating {

  aircraftTypes: string[];

  validUntil: string;
}

export const SIM_TODAY = '2026-10-12';

export type AircraftGroup = 'NARROW' | 'WIDE' | 'REGIONAL';

export const AIRCRAFT_GROUP_LABEL: Record<AircraftGroup, string> = {
  NARROW: 'узкофюзеляжные',
  WIDE: 'широкофюзеляжные',
  REGIONAL: 'региональные'
};

export const AIRCRAFT_TYPES_BY_GROUP: Record<AircraftGroup, string[]> = {
  NARROW: ['Airbus A320-200', 'Airbus A320neo', 'Airbus A321-200', 'Airbus A321neo', 'Boeing 737-800', 'МС-21-300', 'Airbus A220-300', 'Boeing 757-200'],
  WIDE: ['Boeing 777-300ER', 'Airbus A330-300', 'Airbus A350-900', 'Boeing 767-300ER'],
  REGIONAL: ['Superjet 100']
};

const GROUP_BY_TYPE: Record<string, AircraftGroup> = {};
for (const group of Object.keys(AIRCRAFT_TYPES_BY_GROUP) as AircraftGroup[]) {
  for (const type of AIRCRAFT_TYPES_BY_GROUP[group]) GROUP_BY_TYPE[type] = group;
}

/**
 * Каноническое название типа ВС. Полигоны, сохранённые раньше, и импорт
 * пишут тип по-разному («SSJ-100», «MC-21-300» латиницей); без приведения
 * допуск на тип для таких стоянок не проверялся бы вовсе.
 */
export function normalizeAircraftType(aircraftType: string): string {
  // Сценарии дописывают рейс: «Airbus A320-200 (Рейс SU-1234)» — без отсечения такой тип не совпал бы ни с одним допуском
  const t = aircraftType.replace(/\s*\(.*\)\s*$/, '').trim();
  if (/^(?:sukhoi\s*)?(?:ssj|superjet)[\s-]*100/i.test(t)) return 'Superjet 100';
  if (/^[мm][сc][\s-]*21[\s-]*300/i.test(t)) return 'МС-21-300';
  return t;
}

/** Другой борт того же класса: стоянка принимает любой тип своего размера */
export function siblingAircraftType(aircraftType: string, rand: () => number): string {
  const group = aircraftGroupOf(aircraftType);
  if (!group) return aircraftType;
  const list = AIRCRAFT_TYPES_BY_GROUP[group];
  return list[Math.floor(rand() * list.length)] ?? aircraftType;
}

export function aircraftGroupOf(aircraftType: string | undefined): AircraftGroup | null {
  if (!aircraftType) return null;
  return GROUP_BY_TYPE[normalizeAircraftType(aircraftType)] ?? null;
}

export type DenialCode = 'WRONG_CATEGORY' | 'NO_TYPE_RATING' | 'EXPIRED';

export type QualificationVerdict =
  | { ok: true }
  | { ok: false; code: DenialCode; reason: string };

/** Кто закрывает работу: своя отметка; отметка B1 включает полномочия A, B2 — нет (приказ Минтранса № 236, п. 127–128) */
export function categoryAllows(required: CategoryCode, workerCat: CategoryCode): boolean {
  return required === workerCat || (required === 'A' && workerCat === 'B1');
}

/**
 * Отметка в свидетельстве полностью: A и B1 делятся по типу ВС (п. 130–135), B2 — нет.
 * Парк в модели — самолёты с газотурбинными двигателями, это первая группа: A1 и B1.1.
 */
export const licenseMark = (cat: CategoryCode): string => (cat === 'A' ? 'A1' : cat === 'B1' ? 'B1.1' : cat);

export interface ServeRequest {

  cat: CategoryCode;

  aircraftType?: string;

  onDate?: string;
}

export function evaluateWorker(worker: Pick<Worker, 'categoryCode' | 'ratings'>, req: ServeRequest): QualificationVerdict {
  if (!categoryAllows(req.cat, worker.categoryCode)) {
    return { ok: false, code: 'WRONG_CATEGORY', reason: `нет отметки ${licenseMark(req.cat)}` };
  }
  const ratings = worker.ratings;
  // Нет данных о допусках или тип ВС неизвестен — ограничений нет.
  if (!ratings || ratings.length === 0 || !req.aircraftType) return { ok: true };

  const onDate = req.onDate ?? SIM_TODAY;
  const type = normalizeAircraftType(req.aircraftType);
  let expiredOn: string | null = null;
  for (const rating of ratings) {
    if (!rating.aircraftTypes.some(t => normalizeAircraftType(t) === type)) continue;
    if (rating.validUntil >= onDate) return { ok: true };
    if (!expiredOn || rating.validUntil > expiredOn) expiredOn = rating.validUntil;
  }
  if (expiredOn) {
    return {
      ok: false,
      code: 'EXPIRED',
      reason: `отметка ${licenseMark(worker.categoryCode)} на ${req.aircraftType} истекла ${expiredOn}`
    };
  }
  return {
    ok: false,
    code: 'NO_TYPE_RATING',
    reason: `отметка ${licenseMark(worker.categoryCode)} есть, но без допуска на ${req.aircraftType}`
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
 *  - каждый 6-й: без допуска на региональные (SSJ).
 */
export function demoRatingsFor(index: number): AircraftRating[] {
  const valid = '2027-06-30';
  const narrow = [...AIRCRAFT_TYPES_BY_GROUP.NARROW];
  const regional = index % 6 === 5 ? [] : [...AIRCRAFT_TYPES_BY_GROUP.REGIONAL];
  const ratings: AircraftRating[] = [{ aircraftTypes: [...narrow, ...regional], validUntil: valid }];
  if (index % 3 === 0) {
    ratings.push({
      aircraftTypes: [...AIRCRAFT_TYPES_BY_GROUP.WIDE],
      validUntil: index % 7 === 0 ? '2026-09-30' : valid
    });
  }
  return ratings;
}
