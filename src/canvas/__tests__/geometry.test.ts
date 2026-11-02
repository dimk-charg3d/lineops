import { describe, it, expect } from 'vitest';
import { roundPolyline, hairline, screenDash, chainSegments, type Pt } from '../geometry';

const bbox = (pts: Pt[]) => ({
  minX: Math.min(...pts.map(p => p.x)),
  maxX: Math.max(...pts.map(p => p.x)),
  minY: Math.min(...pts.map(p => p.y)),
  maxY: Math.max(...pts.map(p => p.y))
});

describe('roundPolyline', () => {
  it('сохраняет концы и не выводит их за пределы исходной ломаной', () => {
    const pts = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];
    const out = roundPolyline(pts, 2);
    expect(out[0]).toEqual(pts[0]);
    expect(out[out.length - 1]).toEqual(pts[pts.length - 1]);
    const b = bbox(out);
    expect(b.minX).toBeGreaterThanOrEqual(0);
    expect(b.maxX).toBeLessThanOrEqual(10);
    expect(b.minY).toBeGreaterThanOrEqual(0);
    expect(b.maxY).toBeLessThanOrEqual(10);
  });

  it('скругляет прямой угол: вершина не попадает в результат', () => {
    const pts = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];
    const out = roundPolyline(pts, 2);
    expect(out.some(p => p.x === 10 && p.y === 0)).toBe(false);
    const nearest = Math.min(...out.map(p => Math.hypot(p.x - 10, p.y - 0)));
    expect(nearest).toBeGreaterThan(0.01);
  });

  it('прямой участок остаётся прямым', () => {
    const pts = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }];
    const out = roundPolyline(pts, 3);
    for (const p of out) expect(p.y).toBeCloseTo(0, 9);
    expect(out[0]).toEqual({ x: 0, y: 0 });
    expect(out[out.length - 1]).toEqual({ x: 10, y: 0 });
  });

  it('на коротких рёбрах радиус не выходит за половину ребра', () => {
    const pts = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }];
    const out = roundPolyline(pts, 100);
    const b = bbox(out);
    expect(b.minX).toBeGreaterThanOrEqual(0);
    expect(b.maxX).toBeLessThanOrEqual(1);
    expect(b.minY).toBeGreaterThanOrEqual(0);
    expect(b.maxY).toBeLessThanOrEqual(1);
  });

  it('пропускает повторяющиеся точки, не теряя концы', () => {
    const pts = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 2 }];
    const out = roundPolyline(pts, 0.5);
    expect(out[0]).toEqual({ x: 0, y: 0 });
    expect(out[out.length - 1]).toEqual({ x: 2, y: 2 });
  });
});

describe('chainSegments', () => {
  it('сшивает два сегмента с общим концом в одну ломаную', () => {
    const out = chainSegments([
      { a: { x: 0, y: 0 }, b: { x: 1, y: 0 } },
      { a: { x: 1, y: 0 }, b: { x: 2, y: 0 } }
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }]);
  });

  it('не сшивает ветку: в узле с тремя сегментами путь заканчивается', () => {
    const out = chainSegments([
      { a: { x: 0, y: 0 }, b: { x: 1, y: 0 } },
      { a: { x: 1, y: 0 }, b: { x: 2, y: 0 } },
      { a: { x: 1, y: 0 }, b: { x: 1, y: 1 } }
    ]);
    expect(out).toHaveLength(3);
    const flat = out.flat();
    expect(flat).toContainEqual({ x: 0, y: 0 });
    expect(flat).toContainEqual({ x: 2, y: 0 });
    expect(flat).toContainEqual({ x: 1, y: 1 });
  });

  it('замыкает кольцо и не теряет сегменты', () => {
    const out = chainSegments([
      { a: { x: 0, y: 0 }, b: { x: 1, y: 0 } },
      { a: { x: 1, y: 0 }, b: { x: 1, y: 1 } },
      { a: { x: 1, y: 1 }, b: { x: 0, y: 0 } }
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]).toHaveLength(4);
    expect(out[0][0]).toEqual(out[0][3]);
  });

  it('сшивает по координатам с точностью до тысячных', () => {
    const out = chainSegments([
      { a: { x: 0, y: 0 }, b: { x: 1.0000001, y: 0 } },
      { a: { x: 0.9999999, y: 0 }, b: { x: 2, y: 0 } }
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]).toHaveLength(3);
  });
});

describe('толщина и пунктир в экранных пикселях', () => {  it('тонкая линия не тоньше одного пикселя на любом зуме', () => {
    for (const zs of [0.3, 0.5, 0.9, 1.5, 3, 4.5, 6]) {
      expect(hairline(zs) * zs).toBeGreaterThanOrEqual(1 - 1e-9);
    }
  });

  it('пунктир при любом зуме остаётся того же размера на экране', () => {
    const pattern = [9, 7];
    for (const zs of [0.3, 1, 3, 6]) {
      const scaled = screenDash(pattern, zs);
      expect(scaled[0] * zs).toBeCloseTo(9, 9);
      expect(scaled[1] * zs).toBeCloseTo(7, 9);
    }
  });
});
