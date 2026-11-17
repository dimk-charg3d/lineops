import { describe, it, expect } from 'vitest';
import {
  evaluateWorker,
  canServe,
  categoryAllows,
  aircraftGroupOf,
  demoRatingsFor,
  demoAuthorizationsFor,
  AUTHORIZATION_LABEL,
  AUTHORIZATION_SHORT,
  SIM_TODAY,
  AIRCRAFT_TYPES_BY_GROUP,
  normalizeAircraftType,
  licenseMark
} from '../qualification';
import type { AircraftRating } from '../qualification';
import type { CompanyAuthorization } from '../../types';

const A350 = 'Airbus A350-900';
const A320 = 'Airbus A320-200';

const worker = (categoryCode: 'B1' | 'B2' | 'A', ratings?: AircraftRating[], authorizations?: CompanyAuthorization[]) => ({ categoryCode, ratings, authorizations });

describe('qualification: категория слота', () => {
  it('B1 и B2 строго разделены', () => {
    expect(categoryAllows('B1', 'B2')).toBe(false);
    expect(categoryAllows('B2', 'B1')).toBe(false);
    expect(categoryAllows('B1', 'B1')).toBe(true);
  });

  it('на слот Cat A годятся A и B1, но не B2 (полномочия A включает только отметка B1)', () => {
    expect(categoryAllows('A', 'B1')).toBe(true);
    expect(categoryAllows('A', 'B2')).toBe(false);
    expect(categoryAllows('A', 'A')).toBe(true);
  });

  it('Cat A не заменяет B1', () => {
    expect(categoryAllows('B1', 'A')).toBe(false);
  });
});

describe('qualification: допуск на тип ВС', () => {
  it('без ratings ограничений по типам нет (обратная совместимость)', () => {
    expect(canServe(worker('B1'), 'B1', A350)).toBe(true);
    expect(canServe(worker('B1', []), 'B1', A350)).toBe(true);
  });

  it('тип ВС неизвестен — допуск по типу не применяется', () => {
    const w = worker('B1', [{ aircraftTypes: [A320], validUntil: '2027-01-01' }]);
    expect(canServe(w, 'B1', undefined)).toBe(true);
  });

  it('отметка есть, но без допуска на тип — отказ с причиной', () => {
    const w = worker('B1', [{ aircraftTypes: [A320], validUntil: '2027-01-01' }]);
    const v = evaluateWorker(w, { cat: 'B1', aircraftType: A350 });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.code).toBe('NO_TYPE_RATING');
      expect(v.reason).toBe(`отметка B1.1 есть, но без допуска на ${A350}`);
    }
  });

  it('истёкшая отметка — отказ с датой окончания', () => {
    const w = worker('B1', [{ aircraftTypes: [A350], validUntil: '2026-09-30' }]);
    const v = evaluateWorker(w, { cat: 'B1', aircraftType: A350 });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.code).toBe('EXPIRED');
      expect(v.reason).toBe(`отметка B1.1 на ${A350} истекла 2026-09-30`);
    }
  });

  it('граница срока: в день окончания допуск ещё действует', () => {
    const w = worker('B1', [{ aircraftTypes: [A350], validUntil: '2026-10-12' }]);
    expect(canServe(w, 'B1', A350, '2026-10-12')).toBe(true);
    expect(canServe(w, 'B1', A350, '2026-10-13')).toBe(false);
  });

  it('по умолчанию дата проверки — SIM_TODAY', () => {
    const w = worker('B1', [{ aircraftTypes: [A350], validUntil: SIM_TODAY }]);
    expect(canServe(w, 'B1', A350)).toBe(true);
  });

  it('несколько отметок: действующая перекрывает просроченную', () => {
    const w = worker('B1', [
      { aircraftTypes: [A350], validUntil: '2026-01-01' },
      { aircraftTypes: [A350], validUntil: '2027-01-01' }
    ]);
    expect(canServe(w, 'B1', A350)).toBe(true);
  });

  it('неверная категория отсекается раньше типа ВС', () => {
    const w = worker('B1', [{ aircraftTypes: [A350], validUntil: '2027-01-01' }]);
    const v = evaluateWorker(w, { cat: 'B2', aircraftType: A350 });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.code).toBe('WRONG_CATEGORY');
      expect(v.reason).toBe('нет отметки B2');
    }
  });
});

