/**
 * ============================================================================
 * ЗАСТАВКА LINEOPS (SPLASH)
 * ----------------------------------------------------------------------------
 * Около пяти секунд при открытии. На чертёжной сетке рисуется буква L, в ней
 * вспыхивает вырез, из него вылетает самолёт, уходит по прямой за край кадра
 * и возвращается с другой стороны — «паркуется» в знак. Название собирается
 * из чертежа: контуры букв прорисовываются по направляющим и заливаются цветом.
 * Внизу, ненавязчиво, идёт мини-сюжет продукта: вызов на стоянке → свободные
 * инженеры → лучший маршрут по дорогам → назначен. В конце знак и название
 * перелетают в шапку и становятся её логотипом.
 *
 * Показывается один раз за сессию и по Ctrl+Shift+R (жёсткая перезагрузка):
 * браузер не сообщает странице тип перезагрузки, поэтому сочетание клавиш
 * запоминается перед перезагрузкой. Пропуск — клик, пробел, Enter.
 * Не показывается при «уменьшении движения», в автоматизированных браузерах
 * (кроме ?splash=1) и в приложении инженера. На узком вертикальном экране —
 * другая раскладка: знак над названием.
 *
 * ?splash=1&capture=1 — режим съёмки (scripts/brand/record-splash.mjs): без
 * таймеров, время задаётся снаружи через document.getAnimations().
 *
 * Анимация — Web Animations API по одной шкале времени: положение самолёта
 * считается из геометрии знака (brand/mark).
 * ============================================================================
 */
import React, { useEffect, useRef, useState } from 'react';
import { BRAND, MARK_JET, MARK_L, MARK_SLOT } from '../brand/mark';

const SESSION_KEY = 'lineops.splash';
/** Метка «показать снова после перезагрузки» — ставится по Ctrl+Shift+R */
const REPLAY_KEY = 'lineops.splash.replay';

const WORD = 'LineOps';
const FAMILY = "'Unbounded', 'Golos Text', system-ui, sans-serif";

// Расписание, мс
const T = {
  L0: 150, L1: 800,           // буква L рисуется
  SLOT0: 750, SLOT1: 1000,    // вырез открывается (со вспышкой)
  EM0: 950, EM1: 1450,        // самолёт выходит из выреза
  EXIT0: 1450, EXIT1: 2150,   // уходит по прямой за край кадра
  BACK0: 2250, BACK1: 2950,   // возвращается с другой стороны и паркуется
  LAND: 2930,                 // посадка: вспышка, кольца, блик
  GUIDE0: 600,                // чертёжные направляющие под буквами
  BP0: 1000, BP_STEP: 110,    // буквы: прорисовка контура, затем заливка
  STORY0: 1500,               // мини-сюжет внизу
  TAG: 3050,                  // подпись
  FLY0: 3900, FLY1: 4600,     // перелёт в шапку
  TL: 4800                    // длина общей шкалы
};
const FINAL_FADE = 180;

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

const isCapture = () => new URLSearchParams(window.location.search).get('capture') === '1';

// ── Геометрия самолёта ───────────────────────────────────────────────────────
// Щель знака — дуга R34, 14°; центр самолёта сидит на продолжении дуги (см. brand/mark)
const A0 = (14 * Math.PI) / 180;
const ARC = 34;
const SLOT_X0 = 8;
const SLOT_Y0 = 50;
const PLANE_MARK_SCALE = 0.6;
const BACK = 21 * PLANE_MARK_SCALE + 1.2;

interface Pose { x: number; y: number; a: number }

/** Точка щели и курс для расстояния dist вдоль неё (до входа — прямая назад) */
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

// ── Раскладка ────────────────────────────────────────────────────────────────
interface Stage { W: number; H: number; portrait: boolean }

/** Узкий вертикальный экран — отдельная сцена 720 × 1280 */
const stageFor = (): Stage => (window.innerWidth / Math.max(1, window.innerHeight) < 0.9 ? { W: 720, H: 1280, portrait: true } : { W: 1280, H: 720, portrait: false });

interface Layout {
  st: Stage; F: number;
  mx: number; my: number; s: number; markW: number; markH: number;
  xs: number[]; widths: number[]; baseline: number; capTop: number;
  x0: number; total: number; top: number; bottom: number;
  story: { x: number; y: number; w: number; h: number };
}

