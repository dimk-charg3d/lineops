import { describe, it, expect } from 'vitest';
import { AirTraffic, StandSlot, Flight } from '../airTraffic';
import { buildFlightPlan } from '../aircraftFlight';

/** Игрушечный аэродром: полоса сверху, рулёжка вниз к перрону, ряд стоянок вдоль перронной дороги */
function toyAirport(standCount = 8) {
  const roads = [
    { a: { x: 300, y: 112 }, b: { x: 300, y: 300 } },
    { a: { x: 300, y: 300 }, b: { x: 900, y: 300 } },
    { a: { x: 700, y: 300 }, b: { x: 700, y: 112 } }
  ];
  const runways = [{ a: { x: 100, y: 100 }, b: { x: 900, y: 100 }, width: 12 }];
  const stands = Array.from({ length: standCount }, (_, i) => ({ id: `S${i}`, x: 380 + i * 55, y: 335 }));
  const slotFor = (id: string): StandSlot | null => {
    const st = stands.find(s => s.id === id);
    if (!st) return null;
    const park = { x: st.x, y: 318 };
    return { id, type: 'Airbus A320', park, heading: Math.PI / 2, plan: buildFlightPlan({ roads, runways }, st, park, Math.PI / 2) };
  };
  return { stands, slotFor };
}

