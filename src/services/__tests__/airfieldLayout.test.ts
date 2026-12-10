import { describe, it, expect } from 'vitest';
import { AirportConnection, AirportElement } from '../../types';
import { AIRFIELD_PRESETS } from '../../constants/airfieldPresets';
import { exportAirfieldJson, parseAirfieldJson, roadDistancesFrom, validateAirfield } from '../airfieldLayout';
import { computeCustomAirfieldRoute } from '../airfieldGraph';

const stand = (id: string, x: number, y: number): AirportElement => ({ id, kind: 'STAND', label: id, x, y, aircraftType: 'Airbus A320-200' });
const pto = (id: string, x: number, y: number): AirportElement => ({ id, kind: 'DUTY_STATION', label: id, x, y });
const road = (from: string, to: string, closed?: boolean): AirportConnection => ({ id: `${from}-${to}`, from, to, kind: 'ROAD', closed });

describe('Проверка схемы полигона', () => {
  it('все готовые шаблоны проходят проверку без ошибок', () => {
    for (const preset of AIRFIELD_PRESETS) {
      const report = validateAirfield(preset.elements, preset.connections);
      expect(report.ready, preset.label).toBe(true);
      expect(report.stands, preset.label).toBeGreaterThan(0);
      expect(Object.keys(report.standAccess).length, preset.label).toBe(report.stands);
    }
  });

  it('пустая схема и схема без базы не готовы к запуску', () => {
    expect(validateAirfield([], []).ready).toBe(false);
    const report = validateAirfield([stand('S1', 10, 10)], []);
    expect(report.ready).toBe(false);
    expect(report.issues.some(i => i.level === 'error' && /базы смены/.test(i.text))).toBe(true);
  });

  it('находит стоянку, до которой нет дороги от базы', () => {
    const els = [pto('P', 10, 10), stand('S1', 20, 10), stand('S2', 40, 10)];
    const report = validateAirfield(els, [road('P', 'S1')]);
    expect(report.ready).toBe(false);
    const issue = report.issues.find(i => i.level === 'error');
    expect(issue?.elementIds).toEqual(['S2']);
  });

  it('перекрытая дорога разрывает связность и исключается из маршрута', () => {
    const els = [pto('P', 10, 10), stand('S1', 20, 10)];
    expect(validateAirfield(els, [road('P', 'S1')]).ready).toBe(true);
    expect(validateAirfield(els, [road('P', 'S1', true)]).ready).toBe(false);

    // Объезд: прямая дорога перекрыта, остается путь через узел
    const detour: AirportElement[] = [...els, { id: 'W', kind: 'WAYPOINT', label: '', x: 15, y: 30 }];
    const conns = [road('P', 'S1', true), road('P', 'W'), road('W', 'S1')];
    const direct = roadDistancesFrom(['P'], detour, [road('P', 'S1')]).get('S1')!;
    const around = roadDistancesFrom(['P'], detour, conns).get('S1')!;
    expect(around).toBeGreaterThan(direct * 2);
    const route = computeCustomAirfieldRoute(detour[0], detour[1], detour, conns);
    expect(route.reachable).toBe(true);
    expect(route.distanceMeters).toBeGreaterThan(direct * 2);
  });

  it('предупреждает, если до стоянки пешком дольше 15 минут', () => {
    // 50 единиц по горизонтали = 2000 м: пешком 26.7 мин, на машине 6 мин
    const els = [pto('P', 10, 10), stand('FAR', 60, 10)];
    const report = validateAirfield(els, [road('P', 'FAR')]);
    expect(report.ready).toBe(true);
    expect(report.standAccess.FAR.meters).toBeCloseTo(2000, 0);
    expect(report.standAccess.FAR.walkMin).toBeGreaterThan(15);
    expect(report.standAccess.FAR.driveMin).toBeLessThan(15);
    expect(report.issues.some(i => i.level === 'warning' && i.elementIds.includes('FAR'))).toBe(true);
  });
});

describe('Обмен схемами через JSON', () => {
  it('экспорт и импорт возвращают ту же схему', () => {
    const preset = AIRFIELD_PRESETS[0];
    const parsed = parseAirfieldJson(exportAirfieldJson(preset));
    expect(parsed.error).toBeUndefined();
    expect(parsed.layout!.elements.map(e => e.id)).toEqual(preset.elements.map(e => e.id));
    expect(parsed.layout!.connections).toHaveLength(preset.connections.length);
  });

  it('отклоняет посторонние файлы с понятной причиной', () => {
    expect(parseAirfieldJson('не json').error).toMatch(/JSON/);
    expect(parseAirfieldJson('{"a":1}').error).toMatch(/схемы полигона/);
    expect(parseAirfieldJson(JSON.stringify({ elements: [pto('P', 1, 1)], connections: [] })).error).toMatch(/стоянки/);
  });

  it('отбрасывает дороги к несуществующим объектам и ограничивает координаты', () => {
    const raw = { elements: [stand('S1', 250, -5), pto('P', 10, 10)], connections: [road('P', 'S1'), road('P', 'GHOST')] };
    const { layout } = parseAirfieldJson(JSON.stringify(raw));
    expect(layout!.connections).toHaveLength(1);
    expect(layout!.elements[0].x).toBe(100);
    expect(layout!.elements[0].y).toBe(0);
  });

  it('сохраняет дорогу-ломаную без from/to: геометрию, скорость, тип и примечание', () => {
    const elements = [stand('S1', 10, 10), pto('P', 20, 20)];
    const curved: AirportConnection = {
      id: 'r1', kind: 'TAXIWAY', points: [{ x: 10, y: 10 }, { x: 15, y: 15 }, { x: 20, y: 20 }],
      spdKmh: 12, roadType: 'taxi', commentary: 'рулёжка у перрона'
    };
    const parsed = parseAirfieldJson(exportAirfieldJson({ elements, connections: [curved] }));
    expect(parsed.error).toBeUndefined();
    expect(parsed.layout!.connections).toEqual([curved]);
  });

  it('не теряет точки ломаной и скорость у дороги from/to', () => {
    const elements = [stand('S1', 10, 10), pto('P', 20, 20)];
    const conn: AirportConnection = { id: 'r2', from: 'P', to: 'S1', kind: 'ROAD', points: [{ x: 12, y: 12 }, { x: 18, y: 18 }], spdKmh: 8 };
    const parsed = parseAirfieldJson(exportAirfieldJson({ elements, connections: [conn] }));
    expect(parsed.error).toBeUndefined();
    expect(parsed.layout!.connections[0]).toMatchObject({ from: 'P', to: 'S1', spdKmh: 8, points: conn.points });
  });
});