function layout(widths: number[], st: Stage): Layout {
  const F = st.portrait ? 112 : 168;
  const markH = F * 1.28;
  const s = markH / 56;
  const markW = 41 * s;
  const textW = widths.reduce((a, b) => a + b, 0);
  let mx: number, my: number, x0: number, total: number, baseline: number, top: number, bottom: number;
  const xs: number[] = [];
  if (st.portrait) {
    // Знак над названием, оба по центру
    x0 = (st.W - textW) / 2; total = textW;
    mx = (st.W - markW) / 2; my = 330;
    baseline = my + markH + 40 + F * 0.72;
    top = my; bottom = baseline + F * 0.22;
    let x = x0; for (const w of widths) { xs.push(x); x += w; }
  } else {
    const gap = F * 0.36;
    total = markW + gap + textW;
    x0 = (st.W - total) / 2;
    const cy = 318;
    mx = x0; my = cy - markH / 2;
    baseline = cy + F * 0.36;
    top = my; bottom = my + markH;
    let x = x0 + markW + gap; for (const w of widths) { xs.push(x); x += w; }
  }
  const story = st.portrait ? { x: 60, y: st.H - 250, w: st.W - 120, h: 96 } : { x: x0, y: st.H - 128, w: total, h: 76 };
  return { st, F, mx, my, s, markW, markH, xs, widths, baseline, capTop: baseline - F * 0.72, x0, total, top, bottom, story };
}

async function measureLetters(F: number): Promise<number[]> {
  try {
    await Promise.race([document.fonts.load(`600 ${F}px Unbounded`), new Promise(r => setTimeout(r, 1500))]);
  } catch { /* шрифт не загрузился — сработает запасной */ }
  const ctx = document.createElement('canvas').getContext('2d')!;
  ctx.font = `600 ${F}px ${FAMILY}`;
  const ls = -0.045 * F;
  return [...WORD].map(ch => ctx.measureText(ch).width + ls);
}

// ── План: ключевые кадры самолёта и следа ────────────────────────────────────
const TRAIL_CORE = 200;
const TRAIL_GLOW = 420;
const EXIT_LEN = 1700;

interface Plan {
  lay: Layout;
  plane: Keyframe[];
  trailD: string;
  coreKeys: Keyframe[];
  glowKeys: Keyframe[];
  land: { x: number; y: number };
  flash: { x: number; y: number };
}

