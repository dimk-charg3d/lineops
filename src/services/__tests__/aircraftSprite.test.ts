import { describe, it, expect } from 'vitest';
import { aircraftSpec, choosePark, runwayHint } from '../aircraftSprite';
import { LINK_MAX, arrivalDuration, arrivalFrame, buildFlightPlan, departureDuration, departureFrame, makePath, pathAt, smoothPolyline } from '../aircraftFlight';
import { buildSvoScene } from '../mapScene';
import { SVO_STAND_GROUPS } from '../../constants';

describe('Самолёт на карте: силуэт и место', () => {
  it('силуэт зависит от типа: 777 и A350 крупнее A320, SSJ 100 меньше', () => {
    const a320 = aircraftSpec('Airbus A320-200'), b777 = aircraftSpec('Boeing 777-300ER');
    const a350 = aircraftSpec('Airbus A350-900'), ssj = aircraftSpec('Superjet 100'), ms21 = aircraftSpec('МС-21-300');
    expect(b777.length).toBeGreaterThan(a350.length);
    expect(a350.length).toBeGreaterThan(a320.length);
    expect(ssj.length).toBeLessThan(a320.length);
    expect(b777.span).toBeGreaterThan(a320.span);
    expect(ms21.length).toBeGreaterThan(a320.length);
    expect(aircraftSpec('Airbus A321neo').length).toBeGreaterThan(a320.length);
    expect(b777.wide).toBe(true); expect(a320.wide).toBe(false);
    expect(b777.winglets).toBe(false); expect(a320.winglets).toBe(true);
    expect(aircraftSpec(undefined)).toEqual(a320);
  });

  it('подсказка стороны ВПП', () => {
    expect(runwayHint({ x: 500, y: 500 }, [{ a: { x: 0, y: 100 }, b: { x: 1000, y: 100 } }, { a: { x: 0, y: 690 }, b: { x: 1000, y: 690 } }])).toEqual({ x: 0, y: 1 });
    expect(runwayHint({ x: 500, y: 500 }, [])).toBeNull();
  });

  describe('выбор места парковки', () => {
    const stand = { x: 480, y: 380, w: 50, h: 30 };
    const spec = aircraftSpec('Airbus A320-200');
    const empty = { rects: [], circles: [], roads: [], runways: [], occupied: [] };

    it('не встаёт на дорогу', () => {
      const road = { a: { x: 300, y: 355 }, b: { x: 700, y: 355 } };
      const c = choosePark(stand, spec, { ...empty, roads: [road] }, { x: 0, y: -1 });
      expect(c.u.y).toBeGreaterThan(-0.5);
      expect(choosePark(stand, spec, empty, { x: 0, y: -1 }).u.y).toBeLessThan(-0.9);
    });

    it('обходит уже стоящие самолёты, нос смотрит на плашку', () => {
      const first = choosePark(stand, spec, empty, { x: 0, y: -1 });
      const second = choosePark({ x: 490, y: 380, w: 50, h: 30 }, spec, { ...empty, occupied: [{ pos: first.pos, r: first.radius }] }, { x: 0, y: -1 });
      expect(Math.hypot(second.pos.x - first.pos.x, second.pos.y - first.pos.y)).toBeGreaterThan(first.radius + second.radius - 1);
      expect(first.heading).toBeCloseTo(Math.atan2(-first.u.y, -first.u.x));
    });
  });
});

