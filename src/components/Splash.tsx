/**
 * ============================================================================
 * ЗАСТАВКА LINEOPS (SPLASH)
 * ----------------------------------------------------------------------------
 * Около пяти секунд при открытии: на чертёжной сетке быстро рисуется буква L,
 * в ней вспыхивает и открывается вырез, из него вылетает самолёт и тянет над
 * будущим названием светящийся след; пролетая, он «сбрасывает» буквы
 * L-i-n-e-O-p-s — каждая падает на своё место с пружинным отскоком. Самолёт
 * улетает за край, возвращается по линии выреза и садится в знак: вспышка,
 * кольца, блик по названию и подпись.
 *
 * Показывается один раз за сессию и по Ctrl+Shift+R (жёсткая перезагрузка):
 * браузер не сообщает странице тип перезагрузки, поэтому сочетание клавиш
 * запоминается перед перезагрузкой. Пропуск — клик, пробел, Enter.
 * Не показывается при «уменьшении движения», в автоматизированных браузерах
 * (кроме ?splash=1) и в приложении инженера.
 *
 * Анимация — Web Animations API по одной шкале времени (TOTAL мс): положение
 * самолёта считается из геометрии знака (brand/mark), буквы падают в момент,
 * когда самолёт пролетает над ними.
 * ============================================================================
 */
import React, { useEffect, useRef, useState } from 'react';
import { BRAND, MARK_JET, MARK_L, MARK_SLOT } from '../brand/mark';

const SESSION_KEY = 'lineops.splash';
/** Метка «показать снова после перезагрузки» — ставится по Ctrl+Shift+R */
const REPLAY_KEY = 'lineops.splash.replay';
/** Длина основной части, мс; затем ещё FADE мс плавного ухода */
const TOTAL = 4800;
const FADE = 400;

const W = 1280;
const H = 720;
const FONT = 168;
const WORD = 'LineOps';
const FAMILY = "'Unbounded', 'Golos Text', system-ui, sans-serif";

// Расписание, мс
const T = {
  L0: 150, L1: 850,           // буква L рисуется
  SLOT0: 800, SLOT1: 1050,    // вырез открывается (со вспышкой)
  EM0: 1000, EM1: 1500,       // самолёт выходит из выреза
  FLY0: 1500, FLY1: 2800,     // полёт над названием, буквы падают
  BACK0: 2950, BACK1: 3700,   // самолёт возвращается по линии выреза
  LAND: 3680,                 // посадка: вспышка, кольца, блик, подпись
  SHEEN: 3800
};

export function shouldShowSplash(): boolean {
  try {
    const q = new URLSearchParams(window.location.search);
    if (q.get('splash') === '1') return true;
    if (q.has('nosplash')) return false;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
    // Ctrl+Shift+R: метка ставится перед перезагрузкой; здесь только читается — React в разработке
    // вызывает инициализатор дважды, поэтому снимает её SplashGate после показа
    if (sessionStorage.getItem(REPLAY_KEY) === '1') return true;
    if (navigator.webdriver) return false;
    return sessionStorage.getItem(SESSION_KEY) !== '1';
  } catch {
    return false;
  }
}

// ── Геометрия самолёта ───────────────────────────────────────────────────────
// Щель знака — дуга R34, 14°; центр самолёта сидит на продолжении дуги (см. brand/mark)
const A0 = (14 * Math.PI) / 180;
const ARC = 34;
const SLOT_X0 = 8;
const SLOT_Y0 = 50;
const PLANE_MARK_SCALE = 0.6;
const BACK = 21 * PLANE_MARK_SCALE + 1.2;

interface Pose { x: number; y: number; a: number }

