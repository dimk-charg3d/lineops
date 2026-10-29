/**
 * Вход на сервер LineOps: учётная запись диспетчера или начальника смены.
 * После входа роль задаёт сервер, а не переключатель в шапке.
 */
import React, { useState } from 'react';
import { X, Settings } from 'lucide-react';
import { NetSettings } from './NetSettings';
import { LoginResult } from '../services/serverLink';
import { Logo } from './Logo';

interface Props {
  /** room — присоединиться к идущей смене по коду, без него вход начинает свою */
  onLogin: (login: string, password: string, room?: string) => Promise<LoginResult>;
  onClose: () => void;
}

const REASON_TEXT: Record<string, string> = {
  invalid: 'Неверный логин или пароль',
  too_many: 'Слишком много попыток, подождите минуту',
  offline: 'Сервер не отвечает',
  room_closed: 'Смены с таким кодом нет или она уже закрыта'
};

export const ServerLoginModal: React.FC<Props> = ({ onLogin, onClose }) => {
  const [login, setLogin] = useState('dispatcher');
  const [password, setPassword] = useState('');
  const [room, setRoom] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [netOpen, setNetOpen] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await onLogin(login.trim(), password, room.length === 4 ? room : undefined);
    setBusy(false);
    if (res.ok) onClose();
    else setError(REASON_TEXT[res.reason] || 'Не удалось войти');
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,.5)' }} role="dialog" aria-modal="true" aria-label="Вход на сервер">
      <form onSubmit={submit} className="ui-card w-full max-w-sm p-5" style={{ background: 'var(--surface)', color: 'var(--text)' }}>
        <div className="flex items-center justify-between mb-3">
          <span style={{ color: 'var(--text)' }}><Logo height={26} caption="вход на сервер" /></span>
          <button type="button" className="ui-btn" onClick={onClose} aria-label="Закрыть"><X size={16} /></button>
        </div>
        <p className="text-[12.5px] mb-3" style={{ color: 'var(--text-3)' }}>
          После входа роль определяет сервер, вызовы уходят на телефоны инженеров, а решения пишутся в журнал смены.
        </p>
        <label className="block mb-2">
          <span className="ui-label">Логин</span>
          <select className="ui-input mt-1" value={login} onChange={e => setLogin(e.target.value)}>
            <option value="dispatcher">dispatcher — диспетчер</option>
            <option value="chief">chief — начальник смены</option>
          </select>
        </label>
        <label className="block mb-3">
          <span className="ui-label">Пароль</span>
          <input className="ui-input mt-1" type="password" autoFocus value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" />
        </label>
        <label className="block mb-3">
          <span className="ui-label">Код смены (необязательно)</span>
          <input className="ui-input num uppercase mt-1" maxLength={4} placeholder="K7Q2" value={room} onChange={e => setRoom(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
          <span className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>Если смена уже идёт у коллеги, введите её код: вызовы и назначения общие. Без кода начнётся своя смена.</span>
        </label>
        {error && <div className="text-[12.5px] mb-3" style={{ color: 'var(--danger, #e5484d)' }} role="alert">{error}</div>}
        <button type="submit" className="ui-btn ui-btn-primary w-full" disabled={busy || !password}>{busy ? 'Вход…' : 'Войти'}</button>
        <button type="button" className="ui-btn ui-btn-sm w-full mt-2" onClick={() => setNetOpen(true)}><Settings size={14} /> Серверы и связь</button>
      </form>
      {netOpen && <NetSettings onClose={() => setNetOpen(false)} />}
    </div>
  );
};
