/**
 * ============================================================================
 * САМОЛЁТ НА КАРТЕ: ВИД СВЕРХУ, СИЛУЭТ ПО ТИПУ, МЕСТО У СТОЯНКИ
 * ----------------------------------------------------------------------------
 * У самолёта на стоянке тип борта с плашки: силуэт строится по длине, размаху,
 * стреловидности и числу двигателей типа (A320 / 737 / A321 / SSJ 100 / МС-21 —
 * узкофюзеляжные, 777 / A330 / A350 — широкие). Рисуется путями Canvas без картинок.
 * Движение по рулёжке, посадка и взлёт — в aircraftFlight.ts.
 * ============================================================================
 */

export interface Pt { x: number; y: number }

export interface AircraftSpec {
  /** Длина фюзеляжа в логических единицах карты (1000 × 700) */
  length: number;
  /** Размах крыла */
  span: number;
  /** Относительный размер двигателя */
  engineSize: number;
  /** Положение корня крыла от носа, доли длины */
  wingRoot: number;
  /** Стреловидность: смещение законцовки к хвосту, доли длины */
  sweep: number;
  /** Законцовки-«винглеты» (A320, 737, SSJ, МС-21, A350) */
  winglets: boolean;
  /** Широкофюзеляжный: два ряда шасси, более полный фюзеляж */
  wide: boolean;
}

/** Реальные длина и размах, м; на карте масштабируется */
const REAL: Array<[RegExp, { l: number; s: number; engine: number; root: number; sweep: number; wing: boolean; wide: boolean }]> = [
  [/777/i, { l: 73.9, s: 64.8, engine: 1.5, root: 0.40, sweep: 0.26, wing: false, wide: true }],
  [/a350/i, { l: 66.8, s: 64.8, engine: 1.4, root: 0.40, sweep: 0.25, wing: true, wide: true }],
  [/a330/i, { l: 63.7, s: 60.3, engine: 1.35, root: 0.40, sweep: 0.24, wing: true, wide: true }],
  [/a321/i, { l: 44.5, s: 35.8, engine: 1, root: 0.40, sweep: 0.20, wing: true, wide: false }],
  [/мс-?21|mc-?21|ms-?21/i, { l: 42.2, s: 35.9, engine: 1.05, root: 0.40, sweep: 0.20, wing: true, wide: false }],
  [/737/i, { l: 39.5, s: 35.8, engine: 1, root: 0.40, sweep: 0.19, wing: true, wide: false }],
  [/superjet|ssj/i, { l: 29.9, s: 27.8, engine: 0.9, root: 0.46, sweep: 0.17, wing: true, wide: false }],
  [/767/i, { l: 54.9, s: 47.6, engine: 1.3, root: 0.40, sweep: 0.22, wing: false, wide: true }],
  [/757/i, { l: 47.3, s: 38.1, engine: 1, root: 0.40, sweep: 0.20, wing: false, wide: false }],
  [/a220/i, { l: 38.7, s: 35.1, engine: 1, root: 0.42, sweep: 0.19, wing: true, wide: false }],
  [/a320/i, { l: 37.6, s: 35.8, engine: 1, root: 0.40, sweep: 0.20, wing: true, wide: false }]
];

/** Силуэт по названию типа («Airbus A320neo», «Superjet 100», «МС-21-300»); неизвестный — как A320 */
export function aircraftSpec(type: string | undefined, k = 0.78): AircraftSpec {
  const real = REAL.find(([re]) => re.test(type ?? ''))?.[1] ?? REAL[REAL.length - 1][1];
  return { length: real.l * k, span: real.s * k, engineSize: real.engine, wingRoot: real.root, sweep: real.sweep, winglets: real.wing, wide: real.wide };
}

export interface AircraftStyle {
  fill: string;
  stroke: string;
  /** Цвет ливреи: хвостовое оперение, гондолы, полоса по фюзеляжу */
  livery?: string;
  /** Цвет подсветки (цвет приоритета вызова) */
  glow?: string;
  alpha?: number;
  /** Время, мс: включает бортовые огни (мигающий маяк, красный/зелёный на концах крыла) */
  lightsT?: number;
  /** Множитель толщины линий и размера огней: у борта в настоящем масштабе они тоньше */
  lineScale?: number;
  /** Только силуэт: без ливреи, закрылков, окон и огней (пустое место на стоянке) */
  plain?: boolean;
}

