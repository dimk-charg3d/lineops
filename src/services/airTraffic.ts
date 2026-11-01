/**
 * ============================================================================
 * ПОТОК РЕЙСОВ: ЗАХОД, РУЛЁЖКА, СТОЯНКА, ОЧЕРЕДЬ И ВЗЛЁТ
 * ----------------------------------------------------------------------------
 * Рейсы заходят на посадку, садятся, рулят на стоянку, стоят, выруливают, ждут
 * перед полосой в очереди и взлетают. На карте (auto: false) борт появляется
 * только под вызов: request() сажает его на стоянку вызова, а улетает он, когда
 * вызов закрыт (blocked в step). С auto: true поток живёт сам — случайные рейсы
 * на свободные стоянки (так проверяются очереди и полоса в тестах).
 *
 * Как устроена очередь:
 *   - полоса занимается во времени: каждая посадка и каждый взлёт резервируют
 *     окно «короткая финальная → пробег → освобождение». Заходящий рейс получает
 *     ближайшее окно, свободное от чужих, и подлетает так, чтобы коснуться в
 *     свой срок: на заходе выстраивается цепочка бортов с интервалом;
 *   - на земле борт, перед носом которого другой борт, останавливается: так
 *     сами собой образуются очереди на рулёжке и перед полосой. Если два борта
 *     едут навстречу, едут по разным сторонам дороги (правостороннее движение);
 *   - взлёт получает первый в очереди перед полосой, когда окно свободно от
 *     посадок. Пока кто-то ждёт взлёта дольше положенного, новых посадок нет —
 *     вылетающие не голодают.
 *
 * Время здесь — секунды модели (дальше ускоряется вызывающим кодом). Чистые
 * функции и класс без Canvas и React: поведение проверяется тестами.
 * ============================================================================
 */

import { FlightPlan, Path, pathAt, reversePath } from './aircraftFlight';
import { aircraftSpec } from './aircraftSprite';

export interface Pt { x: number; y: number }

/** Во сколько раз поток идёт быстрее реального времени, чтобы на карте что-то происходило */
export const TRAFFIC_TIME_SCALE = 4;

export type TrafficPhase = 'AIR' | 'ROLL' | 'TAXI_IN' | 'PARKED' | 'TURN' | 'TAXI_OUT' | 'HOLD' | 'LINEUP' | 'TAKEOFF' | 'GONE';

/** Что нужно знать о стоянке, чтобы рейс мог на ней встать: план полёта и место борта */
export interface StandSlot {
  id: string;
  type: string;
  plan: FlightPlan;
  /** Центр борта на стоянке */
  park: Pt;
  heading: number;
}

export interface TrafficOptions {
  rand?: () => number;
  /** Логических единиц карты в метре: от неё зависят скорости */
  upm: number;
  /** Сколько бортов может быть в потоке одновременно */
  maxFlights?: number;
  /** Интервал между новыми рейсами на заходе, с модели: [мин, макс] */
  arrivalEvery?: [number, number];
  /** Сколько бортов уже стоит на стоянках к началу */
  seedParked?: number;
  /** Сколько борт стоит на стоянке, с модели: [мин, макс] */
  dwell?: [number, number];
  /** Свои рейсы на случайные стоянки; false — борта только по request() */
  auto?: boolean;
}

export interface Flight {
  id: number;
  callsign: string;
  standId: string;
  type: string;
  phase: TrafficPhase;
  x: number;
  y: number;
  heading: number;
  /** Высота: 1 — на земле, больше — ближе к камере */
  scale: number;
  alpha: number;
  /** Длина борта на карте, единиц: нужна для разноса бортов на земле */
  length: number;
  /** Борт тормозит ради впереди идущего */
  blocked: boolean;
  /** Сколько секунд модели борт стоит в очереди перед полосой */
  holdWait: number;
  /** Упёрся в борт, вставший вне стоянки (препятствие на рулёжке) */
  stuck: boolean;
}

