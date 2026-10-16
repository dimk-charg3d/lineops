/**
 * ============================================================================
 * ЗАСТАВКА LINEOPS (SPLASH)
 * ----------------------------------------------------------------------------
 * Около пяти секунд при первом открытии вкладки: на чертёжной сетке рисуется
 * буква L, открывается вырез, из него вылетает самолёт, летит над будущим
 * названием — и за ним, как за тягачом, проявляются буквы L-i-n-e-O-p-s.
 * Самолёт улетает за край, возвращается по линии выреза и садится на своё
 * место в знаке; по прибытии — круг-отметка и подпись.
 *
 * Показывается один раз за сессию. Пропускается кликом, пробелом или Enter.
 * Не показывается при «уменьшении движения», в автоматизированных браузерах
 * (если не задан ?splash=1) и в приложении инженера.
 *
 * Анимация — Web Animations API по одной шкале времени (TOTAL мс): положение
 * самолёта считается из геометрии знака (brand/mark), буквы появляются в тот
 * момент, когда самолёт пролетает над ними.
 * ============================================================================
 */
import React, { useEffect, useRef, useState } from 'react';
import { BRAND, MARK_JET, MARK_L, MARK_SLOT } from '../brand/mark';

const SESSION_KEY = 'lineops.splash';
/** Длина основной части, мс; затем ещё FADE мс плавного ухода */
const TOTAL = 5000;
const FADE = 400;

const W = 1280;
const H = 720;
const FONT = 140;
const WORD = 'LineOps';
const FAMILY = "'Unbounded', 'Golos Text', system-ui, sans-serif";

