/**
 * Мастер входа на закрытый сервер: учётная запись → роль → данные смены → работа.
 * Начальник смены создаёт смену и получает её код и PIN; диспетчер подключается по коду и PIN.
 * В свои идущие смены человек возвращается одной кнопкой, без PIN.
 * Используется в окне входа диспетчерской и на экране входа кабинета начальника.
 */
import React, { useState } from 'react';
import { ArrowLeft, Check, LayoutDashboard, Monitor } from 'lucide-react';
import type { AccountCheck, EnterResult, Session, ShiftChoice } from '../services/serverLink';

type Role = 'DISPATCHER' | 'SHIFT_LEAD';
type Step = 'account' | 'role' | 'shift' | 'created';

interface Props {
  check: (login: string, password: string) => Promise<AccountCheck>;
  enter: (kind: 'login' | 'register', login: string, password: string, choice: ShiftChoice, opts?: { defer?: boolean }) => Promise<EnterResult>;
  /** Принять сессию: после экрана с кодом и PIN новой смены — иначе интерфейс сменится раньше, чем их увидят */
  adopt: (session: Session) => void;
  /** Сервер принимает регистрацию */
  registration: boolean;
  /** Роль, выбранная заранее (кабинет начальника) */
  defaultRole?: Role;
  onDone: () => void;
}

const REASON: Record<string, string> = {
  invalid: 'Неверный логин или пароль',
  too_many: 'Слишком много попыток, подождите минуту',
  offline: 'Сервер не отвечает',
  room_closed: 'Смены с таким кодом нет или она уже закрыта',
  login_taken: 'Такой логин уже занят',
  bad_login: 'Логин: 3–32 знака — латинские буквы, цифры, точка, дефис, подчёркивание; начинается с буквы',
  weak_password: 'Пароль: не короче 8 знаков и не совпадает с логином',
  registration_closed: 'Регистрация на этом сервере выключена',
  no_free_rooms: 'Все места для смен заняты, попробуйте позже',
  too_many_rooms: 'С вашей сети открыто слишком много смен: завершите лишние',
  bad_shift_pin: 'Неверный код или PIN смены',
  lead_only: 'Создать смену может только начальник смены',
  shift_required: 'Укажите код и PIN смены',
  bad_pin: 'PIN смены: от 4 до 8 цифр'
};
/** Ошибки, которые относятся к первому шагу: туда и возвращаем */
const ACCOUNT_REASONS = new Set(['invalid', 'login_taken', 'bad_login', 'weak_password', 'registration_closed']);

const RECENT_KEY = 'lineops.recentLogins';
const loadRecent = (): string[] => {
  try { return (JSON.parse(localStorage.getItem(RECENT_KEY) || '[]') as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 5); } catch { return []; }
};
const rememberLogin = (name: string) => {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([name, ...loadRecent().filter(x => x !== name)].slice(0, 5))); } catch { /* без хранилища */ }
};

