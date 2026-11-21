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
import { BookOpen, LayoutDashboard, LogIn, MonitorSmartphone, RefreshCw, Scale, Users, WifiOff, ArrowLeftRight, TrendingUp, Network, UserCheck } from 'lucide-react';
import { useServerAuth } from '../hooks/useServerAuth';
import { useRemoteShift } from '../hooks/useRemoteShift';
import { checkAccount, fetchTimeline, type TimelineRow } from '../services/serverLink';
import { ShiftEntry } from '../components/ShiftEntry';
import {
  OperatorProfile,
  formatShortName,
  loadStoredOperatorProfile,
  saveStoredOperatorProfile,
  loadStoredPartnerProfile,
  saveStoredPartnerProfile,
  isProfileConfirmedForShift
} from '../services/operatorProfile';
import { slaRisks } from '../services/slaRisk';
import { buildShiftAnomalies, type RouteWatch } from '../services/shiftAnomalies';
import { extractCustomFacilities, extractCustomStands } from '../services/airfieldGraph';
import { REAL_SVO_FACILITIES, SVO_STANDS } from '../constants';
import { restoreVehiclePool } from '../services/vehiclePool';
import type { EngineCommand } from '../engine/ShiftEngine';
import { formatSimClock } from '../utils/time';
import { openRoleUi, setMapFocus, type MapFocus } from './focus';
import { MonitorTab } from './MonitorTab';
import { BoardTab } from './BoardTab';
import { EconomicsTab } from './EconomicsTab';
import { CatalogTab } from './CatalogTab';
import { CrewTab } from './CrewTab';
import { IntegrationsTab } from './IntegrationsTab';
import { SessionsTab } from './SessionsTab';
import { Logo } from '../components/Logo';

type Tab = 'MONITOR' | 'BOARD' | 'ECONOMICS' | 'CATALOG' | 'CREW' | 'INTEGRATIONS' | 'SESSIONS';
const TAB_LABEL: Record<Tab, string> = {
  MONITOR: 'Мониторинг',
  BOARD: 'Разбор решений',
  ECONOMICS: 'Экономика',
  CATALOG: 'Каталог',
  CREW: 'Смена',
  INTEGRATIONS: 'Интеграции и API',
  SESSIONS: 'Сессии'
};
const TAB_ICON: Record<Tab, React.ReactNode> = {
  MONITOR: <LayoutDashboard className="w-4 h-4" />,
  BOARD: <Scale className="w-4 h-4" />,
  ECONOMICS: <TrendingUp className="w-4 h-4" />,
  CATALOG: <BookOpen className="w-4 h-4" />,
  CREW: <Users className="w-4 h-4" />,
  INTEGRATIONS: <Network className="w-4 h-4" />,
  SESSIONS: <MonitorSmartphone className="w-4 h-4" />
};

const LoginPanel: React.FC<{ auth: ReturnType<typeof useServerAuth> }> = ({ auth }) => (
  <div className="min-h-screen flex items-center justify-center p-6" style={{ background: 'var(--bg)', color: 'var(--text)' }}>
    <div className="ui-panel w-full max-w-md p-5 space-y-4">
      <div>
        <div className="ui-label">LineOps · отдельный вход</div>
        <h1 className="text-[20px] font-bold mt-1">Кабинет начальника смены</h1>
      </div>
      {auth.health?.openStand
        ? <div className="text-[14.5px]" style={{ color: 'var(--text-3)' }}>Открытый стенд: вход выполняется автоматически…</div>
        : <ShiftEntry check={checkAccount} enter={auth.enter} adopt={auth.adoptSession} registration={!!auth.health?.registration} defaultRole="SHIFT_LEAD" onDone={() => undefined} />}
      <a className="ui-btn w-full justify-center text-[14px]" href={window.location.pathname + window.location.search} onClick={e => { e.preventDefault(); openRoleUi('DISPATCHER'); }}>Вернуться к диспетчерской</a>
    </div>
  </div>
);

