/**
 * Широта и долгота → единицы карты Шереметьево (0..100). Те же постоянные, что в сборке модели
 * (scripts/svo/build.ts): кадр 4000 × 2800 м. Модель с другой проекцией должна менять и этот файл.
 */
const LAT0 = 55.969, LON0 = 37.415, CX = 60, CY = -410, MPU_X = 40, MPU_Y = 28;

export function latLonToMap(lat: number, lon: number): { x: number; y: number } {
  const mx = (lon - LON0) * Math.cos((LAT0 * Math.PI) / 180) * 111320;
  const my = (LAT0 - lat) * 110540;
  return { x: 50 + (mx - CX) / MPU_X, y: 50 + (my - CY) / MPU_Y };
}

export const insideMap = (p: { x: number; y: number }) => p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100;