function seeded(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

describe('поток рейсов: самолёты живут независимо от вызовов', () => {
  it('рейсы садятся, встают на стоянки, выруливают и улетают', () => {
    const { stands, slotFor } = toyAirport();
    const t = new AirTraffic(stands.map(s => s.id), slotFor, { upm: 0.78, rand: seeded(7), seedParked: 2 });
    const seen = new Set<string>();
    let departed = 0;
    const phases = new Map<number, string>();
    for (let i = 0; i < 4000; i++) {
      t.step(0.5);
      for (const f of t.flights) {
        seen.add(f.phase);
        if (phases.get(f.id) === 'TAKEOFF' && f.phase === 'GONE') departed++;
        phases.set(f.id, f.phase);
      }
    }
    for (const p of ['AIR', 'ROLL', 'TAXI_IN', 'PARKED', 'TURN', 'TAXI_OUT', 'HOLD', 'LINEUP', 'TAKEOFF']) expect(seen.has(p), p).toBe(true);
    expect(phases.size).toBeGreaterThan(10);
    // улетевшие исчезают из потока, а не копятся
    expect(t.flights.length).toBeLessThanOrEqual(12);
    expect(departed + [...phases.values()].filter(p => p === 'TAKEOFF').length).toBeGreaterThan(0);
  });

  it('на полосе одновременно только один борт; посадка не пересекается со взлётом', () => {
    const { stands, slotFor } = toyAirport();
    const t = new AirTraffic(stands.map(s => s.id), slotFor, { upm: 0.78, rand: seeded(11), arrivalEvery: [6, 14], seedParked: 4 });
    let worst = 0;
    for (let i = 0; i < 6000; i++) {
      t.step(0.5);
      const onRunway = t.flights.filter(f =>
        f.phase === 'ROLL' || f.phase === 'LINEUP' ||
        (f.phase === 'TAKEOFF' && f.scale < 1.05) ||
        (f.phase === 'AIR' && f.scale < 1.15 && f.alpha === 1 && Math.abs(f.y - 100) < 14));
      worst = Math.max(worst, onRunway.length);
      expect(onRunway.length, `t=${t.time}`).toBeLessThanOrEqual(1);
    }
    expect(worst).toBe(1);
  });

  it('на заходе выстраивается цепочка бортов с интервалом, перед полосой — очередь на взлёт', () => {
    const { stands, slotFor } = toyAirport(10);
    const t = new AirTraffic(stands.map(s => s.id), slotFor, { upm: 0.78, rand: seeded(3), arrivalEvery: [4, 9], seedParked: 8, dwell: [20, 40], maxFlights: 14 });
    let maxAir = 0, maxHold = 0;
    for (let i = 0; i < 8000; i++) {
      t.step(0.5);
      const c = t.counts();
      maxAir = Math.max(maxAir, c.AIR);
      maxHold = Math.max(maxHold, c.HOLD);
    }
    expect(maxAir).toBeGreaterThanOrEqual(2);
    expect(maxHold).toBeGreaterThanOrEqual(2);
  });

  it('борта на земле не въезжают друг в друга: попутные держат дистанцию, на слиянии младший уступает', () => {
    const { stands, slotFor } = toyAirport(10);
    const t = new AirTraffic(stands.map(s => s.id), slotFor, { upm: 0.78, rand: seeded(5), arrivalEvery: [5, 10], seedParked: 6, dwell: [20, 50], maxFlights: 14 });
    let pairs = 0, overlaps = 0;
    const moving = (f: Flight) => f.phase === 'TAXI_IN' || f.phase === 'TAXI_OUT' || f.phase === 'HOLD';
    for (let i = 0; i < 8000; i++) {
      t.step(0.5);
      const fl = t.flights.filter(moving);
      for (let a = 0; a < fl.length; a++) for (let b = a + 1; b < fl.length; b++) {
        const r = Math.hypot(fl[a].x - fl[b].x, fl[a].y - fl[b].y) / ((fl[a].length + fl[b].length) / 2);
        pairs++;
        if (r < 0.3) overlaps++;
      }
    }
    // борта наезжают друг на друга считанные кадры из тысяч (встречные на разъезде идут по своим сторонам)
    expect(overlaps / pairs).toBeLessThan(0.003);
  });

  it('занятая вызовом стоянка не освобождается и не выбирается под новый рейс', () => {
    const { stands, slotFor } = toyAirport(4);
    const busy = new Set(['S0']);
    const t = new AirTraffic(stands.map(s => s.id), slotFor, { upm: 0.78, rand: seeded(21), seedParked: 4, dwell: [5, 10] });
    for (let i = 0; i < 4000; i++) {
      t.step(0.5, id => busy.has(id));
      if (t.parkedAt('S0')) busy.add('S0');
    }
    // борт на S0 (если встал до вызова) остаётся на месте; новых на S0 нет
    const onS0 = t.flights.filter(f => f.standId === 'S0');
    expect(onS0.every(f => f.phase === 'PARKED')).toBe(true);
  });

  it('без полосы потока нет', () => {
    const slotFor = (id: string): StandSlot | null => ({ id, type: 'A320', park: { x: 1, y: 1 }, heading: 0, plan: buildFlightPlan({ roads: [], runways: [] }, { x: 1, y: 1 }, { x: 1, y: 1 }, 0) });
    const t = new AirTraffic(['A'], slotFor, { upm: 1, rand: seeded(1) });
    for (let i = 0; i < 200; i++) t.step(1);
    expect(t.flights.length).toBe(0);
  });
});

describe('рейсы только под вызовы (карта)', () => {
  it('без вызова бортов нет; вызов — борт садится и рулит на стоянку, стоит, пока вызов открыт, потом улетает', () => {
    const { stands, slotFor } = toyAirport();
    const t = new AirTraffic(stands.map(s => s.id), slotFor, { upm: 0.78, rand: seeded(4), auto: false, dwell: [3, 5] });
    for (let i = 0; i < 400; i++) t.step(0.5);
    expect(t.flights).toHaveLength(0);

    const open = new Set(['S3']);
    expect(t.request('S3', true)).toBe(true);
    expect(t.request('S3', true)).toBe(true);           // повторный вызов на ту же стоянку — тот же борт
    expect(t.flights).toHaveLength(1);
    expect(t.flights[0].phase).toBe('AIR');
    for (let i = 0; i < 2000 && t.flights[0]?.phase !== 'PARKED'; i++) t.step(0.5, id => open.has(id));
    expect(t.flights[0].phase).toBe('PARKED');
    for (let i = 0; i < 400; i++) t.step(0.5, id => open.has(id));
    expect(t.flights[0].phase).toBe('PARKED');          // вызов открыт — стоит

    open.delete('S3');
    for (let i = 0; i < 4000 && t.flights.length; i++) t.step(0.5, id => open.has(id));
    expect(t.flights).toHaveLength(0);                  // вырулил и улетел, новых нет
  });

  it('вызов, бывший до открытия карты: борт сразу на стоянке', () => {
    const { stands, slotFor } = toyAirport();
    const t = new AirTraffic(stands.map(s => s.id), slotFor, { upm: 0.78, rand: seeded(4), auto: false });
    t.request('S1', false);
    expect(t.parkedAt('S1')).toBeDefined();
  });

  it('новый вызов, пока борт разворачивается под вылет, — борт остаётся, второго нет', () => {
    const { stands, slotFor } = toyAirport();
    const t = new AirTraffic(stands.map(s => s.id), slotFor, { upm: 0.78, rand: seeded(4), auto: false, dwell: [1, 1] });
    t.request('S2', false);
    for (let i = 0; i < 20 && t.flights[0].phase === 'PARKED'; i++) t.step(0.2, () => false);
    expect(t.flights[0].phase).toBe('TURN');
    t.request('S2', false);
    expect(t.flights).toHaveLength(1);
    expect(t.flights[0].phase).toBe('PARKED');
  });
});

describe('поток рейсов на карте Шереметьево', () => {
  it('рейсы доходят до стоянок и взлетают по настоящим рулёжкам', async () => {
    const { buildSvoScene, SVO_UNITS_PER_M } = await import('../mapScene');
    const { aircraftSpec } = await import('../aircraftSprite');
    const scene = buildSvoScene();
    const slotFor = (id: string): StandSlot | null => {
      const st = scene.stands.find(x => x.id === id);
      if (!st || st.heading === undefined) return null;
      const spec = aircraftSpec(st.aircraftType, SVO_UNITS_PER_M);
      const tip = st.lead && st.lead.length ? st.lead[st.lead.length - 1] : { x: st.x, y: st.y };
      const park = { x: tip.x - Math.cos(st.heading) * spec.length * 0.5, y: tip.y - Math.sin(st.heading) * spec.length * 0.5 };
      const leads = scene.stands.filter(x => x.lead && x.lead.length >= 2).map(x => x.lead!);
      return { id, type: st.aircraftType, plan: buildFlightPlan({ roads: scene.roads, runways: scene.runways, taxiways: scene.taxiways, leads }, tip, park, st.heading), park, heading: st.heading };
    };
    const t = new AirTraffic(scene.stands.map(s => s.id), slotFor, { upm: SVO_UNITS_PER_M, rand: seeded(42), maxFlights: 16, seedParked: 10 });
    const last = new Map<number, string>();
    let landed = 0, departed = 0;
    for (let i = 0; i < 3600; i++) {          // час модели
      t.step(1);
      // улетевший борт сразу выпадает из потока: считаем тех, кто пропал на взлёте
      const alive = new Set(t.flights.map(f => f.id));
      for (const [id, ph] of last) if (!alive.has(id)) { if (ph === 'TAKEOFF') departed++; last.delete(id); }
      for (const f of t.flights) {
        const prev = last.get(f.id);
        if (prev === 'ROLL' && f.phase === 'TAXI_IN') landed++;
        last.set(f.id, f.phase);
        expect(Number.isFinite(f.x) && Number.isFinite(f.y) && Number.isFinite(f.heading)).toBe(true);
      }
    }
    expect(landed).toBeGreaterThan(5);
    expect(t.counts().PARKED).toBeGreaterThan(0);
    expect(departed).toBeGreaterThan(8);
  }, 60000);
});

describe('рулёжка по осевым Шереметьево', () => {
  it('путь каждой стоянки — по рулёжкам и линии заруливания, а не через перрон и газоны', async () => {
    const { buildSvoScene, SVO_UNITS_PER_M } = await import('../mapScene');
    const scene = buildSvoScene();
    const leads = scene.stands.filter(x => x.lead && x.lead.length >= 2).map(x => x.lead!);
    const lines = [...scene.taxiways, ...leads];
    const off = (p: { x: number; y: number }) => {
      let d = Infinity;
      for (const l of lines) for (let k = 1; k < l.length; k++) {
        const a = l[k - 1], b = l[k], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
        d = Math.min(d, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
      }
      return d / SVO_UNITS_PER_M;
    };
    let worst = 0, apron = 0, checked = 0;
    for (const st of scene.stands) {
      if (!st.lead || st.lead.length < 2) continue;
      const tip = st.lead[st.lead.length - 1];
      const plan = buildFlightPlan({ roads: scene.roads, runways: scene.runways, taxiways: scene.taxiways, leads }, tip, tip, st.heading ?? 0);
      expect(plan.rw, st.id).toBeGreaterThanOrEqual(0);
      // съезд с полосы не в счёт; последние точки — подъезд по перрону к началу линии заруливания
      const pts = plan.taxi.pts;
      pts.slice(3, -6).forEach(p => { worst = Math.max(worst, off(p)); });
      pts.slice(-6, -1).forEach(p => { apron = Math.max(apron, off(p)); });
      checked++;
    }
    expect(checked).toBeGreaterThan(100);
    // сглаживание углов срезает повороты — до 25 м от осевой; к линии заруливания — не дальше 60 м по перрону
    expect(worst).toBeLessThan(25);
    expect(apron).toBeLessThan(60);
  }, 60000);
});

describe('борт вне стоянки в потоке', () => {
  it('на рулёжке — препятствие: борта упираются, за ними очередь, простой копится; убрали — поехали', () => {
    const { stands, slotFor } = toyAirport();
    const t = new AirTraffic(stands.map(s => s.id), slotFor, { upm: 0.78, rand: seeded(5), arrivalEvery: [6, 12], seedParked: 2 });
    for (let i = 0; i < 200; i++) t.step(0.5);
    // рулёжка от полосы к перрону: x = 300, y 112…300
    t.setObstacles([{ x: 300, y: 210, radius: 10 }]);
    let maxWaiting = 0, sawStuck = false, passed = false;
    for (let i = 0; i < 3000; i++) {
      t.step(0.5);
      maxWaiting = Math.max(maxWaiting, t.obstacleImpact().waiting);
      for (const f of t.flights) {
        if (f.stuck) sawStuck = true;
        // никто не проезжает сквозь препятствие
        if (f.phase === 'TAXI_IN' && Math.abs(f.x - 300) < 4 && Math.abs(f.y - 210) < 4) passed = true;
      }
    }
    expect(sawStuck).toBe(true);
    expect(passed).toBe(false);
    expect(maxWaiting).toBeGreaterThanOrEqual(1);
    expect(t.obstacleImpact().delaySec).toBeGreaterThan(60);
    t.setObstacles([]);
    expect(t.obstacleImpact()).toEqual({ waiting: 0, delaySec: 0 });
    for (let i = 0; i < 400; i++) t.step(0.5);
    expect(t.flights.some(f => f.stuck)).toBe(false);
  });

  it('на полосе — полоса закрыта: ни посадок, ни взлётов, заходящие держатся в воздухе', () => {
    const { stands, slotFor } = toyAirport();
    const t = new AirTraffic(stands.map(s => s.id), slotFor, { upm: 0.78, rand: seeded(9), arrivalEvery: [6, 12], seedParked: 4, dwell: [20, 40] });
    for (let i = 0; i < 200; i++) t.step(0.5);
    t.setObstacles([{ x: 500, y: 100, radius: 10, runway: 0 }]);
    // кто уже на полосе — докатывает; дальше новые на неё не выходят
    for (let i = 0; i < 120; i++) t.step(0.5);
    let started = 0;
    const prev = new Map(t.flights.map(f => [f.id, f.phase]));
    for (let i = 0; i < 2000; i++) {
      t.step(0.5);
      for (const f of t.flights) {
        const was = prev.get(f.id);
        if ((f.phase === 'ROLL' && was !== 'ROLL') || (f.phase === 'LINEUP' && was !== 'LINEUP')) started++;
        prev.set(f.id, f.phase);
      }
    }
    expect(started).toBe(0);
    expect(t.obstacleImpact().waiting).toBeGreaterThan(0);
  });
});