/**
 * Борт вне стоянки для потока (services/offStand.ts): точка, которую не объехать.
 * На рулёжке — препятствие по курсу, за ним встаёт очередь; runway — номер полосы
 * сцены: полоса закрыта, заходящие держатся в зоне ожидания, вылетающие ждут.
 */
export interface TrafficObstacle { x: number; y: number; radius: number; runway?: number }

/** Во что обходится препятствие прямо сейчас: сколько бортов ждут и сколько уже прождали (с модели) */
export interface ObstacleImpact { waiting: number; delaySec: number }

interface State extends Flight {
  slot: StandSlot;
  rw: number;
  tTouch: number;
  dist: number;
  speed: number;
  timer: number;
  back: Path | null;
  holdSince: number;
  blockedFor: number;
  ignoreUntil: number;
  grantedAt: number;
  /** Направление движения по дороге: у борта в очереди нос уже повёрнут к полосе, а ехать ему вдоль дороги */
  course: number;
  /** Кого борт пропускает прямо сейчас */
  blockedBy: State | null;
}

// ---------- параметры движения (м, с) ----------

const V_APPROACH = 65;        // скорость захода и касания, м/с
const V_EXIT = 16;            // скорость на съезде с полосы
const V_TAXI = 9;
const A_ACC = 1.6;
const A_DEC = 2.4;
const T_TURN = 5;             // разворот на стоянке, с
const T_LINEUP = 8;           // выход на полосу, с
const T_TAKEOFF = 28;         // разбег и подъём, с
const LIFT_AT = 0.55;         // доля разбега, после которой борт в воздухе
const LANE = 0.18;            // смещение вправо по движению, доли длины борта
const MAX_LEAD = 110;         // дальше этого срока посадку не планируем, с
const DEP_STARVE = 18;        // столько ждёт вылетающий — и новые посадки не планируются, с

const smooth = (t: number) => { const c = Math.max(0, Math.min(1, t)); return c * c * (3 - 2 * c); };
const approach = (v: number, target: number, up: number, down: number, dt: number) =>
  v < target ? Math.min(target, v + up * dt) : Math.max(target, v - down * dt);
