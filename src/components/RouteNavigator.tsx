/**
 * ============================================================================
 * НАВИГАТОР ИНЖЕНЕРА (ROUTE NAVIGATOR)
 * ----------------------------------------------------------------------------
 * Экран маршрута «от лица человека»: сотрудник всегда в одной точке экрана, карта
 * аэродрома поворачивается так, что путь идёт вверх; сверху — подсказка о ближайшем
 * повороте («Через 150 м направо»), снизу — сколько осталось. Кнопка «Весь путь»
 * показывает маршрут целиком, север вверху.
 *
 * Не дёргается по двум причинам. Положение с сервера приходит раз в секунду, а
 * рисуется кадр за кадром: метка живёт одним числом — пройденным расстоянием по
 * маршруту — и плавно догоняет его, в промежутке между снимками двигаясь с
 * оценённой скоростью. Курс сглаживается так же. Камера пересчитывается без
 * перерисовки React: кадр меняет только transform и точки линий.
 *
 * Геометрия — services/navigation (тесты там), карта — MapScene (дороги, здания,
 * стоянки). Без карты (свой полигон до загрузки) рисуется сетка по 50 м, чтобы
 * движение было видно.
 * ============================================================================
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, ArrowUpLeft, ArrowUpRight, CornerUpLeft, CornerUpRight, Flag, Minus, Plus, Undo2, Volume2, VolumeX, AlertTriangle } from 'lucide-react';
import type { MapScene } from '../services/mapScene';
import {
  Pt, buildRoute, routeKey, projectOnRoute, pointAt, headingAt, findManeuvers, nextStep, instruction, formatDistance,
  approach, approachAngle, NextStep
} from '../services/navigation';

const W = 320;
const H = 280;
/** Где на экране стоит человек в режиме «от лица»: ниже центра, чтобы путь впереди был виден дальше */
const ANCHOR = { x: W / 2, y: H * 0.7 };
/** Пикселей на метр в режиме «от лица»: по высоте видно около 200 м пути */
const K_FOLLOW = 1.4;
/** Метров на логическую единицу сцены */
const M_PER_UNIT = 4;
const STAND_LABEL_RADIUS_M = 140;
/** Масштаб, который задаёт сам инженер (кнопки, щипок, колесо): множитель к масштабу камеры */
const ZOOM_MIN = 0.35;
const ZOOM_MAX = 6;
const clampZoom = (z: number) => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));

interface RouteNavigatorProps {
  /** Маршрут вызова целиком, проценты поля */
  waypoints: Pt[];
  /** Где сотрудник сейчас, проценты поля; без него — просто схема маршрута */
  position?: Pt;
  /** Подпись цели: номер стоянки */
  destination: string;
  /** Карта аэродрома под маршрутом */
  scene?: MapScene | null;
  /** Сотрудник в движении: включается вид «от лица», иначе — весь путь */
  moving: boolean;
  /** Длина маршрута и время в пути по расчёту ядра — для оценки «осталось ≈ N мин» */
  distanceMeters: number;
  etaMinutes: number;
}

const STEP_ICON: Record<NextStep['kind'], React.ComponentType<{ className?: string }>> = {
  left: CornerUpLeft,
  right: CornerUpRight,
  'slight-left': ArrowUpLeft,
  'slight-right': ArrowUpRight,
  'u-turn': Undo2,
  arrive: Flag
};

const deg = (rad: number) => (rad * 180) / Math.PI;
const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Ломаная из точек маршрута в формате атрибута points */
const polyPoints = (pts: { x: number; y: number }[]) => pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');

