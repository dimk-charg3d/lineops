/**
 * Вход на сервер LineOps: мастер «учётная запись → роль → данные смены».
 * Начальник смены создаёт смену (код и PIN), диспетчер подключается по коду и PIN.
 */
import React, { useEffect, useState } from 'react';
import { X, Settings } from 'lucide-react';
import { NetSettings } from './NetSettings';
import type { AccountCheck, EnterResult, Session, ShiftChoice } from '../services/serverLink';
import { Logo } from './Logo';
import { ShiftEntry } from './ShiftEntry';

interface Props {
  check: (login: string, password: string) => Promise<AccountCheck>;
  enter: (kind: 'login' | 'register', login: string, password: string, choice: ShiftChoice, opts?: { defer?: boolean }) => Promise<EnterResult>;
  adopt: (session: Session) => void;
  /** Сервер принимает регистрацию */
  registration: boolean;
  onClose: () => void;
}

export const ServerLoginModal: React.FC<Props> = ({ check, enter, adopt, registration, onClose }) => {
  const [netOpen, setNetOpen] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,.5)' }}
      role="dialog"
      aria-modal="true"
      aria-label="Вход на сервер"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="ui-card w-full max-w-sm p-5" style={{ background: 'var(--surface)', color: 'var(--text)' }}>
        <div className="flex items-center justify-between mb-3">
          <span style={{ color: 'var(--text)' }}><Logo height={26} caption="вход на сервер" /></span>
          <button type="button" className="ui-btn" onClick={onClose} aria-label="Закрыть"><X size={16} /></button>
        </div>
        <ShiftEntry check={check} enter={enter} adopt={adopt} registration={registration} onDone={onClose} />
        <button type="button" className="ui-btn ui-btn-sm w-full mt-3" onClick={() => setNetOpen(true)}><Settings size={14} /> Серверы и связь</button>
      </div>
      {netOpen && <NetSettings onClose={() => setNetOpen(false)} />}
    </div>
  );
};