describe('Рулёжка, посадка и взлёт', () => {
  it('ломаная сглаживается, длина и точка на расстоянии считаются верно', () => {
    const pts = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }];
    const sm = smoothPolyline(pts);
    expect(sm.length).toBeGreaterThan(pts.length);
    const p = makePath(pts, false);
    expect(p.length).toBeCloseTo(200);
    expect(pathAt(p, 50).pos).toEqual({ x: 50, y: 0 });
    expect(pathAt(p, 150).pos.y).toBeCloseTo(50);
    expect(pathAt(p, 150).heading).toBeCloseTo(Math.PI / 2);
  });

  const scene = buildSvoScene();
  const G = SVO_STAND_GROUPS;
  const planFor = (id: string) => {
    const st = scene.stands.find(s => s.id === id)!;
    const spec = aircraftSpec(st.aircraftType);
    const park = choosePark({ x: st.x - st.w / 2, y: st.y - st.h / 2, w: st.w, h: st.h }, spec, { rects: [], circles: [], roads: scene.roads, runways: scene.runways, occupied: [] }, runwayHint(st, scene.runways));
    return { st, park, plan: buildFlightPlan({ roads: scene.roads, runways: scene.runways }, st, park.pos, park.heading) };
  };

  it('маршрут идёт по дорогам: от съезда с ВПП до места стоянки', () => {
    for (const id of [G.B[1], G.E[2], G.F[G.F.length - 1], G.D[3]]) {
      const { park, plan } = planFor(id);
      const pts = plan.taxi.pts;
      expect(pts[0]).toEqual(plan.exit);                               // начало — съезд с ВПП
      expect(Math.hypot(pts[pts.length - 1].x - park.pos.x, pts[pts.length - 1].y - park.pos.y)).toBeLessThan(0.01);
      // съезд лежит на полосе, касание — раньше по ходу посадки
      const rw = scene.runways.find(r => {
        const dx = r.b.x - r.a.x, dy = r.b.y - r.a.y, t = ((plan.exit.x - r.a.x) * dx + (plan.exit.y - r.a.y) * dy) / (dx * dx + dy * dy);
        return Math.hypot(r.a.x + dx * t - plan.exit.x, r.a.y + dy * t - plan.exit.y) < 1;
      });
      expect(rw).toBeTruthy();
      expect(plan.taxi.length).toBeGreaterThan(30);
      expect(Math.hypot(plan.landDir.x, plan.landDir.y)).toBeCloseTo(1);
    }
  });

  it('рулёжка идёт по осям, а не напрямик через перрон', () => {
    const leads = scene.stands.filter(x => x.lead && x.lead.length >= 2).map(x => x.lead!);
    const axes = [...scene.taxiways, ...leads, ...scene.roads.map(r => [r.a, r.b])];
    const near = (p: { x: number; y: number }) => Math.min(...axes.flatMap(l => l.slice(1).map((b, i) => {
      const a = l[i], dx = b.x - a.x, dy = b.y - a.y, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
    })));
    for (const id of [G.E[2], G.F[G.F.length - 1], G.D[2], G.F[0]]) {
      const { st, park } = planFor(id);
      const plan = buildFlightPlan({ roads: scene.roads, runways: scene.runways, taxiways: scene.taxiways, leads }, st, park.pos, park.heading);
      const total = plan.taxi.length;
      const pts = plan.taxi.pts.filter((_, i) => plan.taxi.cum[i] > LINK_MAX + 12 && plan.taxi.cum[i] < total - 40);   // без съезда с полосы и заруливания на место
      expect(Math.max(...pts.map(near)), id).toBeLessThan(16);         // сглаживание углов уводит от оси на считанные единицы
      expect(total, id).toBeGreaterThan(60);                           // а не прямая от ВПП до стоянки
    }
  }, 30_000);

  it('у разных стоянок разные маршруты', () => {
    const a = planFor(G.B[1]).plan, b = planFor(G.F[G.F.length - 1]).plan;
    expect(a.taxi.length).not.toBeCloseTo(b.taxi.length, 0);
  });

  it('прилёт: заход, касание на ВПП, съезд, рулёжка, остановка носом к стоянке', () => {
    const { park, plan } = planFor(G.E[2]);
    const f0 = arrivalFrame(plan, 0);
    expect(f0.stage).toBe('AIR'); expect(f0.alpha).toBe(0); expect(f0.scale).toBeGreaterThan(2);
    const air = arrivalFrame(plan, 900);
    expect(air.scale).toBeLessThan(f0.scale); expect(air.alpha).toBe(1);
    const roll = arrivalFrame(plan, 2500);
    expect(roll.stage).toBe('ROLL'); expect(roll.scale).toBeCloseTo(1);
    const taxi = arrivalFrame(plan, 1900 + 1500 + 600);
    expect(taxi.stage).toBe('TAXI');
    const end = arrivalFrame(plan, arrivalDuration(plan));
    expect(end.done).toBe(true);
    expect(end.x).toBeCloseTo(park.pos.x, 0); expect(end.y).toBeCloseTo(park.pos.y, 0);
    expect(Math.cos(end.heading - park.heading)).toBeGreaterThan(0.999);
  });

  it('вылет: разворот, рулёжка в обратную сторону, выравнивание, разбег, взлёт и исчезновение', () => {
    const { park, plan } = planFor(G.E[2]);
    const start = departureFrame(plan, 0);
    expect(start.stage).toBe('TURN'); expect(start.x).toBeCloseTo(park.pos.x); expect(start.heading).toBeCloseTo(park.heading);
    const turned = departureFrame(plan, 900);
    expect(turned.stage).toBe('TAXI');
    const mid = departureFrame(plan, 900 + 1500);
    expect(mid.stage).toBe('TAXI'); expect(Math.hypot(mid.x - park.pos.x, mid.y - park.pos.y)).toBeGreaterThan(5);
    const total = departureDuration(plan);
    const lineup = departureFrame(plan, total - 2800 - 300);
    expect(lineup.stage).toBe('LINEUP'); expect(lineup.x).toBeCloseTo(plan.exit.x, 0);
    const roll = departureFrame(plan, total - 2800 * 0.4);
    expect(roll.stage).toBe('TAKEOFF'); expect(Math.hypot(roll.x - plan.exit.x, roll.y - plan.exit.y)).toBeGreaterThan(20);
    const climb = departureFrame(plan, total - 200);
    expect(climb.scale).toBeGreaterThan(1.8);
    const end = departureFrame(plan, total);
    expect(end.done).toBe(true); expect(end.alpha).toBeCloseTo(0);
  });

  it('без дорог и ВПП (свой полигон) план всё равно строится', () => {
    const plan = buildFlightPlan({ roads: [], runways: [] }, { x: 400, y: 300 }, { x: 400, y: 270 }, Math.PI / 2);
    expect(plan.taxi.length).toBeGreaterThan(10);
    expect(arrivalFrame(plan, arrivalDuration(plan)).done).toBe(true);
  });
});