const lerpAngle = (a: number, b: number, t: number) => {
  const d = ((b - a + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  return a + d * t;
};
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

interface Window { from: number; to: number; id: number }

const CODES = ['SU', 'S7', 'U6', 'DP', 'FV', 'UT', 'N4', 'Y7'];

export class AirTraffic {
  readonly flights: State[] = [];
  time = 0;

  private nextId = 1;
  private spawnIn = 4;
  private readonly rand: () => number;
  private readonly upm: number;
  private readonly maxFlights: number;
  private readonly every: [number, number];
  private readonly dwell: [number, number];
  private readonly windows = new Map<number, Window[]>();
  private readonly slotOf = new Map<string, StandSlot | null>();
  private seeded = false;
  private readonly seedParked: number;
  private readonly auto: boolean;
  private obstacles: TrafficObstacle[] = [];
  private closedRunways = new Set<number>();
  private impact: ObstacleImpact = { waiting: 0, delaySec: 0 };

  constructor(
    private readonly standIds: string[],
    private readonly slotFor: (standId: string, aircraftType?: string) => StandSlot | null,
    opts: TrafficOptions
  ) {
    this.rand = opts.rand ?? Math.random;
    this.upm = opts.upm;
    this.maxFlights = opts.maxFlights ?? 12;
    this.every = opts.arrivalEvery ?? [14, 34];
    this.dwell = opts.dwell ?? [70, 170];
    this.seedParked = opts.seedParked ?? 5;
    this.auto = opts.auto ?? true;
  }

  /**
   * Борт под вызов на стоянке: arriving — заходит на посадку и рулит на неё, иначе
   * сразу стоит на месте (вызов уже был, когда открыли карту). Борт уже там или
   * едет туда — ничего не делает. false — стоянку не обслужить (нет плана или полосы).
   */
  request(standId: string, arriving: boolean, aircraftType?: string): boolean {
    const here = this.flights.find(f => f.standId === standId && (f.phase === 'AIR' || f.phase === 'ROLL' || f.phase === 'TAXI_IN' || f.phase === 'PARKED' || f.phase === 'TURN'));
    // разворачивался под вылет, а на стоянку пришёл новый вызов — остаётся
    if (here?.phase === 'TURN') { here.phase = 'PARKED'; here.back = null; here.timer = this.dwell[0]; }
    if (here) return true;
    const slot = this.slot(standId, aircraftType);
    if (!slot || slot.plan.rw < 0) return false;
    if (!arriving) {
      const f = this.make(slot, 'PARKED');
      f.timer = this.dwell[0] + this.rand() * (this.dwell[1] - this.dwell[0]);
      this.flights.push(f);
      return true;
    }
    this.flights.push(this.scheduleArrival(slot));
    return true;
  }

  /** Борты вне стоянки: препятствия на рулёжках и закрытые полосы. Пустой список — всё открыто */
  setObstacles(list: TrafficObstacle[]): void {
    this.obstacles = list;
    this.closedRunways = new Set(list.filter(o => o.runway !== undefined).map(o => o.runway!));
    if (list.length === 0) this.impact = { waiting: 0, delaySec: 0 };
  }

  /** Сколько бортов ждут из-за бортов вне стоянки и сколько секунд модели уже прождали все вместе */
  obstacleImpact(): ObstacleImpact {
    return this.impact;
  }

  /** Борт, стоящий на стоянке: вызов ТО на этой стоянке обслуживает именно его */
  parkedAt(standId: string): Flight | undefined {
    return this.flights.find(f => f.standId === standId && f.phase === 'PARKED');
  }

  /** Стоянка занята бортом потока (стоит, едет к ней или стоит под вылет) */
  occupies(standId: string): boolean {
    return this.flights.some(f => f.standId === standId && f.phase !== 'GONE' && f.phase !== 'TAKEOFF' && f.phase !== 'HOLD' && f.phase !== 'LINEUP');
  }

  /** Сколько бортов в каком состоянии (для проверки и подсказки) */
  counts(): Record<TrafficPhase, number> {
    const c = { AIR: 0, ROLL: 0, TAXI_IN: 0, PARKED: 0, TURN: 0, TAXI_OUT: 0, HOLD: 0, LINEUP: 0, TAKEOFF: 0, GONE: 0 } as Record<TrafficPhase, number>;
    for (const f of this.flights) c[f.phase]++;
    return c;
  }

  /** Место борта зависит от типа: нос на конце линии заруливания, а длина у всех своя */
  private slot(standId: string, aircraftType?: string): StandSlot | null {
    const key = aircraftType ? `${standId}|${aircraftType}` : standId;
    if (!this.slotOf.has(key)) this.slotOf.set(key, this.slotFor(standId, aircraftType));
    return this.slotOf.get(key)!;
  }

  // ---------- окна полосы ----------

  private wins(rw: number) {
    let w = this.windows.get(rw);
    if (!w) { w = []; this.windows.set(rw, w); }
    return w;
  }

  private free(rw: number, from: number, to: number, except = -1) {
    return !this.wins(rw).some(w => w.id !== except && w.from < to && w.to > from);
  }

  private reserve(rw: number, from: number, to: number, id: number) {
    const w = this.wins(rw);
    const i = w.findIndex(x => x.id === id);
    if (i >= 0) w.splice(i, 1);
    w.push({ from, to, id });
  }

  private tAir(plan: FlightPlan) {
    return Math.hypot(plan.touchdown.x - plan.approach.x, plan.touchdown.y - plan.approach.y) / (V_APPROACH * this.upm);
  }

  private tRoll(plan: FlightPlan) {
    const L = Math.hypot(plan.exit.x - plan.touchdown.x, plan.exit.y - plan.touchdown.y);
    return (2 * L) / ((V_APPROACH + V_EXIT) * this.upm);
  }

  // ---------- рождение рейсов ----------

  private pickStand(blocked: (id: string) => boolean): StandSlot | null {
    const n = this.standIds.length;
    if (!n) return null;
    for (let tries = 0; tries < 24; tries++) {
      const id = this.standIds[Math.floor(this.rand() * n)];
      if (blocked(id) || this.occupies(id)) continue;
      const slot = this.slot(id);
      if (slot && slot.plan.rw >= 0) return slot;
    }
    return null;
  }

  private make(slot: StandSlot, phase: TrafficPhase): State {
    const id = this.nextId++;
    const spec = aircraftSpec(slot.type, this.upm);
    const code = CODES[Math.floor(this.rand() * CODES.length)];
    return {
      id, callsign: `${code}${String(100 + Math.floor(this.rand() * 8900))}`, standId: slot.id, type: slot.type, phase,
      x: slot.park.x, y: slot.park.y, heading: slot.heading, scale: 1, alpha: 1, length: spec.length, blocked: false, holdWait: 0, stuck: false,
      slot, rw: slot.plan.rw, tTouch: 0, dist: 0, speed: 0, timer: 0, back: null, holdSince: 0, blockedFor: 0, ignoreUntil: 0, grantedAt: 0, course: slot.heading, blockedBy: null
    };
  }

  private seed(blocked: (id: string) => boolean) {
    for (let i = 0; i < this.seedParked; i++) {
      const slot = this.pickStand(blocked);
      if (!slot) break;
      const f = this.make(slot, 'PARKED');
      f.timer = this.dwell[0] + this.rand() * (this.dwell[1] - this.dwell[0]);
      this.flights.push(f);
    }
  }

  private spawnArrival(blocked: (id: string) => boolean) {
    if (this.flights.length >= this.maxFlights) return;
    // вылетающие ждут слишком долго — новую посадку не планируем, пока полоса не освободится
    if (this.flights.some(f => f.phase === 'HOLD' && this.time - f.holdSince > DEP_STARVE)) return;
    const slot = this.pickStand(blocked);
    if (!slot) return;
    // Полоса закрыта бортом вне стоянки — на неё никого не заводим
    if (this.closedRunways.has(slot.plan.rw)) return;
    const f = this.scheduleArrival(slot);
    if (f.tTouch - this.time > MAX_LEAD) { this.wins(f.rw).splice(this.wins(f.rw).findIndex(w => w.id === f.id), 1); return; }
    this.flights.push(f);
  }

  /** Заход на стоянку: ближайшее касание, при котором окно полосы не пересекается с чужими */
  private scheduleArrival(slot: StandSlot): State {
    const plan = slot.plan;
    const tAir = this.tAir(plan), tRoll = this.tRoll(plan);
    // ближайшее касание, при котором окно полосы не пересекается с чужими
    let t = this.time + tAir + 6;
    for (let guard = 0; guard < 40; guard++) {
      const clash = this.wins(plan.rw).find(w => w.from < t + tRoll + 3 && w.to > t - 10);
      if (!clash) break;
      t = clash.to + 10;
    }
    const f = this.make(slot, 'AIR');
    f.tTouch = t;
    this.reserve(plan.rw, t - 10, t + tRoll + 3, f.id);
    this.place(f);
    return f;
  }

  // ---------- кадр борта по его состоянию ----------

  private place(f: State) {
    const plan = f.slot.plan;
    const upm = this.upm;
    switch (f.phase) {
      case 'AIR': {
        const heading = Math.atan2(plan.landDir.y, plan.landDir.x);
        const remaining = f.tTouch - this.time;
        const tAir = this.tAir(plan);
        f.heading = heading;
        if (remaining > tAir) {
          const d = (remaining - tAir) * V_APPROACH * upm;
          f.x = plan.approach.x - plan.landDir.x * d;
          f.y = plan.approach.y - plan.landDir.y * d;
          f.scale = 2.6;
          f.alpha = clamp01((650 - d) / 300);
        } else {
          const s = 1 - remaining / tAir;
          f.x = plan.approach.x + (plan.touchdown.x - plan.approach.x) * s;
          f.y = plan.approach.y + (plan.touchdown.y - plan.approach.y) * s;
          f.scale = 1 + 1.6 * Math.pow(1 - s, 1.5);
          f.alpha = 1;
        }
        return;
      }
      case 'ROLL': {
        const L = Math.hypot(plan.exit.x - plan.touchdown.x, plan.exit.y - plan.touchdown.y) || 1;
        const k = Math.min(1, f.dist / L);
        f.x = plan.touchdown.x + (plan.exit.x - plan.touchdown.x) * k;
        f.y = plan.touchdown.y + (plan.exit.y - plan.touchdown.y) * k;
        f.heading = Math.atan2(plan.landDir.y, plan.landDir.x);
        f.scale = 1; f.alpha = 1;
        return;
      }
      case 'TAXI_IN': {
        const at = pathAt(plan.taxi, f.dist);
        const L = plan.taxi.length;
        const settleLen = Math.min(L * 0.4, 40);
        const settle = smooth((f.dist - (L - settleLen)) / settleLen);
        f.heading = lerpAngle(at.heading, plan.parkHeading, settle);
        f.course = at.heading;
        this.lane(f, at.pos, at.heading, Math.min(f.dist / 20, (L - f.dist) / 20, 1));
        f.scale = 1; f.alpha = 1;
        return;
      }
      case 'PARKED':
        f.x = f.slot.park.x; f.y = f.slot.park.y; f.heading = f.slot.heading; f.scale = 1; f.alpha = 1;
        return;
      case 'TURN': {
        const back = f.back!;
        const first = pathAt(back, 0);
        f.x = f.slot.park.x; f.y = f.slot.park.y;
        f.heading = lerpAngle(plan.parkHeading, first.heading, smooth(1 - f.timer / T_TURN));
        f.course = first.heading;
        f.scale = 1; f.alpha = 1;
        return;
      }
      case 'TAXI_OUT':
      case 'HOLD': {
        const back = f.back!;
        const at = pathAt(back, f.dist);
        const toRunway = Math.atan2(plan.takeoffDir.y, plan.takeoffDir.x);
        const end = smooth((f.dist - (back.length - 60)) / 60);
        f.heading = lerpAngle(at.heading, toRunway, end * 0.6);
        f.course = at.heading;
        this.lane(f, at.pos, at.heading, Math.min(f.dist / 20, 1));
        f.scale = 1; f.alpha = 1;
        return;
      }
      case 'LINEUP': {
        const back = f.back!;
        const hold = this.holdDist(f);
        const k = smooth(f.timer / T_LINEUP);
        const at = pathAt(back, hold + (back.length - hold) * k);
        const toRunway = Math.atan2(plan.takeoffDir.y, plan.takeoffDir.x);
        f.heading = lerpAngle(lerpAngle(at.heading, toRunway, 0.6), toRunway, k);
        f.course = at.heading;
        this.lane(f, at.pos, at.heading, 1 - k);
        f.scale = 1; f.alpha = 1;
        return;
      }
      case 'TAKEOFF': {
        const fr = clamp01(f.timer / T_TAKEOFF);
        const dx = plan.takeoffEnd.x - plan.exit.x, dy = plan.takeoffEnd.y - plan.exit.y;
        const d = fr * fr;
        f.x = plan.exit.x + dx * d; f.y = plan.exit.y + dy * d;
        f.heading = Math.atan2(plan.takeoffDir.y, plan.takeoffDir.x);
        const lift = Math.max(0, (fr - LIFT_AT) / (1 - LIFT_AT));
        f.scale = 1 + 1.9 * Math.pow(lift, 1.4);
        f.alpha = fr > 0.8 ? Math.max(0, 1 - (fr - 0.8) / 0.2) : 1;
        return;
      }
      default:
    }
  }

  /** Борт едет по правой стороне дороги: встречные не лезут друг в друга, попутные становятся в очередь */
  private lane(f: State, pos: Pt, heading: number, k: number) {
    const off = LANE * f.length * clamp01(k);
    f.x = pos.x - Math.sin(heading) * off;
    f.y = pos.y + Math.cos(heading) * off;
  }

  /** Расстояние по пути выруливания, на котором борт ждёт перед полосой */
  private holdDist(f: State) {
    const back = f.back!;
    const hold = f.slot.plan.rwWidth * 0.5 + f.length * 0.75 + 6;
    return Math.max(0, back.length - hold);
  }

  /** Сколько бортов стоит или едет к тому же месту перед полосой впереди этого: так образуется очередь на взлёт */
  private queueAhead(f: State): number {
    const ex = f.slot.plan.exit;
    const left = (g: State) => (g.phase === 'LINEUP' ? -1 : g.back!.length - g.dist);
    const mine = f.back!.length - f.dist;
    let n = 0;
    for (const g of this.flights) {
      if (g === f || g.rw !== f.rw || (g.phase !== 'TAXI_OUT' && g.phase !== 'HOLD' && g.phase !== 'LINEUP')) continue;
      if (Math.hypot(g.slot.plan.exit.x - ex.x, g.slot.plan.exit.y - ex.y) > 6) continue;
      const lg = left(g);
      if (lg < mine - 1e-6 || (Math.abs(lg - mine) <= 1e-6 && g.id < f.id)) n++;
    }
    return n;
  }

  /** Где борт останавливается перед полосой: первый у линии, следующие — по очереди за ним */
  private stopDist(f: State) {
    return Math.max(0, this.holdDist(f) - this.queueAhead(f) * (f.length + 4));
  }

  // ---------- впереди ли кто-то ----------

  private ahead(f: State): State | null {
    // после долгой остановки проверка отключается на время, но перед ждущим полосу бортом борт всё равно стоит
    const ignoring = this.time < f.ignoreUntil;
    const reach = (other: State) => f.length * 0.5 + other.length * 0.5 + 3;
    const sees = (a: State, b: State) => {
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d > reach(b)) return false;
      const fwd = dx * Math.cos(a.course) + dy * Math.sin(a.course);
      if (fwd <= 0) return false;
      const lat = Math.abs(-dx * Math.sin(a.course) + dy * Math.cos(a.course));
      return lat < (a.length + b.length) * 0.14;
    };
    for (const o of this.flights) {
      if (o === f) continue;
      if (o.phase !== 'TAXI_IN' && o.phase !== 'TAXI_OUT' && o.phase !== 'HOLD' && o.phase !== 'LINEUP' && o.phase !== 'TURN') continue;
      if (ignoring && o.phase !== 'HOLD' && o.phase !== 'LINEUP' && !o.stuck) continue;
      if (sees(f, o)) {
        // нос к носу: уступает тот, кто позже родился
        if (sees(o, f) && o.phase !== 'HOLD' && f.id < o.id) continue;
        return o;
      }
      // почти в одной точке с любой стороны (слияние дорог): позже родившийся уступает.
      // Встречные идут по своим сторонам дороги (разнос больше этого порога) и друг другу не мешают
      if (Math.hypot(o.x - f.x, o.y - f.y) < (f.length + o.length) * 0.15 && f.id > o.id) return o;
    }
    return null;
  }

  // ---------- шаг ----------

  step(dt: number, blocked: (standId: string) => boolean = () => false): void {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 5);
    if (this.auto && !this.seeded) { this.seeded = true; this.seed(blocked); }
    this.time += dt;
    const upm = this.upm;

    this.spawnIn -= dt;
    if (this.auto && this.spawnIn <= 0) {
      this.spawnArrival(blocked);
      this.spawnIn = this.every[0] + this.rand() * (this.every[1] - this.every[0]);
    }

    for (const f of this.flights) this.advance(f, dt, blocked, upm);
    this.grantTakeoffs();
    this.countImpact(dt);
    for (let i = this.flights.length - 1; i >= 0; i--) if (this.flights[i].phase === 'GONE') this.flights.splice(i, 1);
    for (const [, w] of this.windows) for (let i = w.length - 1; i >= 0; i--) if (w[i].to < this.time - 5) w.splice(i, 1);
  }

  private advance(f: State, dt: number, blocked: (id: string) => boolean, upm: number) {
    const plan = f.slot.plan;
    if (f.phase !== 'TAXI_IN' && f.phase !== 'TAXI_OUT') { f.blockedBy = null; f.blocked = false; }
    switch (f.phase) {
      case 'AIR':
        // Полоса закрыта — борт держится в зоне ожидания: касание отодвигается
        if (this.closedRunways.has(f.rw)) { f.tTouch += dt; break; }
        if (this.time >= f.tTouch) { f.phase = 'ROLL'; f.dist = 0; f.speed = V_APPROACH * upm; }
        break;
      case 'ROLL': {
        const L = Math.hypot(plan.exit.x - plan.touchdown.x, plan.exit.y - plan.touchdown.y) || 1;
        const v0 = V_APPROACH * upm, v1 = V_EXIT * upm;
        const a = Math.max(0.01, (v0 * v0 - v1 * v1) / (2 * L));
        f.speed = Math.max(v1, f.speed - a * dt);
        f.dist += f.speed * dt;
        if (f.dist >= L) { f.phase = 'TAXI_IN'; f.dist = 0; f.speed = v1; f.blockedFor = 0; }
        break;
      }
      case 'TAXI_IN':
        this.drive(f, dt, plan.taxi.length, upm);
        if (f.dist >= plan.taxi.length - 0.4) { f.phase = 'PARKED'; f.speed = 0; f.timer = this.dwell[0] + this.rand() * (this.dwell[1] - this.dwell[0]); }
        break;
      case 'PARKED':
        f.timer -= dt;
        if (f.timer <= 0) {
          if (blocked(f.standId)) f.timer = 8;                  // на стоянке идёт обслуживание по вызову
          else { f.phase = 'TURN'; f.timer = T_TURN; f.back = reversePath(plan.taxi); }
        }
        break;
      case 'TURN':
        f.timer -= dt;
        if (f.timer <= 0) { f.phase = 'TAXI_OUT'; f.dist = 0; f.speed = 0; f.blockedFor = 0; }
        break;
      case 'TAXI_OUT': {
        const stop = this.stopDist(f);
        this.drive(f, dt, stop, upm);
        if (f.dist >= stop - 0.4) { f.phase = 'HOLD'; f.speed = 0; f.holdSince = this.time; }
        break;
      }
      case 'HOLD': {
        f.holdWait = this.time - f.holdSince;
        // впереди освободилось место — подтягиваемся
        if (this.stopDist(f) - f.dist > 1.5) { f.phase = 'TAXI_OUT'; f.blockedFor = 0; }
        break;
      }
      case 'LINEUP':
        f.timer += dt;
        if (f.timer >= T_LINEUP) { f.phase = 'TAKEOFF'; f.timer = 0; }
        break;
      case 'TAKEOFF':
        f.timer += dt;
        if (f.timer >= T_TAKEOFF) f.phase = 'GONE';
        break;
      default:
    }
    this.place(f);
  }

  /** Движение по рулёжке до точки stop с плавным разгоном и торможением; впереди борт — стоим */
  private drive(f: State, dt: number, stop: number, upm: number) {
    const vmax = V_TAXI * upm;
    const left = Math.max(0, stop - f.dist);
    let target = Math.min(vmax, Math.sqrt(2 * A_DEC * upm * left) + 0.2 * upm);
    // Борт вне стоянки впереди: его не объехать, стоим, пока его не уберут
    const wall = this.obstacleAhead(f);
    const blocker = wall ? null : this.ahead(f);
    f.stuck = wall;
    f.blocked = wall || !!blocker;
    f.blockedBy = blocker;
    if (wall) { target = 0; f.blockedFor = 0; } else if (blocker) { target = 0; f.blockedFor += dt; } else f.blockedFor = 0;
    // Очередь перед полосой ждёт сколько нужно. Проверку отключаем на время, только если борты заперли
    // друг друга по кругу (слияние дорог), либо ждём того, кто сам не едет и в очереди на полосу не стоит
    if (blocker && f.blockedFor > 12) {
      let root: State = blocker, cycle = false;
      for (let i = 0; i < 12 && root.blockedBy; i++) {
        if (root.blockedBy === f) { cycle = true; break; }
        root = root.blockedBy;
      }
      // Очередь за бортом вне стоянки — тоже настоящая: ждём, сквозь него не проезжаем
      const queueing = root.phase === 'HOLD' || root.phase === 'LINEUP' || root.stuck;
      if (cycle || (!queueing && f.blockedFor > 40)) { f.ignoreUntil = this.time + 8; f.blockedFor = 0; }
    }
    f.speed = approach(f.speed, target, A_ACC * upm, A_DEC * upm, dt);
    f.dist = Math.min(stop, f.dist + f.speed * dt);
  }

  /** Препятствие по курсу ближе, чем на длину борта: остановиться перед ним */
  private obstacleAhead(f: State): boolean {
    for (const o of this.obstacles) {
      if (o.runway !== undefined) continue;
      const dx = o.x - f.x, dy = o.y - f.y;
      if (Math.hypot(dx, dy) > o.radius + f.length * 0.6 + 3) continue;
      const fwd = dx * Math.cos(f.course) + dy * Math.sin(f.course);
      const lat = Math.abs(-dx * Math.sin(f.course) + dy * Math.cos(f.course));
      if (fwd > 0 && lat < o.radius + f.length * 0.2) return true;
    }
    return false;
  }

  /** Кто ждёт из-за бортов вне стоянки: упёршиеся, очередь за ними, держащиеся в воздухе и ждущие закрытую полосу */
  private countImpact(dt: number) {
    if (this.obstacles.length === 0) return;
    const rootStuck = (f: State) => {
      let r: State | null = f;
      for (let i = 0; i < 16 && r; i++) { if (r.stuck) return true; r = r.blockedBy; }
      return false;
    };
    let waiting = 0;
    for (const f of this.flights) {
      const closed = this.closedRunways.has(f.rw);
      if ((f.blocked && rootStuck(f)) || (closed && (f.phase === 'AIR' || f.phase === 'HOLD'))) waiting++;
    }
    this.impact = { waiting, delaySec: this.impact.delaySec + waiting * dt };
  }

  /** Взлёт получает первый в очереди, когда окно полосы свободно от посадок */
  private grantTakeoffs() {
    const heads = new Map<number, State>();
    for (const f of this.flights) {
      if (f.phase !== 'HOLD' || this.queueAhead(f) > 0) continue;
      const cur = heads.get(f.rw);
      if (!cur || f.holdSince < cur.holdSince) heads.set(f.rw, f);
    }
    for (const [rw, f] of heads) {
      if (this.closedRunways.has(rw)) continue;
      const need = T_LINEUP + T_TAKEOFF * LIFT_AT + 4;
      if (!this.free(rw, this.time, this.time + need)) continue;
      this.reserve(rw, this.time, this.time + need, f.id);
      f.phase = 'LINEUP'; f.timer = 0; f.grantedAt = this.time; f.speed = 0;
    }
  }
}
