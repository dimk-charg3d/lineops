import { describe, it, expect } from 'vitest';
import {
  buildRoute, routeKey, headingOf, normAngle, pointAt, headingAt, projectOnRoute, findManeuvers, nextStep,
  roundDistance, formatDistance, instruction, approach, approachAngle
} from '../navigation';

/** 1 % по x — 40 м, по y — 28 м. Вверх по экрану — убывание y */
const east = (m: number) => m / 40;
const north = (m: number) => -m / 28;

/** 140 м на север, затем 200 м на восток: поворот направо на 140-м метре */
const L = buildRoute([{ x: 0, y: 20 }, { x: 0, y: 20 + north(140) }, { x: east(200), y: 20 + north(140) }]);

describe('навигация: геометрия маршрута', () => {
  it('длина считается в метрах, а не в процентах поля', () => {
    expect(L.total).toBeCloseTo(340, 5);
    expect(buildRoute([{ x: 0, y: 0 }, { x: 1, y: 0 }]).total).toBeCloseTo(40, 5);
    expect(buildRoute([{ x: 0, y: 0 }, { x: 0, y: 1 }]).total).toBeCloseTo(28, 5);
  });

  it('совпадающие подряд точки выбрасываются, пустой и одноточечный маршрут не ломаются', () => {
    expect(buildRoute([{ x: 1, y: 1 }, { x: 1, y: 1 }, { x: 2, y: 1 }]).pts).toHaveLength(2);
    expect(buildRoute([]).total).toBe(0);
    expect(pointAt(buildRoute([{ x: 3, y: 3 }]), 50)).toEqual({ x: 120, y: 84 });
  });

  it('курс: вверх — 0, вправо — π/2, влево — −π/2; повороты нормируются', () => {
    expect(headingOf({ x: 0, y: 0 }, { x: 0, y: -10 })).toBeCloseTo(0, 5);
    expect(headingOf({ x: 0, y: 0 }, { x: 10, y: 0 })).toBeCloseTo(Math.PI / 2, 5);
    expect(headingOf({ x: 0, y: 0 }, { x: -10, y: 0 })).toBeCloseTo(-Math.PI / 2, 5);
    expect(normAngle(3 * Math.PI / 2)).toBeCloseTo(-Math.PI / 2, 5);
    expect(normAngle(-3 * Math.PI)).toBeCloseTo(Math.PI, 5);
  });

  it('точка на расстоянии s лежит на маршруте, за краями — крайние точки', () => {
    expect(pointAt(L, 70)).toEqual({ x: 0, y: (20 - 70 / 28) * 28 });
    const corner = pointAt(L, 140);
    expect(corner.x).toBeCloseTo(0, 5);
    expect(pointAt(L, 240).x).toBeCloseTo(100, 5);
    expect(pointAt(L, -5)).toEqual(L.pts[0]);
    expect(pointAt(L, 9999)).toEqual(L.pts[2]);
  });

  it('курс заранее разворачивается в поворот: на подходе взгляд уже вправо', () => {
    expect(headingAt(L, 20)).toBeCloseTo(0, 5);
    const near = headingAt(L, 130); // 10 м до угла: взгляд на 18 м вперёд захватывает поворот
    expect(near).toBeGreaterThan(0.1);
    expect(near).toBeLessThan(Math.PI / 2);
    expect(headingAt(L, 200)).toBeCloseTo(Math.PI / 2, 5);
    expect(headingAt(L, L.total)).toBeCloseTo(Math.PI / 2, 5); // в конце — курс последнего отрезка
  });
});

describe('навигация: положение на маршруте', () => {
  it('точка проецируется на ближайший участок и даёт пройденный путь', () => {
    const p = projectOnRoute(L, { x: 0.3, y: 20 + north(70) }); // 12 м правее маршрута на 70-м метре
    expect(p.s).toBeCloseTo(70, 1);
    expect(p.offset).toBeCloseTo(12, 1);
    expect(projectOnRoute(L, { x: east(100), y: 20 + north(140) }).s).toBeCloseTo(240, 1);
  });

  it('назад по маршруту не возвращается: minS держит метку впереди', () => {
    const back = projectOnRoute(L, { x: 0, y: 20 + north(30) }, 100);
    expect(back.s).toBeGreaterThanOrEqual(100);
  });

  it('петля маршрута не перепрыгивает на встречный участок при minS', () => {
    // туда на восток 200 м и обратно на запад по соседней линии, 8 м севернее
    const loop = buildRoute([{ x: 0, y: 0 }, { x: east(200), y: 0 }, { x: east(200), y: north(8) }, { x: 0, y: north(8) }]);
    const onWay = projectOnRoute(loop, { x: east(100), y: north(3) }, 0);
    expect(onWay.s).toBeCloseTo(100, 0);
    const again = projectOnRoute(loop, { x: east(101), y: north(3) }, onWay.s - 1);
    expect(again.s).toBeGreaterThanOrEqual(99);
    expect(again.s).toBeLessThan(150);
  });
});

