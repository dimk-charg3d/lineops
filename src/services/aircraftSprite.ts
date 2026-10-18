/**
 * ============================================================================
 * САМОЛЁТ НА КАРТЕ: ВИД СВЕРХУ И ПРИЛЁТ К СТОЯНКЕ
 * ----------------------------------------------------------------------------
 * Когда создаётся вызов, к стоянке подлетает самолёт того типа, что на ней
 * стоит. Силуэт строится по длине, размаху и числу двигателей типа: узкофюзеляжный
 * A320 / 737 / SSJ 100 и широкофюзеляжный 777 / A330 / A350 различаются размером,
 * стреловидностью и двигателями. Рисуется чистыми путями Canvas, без картинок.
 *
 * Анимация — чистая функция времени (arrivalFrame): её можно проверить тестом,
 * а отрисовка просто берёт готовый кадр.
 * ============================================================================
 */

export interface AircraftSpec {
  /** Длина фюзеляжа в логических единицах карты (1000 × 700) */
  length: number;
  /** Размах крыла */
  span: number;
  /** Двигателей на крыле: у всех типов на карте два, у широкофюзеляжных они крупнее */
  engineSize: number;
  /** Доля длины, на которой стоит корень крыла (от носа): у SSJ 100 дальше к хвосту */
  wingRoot: number;
  /** Стреловидность: насколько законцовка крыла смещена к хвосту, в долях длины */
  sweep: number;
}

/** Реальные длина и размах, м; на карте масштабируется под размер плашки стоянки */
const REAL: Array<[RegExp, { l: number; s: number; engine: number; root: number; sweep: number }]> = [
  [/777/i, { l: 73.9, s: 64.8, engine: 1.5, root: 0.40, sweep: 0.26 }],
  [/a350/i, { l: 66.8, s: 64.8, engine: 1.4, root: 0.40, sweep: 0.25 }],
  [/a330/i, { l: 63.7, s: 60.3, engine: 1.35, root: 0.40, sweep: 0.24 }],
  [/a321/i, { l: 44.5, s: 35.8, engine: 1, root: 0.40, sweep: 0.20 }],
  [/мс-?21|mc-?21|ms-?21/i, { l: 42.2, s: 35.9, engine: 1.05, root: 0.40, sweep: 0.20 }],
  [/737/i, { l: 39.5, s: 35.8, engine: 1, root: 0.40, sweep: 0.19 }],
  [/superjet|ssj/i, { l: 29.9, s: 27.8, engine: 0.9, root: 0.46, sweep: 0.17 }],
  [/a320/i, { l: 37.6, s: 35.8, engine: 1, root: 0.40, sweep: 0.20 }]
];

/**
 * Силуэт по названию типа («Airbus A320neo», «Superjet 100», «МС-21-300»).
 * k — масштаб: длина самого короткого лайнера на карте ≈ 26 единиц, самого длинного ≈ 52.
 */
export function aircraftSpec(type: string | undefined): AircraftSpec {
  const real = REAL.find(([re]) => re.test(type ?? ''))?.[1] ?? REAL[REAL.length - 1][1];
  const k = 0.60;
  return { length: real.l * k, span: real.s * k, engineSize: real.engine, wingRoot: real.root, sweep: real.sweep };
}

export interface AircraftStyle {
  fill: string;
  stroke: string;
  /** Цвет подсветки (цвет приоритета вызова) */
  glow?: string;
  alpha?: number;
  /** Время, мс: включает бортовые огни (мигающий маяк, красный/зелёный на концах крыла) */
  lightsT?: number;
}

/**
 * Рисует самолёт сверху: нос смотрит вдоль heading (радианы, 0 — вправо).
 * (x, y) — центр фюзеляжа, scale — высота полёта (1 — на земле).
 */
