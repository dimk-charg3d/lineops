/**
 * Смена у каждого аэропорта своя: Шереметьево, загруженный по ICAO аэропорт и
 * нарисованный полигон — разные люди, свои вызовы, история, принятые и снятые,
 * численность. Уходя с аэропорта, ядро запоминает его смену, а вернувшись —
 * восстанавливает; на новом аэропорту выходит новая смена со своими фамилиями.
 *
 * Аэропорт узнаётся по схеме: Шереметьево — 'SVO', свой полигон — отпечаток
 * его баз, стоянок и дорог (перекрытая дорога — тот же аэропорт). Изменённая
 * схема — другой аэропорт (прежние стоянки и маршруты к ней уже не относятся);
 * вернули схему — вернулась смена.
 */
import type { AirfieldMode, AirportConnection, AirportElement } from '../types/index';
import type { AirfieldSnapshot } from './types';

/** Сколько аэропортов помнит ядро: самый давно покинутый забывается первым */
export const MAX_AIRPORTS = 12;

/** FNV-1a: короткий устойчивый отпечаток строки */
function fnv(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
}

export function airportKeyOf(mode: AirfieldMode, elements: AirportElement[], connections: AirportConnection[]): string {
  if (mode === 'VDNKH') return 'VDNKH';
  if (mode === 'SVO') return 'SVO';
  const shape = JSON.stringify([
    elements.map(e => [e.id, e.kind, Math.round(e.x * 100), Math.round(e.y * 100)]),
    // Перекрытие дороги (closed) — состояние того же аэропорта, а не другой аэропорт
    connections.map(c => [c.id, c.kind, c.from ?? '', c.to ?? ''])
  ]);
  return `CUSTOM:${fnv(shape)}`;
}

/** Запомнить смену аэропорта; переполнение вытесняет самый давно покинутый */
export function rememberAirport(airports: Record<string, AirfieldSnapshot>, key: string, snap: AirfieldSnapshot): Record<string, AirfieldSnapshot> {
  const rest = Object.entries(airports).filter(([k]) => k !== key);
  return Object.fromEntries([...rest.slice(Math.max(0, rest.length - (MAX_AIRPORTS - 1))), [key, snap]]);
}