describe('qualification: справочник типов и демо-допуски', () => {
  it('группы типов ВС определяются', () => {
    expect(aircraftGroupOf(A350)).toBe('WIDE');
    expect(aircraftGroupOf(A320)).toBe('NARROW');
    expect(aircraftGroupOf('Superjet 100')).toBe('REGIONAL');
    expect(aircraftGroupOf('Неизвестный тип')).toBeNull();
    expect(aircraftGroupOf(undefined)).toBeNull();
  });

  it('разные написания SSJ и МС-21 приводятся к одному типу', () => {
    expect(normalizeAircraftType('SSJ-100')).toBe('Superjet 100');
    expect(normalizeAircraftType('Sukhoi Superjet 100')).toBe('Superjet 100');
    expect(normalizeAircraftType('MC-21-300')).toBe('МС-21-300');
    expect(aircraftGroupOf('SSJ-100')).toBe('REGIONAL');
    expect(aircraftGroupOf('МС-21-300')).toBe('NARROW');
  });

  it('на стоянке «SSJ-100» допуск на тип проверяется (раньше пропускался)', () => {
    const noSsj = worker('B1', [{ aircraftTypes: [...AIRCRAFT_TYPES_BY_GROUP.NARROW], validUntil: '2027-06-30' }]);
    const v = evaluateWorker(noSsj, { cat: 'B1', aircraftType: 'SSJ-100' });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.code).toBe('NO_TYPE_RATING');
  });

  it('вертолёты (Ми-8, Ми-38, Ансат, Ка-32) распознаются и маппятся на группу HELICOPTER', () => {
    expect(normalizeAircraftType('Ми-8')).toBe('Ми-8АМТ');
    expect(normalizeAircraftType('Ансат')).toBe('Ансат');
    expect(normalizeAircraftType('Ка-32')).toBe('Ка-32');
    expect(aircraftGroupOf('Ми-8АМТ')).toBe('HELICOPTER');
    expect(aircraftGroupOf('Ансат')).toBe('HELICOPTER');
  });

  it('отметки ФАП-147: самолёты — A1/B1.1, вертолёты — A3/B1.3', () => {
    expect(licenseMark('B1', A320)).toBe('B1.1');
    expect(licenseMark('A', A320)).toBe('A1');
    expect(licenseMark('B1', 'Ми-8АМТ')).toBe('B1.3');
    expect(licenseMark('A', 'Ми-8АМТ')).toBe('A3');
    expect(licenseMark('B2', 'Ми-8АМТ')).toBe('B2');
  });

  it('демо-допуски детерминированы', () => {
    expect(demoRatingsFor(5)).toEqual(demoRatingsFor(5));
  });

  it('каждый 3-й имеет широкофюзеляжные, каждый 7-й из них просрочен', () => {
    const wide = AIRCRAFT_TYPES_BY_GROUP.WIDE[0];
    const hasValidWide = (i: number) => canServe({ categoryCode: 'B1', ratings: demoRatingsFor(i) }, 'B1', wide);
    expect(hasValidWide(1)).toBe(false); // нет допуска вовсе
    expect(hasValidWide(3)).toBe(true);  // действующий
    expect(hasValidWide(21)).toBe(false); // кратен 3 и 7 — просрочен
  });

  it('все обслуживают узкофюзеляжные', () => {
    const narrow = AIRCRAFT_TYPES_BY_GROUP.NARROW;
    for (let i = 0; i < 30; i++) {
      for (const type of narrow) {
        expect(canServe({ categoryCode: 'B1', ratings: demoRatingsFor(i) }, 'B1', type)).toBe(true);
      }
    }
  });
});

describe('qualification: внутриорганизационные допуски (ФАП-285)', () => {
  it('при требовании допуска ФАП-285 сотрудник без допуска отклоняется', () => {
    const w = worker('B1', [{ aircraftTypes: [A320], validUntil: '2027-01-01' }], ['WHEEL_BRAKE']);
    const v = evaluateWorker(w, { cat: 'B1', aircraftType: A320, requiredAuthorization: 'BORESCOPE' });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.code).toBe('NO_AUTHORIZATION');
      expect(v.reason).toContain('нет допуска ФАП-285: Бороскопический контроль');
    }
    expect(canServe(w, 'B1', A320, undefined, 'BORESCOPE')).toBe(false);
  });

  it('сотрудник с требуемым допуском ФАП-285 успешно проходит валидацию', () => {
    const w = worker('B1', [{ aircraftTypes: [A320], validUntil: '2027-01-01' }], ['BORESCOPE', 'WHEEL_BRAKE']);
    const v = evaluateWorker(w, { cat: 'B1', aircraftType: A320, requiredAuthorization: 'BORESCOPE' });
    expect(v.ok).toBe(true);
    expect(canServe(w, 'B1', A320, undefined, 'BORESCOPE')).toBe(true);
  });

  it('демо-авторизации детерминированы и соответствуют категориям', () => {
    const b1_4 = demoAuthorizationsFor(4, 'B1');
    expect(b1_4).toContain('WHEEL_BRAKE');
    expect(b1_4).toContain('ENGINE_RUN_UP');

    const b2_3 = demoAuthorizationsFor(3, 'B2');
    expect(b2_3).toContain('NDT');
  });

  it('ярлыки и аббревиатуры ФАП-285 определены', () => {
    expect(AUTHORIZATION_SHORT.ENGINE_RUN_UP).toBe('RUN-UP');
    expect(AUTHORIZATION_SHORT.BORESCOPE).toBe('BORE');
    expect(AUTHORIZATION_LABEL.ENGINE_RUN_UP).toBeDefined();
  });
});