/**
 * Контур борта сверху одной линией: нос, фюзеляж, крыло с гондолой и изломом задней кромки, стабилизатор,
 * хвостовой конус. Пропорции — как у настоящих типов (длина, размах, стреловидность, число двигателей 2).
 */
const silhouettes = new Map<string, { path: Path2D; wf: number; tipX: number }>();
function silhouetteOf(spec: AircraftSpec) {
  const key = `${spec.length}|${spec.span}|${spec.engineSize}|${spec.wingRoot}|${spec.sweep}|${spec.wide}|${spec.winglets}`;
  const hit = silhouettes.get(key);
  if (hit) return hit;
  const L = spec.length, S = spec.span;
  const nose = L / 2, tail = -L / 2;
  const wf = L * (spec.wide ? 0.092 : 0.105);          // ширина фюзеляжа
  const hw = wf / 2;
  const half: Pt[] = [];
  const add = (px: number, py: number) => half.push({ x: px, y: py });

  // нос: скруглённая оживальная часть
  const noseLen = L * 0.1;
  for (let i = 1; i <= 10; i++) {
    const t = i / 10;
    add(nose - noseLen * t, hw * Math.pow(Math.sin((t * Math.PI) / 2), 0.62));
  }

  // передняя кромка крыла с гондолой двигателя
  const rootLe = nose - L * (spec.wingRoot - 0.05);
  const tipLe = rootLe - L * spec.sweep * 1.2;
  const semi = S / 2;
  const leX = (py: number) => rootLe + ((py - hw) / (semi - hw)) * (tipLe - rootLe);
  // зализ: кромка плавно отходит от фюзеляжа
  add(rootLe + L * 0.045, hw);
  add(rootLe + L * 0.012, hw + L * 0.006);
  add(leX(hw + L * 0.03), hw + L * 0.03);
  const ey = S * (spec.wide ? 0.165 : 0.16);           // ось двигателя
  const er = L * (spec.wide ? 0.023 : 0.027) * Math.min(1.1, Math.sqrt(spec.engineSize));
  const eLen = L * (spec.wide ? 0.05 : 0.062);         // на сколько гондола выходит вперёд кромки
  const eBase = leX(ey);
  add(leX(ey - er * 0.8), ey - er * 0.8);
  // гондола: цилиндр со скруглённым воздухозаборником
  for (let i = 0; i <= 8; i++) {
    const a = -Math.PI / 2 + (i / 8) * Math.PI;
    add(eBase + eLen - er * 0.55 + Math.cos(a) * er * 0.55, ey + Math.sin(a) * er);
  }
  add(leX(ey + er * 0.8), ey + er * 0.8);

  // законцовка и задняя кромка: излом на трети размаха
  const tipChord = L * 0.03;
  const tipX = tipLe - tipChord;
  add(tipLe, semi);
  add(tipX, semi);
  const rootChord = L * 0.19;
  const kinkY = hw + (semi - hw) * 0.33;
  add(leX(kinkY) - L * 0.085, kinkY);
  add(rootLe - rootChord + L * 0.012, hw + L * 0.012);
  add(rootLe - rootChord - L * 0.012, hw);

  // фюзеляж сужается к хвосту, стабилизатор
  const coneStart = tail + L * 0.31;
  add(coneStart, hw * 0.97);
  const stabRootLe = tail + L * 0.175, stabRootTe = tail + L * 0.055;
  const coneY = (px: number) => {
    const t = Math.max(0, Math.min(1, (coneStart - px) / (coneStart - tail)));
    return hw * (1 - t * t * 0.86);
  };
  add(stabRootLe, coneY(stabRootLe));
  const stabSemi = S * 0.17;
  add(stabRootLe - L * 0.1, stabSemi);
  add(stabRootLe - L * 0.135, stabSemi);
  add(stabRootTe, coneY(stabRootTe));
  add(tail, hw * 0.14);

  const path = new Path2D();
  path.moveTo(nose, 0);
  for (const p of half) path.lineTo(p.x, p.y);
  for (let i = half.length - 1; i >= 0; i--) path.lineTo(half[i].x, -half[i].y);
  path.closePath();
  const out = { path, wf, tipX };
  silhouettes.set(key, out);
  return out;
}

/**
 * Рисует самолёт сверху: нос смотрит вдоль heading (радианы, 0 — вправо).
 * (x, y) — центр фюзеляжа, scale — высота полёта (1 — на земле).
 */
