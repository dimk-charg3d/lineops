/**
 * Привязка своей схемы к настоящим координатам по двум GPS-меткам: сдвиг, масштаб и поворот.
 * Без неё телефон инженера работает в условном режиме, относительно своей точки.
 */
import type { AirportElement } from '../types';

const M_PER_PCT_X = 40;
const M_PER_PCT_Y = 28;
const MIN_ANCHOR_M = 50;
const KY = 110540;

export interface CustomGeo {
  toMap(lat: number, lon: number): { x: number; y: number };
  toLatLon(x: number, y: number): { lat: number; lon: number };
}

export function customGeoOf(elements: AirportElement[]): CustomGeo | null {
  const anchors = elements.filter(e => e.kind === 'GEO_ANCHOR' && Number.isFinite(e.lat) && Number.isFinite(e.lon));
  if (anchors.length < 2) return null;
  const [a, b] = anchors;
  const lat0 = a.lat!, lon0 = a.lon!;
  const kx = Math.cos((lat0 * Math.PI) / 180) * 111320;
  const geo = (lat: number, lon: number) => ({ x: (lon - lon0) * kx, y: (lat0 - lat) * KY });
  const ga = geo(a.lat!, a.lon!), gb = geo(b.lat!, b.lon!);
  const ma = { x: a.x * M_PER_PCT_X, y: a.y * M_PER_PCT_Y }, mb = { x: b.x * M_PER_PCT_X, y: b.y * M_PER_PCT_Y };
  const dg = { x: gb.x - ga.x, y: gb.y - ga.y }, dm = { x: mb.x - ma.x, y: mb.y - ma.y };
  const len2 = dg.x ** 2 + dg.y ** 2;
  if (Math.sqrt(len2) < MIN_ANCHOR_M || Math.hypot(dm.x, dm.y) < MIN_ANCHOR_M) return null;
  // Подобие как умножение комплексных чисел: карта = ma + k * (гео - ga)
  const k = { re: (dm.x * dg.x + dm.y * dg.y) / len2, im: (dm.y * dg.x - dm.x * dg.y) / len2 };
  const k2 = k.re ** 2 + k.im ** 2;
  return {
    toMap(lat, lon) {
      const g = geo(lat, lon);
      const d = { x: g.x - ga.x, y: g.y - ga.y };
      return { x: (ma.x + k.re * d.x - k.im * d.y) / M_PER_PCT_X, y: (ma.y + k.im * d.x + k.re * d.y) / M_PER_PCT_Y };
    },
    toLatLon(x, y) {
      const d = { x: x * M_PER_PCT_X - ma.x, y: y * M_PER_PCT_Y - ma.y };
      const g = { x: ga.x + (k.re * d.x + k.im * d.y) / k2, y: ga.y + (k.re * d.y - k.im * d.x) / k2 };
      return { lat: lat0 - g.y / KY, lon: lon0 + g.x / kx };
    }
  };
}