export const RouteNavigator: React.FC<RouteNavigatorProps> = ({ waypoints, position, destination, scene, moving, distanceMeters, etaMinutes }) => {
  const key = routeKey(waypoints);
  const route = useMemo(() => buildRoute(waypoints), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const maneuvers = useMemo(() => findManeuvers(route), [route]);

  const [overview, setOverview] = useState(false);
  const [step, setStep] = useState<NextStep | null>(null);
  const [left, setLeft] = useState<number>(route.total);
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const voiceRef = useRef(voiceEnabled);
  voiceRef.current = voiceEnabled;

  const worldRef = useRef<SVGGElement>(null);
  const meRef = useRef<SVGGElement>(null);
  const goneRef = useRef<SVGPolylineElement>(null);
  const aheadRef = useRef<SVGPolylineElement>(null);
  const labelsRef = useRef<SVGGElement>(null);
  const destRef = useRef<SVGGElement>(null);

  // Что знает кадр: цель от снимков и то, что уже нарисовано
  const live = useRef({
    s: 0, sTarget: 0, tSnap: 0, v: 0, head: 0, blend: 0, cam: { x: 0, y: 0, k: K_FOLLOW }, ready: false, shownStep: '' as string, shownLeft: -1
  });
  // Масштаб инженера живёт вне React: кадр читает его каждый раз, перерисовка не нужна
  const zoom = useRef(1);
  const boxRef = useRef<HTMLDivElement>(null);
  const zoomBy = (f: number) => { zoom.current = clampZoom(zoom.current * f); };

  // Щипок двумя пальцами и колесо мыши: страница при этом не масштабируется и не прокручивается
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const pts = new Map<number, { x: number; y: number }>();
    let pinch = 0;
    const gap = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    const down = (e: PointerEvent) => { pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); if (pts.size === 2) pinch = gap(); };
    const move = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2 && pinch > 0) { const g = gap(); if (g > 0) { zoomBy(g / pinch); pinch = g; } }
    };
    const up = (e: PointerEvent) => { pts.delete(e.pointerId); pinch = pts.size === 2 ? gap() : 0; };
    const wheel = (e: WheelEvent) => { e.preventDefault(); zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15); };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', wheel, { passive: false });
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.removeEventListener('wheel', wheel);
    };
  }, []);

  const input = useRef({ route, maneuvers, moving, overview, destination });
  input.current = { route, maneuvers, moving, overview, destination };

  // Новый маршрут: метка встаёт на своё место сразу, без «догонялок» со старого
  useEffect(() => { live.current.ready = false; }, [key]);

  // Снимок с сервера: проекция на маршрут и скорость по приросту пути
  useEffect(() => {
    if (!position || route.pts.length < 2) return;
    const L = live.current;
    const now = performance.now();
    const proj = projectOnRoute(route, position, Math.max(0, L.s - 12));
    if (!L.ready || proj.offset > 60) {
      Object.assign(L, { s: proj.s, sTarget: proj.s, tSnap: now, v: 0, ready: true });
      return;
    }
    const dt = (now - L.tSnap) / 1000;
    if (dt > 0.15) {
      const inst = Math.max(0, (proj.s - L.sTarget) / dt);
      L.v = Math.min(90, L.v * 0.55 + inst * 0.45);
      L.sTarget = proj.s;
      L.tSnap = now;
    }
  }, [position?.x, position?.y, route]); // eslint-disable-line react-hooks/exhaustive-deps

  // Кадры: камера и метка двигаются здесь, React не перерисовывается
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const calm = reducedMotion();
    const frame = (t: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, (t - last) / 1000);
      last = t;
      const { route: r, maneuvers: man, moving: mv, overview: ov, destination: dest } = input.current;
      const world = worldRef.current;
      if (!world || r.pts.length < 2) return;
      const L = live.current;

      // Пройденный путь: к цели от снимков, между ними — вперёд с оценённой скоростью (не дольше 1,2 с)
      const sinceSnap = Math.min(1.2, (t - L.tSnap) / 1000);
      const target = Math.min(r.total, L.sTarget + L.v * sinceSnap);
      L.s = calm ? target : Math.max(L.s - 0.5, Math.min(r.total, approach(L.s, target, dt, 0.28)));
      const me = pointAt(r, L.s);
      L.head = approachAngle(L.head, headingAt(r, L.s), dt, calm ? 0.01 : 0.5);

      // Камера: «от лица» и «весь путь», между ними плавный переход
      const follow = mv && !ov && L.ready;
      L.blend = approach(L.blend, follow ? 1 : 0, dt, 0.35);
      const xs = r.pts.map(p => p.x), ys = r.pts.map(p => p.y);
      const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
      const fitK = Math.min((W - 56) / Math.max(40, maxX - minX), (H - 100) / Math.max(40, maxY - minY), 3);
      const ovCam = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, k: fitK };
      const b = L.blend;
      const camX = ovCam.x + (me.x - ovCam.x) * b;
      const camY = ovCam.y + (me.y - ovCam.y) * b;
      const k = (ovCam.k + (K_FOLLOW - ovCam.k) * b) * zoom.current;
      const rot = -L.head * b; // разворот карты: путь вперёд — вверх
      const ax = W / 2 + (ANCHOR.x - W / 2) * b;
      const ay = H / 2 + 16 + (ANCHOR.y - (H / 2 + 16)) * b;
      world.setAttribute('transform', `translate(${ax.toFixed(1)} ${ay.toFixed(1)}) rotate(${deg(rot).toFixed(2)}) scale(${k.toFixed(4)}) translate(${(-camX).toFixed(1)} ${(-camY).toFixed(1)})`);
      // Подписи остаются прямыми и одного размера, как бы ни была повёрнута карта; переменные — только на слое подписей
      for (const el of [labelsRef.current, destRef.current]) {
        if (!el) continue;
        el.style.setProperty('--nav-rot', `${(-deg(rot)).toFixed(2)}deg`);
        el.style.setProperty('--nav-k', `${(1 / k).toFixed(4)}`);
      }

      // Метка человека: стрелка по курсу, размер в пикселях постоянный
      meRef.current?.setAttribute('transform', `translate(${me.x.toFixed(1)} ${me.y.toFixed(1)}) rotate(${deg(L.head).toFixed(1)}) scale(${(1 / k).toFixed(4)})`);

      // Пройденное — серым, оставшееся — синим
      const idx = r.cum.findIndex(c => c > L.s);
      const ahead = idx < 0 ? [] : r.pts.slice(idx);
      const gone = (idx < 0 ? r.pts : r.pts.slice(0, idx));
      goneRef.current?.setAttribute('points', polyPoints([...gone, me]));
      aheadRef.current?.setAttribute('points', polyPoints([me, ...ahead]));

      // Подсказка и остаток обновляют текст, только когда он меняется
      const st = nextStep(r, man, L.s);
      const text = instruction(st, dest);
      const leftNow = Math.round((r.total - L.s) / 5) * 5;
      if (text !== L.shownStep) {
        L.shownStep = text;
        setStep(st);
        if (voiceRef.current && typeof window !== 'undefined' && 'speechSynthesis' in window && text) {
          try {
            window.speechSynthesis.cancel();
            const u = new SpeechSynthesisUtterance(text);
            u.lang = 'ru-RU';
            u.rate = 1.05;
            window.speechSynthesis.speak(u);
          } catch {}
        }
      }
      if (leftNow !== L.shownLeft) { L.shownLeft = leftNow; setLeft(r.total - L.s); }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  const standsNear = useMemo(() => {
    if (!scene || route.pts.length < 2) return [];
    const samples: { x: number; y: number }[] = [];
    for (let s = 0; s <= route.total; s += 25) samples.push(pointAt(route, s));
    samples.push(route.pts[route.pts.length - 1]);
    const r2 = STAND_LABEL_RADIUS_M * STAND_LABEL_RADIUS_M;
    return scene.stands.filter(st => {
      const x = st.x * M_PER_UNIT, y = st.y * M_PER_UNIT;
      return samples.some(p => (p.x - x) ** 2 + (p.y - y) ** 2 <= r2);
    });
  }, [scene, route]);

  if (route.pts.length < 2) return null;
  const end = route.pts[route.pts.length - 1];
  const start = route.pts[0];
  const Icon = step ? STEP_ICON[step.kind] : ArrowUp;
  const speedMpm = etaMinutes > 0 ? distanceMeters / etaMinutes : 0;
  const leftMin = speedMpm > 0 ? left / speedMpm : null;

  return (
    <div ref={boxRef} className="rounded-xl overflow-hidden relative select-none" style={{ background: 'var(--surface-3)', border: '1px solid var(--border)', touchAction: 'none' }}>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full block" role="img" aria-label={`Навигатор до стоянки ${destination}`}>
        <g ref={worldRef}>
          {!scene && <Grid route={route} />}
          {scene && <SceneLayer scene={scene} />}

          <g ref={labelsRef}>
            {standsNear.map(st => (
              <g key={st.id} transform={`translate(${st.x * M_PER_UNIT} ${st.y * M_PER_UNIT})`}>
                <g style={{ transform: 'rotate(var(--nav-rot, 0deg)) scale(var(--nav-k, 1))' }}>
                  <text textAnchor="middle" dominantBaseline="central" fontSize="9" fontWeight="600" fill="var(--text-3)" fontFamily="'Montserrat Alternates', system-ui, sans-serif" style={{ paintOrder: 'stroke' }} stroke="var(--surface-3)" strokeWidth="3">
                    {st.label}
                  </text>
                </g>
              </g>
            ))}
          </g>

          {/* Маршрут: подложка для читаемости, пройденное, оставшееся */}
          <polyline points={polyPoints(route.pts)} fill="none" stroke="var(--surface)" strokeWidth="11" strokeLinecap="round" strokeLinejoin="round" opacity="0.9" />
          <polyline ref={goneRef} fill="none" stroke="var(--text-3)" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" opacity="0.55" />
          <polyline ref={aheadRef} fill="none" stroke="var(--accent)" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />

          <circle cx={start.x} cy={start.y} r="5" fill="var(--surface)" stroke="var(--text-3)" strokeWidth="2" />
          <g ref={destRef} transform={`translate(${end.x} ${end.y})`}>
            <g style={{ transform: 'scale(var(--nav-k, 1))' }}>
              <circle r="14" fill="var(--accent)" opacity="0.2" />
              <circle r="8" fill="var(--accent)" stroke="var(--surface)" strokeWidth="2.5" />
              <circle r="2.6" fill="#fff" />
            </g>
          </g>

          {/* Человек: ореол и стрелка по курсу */}
          <g ref={meRef}>
            <circle r="15" fill="var(--ok)" opacity="0.18" />
            <circle r="9.5" fill="var(--ok)" stroke="#fff" strokeWidth="2.5" />
            <path d="M0 -5.2 L4.2 3.6 L0 1.6 L-4.2 3.6 Z" fill="#fff" />
          </g>
        </g>
      </svg>

      {/* Подсказка о ближайшем действии */}
      <div className="absolute top-2 left-2 right-2 flex items-center justify-between gap-2.5 rounded-lg px-3 py-2" style={{ background: 'color-mix(in srgb, var(--surface) 92%, transparent)', border: '1px solid var(--border)', boxShadow: 'var(--shadow)' }} aria-live="polite">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style={{ background: 'var(--accent)', color: '#fff' }}>
            <Icon className="w-5 h-5" />
          </span>
          <div className="min-w-0">
            <div className="text-[14px] font-semibold leading-tight truncate">{step ? instruction(step, destination) : `Стоянка ${destination}`}</div>
            <div className="text-[11.5px] leading-tight" style={{ color: 'var(--text-3)' }}>
              Осталось <span className="num">{formatDistance(left)}</span>{leftMin != null && <> · ≈ <span className="num">{leftMin < 1 ? '< 1' : Math.round(leftMin)}</span> мин</>}
            </div>
          </div>
        </div>
        <button
          type="button"
          className={`ui-btn ui-btn-icon shrink-0 ${voiceEnabled ? 'ui-btn-primary' : ''}`}
          onClick={() => {
            const next = !voiceEnabled;
            setVoiceEnabled(next);
            if (next && 'speechSynthesis' in window && step) {
              const u = new SpeechSynthesisUtterance(instruction(step, destination));
              u.lang = 'ru-RU';
              window.speechSynthesis.speak(u);
            }
          }}
          title={voiceEnabled ? 'Голосовые подсказки включены' : 'Включить голосовые подсказки'}
          aria-label={voiceEnabled ? 'Выключить голос' : 'Включить голос'}
        >
          {voiceEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
        </button>
      </div>

      {/* Предупреждение по маршруту: рулёжки и скоростной режим */}
      {left <= 120 && (
        <div className="absolute top-[62px] left-2 right-2 flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium" style={{ background: 'var(--warn-soft)', color: 'var(--warn)', border: '1px solid var(--warn)' }}>
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">Зона стоянки: скорость 5 км/ч, уступайте дорогу рулящим ВС</span>
        </div>
      )}

      {/* Масштаб: кнопки для одной руки в перчатке; щипок и колесо тоже работают */}
      <div className="absolute bottom-2 left-2 flex flex-col gap-1">
        <button type="button" className="ui-btn ui-btn-icon" onClick={() => zoomBy(1.4)} aria-label="Приблизить карту"><Plus className="w-4 h-4" /></button>
        <button type="button" className="ui-btn ui-btn-icon" onClick={() => zoomBy(1 / 1.4)} aria-label="Отдалить карту"><Minus className="w-4 h-4" /></button>
      </div>

      {moving && (
        <div className="absolute bottom-2 right-2 ui-seg">
          <button type="button" data-active={!overview} onClick={() => setOverview(false)}>От лица</button>
          <button type="button" data-active={overview} onClick={() => setOverview(true)}>Весь путь</button>
        </div>
      )}
    </div>
  );
};

