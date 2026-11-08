/**
 * Графики мониторинга. Одна ось на график: соблюдение норматива (линия, %) и
 * нагрузка (столбцы, вызовы в час) разнесены по двум полосам с общей шкалой
 * часов. Цвета — токены дизайн-системы: статус (норма / риск / нарушение)
 * только для статуса, акцент — для нагрузки.
 */
import React, { useState } from 'react';
import { etaStats, hourlySlices, slaSummary } from './monitorMetrics';
import type { OtoTask } from '../types';

const W = 900;
const PAD_L = 34;
const PAD_R = 8;
const SLA_TOP = 20;
const SLA_H = 92;
const BARS_TOP = SLA_TOP + SLA_H + 16;
const BARS_H = 38;
const LABEL_Y = BARS_TOP + BARS_H + 14;
const H = LABEL_Y + 4;
const TARGET = 95;

const hh = (hour: number) => `${String(((hour % 24) + 24) % 24).padStart(2, '0')}:00`;

const LegendDot: React.FC<{ color: string; label: string }> = ({ color, label }) => (
  <span className="flex items-center gap-1.5">
    <span className="w-2 h-2 rounded-full" style={{ background: color }} />
    {label}
  </span>
);

/** Динамика соблюдения норматива по часам смены и нагрузка под ней. */
export const SlaChart: React.FC<{ tasks: OtoTask[]; simClockSec: number; shiftStartHour: number }> = ({ tasks, simClockSec, shiftStartHour }) => {
  const [hover, setHover] = useState<number | null>(null);
  const slices = hourlySlices(tasks, simClockSec);
  const total = slaSummary(tasks, simClockSec);
  const n = slices.length;
  const innerW = W - PAD_L - PAD_R;
  const step = innerW / n;
  const cx = (i: number) => PAD_L + step * (i + 0.5);
  const ySla = (v: number) => SLA_TOP + SLA_H - (v / 100) * SLA_H;
  const maxCount = Math.max(4, ...slices.map(s => s.count));
  const barW = Math.min(18, step - 10);
  const barH = (c: number) => (c === 0 ? 0 : Math.max(3, (c / maxCount) * BARS_H));

  // Линия разрывается на часах без оценённых вызовов, а не тянется к «100%»
  const segments: string[] = [];
  let run: string[] = [];
  slices.forEach((s, i) => {
    if (s.pct == null) { if (run.length) segments.push(run.join(' ')); run = []; return; }
    run.push(`${cx(i)},${ySla(s.pct)}`);
  });
  if (run.length) segments.push(run.join(' '));

  const hovered = hover != null ? slices[hover] : null;
  const lastJudged = [...slices].reverse().find(s => s.pct != null);
  const labelEvery = n > 8 ? 2 : 1;

  return (
    <div>
      <div className="flex items-center justify-between gap-3 mb-2 text-[11.5px] whitespace-nowrap" style={{ color: 'var(--text-3)' }}>
        <div className="flex items-center gap-3">
          <LegendDot color="var(--ok)" label="норматив, %" />
          <LegendDot color="var(--accent)" label="вызовов/ч" />
        </div>
        <span>
          всего{' '}
          <b className="num text-[13px]" style={{ color: total.pct == null ? 'var(--text-3)' : total.pct < TARGET ? 'var(--danger)' : 'var(--ok)' }}>
            {total.pct == null ? '—' : `${total.pct}%`}
          </b>
        </span>
      </div>

      <div className="relative" onMouseLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full block max-h-[215px]" role="img" aria-label="Соблюдение норматива по часам смены и число вызовов в час">
          {/* Шкала процентов: сетка тонкая и тихая */}
          {[0, 50, 100].map(v => (
            <g key={v}>
              <line x1={PAD_L} x2={W - PAD_R} y1={ySla(v)} y2={ySla(v)} stroke="var(--border)" strokeWidth={1} opacity={v === 0 ? 1 : 0.7} />
              <text x={PAD_L - 6} y={ySla(v) + 3} textAnchor="end" fontSize="10" fill="var(--text-3)" className="num">{v}</text>
            </g>
          ))}
          <line x1={PAD_L} x2={W - PAD_R} y1={ySla(TARGET)} y2={ySla(TARGET)} stroke="var(--ok)" strokeWidth={1} strokeDasharray="3 4" opacity={0.55} />
          <text x={W - PAD_R} y={ySla(TARGET) - 4} textAnchor="end" fontSize="10" fill="var(--text-3)">цель {TARGET}%</text>

          {hover != null && <line x1={cx(hover)} x2={cx(hover)} y1={SLA_TOP} y2={BARS_TOP + BARS_H} stroke="var(--border-strong)" strokeWidth={1} />}

          {segments.map((pts, i) => (
            <polyline key={i} points={pts} fill="none" stroke="var(--ok)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          ))}
          {slices.map((s, i) => s.pct == null ? null : (
            <circle key={i} cx={cx(i)} cy={ySla(s.pct)} r={hover === i ? 5 : 4} fill={s.pct < TARGET ? 'var(--danger)' : 'var(--ok)'} stroke="var(--surface)" strokeWidth={2} />
          ))}
          {lastJudged && lastJudged.pct != null && hover == null && (
            <text x={cx(lastJudged.index)} y={ySla(lastJudged.pct) - 9} textAnchor="middle" fontSize="11" fontWeight={600} fill="var(--text)" className="num">{lastJudged.pct}%</text>
          )}
          {total.judged === 0 && (
            <text x={PAD_L + innerW / 2} y={SLA_TOP + SLA_H / 2 + 4} textAnchor="middle" fontSize="12" fill="var(--text-3)">Пока нет вызовов, по которым можно судить о нормативе</text>
          )}

          {/* Нагрузка: своя полоса и своя базовая линия */}
          <line x1={PAD_L} x2={W - PAD_R} y1={BARS_TOP + BARS_H} y2={BARS_TOP + BARS_H} stroke="var(--border)" strokeWidth={1} />
          {slices.map((s, i) => {
            const bh = barH(s.count);
            const x = cx(i) - barW / 2;
            const y = BARS_TOP + BARS_H - bh;
            const r = Math.min(4, bh);
            return s.count === 0 ? null : (
              <path
                key={i}
                d={`M${x},${y + bh} V${y + r} Q${x},${y} ${x + r},${y} H${x + barW - r} Q${x + barW},${y} ${x + barW},${y + r} V${y + bh} Z`}
                fill="var(--accent)"
                opacity={hover == null || hover === i ? 0.85 : 0.35}
              />
            );
          })}
          {hover != null && slices[hover].count > 0 && (
            <text x={cx(hover)} y={BARS_TOP + BARS_H - barH(slices[hover].count) - 4} textAnchor="middle" fontSize="11" fontWeight={600} fill="var(--text)" className="num">{slices[hover].count}</text>
          )}

          {slices.map((s, i) => (i % labelEvery === 0 ? (
            <text key={i} x={cx(i)} y={LABEL_Y} textAnchor="middle" fontSize="10" fill={hover === i ? 'var(--text)' : 'var(--text-3)'} className="num">{hh(shiftStartHour + i)}</text>
          ) : null))}

          {/* Зоны наведения шире самих меток */}
          {slices.map((s, i) => (
            <rect key={i} x={PAD_L + step * i} y={SLA_TOP} width={step} height={BARS_TOP + BARS_H - SLA_TOP} fill="transparent" onMouseEnter={() => setHover(i)} onMouseMove={() => setHover(i)} />
          ))}
        </svg>

        {hovered && hover != null && (
          <div
            className="ui-panel absolute pointer-events-none px-2.5 py-2 text-[12px] whitespace-nowrap z-10"
            style={{ left: `${(cx(hover) / W) * 100}%`, top: 0, transform: `translate(${hover > n / 2 ? 'calc(-100% - 10px)' : '10px'}, 0)` }}
          >
            <div className="num font-semibold mb-0.5">{hh(shiftStartHour + hover)}–{hh(shiftStartHour + hover + 1)}</div>
            <div style={{ color: 'var(--text-2)' }}>Вызовов: <b className="num">{hovered.count}</b></div>
            <div style={{ color: 'var(--text-2)' }}>
              {hovered.pct == null
                ? 'Норматив: оценивать пока нечего'
                : <>В норматив: <b className="num">{hovered.ok} из {hovered.judged}</b> · <b className="num">{hovered.pct}%</b></>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

const ETA_COLOR: Record<string, string> = { express: 'var(--ok)', normal: 'var(--accent)', limit: 'var(--warn)', late: 'var(--danger)' };

const ETA_SHORT: Record<string, string> = { express: 'до 5 мин', normal: '5–10', limit: '10–15', late: 'больше 15' };

/** Распределение планового времени прибытия: одна составная полоса и четыре числа под ней */
export const EtaBars: React.FC<{ tasks: OtoTask[] }> = ({ tasks }) => {
  const { buckets, total, avgMin } = etaStats(tasks);
  return (
    <div>
      <div className="flex items-baseline justify-between mb-2">
        <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>{total ? `${total} ${total === 1 ? 'назначение' : 'назначений'}` : 'Назначений пока нет'}</span>
        <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>среднее <b className="num text-[13px]" style={{ color: 'var(--text)' }}>{avgMin == null ? '—' : `${(Math.round(avgMin * 10) / 10).toString().replace('.', ',')} мин`}</b></span>
      </div>
      <div className="flex gap-[2px] h-2 rounded-full overflow-hidden" style={{ background: 'var(--surface-3)' }} role="img" aria-label="Время прибытия по назначениям">
        {buckets.filter(b => b.count > 0).map(b => (
          <div key={b.id} style={{ flex: b.count, background: ETA_COLOR[b.id] }} title={`${b.label}: ${b.count}`} />
        ))}
      </div>
      <div className="grid grid-cols-4 gap-2 mt-2.5">
        {buckets.map(b => (
          <div key={b.id} className="min-w-0" title={b.label}>
            <div className="num text-[15px] font-semibold leading-none" style={{ color: b.id === 'late' && b.count > 0 ? 'var(--danger)' : 'var(--text)' }}>{b.count}</div>
            <div className="flex items-center gap-1.5 text-[11px] mt-1" style={{ color: 'var(--text-3)' }}>
              <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: ETA_COLOR[b.id] }} />
              <span className="truncate">{ETA_SHORT[b.id]}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