export function drawAircraft(ctx: CanvasRenderingContext2D, spec: AircraftSpec, x: number, y: number, heading: number, scale: number, style: AircraftStyle) {
  const L = spec.length, S = spec.span;
  const { path, wf, tipX } = silhouetteOf(spec);
  const nose = L / 2, tail = -L / 2;
  const u = style.lineScale ?? 1;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(heading);
  ctx.scale(scale, scale);
  ctx.globalAlpha = style.alpha ?? 1;
  if (style.glow) { ctx.shadowColor = style.glow; ctx.shadowBlur = 9; }
  ctx.lineJoin = 'round';
  ctx.lineWidth = 0.6 * u;
  ctx.strokeStyle = style.stroke;
  ctx.fillStyle = style.fill;
  // Один контур на весь борт: крыло, оперение и гондолы не разделены линиями
  ctx.fill(path);
  ctx.stroke(path);
  ctx.shadowBlur = 0;
  if (style.plain) { ctx.restore(); return; }

  // ливрея: только киль вдоль оси и остекление кабины
  ctx.fillStyle = style.livery ?? '#1e3a8a';
  ctx.beginPath();
  ctx.moveTo(tail + L * 0.17, 0);
  ctx.lineTo(tail + L * 0.012, wf * 0.07);
  ctx.lineTo(tail + L * 0.012, -wf * 0.07);
  ctx.closePath();
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(nose - L * 0.062, 0, L * 0.012, wf * 0.27, 0, 0, Math.PI * 2);
  ctx.fill();

  // бортовые огни: слева красный, справа зелёный, красный маяк мигает дважды за период, белые стробы
  if (style.lightsT !== undefined) {
    const dot = (px: number, py: number, color: string, r: number) => {
      // у борта в масштабе (u < 1) огни без ореола: размытие дорогое, а на мелком борте его не видно
      ctx.fillStyle = color; ctx.shadowColor = color; ctx.shadowBlur = u >= 1 ? 7 * u : 0;
      ctx.beginPath(); ctx.arc(px, py, r * u, 0, Math.PI * 2); ctx.fill();
    };
    dot(tipX, -S / 2, '#ff3b3b', 1.2);
    dot(tipX, S / 2, '#33ff88', 1.2);
    const ph = style.lightsT % 1400;
    if (ph < 110 || (ph > 240 && ph < 350)) dot(-L * 0.02, 0, '#ff2d2d', 1.8);
    if (style.lightsT % 900 < 70) { dot(tipX - L * 0.02, -S / 2, '#ffffff', 1.5); dot(tipX - L * 0.02, S / 2, '#ffffff', 1.5); }
  }
  ctx.restore();
}

/** Единичный вектор от стоянки к ближайшей ВПП: самолёт слабо предпочитает парковаться с этой стороны */
export function runwayHint(stand: Pt, runways: Array<{ a: Pt; b: Pt }>): Pt | null {
  let best: Pt | null = null, bestD = Infinity;
  for (const r of runways) {
    const dx = r.b.x - r.a.x, dy = r.b.y - r.a.y, len2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((stand.x - r.a.x) * dx + (stand.y - r.a.y) * dy) / len2));
    const p = { x: r.a.x + dx * t, y: r.a.y + dy * t };
    const d = Math.hypot(p.x - stand.x, p.y - stand.y);
    if (d < bestD) { bestD = d; best = p; }
  }
  return best && bestD > 1 ? { x: (best.x - stand.x) / bestD, y: (best.y - stand.y) / bestD } : null;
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

export interface ParkChoice { pos: Pt; u: Pt; heading: number; radius: number; penalty: number }

/**
 * Выбирает, с какой стороны стоянки поставить самолёт: перебирает 16 направлений и берёт то, где он
 * меньше всего налезает на дороги, здания, соседние плашки, ВПП и уже стоящие самолёты.
 * Слабо предпочитается сторона ближайшей ВПП, чтобы прилёт выглядел естественно.
 * u — направление от стоянки к самолёту: оттуда он прилетает и туда улетает.
 */
export function choosePark(stand: Box & { id?: string }, spec: AircraftSpec, obs: ParkObstacles, hint: Pt | null): ParkChoice {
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
    if (hint) pen += (1 - (u.x * hint.x + u.y * hint.y)) * 5;
    // чуть предпочитаем ось «вверх-вниз»: подписи и плашки стоят в рядах
    pen += Math.abs(Math.sin(ang * 2)) < 0.2 ? 0 : 3;
    if (!best || pen < best.penalty - 1e-6) {
      best = { pos, u, heading: Math.atan2(-u.y, -u.x), radius: R, penalty: pen };
    }
  }
  return best!;
}
