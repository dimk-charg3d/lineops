/**
 * Вход на сервер LineOps: проверка, что сервер есть, вход/выход, сессия.
 * Без сервера (статическая сборка) `available === false`, и интерфейс
 * работает как раньше.
 *
 * Смены: у каждой вкладки диспетчерской своя смена на сервере со своим
 * кодом (session.room). Открытый стенд (health.openStand): вкладка сама
 * начинает смену, без пароля, — карта сразу показывает её, ту же, что видят
 * бот и телефоны инженеров. Смена закрылась — начинается новая (newShift).
 * После ручного выхода сама не входит, пока вкладка открыта.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { EnterResult, ShiftChoice, enterShift, LoginResult, RoomResult, ServerHealth, Session, closeRoom, createRoom, refreshSession, tokenExpiresAt, loadLastRoom, loadResumePreference, loadSession, login as apiLogin, register as apiRegister, logoutRemote, probeServer, saveLastRoom, saveResumePreference, saveSession, switchSessionRole } from '../services/serverLink';

export interface ServerAuth {
  /** Сервер на связи; null — проверка ещё идёт */
  available: boolean | null;
  health: ServerHealth | null;
  session: Session | null;
  login: (login: string, password: string) => Promise<LoginResult>;
  /** Регистрация своей учётной записи: сразу вход в новую свою смену */
  register: (login: string, password: string) => Promise<LoginResult>;
  /** Последний шаг мастера входа: вход или регистрация с ролью и данными смены */
  enter: (kind: 'login' | 'register', login: string, password: string, choice: ShiftChoice, opts?: { defer?: boolean }) => Promise<EnterResult>;
  logout: () => void;
  /** Сменить рабочее место в той же смене: диспетчер ↔ начальник, без повторного пароля */
  switchRole: (role: 'DISPATCHER' | 'SHIFT_LEAD') => Promise<LoginResult>;
  /** Открытый стенд: начать новую смену (прежняя закрыта) */
  newShift: () => Promise<RoomResult>;
  /** Завершить текущую смену; новая (на открытом стенде) начнётся сама */
  endShift: () => Promise<void>;
  /** Забыть закрытую смену: на открытом стенде сразу начнётся новая */
  dropSession: () => void;
  /** Почему не удалось начать смену: на сервере нет мест */
  roomError: string | null;
  /** Присоединиться к уже идущей смене по её коду (несколько диспетчерских ведут одну смену) */
  joinShift: (code: string, name?: string, password?: string) => Promise<LoginResult>;
  /** Вход начат как продолжение прошлой смены: сказать об этом диспетчеру один раз */
  resumed: { from: string; kind: 'live' | 'archive' } | null;
  clearResumed: () => void;
  /** При запуске продолжать прошлую смену, если её прервали (по умолчанию да) */
  resumePrevious: boolean;
  setResumePrevious: (on: boolean) => void;
  /** Принять сессию, полученную не входом (например, после «Продолжить смену» из архива) */
  adoptSession: (session: Session) => void;
  /** Смена закрылась или вход устарел: продлить вход (смена, закрывшаяся сама, поднимется под тем же кодом) */
  recover: () => Promise<boolean>;
}

const MANUAL_LOGOUT = 'lineops.manualLogout';
const manualLogout = () => { try { return sessionStorage.getItem(MANUAL_LOGOUT) === '1'; } catch { return false; } };
const clearManualLogout = () => { try { sessionStorage.removeItem(MANUAL_LOGOUT); } catch { /* без хранилища */ } };

