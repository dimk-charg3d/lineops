/**
 * ============================================================================
 * КАБИНЕТ НАЧАЛЬНИКА СМЕНЫ
 * ----------------------------------------------------------------------------
 * Отдельный полноэкранный пульт: не создаёт вызовы, а следит за сменой,
 * объясняет решения ядра и меняет настройки. Вход только с ролью SHIFT_LEAD:
 * права проверяет сервер, здесь — понятный экран входа.
 * ============================================================================
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Bug, LayoutDashboard, LogIn, Radio, RefreshCw, Users, WifiOff, ArrowLeftRight } from 'lucide-react';
import { useServerAuth } from '../hooks/useServerAuth';
import { useRemoteShift } from '../hooks/useRemoteShift';
import { fetchTimeline, type TimelineRow } from '../services/serverLink';
import { slaRisks } from '../services/slaRisk';
import { buildShiftAnomalies, type RouteWatch } from '../services/shiftAnomalies';
import { extractCustomFacilities, extractCustomStands } from '../services/airfieldGraph';
import { REAL_SVO_FACILITIES, SVO_STANDS } from '../constants';
import { restoreVehiclePool } from '../services/vehiclePool';
import type { EngineCommand } from '../engine/ShiftEngine';
import { formatSimClock } from '../utils/time';
import { openRoleUi, setMapFocus, type MapFocus } from './focus';
import { MonitorTab } from './MonitorTab';
import { DebugTab } from './DebugTab';
import { CatalogTab } from './CatalogTab';
import { CrewTab } from './CrewTab';

type Tab = 'MONITOR' | 'DEBUG' | 'CATALOG' | 'CREW';
const TAB_LABEL: Record<Tab, string> = { MONITOR: 'Мониторинг', DEBUG: 'Разбор', CATALOG: 'Каталог', CREW: 'Смена' };
const TAB_ICON: Record<Tab, React.ReactNode> = {
  MONITOR: <LayoutDashboard className="w-4 h-4" />,
  DEBUG: <Bug className="w-4 h-4" />,
  CATALOG: <BookOpen className="w-4 h-4" />,
  CREW: <Users className="w-4 h-4" />
};

const LoginPanel: React.FC<{ onLogin: (login: string, password: string) => Promise<{ ok: boolean; reason?: string }>; auth: ReturnType<typeof useServerAuth> }> = ({ onLogin, auth }) => {
  const [login, setLogin] = useState('chief');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    const res = await onLogin(login.trim(), password);
    setBusy(false);
    if (!res.ok) setError(res.reason === 'offline' ? 'Сервер не отвечает.' : res.reason === 'too_many' ? 'Слишком много попыток, подождите минуту.' : 'Неверный логин или пароль, либо учётная запись не начальника смены.');
  };
  return (
    <div className="min-h-screen flex items-center justify-center p-6" style={{ background: 'var(--bg)', color: 'var(--text)' }}>
      <form className="ui-panel w-full max-w-md p-5 space-y-4" onSubmit={submit}>
        <div>
          <div className="ui-label">LineOps · отдельный вход</div>
          <h1 className="text-[20px] font-bold mt-1">Кабинет начальника смены</h1>
          <p className="text-[12.5px] mt-1" style={{ color: 'var(--text-3)' }}>Только учётная запись с ролью SHIFT_LEAD. Диспетчеру сюда нельзя: кабинет меняет каталог и решения системы.</p>
        </div>
        <label className="block"><span className="ui-label">Логин</span><input className="ui-input mt-1" value={login} onChange={e => setLogin(e.target.value)} autoComplete="username" /></label>
        <label className="block"><span className="ui-label">Пароль</span><input className="ui-input mt-1" type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" /></label>
        {error && <div className="text-[12.5px]" style={{ color: 'var(--danger)' }} role="alert">{error}</div>}
        <button className="ui-btn ui-btn-primary w-full" style={{ height: 40 }} disabled={busy || auth.health?.openStand}>
          <LogIn className="w-4 h-4" /> {busy ? 'Вхожу…' : auth.health?.openStand ? 'Открытый стенд: вхожу сам…' : 'Войти'}
        </button>
        {auth.health?.openStand && <div className="text-[12px] text-center" style={{ color: 'var(--text-3)' }}>На открытом стенде вход под начальником смены выполняется автоматически.</div>}
        <a className="ui-btn w-full justify-center" href={window.location.pathname + window.location.search} onClick={e => { e.preventDefault(); openRoleUi('DISPATCHER'); }}>Вернуться к диспетчерской</a>
      </form>
    </div>
  );
};

const RoleSwitchPanel: React.FC<{ busy: boolean; error: string | null; onSwitch: () => void; onLogout: () => void }> = ({ busy, error, onSwitch, onLogout }) => (
  <div className="min-h-screen flex items-center justify-center p-6" style={{ background: 'var(--bg)', color: 'var(--text)' }}>
    <div className="ui-panel w-full max-w-md p-5 space-y-4">
      <div>
        <div className="ui-label">LineOps · рабочее место</div>
        <h1 className="text-[20px] font-bold mt-1">Вы вошли как диспетчер</h1>
        <p className="text-[12.5px] mt-1" style={{ color: 'var(--text-3)' }}>Аккаунт и смена останутся теми же. В кабинете начальника — мониторинг, разбор решений, каталог и настройки смены.</p>
      </div>
      {error && <div className="text-[12.5px]" style={{ color: 'var(--danger)' }} role="alert">{error}</div>}
      <button className="ui-btn ui-btn-primary w-full" style={{ height: 40 }} onClick={onSwitch} disabled={busy}>
        <LayoutDashboard className="w-4 h-4" /> {busy ? 'Переключаю…' : 'Открыть кабинет начальника'}
      </button>
      <div className="flex gap-2">
        <a className="ui-btn flex-1 justify-center" href={`${window.location.pathname}${window.location.search}`} onClick={e => { e.preventDefault(); openRoleUi('DISPATCHER'); }}>Остаться диспетчером</a>
        <button className="ui-btn" onClick={onLogout}>Выйти</button>
      </div>
    </div>
  </div>
);

export const ShiftLeadApp: React.FC = () => {
  const auth = useServerAuth();
  const [tab, setTab] = useState<Tab>('MONITOR');
  const [debugTaskId, setDebugTaskId] = useState<string | null>(null);
  const [timeline, setTimeline] = useState<TimelineRow[]>([]);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [roleBusy, setRoleBusy] = useState(false);
  const [roleError, setRoleError] = useState<string | null>(null);
  const triedOpenStand = useRef(false);

  useEffect(() => {
    if (!auth.health?.openStand || auth.session?.role === 'SHIFT_LEAD' || triedOpenStand.current) return;
    triedOpenStand.current = true;
    void auth.switchRole('SHIFT_LEAD');
  }, [auth.health?.openStand, auth.session?.role, auth.switchRole]);

  const isLead = auth.session?.role === 'SHIFT_LEAD';
  const remoteShift = useRemoteShift(isLead ? auth.session : null);
  const remote = remoteShift.remote;
  const state = remote?.state;
  const session = auth.session;

  const switchToLead = useCallback(async () => {
    setRoleBusy(true); setRoleError(null);
    const res = await auth.switchRole('SHIFT_LEAD');
    setRoleBusy(false);
    if (!res.ok) setRoleError(res.reason === 'offline' ? 'Сервер не отвечает.' : res.reason === 'room_closed' ? 'Смена уже закрыта.' : 'Не удалось переключить рабочее место.');
  }, [auth.switchRole]);

  const switchToDispatcher = useCallback(async (focus?: MapFocus) => {
    if (focus) setMapFocus(focus);
    setRoleBusy(true); setRoleError(null);
    const res = await auth.switchRole('DISPATCHER');
    setRoleBusy(false);
    if (res.ok) openRoleUi('DISPATCHER');
    else setRoleError(res.reason === 'offline' ? 'Сервер не отвечает.' : res.reason === 'room_closed' ? 'Смена уже закрыта.' : 'Не удалось переключить рабочее место.');
  }, [auth.switchRole]);

  // Кабинет читает пул машин из модуля, как и диспетчерская: он приходит в состоянии
  useEffect(() => {
    if (state?.vehiclePool) restoreVehiclePool(state.vehiclePool);
  }, [state?.vehiclePool]);

  const loadTimeline = useCallback(async () => {
    if (!session) return;
    setTimelineLoading(true);
    const rows = await fetchTimeline(session, { limit: 300 });
    setTimeline(rows);
    setTimelineLoading(false);
  }, [session]);

  useEffect(() => {
    if (tab !== 'DEBUG') return;
    void loadTimeline();
    const id = window.setInterval(() => { void loadTimeline(); }, 12_000);
    return () => window.clearInterval(id);
  }, [tab, loadTimeline]);

  const stands = useMemo(() => {
    if (!state) return [];
    const base = state.airfieldMode === 'CUSTOM' && state.customElements?.length ? extractCustomStands(state.customElements) : SVO_STANDS;
    return [...base, ...(state.phantoms ?? [])];
  }, [state?.airfieldMode, state?.customElements, state?.phantoms]); // eslint-disable-line react-hooks/exhaustive-deps

  const facilities = useMemo(() => {
    if (!state) return [];
    return state.airfieldMode === 'CUSTOM' && state.customElements?.length ? extractCustomFacilities(state.customElements) : REAL_SVO_FACILITIES;
  }, [state?.airfieldMode, state?.customElements]); // eslint-disable-line react-hooks/exhaustive-deps

  const risks = useMemo(() => (state ? slaRisks(state.tasks, state.workers, state.simClockSec, state.regulation.slaWarnMin) : []), [state]);
  const watchRef = useRef<RouteWatch>({});
  const anomalyResult = useMemo(() => state ? buildShiftAnomalies({
    tasks: state.tasks,
    workers: state.workers,
    notifications: state.notifications,
    stands,
    simClockSec: state.simClockSec,
    regulation: state.regulation,
    routeWatch: watchRef.current
  }) : { anomalies: [], routeWatch: {} }, [state, stands]);
  watchRef.current = anomalyResult.routeWatch;

  if (auth.available === false) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6" style={{ background: 'var(--bg)', color: 'var(--text)' }}>
        <div className="ui-panel p-5 max-w-md space-y-3">
          <div className="flex items-center gap-2"><WifiOff className="w-5 h-5" style={{ color: 'var(--danger)' }} /><b>Кабинет работает с сервером</b></div>
          <div className="text-[12.5px]" style={{ color: 'var(--text-2)' }}>Без сервера нет смены, журнала и проверки прав. Откройте основной LineOps и войдите под учётной записью начальника смены.</div>
          <a className="ui-btn w-full justify-center" href={window.location.pathname + window.location.search}>К диспетчерской</a>
        </div>
      </div>
    );
  }

  if (!isLead) {
    if (auth.available === null) return <div className="min-h-screen flex items-center justify-center" style={{ background: 'var(--bg)', color: 'var(--text-3)' }}>Проверяю сервер…</div>;
    if (auth.session?.role === 'DISPATCHER') {
      return <RoleSwitchPanel busy={roleBusy} error={roleError} onSwitch={() => void switchToLead()} onLogout={auth.logout} />;
    }
    return <LoginPanel auth={auth} onLogin={auth.login} />;
  }

  if (!state) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6" style={{ background: 'var(--bg)', color: 'var(--text)' }}>
        <div className="ui-panel p-5 flex items-center gap-3">
          <RefreshCw className="w-5 h-5 animate-spin" style={{ color: 'var(--accent)' }} />
          <span>{remoteShift.status === 'denied' ? 'Сервер не принял вход начальника смены.' : 'Подключаюсь к смене…'}</span>
          {remoteShift.status === 'room_closed' && <a className="ui-btn" href={window.location.pathname + window.location.search}>К диспетчерской</a>}
        </div>
      </div>
    );
  }

  const command = (cmd: EngineCommand) => remote?.send(cmd);

  return (
    <div className="min-h-screen flex flex-col" style={{ background: 'var(--bg)', color: 'var(--text)' }}>
      <header className="border-b px-6 py-3.5 flex items-center justify-between gap-4 flex-wrap shrink-0 sticky top-0 z-40 backdrop-blur-md" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 shadow-sm" style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}>
            <Radio className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[16px] font-bold tracking-tight text-[var(--text)]">Кабинет начальника смены</span>
              <span className="px-1.5 py-0.5 rounded text-[11px] font-bold tracking-wide uppercase" style={{ background: 'var(--surface-3)', color: 'var(--text-2)' }}>SVO</span>
            </div>
            <div className="text-[13px] font-medium flex items-center gap-2 mt-0.5" style={{ color: 'var(--text-2)' }}>
              <span>Смена <b className="num text-[var(--text)]">{session?.room}</b></span>
              <span style={{ color: 'var(--border-strong)' }}>•</span>
              <span className="num font-semibold flex items-center gap-1.5" style={{ color: 'var(--text)' }}>
                <span className="w-2 h-2 rounded-full animate-pulse" style={{ background: state.isPaused ? 'var(--warn)' : 'var(--ok)' }} />
                {formatSimClock(state.simClockSec, state.shiftStartHour)}
              </span>
            </div>
          </div>
        </div>

        <nav className="p-1 rounded-2xl border flex items-center gap-1.5 shadow-sm max-w-full overflow-x-auto" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }} role="tablist" aria-label="Разделы кабинета">
          {(Object.keys(TAB_LABEL) as Tab[]).map(t => {
            const isActive = tab === t;
            let badge: React.ReactNode = null;
            if (t === 'MONITOR' && anomalyResult.anomalies.length > 0) {
              badge = <span className="px-1.5 py-0.5 rounded-full text-[11px] font-bold num" style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}>{anomalyResult.anomalies.length}</span>;
            } else if (t === 'DEBUG' && state.tasks.filter(x => x.escalation && x.status !== 'COMPLETED').length > 0) {
              badge = <span className="px-1.5 py-0.5 rounded-full text-[11px] font-bold num" style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}>{state.tasks.filter(x => x.escalation && x.status !== 'COMPLETED').length}</span>;
            } else if (t === 'CREW') {
              badge = <span className="px-1.5 py-0.5 rounded-full text-[11px] font-bold num" style={{ background: 'var(--surface-3)', color: 'var(--text-2)' }}>{state.workers.filter(w => !w.offShift).length}</span>;
            }
            return (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={`px-4 py-2 rounded-xl text-[14px] font-medium flex items-center gap-2 transition-all cursor-pointer border ${
                  isActive ? 'shadow-sm font-semibold' : 'border-transparent hover:text-[var(--text)] hover:bg-[var(--surface)]'
                }`}
                style={
                  isActive
                    ? { background: 'var(--surface)', color: 'var(--text)', borderColor: 'var(--border)' }
                    : { color: 'var(--text-2)' }
                }
                role="tab"
                aria-selected={isActive}
              >
                <span className="w-4 h-4 flex items-center justify-center">{TAB_ICON[t]}</span>
                <span>{TAB_LABEL[t]}</span>
                {badge}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2.5 text-[13px]">
          <span
            className="px-3 py-1.5 rounded-xl border font-medium flex items-center gap-2"
            style={{
              borderColor: remoteShift.lostAt ? 'var(--danger)' : 'var(--border)',
              background: remoteShift.lostAt ? 'var(--danger-soft)' : 'var(--surface-2)',
              color: remoteShift.lostAt ? 'var(--danger)' : 'var(--ok)'
            }}
          >
            <span className="w-2 h-2 rounded-full shrink-0" style={{ background: remoteShift.lostAt ? 'var(--danger)' : 'var(--ok)' }} />
            {remoteShift.lostAt ? 'нет связи' : 'сервер на связи'}
          </span>
          <span className="px-3 py-1.5 rounded-xl border num font-semibold" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)', color: 'var(--text)' }}>
            {state.isPaused ? 'пауза' : `×${state.simSpeed}`}
          </span>
          <button
            className="ui-btn"
            style={{ height: 38, padding: '0 14px', borderRadius: 12, fontWeight: 600 }}
            onClick={() => void switchToDispatcher({})}
            disabled={roleBusy}
            title="Остаться тем же аккаунтом и сменой, перейти на экран диспетчера"
          >
            <ArrowLeftRight className="w-4 h-4" /> {roleBusy ? 'Переключаю…' : 'В диспетчерскую'}
          </button>
          <button
            className="ui-btn"
            style={{ height: 38, padding: '0 14px', borderRadius: 12, color: 'var(--text-3)' }}
            onClick={auth.logout}
          >
            Выйти
          </button>
        </div>
      </header>

      {roleError && (
        <div className="max-w-[1700px] w-full mx-auto px-6 pt-4">
          <div className="p-4 rounded-xl border text-[13.5px] font-medium" style={{ borderColor: 'var(--danger)', background: 'var(--danger-soft)', color: 'var(--danger)' }}>
            {roleError}
          </div>
        </div>
      )}

      {remote?.toast && (
        <div className="max-w-[1700px] w-full mx-auto px-6 pt-4">
          <div className="p-4 rounded-xl border text-[13.5px]" style={{ borderColor: 'var(--accent)', background: 'var(--accent-soft)', color: 'var(--accent-text)' }}>
            {remote.toast.message}
          </div>
        </div>
      )}

      <main className="flex-1 min-h-0 overflow-y-auto p-6 max-w-[1700px] w-full mx-auto">
        {tab === 'MONITOR' && (
          <MonitorTab
            state={state}
            stands={stands}
            risks={risks}
            anomalies={anomalyResult.anomalies}
            connectedEngineers={remoteShift.engineers}
            onDebug={taskId => { setDebugTaskId(taskId); setTab('DEBUG'); }}
            onMap={focus => void switchToDispatcher(focus)}
          />
        )}
        {tab === 'DEBUG' && <DebugTab state={state} stands={stands} timeline={timeline} loading={timelineLoading} onRefresh={loadTimeline} initialTaskId={debugTaskId} send={command} />}
        {tab === 'CATALOG' && <CatalogTab catalog={state.faultCatalog ?? { overrides: {}, custom: [] }} send={command} />}
        {tab === 'CREW' && (
          <CrewTab
            workers={state.workers}
            facilities={facilities}
            regulation={state.regulation}
            shiftCounts={state.shiftCounts}
            simClockSec={state.simClockSec}
            connectedEngineers={remoteShift.engineers}
            send={command}
          />
        )}
      </main>
    </div>
  );
};

export default ShiftLeadApp;
