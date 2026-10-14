/**
 * ============================================================================
 * ПОГОДА НА ПЕРРОНЕ (WEATHER)
 * ----------------------------------------------------------------------------
 * Погода меняет не картинку, а время: скорость пешком и на машине, скорость в
 * тоннеле и длительность работ у борта. Значения — допущения команды на основе
 * здравого смысла перронных работ; их должна подтвердить авиакомпания
 * хронометражем.
 *
 * Режим можно выбрать вручную или взять из реальной сводки METAR аэродрома
 * (UUEE — Шереметьево): parseMetarWeather переводит сводку в режим.
 * ============================================================================
 */
import type { WeatherMode } from '../types/index';

export interface WeatherProfile {
  label: string;
  /** Кратко для подсказки: что меняется */
  effect: string;
  pedestrianKmH: number;
  vehicleKmH: number;
  tunnelVehicleKmH: number;
  /** Во сколько раз дольше работы у борта */
  workFactor: number;
}

export const WEATHER_PROFILES: Record<WeatherMode, WeatherProfile> = {
  CLEAR: { label: 'Ясно', effect: 'обычные скорости', pedestrianKmH: 4.5, vehicleKmH: 20, tunnelVehicleKmH: 40, workFactor: 1.0 },
  RAIN: { label: 'Дождь', effect: 'скорости ниже на 7–15 %, работы на 10 % дольше', pedestrianKmH: 4.2, vehicleKmH: 17, tunnelVehicleKmH: 35, workFactor: 1.1 },
  BLIZZARD: { label: 'Снегопад', effect: 'пешком 3.5 км/ч, на машине 12 км/ч, работы на 30 % дольше', pedestrianKmH: 3.5, vehicleKmH: 12, tunnelVehicleKmH: 25, workFactor: 1.3 },
  ICE: { label: 'Гололёд', effect: 'пешком 3 км/ч, на машине 10 км/ч, работы на 20 % дольше', pedestrianKmH: 3.0, vehicleKmH: 10, tunnelVehicleKmH: 20, workFactor: 1.2 },
  FOG: { label: 'Туман', effect: 'видимость ниже 1 км: машины 10 км/ч, пешком почти без изменений', pedestrianKmH: 4.3, vehicleKmH: 10, tunnelVehicleKmH: 25, workFactor: 1.0 },
  NIGHT: { label: 'Ночь', effect: 'машины 15 км/ч, работы при освещении на 15 % дольше', pedestrianKmH: 4.3, vehicleKmH: 15, tunnelVehicleKmH: 35, workFactor: 1.15 }
};

export const WEATHER_ORDER: WeatherMode[] = ['CLEAR', 'RAIN', 'BLIZZARD', 'ICE', 'FOG', 'NIGHT'];

export interface MetarWeather {
  mode: WeatherMode;
  /** Почему выбран режим — человеческим языком */
  reason: string;
  tempC: number | null;
  visibilityM: number | null;
  /** Явления погоды из сводки: -RA, SN, FZFG… */
  phenomena: string[];
}

/**
 * Режим погоды по сводке METAR. Приоритет — то, что сильнее всего замедляет
 * работу на перроне: гололёд → снег → туман → дождь → ясно.
 */
export function parseMetarWeather(raw: string): MetarWeather {
  const tokens = raw.trim().split(/\s+/);
  // Температура: 08/07, M02/M05
  const tempTok = tokens.find(t => /^M?\d{2}\/(M?\d{2})?$/.test(t));
  const tempC = tempTok ? (tempTok.startsWith('M') ? -1 : 1) * parseInt(tempTok.replace(/^M/, '').slice(0, 2), 10) : null;
  // Видимость в метрах: 9999, 0800; CAVOK — более 10 км
  const visTok = tokens.find((t, i) => i > 2 && /^\d{4}$/.test(t));
  const visibilityM = tokens.includes('CAVOK') ? 10000 : visTok ? parseInt(visTok, 10) : null;
  // Явления: интенсивность/близость + дескриптор + осадки/помехи видимости
  const wxRe = /^(\+|-|VC)?(MI|BC|PR|DR|BL|SH|TS|FZ)?(DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PO|SQ|FC|SS|DS)+$/;
  const phenomena = tokens.filter(t => wxRe.test(t) && !/^RE/.test(t));
  const has = (re: RegExp) => phenomena.some(p => re.test(p));

  if (has(/FZ(RA|DZ|FG)/) || (tempC !== null && tempC <= 0 && has(/(RA|DZ)/))) {
    return { mode: 'ICE', reason: 'переохлаждённые осадки или дождь при минусовой температуре', tempC, visibilityM, phenomena };
  }
  if (has(/(SN|SG|PL|IC)/)) {
    return { mode: 'BLIZZARD', reason: 'снег в сводке', tempC, visibilityM, phenomena };
  }
  if (has(/FG/) || (visibilityM !== null && visibilityM < 1000)) {
    return { mode: 'FOG', reason: `туман / видимость ${visibilityM ?? '—'} м`, tempC, visibilityM, phenomena };
  }
  if (has(/(RA|DZ)/)) {
    return { mode: 'RAIN', reason: 'дождь или морось в сводке', tempC, visibilityM, phenomena };
  }
  return { mode: 'CLEAR', reason: 'значимых явлений нет', tempC, visibilityM, phenomena };
}