export function useServerAuth(): ServerAuth {
  const [available, setAvailable] = useState<boolean | null>(null);
  const [health, setHealth] = useState<ServerHealth | null>(null);
  const [session, setSession] = useState<Session | null>(() => loadSession());
  const [roomError, setRoomError] = useState<string | null>(null);
  const creating = useRef(false);
  const [resumed, setResumed] = useState<ServerAuth['resumed']>(null);
  const [resumePrevious, setResumePreviousState] = useState<boolean>(loadResumePreference);
  const resumePrevRef = useRef(resumePrevious);
  resumePrevRef.current = resumePrevious;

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

  // Прошлая смена этого места: её код запоминается, по нему сервер находит, что продолжить
  const apply = useCallback((s: Session | null) => {
    saveSession(s);
    setSession(s);
    if (s?.room) saveLastRoom(s.room);
    if (s?.resumed && s.resumedFrom) setResumed({ from: s.resumedFrom, kind: s.resumed });
  }, []);
  const hint = () => (resumePrevRef.current ? loadLastRoom() ?? undefined : undefined);

  const login = useCallback(async (name: string, password: string): Promise<LoginResult> => {
    const res = await apiLogin(name, password, undefined, session?.room, session?.room ? undefined : hint());
    if (res.ok) apply(res.session);
    return res;
  }, [apply, session?.room]);

  const register = useCallback(async (name: string, password: string): Promise<LoginResult> => {
    clearManualLogout();
    const res = await apiRegister(name, password);
    if (res.ok) { setRoomError(null); apply(res.session); }
    return res;
  }, [apply]);

  // defer — сессию примет вызывающий (adoptSession), например после экрана с кодом и PIN новой смены
  const enter = useCallback(async (kind: 'login' | 'register', name: string, password: string, choice: ShiftChoice, opts?: { defer?: boolean }): Promise<EnterResult> => {
    clearManualLogout();
    const res = await enterShift(kind, name, password, { ...choice, resume: choice.resume ?? (resumePrevRef.current ? loadLastRoom() ?? undefined : undefined) });
    if (res.ok) { setRoomError(null); if (!opts?.defer) apply(res.session); }
    return res;
  }, [apply]);

  const joinShift = useCallback(async (code: string, name = 'dispatcher', password = ''): Promise<LoginResult> => {
    clearManualLogout();
    const res = await apiLogin(name, password, undefined, code.trim().toUpperCase());
    if (res.ok) { setRoomError(null); apply(res.session); }
    return res;
  }, [apply]);

  const logout = useCallback(() => {
    try { sessionStorage.setItem(MANUAL_LOGOUT, '1'); } catch { /* без хранилища */ }
    if (session) void logoutRemote(session);
    apply(null);
  }, [apply, session]);

  const newShift = useCallback(async (): Promise<RoomResult> => {
    if (creating.current) return { ok: false, reason: 'offline' };
    creating.current = true;
    clearManualLogout();
    const res = await createRoom(undefined, hint());
    creating.current = false;
    if (res.ok) { setRoomError(null); apply(res.session); }
    else {
      setRoomError(res.reason === 'no_free_rooms' ? 'Все места для смен на сервере заняты — попробуйте позже.' : null);
      if (res.reason === 'no_free_rooms') apply(null);
    }
    return res;
  }, [apply]);

  const switchRole = useCallback(async (role: 'DISPATCHER' | 'SHIFT_LEAD') => {
    clearManualLogout();
    // С сервером роль — режим того же аккаунта и той же смены. Без смены (открытый
    // стенд ещё не создал её) остаётся прежний путь входа под встроенной учётной записью.
    const cur = sessionRef.current ?? session;
    if (cur?.room) {
      const res = await switchSessionRole(cur, role);
      if (res.ok) apply(res.session);
      return res;
    }
    const res = await apiLogin(role === 'SHIFT_LEAD' ? 'chief' : 'dispatcher', '', undefined, cur?.room);
    if (res.ok) apply(res.session);
    return res;
  }, [apply, session]);

  const dropSession = useCallback(() => apply(null), [apply]);

  const endShift = useCallback(async () => {
    if (session) await closeRoom(session);
    // Завершили сами — следующая смена начинается заново, а не с этой
    saveLastRoom(null);
    apply(null);
  }, [session, apply]);

  // Открытый стенд: своя смена у вкладки начинается сама
  const open = !!health?.openStand;
  const hasDeskSession = !!session && session.role !== 'ENGINEER' && !!session.room;
  useEffect(() => {
    if (!open || hasDeskSession || manualLogout()) return;
    newShift();
  }, [open, hasDeskSession, newShift]);

  // Вход не вылетает: рабочий токен продлевается сам за 10 минут до конца (проверка раз в минуту)
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const recover = useCallback(async (): Promise<boolean> => {
    const s = sessionRef.current;
    if (!s?.refreshToken) return false;
    const res = await refreshSession(s);
    if (!res.ok) return false;
    apply(res.session);
    return true;
  }, [apply]);
  useEffect(() => {
    if (!session?.refreshToken) return;
    const check = () => {
      const exp = tokenExpiresAt(sessionRef.current?.token ?? '');
      if (exp != null && exp - Date.now() < 10 * 60_000) void recover();
    };
    check();
    const timer = window.setInterval(check, 60_000);
    return () => window.clearInterval(timer);
  }, [session?.refreshToken, recover]);

  const clearResumed = useCallback(() => setResumed(null), []);
  const setResumePrevious = useCallback((on: boolean) => { saveResumePreference(on); setResumePreviousState(on); }, []);
  const adoptSession = useCallback((s: Session) => { clearManualLogout(); apply(s); }, [apply]);

  return { available, health, session, login, register, enter, logout, switchRole, newShift, joinShift, endShift, dropSession, roomError, resumed, clearResumed, resumePrevious, setResumePrevious, adoptSession, recover };
}