/** Точка щели и курс для расстояния dist вдоль неё (до входа — прямая назад); без смещения на хвост самолёта */
function slotCurve(dist: number): { x: number; y: number; h: number } {
  const d = Math.max(dist, -6);
  const h = A0 + d / ARC;
  let x = SLOT_X0 + ARC * (Math.sin(h) - Math.sin(A0));
  let y = SLOT_Y0 - ARC * (Math.cos(A0) - Math.cos(h));
  const hh = dist < -6 ? A0 - 6 / ARC : h;
  if (dist < -6) { x += Math.cos(hh) * (dist + 6); y -= Math.sin(hh) * (dist + 6); }
  return { x, y, h: hh };
}

/** Центр самолёта: точка щели плюс длина хвоста по курсу */
function slotPose(dist: number): { x: number; y: number; h: number } {
  const c = slotCurve(dist);
  return { x: c.x + Math.cos(c.h) * BACK, y: c.y - Math.sin(c.h) * BACK, h: c.h };
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

interface Layout {
  mx: number; my: number; s: number; markW: number; markH: number;
  xs: number[]; widths: number[]; baseline: number; x0: number; total: number; capTop: number; cy: number;
}

/** Знак слева, слово справа, всё по центру кадра */
function layout(widths: number[]): Layout {
  const markH = FONT * 1.28;
  const s = markH / 56;
  const markW = 41 * s;
  const gap = FONT * 0.36;
  const textW = widths.reduce((a, b) => a + b, 0);
  const total = markW + gap + textW;
  const x0 = (W - total) / 2;
  const cy = 318;
  const xs: number[] = [];
  let x = x0 + markW + gap;
  for (const w of widths) { xs.push(x); x += w; }
  const baseline = cy + FONT * 0.36;
  return { mx: x0, my: cy - markH / 2, s, markW, markH, xs, widths, baseline, x0, total, capTop: baseline - FONT * 0.72, cy };
}

async function measureLetters(): Promise<number[]> {
  try {
    await Promise.race([document.fonts.load(`600 ${FONT}px Unbounded`), new Promise(r => setTimeout(r, 1500))]);
  } catch { /* шрифт не загрузился — сработает запасной */ }
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.font = `600 ${FONT}px ${FAMILY}`;
  const ls = -0.045 * FONT;
  return [...WORD].map(ch => ctx.measureText(ch).width + ls);
}

/** Ломаная с накопленной длиной: положение и курс по расстоянию */
function polyline(points: { x: number; y: number }[]) {
  const cum = [0];
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
  const len = cum[cum.length - 1];
  const at = (d: number): Pose => {
    const t = Math.max(0, Math.min(len, d));
    let i = 1;
    while (i < cum.length - 1 && cum[i] < t) i++;
    const a = points[i - 1], b = points[i];
    const k = (t - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]);
    // Курс — по окну из соседних точек: на стыках отрезков нет рывков
    const p0 = points[Math.max(0, i - 3)], p1 = points[Math.min(points.length - 1, i + 2)];
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, a: (Math.atan2(p1.y - p0.y, p1.x - p0.x) * 180) / Math.PI };
  };
  return { len, at, points };
}

const TRAIL_CORE = 230;
const TRAIL_GLOW = 470;

interface Plan {
  lay: Layout;
  plane: Keyframe[];
  letterDelays: number[];
  trailD: string;
  trailLen: number;
  coreKeys: Keyframe[];
  glowKeys: Keyframe[];
  land: { x: number; y: number };
  flash: { x: number; y: number };
  fallDy: number;
}