/**
 * В кабинет пришёл диспетчер. Своя учётная запись (или открытый стенд) переходит без пароля;
 * общая учётная запись диспетчера — только входом начальника смены: смена остаётся той же
 */
const RoleSwitchPanel: React.FC<{
  busy: boolean; error: string | null; room?: string; needLeadLogin: boolean;
  onSwitch: () => void; onLeadLogin: (password: string) => void; onLogout: () => void;
}> = ({ busy, error, room, needLeadLogin, onSwitch, onLeadLogin, onLogout }) => {
  const [password, setPassword] = useState('');
  return (
    <div className="min-h-screen flex items-center justify-center p-6" style={{ background: 'var(--bg)', color: 'var(--text)' }}>
      <form className="ui-panel w-full max-w-md p-5 space-y-4" onSubmit={e => { e.preventDefault(); if (needLeadLogin) onLeadLogin(password); else onSwitch(); }}>
        <div>
          <div className="ui-label">LineOps · рабочее место</div>
          <h1 className="text-[22px] font-bold mt-1">Вы за пультом диспетчера{room ? <> · смена <span className="num">{room}</span></> : null}</h1>
          <p className="text-[14.5px] mt-1" style={{ color: 'var(--text-3)' }}>
            {needLeadLogin ? 'Требуется пароль начальника смены.' : 'Переход в кабинет начальника смены.'}
          </p>
        </div>
        {needLeadLogin && (
          <label className="block"><span className="ui-label">Пароль начальника смены (chief)</span>
            <input className="ui-input mt-1" type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" autoFocus />
          </label>
        )}
        {error && <div className="text-[14px]" style={{ color: 'var(--danger)' }} role="alert">{error}</div>}
        <button type="submit" className="ui-btn ui-btn-primary w-full text-[14px]" style={{ height: 40 }} disabled={busy || (needLeadLogin && !password)}>
          <LayoutDashboard className="w-4 h-4" /> {busy ? 'Вхожу…' : needLeadLogin ? 'Войти как начальник смены' : 'Открыть кабинет начальника'}
        </button>
        <div className="flex gap-2">
          <a className="ui-btn flex-1 justify-center text-[14px]" href={`${window.location.pathname}${window.location.search}`} onClick={e => { e.preventDefault(); openRoleUi('DISPATCHER'); }}>Остаться диспетчером</a>
          <button type="button" className="ui-btn text-[14px]" onClick={onLogout}>Выйти</button>
        </div>
      </form>
    </div>
  );
};

