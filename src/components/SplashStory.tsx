/**
 * Мини-сюжет заставки: схема перрона с дорогами, тремя вызовами и назначениями.
 * Геометрия считается из размеров полосы, время — абсолютное (мс от начала заставки).
 */
import React from 'react';

type Pt = [number, number];
type Run = (el: Element | null | undefined, keys: Keyframe[], opts: KeyframeAnimationOptions) => void;

const MONO = "'Montserrat Alternates', system-ui, sans-serif";

interface Call { kind: 'up' | 'lo'; i: number; label: string; aog?: boolean }
interface Eng { x: number; y: number }
interface RouteM { pts: Pt[]; d: string; len: number }

export interface StoryModel {
  w: number; h: number; q: number; portrait: boolean;
  hh: number; sW: number; sH: number; yU: number; yL: number; yUtop: number; yLtop: number;
  boxW: number; boxY0: number; boxY1: number; xc: number; xm: number; xr: number;
  upX: number[]; loX: number[]; upL: string[]; loL: string[];
  calls: Call[]; engs: Eng[];
  r: RouteM[]; alt: RouteM;
  /** Подписи ETA: {eng, текст, группа вызова} */
  etas: { e: number; t: string; best?: boolean; call: number }[];
}

const mk = (pts: Pt[]): RouteM => {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.abs(pts[i][0] - pts[i - 1][0]) + Math.abs(pts[i][1] - pts[i - 1][1]);
  return { pts, len, d: 'M' + pts.map(p => `${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join('L') };
};

export function buildStory(w: number, h: number, portrait: boolean): StoryModel {
  const q = portrait ? 1.3 : 1;
  const hh = portrait ? 48 : 26;
  const m0 = hh + 10;
  const vu = (h - m0) / 136;
  const sH = 24 * vu, sW = portrait ? 78 : 62;
  const spur1 = 26 * vu, gap = 46 * vu, spur2 = 16 * vu;
  const yUtop = m0, yU = yUtop + sH + spur1, yL = yU + gap, yLtop = yL + spur2;
  const boxW = portrait ? 70 : 64;
  const upL = portrait ? ['B10', 'B14', 'C25', 'C27'] : ['B10', 'B12', 'B14', 'C21', 'C25', 'C27'];
  const loL = portrait ? ['D12', 'D18', 'D24', 'E38'] : ['D12', 'D14', 'D18', 'D24', 'E38', 'F45'];
  const n = upL.length;
  const area = w - boxW;
  const at = (i: number) => boxW + area * (0.1 + (0.8 * i) / (n - 1));
  const upX = upL.map((_, i) => at(i));
  const loX = loL.map((_, i) => at(i));
  const xc = boxW + area * 0.035;
  const xm = (upX[Math.floor(n / 2) - 1] + upX[Math.floor(n / 2)]) / 2;
  const xr = w - 8;

  const aogI = portrait ? 2 : 4;
  const d18 = portrait ? 1 : 2;
  const calls: Call[] = [
    { kind: 'up', i: 0, label: 'B10' },
    { kind: 'lo', i: d18, label: 'D18' },
    { kind: 'up', i: aogI, label: 'C25', aog: true }
  ];
  const standBot = yUtop + sH;
  // Свободные инженеры: e1 рядом с B10, e2 слева внизу, e3 справа внизу, e4 справа вверху
  const engs: Eng[] = [
    { x: (upX[0] + upX[1]) / 2 + (upX[1] - upX[0]) * 0.1, y: yU },
    { x: loX[0], y: yL },
    { x: loX[n - 2] + (loX[n - 1] - loX[n - 2]) * 0.3, y: yL },
    { x: upX[n - 1] + (w - upX[n - 1]) * 0.55, y: yU }
  ];
  const r1 = mk([[engs[0].x, yU], [upX[0], yU], [upX[0], standBot]]);
  const r2 = mk([[engs[1].x, yL], [loX[d18], yL], [loX[d18], yLtop]]);
  const r3 = mk([[engs[3].x, yU], [upX[aogI], yU], [upX[aogI], standBot]]);
  const alt = mk([[engs[1].x, yL], [xc, yL], [xc, yU], [upX[0], yU], [upX[0], standBot]]);
  const etas = [
    { e: 0, t: '2.4', best: true, call: 0 }, { e: 1, t: '5.9', call: 0 }, { e: 3, t: '8.1', call: 0 },
    { e: 1, t: '3.1', best: true, call: 1 }, { e: 2, t: '6.4', call: 1 },
    { e: 3, t: '4.2', best: true, call: 2 }
  ];
  return { w, h, q, portrait, hh, sW, sH, yU, yL, yUtop, yLtop, boxW, boxY0: yU - 8 * vu, boxY1: yL + 8 * vu, xc, xm, xr, upX, loX, upL, loL, calls, engs, r: [r1, r2, r3], alt, etas };
}

const standY = (m: StoryModel, c: Call) => (c.kind === 'up' ? m.yUtop : m.yLtop);
const standX = (m: StoryModel, c: Call) => (c.kind === 'up' ? m.upX[c.i] : m.loX[c.i]) - m.sW / 2;

// Подписи шагов в шапке: время начала, конца, текст, цвет
const CAPS: { t0: number; t1: number; text: string; color?: string }[] = [
  { t0: 1800, t1: 2250, text: 'ВЫЗОВ · СТОЯНКА B10' },
  { t0: 2250, t1: 2650, text: 'СВОБОДНЫХ 3 · ПОДБОР ПО КВАЛИФИКАЦИИ' },
  { t0: 2650, t1: 3150, text: 'ЛУЧШИЙ МАРШРУТ ПО ДОРОГАМ · 2.4 МИН ≤ 15' },
  { t0: 3150, t1: 3950, text: 'ЕЩЁ ВЫЗОВЫ · D18 И AOG НА C25', color: '#fca5a5' },
  { t0: 3950, t1: 4340, text: '✓ ВСЕ НАЗНАЧЕНЫ · ВСЕ В СРОК', color: '#86efac' }
];
const COUNT_AT = [0, 3150, 3720, 3980];

export const StoryView: React.FC<{ m: StoryModel }> = ({ m }) => {
  const { q, w } = m;
  const roadD = (y: number) => `M${m.boxW / 2} ${y}H${m.xr}`;
  const lines = [
    roadD(m.yU), roadD(m.yL),
    `M${m.xc} ${m.yU}V${m.yL}`, `M${m.xm} ${m.yU}V${m.yL}`, `M${m.xr} ${m.yU}V${m.yL}`
  ];
  const fs = m.portrait ? 15 : 15;
  const label = { fontFamily: MONO, fontSize: 12.5 * q, textAnchor: 'middle' as const };
  return (
    <g>
      {/* Каркас: дороги и стоянки */}
      <g data-s="scene" opacity={0}>
        {lines.map((d, i) => <path key={`b${i}`} d={d} stroke="#16243a" strokeWidth={9 * (m.portrait ? 1.3 : 1)} strokeLinecap="round" fill="none" />)}
        {lines.map((d, i) => <path key={`d${i}`} d={d} stroke="#3a4f70" strokeWidth="1.6" strokeDasharray="7 8" fill="none" />)}
        <rect x={0} y={m.boxY0} width={m.boxW} height={m.boxY1 - m.boxY0} rx="8" fill="#101a2a" stroke="#4a6089" strokeWidth="1.8" />
        <text x={m.boxW / 2} y={(m.boxY0 + m.boxY1) / 2 + 4.5 * q} {...label} fill="#9fb4d6">ПТО</text>
        {m.upX.map((x, i) => (
          <g key={`u${i}`}>
            <path d={`M${x} ${m.yUtop + m.sH}V${m.yU}`} stroke="#2a3d5c" strokeWidth="2.2" />
            <rect x={x - m.sW / 2} y={m.yUtop} width={m.sW} height={m.sH} rx="5" fill="#101a2a" stroke="#4a6089" strokeWidth="1.6" />
            <text x={x} y={m.yUtop + m.sH / 2 + 4.5 * q} {...label} fill="#9fb4d6">{m.upL[i]}</text>
          </g>
        ))}
        {m.loX.map((x, i) => (
          <g key={`l${i}`}>
            <path d={`M${x} ${m.yL}V${m.yLtop}`} stroke="#2a3d5c" strokeWidth="2.2" />
            <rect x={x - m.sW / 2} y={m.yLtop} width={m.sW} height={m.sH} rx="5" fill="#101a2a" stroke="#4a6089" strokeWidth="1.6" />
            <text x={x} y={m.yLtop + m.sH / 2 + 4.5 * q} {...label} fill="#9fb4d6">{m.loL[i]}</text>
          </g>
        ))}
        <path d={`M0 ${m.hh}H${w}`} stroke="#22324d" strokeWidth="1.6" />
      </g>

      {/* Вызовы и итог по каждой стоянке */}
      {m.calls.map((c, k) => {
        const x = standX(m, c), y = standY(m, c);
        const col = c.aog ? '#ef4444' : '#fb923c';
        return (
          <g key={`c${k}`}>
            <g data-s={`call${k}`} opacity={0} style={{ transformBox: 'fill-box', transformOrigin: 'center' }}>
              <rect x={x - 2} y={y - 2} width={m.sW + 4} height={m.sH + 4} rx="6" fill={c.aog ? 'rgba(239,68,68,.18)' : 'rgba(251,146,60,.14)'} stroke={col} strokeWidth="2.4" />
              <circle data-s={`ring${k}`} cx={x + m.sW / 2} cy={y + m.sH / 2} r={26 * q} fill="none" stroke={col} strokeWidth="2.4" opacity={0} style={{ transformBox: 'fill-box', transformOrigin: 'center' }} />
              <circle cx={x + m.sW - 1} cy={y + 1} r={5.5 * q} fill={col} />
              {c.aog && <text x={x - 8} y={y + m.sH / 2 + 4 * q} {...label} textAnchor="end" fontSize={11.5 * q} fill="#fca5a5" letterSpacing="1.2">AOG</text>}
            </g>
            <rect data-s={`done${k}`} x={x} y={y} width={m.sW} height={m.sH} rx="5" fill="rgba(34,197,94,.3)" stroke="#22c55e" strokeWidth="2.4" opacity={0} />
          </g>
        );
      })}

      {/* Альтернативный маршрут и лучший */}
      <path data-s="alt" d={m.alt.d} fill="none" stroke="#64748b" strokeWidth="2.2" strokeDasharray="5 6" strokeLinecap="round" strokeLinejoin="round" opacity={0} />
      {m.r.map((r, k) => (
        <g key={`r${k}`} data-s={`route${k}`} opacity={0}>
          <path d={r.d} fill="none" stroke="#38bdf8" strokeOpacity=".28" strokeWidth={9} strokeLinecap="round" strokeLinejoin="round" pathLength={1} strokeDasharray="1" data-s={`routeg${k}`} />
          <path d={r.d} fill="none" stroke="#7dd3fc" strokeWidth={3.6} strokeLinecap="round" strokeLinejoin="round" pathLength={1} strokeDasharray="1" data-s={`routel${k}`} />
        </g>
      ))}

      {/* Инженеры */}
      {m.engs.map((e, i) => (
        <g key={`e${i}`} data-s={`eng${i}`} opacity={0} style={{ transform: `translate(${e.x}px, ${e.y}px)` }}>
          <circle r={14 * q} fill="rgba(34,197,94,.22)" />
          <circle r={8 * q} fill="#22c55e" stroke="#0b1220" strokeWidth="2.4" />
        </g>
      ))}

      {/* Время в пути */}
      {[0, 1, 2].map(k => (
        <g key={`t${k}`} data-s={`etas${k}`} opacity={0} fontFamily={MONO} fontSize={12.5 * q} textAnchor="middle">
          {m.etas.filter(t => t.call === k).map((t, i) => {
            const e = m.engs[t.e];
            const below = e.y === m.yU;
            return <text key={i} x={e.x} y={below ? e.y + 26 * q : e.y - 18 * q} fill={t.best ? '#7dd3fc' : '#64748b'} fontWeight={t.best ? 700 : 400}>{t.t} мин</text>;
          })}
        </g>
      ))}

      {/* Шапка: шаг сценария и счётчик */}
      {CAPS.map((c, i) => (
        <text key={`cap${i}`} data-s={`cap${i}`} x={0} y={hhBase(m)} fontFamily={MONO} fontSize={fs} letterSpacing=".8" fill={c.color ?? '#a9bbd8'} opacity={0}>{c.text}</text>
      ))}
      <text x={w - 74 * q} y={hhBase(m)} textAnchor="end" fontFamily={MONO} fontSize={fs} letterSpacing=".8" fill="#5d6c84" data-s="hdr" opacity={0}>{m.portrait ? 'НАЗНАЧЕНО' : 'SLA ≤ 15 МИН · НАЗНАЧЕНО'}</text>
      {COUNT_AT.map((_, i) => (
        <text key={`n${i}`} data-s={`cnt${i}`} x={w} y={hhBase(m)} textAnchor="end" fontFamily={MONO} fontSize={fs} fontWeight={700} fill={i === 3 ? '#86efac' : '#e2e8f0'} opacity={0}>{i}/3</text>
      ))}
    </g>
  );
};

const hhBase = (m: StoryModel) => m.hh - 7;

/** Расписание сюжета (мс от начала заставки) */
export function animateStory(root: Element, m: StoryModel, run: Run): void {
  const g = (name: string) => root.querySelector(`[data-s="${name}"]`);
  const fade = (name: string, t0: number, t1: number, to = 1, from = 0) => run(g(name), [{ opacity: from }, { opacity: to }], { duration: t1 - t0, delay: t0, easing: 'ease-out' });
  const pop = (name: string, t0: number, dur = 320) => run(g(name), [{ opacity: 0, transform: 'scale(.6)' }, { opacity: 1, transform: 'scale(1)' }], { duration: dur, delay: t0, easing: 'cubic-bezier(.3,1.5,.5,1)' });

  fade('scene', 1500, 1850);
  fade('hdr', 1650, 1900);
  m.engs.forEach((e, i) => run(g(`eng${i}`), [
    { opacity: 0, transform: `translate(${e.x}px, ${e.y}px) scale(.3)` },
    { opacity: 1, transform: `translate(${e.x}px, ${e.y}px) scale(1)` }
  ], { duration: 380, delay: 1650 + i * 70, easing: 'cubic-bezier(.3,1.5,.5,1)' }));

  CAPS.forEach((c, i) => run(g(`cap${i}`), [
    { opacity: 0, transform: 'translateY(6px)' },
    { opacity: 1, transform: 'translateY(0)', offset: 0.14 },
    { opacity: 1, transform: 'translateY(0)', offset: 0.86 },
    { opacity: i === CAPS.length - 1 ? 1 : 0, transform: 'translateY(-4px)' }
  ], { duration: c.t1 - c.t0, delay: c.t0 }));
  COUNT_AT.forEach((t, i) => {
    const t0 = i === 0 ? 1650 : t;
    const t1 = i === COUNT_AT.length - 1 ? 4340 : COUNT_AT[i + 1];
    run(g(`cnt${i}`), [{ opacity: 0 }, { opacity: 1, offset: 0.05 }, { opacity: 1, offset: 0.95 }, { opacity: i === COUNT_AT.length - 1 ? 1 : 0 }], { duration: t1 - t0, delay: t0 });
  });

  // Вызовы
  const callT = [1800, 2900, 3250];
  callT.forEach((t, k) => {
    pop(`call${k}`, t);
    run(g(`ring${k}`), [{ opacity: 0.95, transform: 'scale(.5)' }, { opacity: 0, transform: 'scale(2)' }], { duration: 800, delay: t + 60, iterations: k === 2 ? 4 : 2, easing: 'ease-out' });
  });

  // Подбор: время в пути и запасной маршрут
  fade('etas0', 2250, 2500);
  run(g('etas0'), [{ opacity: 1 }, { opacity: 0 }], { duration: 260, delay: 2640, fill: 'forwards' });
  run(g('alt'), [{ opacity: 0 }, { opacity: 0.9, offset: 0.2 }, { opacity: 0.9, offset: 0.8 }, { opacity: 0 }], { duration: 420, delay: 2300 });
  fade('etas1', 3050, 3300);
  run(g('etas1'), [{ opacity: 1 }, { opacity: 0 }], { duration: 240, delay: 3290, fill: 'forwards' });
  fade('etas2', 3300, 3500);
  run(g('etas2'), [{ opacity: 1 }, { opacity: 0 }], { duration: 240, delay: 3540, fill: 'forwards' });

  // Назначения: маршрут рисуется, инженер едет по нему, стоянка закрывается
  const legs: { k: number; eng: number; t0: number; dur: number; done: number }[] = [
    { k: 0, eng: 0, t0: 2650, dur: 480, done: 3150 },
    { k: 1, eng: 1, t0: 3300, dur: 400, done: 3720 },
    { k: 2, eng: 3, t0: 3560, dur: 380, done: 3980 }
  ];
  legs.forEach(l => {
    const r = m.r[l.k];
    const ease = 'cubic-bezier(.4,0,.3,1)';
    run(g(`route${l.k}`), [{ opacity: 0 }, { opacity: 1 }], { duration: 120, delay: l.t0 });
    for (const part of ['g', 'l']) {
      run(g(`route${part}${l.k}`), [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: l.dur, delay: l.t0, easing: ease });
    }
    // Инженер едет вдоль маршрута
    let acc = 0;
    const keys: Keyframe[] = r.pts.map((p, i) => {
      if (i > 0) acc += Math.abs(p[0] - r.pts[i - 1][0]) + Math.abs(p[1] - r.pts[i - 1][1]);
      return { offset: acc / r.len, transform: `translate(${p[0].toFixed(1)}px, ${p[1].toFixed(1)}px) scale(1)` };
    });
    run(g(`eng${l.eng}`), keys, { duration: l.dur, delay: l.t0, easing: ease, fill: 'forwards' });
    // По прибытии инженер остаётся на стоянке, стоянка зеленеет
    run(g(`done${l.k}`), [{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: l.t0 + l.dur - 40 });
    run(g(`call${l.k}`), [{ opacity: 1 }, { opacity: 0.0 }], { duration: 240, delay: l.t0 + l.dur - 40, fill: 'forwards' });
    run(g(`route${l.k}`), [{ opacity: 1 }, { opacity: 0 }], { duration: 420, delay: l.t0 + l.dur + 120, fill: 'forwards' });
  });
}