/** Сетка по 50 м вокруг маршрута: без карты она показывает, что человек движется */
const Grid: React.FC<{ route: ReturnType<typeof buildRoute> }> = React.memo(({ route }) => {
  const xs = route.pts.map(p => p.x), ys = route.pts.map(p => p.y);
  const pad = 400;
  const x0 = Math.floor((Math.min(...xs) - pad) / 50) * 50, x1 = Math.ceil((Math.max(...xs) + pad) / 50) * 50;
  const y0 = Math.floor((Math.min(...ys) - pad) / 50) * 50, y1 = Math.ceil((Math.max(...ys) + pad) / 50) * 50;
  const lines: React.ReactNode[] = [];
  for (let x = x0; x <= x1; x += 50) lines.push(<line key={`x${x}`} x1={x} y1={y0} x2={x} y2={y1} />);
  for (let y = y0; y <= y1; y += 50) lines.push(<line key={`y${y}`} x1={x0} y1={y} x2={x1} y2={y} />);
  return <g stroke="var(--border)" strokeWidth="1" vectorEffect="non-scaling-stroke">{lines}</g>;
});

/** Карта аэродрома под маршрутом: логические единицы сцены × 4 м; рисуется один раз */
const SceneLayer: React.FC<{ scene: MapScene }> = React.memo(({ scene }) => {
  const poly = (pts: Pt[]) => pts.map(p => `${p.x},${p.y}`).join(' ');
  return (
    <g transform={`scale(${M_PER_UNIT})`}>
      {scene.aprons.map((a, i) => <polygon key={`a${i}`} points={poly(a)} fill="var(--surface-2)" opacity="0.7" />)}
      {scene.context.map((c, i) => <polygon key={`c${i}`} points={poly(c)} fill="var(--surface-3)" stroke="var(--border)" strokeWidth="0.4" />)}
      {scene.runways.map(r => (
        <g key={r.id}>
          <line x1={r.a.x} y1={r.a.y} x2={r.b.x} y2={r.b.y} stroke="var(--surface)" strokeWidth={Math.max(8, r.width)} strokeLinecap="butt" opacity="0.8" />
          <line x1={r.a.x} y1={r.a.y} x2={r.b.x} y2={r.b.y} stroke="var(--border-strong)" strokeWidth="0.6" strokeDasharray="6 5" />
        </g>
      ))}
      {scene.taxiways.map((t, i) => <polyline key={`t${i}`} points={poly(t)} fill="none" stroke="var(--border)" strokeWidth="1.2" strokeDasharray="3 3" />)}
      {scene.terminals.map(t => t.points
        ? <polygon key={t.id} points={poly(t.points)} fill="var(--surface)" stroke="var(--border-strong)" strokeWidth="0.6" />
        : null)}
      {scene.roads.map((r, i) => (
        <line
          key={i} x1={r.a.x} y1={r.a.y} x2={r.b.x} y2={r.b.y} strokeLinecap="round"
          stroke={r.closed ? 'var(--danger)' : 'var(--border-strong)'}
          strokeWidth={r.spur ? 0.9 : 1.9}
          strokeDasharray={r.closed ? '2 2' : undefined}
          opacity={r.tunnel ? 0.45 : 1}
        />
      ))}
      {scene.stands.map(s => <circle key={s.id} cx={s.x} cy={s.y} r="2.4" fill="var(--surface-2)" stroke="var(--border-strong)" strokeWidth="0.5" />)}
    </g>
  );
});

export default RouteNavigator;
