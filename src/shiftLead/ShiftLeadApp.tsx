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
import { BookOpen, Bug, LayoutDashboard, LogIn, Plug, RefreshCw, Users, WifiOff, ArrowLeftRight } from 'lucide-react';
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
import { IntegrationsTab } from './IntegrationsTab';
import { Logo } from '../components/Logo';

type Tab = 'MONITOR' | 'DEBUG' | 'CATALOG' | 'CREW' | 'INTEGRATIONS';
const TAB_LABEL: Record<Tab, string> = { MONITOR: 'Мониторинг', DEBUG: 'Разбор', CATALOG: 'Каталог', CREW: 'Смена', INTEGRATIONS: 'Интеграции' };
const TAB_ICON: Record<Tab, React.ReactNode> = {
  MONITOR: <LayoutDashboard className="w-4 h-4" />,
  DEBUG: <Bug className="w-4 h-4" />,
  CATALOG: <BookOpen className="w-4 h-4" />,
  INTEGRATIONS: <Plug className="w-4 h-4" />,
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
    routeWatch: watchRef.current,
    emergency: state.emergency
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
  const escalated = state.tasks.filter(x => x.escalation && x.status !== 'COMPLETED').length;

  return (
    <div className="h-screen flex flex-col" style={{ background: 'var(--bg)', color: 'var(--text)' }}>
      <header className="h-14 shrink-0 px-3 flex items-center gap-2.5 relative z-40 border-b" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
        <div className="shrink-0 flex items-center" style={{ color: 'var(--text)' }} title="LineOps · кабинет начальника смены">
          <span className="min-[1400px]:hidden"><Logo height={30} withName={false} /></span>
          <span className="hidden min-[1400px]:inline-flex"><Logo height={30} caption="начальник смены" /></span>
        </div>
        <div className="w-px h-6 shrink-0" style={{ background: 'var(--border)' }} />

        <div className="ui-seg shrink-0 max-w-full overflow-x-auto" role="tablist" aria-label="Разделы кабинета">
          {(Object.keys(TAB_LABEL) as Tab[]).map(t => {
            const badge = t === 'MONITOR' ? anomalyResult.anomalies.length : t === 'DEBUG' ? escalated : 0;
            return (
              <button key={t} data-active={tab === t} onClick={() => setTab(t)} className="flex items-center gap-1.5" role="tab" aria-selected={tab === t}>
                {TAB_ICON[t]} {TAB_LABEL[t]}
                {badge > 0 && <span className="ui-tag ui-tag-warn num" style={{ height: 18, padding: '0 5px' }}>{badge}</span>}
              </button>
            );
          })}
        </div>

        <div className="flex-1" />

        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[12px] hidden md:inline" style={{ color: 'var(--text-3)' }}>Смена <b className="num" style={{ color: 'var(--text)' }}>{session?.room}</b></span>
          <span className="ui-tag num" title="Часы смены">{formatSimClock(state.simClockSec, state.shiftStartHour)}</span>
          <span className="ui-tag num">{state.isPaused ? 'пауза' : `×${state.simSpeed}`}</span>
          <span className={`ui-tag ${remoteShift.lostAt ? 'ui-tag-danger' : 'ui-tag-ok'}`}>{remoteShift.lostAt ? 'нет связи' : 'сервер на связи'}</span>
          <button className="ui-btn" onClick={() => void switchToDispatcher({})} disabled={roleBusy} title="Остаться тем же аккаунтом и сменой, перейти на экран диспетчера">
            <ArrowLeftRight className="w-4 h-4" /> {roleBusy ? 'Переключаю…' : 'Диспетчерская'}
          </button>
          <button className="ui-btn" onClick={auth.logout}>Выйти</button>
        </div>
      </header>

      {roleError && <div className="px-3 pt-3"><div className="ui-panel px-3 py-2 text-[12.5px]" style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}>{roleError}</div></div>}

      {remote?.toast && (
        <div className="px-3 pt-3">
          <div className="ui-panel px-3 py-2 text-[12.5px]" style={{ borderColor: 'var(--accent)' }}>{remote.toast.message}</div>
        </div>
      )}

      <main className="flex-1 min-h-0 overflow-y-auto p-3">
        {tab === 'MONITOR' && (
          <MonitorTab
            state={state}
            stands={stands}
            risks={risks}
            anomalies={anomalyResult.anomalies}
            connectedEngineers={remoteShift.engineers}
            onDebug={taskId => { setDebugTaskId(taskId); setTab('DEBUG'); }}
            onMap={focus => void switchToDispatcher(focus)}
            send={command}
          />
        )}
        {tab === 'DEBUG' && <DebugTab state={state} stands={stands} timeline={timeline} loading={timelineLoading} onRefresh={loadTimeline} initialTaskId={debugTaskId} send={command} />}
        {tab === 'CATALOG' && <CatalogTab catalog={state.faultCatalog ?? { overrides: {}, custom: [] }} send={command} />}
        {tab === 'INTEGRATIONS' && session && <IntegrationsTab session={session} />}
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
