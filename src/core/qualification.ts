import type { CategoryCode, Worker, CompanyAuthorization } from '../types/index';

export interface AircraftRating {

  aircraftTypes: string[];

  validUntil: string;
}

export const SIM_TODAY = '2026-10-12';

export type AircraftGroup = 'NARROW' | 'WIDE' | 'REGIONAL' | 'HELICOPTER';

export const AIRCRAFT_GROUP_LABEL: Record<AircraftGroup, string> = {
  NARROW: 'узкофюзеляжные',
  WIDE: 'широкофюзеляжные',
  REGIONAL: 'региональные',
  HELICOPTER: 'вертолёты'
};

export const AIRCRAFT_TYPES_BY_GROUP: Record<AircraftGroup, string[]> = {
  NARROW: ['Airbus A320-200', 'Airbus A320neo', 'Airbus A321-200', 'Airbus A321neo', 'Boeing 737-800', 'МС-21-300', 'Airbus A220-300', 'Boeing 757-200'],
  WIDE: ['Boeing 777-300ER', 'Airbus A330-300', 'Airbus A350-900', 'Boeing 767-300ER', 'Boeing 747-400'],
  REGIONAL: ['Superjet 100'],
  HELICOPTER: ['Ми-8АМТ', 'Ми-38', 'Ансат', 'Ка-32']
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
  if (/^boeing[\s-]*747(?:[\s-]*400)?/i.test(t)) return 'Boeing 747-400';
  if (/^[мm][сc][\s-]*21[\s-]*300/i.test(t)) return 'МС-21-300';
  if (/^(?:ми|mi)[\s-]*8/i.test(t)) return 'Ми-8АМТ';
  if (/^(?:ми|mi)[\s-]*38/i.test(t)) return 'Ми-38';
  if (/^(?:ансат|ansat)/i.test(t)) return 'Ансат';
  if (/^(?:ка|ka)[\s-]*32/i.test(t)) return 'Ка-32';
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

export type DenialCode = 'WRONG_CATEGORY' | 'NO_TYPE_RATING' | 'EXPIRED' | 'NO_AUTHORIZATION';

export type QualificationVerdict =
  | { ok: true }
  | { ok: false; code: DenialCode; reason: string };

/** Наименования внутриорганизационных допусков ФАП-285 */
export const AUTHORIZATION_LABEL: Record<CompanyAuthorization, string> = {
  ENGINE_RUN_UP: 'Опробование ГТД на режимах (гонка двигателей)',
  BORESCOPE: 'Бороскопический контроль проточной части ГТД',
  NDT: 'Неразрушающий контроль конструкций (NDT)',
  WHEEL_BRAKE: 'Обслуживание и замена колес/тормозов',
  COMPOSITE_REPAIR: 'Ремонт полимерных композитов'
};

/** Сокращенные авиационные аббревиатуры для бейджей в UI */
export const AUTHORIZATION_SHORT: Record<CompanyAuthorization, string> = {
  ENGINE_RUN_UP: 'RUN-UP',
  BORESCOPE: 'BORE',
  NDT: 'NDT',
  WHEEL_BRAKE: 'W&B',
  COMPOSITE_REPAIR: 'COMP'
};

/** Кто закрывает работу: своя отметка; отметка B1 включает полномочия A, B2 — нет (приказ Минтранса № 236, п. 127–128) */
export function categoryAllows(required: CategoryCode, workerCat: CategoryCode): boolean {
  return required === workerCat || (required === 'A' && workerCat === 'B1');
}

/**
 * Отметка в свидетельстве полностью: A и B1 делятся по типу ВС (п. 130–135 ФАП-147), B2 — нет.
 * Парк самолётов с ГТД — A1 и B1.1; вертолёты с ГТД — A3 и B1.3.
 */
export const licenseMark = (cat: CategoryCode, aircraftType?: string): string => {
  const isHeli = aircraftType ? aircraftGroupOf(aircraftType) === 'HELICOPTER' : false;
  if (cat === 'A') return isHeli ? 'A3' : 'A1';
  if (cat === 'B1') return isHeli ? 'B1.3' : 'B1.1';
  return cat;
};

export interface ServeRequest {
  cat: CategoryCode;
  aircraftType?: string;
  onDate?: string;
  requiredAuthorization?: CompanyAuthorization;
}

export function evaluateWorker(
  worker: Pick<Worker, 'categoryCode' | 'ratings' | 'authorizations'>,
  req: ServeRequest
): QualificationVerdict {
  if (!categoryAllows(req.cat, worker.categoryCode)) {
    return { ok: false, code: 'WRONG_CATEGORY', reason: `нет отметки ${licenseMark(req.cat)}` };
  }
  if (req.requiredAuthorization && !worker.authorizations?.includes(req.requiredAuthorization)) {
    return {
      ok: false,
      code: 'NO_AUTHORIZATION',
      reason: `нет допуска ФАП-285: ${AUTHORIZATION_LABEL[req.requiredAuthorization]}`
    };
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
  worker: Pick<Worker, 'categoryCode' | 'ratings' | 'authorizations'>,
  cat: CategoryCode,
  aircraftType?: string,
  onDate?: string,
  requiredAuthorization?: CompanyAuthorization
): boolean {
  return evaluateWorker(worker, { cat, aircraftType, onDate, requiredAuthorization }).ok;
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
  // Каждый 8-й сотрудник имеет допуск на вертолёты (A3/B1.3 для Ми-8, Ансат, Ка-32)
  if (index % 8 === 0) {
    ratings.push({
      aircraftTypes: [...AIRCRAFT_TYPES_BY_GROUP.HELICOPTER],
      validUntil: valid
    });
  }
  return ratings;
}

/**
 * Детерминированный набор допусков ФАП-285 для демонстрационной смены.
 */
export function demoAuthorizationsFor(index: number, category: CategoryCode): CompanyAuthorization[] {
  const auths: CompanyAuthorization[] = [];
  if (category === 'B1') {
    if (index % 2 === 0) auths.push('WHEEL_BRAKE');
    if (index % 4 === 0) auths.push('ENGINE_RUN_UP');
    if (index % 6 === 0) auths.push('BORESCOPE');
    if (index % 8 === 0) auths.push('COMPOSITE_REPAIR');
  } else if (category === 'B2') {
    if (index % 3 === 0) auths.push('NDT');
  } else if (category === 'A') {
    if (index % 3 === 0) auths.push('WHEEL_BRAKE');
  }
  return auths;
}