export function drawAircraft(ctx: CanvasRenderingContext2D, spec: AircraftSpec, x: number, y: number, heading: number, scale: number, style: AircraftStyle): void {
  const L = spec.length, S = spec.span, wf = L * 0.1;
  const nose = L / 2, tail = -L / 2;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(heading);
  ctx.scale(scale, scale);
  ctx.globalAlpha = style.alpha ?? 1;
  if (style.glow) {
    ctx.shadowColor = style.glow;
    ctx.shadowBlur = 10;
  }
  ctx.fillStyle = style.fill;
  ctx.strokeStyle = style.stroke;
  ctx.lineWidth = 0.9;
  ctx.lineJoin = 'round';

  const wing = (sign: 1 | -1) => {
    const rootLe = nose - L * spec.wingRoot * 0.62;                  // передняя кромка у корня
    const rootTe = rootLe - L * 0.17;                                // задняя кромка у корня
    const tipLe = rootLe - L * spec.sweep - L * 0.06;
    const tipTe = tipLe - L * 0.085;
    ctx.beginPath();
    ctx.moveTo(rootLe, sign * wf * 0.4);
    ctx.lineTo(tipLe, sign * S / 2);
    ctx.lineTo(tipTe, sign * S / 2);
    ctx.lineTo(rootTe, sign * wf * 0.4);
    ctx.closePath();
    ctx.fill(); ctx.stroke();
    // двигатель под крылом
    const ex = rootLe - L * 0.045, ey = sign * S * 0.2;
    ctx.beginPath();
    ctx.ellipse(ex, ey, L * 0.07 * spec.engineSize, wf * 0.5 * spec.engineSize, 0, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
  };
  const tailplane = (sign: 1 | -1) => {
    const le = tail + L * 0.12, te = tail + L * 0.035;
    ctx.beginPath();
    ctx.moveTo(le, sign * wf * 0.3);
    ctx.lineTo(te - L * 0.03, sign * S * 0.19);
    ctx.lineTo(te - L * 0.075, sign * S * 0.19);
    ctx.lineTo(te, sign * wf * 0.3);
    ctx.closePath();
    ctx.fill(); ctx.stroke();
  };
  wing(1); wing(-1); tailplane(1); tailplane(-1);

  // фюзеляж: заострённый нос, конус к хвосту
  ctx.beginPath();
  ctx.moveTo(nose, 0);
  ctx.quadraticCurveTo(nose - L * 0.06, wf * 0.5, nose - L * 0.18, wf * 0.5);
  ctx.lineTo(tail + L * 0.22, wf * 0.46);
  ctx.quadraticCurveTo(tail + L * 0.06, wf * 0.3, tail, wf * 0.08);
  ctx.lineTo(tail, -wf * 0.08);
  ctx.quadraticCurveTo(tail + L * 0.06, -wf * 0.3, tail + L * 0.22, -wf * 0.46);
  ctx.lineTo(nose - L * 0.18, -wf * 0.5);
  ctx.quadraticCurveTo(nose - L * 0.06, -wf * 0.5, nose, 0);
  ctx.closePath();
  ctx.fill(); ctx.stroke();

  // остекление кабины
  ctx.shadowBlur = 0;
  ctx.fillStyle = style.stroke;
  ctx.beginPath();
  ctx.ellipse(nose - L * 0.075, 0, L * 0.022, wf * 0.22, 0, 0, Math.PI * 2);
  ctx.fill();

  // бортовые огни: слева красный, справа зелёный, красный маяк на фюзеляже мигает дважды за период
  if (style.lightsT !== undefined) {
    const tipX = nose - L * spec.wingRoot * 0.62 - L * spec.sweep - L * 0.06 - L * 0.04;
    const dot = (px: number, py: number, color: string, r: number) => {
      ctx.fillStyle = color; ctx.shadowColor = color; ctx.shadowBlur = 7;
      ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.fill();
    };
    dot(tipX, -S / 2, '#ff3b3b', 1.25);
    dot(tipX, S / 2, '#33ff88', 1.25);
    const ph = style.lightsT % 1400;
    if (ph < 110 || (ph > 240 && ph < 350)) dot(-L * 0.02, 0, '#ff2d2d', 1.9);
    const strobe = style.lightsT % 900;
    if (strobe < 70) { dot(tipX - L * 0.02, -S / 2, '#ffffff', 1.5); dot(tipX - L * 0.02, S / 2, '#ffffff', 1.5); }
  }
  ctx.restore();
}

export interface Pt { x: number; y: number }

/** Откуда прилетает самолёт: со стороны ближайшей ВПП (иначе — сверху слева) */
export function approachPoint(stand: Pt, runways: Array<{ a: Pt; b: Pt }>, distance = 320): Pt {
  let best: Pt | null = null, bestD = Infinity;
  for (const r of runways) {
    // ближайшая к стоянке точка отрезка ВПП
    const dx = r.b.x - r.a.x, dy = r.b.y - r.a.y, len2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((stand.x - r.a.x) * dx + (stand.y - r.a.y) * dy) / len2));
    const p = { x: r.a.x + dx * t, y: r.a.y + dy * t };
    const d = Math.hypot(p.x - stand.x, p.y - stand.y);
    if (d < bestD) { bestD = d; best = p; }
  }
  let ux = -0.8, uy = -0.6;                                          // запасной вариант: из верхнего левого угла
  if (best && bestD > 1) { ux = (best.x - stand.x) / bestD; uy = (best.y - stand.y) / bestD; }
  return { x: stand.x + ux * distance, y: stand.y + uy * distance };
}

