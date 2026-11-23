/**
 * ============================================================================
 * УТИЛИТЫ ФОРМАТИРОВАНИЯ ВРЕМЕНИ СИМУЛЯЦИИ (TIME UTILS)
 * ----------------------------------------------------------------------------
 * Преобразует виртуальные секунды симуляции перрона в человекочитаемый вид:
 * - formatSimClock: формат электронных часов (HH:MM:SS)
 * - formatSimMin: форматирование минут с десятыми долями (например, "12.4 мин")
 * ============================================================================
 */

import { DEFAULT_SHIFT_START_HOUR } from '../core/dayPart';

/**
 * Час суток, с которого идёт отсчёт часов на экране. Смена стартует не в 00:00,
 * а в заданный час (по умолчанию 06:00), поэтому интерфейс прибавляет его ко
 * времени симуляции. Движок передаёт свой час явно, сервер держит несколько смен.
 */
let displayOriginHour = DEFAULT_SHIFT_START_HOUR;
export const setClockOrigin = (hour: number): void => { displayOriginHour = Number.isFinite(hour) ? hour : DEFAULT_SHIFT_START_HOUR; };

/**
 * Форматирует секунды виртуальных часов симуляции в вид HH:MM:SS.
 *
 * @param sec Время в секундах от старта смены
 * @param originHour Час суток старта смены; по умолчанию — заданный setClockOrigin
 * @returns Строка в формате HH:MM:SS (например, "08:15:40")
 */
export const formatSimClock = (sec: number, originHour: number = displayOriginHour): string => {
  const DAY = 24 * 3600;
  const total = (Math.floor(Math.max(0, sec) + originHour * 3600) % DAY + DAY) % DAY;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

/**
 * Преобразует секунды в минуты с округлением до одного десятичного знака.
 * 
 * @param sec Длительность в секундах
 * @returns Строка вида "12.5 мин"
 */
export const formatSimMin = (sec: number): string => {
  const minutes = Math.max(0, sec) / 60;
  return `${(Math.round(minutes * 10) / 10).toFixed(1)} мин`;
};