function plan(lay: Layout): Plan {
  const { mx, my, s } = lay;
  const toStage = (p: { x: number; y: number }) => ({ x: mx + (p.x - 7) * s, y: my + (p.y - 4) * s });
  const poseAt = (dist: number): Pose => { const p = slotPose(dist); return { ...toStage(p), a: (-p.h * 180) / Math.PI }; };

  const E = poseAt(22);
  const dir = { x: Math.cos((E.a * Math.PI) / 180), y: Math.sin((E.a * Math.PI) / 180) };
  // Возвращается по продолжению щели назад — начало далеко за левым краем кадра
  const D0 = Math.floor(-(mx + 140) / s) - 22;

  // Прямая выхода из конца следа: самолёт не поворачивает
  const exitU = (t: number) => clamp01((t - T.EXIT0) / (T.EXIT1 - T.EXIT0));
  const exitLen = (u: number) => EXIT_LEN * u * u;

  const stateAt = (t: number): { pose: Pose; sc: number; op: number } => {
    if (t < T.EM0) return { pose: poseAt(-6), sc: 0.2, op: 0 };
    if (t < T.EM1) {
      const u = (t - T.EM0) / (T.EM1 - T.EM0);
      const e = 1 - Math.pow(1 - u, 2.4);
      return { pose: poseAt(-6 + 28 * e), sc: 0.2 + (PLANE_MARK_SCALE - 0.2) * e, op: clamp01(u * 4) };
    }
    if (t < T.EXIT1) {
      const d = exitLen(exitU(t));
      return { pose: { x: E.x + dir.x * d, y: E.y + dir.y * d, a: E.a }, sc: PLANE_MARK_SCALE, op: 1 };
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
  for (let t = 0; t <= T.TL; t += 16) {
    const { pose, sc, op } = stateAt(t);
    plane.push({ offset: t / T.TL, opacity: op, transform: `translate(${pose.x.toFixed(2)}px, ${pose.y.toFixed(2)}px) rotate(${pose.a.toFixed(2)}deg) scale(${(sc * s).toFixed(3)})` });
  }
  plane[plane.length - 1].offset = 1;

  // След: светящееся окно едет за самолётом по прямой выхода
  const pts: string[] = [];
  for (let d = 0; d <= EXIT_LEN + 100; d += 20) pts.push(`${(E.x + dir.x * d).toFixed(1)} ${(E.y + dir.y * d).toFixed(1)}`);
  const trailD = 'M' + pts.join('L');
  const windowKeys = (win: number): Keyframe[] => {
    const keys: Keyframe[] = [];
    for (let t = T.EM1 - 40; t <= T.EXIT1 + 380; t += 16) {
      const drawn = t <= T.EXIT1 ? exitLen(exitU(t)) : EXIT_LEN + (t - T.EXIT1) * 2.2;
      keys.push({ offset: t / T.TL, strokeDashoffset: `${(win - drawn).toFixed(1)}`, opacity: t < T.EM1 ? clamp01((t - (T.EM1 - 40)) / 40) : 1 });
    }
    return keys;
  };

  return { lay, plane, trailD, coreKeys: windowKeys(TRAIL_CORE), glowKeys: windowKeys(TRAIL_GLOW), land: { x: E.x, y: E.y }, flash: toStage(slotCurve(-3)) };
}

// ── Мини-сюжет внизу: чертёж перрона и назначение ────────────────────────────
interface StoryGeo {
  roadY: number; standW: number; standH: number;
  stands: { x: number; y: number }[]; target: number;
  eng: { x: number; eta: string }[]; best: number;
  routeD: string; dotDx: number; dotDy: number;
}

function storyGeo(b: { x: number; y: number; w: number; h: number }, q = 1): StoryGeo {
  const roadY = b.y + 56 * q;
  const standW = 48 * q, standH = 25 * q;
  const stands = Array.from({ length: 6 }, (_, i) => ({ x: b.x + b.w * (0.17 + i * 0.135) - standW / 2, y: b.y + 4 }));
  const target = 3;
  const engX = [0.27, 0.47, 0.82];
  const eng = engX.map((k, i) => ({ x: b.x + b.w * k, eta: ['8.1', '2.4', '5.9'][i] }));
  const best = 1;
  const sx = stands[target].x + standW / 2;
  const sy = stands[target].y + standH;
  const routeD = `M${eng[best].x} ${roadY}H${sx}V${sy}`;
  return { roadY, standW, standH, stands, target, eng, best, routeD, dotDx: sx - eng[best].x, dotDy: sy - roadY };
}

const CAPS: { t0: number; t1: number; text: string }[] = [
  { t0: 1800, t1: 2300, text: 'ВЫЗОВ · СТОЯНКА B10' },
  { t0: 2300, t1: 2800, text: 'СВОБОДНЫХ 3 · ПОДБОР' },
  { t0: 2800, t1: 3400, text: 'ЛУЧШИЙ МАРШРУТ ПО ДОРОГАМ · 2.4 МИН ≤ 15' },
  { t0: 3400, t1: 3900, text: '✓ НАЗНАЧЕН' }
];

export const Splash: React.FC<{ onDone: () => void }> = ({ onDone }) => {
  const root = useRef<HTMLDivElement>(null);
  const bgRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [geo, setGeo] = useState<Plan | null>(null);
  const flyRef = useRef<SVGGElement>(null);
  const zoomRef = useRef<SVGGElement>(null);
  const planeRef = useRef<SVGGElement>(null);
  const wordRef = useRef<SVGGElement>(null);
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
  const chromeRef = useRef<SVGGElement>(null);
  const storyRef = useRef<SVGGElement>(null);
  const S = useRef<Record<string, SVGElement | null>>({});
  const letterRefs = useRef<(SVGTextElement | null)[]>([]);
  const guideRefs = useRef<(SVGPathElement | null)[]>([]);
  const tickRefs = useRef<(SVGPathElement | null)[]>([]);
  const closing = useRef(false);
  const capture = useRef(isCapture());

  // Раскладка по измеренному шрифту
  useEffect(() => {
    let alive = true;
    const st = stageFor();
    measureLetters(st.portrait ? 112 : 168).then(w => { if (alive) setGeo(plan(layout(w, st))); });
    return () => { alive = false; };
  }, []);

  // Пока идёт заставка, настоящий логотип в шапке скрыт: знак прилетит на его место
  useEffect(() => {
    document.documentElement.dataset.splash = '1';
    return () => { delete document.documentElement.dataset.splash; };
  }, []);

  const finish = (fast: boolean) => {
    if (closing.current) return;
    closing.current = true;
    const el = root.current;
    if (!el) { onDone(); return; }
    el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: fast ? 220 : FINAL_FADE, easing: 'ease-in', fill: 'forwards' }).onfinish = () => onDone();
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
    const run = (el: Element | null | undefined, keys: Keyframe[], opts: KeyframeAnimationOptions) => { if (el) anims.push(el.animate(keys, { fill: 'both', ...opts })); };
    const lay = geo.lay;
    const sg = storyGeo(lay.story, lay.st.portrait ? 1.3 : 1);

    // Мягкий наезд камеры
    run(zoomRef.current, [{ transform: 'scale(1.04)' }, { transform: 'scale(1)' }], { duration: T.FLY0, easing: 'cubic-bezier(.2,.7,.2,1)' });

    // Уголки кадра, линейка, направляющие
    tickRefs.current.forEach((el, i) => run(el, [{ strokeDashoffset: 1, opacity: 0 }, { strokeDashoffset: 0, opacity: 1 }], { duration: 520, delay: 40 + i * 50, easing: 'ease-out' }));
    run(ruleRef.current, [{ strokeDashoffset: 1, opacity: 0 }, { strokeDashoffset: 0, opacity: 1 }], { duration: 760, delay: 360, easing: 'ease-in-out' });
    guideRefs.current.forEach((el, i) => run(el, [
      { strokeDashoffset: 1, opacity: 0, offset: 0 },
      { strokeDashoffset: 0, opacity: 0.9, offset: 0.4 },
      { strokeDashoffset: 0, opacity: 0.9, offset: 0.7 },
      { strokeDashoffset: 0, opacity: 0.3, offset: 1 }
    ], { duration: 2400, delay: T.GUIDE0 + i * 90, easing: 'ease-out' }));

    // Буква L рисуется по осевой линии
    const stroke = strokeRef.current;
    if (stroke) {
      const len = stroke.getTotalLength();
      stroke.style.strokeDasharray = `${len}`;
      run(stroke, [{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: T.L1 - T.L0, delay: T.L0, easing: 'cubic-bezier(.65,0,.25,1)' });
    }

    // Вырез: открывается со вспышкой
    run(slotRef.current, [{ opacity: 0 }, { opacity: 1 }], { duration: T.SLOT1 - T.SLOT0, delay: T.SLOT0, easing: 'ease-out' });
    run(flashRef.current, [{ opacity: 0.95, transform: 'scale(.2)' }, { opacity: 0, transform: 'scale(1.5)' }], { duration: 520, delay: T.SLOT0 + 40, easing: 'cubic-bezier(.2,.8,.3,1)', fill: 'forwards' });

    // Самолёт и след
    run(planeRef.current, geo.plane, { duration: T.TL, easing: 'linear' });
    run(glowRef.current, geo.glowKeys, { duration: T.TL, easing: 'linear' });
    run(coreRef.current, geo.coreKeys, { duration: T.TL, easing: 'linear' });

    // Название собирается из чертежа: контур прорисовывается, затем заливка
    letterRefs.current.forEach((el, i) => run(el, [
      { strokeDashoffset: 2600, strokeOpacity: 1, fillOpacity: 0, offset: 0 },
      { strokeDashoffset: 0, strokeOpacity: 1, fillOpacity: 0, offset: 0.58 },
      { strokeDashoffset: 0, strokeOpacity: 0, fillOpacity: 1, offset: 1 }
    ], { duration: 1150, delay: T.BP0 + i * T.BP_STEP, easing: 'cubic-bezier(.4,0,.2,1)' }));

    // Посадка: свечение, два кольца, блик по названию, подпись
    run(aura.current, [{ opacity: 0 }, { opacity: 0.95, offset: 0.3 }, { opacity: 0.45 }], { duration: 1000, delay: T.LAND, easing: 'ease-out' });
    run(ping1.current, [{ opacity: 0.95, transform: 'scale(.25)' }, { opacity: 0, transform: 'scale(1.8)' }], { duration: 760, delay: T.LAND, easing: 'ease-out', fill: 'forwards' });
    run(ping2.current, [{ opacity: 0.7, transform: 'scale(.25)' }, { opacity: 0, transform: 'scale(2.4)' }], { duration: 900, delay: T.LAND + 130, easing: 'ease-out', fill: 'forwards' });
    run(sheenRef.current, [{ transform: 'translateX(0)' }, { transform: `translateX(${lay.total + 420}px)` }], { duration: 760, delay: T.TAG, easing: 'cubic-bezier(.4,0,.2,1)' });
    run(tagRef.current, [{ opacity: 0, transform: 'translateY(14px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 520, delay: T.TAG + 60, easing: 'ease-out' });
    run(hintRef.current, [{ opacity: 0 }, { opacity: 0.5 }], { duration: 600, delay: 900 });

    // Мини-сюжет внизу
    const st = S.current;
    run(st.scene, [{ opacity: 0 }, { opacity: 1 }], { duration: 400, delay: T.STORY0, easing: 'ease-out' });
    run(st.engs, [{ opacity: 0, transform: 'scale(.4)' }, { opacity: 1, transform: 'scale(1)' }], { duration: 420, delay: 2000, easing: 'cubic-bezier(.3,1.5,.5,1)' });
    run(st.call, [{ opacity: 0, transform: 'scale(.5)' }, { opacity: 1, transform: 'scale(1)' }], { duration: 300, delay: 1800, easing: 'ease-out' });
    run(st.callRing, [{ opacity: 0.9, transform: 'scale(.6)' }, { opacity: 0, transform: 'scale(1.9)' }], { duration: 700, delay: 1850, iterations: 2, easing: 'ease-out' });
    run(st.etas, [{ opacity: 0 }, { opacity: 1 }], { duration: 350, delay: 2300 });
    run(st.dim, [{ opacity: 1 }, { opacity: 0.3 }], { duration: 400, delay: 2800 });
    run(st.route, [{ strokeDashoffset: 1, opacity: 0 }, { strokeDashoffset: 0, opacity: 1 }], { duration: 480, delay: 2800, easing: 'ease-in-out' });
    run(st.dot, [{ opacity: 0, transform: 'translate(0,0)' }, { opacity: 1, transform: 'translate(0,0)', offset: 0.05 }, { opacity: 1, transform: `translate(${sg.dotDx}px, 0)`, offset: 0.68 }, { opacity: 1, transform: `translate(${sg.dotDx}px, ${sg.dotDy}px)` }], { duration: 560, delay: 2950, easing: 'ease-in-out' });
    run(st.done, [{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: 3400 });
    CAPS.forEach((c, i) => run(st[`cap${i}`], [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'translateY(0)', offset: 0.18 }, { opacity: 1, transform: 'translateY(0)', offset: 0.82 }, { opacity: i === CAPS.length - 1 ? 1 : 0, transform: 'translateY(-4px)' }], { duration: c.t1 - c.t0, delay: c.t0 }));
    // Сюжет и оформление гаснут перед перелётом в шапку
    run(storyRef.current, [{ opacity: 1 }, { opacity: 0 }], { duration: 260, delay: T.FLY0 - 160, fill: 'forwards' });
    run(chromeRef.current, [{ opacity: 1 }, { opacity: 0 }], { duration: 320, delay: T.FLY0 - 220, fill: 'forwards' });

    // Перелёт в шапку: знак (и слово, если в шапке оно есть) садятся на место настоящего логотипа
    const targets = Array.from(document.querySelectorAll<HTMLElement>('[data-splash-target]')).filter(e => e.getBoundingClientRect().width > 0);
    const target = targets[0];
    const svgEl = svgRef.current;
    if (target && svgEl) {
      const mark = target.querySelector('svg')?.getBoundingClientRect();
      const box = svgEl.getBoundingClientRect();
      const k = Math.min(box.width / lay.st.W, box.height / lay.st.H);
      const ox = box.left + (box.width - lay.st.W * k) / 2;
      const oy = box.top + (box.height - lay.st.H * k) / 2;
      if (mark && mark.height > 0) {
        const sc = mark.height / k / lay.markH;
        const tx = (mark.left - ox) / k - lay.mx;
        const ty = (mark.top - oy) / k - lay.my;
        run(flyRef.current, [{ transform: 'translate(0px, 0px) scale(1)' }, { transform: `translate(${tx}px, ${ty}px) scale(${sc})` }], { duration: T.FLY1 - T.FLY0, delay: T.FLY0, easing: 'cubic-bezier(.65,0,.25,1)' });
        const hasWord = target.dataset.splashTarget === 'full';
        // Слово улетает вместе со знаком, если в шапке оно есть; иначе тает по пути
        if (!hasWord) run(wordRef.current, [{ opacity: 1 }, { opacity: 0 }], { duration: 360, delay: T.FLY0, easing: 'ease-in' });
      }
    }
    // Фон открывает приложение
    run(bgRef.current, [{ opacity: 1 }, { opacity: 0 }], { duration: T.FLY1 - T.FLY0 - 100, delay: T.FLY0 + 100, easing: 'ease-in-out' });

    // В режиме съёмки время задаёт внешний скрипт
    const timer = capture.current ? 0 : window.setTimeout(() => finish(false), T.FLY1 + 40);
    return () => { if (timer) window.clearTimeout(timer); anims.forEach(a => a.cancel()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geo]);

  const lay = geo?.lay;
  const q = lay?.st.portrait ? 1.3 : 1;
  const sg = lay ? storyGeo(lay.story, q) : null;
  const st = lay?.st;
  // Знак в системе 64: сдвиг и масштаб на сцену
  const markTransform = lay ? `translate(${lay.mx - 7 * lay.s} ${lay.my - 4 * lay.s}) scale(${lay.s})` : undefined;
  const pad = 52;
  const bx0 = lay ? lay.x0 - pad : 0, by0 = lay ? lay.top - pad : 0, bx1 = lay ? lay.x0 + lay.total + pad : 0, by1 = lay ? lay.bottom + pad : 0;
  const tick = 48;
  const ticks = lay ? [
    `M${bx0} ${by0 + tick}V${by0}H${bx0 + tick}`,
    `M${bx1 - tick} ${by0}H${bx1}V${by0 + tick}`,
    `M${bx1} ${by1 - tick}V${by1}H${bx1 - tick}`,
    `M${bx0 + tick} ${by1}H${bx0}V${by1 - tick}`
  ] : [];
  const ruleY = lay ? lay.bottom + 30 : 0;
  // Направляющие под названием: шапка, высота строчных, базовая линия
  const gx0 = lay ? lay.xs[0] - 28 : 0, gx1 = lay ? lay.xs[lay.xs.length - 1] + lay.widths[lay.widths.length - 1] + 28 : 0;
  const guideYs = lay ? [lay.capTop, lay.baseline - lay.F * 0.52, lay.baseline] : [];

  return (
    <div ref={root} className="fixed inset-0 flex items-center justify-center cursor-pointer" style={{ zIndex: 9999 }} onClick={() => finish(true)} role="presentation">
      <div
        ref={bgRef}
        className="absolute inset-0"
        style={{
          backgroundColor: '#0b1220',
          backgroundImage: 'radial-gradient(60% 55% at 50% 45%, rgba(47,107,255,.16), rgba(47,107,255,0) 70%), linear-gradient(rgba(120,160,230,.065) 1px, transparent 1px), linear-gradient(90deg, rgba(120,160,230,.065) 1px, transparent 1px)',
          backgroundSize: 'auto, 32px 32px, 32px 32px'
        }}
      />
      <svg ref={svgRef} viewBox={`0 0 ${st?.W ?? 1280} ${st?.H ?? 720}`} className="relative w-full h-full" preserveAspectRatio="xMidYMid meet" aria-label="LineOps">
        {lay && geo && sg && (
          <>
            <defs>
              <clipPath id="sp-l"><path d={MARK_L} /></clipPath>
              <mask id="sp-slot" maskUnits="userSpaceOnUse" x="-20" y="-20" width="110" height="110">
                <rect x="-20" y="-20" width="110" height="110" fill="#fff" />
                <path ref={slotRef} d={MARK_SLOT} fill="#000" />
              </mask>
              <mask id="sp-text" maskUnits="userSpaceOnUse" x="0" y="0" width={lay.st.W} height={lay.st.H}>
                {[...WORD].map((ch, i) => (
                  <text key={i} x={lay.xs[i]} y={lay.baseline} fontFamily={FAMILY} fontWeight={600} fontSize={lay.F} fill="#fff">{ch}</text>
                ))}
              </mask>
              <radialGradient id="sp-pg"><stop offset="0" stopColor="#ffffff" stopOpacity=".5" /><stop offset=".45" stopColor="#7fa2ff" stopOpacity=".22" /><stop offset="1" stopColor="#2f6bff" stopOpacity="0" /></radialGradient>
              <radialGradient id="sp-flash"><stop offset="0" stopColor="#ffffff" stopOpacity="1" /><stop offset=".25" stopColor="#cfe0ff" stopOpacity=".75" /><stop offset="1" stopColor="#2f6bff" stopOpacity="0" /></radialGradient>
              <radialGradient id="sp-aura"><stop offset="0" stopColor="#2f6bff" stopOpacity=".5" /><stop offset=".6" stopColor="#2f6bff" stopOpacity=".12" /><stop offset="1" stopColor="#2f6bff" stopOpacity="0" /></radialGradient>
              <linearGradient id="sp-sheen" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stopColor="#fff" stopOpacity="0" /><stop offset=".5" stopColor="#fff" stopOpacity=".7" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient>
              <filter id="sp-blur" x="-10%" y="-200%" width="120%" height="500%"><feGaussianBlur stdDeviation="7" /></filter>
            </defs>

            <g ref={flyRef} style={{ transformOrigin: `${lay.mx}px ${lay.my}px` }}>
              <g ref={zoomRef} style={{ transformOrigin: `${lay.st.W / 2}px ${(lay.top + lay.bottom) / 2}px` }}>
                {/* Свечение за знаком — вспыхивает при посадке */}
                <g ref={chromeRef}>
                  <ellipse ref={aura} cx={lay.st.W / 2} cy={(lay.top + lay.bottom) / 2} rx={lay.total * 0.62} ry={(lay.bottom - lay.top) * 0.9} fill="url(#sp-aura)" opacity={0} />

                  {/* Чертёжная рамка и линейка */}
                  <g fill="none" stroke="#5f7fb3" strokeWidth="2.2" strokeLinecap="round" opacity=".9">
                    {ticks.map((d, i) => <path key={i} ref={el => { tickRefs.current[i] = el; }} d={d} pathLength={1} strokeDasharray="1" />)}
                  </g>
                  <path ref={ruleRef} d={`M${lay.x0} ${ruleY}H${lay.x0 + lay.total}M${lay.x0} ${ruleY - 8}V${ruleY + 8}M${lay.x0 + lay.total} ${ruleY - 8}V${ruleY + 8}`} fill="none" stroke="#22324d" strokeWidth="2.2" pathLength={1} strokeDasharray="1" strokeLinecap="round" />
                  <text ref={tagRef} x={lay.st.W / 2} y={ruleY + (lay.st.portrait ? 50 : 64)} textAnchor="middle" fontFamily="'Golos Text', system-ui, sans-serif" fontSize={lay.st.portrait ? 24 : 28} fill="#8da0bf" letterSpacing=".6" opacity={0}>
                    Диспетчеризация оперативного ТО на перроне
                  </text>
                </g>

                {/* Знак: буква проявляется по осевой, вырез вычитается маской */}
                <g transform={markTransform}>
                  <g mask="url(#sp-slot)">
                    <g clipPath="url(#sp-l)">
                      <path ref={strokeRef} d="M14.5 -2V41C14.5 49 20 52.5 27 52.5H56" fill="none" stroke={BRAND.blue} strokeWidth="32" />
                    </g>
                  </g>
                </g>

                {/* Название: направляющие, контуры, заливка, блик */}
                <g ref={wordRef}>
                  <g fill="none" stroke="#3a5a95" strokeWidth="1.4" strokeDasharray="1" strokeLinecap="round">
                    {guideYs.map((y, i) => <path key={i} ref={el => { guideRefs.current[i] = el; }} d={`M${gx0} ${y}H${gx1}`} pathLength={1} opacity={0} />)}
                  </g>
                  {[...WORD].map((ch, i) => (
                    <text
                      key={i}
                      ref={el => { letterRefs.current[i] = el; }}
                      x={lay.xs[i]}
                      y={lay.baseline}
                      fontFamily={FAMILY}
                      fontWeight={600}
                      fontSize={lay.F}
                      fill={i < 4 ? '#ffffff' : BRAND.blue}
                      fillOpacity={0}
                      stroke={i < 4 ? '#b8ccf5' : '#7fa2ff'}
                      strokeWidth={2.2}
                      strokeDasharray={2600}
                      strokeDashoffset={2600}
                      strokeLinejoin="round"
                    >{ch}</text>
                  ))}
                  <g mask="url(#sp-text)">
                    <g transform="skewX(-18)">
                      <rect ref={sheenRef} x={lay.x0 - 220} y={lay.capTop - 40} width="150" height={lay.F + 80} fill="url(#sp-sheen)" />
                    </g>
                  </g>
                </g>

                {/* Вспышка в начале выреза */}
                <circle ref={flashRef} cx={geo.flash.x} cy={geo.flash.y} r={78} fill="url(#sp-flash)" opacity={0} style={{ transformBox: 'fill-box', transformOrigin: 'center' }} />

                {/* След: мягкое свечение и яркое ядро */}
                <path ref={glowRef} d={geo.trailD} fill="none" stroke="#3b78ff" strokeWidth="14" strokeLinecap="round" strokeDasharray={`${TRAIL_GLOW} 4000`} strokeDashoffset={TRAIL_GLOW} opacity={0} filter="url(#sp-blur)" />
                <path ref={coreRef} d={geo.trailD} fill="none" stroke="#dbe7ff" strokeWidth="3.4" strokeLinecap="round" strokeDasharray={`${TRAIL_CORE} 4000`} strokeDashoffset={TRAIL_CORE} opacity={0} />

                {/* Самолёт с ореолом */}
                <g ref={planeRef} opacity={0}>
                  <circle r={32} fill="url(#sp-pg)" />
                  <path d={MARK_JET} fill="#ffffff" />
                </g>

                {/* Кольца посадки */}
                <circle ref={ping1} cx={geo.land.x} cy={geo.land.y} r={64} fill="none" stroke="#9db8ff" strokeWidth="3.4" opacity={0} style={{ transformBox: 'fill-box', transformOrigin: 'center' }} />
                <circle ref={ping2} cx={geo.land.x} cy={geo.land.y} r={64} fill="none" stroke="#5f8bff" strokeWidth="2.4" opacity={0} style={{ transformBox: 'fill-box', transformOrigin: 'center' }} />
              </g>

              {/* Мини-сюжет: вызов → свободные → лучший маршрут → назначен */}
              <g ref={storyRef}>
                <g ref={el => { S.current.scene = el; }} opacity={0}>
                  <path d={`M${lay.story.x} ${sg.roadY}H${lay.story.x + lay.story.w}`} stroke="#1b2a42" strokeWidth="7" strokeLinecap="round" />
                  <path d={`M${lay.story.x} ${sg.roadY}H${lay.story.x + lay.story.w}`} stroke="#34465f" strokeWidth="1.5" strokeDasharray="6 8" />
                  <rect x={lay.story.x} y={lay.story.y + 34 * q} width={52 * q} height={28 * q} rx="6" fill="#101a2a" stroke="#34465f" strokeWidth="1.5" />
                  <text x={lay.story.x + 26 * q} y={lay.story.y + 52 * q} textAnchor="middle" fontFamily="'Martian Mono', ui-monospace, monospace" fontSize={12 * q} fill="#7f93b5">ПТО</text>
                  {sg.stands.map((p, i) => (
                    <g key={i}>
                      <path d={`M${p.x + sg.standW / 2} ${p.y + sg.standH}V${sg.roadY}`} stroke="#22324d" strokeWidth="2" />
                      <rect x={p.x} y={p.y} width={sg.standW} height={sg.standH} rx="4" fill="#101a2a" stroke={i === sg.target ? '#fb923c' : '#34465f'} strokeWidth={i === sg.target ? 2 : 1.5} />
                    </g>
                  ))}
                  <text x={sg.stands[sg.target].x + sg.standW / 2} y={sg.stands[sg.target].y + 17.5 * q} textAnchor="middle" fontFamily="'Martian Mono', ui-monospace, monospace" fontSize={13 * q} fill="#fdba74">B10</text>
                  <rect ref={el => { S.current.done = el; }} x={sg.stands[sg.target].x} y={sg.stands[sg.target].y} width={sg.standW} height={sg.standH} rx="4" fill="rgba(34,197,94,.28)" stroke="#22c55e" strokeWidth="2" opacity={0} />
                </g>
                {/* вызов на стоянке */}
                <g ref={el => { S.current.call = el; }} opacity={0} style={{ transformBox: 'fill-box', transformOrigin: 'center' }}>
                  <circle ref={el => { S.current.callRing = el; }} cx={sg.stands[sg.target].x + sg.standW / 2} cy={sg.stands[sg.target].y + sg.standH / 2} r={24 * q} fill="none" stroke="#fb923c" strokeWidth="2.4" opacity={0} style={{ transformBox: 'fill-box', transformOrigin: 'center' }} />
                  <circle cx={sg.stands[sg.target].x + sg.standW - 2} cy={sg.stands[sg.target].y + 2} r={5.5 * q} fill="#fb923c" />
                </g>
                {/* свободные инженеры и их время в пути */}
                <g ref={el => { S.current.engs = el; }} opacity={0} style={{ transformBox: 'fill-box', transformOrigin: 'center' }}>
                  <g ref={el => { S.current.dim = el; }}>
                    {sg.eng.map((e, i) => i === sg.best ? null : <circle key={i} cx={e.x} cy={sg.roadY} r={8 * q} fill="#22c55e" stroke="#0b1220" strokeWidth="2.4" />)}
                  </g>
                  <circle cx={sg.eng[sg.best].x} cy={sg.roadY} r={8 * q} fill="#22c55e" stroke="#0b1220" strokeWidth="2.4" />
                </g>
                <g ref={el => { S.current.etas = el; }} opacity={0} fontFamily="'Martian Mono', ui-monospace, monospace" fontSize={13.5 * q} textAnchor="middle">
                  {sg.eng.map((e, i) => <text key={i} x={e.x} y={sg.roadY + 23 * q} fill={i === sg.best ? '#7dd3fc' : '#64748b'}>{e.eta} мин</text>)}
                </g>
                {/* лучший маршрут по дорогам и движение к стоянке */}
                <path ref={el => { S.current.route = el; }} d={sg.routeD} fill="none" stroke="#38bdf8" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" strokeDasharray="1" pathLength={1} opacity={0} />
                <circle ref={el => { S.current.dot = el; }} cx={sg.eng[sg.best].x} cy={sg.roadY} r={6 * q} fill="#e0f2fe" opacity={0} />
                {/* подписи шагов */}
                {CAPS.map((c, i) => (
                  <text key={i} ref={el => { S.current[`cap${i}`] = el; }} x={lay.story.x} y={lay.story.y + lay.story.h + 28 * q} fontFamily="'Martian Mono', ui-monospace, monospace" fontSize={lay.st.portrait ? 21 : 17} letterSpacing=".6" fill={i === CAPS.length - 1 ? '#86efac' : '#8da0bf'} opacity={0}>{c.text}</text>
                ))}
              </g>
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
