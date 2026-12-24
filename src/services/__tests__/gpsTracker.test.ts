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

  it('поддерживает кастомную проекцию (свой полигон)', () => {
    const customToMap = (lat: number, lon: number) => ({
      x: 50 + (lon - 37.5) * 20,
      y: 50 + (55.9 - lat) * 20
    });
    const g = new GpsMapper(customToMap, p => p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100);
    const fix = g.map(55.9, 37.5, 5, { x: 0, y: 0 });
    expect(fix.relative).toBe(false);
    expect(fix.x).toBeCloseTo(50, 1);
    expect(fix.y).toBeCloseTo(50, 1);
  });

  it('отбрасывает грубые выбросы точности GPS и нулевые координаты', () => {
    const g = new GpsMapper();
    const bad = g.map(55.968, 37.41, 500, { x: 30, y: 40 });
    expect(bad).toMatchObject({ x: 30, y: 40, relative: true });
    const zero = g.map(0, 0, 5, { x: 30, y: 40 });
    expect(zero).toMatchObject({ x: 30, y: 40, relative: true });
  });

  it('вне аэродрома смещение масштабируется по осям карты (40 м × 28 м на единицу)', () => {
    const g = new GpsMapper();
    const start = g.map(55.75, 37.62, 5, { x: 50, y: 50 });
    expect(start).toMatchObject({ x: 50, y: 50, relative: true });
    // Шаг 2 м на север от исходной точки
    const north = g.map(55.75 + 2 / 110540, 37.62, 5, { x: 50, y: 50 });
    expect(north.relative).toBe(true);
    expect(50 - north.y).toBeCloseTo(2 / 28, 2);
    // Шаг 2 м на восток
    const east = g.map(55.75, 37.62 + 2 / (Math.cos((55.75 * Math.PI) / 180) * 111320), 5, { x: 50, y: 50 });
    expect(east.relative).toBe(true);
    expect(east.x - 50).toBeCloseTo(2 / 40, 2);
  });
});