describe('навигация: повороты и подсказки', () => {
  it('Г-образный маршрут: один поворот направо на 140-м метре', () => {
    const m = findManeuvers(L);
    expect(m).toHaveLength(1);
    expect(m[0].kind).toBe('right');
    expect(m[0].at).toBeGreaterThan(130);
    expect(m[0].at).toBeLessThan(150);
  });

  it('прямой маршрут и плавный изгиб — без манёвров; влево отличается от вправо', () => {
    expect(findManeuvers(buildRoute([{ x: 0, y: 0 }, { x: east(300), y: 0 }]))).toEqual([]);
    const gentle = buildRoute([{ x: 0, y: 0 }, { x: east(100), y: 0 }, { x: east(200), y: north(30) }, { x: east(300), y: north(60) }]);
    expect(findManeuvers(gentle)).toEqual([]);
    const left = buildRoute([{ x: 0, y: 20 }, { x: 0, y: 20 + north(100) }, { x: -east(150), y: 20 + north(100) }]);
    expect(findManeuvers(left)[0].kind).toBe('left');
  });

  it('дуга на перекрёстке из нескольких точек остаётся одним манёвром', () => {
    const arc = buildRoute([
      { x: 0, y: 20 }, { x: 0, y: 20 + north(100) }, { x: east(8), y: 20 + north(112) },
      { x: east(20), y: 20 + north(120) }, { x: east(150), y: 20 + north(120) }
    ]);
    expect(findManeuvers(arc)).toHaveLength(1);
  });

  it('следующий шаг: до поворота, после поворота — до цели; поворот позади не повторяется', () => {
    const m = findManeuvers(L);
    const before = nextStep(L, m, 40);
    expect(before.kind).toBe('right');
    expect(before.distance).toBeGreaterThan(90);
    expect(before.distance).toBeLessThan(110);
    const after = nextStep(L, m, 200);
    expect(after.kind).toBe('arrive');
    expect(after.distance).toBeCloseTo(140, 0);
  });

  it('округление расстояний и текст подсказки', () => {
    expect([3, 14, 37, 120, 148, 1260].map(roundDistance)).toEqual([5, 15, 40, 100, 150, 1300]);
    expect(formatDistance(1260)).toBe('1,3 км');
    expect(formatDistance(148)).toBe('150 м');
    expect(instruction({ kind: 'right', distance: 148 }, '184')).toBe('Через 150 м направо');
    expect(instruction({ kind: 'left', distance: 6 }, '184')).toBe('Сейчас налево');
    expect(instruction({ kind: 'slight-right', distance: 60 }, '184')).toBe('Через 60 м правее');
    expect(instruction({ kind: 'arrive', distance: 340 }, '184')).toBe('Прямо 350 м до стоянки 184');
    expect(instruction({ kind: 'arrive', distance: 4 }, '184')).toBe('Вы на месте: стоянка 184');
  });
});

describe('навигация: плавное движение', () => {
  it('значение приближается к цели за любое число кадров одинаково и не перелетает', () => {
    const oneStep = approach(0, 100, 1, 0.5);
    let many = 0;
    for (let i = 0; i < 60; i++) many = approach(many, 100, 1 / 60, 0.5);
    expect(many).toBeCloseTo(oneStep, 6);
    expect(oneStep).toBeLessThan(100);
    expect(approach(0, 100, 0, 0.5)).toBe(0);
    expect(approach(5, 100, 1, 0)).toBe(100);
  });

  it('угол идёт по кратчайшей дуге через ±π', () => {
    const a = approachAngle(Math.PI - 0.1, -Math.PI + 0.1, 1, 0.3);
    // кратчайший путь — вперёд через π, а не назад через ноль
    expect(Math.abs(normAngle(a - (Math.PI - 0.1)))).toBeLessThan(0.25);
    expect(Math.abs(a)).toBeGreaterThan(2.9);
  });

  it('ключ маршрута меняется только вместе с самим маршрутом', () => {
    const a = [{ x: 1, y: 2 }, { x: 3, y: 4 }];
    expect(routeKey(a)).toBe(routeKey([{ x: 1, y: 2 }, { x: 3, y: 4 }]));
    expect(routeKey(a)).not.toBe(routeKey([{ x: 1, y: 2 }, { x: 3, y: 4.1 }]));
    expect(routeKey([])).toBe('');
  });
});
