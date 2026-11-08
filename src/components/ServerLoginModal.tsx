/**
 * Вход на сервер LineOps: своя учётная запись, встроенные dispatcher / chief
 * или регистрация новой. После входа роль задаёт сервер, а не переключатель в шапке.
 * Зарегистрированный пользователь ведёт свои смены и видит свой архив; к чужой
 * идущей смене подключается по её коду.
 */
import React, { useState } from 'react';
import { X, Settings } from 'lucide-react';
import { NetSettings } from './NetSettings';
import { LoginResult } from '../services/serverLink';
import { Logo } from './Logo';

interface Props {
  /** room — присоединиться к идущей смене по коду, без него вход начинает свою */
  onLogin: (login: string, password: string, room?: string) => Promise<LoginResult>;
  /** Регистрация; нет — сервер её не принимает, вкладка скрыта */
  onRegister?: (login: string, password: string) => Promise<LoginResult>;
  onClose: () => void;
}

const REASON_TEXT: Record<string, string> = {
  invalid: 'Неверный логин или пароль',
  too_many: 'Слишком много попыток, подождите минуту',
  offline: 'Сервер не отвечает',
  room_closed: 'Смены с таким кодом нет или она уже закрыта',
  login_taken: 'Такой логин уже занят',
  bad_login: 'Логин: 3–32 знака — латинские буквы, цифры, точка, дефис, подчёркивание; начинается с буквы',
  weak_password: 'Пароль: не короче 8 знаков и не совпадает с логином',
  registration_closed: 'Регистрация на этом сервере выключена',
  no_free_rooms: 'Все места для смен заняты, попробуйте позже',
  too_many_rooms: 'Сейчас открыто слишком много смен с вашей сети: закройте лишние вкладки или подождите несколько минут'
};

/** Кто входил с этого устройства: последние логины, первым — самый свежий. Пароли не хранятся */
const RECENT_KEY = 'lineops.recentLogins';
const loadRecent = (): string[] => {
  try { return (JSON.parse(localStorage.getItem(RECENT_KEY) || '[]') as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 5); } catch { return []; }
};
const rememberLogin = (name: string) => {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([name, ...loadRecent().filter(x => x !== name)].slice(0, 5))); } catch { /* без хранилища */ }
};

export const ServerLoginModal: React.FC<Props> = ({ onLogin, onRegister, onClose }) => {
  const [recent] = useState(loadRecent);
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [login, setLogin] = useState(() => recent[0] ?? '');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [room, setRoom] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [netOpen, setNetOpen] = useState(false);
  const registering = mode === 'register' && !!onRegister;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (registering && password !== repeat) { setError('Пароли не совпадают'); return; }
    setBusy(true);
    setError(null);
    const res = registering
      ? await onRegister!(login.trim(), password)
      : await onLogin(login.trim(), password, room.length === 4 ? room : undefined);
    setBusy(false);
    if (res.ok) { rememberLogin(registering ? login.trim().toLowerCase() : login.trim()); onClose(); }
    else setError(REASON_TEXT[res.reason] || (registering ? 'Не удалось зарегистрироваться' : 'Не удалось войти'));
  };

  const switchMode = (m: 'login' | 'register') => { setMode(m); setError(null); setRepeat(''); };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,.5)' }} role="dialog" aria-modal="true" aria-label="Вход на сервер">
      <form onSubmit={submit} className="ui-card w-full max-w-sm p-5" style={{ background: 'var(--surface)', color: 'var(--text)' }}>
        <div className="flex items-center justify-between mb-3">
          <span style={{ color: 'var(--text)' }}><Logo height={26} caption={registering ? 'регистрация' : 'вход на сервер'} /></span>
          <button type="button" className="ui-btn" onClick={onClose} aria-label="Закрыть"><X size={16} /></button>
        </div>
        {onRegister && (
          <div className="ui-seg w-full mb-3" role="tablist">
            <button type="button" className="flex-1" data-active={!registering} onClick={() => switchMode('login')} role="tab" aria-selected={!registering}>Вход</button>
            <button type="button" className="flex-1" data-active={registering} onClick={() => switchMode('register')} role="tab" aria-selected={registering}>Регистрация</button>
          </div>
        )}
        <p className="text-[12.5px] mb-3" style={{ color: 'var(--text-3)' }}>
          {registering
            ? 'Своя учётная запись диспетчера: свои смены и свой архив. Коллеги подключаются к вашей смене по её коду.'
            : 'После входа роль определяет сервер, вызовы уходят на телефоны инженеров, а решения пишутся в журнал смены.'}
        </p>
        <label className="block mb-2">
          <span className="ui-label">Логин</span>
          <input
            className="ui-input mt-1"
            value={login}
            onChange={e => setLogin(registering ? e.target.value.toLowerCase().replace(/\s+/g, '') : e.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={registering ? 'ivanov' : 'ваш логин, dispatcher или chief'}
            list={registering ? undefined : 'lineops-builtin-logins'}
            autoFocus={!login}
          />
          {!registering && (
            <datalist id="lineops-builtin-logins">
              {recent.filter(r => r !== 'dispatcher' && r !== 'chief').map(r => <option key={r} value={r}>входили с этого устройства</option>)}
              <option value="dispatcher">диспетчер (общая учётная запись)</option>
              <option value="chief">начальник смены</option>
            </datalist>
          )}
          {!registering && recent.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mt-1.5" aria-label="Входили с этого устройства">
              {recent.map(r => (
                <button key={r} type="button" className={`ui-btn ui-btn-sm ${r === login ? 'ui-btn-active' : ''}`} onClick={() => { setLogin(r); setError(null); }}>{r}</button>
              ))}
            </div>
          )}
        </label>
        <label className="block mb-3">
          <span className="ui-label">Пароль</span>
          <input className="ui-input mt-1" type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete={registering ? 'new-password' : 'current-password'} autoFocus={!!login} />
        </label>
        {registering ? (
          <label className="block mb-3">
            <span className="ui-label">Пароль ещё раз</span>
            <input className="ui-input mt-1" type="password" value={repeat} onChange={e => setRepeat(e.target.value)} autoComplete="new-password" />
            <span className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>Не короче 8 знаков. Логин — латиница, цифры, точка, дефис.</span>
          </label>
        ) : (
          <label className="block mb-3">
            <span className="ui-label">Код смены (необязательно)</span>
            <input className="ui-input num uppercase mt-1" maxLength={4} placeholder="K7Q2" value={room} onChange={e => setRoom(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
            <span className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>Без кода — в идущую смену диспетчерской, если её нет — начнётся новая. Код нужен, чтобы подключиться к чужой смене.</span>
          </label>
        )}
        {error && <div className="text-[12.5px] mb-3" style={{ color: 'var(--danger, #e5484d)' }} role="alert">{error}</div>}
        <button type="submit" className="ui-btn ui-btn-primary w-full" disabled={busy || !login.trim() || !password || (registering && !repeat)}>
          {busy ? (registering ? 'Регистрация…' : 'Вход…') : (registering ? 'Зарегистрироваться и начать смену' : 'Войти')}
        </button>
        <button type="button" className="ui-btn ui-btn-sm w-full mt-2" onClick={() => setNetOpen(true)}><Settings size={14} /> Серверы и связь</button>
      </form>
      {netOpen && <NetSettings onClose={() => setNetOpen(false)} />}
    </div>
  );
};
