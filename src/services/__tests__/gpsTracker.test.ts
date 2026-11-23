import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { GpsMapper } from '../gpsTracker';
import { insideMap, latLonToMap } from '../../constants/svo/geo';
import { SVO_NODE_DEFS } from '../../constants/svo/uuee';

describe('GPS инженера', () => {
  it('координаты стоянок из OpenStreetMap ложатся на те же номера официальной схемы', () => {
    const osm = JSON.parse(fs.readFileSync('scripts/svo/uuee.osm.json', 'utf8'));
    const errors: number[] = [];
    for (const n of SVO_NODE_DEFS.filter(x => x.type === 'STAND')) {
      const way = osm.elements.find((e: any) => e.type === 'way' && e.tags?.aeroway === 'parking_position' && e.tags?.ref === n.label);
      if (!way) continue;
      errors.push(Math.min(...way.geometry.map((g: any) => { const p = latLonToMap(g.lat, g.lon); return Math.hypot((p.x - n.x) * 40, (p.y - n.y) * 28); })));
    }
    errors.sort((a, b) => a - b);
    expect(errors.length).toBeGreaterThan(50);
    // Точка стоянки в модели — центр борта, а в OSM — линия: десятки метров расхождения норма, отдельные номера не совпадают
    expect(errors[Math.floor(errors.length * 0.8)]).toBeLessThan(60);
  });

  it('на аэродроме точка как есть', () => {
    const fix = new GpsMapper().map(55.968, 37.41, 8, { x: 1, y: 1 });
    expect(fix.relative).toBe(false);
    expect(insideMap(fix)).toBe(true);
  });

  it('вне аэродрома: первая точка на месте инженера, дальше настоящее смещение, точка помечена условной', () => {
    const g = new GpsMapper();
    const first = g.map(55.75, 37.62, 10, { x: 40, y: 60 });
    expect(first).toMatchObject({ x: 40, y: 60, relative: true });
    const second = g.map(55.75 - 0.001, 37.62, 10, { x: 40, y: 60 });
    // схема повёрнута к северу, масштаб почти единица: важна длина смещения
    expect(Math.hypot((second.x - 40) * 40, (second.y - 60) * 28)).toBeCloseTo(110.54 * 1.0057, 0);
  });

  it('поддерживает кастомную проекцию (полигон ВДНХ)', () => {
    const vdnkhToMap = (lat: number, lon: number) => ({
      x: 50 + (lon - 37.628713) * 62518 / 40,
      y: 50 + (55.833005 - lat) * 110540 / 28
    });
    const g = new GpsMapper(vdnkhToMap, p => p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100);
    const fix = g.map(55.833005, 37.628713, 5, { x: 0, y: 0 });
    expect(fix.relative).toBe(false);
    expect(fix.x).toBeCloseTo(50, 1);
    expect(fix.y).toBeCloseTo(50, 1);
  });

  it('высокочувствительный режим (чувствительность 25x): малейший шаг дает видимое смещение', () => {
    const g = new GpsMapper(undefined, undefined, false, 25.0, true);
    const start = g.map(55.83, 37.63, 5, { x: 50, y: 50 });
    expect(start).toMatchObject({ x: 50, y: 50, relative: true });

    // Шаг на 2 метра на север (dLat ~ 2 / 110540 = 0.0000181)
    const stepNorth = g.map(55.83 + 2 / 110540, 37.63, 5, { x: 50, y: 50 });
    // 2м * 25 / 11.2м/% = 4.46% карты на север (уменьшение y)
    expect(stepNorth.relative).toBe(true);
    expect(stepNorth.y).toBeLessThan(47.0);
    expect(stepNorth.y).toBeGreaterThan(44.0);

    // Шаг на 2 метра на восток (dLon ~ 2 / (cos(55.83)*111320) = 0.000032)
    const stepEast = g.map(55.83, 37.63 + 2 / (Math.cos((55.83 * Math.PI) / 180) * 111320), 5, { x: 50, y: 50 });
    // 2м * 25 / 16.0м/% = 3.125% карты на восток (увеличение x)
    expect(stepEast.relative).toBe(true);
    expect(stepEast.x).toBeGreaterThan(52.0);
    expect(stepEast.x).toBeLessThan(54.0);
  });

  it('подавление микрошума и дрожания (deadband): флуктуация менее 0.3м гасится', () => {
    const g = new GpsMapper(undefined, undefined, false, 25.0, true);
    const start = g.map(55.83, 37.63, 5, { x: 50, y: 50 });
    expect(start).toMatchObject({ x: 50, y: 50, relative: true });

    // Микродрожание 0.2 метра на север (шум неподвижного устройства)
    const noise = g.map(55.83 + 0.2 / 110540, 37.63, 5, { x: 50, y: 50 });
    // Без фильтра при 25x было бы 5м смещения (0.45%), с квадратичным deadband изменение менее 0.1% карты
    expect(Math.abs(noise.y - 50)).toBeLessThan(0.15);
  });
});
