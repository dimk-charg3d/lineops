/**
 * Самолёты у стоянок с вызовами и поток рейсов: прилёт на вызов, стоянка, пока идёт
 * обслуживание, вылет, когда вызовов не осталось. Обновляется раз за кадр перед отрисовкой.
 */
import type { MutableRefObject } from 'react';
import { OtoTask } from '../types/index';
import { aircraftSpec, choosePark, runwayHint } from '../services/aircraftSprite';
import { arrivalDuration, buildFlightPlan, departureDuration, FlightPlan } from '../services/aircraftFlight';
import { AirTraffic, StandSlot, TRAFFIC_TIME_SCALE, TrafficObstacle } from '../services/airTraffic';
import { MapScene, rectOf, SceneStand, SVO_UNITS_PER_M } from '../services/mapScene';

// Самолёт у стоянки: прилетает на вызов, стоит рядом, пока идёт обслуживание, и улетает, когда вызовов не осталось
export type Aircraft = {
  phase: 'ARRIVING' | 'PARKED' | 'DEPARTING';
  start: number;
  plan: FlightPlan;
  park: { x: number; y: number };
  heading: number;
  radius: number;
  aog: boolean;
  /** Прилетел с анимацией: после остановки на стоянке мигнёт кольцо */
  arrived: boolean;
};

/** Поток рейсов сцены и время его последнего шага */
export type TrafficState = { scene: MapScene; sim: AirTraffic; lastMs: number } | null;

