/**
 * Вход на сервер LineOps: проверка, что сервер есть, вход/выход, сессия.
 * Без сервера (статическая сборка) `available === false`, и интерфейс
 * работает как раньше.
 *
 * Открытый стенд (health.openStand): вход диспетчером выполняется сам, без
 * пароля, — карта сразу показывает смену сервера, ту же, что видит бот.
 * После ручного выхода сам не входит, пока вкладка открыта.
 */
import { useCallback, useEffect, useState } from 'react';
import { LoginResult, ServerHealth, Session, loadSession, login as apiLogin, probeServer, saveSession } from '../services/serverLink';

export interface ServerAuth {
  /** Сервер на связи; null — проверка ещё идёт */
  available: boolean | null;
  health: ServerHealth | null;
  session: Session | null;
  login: (login: string, password: string) => Promise<LoginResult>;
  logout: () => void;
  /** Открытый стенд: войти под ролью без пароля */
  switchRole: (role: 'DISPATCHER' | 'SHIFT_LEAD') => Promise<LoginResult>;
}

const MANUAL_LOGOUT = 'lineops.manualLogout';
const manualLogout = () => { try { return sessionStorage.getItem(MANUAL_LOGOUT) === '1'; } catch { return false; } };

export function useServerAuth(): ServerAuth {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [health, setHealth] = useState<ServerHealth | null>(null);
  const [session, setSession] = useState<Session | null>(() => loadSession());

  useEffect(() => {
    let alive = true;
    const check = async () => {
      const h = await probeServer();
      if (!alive) return;
      setHealth(h);
      setAvailable(!!h);
    };
    check();
    const timer = window.setInterval(check, 15_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);

  const login = useCallback(async (name: string, password: string): Promise<LoginResult> => {
    const res = await apiLogin(name, password);
    if (res.ok) { saveSession(res.session); setSession(res.session); }
    return res;
  }, []);

  const logout = useCallback(() => {
    try { sessionStorage.setItem(MANUAL_LOGOUT, '1'); } catch { /* без хранилища */ }
    saveSession(null);
    setSession(null);
  }, []);

  const switchRole = useCallback(async (role: 'DISPATCHER' | 'SHIFT_LEAD') => {
    try { sessionStorage.removeItem(MANUAL_LOGOUT); } catch { /* без хранилища */ }
    return login(role === 'SHIFT_LEAD' ? 'chief' : 'dispatcher', '');
  }, [login]);

  // Открытый стенд: войти диспетчером самому
  const open = !!health?.openStand;
  const hasDeskSession = !!session && session.role !== 'ENGINEER';
  useEffect(() => {
    if (!open || hasDeskSession || manualLogout()) return;
    login('dispatcher', '');
  }, [open, hasDeskSession, login]);

  return { available, health, session, login, logout, switchRole };
}
