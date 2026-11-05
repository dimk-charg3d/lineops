/** Временные закрытия на карте: кнопка выбора, список действующих, окно с причиной и сроком. Закрытие записывает диспетчер: это факт с перрона, а не отмена решения системы */
import React, { useEffect, useState } from 'react';
import { Ban, X } from 'lucide-react';
import type { Closure } from '../types';
import { closureLeft, ClosureTarget } from '../services/closureTarget';

export const CLOSURE_REASONS = ['Ремонт покрытия', 'Снегоочистка', 'Разлив топлива', 'Посторонний предмет (FOD)', 'NOTAM', 'Буксировка борта'];
const DURATIONS: { label: string; min?: number }[] = [
  { label: '30 мин', min: 30 }, { label: '1 ч', min: 60 }, { label: '2 ч', min: 120 }, { label: '4 ч', min: 240 }, { label: 'До отмены' }
];

export const ClosuresPanel: React.FC<{
  closures: Closure[];
  simClockSec: number;
  picking: boolean;
  onStartPick: () => void;
  onClear: (id: string) => void;
}> = ({ closures, simClockSec, picking, onStartPick, onClear }) => {
  if (picking) return null;
  return (
    <div className="absolute top-14 left-3 z-10 flex flex-col items-start gap-2 max-w-[320px]" onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
      <button className="ui-btn ui-btn-sm" style={{ boxShadow: 'var(--shadow)' }} title="Временно закрыть стоянку или участок дороги" onClick={onStartPick}>
        <Ban className="w-3.5 h-3.5" />Закрыть участок
      </button>
      {closures.length > 0 && (
        <div className="ui-panel w-full p-2 space-y-1.5">
          <div className="ui-label">Закрыто · {closures.length}</div>
          {closures.map(c => (
            <div key={c.id} className="flex items-start gap-2 text-[12px] leading-snug">
              <div className="flex-1 min-w-0">
                <div className="font-medium truncate" title={c.label}>{c.label}</div>
                <div className="truncate" style={{ color: 'var(--text-3)' }} title={c.reason}>{c.reason} · {closureLeft(c, simClockSec)}</div>
              </div>
              <button className="ui-btn ui-btn-sm shrink-0" title="Открыть сейчас" aria-label={`Открыть: ${c.label}`} onClick={() => onClear(c.id)}><X className="w-3.5 h-3.5" /></button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const ClosureDialog: React.FC<{
  target: ClosureTarget;
  /** Бригады, которые сейчас едут через участок или к стоянке */
  crews: number;
  /** Открытые вызовы на закрываемой стоянке */
  calls: number;
  onConfirm: (reason: string, durationMin?: number) => void;
  onCancel: () => void;
}> = ({ target, crews, calls, onConfirm, onCancel }) => {
  const [reason, setReason] = useState(CLOSURE_REASONS[0]);
  const [own, setOwn] = useState('');
  const [duration, setDuration] = useState<number | undefined>(60);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  const finalReason = own.trim() || reason;
  const effect = target.kind === 'STAND'
    ? (calls > 0 ? `Открытых вызовов на стоянке: ${calls}. Бригады в пути вернутся, вызовы подождут открытия.` : 'Новые вызовы на стоянку создать будет нельзя.')
    : (crews > 0 ? `Через участок сейчас едут бригад: ${crews}. Их маршруты пересчитаются сразу.` : 'Сейчас через участок никто не едет. Новые маршруты пойдут в объезд.');
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60" role="dialog" aria-modal="true" aria-label="Временное закрытие">
      <div className="ui-panel w-full max-w-md p-5 space-y-4">
        <div>
          <h3 className="text-[16px] font-bold">Закрыть: {target.label}</h3>
          <p className="text-[13px] mt-1" style={{ color: 'var(--text-2)' }}>{effect}</p>
        </div>
        <div className="space-y-1.5">
          <div className="ui-label">Причина</div>
          <div className="flex flex-wrap gap-1.5">
            {CLOSURE_REASONS.map(r => (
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
          <button className="ui-btn ui-btn-danger" onClick={() => onConfirm(finalReason, duration)}>Закрыть</button>
        </div>
      </div>
    </div>
  );
};
