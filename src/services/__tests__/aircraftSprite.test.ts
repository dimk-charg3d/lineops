import { describe, it, expect } from 'vitest';
import { aircraftSpec, approachPoint, arrivalFrame, ARRIVAL_MS } from '../aircraftSprite';

describe('Самолёт на карте', () => {
  it('силуэт зависит от типа: 777 и A350 крупнее A320, SSJ 100 меньше', () => {
    const a320 = aircraftSpec('Airbus A320-200'), b777 = aircraftSpec('Boeing 777-300ER');
    const a350 = aircraftSpec('Airbus A350-900'), ssj = aircraftSpec('Superjet 100'), ms21 = aircraftSpec('МС-21-300');
    expect(b777.length).toBeGreaterThan(a350.length);
    expect(a350.length).toBeGreaterThan(a320.length);
    expect(ssj.length).toBeLessThan(a320.length);
    expect(b777.span).toBeGreaterThan(a320.span);
    expect(ms21.length).toBeGreaterThan(a320.length);
    expect(aircraftSpec('Airbus A321neo').length).toBeGreaterThan(a320.length);
    expect(aircraftSpec(undefined)).toEqual(a320);                 // неизвестный тип — как A320
  });

  it('летит к стоянке со стороны ближайшей ВПП', () => {
    const from = approachPoint({ x: 500, y: 500 }, [{ a: { x: 0, y: 100 }, b: { x: 1000, y: 100 } }, { a: { x: 0, y: 690 }, b: { x: 1000, y: 690 } }]);
    expect(from.y).toBeGreaterThan(500);                           // ближайшая ВПП (y=690) южнее стоянки — самолёт приходит с юга
    expect(Math.hypot(from.x - 500, from.y - 500)).toBeCloseTo(320, 0);
    const none = approachPoint({ x: 500, y: 500 }, []);
    expect(none.x).toBeLessThan(500); expect(none.y).toBeLessThan(500);
  });

  it('кадры прилёта: появляется, снижается, касается стоянки, кольцо, конец', () => {
    const from = { x: 100, y: 100 }, to = { x: 400, y: 300 };
    const f0 = arrivalFrame(0, from, to);
    expect(f0.x).toBe(100); expect(f0.alpha).toBe(0); expect(f0.scale).toBeGreaterThan(2);
    const mid = arrivalFrame(ARRIVAL_MS * 0.4, from, to);
    expect(mid.alpha).toBe(1); expect(mid.scale).toBeLessThan(f0.scale); expect(mid.x).toBeGreaterThan(100); expect(mid.ring).toBeNull();
    const land = arrivalFrame(ARRIVAL_MS * 0.8, from, to);
    expect(land.x).toBeCloseTo(400, 0); expect(land.y).toBeCloseTo(300, 0); expect(land.scale).toBeCloseTo(1, 1); expect(land.ring).not.toBeNull();
    const end = arrivalFrame(ARRIVAL_MS, from, to);
    expect(end.done).toBe(true); expect(end.alpha).toBe(0);
    expect(f0.heading).toBeCloseTo(Math.atan2(200, 300));
    // скорость падает к стоянке: за первую половину пути самолёт проходит больше половины расстояния
    expect(arrivalFrame(ARRIVAL_MS * 0.39, from, to).progress).toBeGreaterThan(0.5);
  });
});