function plan(widths: number[]): Plan {
  const lay = layout(widths);
  const { mx, my, s } = lay;
  const toStage = (p: { x: number; y: number }) => ({ x: mx + (p.x - 7) * s, y: my + (p.y - 4) * s });
  const poseAt = (dist: number): Pose => { const p = slotPose(dist); return { ...toStage(p), a: (-p.h * 180) / Math.PI }; };

  const E = poseAt(22);
  const xText = lay.xs[0];
  const yFly = lay.capTop - 78;
  // Из конца следа к горизонтали над названием — кривая Эрмита; дальше прямо за край кадра
  const aE = (E.a * Math.PI) / 180;
  const F = { x: xText - 30, y: yFly };
  const L0 = 170, L1 = 170;
  const m0 = { x: Math.cos(aE) * L0, y: Math.sin(aE) * L0 };
  const m1 = { x: L1, y: 0 };
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i <= 60; i++) {
    const t = i / 60, t2 = t * t, t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
    pts.push({ x: h00 * E.x + h10 * m0.x + h01 * F.x + h11 * m1.x, y: h00 * E.y + h10 * m0.y + h01 * F.y + h11 * m1.y });
  }
  for (let x = F.x + 8; x <= W + 260; x += 8) pts.push({ x, y: yFly });
  const path = polyline(pts);

  const D0 = -125;
  const flyDist = (u: number) => path.len * Math.pow(u, 1.45);

  const stateAt = (t: number): { pose: Pose; sc: number; op: number } => {
    if (t < T.EM0) return { pose: poseAt(-6), sc: 0.2, op: 0 };
    if (t < T.EM1) {
      const u = (t - T.EM0) / (T.EM1 - T.EM0);
      const e = 1 - Math.pow(1 - u, 2.4);
      return { pose: poseAt(-6 + 28 * e), sc: 0.2 + (PLANE_MARK_SCALE - 0.2) * e, op: clamp01(u * 4) };
    }
    if (t < T.FLY1) {
      const u = (t - T.FLY0) / (T.FLY1 - T.FLY0);
      const p = path.at(flyDist(u));
      // Лёгкая «болтанка» в горизонтальном полёте
      const bob = Math.sin(u * Math.PI * 5) * 5 * Math.min(1, u * 3);
      return { pose: { ...p, y: p.y + bob }, sc: PLANE_MARK_SCALE, op: 1 };
    }
    if (t < T.BACK0) return { pose: poseAt(D0), sc: PLANE_MARK_SCALE, op: 0 };
    if (t < T.BACK1) {
      const u = (t - T.BACK0) / (T.BACK1 - T.BACK0);
      const e = 1 - Math.pow(1 - u, 3.2);
      return { pose: poseAt(D0 + (22 - D0) * e), sc: PLANE_MARK_SCALE, op: 1 };
    }
    return { pose: poseAt(22), sc: PLANE_MARK_SCALE, op: 1 };
  };

  const plane: Keyframe[] = [];
  for (let t = 0; t <= TOTAL; t += 16) {
    const { pose, sc, op } = stateAt(t);
    plane.push({ offset: t / TOTAL, opacity: op, transform: `translate(${pose.x.toFixed(2)}px, ${pose.y.toFixed(2)}px) rotate(${pose.a.toFixed(2)}deg) scale(${(sc * s).toFixed(3)})` });
  }
  plane[plane.length - 1].offset = 1;

  // Буква падает, когда самолёт пролетает над её серединой
  const letterDelays = lay.xs.map((x, i) => {
    const cx = x + lay.widths[i] / 2;
    for (let t = T.FLY0; t <= T.FLY1; t += 16) if (stateAt(t).pose.x >= cx - 40) return t;
    return T.FLY1;
  });

  // След: окно заданной длины едет за самолётом по ломаной (острое ядро и мягкое свечение)
  const trailD = 'M' + pts.map(p => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('L');
  const windowKeys = (win: number): Keyframe[] => {
    const keys: Keyframe[] = [];
    const end = T.FLY1 + 520;
    for (let t = T.EM1 - 40; t <= end; t += 16) {
      const u = clamp01((t - T.FLY0) / (T.FLY1 - T.FLY0));
      // после выхода самолёта за кадр окно доезжает до конца пути и уходит
      const drawn = t <= T.FLY1 ? flyDist(u) : path.len + (t - T.FLY1) * 1.6;
      keys.push({ offset: t / TOTAL, strokeDashoffset: `${(win - drawn).toFixed(1)}`, opacity: t < T.FLY0 ? clamp01((t - (T.EM1 - 40)) / 40) : 1 });
    }
    return keys;
  };

  const flashPt = toStage(slotCurve(-3));
  return {
    lay, plane, letterDelays, trailD, trailLen: path.len,
    coreKeys: windowKeys(TRAIL_CORE), glowKeys: windowKeys(TRAIL_GLOW),
    land: { x: E.x, y: E.y }, flash: flashPt,
    fallDy: lay.baseline - yFly - 12
  };
}