export function updateAircraft(o: {
  tasks: OtoTask[];
  scene: MapScene;
  showAircraft: boolean;
  aircraftRef: MutableRefObject<Map<string, Aircraft>>;
  seenTaskIdsRef: MutableRefObject<Set<string> | null>;
  trafficRef: MutableRefObject<TrafficState>;
  /** Борты вне стоянки: на рулёжке — препятствие, на полосе — полоса закрыта */
  obstacles?: TrafficObstacle[];
}) {
  const { tasks, scene, showAircraft, aircraftRef, seenTaskIdsRef, trafficRef } = o;
  const nowMs = performance.now();
  const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const active = new Map<string, OtoTask>();                        // стоянка → вызов (приоритетнее AOG)
  for (const t of tasks) {
    if (t.status === 'COMPLETED') continue;
    const cur = active.get(t.standId);
    if (!cur || (t.priority === 'AOG' && cur.priority !== 'AOG')) active.set(t.standId, t);
  }
  if (!showAircraft) aircraftRef.current.clear();
  const firstFrame = seenTaskIdsRef.current === null;
  const freshIds = firstFrame ? [] : tasks.filter(t => !seenTaskIdsRef.current!.has(t.id)).map(t => t.id);
  const seen = seenTaskIdsRef.current ?? (seenTaskIdsRef.current = new Set());
  tasks.forEach(t => seen.add(t.id));
  const animate = !reduce && freshIds.length <= 6;

  // На настоящем аэродроме борта рулят по осевым рулёжек и заруливают по линии стоянки
  const flightScene = scene.marked
    ? { roads: scene.roads, runways: scene.runways, taxiways: scene.taxiways, leads: leadsOf(scene) }
    : { roads: scene.roads, runways: scene.runways };
  /** Место борта у стоянки и план его полёта; на настоящей стоянке борт ставится носом на конец линии заруливания */
  const computePark = (st: SceneStand, occupied: Array<{ pos: { x: number; y: number }; r: number }>) => {
    const real = scene.marked && st.heading !== undefined;
    const spec = aircraftSpec(st.aircraftType, real ? SVO_UNITS_PER_M : Math.max(0.25, 0.78 * scene.k));
    if (real) {
      const tip = st.lead && st.lead.length ? st.lead[st.lead.length - 1] : { x: st.x, y: st.y };
      const pos = { x: tip.x - Math.cos(st.heading!) * spec.length * 0.5, y: tip.y - Math.sin(st.heading!) * spec.length * 0.5 };
      return { pos, heading: st.heading!, radius: spec.length * 0.5, plan: buildFlightPlan(flightScene, tip, pos, st.heading!) };
    }
    const toBox = (o: { x: number; y: number; w: number; h: number }) => rectOf(o);
    const rects = [
      ...scene.stands.filter(x => x.id !== st.id).map(toBox),
      ...scene.facilities.map(toBox),
      ...scene.terminals.filter(t => t.points && t.points.length > 1).map(t => {
        const xs = t.points!.map(q => q.x), ys = t.points!.map(q => q.y);
        return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
      })
    ];
    const circles = scene.terminals.filter(t => t.arc).map(t => ({ x: t.arc!.cx, y: t.arc!.cy, r: t.arc!.r * 0.9 }));
    const choice = choosePark(toBox(st), spec, {
      rects, circles, roads: scene.roads, runways: scene.runways, bounds: scene.bounds, occupied
    }, runwayHint({ x: st.x, y: st.y }, scene.runways));
    return { pos: choice.pos, heading: choice.heading, radius: choice.radius, plan: buildFlightPlan(flightScene, { x: st.x, y: st.y }, choice.pos, choice.heading) };
  };

  // --- поток рейсов: живёт сам по себе, вызовы его не запускают ---
  if (showAircraft && scene.runways.length > 0) {
    let tr = trafficRef.current;
    if (!tr || tr.scene !== scene) {
      const slotFor = (standId: string): StandSlot | null => {
        const st = scene.stands.find(x => x.id === standId);
        if (!st) return null;
        const c = computePark(st, []);
        return { id: standId, type: st.aircraftType, plan: c.plan, park: c.pos, heading: c.heading };
      };
      tr = {
        scene, lastMs: nowMs,
        sim: new AirTraffic(scene.stands.map(x => x.id), slotFor, {
          upm: scene.marked ? SVO_UNITS_PER_M : Math.max(0.25, 0.78 * scene.k),
          maxFlights: scene.marked ? 16 : Math.max(4, Math.min(9, Math.round(scene.stands.length * 0.6))),
          seedParked: scene.marked ? 10 : Math.max(2, Math.round(scene.stands.length * 0.25))
        })
      };
      trafficRef.current = tr;
    }
    tr.sim.setObstacles(o.obstacles ?? []);
    const dtTraffic = Math.min(0.1, Math.max(0, (nowMs - tr.lastMs) / 1000));
    tr.lastMs = nowMs;
    if (!reduce) tr.sim.step(dtTraffic * TRAFFIC_TIME_SCALE, id => active.has(id) || aircraftRef.current.has(id));
  } else trafficRef.current = null;

  const spawn = (standId: string, task: OtoTask, arriving: boolean) => {
    if (!showAircraft) return;
    const st = scene.stands.find(x => x.id === standId);
    if (!st) return;
    // Настоящий аэродром: вместо борта стоянку с вызовом отмечает яркий кружок (drawMarkedStands)
    if (scene.marked && st.heading !== undefined) return;
    const choice = computePark(st, [...aircraftRef.current.values()].map(o => ({ pos: o.park, r: o.radius })));
    const plan = choice.plan;
    aircraftRef.current.set(standId, {
      phase: arriving ? 'ARRIVING' : 'PARKED', start: nowMs, plan, park: choice.pos,
      heading: choice.heading, radius: choice.radius, aog: task.priority === 'AOG', arrived: arriving
    });
  };
  for (const [standId, task] of active) {
    const ac = aircraftRef.current.get(standId);
    // Если на стоянке уже стоит борт потока, обслуживают его: второй самолёт не рисуем
    if (!ac) {
      if (!trafficRef.current?.sim.occupies(standId)) spawn(standId, task, animate && freshIds.includes(task.id));   // уже стоящие при открытии — сразу на месте
    } else if (task.priority === 'AOG') ac.aog = true;
  }
  for (const [standId, ac] of aircraftRef.current) {
    if (ac.phase === 'ARRIVING' && nowMs - ac.start >= arrivalDuration(ac.plan)) { ac.phase = 'PARKED'; ac.start = nowMs; }
    if (ac.phase === 'PARKED' && !active.has(standId) && nowMs - ac.start > 1200) {
      if (reduce) aircraftRef.current.delete(standId);
      else { ac.phase = 'DEPARTING'; ac.start = nowMs; }
    }
    if (ac.phase === 'DEPARTING' && nowMs - ac.start >= departureDuration(ac.plan)) {
      aircraftRef.current.delete(standId);
      const again = active.get(standId);                             // пока улетал, на стоянку пришёл новый вызов
      if (again) spawn(standId, again, !reduce);
    }
  }
}

/** Линии заруливания стоянок сцены: одна сеть на сцену, а не на каждый кадр */
const leadsCache = new WeakMap<MapScene, Array<Array<{ x: number; y: number }>>>();
function leadsOf(scene: MapScene) {
  let l = leadsCache.get(scene);
  if (!l) { l = scene.stands.filter(s => s.lead && s.lead.length >= 2).map(s => s.lead!); leadsCache.set(scene, l); }
  return l;
}
