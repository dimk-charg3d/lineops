import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { GpsMapper } from '../gpsTracker';
import { insideMap, latLonToMap } from '../../constants/svo/geo';
import { SVO_NODE_DEFS } from '../../constants/svo/uuee';

describe('GPS инженера', () => {
  it('точка настоящей стоянки из OpenStreetMap ложится на неё же на карте', () => {
    const osm = JSON.parse(fs.readFileSync('scripts/svo/uuee.osm.json', 'utf8'));
    let checked = 0;
    for (const n of SVO_NODE_DEFS.filter(x => x.type === 'STAND')) {
      const way = osm.elements.find((e: any) => e.type === 'way' && e.tags?.aeroway === 'parking_position' && e.tags?.ref === n.label);
      if (!way) continue;
      const near = Math.min(...way.geometry.map((g: any) => { const p = latLonToMap(g.lat, g.lon); return Math.hypot((p.x - n.x) * 40, (p.y - n.y) * 28); }));
      expect(near, n.label).toBeLessThan(80);
      checked++;
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('на аэродроме точка как есть', () => {
    const fix = new GpsMapper().map(55.972, 37.41, 8, { x: 1, y: 1 });
    expect(fix.relative).toBe(false);
    expect(insideMap(fix)).toBe(true);
  });

  it('вне аэродрома: первая точка на месте инженера, дальше настоящее смещение, точка помечена условной', () => {
    const g = new GpsMapper();
    const first = g.map(55.75, 37.62, 10, { x: 40, y: 60 });
    expect(first).toMatchObject({ x: 40, y: 60, relative: true });
    const second = g.map(55.75 - 0.001, 37.62, 10, { x: 40, y: 60 });
    expect((second.y - 60) * 28).toBeCloseTo(110.54, 0);
    expect(second.x).toBeCloseTo(40);
  });
});