export const Splash: React.FC<{ onDone: () => void }> = ({ onDone }) => {
  const root = useRef<HTMLDivElement>(null);
  const [geo, setGeo] = useState<Plan | null>(null);
  const zoomRef = useRef<SVGGElement>(null);
  const planeRef = useRef<SVGGElement>(null);
  const strokeRef = useRef<SVGPathElement>(null);
  const slotRef = useRef<SVGPathElement>(null);
  const coreRef = useRef<SVGPathElement>(null);
  const glowRef = useRef<SVGPathElement>(null);
  const flashRef = useRef<SVGCircleElement>(null);
  const ping1 = useRef<SVGCircleElement>(null);
  const ping2 = useRef<SVGCircleElement>(null);
  const aura = useRef<SVGEllipseElement>(null);
  const sheenRef = useRef<SVGRectElement>(null);
  const tagRef = useRef<SVGTextElement>(null);
  const ruleRef = useRef<SVGPathElement>(null);
  const hintRef = useRef<HTMLDivElement>(null);
  const letterRefs = useRef<(SVGTextElement | null)[]>([]);
  const tickRefs = useRef<(SVGPathElement | null)[]>([]);
  const closing = useRef(false);

  // Раскладка по измеренному шрифту
  useEffect(() => {
    let alive = true;
    measureLetters().then(w => { if (alive) setGeo(plan(w)); });
    return () => { alive = false; };
  }, []);

  const finish = (fast: boolean) => {
    if (closing.current) return;
    closing.current = true;
    const el = root.current;
    if (!el) { onDone(); return; }
    el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: fast ? 220 : FADE, easing: 'ease-in', fill: 'forwards' }).onfinish = () => onDone();
  };

  // Пропуск с клавиатуры
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey) return;
      if (e.code === 'Space' || e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); finish(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!geo) return;
    const anims: Animation[] = [];
    const run = (el: Element | null, keys: Keyframe[], opts: KeyframeAnimationOptions) => { if (el) anims.push(el.animate(keys, { fill: 'both', ...opts })); };
    const lay = geo.lay;

    // Мягкий наезд камеры на всём протяжении
    run(zoomRef.current, [{ transform: 'scale(1.045)' }, { transform: 'scale(1)' }], { duration: TOTAL, easing: 'cubic-bezier(.2,.7,.2,1)' });

    // Уголки кадра и линейка
    tickRefs.current.forEach((el, i) => run(el, [{ strokeDashoffset: 1, opacity: 0 }, { strokeDashoffset: 0, opacity: 1 }], { duration: 520, delay: 40 + i * 50, easing: 'ease-out' }));
    run(ruleRef.current, [{ strokeDashoffset: 1, opacity: 0 }, { strokeDashoffset: 0, opacity: 1 }], { duration: 760, delay: 360, easing: 'ease-in-out' });

    // Буква L рисуется по осевой линии
    const stroke = strokeRef.current;
    if (stroke) {
      const len = stroke.getTotalLength();
      stroke.style.strokeDasharray = `${len}`;
      run(stroke, [{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: T.L1 - T.L0, delay: T.L0, easing: 'cubic-bezier(.65,0,.25,1)' });
    }

    // Вырез: резко открывается, в начале — белая вспышка
    run(slotRef.current, [{ opacity: 0 }, { opacity: 1 }], { duration: T.SLOT1 - T.SLOT0, delay: T.SLOT0, easing: 'ease-out' });
    run(flashRef.current, [{ opacity: 0.95, transform: 'scale(.2)' }, { opacity: 0, transform: 'scale(1.5)' }], { duration: 520, delay: T.SLOT0 + 40, easing: 'cubic-bezier(.2,.8,.3,1)', fill: 'forwards' });

    // Самолёт, след, буквы
    run(planeRef.current, geo.plane, { duration: TOTAL, easing: 'linear' });
    run(glowRef.current, geo.glowKeys, { duration: TOTAL, easing: 'linear', fill: 'both' });
    run(coreRef.current, geo.coreKeys, { duration: TOTAL, easing: 'linear', fill: 'both' });
    letterRefs.current.forEach((el, i) => run(el, [
      { opacity: 0, transform: `translateY(${-geo.fallDy}px) rotate(${i % 2 ? 10 : -10}deg) scale(.55)`, offset: 0, easing: 'cubic-bezier(.45,0,.9,.55)' },
      { opacity: 1, transform: 'translateY(12px) rotate(-1.5deg) scale(1.04)', offset: 0.5, easing: 'cubic-bezier(.2,.7,.3,1)' },
      { opacity: 1, transform: 'translateY(-5px) rotate(.8deg) scale(.995)', offset: 0.75, easing: 'ease-in-out' },
      { opacity: 1, transform: 'translateY(0) rotate(0) scale(1)', offset: 1 }
    ], { duration: 760, delay: geo.letterDelays[i] - 40 }));

    // Посадка: вспышка свечения, два кольца, блик по названию, подпись
    run(aura.current, [{ opacity: 0 }, { opacity: 0.95, offset: 0.3 }, { opacity: 0.45 }], { duration: 1000, delay: T.LAND, easing: 'ease-out' });
    run(ping1.current, [{ opacity: 0.95, transform: 'scale(.25)' }, { opacity: 0, transform: 'scale(1.8)' }], { duration: 760, delay: T.LAND, easing: 'ease-out', fill: 'forwards' });
    run(ping2.current, [{ opacity: 0.7, transform: 'scale(.25)' }, { opacity: 0, transform: 'scale(2.4)' }], { duration: 900, delay: T.LAND + 130, easing: 'ease-out', fill: 'forwards' });
    run(sheenRef.current, [{ transform: 'translateX(0)' }, { transform: `translateX(${lay.total + 420}px)` }], { duration: 760, delay: T.SHEEN, easing: 'cubic-bezier(.4,0,.2,1)' });
    run(tagRef.current, [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 520, delay: T.SHEEN + 80, easing: 'ease-out' });
    run(hintRef.current, [{ opacity: 0 }, { opacity: 0.5 }], { duration: 600, delay: 900 });

    const timer = window.setTimeout(() => finish(false), TOTAL);
    return () => { window.clearTimeout(timer); anims.forEach(a => a.cancel()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geo]);

  const lay = geo?.lay;
  // Знак в системе 64: сдвиг и масштаб на сцену
  const markTransform = lay ? `translate(${lay.mx - 7 * lay.s} ${lay.my - 4 * lay.s}) scale(${lay.s})` : undefined;
  const pad = 52;
  const bx0 = lay ? lay.x0 - pad : 0, by0 = lay ? lay.my - pad : 0, bx1 = lay ? lay.x0 + lay.total + pad : 0, by1 = lay ? lay.my + lay.markH + pad : 0;
  const tick = 48;
  const ticks = lay ? [
    `M${bx0} ${by0 + tick}V${by0}H${bx0 + tick}`,
    `M${bx1 - tick} ${by0}H${bx1}V${by0 + tick}`,
    `M${bx1} ${by1 - tick}V${by1}H${bx1 - tick}`,
    `M${bx0 + tick} ${by1}H${bx0}V${by1 - tick}`
  ] : [];
  const ruleY = lay ? lay.my + lay.markH + 30 : 0;

  return (
    <div
      ref={root}
      className="fixed inset-0 flex items-center justify-center cursor-pointer"
      style={{
        zIndex: 9999,
        backgroundColor: '#0b1220',
        backgroundImage: 'radial-gradient(60% 55% at 50% 45%, rgba(47,107,255,.16), rgba(47,107,255,0) 70%), linear-gradient(rgba(120,160,230,.065) 1px, transparent 1px), linear-gradient(90deg, rgba(120,160,230,.065) 1px, transparent 1px)',
        backgroundSize: 'auto, 32px 32px, 32px 32px'
      }}
      onClick={() => finish(true)}
      role="presentation"
    >
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-full" preserveAspectRatio="xMidYMid meet" aria-label="LineOps">
        {lay && geo && (
          <>
            <defs>
              <clipPath id="sp-l"><path d={MARK_L} /></clipPath>
              <mask id="sp-slot" maskUnits="userSpaceOnUse" x="-20" y="-20" width="110" height="110">
                <rect x="-20" y="-20" width="110" height="110" fill="#fff" />
                <path ref={slotRef} d={MARK_SLOT} fill="#000" />
              </mask>
              <mask id="sp-text" maskUnits="userSpaceOnUse" x="0" y="0" width={W} height={H}>
                {[...WORD].map((ch, i) => (
                  <text key={i} x={lay.xs[i]} y={lay.baseline} fontFamily={FAMILY} fontWeight={600} fontSize={FONT} fill="#fff">{ch}</text>
                ))}
              </mask>
              <radialGradient id="sp-pg"><stop offset="0" stopColor="#ffffff" stopOpacity=".5" /><stop offset=".45" stopColor="#7fa2ff" stopOpacity=".22" /><stop offset="1" stopColor="#2f6bff" stopOpacity="0" /></radialGradient>
              <radialGradient id="sp-flash"><stop offset="0" stopColor="#ffffff" stopOpacity="1" /><stop offset=".25" stopColor="#cfe0ff" stopOpacity=".75" /><stop offset="1" stopColor="#2f6bff" stopOpacity="0" /></radialGradient>
              <radialGradient id="sp-aura"><stop offset="0" stopColor="#2f6bff" stopOpacity=".5" /><stop offset=".6" stopColor="#2f6bff" stopOpacity=".12" /><stop offset="1" stopColor="#2f6bff" stopOpacity="0" /></radialGradient>
              <linearGradient id="sp-sheen" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stopColor="#fff" stopOpacity="0" /><stop offset=".5" stopColor="#fff" stopOpacity=".7" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient>
              <filter id="sp-blur" x="-10%" y="-200%" width="120%" height="500%"><feGaussianBlur stdDeviation="7" /></filter>
            </defs>

            <g ref={zoomRef} style={{ transformOrigin: `${W / 2}px ${lay.cy}px` }}>
              {/* Свечение за знаком — вспыхивает при посадке */}
              <ellipse ref={aura} cx={W / 2} cy={lay.cy} rx={lay.total * 0.62} ry={lay.markH * 0.9} fill="url(#sp-aura)" opacity={0} />

              {/* Чертёжная рамка и линейка */}
              <g fill="none" stroke="#5f7fb3" strokeWidth="2.2" strokeLinecap="round" opacity=".9">
                {ticks.map((d, i) => <path key={i} ref={el => { tickRefs.current[i] = el; }} d={d} pathLength={1} strokeDasharray="1" />)}
              </g>
              <path ref={ruleRef} d={`M${lay.x0} ${ruleY}H${lay.x0 + lay.total}M${lay.x0} ${ruleY - 8}V${ruleY + 8}M${lay.x0 + lay.total} ${ruleY - 8}V${ruleY + 8}`} fill="none" stroke="#22324d" strokeWidth="2.2" pathLength={1} strokeDasharray="1" strokeLinecap="round" />

              {/* Знак: буква проявляется по осевой, вырез вычитается маской */}
              <g transform={markTransform}>
                <g mask="url(#sp-slot)">
                  <g clipPath="url(#sp-l)">
                    <path ref={strokeRef} d="M14.5 -2V41C14.5 49 20 52.5 27 52.5H56" fill="none" stroke={BRAND.blue} strokeWidth="32" />
                  </g>
                </g>
              </g>

              {/* Название: буквы падают с самолёта на свои места */}
              {[...WORD].map((ch, i) => (
                <text
                  key={i}
                  ref={el => { letterRefs.current[i] = el; }}
                  x={lay.xs[i]}
                  y={lay.baseline}
                  fontFamily={FAMILY}
                  fontWeight={600}
                  fontSize={FONT}
                  fill={i < 4 ? '#ffffff' : BRAND.blue}
                  opacity={0}
                  style={{ transformBox: 'fill-box', transformOrigin: 'center' }}
                >{ch}</text>
              ))}

              {/* Блик по названию после посадки */}
              <g mask="url(#sp-text)">
                <g transform="skewX(-18)">
                  <rect ref={sheenRef} x={lay.x0 + lay.markW - 220} y={lay.capTop - 40} width="150" height={FONT + 80} fill="url(#sp-sheen)" />
                </g>
              </g>

              {/* Вспышка в начале выреза */}
              <circle ref={flashRef} cx={geo.flash.x} cy={geo.flash.y} r={78} fill="url(#sp-flash)" opacity={0} style={{ transformBox: 'fill-box', transformOrigin: 'center' }} />

              {/* След за самолётом: мягкое свечение и яркое ядро */}
              <path ref={glowRef} d={geo.trailD} fill="none" stroke="#3b78ff" strokeWidth="14" strokeLinecap="round" strokeDasharray={`${TRAIL_GLOW} ${geo.trailLen + TRAIL_GLOW}`} strokeDashoffset={TRAIL_GLOW} opacity={0} filter="url(#sp-blur)" />
              <path ref={coreRef} d={geo.trailD} fill="none" stroke="#dbe7ff" strokeWidth="3.4" strokeLinecap="round" strokeDasharray={`${TRAIL_CORE} ${geo.trailLen + TRAIL_CORE}`} strokeDashoffset={TRAIL_CORE} opacity={0} />

              {/* Самолёт с ореолом */}
              <g ref={planeRef} opacity={0}>
                <circle r={32} fill="url(#sp-pg)" />
                <path d={MARK_JET} fill="#ffffff" />
              </g>

              {/* Кольца посадки */}
              <circle ref={ping1} cx={geo.land.x} cy={geo.land.y} r={64} fill="none" stroke="#9db8ff" strokeWidth="3.4" opacity={0} style={{ transformBox: 'fill-box', transformOrigin: 'center' }} />
              <circle ref={ping2} cx={geo.land.x} cy={geo.land.y} r={64} fill="none" stroke="#5f8bff" strokeWidth="2.4" opacity={0} style={{ transformBox: 'fill-box', transformOrigin: 'center' }} />

              <text ref={tagRef} x={W / 2} y={ruleY + 64} textAnchor="middle" fontFamily="'Golos Text', system-ui, sans-serif" fontSize="28" fill="#8da0bf" letterSpacing=".6" opacity={0}>
                Диспетчеризация оперативного ТО на перроне
              </text>
            </g>
          </>
        )}
      </svg>
      <div ref={hintRef} className="absolute bottom-5 right-6 text-[12px] tracking-wider" style={{ color: '#5d6c84', fontFamily: "'Martian Mono', ui-monospace, monospace", opacity: 0 }}>
        нажмите, чтобы пропустить
      </div>
    </div>
  );
};

/** Заставка поверх приложения: один раз за сессию и после Ctrl+Shift+R */
export const SplashGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [show, setShow] = useState(shouldShowSplash);
  useEffect(() => {
    if (show) { try { sessionStorage.setItem(SESSION_KEY, '1'); sessionStorage.removeItem(REPLAY_KEY); } catch { /* без хранилища */ } }
  }, [show]);
  // Жёсткая перезагрузка: страница получает нажатие до перезагрузки — запоминаем, что показать заставку снова
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyR') {
        try { sessionStorage.setItem(REPLAY_KEY, '1'); } catch { /* без хранилища */ }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return (
    <>
      {children}
      {show && <Splash onDone={() => setShow(false)} />}
    </>
  );
};

export default SplashGate;
