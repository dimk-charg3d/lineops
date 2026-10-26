import { describe, it, expect, afterEach } from 'vitest';
import { KATL_ELEMENTS, KATL_CONNECTIONS } from '../../constants/airports/katl';
import { ATL_SHIFT, loadAtlanta } from '../../constants/airports/atlanta';
import { validateAirfield } from '../airfieldLayout';
import { computeCustomAirfieldRoute, extractCustomFacilities, extractCustomStands } from '../airfieldGraph';
import { aircraftGroupOf } from '../../core/qualification';
import { aircraftSpec } from '../aircraftSprite';
import { ShiftEngine } from '../../engine/ShiftEngine';
import { resetWeatherOverrides } from '../dijkstra';
import { configureVehiclePool } from '../vehiclePool';

describe('Аэропорт Атланты: модель', () => {
  const stands = KATL_ELEMENTS.filter(e => e.kind === 'STAND');

  it('схема из OSM: гейты T и A–F, по числу близко к официальным 192', () => {
    expect(stands.length).toBeGreaterThanOrEqual(192);
    expect(stands.length).toBeLessThanOrEqual(210);
    const byConcourse = new Map<string, number>();
    for (const s of stands) {
      expect(s.label).toMatch(/^[TA-F]\d{1,2}[A-Z]?$/);
      byConcourse.set(s.label[0], (byConcourse.get(s.label[0]) ?? 0) + 1);
    }
    expect([...byConcourse.keys()].sort()).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'T']);
    expect(new Set(stands.map(s => s.label)).size).toBe(stands.length);
  });

  it('базы: ангары Delta TOC-1/2/3, ПТО по концурсам, пять автопарков', () => {
    const labels = (kind: string) => KATL_ELEMENTS.filter(e => e.kind === kind).map(e => e.label).sort();
    expect(labels('HANGAR')).toEqual(['TOC-1', 'TOC-2', 'TOC-3']);
    expect(labels('DUTY_STATION')).toEqual(['ПТО A', 'ПТО B', 'ПТО C', 'ПТО D', 'ПТО E', 'ПТО F', 'ПТО T']);
    expect(labels('PARKING')).toHaveLength(5);
  });

  it('на карте: семь концурсов, терминалы и четыре ВПП, как в жизни', () => {
    const labels = (kind: string) => KATL_ELEMENTS.filter(e => e.kind === kind).map(e => e.label).sort();
    expect(labels('TERMINAL')).toEqual(['A', 'B', 'C', 'D', 'E', 'F', 'T', 'Domestic Terminal', 'International Terminal'].sort());
    expect(labels('RUNWAY')).toHaveLength(4);
    // концурсы вытянуты с севера на юг, ВПП — с запада на восток
    for (const t of KATL_ELEMENTS.filter(e => e.kind === 'TERMINAL' && /^[TA-F]$/.test(e.label))) {
      expect((t.height ?? 0) * 28).toBeGreaterThan((t.width ?? 0) * 40);
    }
    // внутренние ВПП по обе стороны от концурсов
    const ys = KATL_ELEMENTS.filter(e => e.kind === 'RUNWAY').map(e => e.y).sort((a, b) => a - b);
    const conc = KATL_ELEMENTS.filter(e => e.kind === 'TERMINAL' && e.label === 'C')[0].y;
    expect(ys.filter(y => y < conc)).toHaveLength(2);
    expect(ys.filter(y => y > conc)).toHaveLength(2);
  });

  it('схема готова к запуску: нет ошибок, у каждой стоянки есть путь от базы, пешком в регламент почти везде', () => {
    const report = validateAirfield(KATL_ELEMENTS, KATL_CONNECTIONS);
    expect(report.ready).toBe(true);
    expect(report.issues.filter(i => i.level === 'error')).toEqual([]);
    expect(Object.keys(report.standAccess)).toHaveLength(stands.length);
    const slow = Object.values(report.standAccess).filter(v => v.walkMin > 15).length;
    expect(slow).toBe(0);
  });

  it('все связи ссылаются на существующие объекты, идентификаторы уникальны', () => {
    const ids = new Set(KATL_ELEMENTS.map(e => e.id));
    expect(ids.size).toBe(KATL_ELEMENTS.length);
    for (const c of KATL_CONNECTIONS) { expect(ids.has(c.from as string)).toBe(true); expect(ids.has(c.to as string)).toBe(true); }
  });

  it('типы бортов на гейтах известны допускам; все координаты внутри карты', () => {
    for (const s of stands) expect(aircraftGroupOf(s.aircraftType), `${s.label}: ${s.aircraftType}`).not.toBeNull();
    for (const e of KATL_ELEMENTS) { expect(e.x).toBeGreaterThanOrEqual(0); expect(e.x).toBeLessThanOrEqual(100); expect(e.y).toBeGreaterThanOrEqual(0); expect(e.y).toBeLessThanOrEqual(100); }
    expect(aircraftSpec('Boeing 767-300ER').wide).toBe(true);
    expect(aircraftSpec('Boeing 757-200').length).toBeGreaterThan(aircraftSpec('Airbus A220-300').length);
  });

  it('модель лениво подгружается вместе со сменой', async () => {
    const m = await loadAtlanta();
    expect(m.elements).toBe(KATL_ELEMENTS);
    expect(m.shift).toEqual(ATL_SHIFT);
    expect(m.shift.b1 + m.shift.b2 + m.shift.catA).toBe(120);
    expect(extractCustomStands(m.elements)).toHaveLength(stands.length);
    expect(extractCustomFacilities(m.elements).length).toBe(15);
  });
});

