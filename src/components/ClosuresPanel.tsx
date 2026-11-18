/** Ограничения на карте: список действующих по группам и окно с причиной и сроком. Ограничение записывает диспетчер: это факт с перрона, а не отмена решения системы */
import React, { useEffect, useRef, useState } from 'react';
import { Ban, Car, Footprints, Plane, TriangleAlert, X } from 'lucide-react';
import type { Closure, ClosureFor } from '../types';
import { closureLeft, ClosureTarget, type ClosureImpactAssessment } from '../services/closureTarget';

export const CLOSURE_REASONS = ['Ремонт покрытия', 'Снегоочистка', 'Разлив топлива', 'Посторонний предмет (FOD)', 'NOTAM', 'Буксировка борта'];
/** Причины остановки поезда МТК */
export const MTK_REASONS = ['Технический сбой поезда', 'Плановое обслуживание', 'Отключение питания', 'Эвакуация тоннеля'];
const DURATIONS: { label: string; min?: number }[] = [
  { label: '30 мин', min: 30 }, { label: '1 ч', min: 60 }, { label: '2 ч', min: 120 }, { label: '4 ч', min: 240 }, { label: 'До отмены' }
];

/** Группы списка ограничений: кого касается */
const GROUPS: { key: string; title: string; icon: React.ReactNode; match: (c: Closure) => boolean }[] = [
  { key: 'veh', title: 'Транспорт', icon: <Car className="w-3.5 h-3.5" />, match: c => c.kind === 'ROAD' && c.for === 'VEHICLE' },
  { key: 'walk', title: 'Пешие', icon: <Footprints className="w-3.5 h-3.5" />, match: c => c.kind === 'ROAD' && c.for === 'WALK' },
  { key: 'all', title: 'Транспорт и пешие', icon: <Ban className="w-3.5 h-3.5" />, match: c => c.kind === 'ROAD' && (c.for ?? 'ALL') === 'ALL' },
  { key: 'stand', title: 'Стоянки', icon: <Plane className="w-3.5 h-3.5" />, match: c => c.kind === 'STAND' }
];

/**
 * Ограничения на живой карте: кнопка «!» слева сверху над картой, по нажатию — что
 * закрыто и для кого. Новое ограничение ставится правой кнопкой мыши по участку или стоянке
 * (MapContextMenu), здесь — список и «открыть сейчас».
 */