export const ARRIVAL_MS = 2800;

export interface ArrivalFrame {
  x: number;
  y: number;
  heading: number;
  /** Высота: большой — ближе к камере, 1 — на земле */
  scale: number;
  alpha: number;
  /** 0..1: расходящееся кольцо на стоянке после касания; null — ещё не коснулся */
  ring: number | null;
  /** Доля пройденного пути 0..1 — для следа */
  progress: number;
  done: boolean;
}

const easeOut = (t: number) => 1 - Math.pow(1 - t, 2.2);

/** Кадр прилёта в момент elapsedMs от начала: снижение по прямой, торможение, касание, кольцо на стоянке */
export function arrivalFrame(elapsedMs: number, from: Pt, to: Pt): ArrivalFrame {
  const t = Math.max(0, Math.min(1, elapsedMs / ARRIVAL_MS));
  const FLY = 0.78;                                                   // до этой доли — полёт, дальше — угасание и кольцо
  const f = Math.min(1, t / FLY);
  const e = easeOut(f);
  const heading = Math.atan2(to.y - from.y, to.x - from.x);
  const alpha = t < 0.12 ? t / 0.12 : t > FLY ? Math.max(0, 1 - (t - FLY) / (1 - FLY)) : 1;
  return {
    x: from.x + (to.x - from.x) * e,
    y: from.y + (to.y - from.y) * e,
    heading,
    scale: 1 + 1.5 * Math.pow(1 - e, 1.6),
    alpha,
    ring: t >= FLY ? (t - FLY) / (1 - FLY) : null,
    progress: e,
    done: t >= 1
  };
}

/**
 * Где стоит самолёт: рядом с плашкой стоянки, носом к ней, со стороны, откуда прилетел.
 * u — единичный вектор от стоянки к точке появления, heading — куда смотрит нос на стоянке.
 */
export function parkSpot(stand: Pt & { w: number; h: number }, from: Pt, spec: AircraftSpec): { pos: Pt; u: Pt; heading: number } {
  const dx = from.x - stand.x, dy = from.y - stand.y, d = Math.hypot(dx, dy) || 1;
  const u = { x: dx / d, y: dy / d };
  const offset = Math.abs(u.x) * stand.w / 2 + Math.abs(u.y) * stand.h / 2 + spec.length / 2 + 6;
  return { pos: { x: stand.x + u.x * offset, y: stand.y + u.y * offset }, u, heading: Math.atan2(-u.y, -u.x) };
}

export const DEPART_MS = 4200;

const smooth = (t: number) => t * t * (3 - 2 * t);

/**
 * Кадр вылета: разворот на месте, разбег с ускорением в ту сторону, откуда прилетел, подъём носа и взлёт.
 * Нос на стоянке смотрит на плашку (heading), после разворота — от неё.
 */
export function departureFrame(elapsedMs: number, park: Pt, u: Pt, heading: number, distance = 320): ArrivalFrame {
  const t = Math.max(0, Math.min(1, elapsedMs / DEPART_MS));
  const TURN = 0.22;
  const turn = smooth(Math.min(1, t / TURN));
  const f = t <= TURN ? 0 : (t - TURN) / (1 - TURN);
  const dist = distance * Math.pow(f, 2.1);                          // ускорение
  const lift = Math.max(0, (f - 0.5) / 0.5);
  return {
    x: park.x + u.x * dist,
    y: park.y + u.y * dist,
    heading: heading + Math.PI * turn,
    scale: 1 + 1.7 * Math.pow(lift, 1.5),
    alpha: f > 0.82 ? Math.max(0, 1 - (f - 0.82) / 0.18) : 1,
    ring: null,
    progress: f,
    done: t >= 1
  };
}