export function shouldShowSplash(): boolean {
  try {
    const q = new URLSearchParams(window.location.search);
    if (q.get('splash') === '1') return true;
    if (q.has('nosplash')) return false;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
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

/** Положение самолёта в координатах знака (64 × 64) для расстояния dist вдоль щели; до входа в щель — прямая назад */
function slotPose(dist: number): { x: number; y: number; h: number } {
  const d = Math.max(dist, -6);
  const h = A0 + d / ARC;
  let x = SLOT_X0 + ARC * (Math.sin(h) - Math.sin(A0));
  let y = SLOT_Y0 - ARC * (Math.cos(A0) - Math.cos(h));
  const hh = dist < -6 ? A0 - 6 / ARC : h;
  if (dist < -6) { x += Math.cos(hh) * (dist + 6); y -= Math.sin(hh) * (dist + 6); }
  return { x: x + Math.cos(hh) * BACK, y: y - Math.sin(hh) * BACK, h: hh };
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

interface Layout {
  mx: number; my: number; s: number; markW: number; markH: number;
  xs: number[]; widths: number[]; baseline: number; x0: number; total: number; capTop: number;
}

/** Размеры знака и название по измеренным буквам: знак слева, слово справа, всё по центру кадра */
function layout(widths: number[]): Layout {
  const markH = FONT * 1.28;
  const s = markH / 56;
  const markW = 41 * s;
  const gap = FONT * 0.36;
  const textW = widths.reduce((a, b) => a + b, 0);
  const total = markW + gap + textW;
  const x0 = (W - total) / 2;
  const cy = 336;
  const xs: number[] = [];
  let x = x0 + markW + gap;
  for (const w of widths) { xs.push(x); x += w; }
  const baseline = cy + FONT * 0.36;
  return { mx: x0, my: cy - markH / 2, s, markW, markH, xs, widths, baseline, x0, total, capTop: baseline - FONT * 0.72 };
}

async function measureLetters(): Promise<number[]> {
  try {
    await Promise.race([document.fonts.load(`600 ${FONT}px Unbounded`), new Promise(r => setTimeout(r, 1500))]);
  } catch { /* шрифт не загрузился — ниже сработает запасной */ }
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.font = `600 ${FONT}px ${FAMILY}`;
  const ls = -0.045 * FONT;
  return [...WORD].map(ch => ctx.measureText(ch).width + ls);
}

/** Ломаная с накопленной длиной: положение и курс по доле пути */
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
  return { len, at, points, cum };
}

interface Plan {
  lay: Layout;
  plane: Keyframe[];
  letterDelays: number[];
  trailD: string;
  trailLen: number;
  trailKeys: Keyframe[];
  arrive: Pose & { scale: number };
}

function plan(widths: number[]): Plan {
  const lay = layout(widths);
  const { mx, my, s } = lay;
  const toStage = (p: { x: number; y: number }) => ({ x: mx + (p.x - 7) * s, y: my + (p.y - 4) * s });
  const poseAt = (dist: number): Pose => { const p = slotPose(dist); const q = toStage(p); return { ...q, a: (-p.h * 180) / Math.PI }; };

  const E = poseAt(22);
  const xText = lay.xs[0];
  const yFly = lay.capTop - 62;
  // Из конца следа к горизонтали над названием — кривая Эрмита; дальше прямо за край кадра
  const aE = (E.a * Math.PI) / 180;
  const F = { x: xText - 24, y: yFly };
  const L0 = 150, L1 = 150;
  const m0 = { x: Math.cos(aE) * L0, y: Math.sin(aE) * L0 };
  const m1 = { x: L1, y: 0 };
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i <= 60; i++) {
    const t = i / 60, t2 = t * t, t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
    pts.push({ x: h00 * E.x + h10 * m0.x + h01 * F.x + h11 * m1.x, y: h00 * E.y + h10 * m0.y + h01 * F.y + h11 * m1.y });
  }
  for (let x = F.x + 8; x <= W + 220; x += 8) pts.push({ x, y: yFly });
  const path = polyline(pts);

  // Расписание, мс
  const T_EMERGE = [1450, 2050];
  const T_FLY = [2050, 3400];
  const T_BACK = [3550, 4350];
  const D0 = -118;
  const flyDist = (u: number) => path.len * Math.pow(u, 1.6);

  const stateAt = (t: number): { pose: Pose; sc: number; op: number } => {
    if (t < T_EMERGE[0]) return { pose: poseAt(-6), sc: 0.22, op: 0 };
    if (t < T_EMERGE[1]) {
      const u = (t - T_EMERGE[0]) / (T_EMERGE[1] - T_EMERGE[0]);
      const e = 1 - (1 - u) * (1 - u);
      return { pose: poseAt(-6 + 28 * e), sc: 0.22 + (PLANE_MARK_SCALE - 0.22) * e, op: clamp01(u * 3) };
    }
    if (t < T_FLY[1]) {
      const u = (t - T_FLY[0]) / (T_FLY[1] - T_FLY[0]);
      return { pose: path.at(flyDist(u)), sc: PLANE_MARK_SCALE, op: 1 };
    }
    if (t < T_BACK[0]) return { pose: poseAt(D0), sc: PLANE_MARK_SCALE, op: 0 };
    if (t < T_BACK[1]) {
      const u = (t - T_BACK[0]) / (T_BACK[1] - T_BACK[0]);
      const e = 1 - Math.pow(1 - u, 3);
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

  // Буква проявляется, когда самолёт пролетает над её серединой
  const letterDelays = lay.xs.map((x, i) => {
    const cx = x + lay.widths[i] / 2;
    for (let t = T_FLY[0]; t <= T_FLY[1]; t += 16) if (stateAt(t).pose.x >= cx - 30) return t;
    return T_FLY[1];
  });

  // След: пунктир по пути полёта, проявляется вместе с самолётом и гаснет
  const trailPts = path.points.filter(p => p.x < W - 60);
  const trail = polyline(trailPts);
  const trailD = 'M' + trailPts.map(p => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('L');
  const trailKeys: Keyframe[] = [];
  for (let t = T_FLY[0]; t <= 3700; t += 16) {
    const u = clamp01((t - T_FLY[0]) / (T_FLY[1] - T_FLY[0]));
    const drawn = Math.min(trail.len, flyDist(u));
    trailKeys.push({ offset: t / TOTAL, strokeDashoffset: `${(trail.len - drawn).toFixed(1)}`, opacity: t < 3300 ? 0.75 : 0.75 * (1 - (t - 3300) / 400) });
  }

  return { lay, plane, letterDelays, trailD, trailLen: trail.len, trailKeys, arrive: { ...E, scale: PLANE_MARK_SCALE * s } };
}

export const Splash: React.FC<{ onDone: () => void }> = ({ onDone }) => {
  const root = useRef<HTMLDivElement>(null);
  const [geo, setGeo] = useState<Plan | null>(null);
  const planeRef = useRef<SVGGElement>(null);
  const strokeRef = useRef<SVGPathElement>(null);
  const slotRef = useRef<SVGPathElement>(null);
  const trailRef = useRef<SVGPathElement>(null);
  const pingRef = useRef<SVGCircleElement>(null);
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

  // Скип с клавиатуры
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.code === 'Space' || e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); finish(true); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!geo) return;
    const anims: Animation[] = [];
    const run = (el: Element | null, keys: Keyframe[], opts: KeyframeAnimationOptions) => { if (el) anims.push(el.animate(keys, { fill: 'both', ...opts })); };

    // 0–0.7 с: уголки кадра и линейка
    tickRefs.current.forEach((el, i) => run(el, [{ strokeDashoffset: 1, opacity: 0 }, { strokeDashoffset: 0, opacity: 1 }], { duration: 600, delay: 80 + i * 60, easing: 'ease-out' }));
    run(ruleRef.current, [{ strokeDashoffset: 1, opacity: 0 }, { strokeDashoffset: 0, opacity: 1 }], { duration: 900, delay: 500, easing: 'ease-in-out' });
    // 0.3–1.4 с: буква L рисуется по осевой линии
    const stroke = strokeRef.current;
    if (stroke) {
      const len = stroke.getTotalLength();
      stroke.style.strokeDasharray = `${len}`;
      run(stroke, [{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: 1100, delay: 300, easing: 'cubic-bezier(.5,0,.2,1)' });
    }
    // 1.1–1.45 с: вырез открывается
    run(slotRef.current, [{ opacity: 0 }, { opacity: 1 }], { duration: 350, delay: 1100, easing: 'ease-out' });
    // самолёт — вся его траектория одной анимацией
    run(planeRef.current, geo.plane, { duration: TOTAL, easing: 'linear' });
    // след и буквы
    run(trailRef.current, geo.trailKeys, { duration: TOTAL, easing: 'linear' });
    letterRefs.current.forEach((el, i) => run(el, [{ opacity: 0, transform: 'translateY(46px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 460, delay: geo.letterDelays[i] - 60, easing: 'cubic-bezier(.2,.8,.2,1)' }));
    // 4.35 с: посадка — круг-отметка и подпись
    // Отметка посадки до своего времени невидима: без заполнения «назад»
    run(pingRef.current, [{ opacity: 0.9, transform: 'scale(.25)' }, { opacity: 0, transform: 'scale(1.7)' }], { duration: 750, delay: 4300, easing: 'ease-out', fill: 'forwards' });
    run(tagRef.current, [{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 520, delay: 4250, easing: 'ease-out' });
    run(hintRef.current, [{ opacity: 0 }, { opacity: 0.55 }], { duration: 600, delay: 1200 });

    const timer = window.setTimeout(() => finish(false), TOTAL);
    return () => { window.clearTimeout(timer); anims.forEach(a => a.cancel()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geo]);

  const lay = geo?.lay;
  // Знак в системе 64: сдвиг и масштаб на сцену
  const markTransform = lay ? `translate(${lay.mx - 7 * lay.s} ${lay.my - 4 * lay.s}) scale(${lay.s})` : undefined;
  const pad = 46;
  const bx0 = lay ? lay.x0 - pad : 0, by0 = lay ? lay.my - pad : 0, bx1 = lay ? lay.x0 + lay.total + pad : 0, by1 = lay ? lay.my + lay.markH + pad : 0;
  const tick = 44;
  const ticks = lay ? [
    `M${bx0} ${by0 + tick}V${by0}H${bx0 + tick}`,
    `M${bx1 - tick} ${by0}H${bx1}V${by0 + tick}`,
    `M${bx1} ${by1 - tick}V${by1}H${bx1 - tick}`,
    `M${bx0 + tick} ${by1}H${bx0}V${by1 - tick}`
  ] : [];
  const ruleY = lay ? lay.my + lay.markH + 28 : 0;

  return (
    <div
      ref={root}
      className="fixed inset-0 flex items-center justify-center cursor-pointer"
      style={{
        zIndex: 9999,
        background: `#0b1220 radial-gradient(60% 55% at 50% 45%, rgba(47,107,255,.16), rgba(47,107,255,0) 70%)`,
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
            </defs>

            {/* Чертёжная рамка и линейка */}
            <g fill="none" stroke="#5f7fb3" strokeWidth="2" strokeLinecap="round" opacity=".9">
              {ticks.map((d, i) => <path key={i} ref={el => { tickRefs.current[i] = el; }} d={d} pathLength={1} strokeDasharray="1" />)}
            </g>
            <path ref={ruleRef} d={`M${lay.x0} ${ruleY}H${lay.x0 + lay.total}M${lay.x0} ${ruleY - 7}V${ruleY + 7}M${lay.x0 + lay.total} ${ruleY - 7}V${ruleY + 7}`} fill="none" stroke="#22324d" strokeWidth="2" pathLength={1} strokeDasharray="1" strokeLinecap="round" />

            {/* Знак: буква проявляется по осевой, вырез вычитается маской */}
            <g transform={markTransform}>
              <g mask="url(#sp-slot)">
                <g clipPath="url(#sp-l)">
                  <path ref={strokeRef} d="M14.5 -2V41C14.5 49 20 52.5 27 52.5H56" fill="none" stroke={BRAND.blue} strokeWidth="32" />
                </g>
              </g>
            </g>

            {/* Название: буквы проявляются за самолётом */}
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
              >{ch}</text>
            ))}

            {/* След и самолёт */}
            <path ref={trailRef} d={geo.trailD} fill="none" stroke="#7fa2ff" strokeWidth="3" strokeLinecap="round" strokeDasharray={`${geo.trailLen}`} strokeDashoffset={geo.trailLen} opacity={0} />
            <g ref={planeRef} opacity={0}><path d={MARK_JET} fill="#ffffff" /></g>
            <circle ref={pingRef} cx={geo.arrive.x} cy={geo.arrive.y} r={62} fill="none" stroke="#7fa2ff" strokeWidth="3" opacity={0} style={{ transformBox: 'fill-box', transformOrigin: 'center' }} />

            <text ref={tagRef} x={W / 2} y={ruleY + 58} textAnchor="middle" fontFamily="'Golos Text', system-ui, sans-serif" fontSize="26" fill="#7f93b5" letterSpacing=".6" opacity={0}>
              Диспетчеризация оперативного ТО на перроне
            </text>
          </>
        )}
      </svg>
      <div ref={hintRef} className="absolute bottom-5 right-6 text-[12px] tracking-wider" style={{ color: '#5d6c84', fontFamily: "'Martian Mono', ui-monospace, monospace", opacity: 0 }}>
        нажмите, чтобы пропустить
      </div>
    </div>
  );
};

/** Заставка поверх приложения: один раз за сессию */
export const SplashGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [show, setShow] = useState(shouldShowSplash);
  useEffect(() => {
    if (show) { try { sessionStorage.setItem(SESSION_KEY, '1'); } catch { /* без хранилища */ } }
  }, [show]);
  return (
    <>
      {children}
      {show && <Splash onDone={() => setShow(false)} />}
    </>
  );
};

export default SplashGate;
