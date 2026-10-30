/**
 * Состав смены поверх сгенерированного: кого начальник смены (или диспетчер) принял
 * на смену вручную и кого снял. Пересборка смены (сброс, сценарии, другой аэродром)
 * генерирует людей заново, а состав применяется к ним сверху — принятые не теряются,
 * снятые не возвращаются.
 */
import { Worker, CategoryCode, Category, Facility } from '../types/index';
import { AIRCRAFT_TYPES_BY_GROUP, AircraftGroup, AircraftRating } from '../core/qualification';

/** Анкета нового сотрудника */
export interface NewWorkerInput {
  lastName: string;
  firstName: string;
  middleName?: string;
  /** Должность: «Инженер по ТО ВС (B1)» и т. п.; пусто — по категории */
  position?: string;
  /** Рабочий телефон; пусто — не указан */
  phone?: string;
  categoryCode: CategoryCode;
  baseId: string;
  vehicle: 'WALK' | 'APRON_VEHICLE';
  /** Группы типов ВС, на которые есть допуск; не задано — ограничений по типам нет */
  aircraftGroups?: AircraftGroup[];
  /** Срок действия отметок о допуске (ГГГГ-ММ-ДД) */
  ratingsValidUntil?: string;
}

/** Принятые и снятые сверх сгенерированной смены */
export interface Roster {
  added: Worker[];
  removed: string[];
}

export const EMPTY_ROSTER: Roster = { added: [], removed: [] };

export const CATEGORY_OF: Record<CategoryCode, Category> = { B1: 'ENGINES_AIRFRAME', B2: 'AVIONICS', A: 'GENERAL_MECHANIC' };

/** Должность по умолчанию — по категории свидетельства */
export const DEFAULT_POSITION: Record<CategoryCode, string> = {
  B1: 'Инженер по ТО ВС (планер и двигатели)',
  B2: 'Инженер по ТО ВС (авионика)',
  A: 'Авиатехник линейного ТО'
};

/** Подсказки должностей для формы приёма */
export const POSITION_SUGGESTIONS: Record<CategoryCode, string[]> = {
  B1: ['Инженер по ТО ВС (планер и двигатели)', 'Ведущий инженер по ТО ВС (B1)', 'Сменный инженер ПТО', 'Авиатехник по планеру и двигателям'],
  B2: ['Инженер по ТО ВС (авионика)', 'Ведущий инженер по авионике (B2)', 'Авиатехник по приборному оборудованию', 'Авиатехник по радиооборудованию'],
  A: ['Авиатехник линейного ТО', 'Механик по ТО ВС', 'Старший авиатехник', 'Авиатехник-стажёр']
};