// ---------- выбор места парковки ----------

export interface Box { x: number; y: number; w: number; h: number }

export interface ParkObstacles {
  /** Плашки стоянок, базы, здания: прямоугольники (x, y — левый верх) */
  rects: Box[];
  circles: Array<{ x: number; y: number; r: number }>;
  /** Дороги (граф): самолёт не должен стоять на них */
  roads: Array<{ a: Pt; b: Pt }>;
  runways: Array<{ a: Pt; b: Pt; width: number }>;
  bounds?: Box;
  /** Уже стоящие самолёты */
  occupied: Array<{ pos: Pt; r: number }>;
}

const distToSegment = (p: Pt, a: Pt, b: Pt) => {
  const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
};
const distToBox = (p: Pt, b: Box) => {
  const dx = Math.max(b.x - p.x, 0, p.x - (b.x + b.w)), dy = Math.max(b.y - p.y, 0, p.y - (b.y + b.h));
  return Math.hypot(dx, dy);
};

export interface ParkChoice { pos: Pt; u: Pt; heading: number; from: Pt; radius: number; penalty: number }

/**
 * Выбирает, с какой стороны стоянки поставить самолёт: перебирает 16 направлений и берёт то, где он
 * меньше всего налезает на дороги, здания, соседние плашки, ВПП и уже стоящие самолёты.
 * Слабо предпочитается сторона ближайшей ВПП, чтобы прилёт выглядел естественно.
 * u — направление от стоянки к самолёту: оттуда он прилетает и туда улетает.
 */
export function choosePark(stand: Box & { id?: string }, spec: AircraftSpec, obs: ParkObstacles, runwayHint: Pt | null, flyDistance = 240): ParkChoice {
  const c0 = { x: stand.x + stand.w / 2, y: stand.y + stand.h / 2 };
  const R = Math.max(spec.length, spec.span) * 0.42;
  let best: ParkChoice | null = null;
  for (let i = 0; i < 16; i++) {
    const ang = (i / 16) * Math.PI * 2;
    const u = { x: Math.cos(ang), y: Math.sin(ang) };
    const offset = Math.abs(u.x) * stand.w / 2 + Math.abs(u.y) * stand.h / 2 + spec.length / 2 + 5;
    const pos = { x: c0.x + u.x * offset, y: c0.y + u.y * offset };
    let pen = 0;
    for (const r of obs.rects) {
      const d = distToBox(pos, r);
      if (d < R) pen += 30 + (R - d) * 4;
    }
    for (const ci of obs.circles) {
      const d = Math.hypot(pos.x - ci.x, pos.y - ci.y) - ci.r;
      if (d < R) pen += 30 + (R - d) * 3;
    }
    for (const rd of obs.roads) {
      const d = distToSegment(pos, rd.a, rd.b);
      if (d < R * 0.7) pen += 8 + (R * 0.7 - d) * 2.5;                // дорога под самолётом — главная претензия
    }
    for (const rw of obs.runways) {
      const d = distToSegment(pos, rw.a, rw.b) - rw.width / 2;
      if (d < R) pen += 40 + (R - d) * 4;
    }
    for (const o of obs.occupied) {
      const d = Math.hypot(pos.x - o.pos.x, pos.y - o.pos.y);
      if (d < R + o.r) pen += 60 + (R + o.r - d) * 3;
    }
    if (obs.bounds) {
      const b = obs.bounds;
      if (pos.x - R < b.x || pos.y - R < b.y || pos.x + R > b.x + b.w || pos.y + R > b.y + b.h) pen += 50;
    }
    if (runwayHint) pen += (1 - (u.x * runwayHint.x + u.y * runwayHint.y)) * 5;
    // чуть предпочитаем ось «вверх-вниз»: подписи и плашки стоят в рядах
    pen += Math.abs(Math.sin(ang * 2)) < 0.2 ? 0 : 3;
    if (!best || pen < best.penalty - 1e-6) {
      best = { pos, u, heading: Math.atan2(-u.y, -u.x), from: { x: pos.x + u.x * flyDistance, y: pos.y + u.y * flyDistance }, radius: R, penalty: pen };
    }
  }
  return best!;
}
