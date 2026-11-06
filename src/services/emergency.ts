/**
 * Чрезвычайная ситуация на аэродроме: воздушная опасность, пожар или разлив, подозрительный
 * предмет, гроза. Чистые правила без состояния: кто в зоне, куда укрываться, что сказать.
 * Состояние ЧС и перекличку ведёт ядро смены (ShiftEngine).
 */
import type { Emergency, EmergencyKind, EmergencyZone, Facility, Stand } from '../types';

/** Метры на единицу карты по осям (как у GPS и навигатора) */
const M_PER_X = 40;
const M_PER_Y = 28;

export const metersBetween = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot((a.x - b.x) * M_PER_X, (a.y - b.y) * M_PER_Y);

export interface EmergencyPreset {
  kind: EmergencyKind;
  label: string;
  /** Что делать людям: на телефоне инженера и в окне объявления */
  action: string;
  /** Зона по умолчанию: весь аэродром или круг вокруг точки */
  defaultZone: 'ALL' | 'CIRCLE';
  radiusM: number;
  reasons: string[];
}

export const EMERGENCY_PRESETS: Record<EmergencyKind, EmergencyPreset> = {
  AIR: {
    kind: 'AIR', label: 'Воздушная опасность', action: 'Прекратить работы, немедленно в укрытие',
    defaultZone: 'ALL', radiusM: 0,
    reasons: ['Ракетная опасность', 'Опасность БПЛА', 'Режим «Ковёр»', 'Сигнал «Воздушная тревога»']
  },
  FIRE: {
    kind: 'FIRE', label: 'Пожар или разлив топлива', action: 'Покинуть зону, двигаться в укрытие вне зоны',
    defaultZone: 'CIRCLE', radiusM: 300,
    reasons: ['Пожар на борту', 'Разлив топлива', 'Возгорание техники', 'Задымление']
  },
  BOMB: {
    kind: 'BOMB', label: 'Подозрительный предмет', action: 'Покинуть оцепление, не пользоваться рацией рядом с предметом',
    defaultZone: 'CIRCLE', radiusM: 500,
    reasons: ['Бесхозный предмет', 'Угроза взрыва', 'Оцепление службой авиабезопасности']
  },
  STORM: {
    kind: 'STORM', label: 'Гроза, шквал', action: 'Прекратить работы на открытом перроне, укрыться в здании',
    defaultZone: 'ALL', radiusM: 0,
    reasons: ['Гроза над аэродромом', 'Шквалистый ветер', 'Град']
  }
};

export const EMERGENCY_KINDS: EmergencyKind[] = ['AIR', 'FIRE', 'BOMB', 'STORM'];

/** Точка в зоне ЧС. midY — граница северного и южного комплексов Шереметьево */
export function inEmergencyZone(zone: EmergencyZone, p: { x: number; y: number }, midY: number): boolean {
  switch (zone.kind) {
    case 'ALL': return true;
    case 'NORTH': return p.y < midY;
    case 'SOUTH': return p.y >= midY;
    case 'CIRCLE': return metersBetween(p, zone) <= zone.radiusM;
  }
}

export function zoneLabel(zone: EmergencyZone): string {
  switch (zone.kind) {
    case 'ALL': return 'весь аэродром';
    case 'NORTH': return 'северный комплекс';
    case 'SOUTH': return 'южный комплекс';
    case 'CIRCLE': return `радиус ${Math.round(zone.radiusM)} м`;
  }
}

/**
 * Укрытия: здания на аэродроме (базы ПТО, ангары, автопарки). Укрытие внутри круга опасности
 * не годится; при воздушной опасности на весь аэродром годится любое здание.
 */
export function sheltersFor(zone: EmergencyZone, facilities: Facility[], midY: number): Facility[] {
  if (zone.kind !== 'CIRCLE') return facilities;
  const outside = facilities.filter(f => !inEmergencyZone(zone, f, midY));
  return outside.length > 0 ? outside : facilities;
}

/** Длина ломаной в метрах */
export function pathMeters(pts: { x: number; y: number }[]): number {
  let m = 0;
  for (let i = 1; i < pts.length; i++) m += metersBetween(pts[i - 1], pts[i]);
  return m;
}

/** Стоянки в зоне: вызовы на них на паузе до отбоя */
export function standsInZone(zone: EmergencyZone, stands: Stand[], midY: number): Set<string> {
  return new Set(stands.filter(s => inEmergencyZone(zone, s, midY)).map(s => s.id));
}

/** Итог переклички для баннера и журнала */
export function rollSummary(e: Pick<Emergency, 'roll'>): { total: number; sheltered: number; enRoute: number; noAck: number } {
  const sheltered = e.roll.filter(r => r.state === 'SHELTERED').length;
  return {
    total: e.roll.length,
    sheltered,
    enRoute: e.roll.length - sheltered,
    noAck: e.roll.filter(r => r.phone && r.state !== 'SHELTERED' && r.ackSimSec == null).length
  };
}

/** Сколько ждать подтверждения с телефона, прежде чем считать «не отвечает», сим-сек */
export const EMERGENCY_ACK_SEC = 90;