describe('Аэропорт Атланты: смена', () => {
  afterEach(() => { resetWeatherOverrides(); configureVehiclePool([], 0); });

  it('смена из 120 человек расставляется быстро, вызов на гейт назначается допущенной бригаде', () => {
    const t0 = performance.now();
    const e = new ShiftEngine({ rand: () => 0.3, airfieldMode: 'CUSTOM', customElements: KATL_ELEMENTS, customConnections: KATL_CONNECTIONS, shiftCounts: { ...ATL_SHIFT } });
    expect(performance.now() - t0).toBeLessThan(4000);
    expect(e.getState().workers).toHaveLength(120);

    e.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'aogDefect' });
    const task = e.getState().tasks[0];
    expect(task.status).toBe('DISPATCHED');
    expect(task.crew.length).toBeGreaterThan(0);
    expect(Number.isFinite(task.maxEtaMinutes)).toBe(true);
    expect(task.maxEtaMinutes).toBeLessThanOrEqual(15);
    // маршрут по дорогам; техник, дежурящий на этой самой стоянке, уже на месте — у него одна точка
    expect(task.crew.every(m => m.waypoints.length >= 2 || (m.waypoints.length === 1 && m.etaMinutes < 1))).toBe(true);
  }, 20000);

  it('спецтехника стоит на всех пяти автопарках', () => {
    const e = new ShiftEngine({ airfieldMode: 'CUSTOM', customElements: KATL_ELEMENTS, customConnections: KATL_CONNECTIONS, shiftCounts: { ...ATL_SHIFT } });
    const pool = e.getState().vehiclePool;
    expect(pool).toHaveLength(5);
    expect(pool.every(p => Object.values(p.kinds ?? {}).some(n => (n ?? 0) > 0))).toBe(true);
  }, 20000);
});

describe('Маршруты по схеме: кэш графа', () => {
  const E = KATL_ELEMENTS;
  const a = { x: E.find(e => e.label === 'A5')!.x, y: E.find(e => e.label === 'A5')!.y };
  const b = { x: E.find(e => e.label === 'D30')!.x, y: E.find(e => e.label === 'D30')!.y };

  it('повторный запрос даёт тот же маршрут, а правка результата не портит кэш', () => {
    const r1 = computeCustomAirfieldRoute(a, b, E, KATL_CONNECTIONS);
    expect(r1.reachable).toBe(true);
    const len = r1.waypoints.length;
    r1.waypoints.length = 0;
    const r2 = computeCustomAirfieldRoute(a, b, E, KATL_CONNECTIONS);
    expect(r2.waypoints.length).toBe(len);
    expect(r2.distanceMeters).toBeGreaterThan(500);
  });

  it('новая схема — новый граф: закрытая дорога меняет маршрут и не берётся из кэша старой', () => {
    const base = computeCustomAirfieldRoute(a, b, E, KATL_CONNECTIONS);
    // закрываем рёбра вдоль найденного пути: объезд длиннее или пути нет
    const path = new Set(base.waypoints.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`));
    const byId = new Map(E.map(e => [e.id, e]));
    const blocked = KATL_CONNECTIONS.map(c => {
      const f = byId.get(c.from as string)!; const t = byId.get(c.to as string)!;
      const mid = `${((f.x + t.x) / 2).toFixed(1)},${((f.y + t.y) / 2).toFixed(1)}`;
      return path.has(`${f.x.toFixed(1)},${f.y.toFixed(1)}`) && path.has(`${t.x.toFixed(1)},${t.y.toFixed(1)}`) && mid ? { ...c, closed: true } : c;
    });
    const detour = computeCustomAirfieldRoute(a, b, E, blocked);
    expect(!detour.reachable || detour.distanceMeters >= base.distanceMeters).toBe(true);
    // старая схема по-прежнему отдаёт прежний маршрут
    expect(computeCustomAirfieldRoute(a, b, E, KATL_CONNECTIONS).distanceMeters).toBe(base.distanceMeters);
  });
});