const NAME_RE = /^[A-Za-zА-Яа-яЁё][A-Za-zА-Яа-яЁё' -]{0,39}$/;
const PHONE_RE = /^\+?[\d\s()-]{6,20}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const clean = (s?: string) => (s ?? '').replace(/\s+/g, ' ').trim();

/** Что не так с анкетой (для человека) или null — всё в порядке */
export function validateNewWorker(input: NewWorkerInput, facilities: Facility[]): string | null {
  if (!NAME_RE.test(clean(input.lastName))) return 'Фамилия: буквы, дефис, до 40 знаков';
  if (!NAME_RE.test(clean(input.firstName))) return 'Имя: буквы, дефис, до 40 знаков';
  if (clean(input.middleName) && !NAME_RE.test(clean(input.middleName))) return 'Отчество: буквы, дефис, до 40 знаков';
  if (!['B1', 'B2', 'A'].includes(input.categoryCode)) return 'Категория допуска: B1, B2 или A';
  if (!facilities.some(f => f.id === input.baseId && f.type !== 'PARKING')) return 'База: выберите пункт ПТО или ангар';
  if (input.vehicle !== 'WALK' && input.vehicle !== 'APRON_VEHICLE') return 'Транспорт: пешком или служебная машина';
  if (clean(input.phone) && !PHONE_RE.test(clean(input.phone))) return 'Телефон: цифры, «+», пробелы и скобки, 6–20 знаков';
  if (clean(input.position).length > 60) return 'Должность: не длиннее 60 знаков';
  if (input.ratingsValidUntil && !DATE_RE.test(input.ratingsValidUntil)) return 'Срок допуска: дата ГГГГ-ММ-ДД';
  return null;
}

/** «Иванов И. И.» — так сотрудник подписан на карте и в списках */
export function shortName(last: string, first: string, middle?: string): string {
  const initial = (s?: string) => (clean(s) ? `${clean(s)[0].toUpperCase()}.` : '');
  return [clean(last), [initial(first), initial(middle)].filter(Boolean).join(' ')].filter(Boolean).join(' ');
}

/**
 * Табельный номер принятого: w-<категория>-NN, начиная с 51. Формат тот же, что у
 * сгенерированных (по нему бот и QR узнают сотрудника: K7Q2-B1-51), а номера с 51
 * генератор смены не выдаёт — с увеличенной сменой они не пересекутся.
 */
export function nextWorkerId(categoryCode: CategoryCode, taken: Iterable<string>): string {
  const prefix = `w-${categoryCode.toLowerCase()}-`;
  const used = new Set<number>();
  for (const id of taken) if (id.startsWith(prefix)) used.add(Number(id.slice(prefix.length)));
  for (let n = 51; n <= 99; n++) if (!used.has(n)) return `${prefix}${n}`;
  throw new Error('Номера для принятых в этой категории закончились (51–99)');
}

/** Сотрудник по анкете: свободен, стоит на своей базе */
export function buildHire(input: NewWorkerInput, facilities: Facility[], takenIds: Iterable<string>): Worker {
  const base = facilities.find(f => f.id === input.baseId)!;
  const groups = input.aircraftGroups;
  const ratings: AircraftRating[] | undefined = groups && groups.length < 3
    ? [{ aircraftTypes: groups.flatMap(g => AIRCRAFT_TYPES_BY_GROUP[g]), validUntil: input.ratingsValidUntil || '2027-06-30' }]
    : undefined;
  const middle = clean(input.middleName);
  return {
    id: nextWorkerId(input.categoryCode, takenIds),
    name: shortName(input.lastName, input.firstName, middle),
    fullName: [clean(input.lastName), clean(input.firstName), middle].filter(Boolean).join(' '),
    position: clean(input.position) || DEFAULT_POSITION[input.categoryCode],
    ...(clean(input.phone) ? { phone: clean(input.phone) } : {}),
    category: CATEGORY_OF[input.categoryCode],
    categoryCode: input.categoryCode,
    status: 'FREE_STATIONARY',
    baseId: base.id,
    x: base.x,
    y: base.y,
    vehicle: input.vehicle,
    isPatrolPreference: false,
    dispatchedCount: 0,
    ...(ratings ? { ratings } : {})
  };
}

/** Сгенерированная смена с учётом состава: снятые убраны, принятые стоят на своих базах */
export function applyRoster(generated: Worker[], roster: Roster, facilities: Facility[]): Worker[] {
  // Принятый вытесняет сгенерированного с тем же номером (смену увеличили до 51+ человек в категории)
  const removed = new Set([...roster.removed, ...roster.added.map(w => w.id)]);
  const placed = roster.added.map(w => {
    const base = facilities.find(f => f.id === w.baseId) ?? facilities.find(f => f.type !== 'PARKING');
    return {
      ...w,
      status: 'FREE_STATIONARY' as const,
      baseId: base?.id ?? w.baseId,
      x: base?.x ?? w.x,
      y: base?.y ?? w.y,
      currentTaskId: undefined,
      pathWaypoints: undefined,
      currentSegmentIndex: undefined,
      dispatchedCount: 0
    };
  });
  return [...generated.filter(w => !removed.has(w.id)), ...placed];
}

/** Можно снять со смены: свободен и не ждёт ответа на вызов */
export function canRemove(w: Worker): boolean {
  return (w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING') && !w.awaitingAck && !w.currentTaskId;
}