export const ShiftLeadApp: React.FC = () => {
  const auth = useServerAuth();
  const [tab, setTab] = useState<Tab>(() => {
    try {
      const h = (window.location.hash || '').toLowerCase();
      const s = (window.location.search || '').toLowerCase();
      if (h.includes('sessions') || s.includes('sessions')) return 'SESSIONS';
      if (h.includes('integrat') || s.includes('integrat') || h.includes('api') || s.includes('api')) return 'INTEGRATIONS';
      if (h.includes('economics') || s.includes('economics')) return 'ECONOMICS';
      if (h.includes('catalog') || s.includes('catalog')) return 'CATALOG';
      if (h.includes('crew') || s.includes('crew')) return 'CREW';
      if (h.includes('board') || s.includes('board')) return 'BOARD';
    } catch {}
    return 'MONITOR';
  });
  const [debugTaskId, setDebugTaskId] = useState<string | null>(null);
  const [timeline, setTimeline] = useState<TimelineRow[]>([]);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [roleBusy, setRoleBusy] = useState(false);
  const [roleError, setRoleError] = useState<string | null>(null);
  const triedOpenStand = useRef(false);

  useEffect(() => {
    if (!auth.health?.openStand || !auth.session || auth.session.role === 'SHIFT_LEAD' || triedOpenStand.current) return;
    void auth.switchRole('SHIFT_LEAD').then(res => {
      if (res.ok) triedOpenStand.current = true;
    });
  }, [auth.health?.openStand, auth.session, auth.switchRole]);

  const isLead = auth.session?.role === 'SHIFT_LEAD';
  const remoteShift = useRemoteShift(isLead ? auth.session : null);
  const remote = remoteShift.remote;
  const state = remote?.state;
  const session = auth.session;

  const [activeOperator, setActiveOperator] = useState<OperatorProfile | null>(() => loadStoredOperatorProfile('SHIFT_LEAD'));
  const currentShiftKey = session?.room ? `room-${session.room}` : null;

  const [isShiftOpen, setIsShiftOpen] = useState(false);
  const shiftRef = useRef<HTMLDivElement>(null);
  const [leadFullName, setLeadFullName] = useState(activeOperator?.fullName || '');
  const [leadTabNo, setLeadTabNo] = useState(activeOperator?.tabNo || '');

  useEffect(() => {
    if (activeOperator) {
      setLeadFullName(activeOperator.fullName);
      setLeadTabNo(activeOperator.tabNo);
    }
  }, [activeOperator]);

  useEffect(() => {
    if (!isShiftOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setIsShiftOpen(false); };
    const onDown = (e: MouseEvent) => {
      if (shiftRef.current && !shiftRef.current.contains(e.target as Node)) {
        setIsShiftOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [isShiftOpen]);

  const lastSentOperatorRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeOperator || !remote) return;
    const key = `${currentShiftKey}:${activeOperator.tabNo}:${activeOperator.shortName}:${activeOperator.role}`;
    if (lastSentOperatorRef.current === key) return;
    lastSentOperatorRef.current = key;
    remote.send({ type: 'SET_SHIFT_OPERATOR', profile: { ...activeOperator, role: 'SHIFT_LEAD' } });
  }, [activeOperator, currentShiftKey, remote]);

  const handleConfirmOperator = useCallback((profile: OperatorProfile, partner?: OperatorProfile) => {
    const leadProfile: OperatorProfile = { ...profile, role: 'SHIFT_LEAD' };
    setActiveOperator(leadProfile);
    if (remote) {
      remote.send({ type: 'SET_SHIFT_OPERATOR', profile: leadProfile });
      if (partner) {
        remote.send({ type: 'SET_SHIFT_OPERATOR', profile: { ...partner, role: 'DISPATCHER' } });
      }
    }
    saveStoredOperatorProfile(leadProfile, currentShiftKey ?? undefined);
    if (partner) {
      saveStoredPartnerProfile({ ...partner, role: 'DISPATCHER' });
    } else {
      saveStoredPartnerProfile(null);
    }
  }, [currentShiftKey, remote]);

  const handleSaveLead = () => {
    const name = leadFullName.trim();
    const tab = leadTabNo.trim();
    if (name) {
      const short = formatShortName(name) || name;
      handleConfirmOperator({
        fullName: name,
        shortName: short,
        tabNo: tab || '0101',
        role: 'SHIFT_LEAD'
      });
    }
  };

  // Сервер не пустил в кабинет (403): тогда вход паролем начальника смены, смена та же
  const [needLeadLogin, setNeedLeadLogin] = useState(false);
  const roleErrorText = (reason: string) => (reason === 'offline' ? 'Сервер не отвечает.' : reason === 'room_closed' ? 'Смена уже закрыта.' : reason === 'too_many' ? 'Слишком много попыток, подождите минуту.' : 'Не удалось переключить рабочее место.');
  const switchToLead = useCallback(async () => {
    setRoleBusy(true); setRoleError(null);
    const res = await auth.switchRole('SHIFT_LEAD');
    setRoleBusy(false);
    if (res.ok) return;
    if (res.reason === 'forbidden') { setNeedLeadLogin(true); setRoleError('Нужен пароль начальника смены.'); return; }
    setRoleError(roleErrorText(res.reason));
  }, [auth.switchRole]);
  // Вход начальника из-за пульта диспетчера: сервер ведёт в ту же смену (её код уходит с запросом)
  const leadLogin = useCallback(async (password: string) => {
    setRoleBusy(true); setRoleError(null);
    const res = await auth.login('chief', password);
    setRoleBusy(false);
    if (!res.ok) setRoleError(res.reason === 'invalid' ? 'Неверный пароль начальника смены.' : roleErrorText(res.reason));
  }, [auth.login]);

  const switchToDispatcher = useCallback(async (focus?: MapFocus) => {
    if (focus) setMapFocus(focus);
    setRoleBusy(true); setRoleError(null);
    const res = await auth.switchRole('DISPATCHER');
    setRoleBusy(false);
    if (res.ok) openRoleUi('DISPATCHER');
    else setRoleError(res.reason === 'offline' ? 'Сервер не отвечает.' : res.reason === 'room_closed' ? 'Смена уже закрыта.' : 'Не удалось переключить рабочее место.');
  }, [auth.switchRole]);

  // Вход устарел или смену закрыли: как у диспетчерской — сначала продлить вход (смена, закрывшаяся
  // сама, поднимется под тем же кодом), не вышло — забыть сессию и показать вход, а не крутить индикатор
  useEffect(() => {
    if (remoteShift.status !== 'denied' && remoteShift.status !== 'room_closed') return;
    let alive = true;
    void auth.recover().then(ok => { if (alive && !ok) auth.dropSession(); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteShift.status]);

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
    if (tab !== 'BOARD') return;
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
          <div className="flex items-center gap-2"><WifiOff className="w-5 h-5" style={{ color: 'var(--danger)' }} /><b>Нет соединения с сервером</b></div>
          <div className="text-[12.5px]" style={{ color: 'var(--text-2)' }}>Проверьте подключение к серверу LineOps.</div>
          <a className="ui-btn w-full justify-center" href={window.location.pathname + window.location.search}>К диспетчерской</a>
        </div>
      </div>
    );
  }

  if (!isLead) {
    if (auth.available === null) return <div className="min-h-screen flex items-center justify-center" style={{ background: 'var(--bg)', color: 'var(--text-3)' }}>Проверяю сервер…</div>;
    if (auth.session?.role === 'DISPATCHER') {
      return <RoleSwitchPanel busy={roleBusy} error={roleError} room={auth.session.room} needLeadLogin={needLeadLogin} onSwitch={() => void switchToLead()} onLeadLogin={p => void leadLogin(p)} onLogout={auth.logout} />;
    }
    return <LoginPanel auth={auth} />;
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
        <div className="shrink-0 flex items-center" style={{ color: 'var(--text)' }}>
          <span className="min-[1400px]:hidden"><Logo height={30} withName={false} /></span>
          <span className="hidden min-[1400px]:inline-flex"><Logo height={30} caption="начальник смены" /></span>
        </div>
        <div className="w-px h-6 shrink-0" style={{ background: 'var(--border)' }} />

        <div className="ui-seg shrink-0 max-w-full overflow-x-auto" role="tablist" aria-label="Разделы кабинета">
          {(Object.keys(TAB_LABEL) as Tab[]).map(t => {
            const badge = t === 'MONITOR' ? anomalyResult.anomalies.length : t === 'BOARD' ? (state.decisionBoard?.late ?? 0) : 0;
            return (
              <button key={t} data-active={tab === t} onClick={() => setTab(t)} className="flex items-center gap-1.5 text-[14px]" role="tab" aria-selected={tab === t}>
                {TAB_ICON[t]} {TAB_LABEL[t]}
                {badge > 0 && <span className={`ui-tag ${t === 'BOARD' ? 'ui-tag-danger' : 'ui-tag-warn'} num text-[12px]`} style={{ height: 18, padding: '0 5px' }}>{badge}</span>}
              </button>
            );
          })}
        </div>

        <div className="flex-1" />

        <div className="flex items-center gap-2 shrink-0">
          <div className="relative" ref={shiftRef}>
            <button
              className={`ui-btn text-[14px] flex items-center gap-1.5 ${isShiftOpen ? 'ui-btn-active' : ''}`}
              onClick={() => setIsShiftOpen(v => !v)}
            >
              <span className="inline-block w-2 h-2 rounded-full" style={{ background: remoteShift.lostAt ? 'var(--danger)' : 'var(--ok)' }} />
              <span>Смена <b className="num">{session?.room}</b></span>
              {activeOperator?.shortName && <span className="font-normal opacity-90"> · {activeOperator.shortName}</span>}
            </button>
            {isShiftOpen && (
              <div className="ui-panel absolute top-full right-0 mt-2 w-[280px] p-3 z-50 space-y-2.5 text-[13px]">
                <div className="flex items-baseline justify-between">
                  <span className="ui-label">Смена</span>
                  <span className="num text-[18px] font-bold tracking-wider">{session?.room}</span>
                </div>
                <div className="pt-2 border-t space-y-1.5" style={{ borderColor: 'var(--border)' }}>
                  <div className="flex items-center justify-between">
                    <span className="ui-label">Начальник смены</span>
                    {activeOperator?.shortName && (
                      <span className="text-[11px] font-medium" style={{ color: 'var(--accent)' }}>
                        {activeOperator.shortName} (таб. {activeOperator.tabNo})
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    <div className="col-span-2">
                      <input
                        type="text"
                        className="ui-input w-full text-[12px] px-2 py-1"
                        placeholder="ФИО начальника"
                        value={leadFullName}
                        onChange={e => setLeadFullName(e.target.value)}
                        onBlur={handleSaveLead}
                        onKeyDown={e => e.key === 'Enter' && handleSaveLead()}
                      />
                    </div>
                    <div>
                      <input
                        type="text"
                        className="ui-input num w-full text-[12px] px-2 py-1 font-semibold"
                        placeholder="Таб. №"
                        value={leadTabNo}
                        onChange={e => setLeadTabNo(e.target.value)}
                        onBlur={handleSaveLead}
                        onKeyDown={e => e.key === 'Enter' && handleSaveLead()}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
          <span className="ui-tag num text-[13px]">{formatSimClock(state.simClockSec, state.shiftStartHour)}</span>
          <span className="ui-tag num text-[13px]">{state.isPaused ? 'пауза' : `×${state.simSpeed}`}</span>
          <span className={`ui-tag text-[13px] ${remoteShift.lostAt ? 'ui-tag-danger' : 'ui-tag-ok'}`}>{remoteShift.lostAt ? 'нет связи' : 'сервер на связи'}</span>
          <button className="ui-btn text-[14px]" onClick={() => void switchToDispatcher({})} disabled={roleBusy}>
            <ArrowLeftRight className="w-4 h-4" /> {roleBusy ? 'Переключаю…' : 'Диспетчерская'}
          </button>
          <button className="ui-btn text-[14px]" onClick={auth.logout}>Выйти</button>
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
            onDebug={taskId => { setDebugTaskId(taskId); setTab('BOARD'); }}
            onMap={focus => void switchToDispatcher(focus)}
            send={command}
          />
        )}
        {tab === 'BOARD' && (
          <BoardTab
            state={state}
            stands={stands}
            timeline={timeline}
            loading={timelineLoading}
            onRefresh={loadTimeline}
            initialTaskId={debugTaskId}
            onMap={focus => void switchToDispatcher(focus)}
            send={command}
          />
        )}
        {tab === 'ECONOMICS' && <EconomicsTab state={state} />}
        {tab === 'CATALOG' && <CatalogTab catalog={state.faultCatalog ?? { overrides: {}, custom: [] }} send={command} />}
        {tab === 'INTEGRATIONS' && session && <IntegrationsTab session={session} />}
        {tab === 'SESSIONS' && session && <SessionsTab session={session} />}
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