export const ClosuresPanel: React.FC<{
  closures: Closure[];
  simClockSec: number;
  onClear: (id: string) => void;
}> = ({ closures, simClockSec, onClear }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const n = closures.length;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown, true);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown, true); };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        className={`ui-btn relative ${open ? 'ui-btn-active' : ''}`}
        style={{ boxShadow: 'var(--shadow)', color: n > 0 ? 'var(--danger)' : undefined }}
        title={n > 0 ? `Ограничения: ${n}` : 'Ограничений нет'}
        aria-label={n > 0 ? `Ограничения: ${n}` : 'Ограничения'}
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
      >
        <TriangleAlert className="w-4 h-4" />
        {n > 0 && <span className="num text-[12px] font-semibold">{n}</span>}
      </button>
      {open && (
        <div className="ui-panel absolute top-full left-0 mt-2 w-[300px] p-2 space-y-2" style={{ boxShadow: 'var(--shadow)' }}>
          <div>
            <div className="ui-label">Ограничения{n > 0 ? ` · ${n}` : ''}</div>
            <div className="text-[11px]" style={{ color: 'var(--text-3)' }}>{n > 0 ? 'Новое — правой кнопкой по участку или стоянке' : 'Сейчас всё открыто. Закрыть участок, стоянку или поезд МТК — правой кнопкой по карте'}</div>
          </div>
          {GROUPS.map(g => {
            const list = closures.filter(g.match);
            if (list.length === 0) return null;
            return (
              <div key={g.key} className="space-y-1">
                <div className="flex items-center gap-1.5 text-[11.5px] font-semibold" style={{ color: 'var(--text-2)' }}>{g.icon}{g.title}</div>
                {list.map(c => (
                  <div key={c.id} className="flex items-start gap-2 text-[12px] leading-snug pl-5">
                    <div className="flex-1 min-w-0">
                      <div className="font-medium truncate" title={c.label}>{c.label}</div>
                      <div className="truncate" style={{ color: 'var(--text-3)' }} title={c.reason}>{c.reason} · {closureLeft(c, simClockSec)}</div>
                    </div>
                    <button className="ui-btn ui-btn-sm shrink-0" title="Открыть сейчас" aria-label={`Открыть: ${c.label}`} onClick={() => onClear(c.id)}><X className="w-3.5 h-3.5" /></button>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export const ClosureDialog: React.FC<{
  target: ClosureTarget;
  /** Для кого ограничение участка: всех, только транспорт, только пешие */
  who?: ClosureFor;
  /** Бригады, которые сейчас едут через участок или к стоянке */
  crews: number;
  /** Открытые вызовы на закрываемой стоянке */
  calls: number;
  /** Анализ связности и изоляции перед подтверждением */
  impact?: ClosureImpactAssessment;
  onConfirm: (reason: string, durationMin?: number) => void;
  onCancel: () => void;
}> = ({ target, who = 'ALL', crews, calls, impact, onConfirm, onCancel }) => {
  const reasons = target.label === 'Поезд МТК' ? MTK_REASONS : CLOSURE_REASONS;
  const [reason, setReason] = useState(reasons[0]);
  const [own, setOwn] = useState('');
  const [duration, setDuration] = useState<number | undefined>(60);
  const [acknowledged, setAcknowledged] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  const finalReason = own.trim() || reason;
  const whom = who === 'VEHICLE' ? 'машины' : who === 'WALK' ? 'пешие' : 'бригады';
  const effect = target.kind === 'STAND'
    ? (calls > 0 ? `Открытых вызовов на стоянке: ${calls}. Бригады в пути вернутся, вызовы подождут открытия.` : 'Новые вызовы на стоянку создать будет нельзя.')
    : target.label === 'Поезд МТК'
      ? 'Север и юг будут разрезаны: вызовы на ту сторону уйдут своим бригадам, детали — только со своего склада.'
      : (crews > 0 ? `Через участок сейчас идут ${whom}: ${crews}. Их маршруты пересчитаются сразу, остальных не тронет.` : `Сейчас через участок никто не идёт. Новые маршруты (${whom}) пойдут в объезд.`);
  const title = target.kind === 'STAND' ? `Закрыть: ${target.label}` : target.label === 'Поезд МТК' ? 'Остановить поезд МТК' : `Закрыть ${who === 'VEHICLE' ? 'для транспорта' : who === 'WALK' ? 'для пеших' : 'для всех'}: ${target.label}`;

  const isCritical = impact?.severity === 'CRITICAL';
  const isWarn = impact?.severity === 'WARN';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60"
      role="dialog"
      aria-modal="true"
      aria-label="Временное закрытие"
      onClick={e => { if (e.target === e.currentTarget) onCancel(); }}
    >
      <div className="ui-panel w-full max-w-md p-5 space-y-4">
        <div>
          <h3 className="text-[16px] font-bold">{title}</h3>
          <p className="text-[13px] mt-1" style={{ color: 'var(--text-2)' }}>{effect}</p>
        </div>

        {/* Предупреждение о связности перрона и изолированных стоянках / бортах */}
        {impact && (isCritical || isWarn) && (
          <div
            className="p-3 rounded-lg border space-y-2 text-[12.5px]"
            style={{
              background: isCritical ? 'var(--danger-soft)' : 'var(--warn-soft)',
              borderColor: isCritical ? 'var(--danger)' : 'var(--warn)'
            }}
          >
            <div className="flex items-center gap-2 font-bold" style={{ color: isCritical ? 'var(--danger)' : 'var(--warn)' }}>
              <TriangleAlert className="w-4 h-4 shrink-0" />
              <span>{isCritical ? 'Критическое предупреждение связности перрона' : 'Предупреждение о влиянии на маршруты'}</span>
            </div>
            <div className="leading-snug" style={{ color: 'var(--text)' }}>
              {impact.summary}
            </div>

            {impact.isolatedStands.length > 0 && (
              <div className="pt-1 border-t text-[11.5px] space-y-1" style={{ borderColor: 'var(--border)' }}>
                <div className="font-semibold" style={{ color: 'var(--text-2)' }}>
                  Отрезанные стоянки ({impact.isolatedStands.length}):
                </div>
                <div className="flex flex-wrap gap-1">
                  {impact.isolatedStands.map(s => (
                    <span
                      key={s.id}
                      className={`ui-tag num ${s.activeTask ? (s.activeTask.priority === 'AOG' ? 'ui-tag-danger' : 'ui-tag-warn') : ''}`}
                      title={s.activeTask ? `Вызов: ${s.activeTask.id} (${s.activeTask.priority})` : undefined}
                    >
                      {s.label}
                      {s.activeTask && ` · ${s.activeTask.priority}`}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {isCritical && (
              <label className="flex items-center gap-2 pt-1 cursor-pointer font-medium text-[12px]">
                <input
                  type="checkbox"
                  checked={acknowledged}
                  onChange={e => setAcknowledged(e.target.checked)}
                />
                <span>Подтверждаю риск изоляции бортов</span>
              </label>
            )}
          </div>
        )}

        <div className="space-y-1.5">
          <div className="ui-label">Причина</div>
          <div className="flex flex-wrap gap-1.5">
            {reasons.map(r => (
              <button key={r} className={`ui-btn ui-btn-sm ${!own.trim() && reason === r ? 'ui-btn-active' : ''}`} onClick={() => { setReason(r); setOwn(''); }}>{r}</button>
            ))}
          </div>
          <input className="ui-input w-full" placeholder="Или своя причина" maxLength={200} value={own} onChange={e => setOwn(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <div className="ui-label">На сколько</div>
          <div className="flex flex-wrap gap-1.5">
            {DURATIONS.map(d => (
              <button key={d.label} className={`ui-btn ui-btn-sm ${duration === d.min ? 'ui-btn-active' : ''}`} onClick={() => setDuration(d.min)}>{d.label}</button>
            ))}
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <button className="ui-btn" onClick={onCancel}>Отмена</button>
          <button
            className="ui-btn ui-btn-danger"
            disabled={isCritical && !acknowledged}
            onClick={() => onConfirm(finalReason, duration)}
          >
            {isCritical ? 'Всё равно закрыть' : 'Закрыть'}
          </button>
        </div>
      </div>
    </div>
  );
};
