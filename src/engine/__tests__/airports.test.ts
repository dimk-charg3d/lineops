import { describe, it, expect, afterEach } from 'vitest';
import { ShiftEngine } from '../ShiftEngine';
import { airportKeyOf, rememberAirport, MAX_AIRPORTS } from '../airports';
import { crewNames } from '../../services/shiftSpawner';
import { phoneFor } from '../../utils/contact';
import { resetWeatherOverrides } from '../../services/dijkstra';
import { DEFAULT_CUSTOM_CONNECTIONS, DEFAULT_CUSTOM_ELEMENTS, TECHNICIAN_NAMES } from '../../constants';
import type { AirportConnection, AirportElement } from '../../types';
import type { AirfieldSnapshot } from '../types';

const A_EL = DEFAULT_CUSTOM_ELEMENTS as AirportElement[];
const A_CN = DEFAULT_CUSTOM_CONNECTIONS as AirportConnection[];
// «Другой аэропорт»: та же схема, сдвинутая база
const B_EL = A_EL.map((e, i) => (i === 0 ? { ...e, x: e.x + 3 } : e));

const engine = () => new ShiftEngine({ now: () => 0, rand: () => 0.5, airfieldMode: "SVO" });
const names = (e: ShiftEngine) => e.getState().workers.map(w => w.name);
const hire = { lastName: 'Соколова', firstName: 'Анна', categoryCode: 'B2' as const, vehicle: 'WALK' as const };

describe('смена у каждого аэропорта своя', () => {
  afterEach(() => resetWeatherOverrides());

  it('аэропорт узнаётся по схеме; перекрытая дорога — тот же аэропорт', () => {
    expect(airportKeyOf('SVO', A_EL, A_CN)).toBe('SVO');
    const a = airportKeyOf('CUSTOM', A_EL, A_CN);
    expect(a).toMatch(/^CUSTOM:/);
    expect(airportKeyOf('CUSTOM', B_EL, A_CN)).not.toBe(a);
    expect(airportKeyOf('CUSTOM', A_EL, A_CN.map((c, i) => (i === 0 ? { ...c, closed: true } : c)))).toBe(a);
  });

  it('фамилии: у Шереметьево прежние, у другого аэропорта — свои, без повторов и без совпадений с Шереметьево', () => {
    expect(crewNames('SVO', 3)).toEqual(TECHNICIAN_NAMES.slice(0, 3));
    const a = crewNames('CUSTOM:a', 80);
    expect(new Set(a).size).toBe(80);
    expect(a.some(n => TECHNICIAN_NAMES.includes(n))).toBe(false);
    expect(crewNames('CUSTOM:a', 80)).toEqual(a);
    expect(crewNames('CUSTOM:b', 80)).not.toEqual(a);
  });

  it('на другом аэропорту другие люди; вернулись — смена, вызовы и принятые те же', () => {
    const e = engine();
    const svo = names(e);
    e.dispatch({ type: 'ADD_WORKER', worker: { ...hire, baseId: e.getFacilities().find(f => f.type !== 'PARKING')!.id } });
    const svoCount = e.getState().workers.length;

    e.dispatch({ type: 'SET_AIRFIELD', mode: 'CUSTOM', customElements: A_EL, customConnections: A_CN });
    const custom = names(e);
    expect(custom.some(n => svo.includes(n))).toBe(false);
    // И телефоны свои: у смены Шереметьево номер по табельному, здесь — другой
    expect(e.getState().workers[0].phone).toMatch(/^\+7 9\d\d /);
    expect(e.getState().workers[0].phone).not.toBe(phoneFor(e.getState().workers[0].id));
    // Принятый на Шереметьево сюда не переходит
    expect(e.getState().workers.some(w => w.fullName === 'Соколова Анна')).toBe(false);

    e.dispatch({ type: 'SET_AIRFIELD', mode: 'CUSTOM', customElements: B_EL, customConnections: A_CN });
    expect(names(e)).not.toEqual(custom);

    e.dispatch({ type: 'SET_AIRFIELD', mode: 'SVO', customElements: B_EL, customConnections: A_CN });
    expect(e.getState().workers).toHaveLength(svoCount);
    expect(e.getState().workers.some(w => w.fullName === 'Соколова Анна')).toBe(true);

    e.dispatch({ type: 'SET_AIRFIELD', mode: 'CUSTOM', customElements: A_EL, customConnections: A_CN });
    expect(names(e)).toEqual(custom);
  });

  it('численность у каждого аэропорта своя', () => {
    const e = engine();
    e.dispatch({ type: 'CONFIGURE_SHIFT', b1: 3, b2: 2, catA: 1, vehicles: 2 });
    e.dispatch({ type: 'SET_AIRFIELD', mode: 'CUSTOM', customElements: A_EL, customConnections: A_CN });
    e.dispatch({ type: 'CONFIGURE_SHIFT', b1: 5, b2: 1, catA: 1, vehicles: 2 });
    e.dispatch({ type: 'SET_AIRFIELD', mode: 'SVO', customElements: A_EL, customConnections: A_CN });
    expect(e.getState().shiftCounts).toMatchObject({ b1: 3, b2: 2, catA: 1 });
    e.dispatch({ type: 'SET_AIRFIELD', mode: 'CUSTOM', customElements: A_EL, customConnections: A_CN });
    expect(e.getState().shiftCounts).toMatchObject({ b1: 5, b2: 1, catA: 1 });
  });

  it('смены аэропортов переживают сохранение; старый снимок (SVO + свой полигон) читается', () => {
    const e = engine();
    const svo = names(e);
    e.dispatch({ type: 'SET_AIRFIELD', mode: 'CUSTOM', customElements: A_EL, customConnections: A_CN });
    const r = ShiftEngine.restore(e.snapshot());
    r.dispatch({ type: 'SET_AIRFIELD', mode: 'SVO', customElements: A_EL, customConnections: A_CN });
    expect(names(r)).toEqual(svo);

    const legacy = { ...e.snapshot(), airports: undefined, modeSnapshots: { SVO: e.snapshot().airports!.SVO } };
    const l = ShiftEngine.restore(legacy);
    l.dispatch({ type: 'SET_AIRFIELD', mode: 'SVO', customElements: A_EL, customConnections: A_CN });
    expect(names(l)).toEqual(svo);
  });

  it('ядро помнит не больше MAX_AIRPORTS аэропортов: давно покинутый забывается', () => {
    const snap = {} as AirfieldSnapshot;
    let m: Record<string, AirfieldSnapshot> = {};
    for (let i = 0; i < MAX_AIRPORTS + 3; i++) m = rememberAirport(m, `K${i}`, snap);
    expect(Object.keys(m)).toHaveLength(MAX_AIRPORTS);
    expect(m.K0).toBeUndefined();
    m = rememberAirport(m, 'K5', snap);
    expect(Object.keys(m).at(-1)).toBe('K5');
  });
});