export const ShiftEntry: React.FC<Props> = ({ check, enter, adopt, registration, defaultRole, onDone }) => {
  const [recent] = useState(loadRecent);
  const [step, setStep] = useState<Step>('account');
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [login, setLogin] = useState(() => {
    const first = recent[0];
    return first || 'lineops';
  });
  const [password, setPassword] = useState('lineops');
  const [repeat, setRepeat] = useState('');
  const [role, setRole] = useState<Role>(defaultRole ?? 'DISPATCHER');
  const [shifts, setShifts] = useState<{ code: string; lead: boolean }[]>([]);
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  const [created, setCreated] = useState<{ room: string; pin: string; session: Session } | null>(null);
  const [showJoinCode, setShowJoinCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const registering = mode === 'register' && registration;

  const quickLoginLineops = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await check('lineops', 'lineops');
      if (!res.ok) {
        setError(REASON[res.reason] ?? 'Сервер не отвечает');
        setBusy(false);
        return;
      }
      setLogin('lineops');
      setPassword('lineops');
      const targetRole: Role = defaultRole ?? (res.role === 'SHIFT_LEAD' ? 'SHIFT_LEAD' : 'DISPATCHER');
      if (res.shifts && res.shifts.length > 0) {
        const enterRes = await enter('login', 'lineops', 'lineops', { role: targetRole, room: res.shifts[0].code }, { defer: false });
        if (enterRes.ok) {
          adopt(enterRes.session);
          onDone();
          return;
        }
      }
      const enterRes = await enter('login', 'lineops', 'lineops', { role: 'SHIFT_LEAD', create: true }, { defer: true });
      setBusy(false);
      if (!enterRes.ok) {
        setError(REASON[enterRes.reason] ?? 'Не удалось войти');
        return;
      }
      if (enterRes.pin && enterRes.session.room) {
        setCreated({ room: enterRes.session.room, pin: enterRes.pin, session: enterRes.session });
        setStep('created');
        return;
      }
      adopt(enterRes.session);
      onDone();
    } catch {
      setError('Нет связи с сервером');
      setBusy(false);
    }
  };

  const next = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (registering) {
      if (password !== repeat) { setError('Пароли не совпадают'); return; }
      if (password.length < 8) { setError(REASON.weak_password); return; }
      setShifts([]);
      setStep('role');
      return;
    }
    setBusy(true);
    const res = await check(login.trim(), password);
    setBusy(false);
    if (!res.ok) { setError(REASON[res.reason]); return; }
    setShifts(res.shifts);
    if (!defaultRole) setRole(res.role === 'SHIFT_LEAD' ? 'SHIFT_LEAD' : 'DISPATCHER');
    setStep('role');
  };

  const finish = async (choice: ShiftChoice) => {
    setBusy(true);
    setError(null);
    const name = registering ? login.trim().toLowerCase() : login.trim();
    const res = await enter(registering ? 'register' : 'login', name, password, choice, { defer: true });
    setBusy(false);
    if (!res.ok) {
      setError(REASON[res.reason] ?? 'Не удалось войти');
      if (ACCOUNT_REASONS.has(res.reason)) setStep('account');
      return;
    }
    rememberLogin(name);
    if (res.pin && res.session.room) { setCreated({ room: res.session.room, pin: res.pin, session: res.session }); setStep('created'); return; }
    adopt(res.session);
    onDone();
  };

  const back = (to: Step) => { setError(null); setStep(to); };
  const steps: Step[] = ['account', 'role', 'shift'];
  const stepNo = Math.max(0, steps.indexOf(step === 'created' ? 'shift' : step));

  return (
    <div className="space-y-3">
      {step !== 'created' && (
        <div className="flex items-center gap-1.5" aria-label={`Шаг ${stepNo + 1} из 3`}>
          {['Учётная запись', 'Роль', 'Смена'].map((t, i) => (
            <div key={t} className="flex-1">
              <div className="h-1 rounded-full" style={{ background: i <= stepNo ? 'var(--accent)' : 'var(--border)' }} />
              <div className="text-[11px] mt-1" style={{ color: i === stepNo ? 'var(--text)' : 'var(--text-3)' }}>{t}</div>
            </div>
          ))}
        </div>
      )}

      {step === 'account' && (
        <form onSubmit={next} className="space-y-3">
          {!registering && (
            <button
              type="button"
              className="ui-btn ui-btn-primary w-full flex items-center justify-center gap-2 py-2 text-[13px] font-semibold"
              onClick={quickLoginLineops}
              disabled={busy}
            >
              <span>⚡ Автологин в смену lineops/lineops</span>
            </button>
          )}
          {registration && (
            <div className="ui-seg w-full" role="tablist">
              <button type="button" className="flex-1" data-active={!registering} onClick={() => { setMode('login'); setError(null); }} role="tab" aria-selected={!registering}>Вход</button>
              <button type="button" className="flex-1" data-active={registering} onClick={() => { setMode('register'); setError(null); }} role="tab" aria-selected={registering}>Регистрация</button>
            </div>
          )}
          <label className="block">
            <span className="ui-label">Логин</span>
            <input className="ui-input mt-1" value={login} autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus={!login}
              placeholder={registering ? 'lineops' : 'lineops'}
              onChange={e => setLogin(registering ? e.target.value.toLowerCase().replace(/\s+/g, '') : e.target.value)} />
            {!registering && recent.length > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-1.5">
                {recent.map(r => <button key={r} type="button" className={`ui-btn ui-btn-sm ${r === login ? 'ui-btn-active' : ''}`} onClick={() => setLogin(r)}>{r}</button>)}
              </div>
            )}
          </label>
          <label className="block">
            <span className="ui-label">Пароль</span>
            <input className="ui-input mt-1" type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete={registering ? 'new-password' : 'current-password'} autoFocus={!!login} />
          </label>
          {registering && (
            <label className="block">
              <span className="ui-label">Пароль ещё раз</span>
              <input className="ui-input mt-1" type="password" value={repeat} onChange={e => setRepeat(e.target.value)} autoComplete="new-password" />
            </label>
          )}
          {error && <div className="text-[12.5px]" style={{ color: 'var(--danger)' }} role="alert">{error}</div>}
          <button type="submit" className="ui-btn ui-btn-primary w-full" disabled={busy || !login.trim() || !password || (registering && !repeat)}>
            {busy ? 'Проверяю…' : 'Далее'}
          </button>
        </form>
      )}

      {step === 'role' && (
        <div className="space-y-2">
          {([
            ['SHIFT_LEAD', 'Начальник смены', 'Создаёт смену и получает её код и PIN', <LayoutDashboard key="l" className="w-5 h-5" />],
            ['DISPATCHER', 'Диспетчер', 'Подключается к смене по коду и PIN', <Monitor key="d" className="w-5 h-5" />]
          ] as const).map(([r, title, hint, icon]) => (
            <button key={r} type="button" className="ui-card w-full p-3 flex items-center gap-3 text-left"
              style={{ borderColor: role === r ? 'var(--accent)' : undefined }}
              onClick={() => { setRole(r); setError(null); setStep('shift'); }}>
              <span style={{ color: role === r ? 'var(--accent)' : 'var(--text-3)' }}>{icon}</span>
              <span className="flex-1">
                <span className="block text-[14px] font-semibold">{title}</span>
                <span className="block text-[12px]" style={{ color: 'var(--text-3)' }}>{hint}</span>
              </span>
              {role === r && <Check className="w-4 h-4" style={{ color: 'var(--accent)' }} />}
            </button>
          ))}
          <button type="button" className="ui-btn ui-btn-sm" onClick={() => back('account')}><ArrowLeft size={14} /> Назад</button>
        </div>
      )}

      {step === 'shift' && (
        <form className="space-y-3" onSubmit={e => {
          e.preventDefault();
          if (showJoinCode && code.trim()) {
            void finish({ role, room: code.trim(), pin });
          } else {
            void finish({ role: 'SHIFT_LEAD', create: true });
          }
        }}>
          {shifts.length > 0 && (
            <div className="space-y-1.5">
              <div className="ui-label">Ваши идущие смены</div>
              {shifts.map(s => (
                <button key={s.code} type="button" className="ui-btn w-full justify-between" disabled={busy} onClick={() => void finish({ role, room: s.code })}>
                  <span>Вернуться в смену <span className="num font-semibold">{s.code}</span></span>
                  <span className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>{s.lead ? 'создана вами' : 'без PIN'}</span>
                </button>
              ))}
            </div>
          )}

          {!showJoinCode ? (
            <>
              {error && <div className="text-[12.5px]" style={{ color: 'var(--danger)' }} role="alert">{error}</div>}
              <button type="submit" className="ui-btn ui-btn-primary w-full" disabled={busy}>
                {busy ? 'Создаю…' : (registering ? 'Зарегистрироваться и создать смену' : 'Создать новую смену')}
              </button>
              <div className="text-center pt-1">
                <button
                  type="button"
                  className="text-[12px] text-[color:var(--text-3)] hover:text-[color:var(--text)] transition-colors underline underline-offset-4 decoration-dotted"
                  onClick={() => { setError(null); setShowJoinCode(true); }}
                >
                  Уже есть код смены? Подключиться
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="ui-label">Код смены</span>
                  <input
                    className="ui-input num uppercase mt-1"
                    maxLength={8}
                    placeholder="XXXX"
                    value={code}
                    autoFocus
                    onChange={e => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9А-ЯЁ]/g, ''))}
                  />
                </label>
                <label className="block">
                  <span className="ui-label">PIN смены</span>
                  <input
                    className="ui-input num mt-1"
                    inputMode="numeric"
                    type="password"
                    maxLength={8}
                    placeholder="4–8 цифр"
                    value={pin}
                    autoComplete="off"
                    onChange={e => setPin(e.target.value.replace(/\D/g, ''))}
                  />
                </label>
              </div>
              {error && <div className="text-[12.5px]" style={{ color: 'var(--danger)' }} role="alert">{error}</div>}
              <button
                type="submit"
                className="ui-btn ui-btn-primary w-full"
                disabled={busy || code.trim().length < 4 || pin.length < 4}
              >
                {busy ? 'Вхожу…' : (registering ? 'Зарегистрироваться и подключиться' : 'Подключиться к смене')}
              </button>
              <div className="text-center pt-1">
                <button
                  type="button"
                  className="text-[12px] text-[color:var(--text-3)] hover:text-[color:var(--text)] transition-colors underline underline-offset-4 decoration-dotted"
                  onClick={() => { setError(null); setShowJoinCode(false); setCode(''); setPin(''); }}
                >
                  Создать новую смену вместо ввода кода
                </button>
              </div>
            </>
          )}

          <button type="button" className="ui-btn ui-btn-sm" onClick={() => back('role')}><ArrowLeft size={14} /> Назад</button>
        </form>
      )}

      {step === 'created' && created && (
        <div className="space-y-3 text-center">
          <div className="ui-label">Смена создана</div>
          <div className="grid grid-cols-2 gap-2">
            <div className="ui-card p-3"><div className="ui-label">Код</div><div className="num text-[26px] font-bold tracking-widest">{created.room}</div></div>
            <div className="ui-card p-3"><div className="ui-label">PIN</div><div className="num text-[26px] font-bold tracking-widest">{created.pin}</div></div>
          </div>
          <div className="text-[12.5px]" style={{ color: 'var(--text-2)' }}>Сообщите код и PIN бригадам. Их всегда видно в карточке смены в шапке.</div>
          <button type="button" className="ui-btn ui-btn-primary w-full" onClick={() => { adopt(created.session); onDone(); }}>Войти в диспетчерскую</button>
        </div>
      )}
    </div>
  );
};
