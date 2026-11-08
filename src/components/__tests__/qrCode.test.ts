/** Фирменный QR с знаком в центре читается: растр раскладки распознаёт тот же декодер, что в приложении */
import { describe, expect, it } from 'vitest';
import jsQR from 'jsqr';
import { qrLayout } from '../QrCode';

/** Скруглённый прямоугольник [x0, x0 + w) × [y0, y0 + w) с радиусом rad содержит точку */
const inRound = (x: number, y: number, x0: number, y0: number, w: number, rad: number) => {
  if (x < x0 || y < y0 || x >= x0 + w || y >= y0 + w) return false;
  const dx = Math.max(x0 + rad - x, 0, x - (x0 + w - rad)), dy = Math.max(y0 + rad - y, 0, y - (y0 + w - rad));
  return dx * dx + dy * dy <= rad * rad;
};

/** Растр раскладки как в SVG: квадратные модули, «глаза» — скруглённое кольцо и центр, место под знак белое */
function raster(value: string, px = 8) {
  const l = qrLayout(value);
  const pad = 4;
  const side = (l.n + pad * 2) * px;
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  const dark = (x: number, y: number) => { const i = (y * side + x) * 4; data[i] = data[i + 1] = data[i + 2] = 20; };
  const at = (m: number) => (m + pad) * px;
  for (const [r, c] of l.dots) for (let y = 0; y < px; y++) for (let x = 0; x < px; x++) dark(at(c) + x, at(r) + y);
  for (const [r, c] of l.eyes) {
    for (let y = 0; y < 7 * px; y++) for (let x = 0; x < 7 * px; x++) {
      const fx = (x + 0.5) / px, fy = (y + 0.5) / px;
      const ring = inRound(fx, fy, 0, 0, 7, 2.3) && !inRound(fx, fy, 1, 1, 5, 1.3);
      if (ring || inRound(fx, fy, 2, 2, 3, 0.9)) dark(at(c) + x, at(r) + y);
    }
  }
  return { data, side, layout: l };
}

describe('QR LineOps', () => {
  const values = [
    'https://t.me/lineops_bot?start=K7Q2_B1-07',
    'https://charg3d.ru/lineops/report.html?room=K7Q2',
    'https://t.me/lineops_bot?start=K7Q2_LEAD',
    'https://charg3d.ru/lineops/#/engineer?room=K7Q2&w=B1-07'
  ];
  it.each(values)('читается со знаком в центре: %s', value => {
    const { data, side, layout } = raster(value);
    expect(layout.logo.size).toBeGreaterThanOrEqual(5);
    expect(jsQR(data, side, side)?.data).toBe(value);
  });
});
