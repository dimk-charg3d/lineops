import { describe, it, expect } from 'vitest';
import { aircraftSpec, approachPoint, arrivalFrame, ARRIVAL_MS, departureFrame, DEPART_MS, parkSpot, choosePark } from '../aircraftSprite';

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

  it('стоит рядом с плашкой стоянки, носом к ней, со стороны ВПП', () => {
    const stand = { x: 500, y: 400, w: 50, h: 30 };
    const spec = aircraftSpec('Airbus A320-200');
    const from = { x: 500, y: 80 };                                // ВПП на севере
    const spot = parkSpot(stand, from, spec);
    expect(spot.pos.x).toBeCloseTo(500);
    expect(spot.pos.y).toBeLessThan(400 - 15 - spec.length / 2);   // выше плашки с зазором
    expect(spot.heading).toBeCloseTo(Math.PI / 2);                 // нос смотрит вниз, на стоянку
    expect(spot.u).toEqual({ x: 0, y: -1 });
  });

  it('вылет: разворот на месте, разбег в сторону ВПП, подъём, исчезновение', () => {
    const park = { x: 500, y: 300 }, u = { x: 0, y: -1 }, heading = Math.PI / 2;
    const start = departureFrame(0, park, u, heading);
    expect(start.x).toBe(500); expect(start.y).toBe(300); expect(start.heading).toBeCloseTo(heading);
    const turned = departureFrame(DEPART_MS * 0.25, park, u, heading);
    expect(turned.heading).toBeCloseTo(heading + Math.PI, 1);      // после разворота нос смотрит от стоянки
    expect(turned.y).toBeCloseTo(300, 0);                          // ещё не поехал
    const roll = departureFrame(DEPART_MS * 0.6, park, u, heading);
    expect(roll.y).toBeLessThan(300); expect(roll.scale).toBeCloseTo(1, 1);   // катится по земле
    const climb = departureFrame(DEPART_MS * 0.92, park, u, heading);
    expect(climb.scale).toBeGreaterThan(1.5); expect(climb.y).toBeLessThan(roll.y);
    const end = departureFrame(DEPART_MS, park, u, heading);
    expect(end.done).toBe(true); expect(end.alpha).toBe(0);
  });

  describe('выбор места парковки', () => {
    const stand = { x: 480, y: 380, w: 50, h: 30 };                // центр (505, 395)
    const spec = aircraftSpec('Airbus A320-200');
    const empty = { rects: [], circles: [], roads: [], runways: [], occupied: [] };

    it('не встаёт на дорогу: с какой стороны проходит дорога, с той самолёта нет', () => {
      const road = { a: { x: 300, y: 364 }, b: { x: 700, y: 364 } };   // дорога прямо там, где встал бы самолёт сверху
      const c = choosePark(stand, spec, { ...empty, roads: [road] }, { x: 0, y: -1 });
      expect(c.u.y).toBeGreaterThan(-0.5);                             // не «вверх», на дорогу
      const free = choosePark(stand, spec, empty, { x: 0, y: -1 });
      expect(free.u.y).toBeLessThan(-0.9);                             // без помех — со стороны ВПП (вверх)
    });

    it('обходит соседей и уже стоящие самолёты, у соседних стоянок направления разные', () => {
      const first = choosePark(stand, spec, empty, { x: 0, y: -1 });
      const neighbor = { x: 490, y: 380, w: 50, h: 30 };            // стоянка почти вплотную: «верх» уже занят
      const second = choosePark(neighbor, spec, { ...empty, occupied: [{ pos: first.pos, r: first.radius }] }, { x: 0, y: -1 });
      expect(Math.hypot(second.pos.x - first.pos.x, second.pos.y - first.pos.y)).toBeGreaterThan(first.radius + second.radius - 1);
      expect(second.u).not.toEqual(first.u);
    });

    it('прилёт идёт вдоль выбранной стороны: нос на стоянке смотрит на плашку, точка появления дальше по u', () => {
      const c = choosePark(stand, spec, empty, { x: 0, y: -1 }, 240);
      expect(c.heading).toBeCloseTo(Math.atan2(-c.u.y, -c.u.x));
      expect(Math.hypot(c.from.x - c.pos.x, c.from.y - c.pos.y)).toBeCloseTo(240);
    });
  });
});
