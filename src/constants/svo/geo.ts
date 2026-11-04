/**
 * Широта и долгота → единицы карты Шереметьево (0..100). Постоянные пишет сборка модели
 * (scripts/svo/build.ts): географические метры → метры схемы подобием, затем кадр 4000 × 2800 м.
 */
import { SVO_GEO } from './uuee';

export function latLonToMap(lat: number, lon: number): { x: number; y: number } {
  const { lat0, lon0, k, c, cx, cy } = SVO_GEO;
  const gx = (lon - lon0) * Math.cos((lat0 * Math.PI) / 180) * 111320;
  const gy = (lat0 - lat) * 110540;
  const mx = k[0] * gx - k[1] * gy + c[0];
  const my = k[1] * gx + k[0] * gy + c[1];
  return { x: 50 + (mx - cx) / 40, y: 50 + (my - cy) / 28 };
}

/** Единицы карты → широта и долгота: обратное к latLonToMap */
export function mapToLatLon(x: number, y: number): { lat: number; lon: number } {
  const { lat0, lon0, k, c, cx, cy } = SVO_GEO;
  const dx = cx + (x - 50) * 40 - c[0];
  const dy = cy + (y - 50) * 28 - c[1];
  const n = k[0] * k[0] + k[1] * k[1];
  const gx = (k[0] * dx + k[1] * dy) / n;
  const gy = (k[0] * dy - k[1] * dx) / n;
  return { lat: lat0 - gy / 110540, lon: lon0 + gx / (Math.cos((lat0 * Math.PI) / 180) * 111320) };
}

export const insideMap = (p: { x: number; y: number }) => p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100;
