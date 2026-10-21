/**
 * ============================================================================
 * АЭРОПОРТ АТЛАНТЫ (KATL) — САМЫЙ БОЛЬШОЙ АЭРОПОРТ МИРА
 * ----------------------------------------------------------------------------
 * Hartsfield–Jackson Atlanta International: 7 концурсов (T, A–F), 5 ВПП, по
 * данным аэропорта 192 гейта (152 внутренних и 40 международных); хаб Delta:
 * 968 вылетов в сутки летом 2025 (news.delta.com). Техническое обслуживание
 * Delta — Delta TechOps: ангары TOC-1/2/3 на южной стороне пассажирского перрона.
 *
 * Схема перрона — реальная, из OpenStreetMap (см. katl.ts и scripts/atlanta).
 * Схема загружается лениво: в основную сборку она не входит.
 *
 * Размер смены — оценка, а не публичные данные: штат Delta TechOps в Атланте
 * и график смен компания не публикует. Принято втрое больше, чем в модели
 * Шереметьево (66 / 36 / 18 вместо 22 / 12 / 6), при том что вылетов у Delta
 * в Атланте примерно в шесть раз больше (968 против ~160 в сутки у SVO):
 * полная пропорция даёт ≈ 240 человек, а расчёт и список смены остаются
 * быстрыми на 120. Состав можно изменить в «Состав смены».
 * ============================================================================
 */

import type { AirportConnection, AirportElement } from '../../types';

export interface AtlantaModel {
  elements: AirportElement[];
  connections: AirportConnection[];
  shift: { b1: number; b2: number; catA: number; vehicles: number; couriers: number };
}

export const ATL_SHIFT = { b1: 66, b2: 36, catA: 18, vehicles: 60, couriers: 0 };

/** Справочные данные для подсказки в меню */
export const ATL_INFO = {
  icao: 'KATL',
  title: 'Атланта (KATL)',
  hint: '7 концурсов T, A–F, 217 гейтов на схеме, ангары Delta TOC-1/2/3, 5 ВПП. Схема из OpenStreetMap, смена — оценка'
};

export async function loadAtlanta(): Promise<AtlantaModel> {
  const m = await import('./katl');
  return { elements: m.KATL_ELEMENTS, connections: m.KATL_CONNECTIONS, shift: ATL_SHIFT };
}
