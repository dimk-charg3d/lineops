/**
 * ============================================================================
 * ВРЕМЯ СУТОК СМЕНЫ: ДЕНЬ / НОЧЬ
 * ----------------------------------------------------------------------------
 * Время суток наступает само по часам смены: смена стартует в заданный час
 * (по умолчанию 06:00), часы симуляции идут дальше, в 22:00 включается ночь,
 * в 06:00 — день. Вручную ничего переключать не нужно.
 *
 * Время суток не зависит от погоды и складывается с ней: ночной снегопад
 * медленнее и дневного снегопада, и ясной ночи.
 *
 * Ночь (22:00–06:00, ТК РФ ст. 96) отличается от дня:
 *   - скорости: при освещении прожекторами машины едут медленнее (15 км/ч
 *     вместо 20), пешком чуть медленнее (4.3 вместо 4.5);
 *   - длительность работ на борту +15 %;
 *   - тариф оплаты труда ×1.2: каждый час ночной работы оплачивается не ниже
 *     чем на 20 % выше обычного (ТК РФ ст. 154, ПП РФ от 22.07.2008 № 554).
 *
 * Скорости и коэффициент работ — те же числа, что раньше задавал режим
 * погоды «Ночь»; теперь они вынесены из погоды и сочетаются с ней.
 * ============================================================================
 */

import type { CategoryCode, DayPart, OtoTask } from '../types/index';
import { getRegulation } from '../services/regulation';

export interface DayPartProfile {
  label: string;
  hours: string;
  effect: string;
  /** Множители к скоростям погоды */
  pedestrianFactor: number;
  vehicleFactor: number;
  tunnelFactor: number;
  /** Множитель длительности работ */
  workFactor: number;
  /** Множитель часовой ставки */
  laborFactor: number;
}

export const DAY_PART_PROFILES: Record<DayPart, DayPartProfile> = {
  DAY: {
    label: 'День',
    hours: '06:00–22:00',
    effect: 'обычные скорости и тариф',
    pedestrianFactor: 1,
    vehicleFactor: 1,
    tunnelFactor: 1,
    workFactor: 1,
    laborFactor: 1
  },
  NIGHT: {
    label: 'Ночь',
    hours: '22:00–06:00',
    effect: 'машины 15 км/ч, работы +15 %, оплата труда ×1.2',
    pedestrianFactor: 4.3 / 4.5,
    vehicleFactor: 15 / 20,
    tunnelFactor: 35 / 40,
    workFactor: 1.15,
    laborFactor: 1.2
  }
};

export const NIGHT_START_HOUR = 22;
export const NIGHT_END_HOUR = 6;
/** Час суток, с которого стартует смена по умолчанию */
export const DEFAULT_SHIFT_START_HOUR = 6;

const DAY_SEC = 24 * 3600;

/** Секунды от полуночи для часа смены и времени симуляции */
function secondOfDay(shiftStartHour: number, simClockSec: number): number {
  return (((shiftStartHour * 3600 + simClockSec) % DAY_SEC) + DAY_SEC) % DAY_SEC;
}

/** Ночь с 22:00 до 06:00 (ТК РФ ст. 96) */
export function dayPartAt(shiftStartHour: number, simClockSec: number): DayPart {
  const h = secondOfDay(shiftStartHour, simClockSec) / 3600;
  return h >= NIGHT_START_HOUR || h < NIGHT_END_HOUR ? 'NIGHT' : 'DAY';
}

/** Время суток на часах смены «ЧЧ:ММ» */
export function timeOfDay(shiftStartHour: number, simClockSec: number): string {
  const s = Math.floor(secondOfDay(shiftStartHour, simClockSec));
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
}

/** Час старта смены, при котором на часах симуляции simClockSec будет время hour */
export function shiftStartFor(hour: number, simClockSec: number): number {
  return ((((hour * 3600 - simClockSec) / 3600) % 24) + 24) % 24;
}

/**
 * Часовая ставка специалиста с учётом налогов и накладных, ₽/ч.
 * Допущение команды: подтверждает авиакомпания по своей тарифной сетке.
 */
export const HOURLY_RATE_RUB: Record<CategoryCode, number> = { B1: 1100, B2: 1100, A: 800 };

/** Действующие ставки и ночной множитель — из регламента смены (по умолчанию — значения выше и ×1.2) */
export function laborRates(): { rate: Record<CategoryCode, number>; nightFactor: number } {
  const r = getRegulation();
  return { rate: { B1: r.rateB1Rub, B2: r.rateB2Rub, A: r.rateARub }, nightFactor: 1 + r.nightSurchargePct / 100 };
}

export const LABOR_RATE_SOURCE = 'ТК РФ ст. 96, 154 и ПП РФ № 554: ночью оплата не ниже +20 %; ставки по категориям — допущение';

/** Скорость с поправкой на время суток, км/ч, до сотых — чтобы не копить ошибку округления */
export function adjustSpeed(kmh: number, factor: number): number {
  return Math.round(kmh * factor * 100) / 100;
}

export interface TaskLaborCost {
  /** Оплаченные человеко-часы: в пути и на борту у каждого члена бригады */
  manHours: number;
  /** Средний множитель ставки: 1 — всё днём, 1.2 — всё ночью, между — вызов пересёк границу */
  factor: number;
  rub: number;
  /** Те же человеко-часы по дневной ставке — для сравнения тарифов */
  dayRub: number;
}

/**
 * Стоимость труда бригады по вызову: оплаченное время (с выезда до конца
 * работ) × ставка категории, причём секунды, отработанные ночью, — по тарифу
 * ×1.2. Вызов, начатый в 21:55, оплачивается по дневному тарифу до 22:00 и
 * по ночному после. Ночью дороже и из-за времени: скорости ниже, работы +15 %.
 * Для вызовов без учёта оплаченного времени (старые снимки) берётся время в
 * пути и на борту, тариф — по времени суток создания.
 */
export function taskLaborCost(
  task: Pick<OtoTask, 'crew' | 'paidSec' | 'nightPaidSec' | 'elapsedTransitSec' | 'elapsedWorkSec' | 'dayPart'>
): TaskLaborCost {
  const legacy = task.paidSec === undefined;
  const paidSec = legacy ? (task.elapsedTransitSec ?? 0) + (task.elapsedWorkSec ?? 0) : task.paidSec!;
  const nightSec = legacy ? (task.dayPart === 'NIGHT' ? paidSec : 0) : Math.min(task.nightPaidSec ?? 0, paidSec);
  const hours = paidSec / 3600;
  const nightShare = paidSec > 0 ? nightSec / paidSec : task.dayPart === 'NIGHT' ? 1 : 0;
  const { rate, nightFactor } = laborRates();
  const factor = 1 + (nightFactor - 1) * nightShare;
  const dayRub = task.crew.reduce((sum, m) => sum + hours * rate[m.categoryCode], 0);
  return {
    manHours: Math.round(hours * task.crew.length * 100) / 100,
    factor: Math.round(factor * 1000) / 1000,
    rub: Math.round(dayRub * factor),
    dayRub: Math.round(dayRub)
  };
}
