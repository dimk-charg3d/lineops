import React, { useEffect } from 'react';
import { X, Plus, ArrowRight } from 'lucide-react';
import { Logo } from './Logo';

interface Props {
  isOpen: boolean;
  shifts: Array<{ code: string; lead?: boolean }>;
  busy: boolean;
  onSelectShift: (code: string) => void | Promise<void>;
  onCreateNewShift: () => void | Promise<void>;
  onClose: () => void;
}

export const ShiftPickerModal: React.FC<Props> = ({
  isOpen,
  shifts,
  busy,
  onSelectShift,
  onCreateNewShift,
  onClose
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, busy, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,.5)' }}
      role="dialog"
      aria-modal="true"
      aria-label="Выбор смены"
      onClick={e => { if (e.target === e.currentTarget && !busy) onClose(); }}
    >
      <div className="ui-card w-full max-w-sm p-5 space-y-4" style={{ background: 'var(--surface)', color: 'var(--text)' }}>
        <div className="flex items-center justify-between">
          <Logo height={26} caption="выбор смены" />
          <button type="button" className="ui-btn" onClick={onClose} disabled={busy} aria-label="Закрыть">
            <X size={16} />
          </button>
        </div>

        <div className="space-y-1.5">
          <div className="ui-label">Открытые смены на сервере</div>
          <div className="space-y-1.5 max-h-[260px] overflow-y-auto pr-0.5">
            {shifts.map(s => (
              <button
                key={s.code}
                type="button"
                className="ui-btn w-full justify-between py-2 text-left"
                disabled={busy}
                onClick={() => onSelectShift(s.code)}
              >
                <div className="flex items-baseline gap-2">
                  <span className="text-[13px] font-medium">Смена</span>
                  <span className="num font-bold text-[16px] tracking-wide" style={{ color: 'var(--accent)' }}>
                    {s.code}
                  </span>
                </div>
                <div className="flex items-center gap-1 text-[12px]" style={{ color: 'var(--text-3)' }}>
                  <span>Войти</span>
                  <ArrowRight size={13} />
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="pt-2 border-t" style={{ borderColor: 'var(--border)' }}>
          <button
            type="button"
            className="ui-btn ui-btn-primary w-full justify-center gap-2 py-2 text-[13px] font-semibold"
            disabled={busy}
            onClick={onCreateNewShift}
          >
            <Plus size={16} />
            <span>{busy ? 'Подготовка…' : 'Новая смена'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
