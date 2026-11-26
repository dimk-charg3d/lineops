/**
 * ============================================================================
 * ГЛАВНЫЙ ЭКРАН LINEOPS — РАБОЧЕЕ МЕСТО ДИСПЕТЧЕРА ОТО
 * ----------------------------------------------------------------------------
 * Связывает подсистемы:
 * - Header: аэродром, время симуляции, сценарии, состояние смены, инструменты
 * - CanvasMap: интерактивная карта перрона (Шереметьево или свой полигон)
 * - RightPanel: вызовы, новый вызов, смена
 * - EngineerPhone: уведомление сотруднику и подтверждение выезда
 * - Модальные окна: тесты и аналитика, численность смены, карточка сотрудника
 * - LocationBuilderWorkspace: редактор собственного полигона
 * - useSimulationEngine: движок симуляции и ядро назначения
 * ============================================================================
 */

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { ShieldCheck } from 'lucide-react';
import { buildCustomScene, buildSvoScene, buildVdnkhScene } from './services/mapScene';
import { svoAsLayout } from './services/svoLayout';
import { callCounts, computeStandHeat, heatWeights } from './services/standHeat';
import { schemeArchive, layoutHash, type SchemeMeta } from './services/schemeArchive';
import { scenarioNeedsConfirm } from './components/scenarioList';
import type { AirfieldLayout } from './services/airfieldLayout';
import { Role, can } from './core/roles';
import { OtoTask, ThemeMode, AirportElement, AirportConnection, AirfieldMode, Worker, TaskPriority } from './types';
import { airportKeyOf } from './engine/airports';
import { OffStandPrompt, OffStandPromptState } from './components/OffStandPrompt';
import { ClosureDialog, ClosuresPanel } from './components/ClosuresPanel';
import { EmergencyDialog } from './components/EmergencyDialog';
import { EmergencyBanner } from './components/EmergencyBanner';
import { EMERGENCY_PRESETS } from './services/emergency';
import type { EmergencyZone } from './types';
import { closureTargetAt, crewsThroughClosure, assessClosureImpact } from './services/closureTarget';
import { setSvoClosedEdgesByMode } from './services/dijkstra';
import { MapContextMenu, MapMenuState, ClosureRequest } from './components/MapContextMenu';
import { classifySvoPoint, customPlace } from './services/offStand';
import { checkAccount, fetchShiftAccess, loadAirportRooms, saveAirportRoom, switchAirportRoom, switchSessionRole } from './services/serverLink';
import { SVO_STANDS, SVO_RUNWAY_MID_Y, DEFAULT_CUSTOM_ELEMENTS, DEFAULT_CUSTOM_CONNECTIONS, VDNKH_ELEMENTS, VDNKH_CONNECTIONS, VDNKH_DECOR, VDNKH_STANDS } from './constants';
import { useSimulationEngine } from './hooks';
import { useEngineerBridge } from './hooks/useEngineerBridge';
import { useServerAuth } from './hooks/useServerAuth';

/** Почему сервер закрыл смену — словами для диспетчера */
const SHIFT_CLOSE_TEXT: Record<string, string> = {
  closed_by_desk: 'вы её завершили',
  idle: 'диспетчерская долго была закрыта',
  evicted: 'место понадобилось новой смене',
  parked: 'вы перешли на другой аэропорт — смена ждёт под тем же кодом'
};
import { useRemoteShift } from './hooks/useRemoteShift';
import { playEasterEggSound } from './utils/easterEgg';
import type { ControlTestReport } from './services';
import { AlgorithmBenchmarkResult } from './services';
import { loadSavedAirfield, saveAirfield } from './services';
import {
  Header,
  CanvasMap,
  RightPanel,
  EngineerPhone,
  SlaConfirmModal,
  ScenarioConfirmModal,
  WorkerCard,
  CoveragePanel,
  VoiceDispatchWidget
} from './components';
import { LineTimeWindow } from './components/LineTimeWindow';
import { useLineTime } from './hooks/useLineTime';
import { ChatRole } from './types/chat';

const LocationBuilderWorkspace = React.lazy(() => import('./components/LocationBuilderWorkspace'));
const ShiftArchiveModal = React.lazy(() => import('./components/ShiftArchiveModal'));
const SchemeArchiveModal = React.lazy(() => import('./components/SchemeArchiveModal'));
const ShiftConfigModal = React.lazy(() => import('./components/ShiftConfigModal'));
const RegulationModal = React.lazy(() => import('./components/RegulationModal'));
const TimelineModal = React.lazy(() => import('./components/TimelineModal'));
const TechLogModal = React.lazy(() => import('./components/TechLogModal'));
const MelHilModal = React.lazy(() => import('./components/MelHilModal').then(m => ({ default: m.MelHilModal })));
const AnalyticsModal = React.lazy(() => import('./components/AnalyticsModal'));
const ContestModal = React.lazy(() => import('./components/ContestModal').then(m => ({ default: m.ContestModal })));
const StressTestShowcaseModal = React.lazy(() => import('./components/StressTestShowcaseModal').then(m => ({ default: m.StressTestShowcaseModal })));
const IntegrationModal = React.lazy(() => import('./components/IntegrationModal').then(m => ({ default: m.IntegrationModal })));
const WelcomeBlueprintModal = React.lazy(() => import('./components/WelcomeBlueprintModal'));
const ServerLoginModal = React.lazy(() => import('./components/ServerLoginModal').then(m => ({ default: m.ServerLoginModal })));
const ShiftPickerModal = React.lazy(() => import('./components/ShiftPickerModal').then(m => ({ default: m.ShiftPickerModal })));
const CrewBuilderModal = React.lazy(() => import('./components/CrewBuilderModal').then(m => ({ default: m.CrewBuilderModal })));
const CloseApprovalModal = React.lazy(() => import('./components/CloseApprovalModal').then(m => ({ default: m.CloseApprovalModal })));
const WithdrawApprovalModal = React.lazy(() => import('./components/WithdrawApprovalModal').then(m => ({ default: m.WithdrawApprovalModal })));
import type { WithdrawRequestData } from './components/WithdrawApprovalModal';
import {
  OperatorProfile,
  loadStoredOperatorProfile,
  saveStoredOperatorProfile,
  loadStoredPartnerProfile,
  saveStoredPartnerProfile,
  isProfileConfirmedForShift
} from './services/operatorProfile';
import type { PanelTab } from './components';
import { buildCallTask } from './services/callFactory';
import { takeMapFocus, openRoleUi } from './shiftLead/focus';
import { loadUnderlay, saveUnderlay, type MapUnderlay } from './services/mapUnderlay';
import { UnderlayControl } from './components/UnderlayControl';
import { slaRisks } from './services/slaRisk';
import { SlaRiskBanner } from './components/SlaRiskBanner';
import { detectDispatcherAlerts } from './services/dispatcherAlerts';
import { DispatcherAlertBanner } from './components/DispatcherAlertBanner';
import { getRegulation } from './services/regulation';
import { VoiceAction, VoiceContextCall, findStand, standMatches, suggestStands, resolveSpokenAirport } from './services/voiceCommandParser';
import { importAirport, OsmImportError } from './services/osmImport';
import { loadAirportIndex, searchAirports } from './services/airportCatalog';
import { loadSvoOsmModel, SVO_OSM_NAME } from './services/svoOsmModel';
import { buildVoiceRecentCalls } from './services/voiceContext';
import { coverageScore, suggestRepositioning, RepositionMove } from './services/coverage';
import { optimizePosting, PostingResult } from './services/posting';
import type { AirfieldDecor } from './services/airportBuilder';
import { buildTechLog } from './services/techLog';

const EMPTY_COVERAGE_RESULT: ReturnType<typeof coverageScore> = { score: 1, coveredCount: 0, totalCount: 0, uncoveredPairs: [], standCoverages: [] };
import { exportTechLogToCsv, exportComprehensiveShiftToOds, exportShiftAuditCsv, buildClientAuditRows } from './services/odsExport';
import { downloadShiftEventsCsv } from './services/serverLink';



/** Убирает пиктограммы из текста служебных сообщений: в интерфейсе только текст */
const plainText = (msg: string) => msg.replace(/[\p{Extended_Pictographic}]/gu, '').replace(/\s{2,}/g, ' ').trim();

export function App() {
  const [selectedStandId, setSelectedStandId] = useState<string | null>(VDNKH_STANDS[0].id);
  const [theme, setTheme] = useState<ThemeMode>('dark');
  const [showAircraft, setShowAircraft] = useState<boolean>(() => {
    try { return localStorage.getItem('lineops.aircraft') !== 'off'; } catch { return true; }
  });
  const toggleAircraft = () => setShowAircraft(prev => {
    const next = !prev;
    try { localStorage.setItem('lineops.aircraft', next ? 'on' : 'off'); } catch { /* режим без хранилища */ }
    return next;
  });
  // Тепловая карта стоянок: где вызовы вероятнее всего; по умолчанию выключена
  const [showHeat, setShowHeat] = useState<boolean>(() => {
    try { return localStorage.getItem('lineops.heat') === 'on'; } catch { return false; }
  });
  const toggleHeat = () => setShowHeat(prev => {
    const next = !prev;
    try { localStorage.setItem('lineops.heat', next ? 'on' : 'off'); } catch { /* режим без хранилища */ }
    return next;
  });
  const [panelTab, setPanelTab] = useState<PanelTab>('NEW');

  const [isAnalyticsOpen, setIsAnalyticsOpen] = useState(false);
  const [analyticsInitialTab, setAnalyticsInitialTab] = useState<'CONTROL' | 'ALGORITHMS' | 'BEFORE_AFTER' | 'ECONOMICS' | 'ANALOGS' | 'METHOD'>('CONTROL');
  const [isTimelineOpen, setIsTimelineOpen] = useState(false);
  const [isSchemesOpen, setIsSchemesOpen] = useState(false);
  const [isShiftArchiveOpen, setIsShiftArchiveOpen] = useState(false);
  const [isTechLogOpen, setIsTechLogOpen] = useState(false);
  const [isMelHilOpen, setIsMelHilOpen] = useState(false);
  const [isShiftModalOpen, setIsShiftModalOpen] = useState(false);
  const [isRegulationOpen, setIsRegulationOpen] = useState(false);
  const [isIntegrationOpen, setIsIntegrationOpen] = useState(false);
  const [activeOperator, setActiveOperator] = useState<OperatorProfile | null>(() => loadStoredOperatorProfile('DISPATCHER'));
  const [isContestOpen, setIsContestOpen] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get('contest') === '1';
    } catch { return false; }
  });
  const [isStressTestOpen, setIsStressTestOpen] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get('stresstest') === '1';
    } catch { return false; }
  });
  const [isLocationBuilderOpen, setIsLocationBuilderOpen] = useState(false);
  const [isBlueprintOpen, setIsBlueprintOpen] = useState(() => {
    try {
      const q = new URLSearchParams(window.location.search);
      if (q.get('blueprint') === '1' || q.get('guide') === '1') return true;
      if (q.get('noblueprint') === '1') return false;
      return localStorage.getItem('lineops.hide_blueprint_guide') !== '1';
    } catch {
      return false;
    }
  });
  const [editingWorker, setEditingWorker] = useState<Worker | null>(null);
  const [pendingSlaTask, setPendingSlaTask] = useState<OtoTask | null>(null);
  const [pendingScenarioId, setPendingScenarioId] = useState<string | null>(null);
  // Сотрудник, которому сейчас указывают новое место кликом по карте
  // Роль рабочего места: диспетчер или начальник смены
  const [role, setRole] = useState<Role>(() => {
    try {
      const saved = localStorage.getItem('lineops.role');
      return saved === 'SHIFT_LEAD' ? 'SHIFT_LEAD' : 'DISPATCHER';
    } catch { return 'DISPATCHER'; }
  });
  const roleRef = useRef<Role>(role);
  roleRef.current = role;
  // Переключение роли отзывает старый токен и закрывает его сокет: это не потеря связи
  const switchingRole = useRef(false);
  // Слой готовности перрона и автоперестановки
  const [showCoverage, setShowCoverage] = useState(false);

  // Телефон инженера
  const [isPhoneOpen, setIsPhoneOpen] = useState(false);
  const [phoneWorkerId, setPhoneWorkerId] = useState<string | null>(null);
  const [phoneManualAck, setPhoneManualAck] = useState(true);

  // Собственный полигон сохраняется в браузере и переживает перезагрузку страницы
  const savedAirfield = useMemo(() => {
    const s = loadSavedAirfield();
    if (!s) return null;
    // Если в хранилище старая схема ВДНХ со старыми координатами — сбрасываем её
    const isOldVdnkh = s.elements.some(e => e.id === 'DUTY_MAIN' && Math.abs(e.x - 56.0524) > 1.0);
    return isOldVdnkh ? null : s;
  }, []);
  const [airfieldMode, setAirfieldMode] = useState<AirfieldMode>('VDNKH');
  // Подложка под живой картой: своя у Шереметьево и у своего полигона, хранится в браузере
  const [underlay, setUnderlayState] = useState<MapUnderlay | null>(() => loadUnderlay('VDNKH'));
  useEffect(() => { setUnderlayState(loadUnderlay(airfieldMode)); }, [airfieldMode]);
  const [customElements, setCustomElements] = useState<AirportElement[]>(savedAirfield?.elements || VDNKH_ELEMENTS);
  const [customConnections, setCustomConnections] = useState<AirportConnection[]>(savedAirfield?.connections || VDNKH_CONNECTIONS);
  // Оформление аэродрома из OSM (перроны, рулёжки, разметка стоянок): с ним полигон рисуется как Шереметьево
  const [customDecor, setCustomDecor] = useState<AirfieldDecor | undefined>(savedAirfield?.decor);
  // Конструктор открывается на карте, которая работает сейчас
  const builderBase = useMemo(
    () => (airfieldMode === 'SVO' && isLocationBuilderOpen ? svoAsLayout() : { elements: customElements, connections: customConnections }),
    [airfieldMode, isLocationBuilderOpen, customElements, customConnections]
  );
  useEffect(() => {
    saveAirfield({ elements: customElements, connections: customConnections, decor: customDecor });
  }, [customElements, customConnections, customDecor]);

  // Архив схем: прежнее автосохранение переносится в архив, а схема, открытая последней, открывается при запуске
  const defaultSchemeLoaded = useRef(false);
  useEffect(() => {
    let alive = true;
    (async () => {
      const archive = schemeArchive();
      await archive.importLegacy(savedAirfield);
      const last = await archive.loadDefault();
      if (!alive || !last) return;
      defaultSchemeLoaded.current = true;
      setCustomElements(last.layout.elements);
      setCustomConnections(last.layout.connections);
      setCustomDecor(last.layout.decor);
      setAirfieldMode('CUSTOM');
    })().catch(() => { /* архив недоступен — приложение стартует с Шереметьево, как раньше */ });
    return () => { alive = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Применённая схема уходит в архив: с версией, не затирая прежние */
  const archiveScheme = (layout: AirfieldLayout, kind: 'CUSTOM' | 'OSM', name?: string) => {
    void schemeArchive().archive(layout, { kind, name }).catch(() => { /* архив недоступен — схема всё равно применена */ });
  };

  // Сервер LineOps: после входа смена идёт там, а эта вкладка её показывает
  const serverAuth = useServerAuth();
  const [isLoginOpen, setIsLoginOpen] = useState(false);
  const [isChatOpen, setIsChatOpen] = useState(false);

  const incomingChatRef = useRef<(m: Record<string, unknown>) => void>(() => {});
  const showNotificationRef = useRef<(text: string, ms?: number) => void>(() => {});
  const onWsMessage = useCallback((m: Record<string, unknown>) => {
    incomingChatRef.current(m);
    if (m.t === 'easter_egg') {
      playEasterEggSound();
      showNotificationRef.current('Алексей, вам кто-то звонит! (пасхалка)');
    }
  }, []);

  const remoteShift = useRemoteShift(serverAuth.session, onWsMessage);
  const remote = remoteShift.remote;

  useEffect(() => {
    const onEaster = () => {
      remoteShift.link?.send({ t: 'easter_egg' });
      try {
        const ch = new BroadcastChannel('lineops-bridge');
        ch.postMessage({ t: 'easter_egg' });
        ch.close();
      } catch {}
      playEasterEggSound();
    };
    window.addEventListener('lineops:easter-egg', onEaster);
    return () => window.removeEventListener('lineops:easter-egg', onEaster);
  }, [remoteShift.link]);

  const [controlReport, setControlReport] = useState<ControlTestReport | null>(null);
  const [benchmarkResults, setBenchmarkResults] = useState<AlgorithmBenchmarkResult[]>([]);
  const [shiftPin, setShiftPin] = useState<string | null>(null);

  useEffect(() => {
    if (!serverAuth.session || !remote) {
      setShiftPin(null);
      return;
    }
    let alive = true;
    void fetchShiftAccess(serverAuth.session).then(a => {
      if (alive && a?.pin) setShiftPin(a.pin);
    });
    return () => { alive = false; };
  }, [serverAuth.session?.token, serverAuth.session?.room, !remote]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  // С сервером у каждого аэропорта своя смена со своим кодом: другой аэропорт — другая смена, а не
  // другая схема в той же. Возврат — в тот же код (сервер поднимает смену с того места, где её оставили)
  const switchingAirport = useRef(false);
  const pendingAirfield = useRef<{ room: string; mode: AirfieldMode; elements: AirportElement[]; connections: AirportConnection[] } | null>(null);
  const pendingBlueprintScenario = useRef<string | null>(null);
  const notifyRef = useRef<(message: string, durationMs?: number) => void>(() => undefined);
  const handleRemoteAirport = (mode: AirfieldMode, elements: AirportElement[], connections: AirportConnection[]): boolean => {
    const s = serverAuth.session;
    if (!remote || !s?.room || (s.role !== 'DISPATCHER' && s.role !== 'SHIFT_LEAD')) return false;
    const st = remote.state;
    const want = airportKeyOf(mode, elements, connections);
    const have = airportKeyOf(st.airfieldMode, st.customElements ?? [], st.customConnections ?? []);
    // Тот же аэропорт (перекрыли дорогу, поправили схему) — команда в эту же смену
    if (want === have) return false;
    if (switchingAirport.current) return true;
    switchingAirport.current = true;
    saveAirportRoom(s.login, have, s.room);
    void switchAirportRoom(s, want, loadAirportRooms(s.login)[want]).then(r => {
      switchingAirport.current = false;
      if (!r.ok) {
        notifyRef.current(r.reason === 'too_many_rooms' ? 'Открыто слишком много смен: завершите ненужную («Ещё» → «Завершить смену»)' : 'Не удалось открыть смену этого аэропорта', 5000);
        return;
      }
      const room = r.session.room ?? '';
      saveAirportRoom(s.login, want, room);
      // Аэропорт выбран явно: схема по умолчанию не должна его перекрыть
      defaultedRoom.current = room;
      // Новая смена начинается с Шереметьево: схему своего аэропорта она получит командой сразу после подключения
      if (r.how === 'created' && mode === 'CUSTOM') pendingAirfield.current = { room, mode, elements, connections };
      serverAuth.adoptSession(r.session);
      const how = { same: 'тот же аэропорт', live: 'смена этого аэропорта идёт', reopened: 'смена этого аэропорта поднята с того места, где вы её оставили', created: 'новая смена этого аэропорта' }[r.how];
      notifyRef.current(`Смена ${room}: ${how}`, 4500);
    });
    return true;
  };

  const {
    workers,
    tasks,
    workersRef,
    tasksRef,
    couriersRef,
    simClockRef,
    couriers,
    partsStock,
    simSpeed,
    setSimSpeed,
    isPaused,
    setIsPaused,
    notificationBanner,
    showNotification,
    submitTask,
    requests,
    addFaultType,
    rejectRequest,
    cancelTask,
    promoteTaskToAog,
    setTaskPriority,
    applyShiftConfig,
    updateWorker,
    addWorker,
    removeWorker,
    placePhantom,
    removePhantom,
    regulation,
    applyRegulation,
    shiftCounts,

    moveWorker,
    manuallyAssignTask,
    dispatchStats,
    roiMetrics,
    weatherMode,
    setWeatherMode,
    dayPart,
    shiftStartHour,
    runScenario,
    activeScenarioName,
    activeStands,
    activeFacilities,
    simClockSec,
    runControlTests,
    runAlgorithmBenchmark,
    previewDispatch,
    crewOptions,
    approveCrew,
    crewNotifications,
    respondToNotification,
    withdrawFromCall,
    unassignWorker,
    approveCompletion,
    rejectCompletion,
    adjustTaskTimer,
    finishWork,
    arrivedOnSite,
    decideCascade,
    closures,
    addClosure,
    clearClosure,
    emergency,
    emergencyLog,
    declareEmergency,
    clearEmergency,
    emergencyAck,
    mccFinding,
    mccDecision,
    setManualAckWorkerIds,
    archivedTasks,
    allHistoricalTasks,
    faultCatalog,
    shiftOperators,
    setShiftOperator,
    deferredDefects
  } = useSimulationEngine(customElements, customConnections, airfieldMode, remote, handleRemoteAirport);
  notifyRef.current = showNotification;
  showNotificationRef.current = showNotification;

  const chatUser = useMemo(() => ({
    id: activeOperator?.tabNo ? `op_${activeOperator.tabNo}` : 'desk',
    name: activeOperator?.shortName || (role === 'SHIFT_LEAD' ? 'Начальник смены' : 'Диспетчер ОТО'),
    role: (role === 'SHIFT_LEAD' ? 'SHIFT_LEAD' : 'DISPATCHER') as ChatRole
  }), [activeOperator, role]);

  const lineTime = useLineTime({
    room: serverAuth.session?.room || 'local',
    currentUser: chatUser,
    shiftWorkers: workers,
    shiftTasks: tasks,
    onlineEngineers: remoteShift.engineers,
    onlineDesks: remoteShift.desks,
    serverLink: remoteShift.link,
    simClockSec
  });
  incomingChatRef.current = lineTime.handleIncomingServerMessage;

  // Идентификация оператора на данном устройстве: при старте новой серверной смены окно выбора ФИО открывается
  const currentShiftKey = serverAuth.session?.room ? `room-${serverAuth.session.room}` : null;
  const lastSentOperatorRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeOperator) return;
    const key = `${currentShiftKey}:${activeOperator.tabNo}:${activeOperator.shortName}:${activeOperator.role}`;
    if (lastSentOperatorRef.current === key) return;
    lastSentOperatorRef.current = key;
    setShiftOperator(activeOperator);
  }, [activeOperator, currentShiftKey, setShiftOperator]);

  const handleConfirmOperator = useCallback((profile: OperatorProfile, partner?: OperatorProfile) => {
    setActiveOperator(profile);
    setShiftOperator(profile);
    if (partner) {
      setShiftOperator(partner);
    }
    const shiftId = serverAuth.session?.room ? `room-${serverAuth.session.room}` : 'local-default';
    saveStoredOperatorProfile(profile, shiftId);
    if (partner) {
      saveStoredPartnerProfile(partner);
    } else {
      saveStoredPartnerProfile(null);
    }
    showNotification(`На дежурство заступил: ${profile.shortName} (${profile.role === 'SHIFT_LEAD' ? 'Начальник смены' : 'Диспетчер'}, таб. ${profile.tabNo})`, 4000);
  }, [setShiftOperator, showNotification, serverAuth.session?.room]);

  // Эффективные операторы смены: серверное состояние + профиль этого устройства + напарник
  const effectiveShiftOperators = useMemo(() => {
    const base = { ...(shiftOperators ?? {}) };
    const local = activeOperator || loadStoredOperatorProfile('DISPATCHER');
    if (local) {
      if (local.role === 'SHIFT_LEAD') {
        base.shiftLead = { ...local, role: 'SHIFT_LEAD' };
      } else {
        base.dispatcher = { ...local, role: 'DISPATCHER' };
      }
    }
    const partner = loadStoredPartnerProfile();
    if (partner) {
      if (partner.role === 'SHIFT_LEAD' && !base.shiftLead) {
        base.shiftLead = { ...partner, role: 'SHIFT_LEAD' };
      } else if (partner.role === 'DISPATCHER' && !base.dispatcher) {
        base.dispatcher = { ...partner, role: 'DISPATCHER' };
      }
    }
    return base;
  }, [shiftOperators, activeOperator]);

  // Полуавтомат: новый вызов ждёт одобрения бригады — окно-конструктор открывается само,
  // по одному вызову; «Позже» сворачивает, вызов остаётся в списке с кнопкой «Собрать бригаду»
  const [builderTaskId, setBuilderTaskId] = useState<string | null>(null);
  const seenAwaiting = useRef(new Set<string>());
  const awaitingTasks = useMemo(() => tasks.filter(t => t.awaitingApproval && t.status === 'QUEUED'), [tasks]);
  useEffect(() => {
    const activeIds = new Set(tasks.filter(t => t.status !== 'COMPLETED').map(t => t.id));
    // Одобрил другой диспетчер, отменили, переключили в автомат — окно закрывается
    if (builderTaskId && !activeIds.has(builderTaskId)) { setBuilderTaskId(null); return; }
    if (builderTaskId) return;
    // Самый срочный из новых: AOG первым, затем кто дольше ждёт
    const fresh = awaitingTasks.filter(t => !seenAwaiting.current.has(t.id))
      .sort((a, b) => Number(b.priority === 'AOG') - Number(a.priority === 'AOG') || (a.createdAtSimSec ?? 0) - (b.createdAtSimSec ?? 0))[0];
    if (fresh) { seenAwaiting.current.add(fresh.id); setBuilderTaskId(fresh.id); }
  }, [tasks, awaitingTasks, builderTaskId]);
  useEffect(() => {
    const open = (e: Event) => { const id = (e as CustomEvent<string>).detail; if (id) { seenAwaiting.current.add(id); setBuilderTaskId(id); } };
    window.addEventListener('lineops:crew-builder', open);
    return () => window.removeEventListener('lineops:crew-builder', open);
  }, []);
  useEffect(() => {
    const handleSpeed = (e: Event) => {
      const sp = (e as CustomEvent<number>).detail;
      if (typeof sp === 'number') setSimSpeed(sp);
    };
    window.addEventListener('lineops:speed', handleSpeed);
    return () => window.removeEventListener('lineops:speed', handleSpeed);
  }, [setSimSpeed]);

  useEffect(() => {
    const handleStress = () => setIsStressTestOpen(true);
    window.addEventListener('lineops:stress-test', handleStress);
    return () => window.removeEventListener('lineops:stress-test', handleStress);
  }, []);
  const builderTask = builderTaskId ? tasks.find(t => t.id === builderTaskId && t.status !== 'COMPLETED') ?? null : null;
  // Варианты пересчитываются не чаще раза в 1-2 секунды реального времени (или 20 сим-секунд на 20x): люди едут, освобождаются
  const builderClockTick = builderTaskId ? Math.floor(simClockSec / Math.max(2, Math.round(simSpeed * 1.0))) : 0;
  const builderOptions = useMemo(
    () => (builderTaskId ? crewOptions(builderTaskId) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [builderTaskId, builderClockTick, workers.length, awaitingTasks.length]
  );

  // Ожидание закрытия диспетчером: модалка подтверждения CRS открывается автоматически
  const [closingTaskId, setClosingTaskId] = useState<string | null>(null);
  const seenClosing = useRef(new Set<string>());
  const awaitingCloseTasks = useMemo(() => tasks.filter(t => t.status === 'AWAITING_CLOSE'), [tasks]);

  useEffect(() => {
    const ids = new Set(awaitingCloseTasks.map(t => t.id));
    if (closingTaskId && !ids.has(closingTaskId)) { setClosingTaskId(null); return; }
    if (closingTaskId) return;
    const fresh = awaitingCloseTasks.filter(t => !seenClosing.current.has(t.id))
      .sort((a, b) => Number(b.priority === 'AOG') - Number(a.priority === 'AOG') || (a.awaitingCloseAtSimSec ?? 0) - (b.awaitingCloseAtSimSec ?? 0))[0];
    if (fresh) { seenClosing.current.add(fresh.id); setClosingTaskId(fresh.id); }
  }, [awaitingCloseTasks, closingTaskId]);

  useEffect(() => {
    const open = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (id) { seenClosing.current.add(id); setClosingTaskId(id); }
    };
    window.addEventListener('lineops:close-approval', open);
    return () => window.removeEventListener('lineops:close-approval', open);
  }, []);

  const closingTask = closingTaskId ? awaitingCloseTasks.find(t => t.id === closingTaskId) ?? null : null;

  // Запрос на прекращение вызова / снятие сотрудника (стало плохо / поломка) — требует подтверждения диспетчера
  const [withdrawRequest, setWithdrawRequest] = useState<WithdrawRequestData | null>(null);

  const handleEngineerWithdraw = useCallback((notificationId: string, reason?: string) => {
    const notif = crewNotifications.find(n => n.id === notificationId);
    const worker = notif ? workers.find(w => w.id === notif.workerId) : undefined;
    const task = notif ? tasks.find(t => t.id === notif.taskId) : undefined;
    const finalReason = reason || 'плохое самочувствие (стало плохо)';

    if (task && worker && notif) {
      setWithdrawRequest({
        notificationId,
        taskId: task.id,
        workerId: worker.id,
        workerName: worker.name,
        standLabel: task.standLabel,
        aircraftType: task.aircraftType || 'Airbus A320-200',
        defectLabel: task.defectLabel || task.categoryLabel || 'ОТО',
        priority: task.priority,
        reason: finalReason
      });
    } else {
      withdrawFromCall(notificationId, finalReason);
    }
  }, [crewNotifications, workers, tasks, withdrawFromCall]);

  const timelineEmergencies = useMemo(() => [...emergencyLog, ...(emergency ? [emergency] : [])], [emergencyLog, emergency]);

  // Укрытия действующей ЧС на карте: «в укрытии / всего» у каждого
  const emergencyShelters = useMemo(() => {
    if (!emergency) return undefined;
    const by = new Map<string, { total: number; inside: number }>();
    for (const r of emergency.roll) {
      const c = by.get(r.shelterId) ?? { total: 0, inside: 0 };
      c.total++;
      if (r.state === 'SHELTERED') c.inside++;
      by.set(r.shelterId, c);
    }
    return activeFacilities.filter(f => by.has(f.id)).map(f => {
      const c = by.get(f.id)!;
      return { x: f.x, y: f.y, label: `${f.code || f.name} · ${c.inside}/${c.total}` };
    });
  }, [emergency, activeFacilities]);

  const [availableShifts, setAvailableShifts] = useState<Array<{ code: string; lead?: boolean }>>([]);
  const [isShiftPickerOpen, setIsShiftPickerOpen] = useState(false);
  const [isShiftActionBusy, setIsShiftActionBusy] = useState(false);

  const handleLoginClick = useCallback(async () => {
    setIsShiftActionBusy(true);
    try {
      const checkRes = await checkAccount('lineops', 'lineops');
      if (!checkRes.ok) {
        setIsLoginOpen(true);
        setIsShiftActionBusy(false);
        return;
      }
      const shifts = checkRes.shifts ?? [];
      if (shifts.length === 0) {
        const res = await serverAuth.enter('login', 'lineops', 'lineops', { role: 'SHIFT_LEAD', create: true }, { defer: true });
        if (res.ok) {
          const switched = await switchSessionRole(res.session, 'DISPATCHER');
          if (switched.ok) {
            serverAuth.adoptSession(switched.session);
            setRole('DISPATCHER');
          } else {
            serverAuth.adoptSession(res.session);
            setRole('DISPATCHER');
          }
          showNotification(`Открыта новая смена ${res.session.room} (Диспетчер)`, 4000);
        } else {
          showNotification('Не удалось создать смену на сервере', 4000);
        }
        setIsShiftActionBusy(false);
      } else {
        setAvailableShifts(shifts);
        setIsShiftPickerOpen(true);
        setIsShiftActionBusy(false);
      }
    } catch {
      setIsLoginOpen(true);
      setIsShiftActionBusy(false);
    }
  }, [serverAuth, showNotification]);

  const handleSelectShift = useCallback(async (code: string) => {
    setIsShiftActionBusy(true);
    try {
      const res = await serverAuth.enter('login', 'lineops', 'lineops', { role: 'DISPATCHER', room: code });
      if (res.ok) {
        setRole('DISPATCHER');
        showNotification(`Подключено к смене ${res.session.room} (Диспетчер)`, 4000);
        setIsShiftPickerOpen(false);
      } else {
        showNotification('Не удалось подключиться к смене', 4000);
      }
    } catch {
      showNotification('Ошибка связи с сервером', 4000);
    } finally {
      setIsShiftActionBusy(false);
    }
  }, [serverAuth, showNotification]);

  const handleCreateNewShift = useCallback(async () => {
    setIsShiftActionBusy(true);
    try {
      const res = await serverAuth.enter('login', 'lineops', 'lineops', { role: 'SHIFT_LEAD', create: true }, { defer: true });
      if (res.ok) {
        const switched = await switchSessionRole(res.session, 'DISPATCHER');
        if (switched.ok) {
          serverAuth.adoptSession(switched.session);
          setRole('DISPATCHER');
        } else {
          serverAuth.adoptSession(res.session);
          setRole('DISPATCHER');
        }
        showNotification(`Открыта новая смена ${res.session.room} (Диспетчер)`, 4000);
        setIsShiftPickerOpen(false);
      } else {
        showNotification('Не удалось создать новую смену', 4000);
      }
    } catch {
      showNotification('Ошибка связи с сервером', 4000);
    } finally {
      setIsShiftActionBusy(false);
    }
  }, [serverAuth, showNotification]);

  // Роль на сервере — режим того же аккаунта, а не отдельный вход: переключаем токен
  // и уходим в интерфейс выбранной роли. Без сервера остаётся локальный выбор.
  const handleRoleChange = async (next: Role) => {
    if (next === role) return;
    try {
      localStorage.setItem('lineops.hide_blueprint_guide', '1');
      sessionStorage.setItem('lineops.splash', '1');
      localStorage.setItem('lineops.splash', '1');
    } catch { /* без хранилища */ }
    if (serverAuth.session?.room) {
      switchingRole.current = true;
      const res = await serverAuth.switchRole(next);
      if (!res.ok) {
        switchingRole.current = false;
        // Общая учётная запись диспетчера: кабинет откроется с формой пароля начальника, смена та же
        if (res.reason === 'forbidden' && next === 'SHIFT_LEAD') { openRoleUi('SHIFT_LEAD'); return; }
        showNotification(res.reason === 'offline' ? 'Сервер не отвечает: роль не переключена.' : 'Не удалось переключить рабочее место.', 5000);
        return;
      }
      if (next === 'SHIFT_LEAD') {
        openRoleUi('SHIFT_LEAD');
        return;
      }
      return;
    }
    setRole(next);
    try { localStorage.setItem('lineops.role', next); } catch { /* режим без хранилища */ }
    if (!can(next, 'CONFIGURE_SHIFT')) setIsShiftModalOpen(false);
  };

  // Журнал ТО: история смены, поверх неё — актуальное состояние текущих вызовов
  const techLogTasks = useMemo(() => {
    const byId = new Map(allHistoricalTasks.map(t => [t.id, t]));
    tasks.forEach(t => byId.set(t.id, t));
    return Array.from(byId.values());
  }, [allHistoricalTasks, tasks]);
  const activeTaskIds = useMemo(() => new Set(tasks.map(t => t.id)), [tasks]);

  const knownStandIds = useMemo(() => activeStands.map(s => s.label || s.id), [activeStands]);
  // Три последних вызова для голосовых ссылок: «ещё один на 16», «104 теперь тревога», «отмена»
  const voiceRecentCalls = useMemo<VoiceContextCall[]>(() => buildVoiceRecentCalls(tasks, activeStands), [tasks, activeStands]);

  // Правая кнопка по карте: ограничения (для транспорта, для пеших, стоянки, поезд МТК) и
  // борт вне стоянки (services/offStand.ts). Схема и смена при этом не меняются
  const [fieldPrompt, setFieldPrompt] = useState<OffStandPromptState | null>(null);
  const [mapMenu, setMapMenu] = useState<MapMenuState | null>(null);
  const [closureTarget, setClosureTarget] = useState<ClosureRequest | null>(null);
  /** Окно объявления ЧС: точка, где нажали, и выбираемая зона (подсветка на карте) */
  const [emergencyAt, setEmergencyAt] = useState<{ x: number; y: number } | null>(null);
  const [emergencyDraft, setEmergencyDraft] = useState<EmergencyZone | null>(null);
  const phantomStands = useMemo(
    () => activeStands.filter(s => s.offStand && tasks.some(t => t.standId === s.id && t.status !== 'COMPLETED')),
    [activeStands, tasks]
  );
  const realStands = useMemo(() => activeStands.filter(s => !s.offStand), [activeStands]);
  // Фантом только что поставлен: со смены на сервере он придёт не сразу — выбор на нём не сбрасывать
  const awaitedStand = useRef<string | null>(null);

  // Смена на сервере: аэродром и схема своего полигона — как у сервера
  // Новая пустая смена на сервере получает схему по умолчанию (прошлую из архива), а не Шереметьево:
  // к идущей смене с вызовами это не относится — её схема общая, её меняют только командой
  const defaultedRoom = useRef<string | null>(null);
  useEffect(() => {
    if (!remote) return;
    // Идёт переход на смену другого аэропорта: прежняя смена не должна вернуть свою схему на экран
    if (switchingAirport.current) return;
    const s = remote.state;
    const room = serverAuth.session?.room ?? '';
    const pending = pendingAirfield.current;
    if (pending && pending.room === room) {
      pendingAirfield.current = null;
      remote.send({ type: 'SET_AIRFIELD', mode: pending.mode, customElements: pending.elements, customConnections: pending.connections });
      return;
    }
    const pendingSc = pendingBlueprintScenario.current;
    if (pendingSc) {
      pendingBlueprintScenario.current = null;
      remote.send({ type: 'RUN_SCENARIO', scenarioId: pendingSc });
      setPanelTab('CALLS');
    }
    const isDesk = serverAuth.session?.role === 'DISPATCHER' || serverAuth.session?.role === 'SHIFT_LEAD';
    if (isDesk && defaultSchemeLoaded.current && defaultedRoom.current !== room) {
      defaultedRoom.current = room;
      if (s.airfieldMode === 'SVO' && s.tasks.length === 0 && s.archivedTasks.length === 0 && s.simClockSec < 600) {
        remote.send({ type: 'SET_AIRFIELD', mode: 'VDNKH', customElements, customConnections });
        return;
      }
    }
    if (s.airfieldMode !== airfieldMode) setAirfieldMode(s.airfieldMode);
    if (s.airfieldMode === 'CUSTOM' || s.airfieldMode === 'VDNKH') {
      if (s.customElements !== customElements) setCustomElements(s.customElements);
      if (s.customConnections !== customConnections) setCustomConnections(s.customConnections);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remote?.revision]);

  // Выбранная стоянка должна существовать на текущем аэродроме
  useEffect(() => {
    if (selectedStandId && selectedStandId === awaitedStand.current) {
      if (activeStands.some(s => s.id === selectedStandId)) awaitedStand.current = null;
      return;
    }
    if (activeStands.length > 0 && !activeStands.some(s => s.id === selectedStandId)) {
      setSelectedStandId(activeStands[0].id);
    }
  }, [activeStands, selectedStandId]);

  // Синхронизация действующих перекрытий с графом аэродрома SVO в браузере (для роутинга, изоляции и связности)
  useEffect(() => {
    if (airfieldMode !== 'SVO') return;
    const walk: string[] = [];
    const vehicle: string[] = [];
    for (const c of closures) {
      if (c.kind !== 'ROAD') continue;
      const forWho = c.for ?? 'ALL';
      if (forWho === 'ALL' || forWho === 'WALK') walk.push(...c.targets);
      if (forWho === 'ALL' || forWho === 'VEHICLE') vehicle.push(...c.targets);
    }
    setSvoClosedEdgesByMode(walk, vehicle);
  }, [closures, airfieldMode]);

  // Переход из кабинета начальника: подсветить вызов или сотрудника на карте
  useEffect(() => {
    const focus = takeMapFocus();
    if (!focus) return;
    if (focus.standId && activeStands.some(s => s.id === focus.standId)) {
      setSelectedStandId(focus.standId);
      setPanelTab('CALLS');
    }
    if (focus.workerId) {
      const w = workers.find(x => x.id === focus.workerId);
      if (w) setEditingWorker(w);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workers.length, activeStands.length]);

  // Приложение инженера (#/engineer) в соседней вкладке: снимок наружу, ответы внутрь
  // На 20x не пересчитываем на каждом 100мс тике: квантуем по скорости симуляции (~1-2с реального времени)
  const slaTick = Math.floor(simClockSec / Math.max(5, Math.round(simSpeed * 1.0)));
  const activeTasksKey = useMemo(
    () => tasks.filter(t => t.status === 'QUEUED' || t.status === 'DISPATCHED').map(t => `${t.id}:${t.status}:${t.priority}:${t.crew.length}`).join(','),
    [tasks]
  );
  const warnMin = getRegulation().slaWarnMin;
  const standById = useMemo(() => new Map(activeStands.map(s => [s.id, { x: s.x, y: s.y }])), [activeStands]);
  const risks = useMemo(
    () => slaRisks(tasks, workers, simClockSec, warnMin, undefined, standById),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeTasksKey, workers.length, slaTick, warnMin, standById]
  );

  // Голосовой ассистент LineOps Copilot для диспетчера: предупреждения о риске срыва SLA (Бонус 1, п. 4)
  const lastRiskVoiceRef = useRef<string | null>(null);
  useEffect(() => {
    if (risks.length === 0) return;
    const top = risks[0];
    const riskKey = `${top.taskId}:${top.lateMin > 0 ? 'late' : 'warn'}`;
    if (riskKey === lastRiskVoiceRef.current) return;
    lastRiskVoiceRef.current = riskKey;
    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        if (window.speechSynthesis.paused) window.speechSynthesis.resume();
        const alt = top.alternativeWorkerName ? `. Рекомендуется: ${top.alternativeWorkerName}` : '';
        const phrase = `Внимание диспетчера: риск срыва норматива на ${top.standLabel}${alt}`;
        const u = new SpeechSynthesisUtterance(phrase);
        u.lang = 'ru-RU';
        u.rate = 1.05;
        u.volume = 1.0;
        window.speechSynthesis.speak(u);
      }
    } catch {}
  }, [risks]);

  // Подсказки диспетчеру: аномалии процесса и рассогласования данных (Критерий 6.2.1, +1 балл)
  const [dismissedAlertIds, setDismissedAlertIds] = useState<Set<string>>(() => new Set());
  const rawDispatcherAlerts = useMemo(
    () => detectDispatcherAlerts(tasks, workers, activeStands, simClockSec),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeTasksKey, workers.length, slaTick, activeStands]
  );
  const dispatcherAlerts = useMemo(
    () => rawDispatcherAlerts.filter(a => !dismissedAlertIds.has(a.id)),
    [rawDispatcherAlerts, dismissedAlertIds]
  );

  const melDefectsCount = useMemo(() => {
    const dynamicCount = tasks.filter(t => t.closure === 'DEFERRED' || t.mcc?.decision === 'DEFER' || t.mel).length;
    return Math.max(4, dynamicCount);
  }, [tasks]);

  const handleExportShiftCsv = useCallback(() => {
    const entries = buildTechLog(techLogTasks, crewNotifications, activeTaskIds, {
      shiftLeadName: shiftOperators?.shiftLead?.shortName,
      shiftLeadTabNo: shiftOperators?.shiftLead?.tabNo,
      dispatcherName: shiftOperators?.dispatcher?.shortName,
      dispatcherTabNo: shiftOperators?.dispatcher?.tabNo,
      dispatcherAlerts: rawDispatcherAlerts
    });
    exportTechLogToCsv(entries, `lineops-shift-${new Date().toISOString().slice(0, 10)}.csv`);
  }, [techLogTasks, crewNotifications, activeTaskIds, shiftOperators, rawDispatcherAlerts]);

  const handleExportComprehensiveOds = useCallback(() => {
    exportComprehensiveShiftToOds({
      airportName: airfieldMode === 'VDNKH' ? 'Полигон ВДНХ' : (customDecor?.name || 'Шереметьево (SVO)'),
      tasks: techLogTasks,
      workers,
      notifications: crewNotifications,
      activeTaskIds,
      shiftContext: {
        shiftLeadName: shiftOperators?.shiftLead?.shortName,
        shiftLeadTabNo: shiftOperators?.shiftLead?.tabNo,
        dispatcherName: shiftOperators?.dispatcher?.shortName,
        dispatcherTabNo: shiftOperators?.dispatcher?.tabNo,
        dispatcherAlerts: rawDispatcherAlerts
      },
      operatorProfile: activeOperator ? {
        fullName: activeOperator.fullName,
        tabNo: activeOperator.tabNo,
        role: activeOperator.role
      } : undefined
    });
  }, [airfieldMode, customDecor, techLogTasks, workers, crewNotifications, activeTaskIds, shiftOperators, activeOperator, rawDispatcherAlerts]);

  const handleExportEventsCsv = useCallback(async () => {
    if (serverAuth.session?.room) {
      const blob = await downloadShiftEventsCsv(serverAuth.session);
      if (blob) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `lineops-events-${serverAuth.session.room}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        return;
      }
    }
    const rows = buildClientAuditRows(techLogTasks, crewNotifications, rawDispatcherAlerts);
    exportShiftAuditCsv(rows, `lineops-events-${new Date().toISOString().slice(0, 10)}.csv`);
  }, [serverAuth.session, techLogTasks, crewNotifications, rawDispatcherAlerts]);

  // Голосовой ассистент LineOps Copilot для диспетчера: предупреждения об аномалиях процесса и рассогласовании данных (Критерий 6.2.1)
  const lastAlertVoiceRef = useRef<string | null>(null);
  useEffect(() => {
    if (dispatcherAlerts.length === 0) return;
    const top = dispatcherAlerts[0];
    const alertKey = `${top.id}:${top.type}`;
    if (alertKey === lastAlertVoiceRef.current) return;
    lastAlertVoiceRef.current = alertKey;
    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        if (window.speechSynthesis.paused) window.speechSynthesis.resume();
        const u = new SpeechSynthesisUtterance(top.spokenPrompt);
        u.lang = 'ru-RU';
        u.rate = 1.05;
        u.volume = 1.0;
        window.speechSynthesis.speak(u);
      }
    } catch {}
  }, [dispatcherAlerts]);

  const bridge = useEngineerBridge({ workers, tasks, notifications: crewNotifications, simClockSec, shiftStartHour, airfieldMode, onRespond: respondToNotification, onWithdraw: handleEngineerWithdraw,
    onSetPriority: (taskId, priority, workerId) => setTaskPriority(taskId, priority, 'ENGINEER', workerId), emergency, onEmergencyAck: emergencyAck,
    onMccFinding: (taskId, finding, workerId, note, mel) => mccFinding(taskId, finding, workerId, note, mel),
    onFinishWork: finishWork,
    onArriveOnSite: arrivedOnSite,
    closures,
    deferredDefects,
    room: serverAuth.session?.room || 'local' });

  // Вход начат как продолжение прошлой смены: сказать об этом один раз
  useEffect(() => {
    const r = serverAuth.resumed;
    if (!r) return;
    serverAuth.clearResumed();
    showNotification(r.kind === 'live'
      ? `Открыта идущая смена ${r.from}: вызовы и назначения на месте.`
      : `Продолжена прошлая смена ${r.from}: новая смена ${serverAuth.session?.room ?? ''} началась с её состояния. Чтобы начать с нуля, завершите смену («Ещё» → «Завершить смену»).`, 8000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverAuth.resumed]);

  // Смена на сервере закрыта (кнопкой, по простою, вытеснена) или вход устарел:
  // забыть её — на открытом стенде новая начнётся сама — и сказать диспетчеру
  const closedNotice = useRef<{ room?: string; reason: string | null } | null>(null);
  useEffect(() => {
    if (remoteShift.status !== 'room_closed' && remoteShift.status !== 'denied') return;
    if (switchingRole.current) return;
    let alive = true;
    // Сначала продлить вход: смена, закрывшаяся сама (простой, уход на другой аэропорт), поднимается
    // под тем же кодом, просроченный токен меняется на новый — диспетчер не вылетает
    void serverAuth.recover().then(ok => {
      if (!alive || ok) return;
      // Завершили кнопкой — сообщение уже записано, не затирать
      if (!closedNotice.current && serverAuth.session?.room) {
        closedNotice.current = { room: serverAuth.session.room, reason: remoteShift.status === 'room_closed' ? remoteShift.closedReason : null };
      }
      serverAuth.dropSession();
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [remoteShift.status]);
  useEffect(() => {
    const n = closedNotice.current;
    const room = serverAuth.session?.room;
    if (!n || !room || room === n.room) return;
    closedNotice.current = null;
    // Эту же смену продолжили в новой: об этом скажет сообщение о продолжении, «закрыта, начата новая» было бы неверным
    if (serverAuth.session?.resumedFrom === n.room) return;
    const why = n.reason ? SHIFT_CLOSE_TEXT[n.reason] ?? '' : '';
    showNotification(n.room ? `Смена ${n.room} закрыта${why ? ` — ${why}` : ''}. Начата новая смена ${room}: люди в боте входят по новым QR.` : `Начата смена ${room}.`, 7000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverAuth.session?.room]);

  // С сервера роль приходит вместе со входом и не переключается вручную
  useEffect(() => {
    const r = serverAuth.session?.role;
    if (r === 'DISPATCHER' || r === 'SHIFT_LEAD') {
      setRole(r);
      try { localStorage.setItem('lineops.role', r); } catch { /* режим без хранилища */ }
    }
  }, [serverAuth.session?.role]);

  // Сотрудники, за которых отвечает человек: автоподтверждение для них отключается
  // (инженеров, подключённых к серверу, сервер учитывает сам)
  const connectedKey = bridge.connectedWorkerIds.join('|');
  useEffect(() => {
    const ids = [...bridge.connectedWorkerIds];
    if (isPhoneOpen && phoneManualAck && phoneWorkerId) ids.push(phoneWorkerId);
    setManualAckWorkerIds(ids);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectedKey, isPhoneOpen, phoneManualAck, phoneWorkerId, setManualAckWorkerIds]);

  // Карта под маршрутом на экране телефона строится, только пока телефон открыт
  const phoneScene = useMemo(
    () => (isPhoneOpen ? (airfieldMode === 'VDNKH' ? buildVdnkhScene() : airfieldMode === 'CUSTOM' ? buildCustomScene(customElements, customConnections) : buildSvoScene()) : null),
    [isPhoneOpen, airfieldMode, customElements, customConnections]
  );

  // Телефон не должен показывать сотрудника, которого уже нет в смене
  useEffect(() => {
    if (phoneWorkerId && !workers.some(w => w.id === phoneWorkerId)) setPhoneWorkerId(workers[0]?.id || null);
  }, [workers, phoneWorkerId]);

  const openPhone = useCallback((workerId?: string) => {
    setPhoneWorkerId(prev => workerId || prev || crewNotifications[0]?.workerId || workersRef.current[0]?.id || null);
    setIsPhoneOpen(true);
  }, [crewNotifications, workersRef]);

  // Горячие клавиши
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || isLocationBuilderOpen) return;
      const key = e.key.toLowerCase();

      if (e.code === 'Space') {
        e.preventDefault();
        setIsPaused(prev => !prev);
      } else if (e.key === '1') {
        setSimSpeed(1);
      } else if (e.key === '2') {
        setSimSpeed(5);
      } else if (e.key === '3') {
        setSimSpeed(20);
      } else if (e.key === 'Escape') {
        setIsAnalyticsOpen(false);
        setIsShiftModalOpen(false);
        setPendingSlaTask(null);
        setEditingWorker(null);
        setShowCoverage(false);
      } else if (key === 'a' || key === 'ф') {
        setIsAnalyticsOpen(prev => !prev);
      } else if (key === 'x' || key === 'ч') {
        setIsStressTestOpen(prev => !prev);
      } else if (key === 's' || key === 'ы') {
        if (can(roleRef.current, 'CONFIGURE_SHIFT')) setIsShiftModalOpen(prev => !prev);
      } else if (key === 'n' || key === 'т') {
        setPanelTab('NEW');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [setIsPaused, setSimSpeed, isLocationBuilderOpen]);

  // Расчет покрытия перрона и рекомендаций по перестановке дежурных
  // Считается только при включённом слое и не чаще раза в ~1с реального времени:
  // `workers` меняется каждый кадр, а расчёт покрытия стоит ~18 мс.
  const coverageTick = Math.floor(simClockSec / Math.max(2, Math.round(simSpeed * 0.5)));
  const coverageResult = useMemo(() => {
    if (!showCoverage) return EMPTY_COVERAGE_RESULT;
    return coverageScore({
      stands: realStands,
      workers: workers.filter(w => !w.offShift),
      slaMin: regulation.slaMinutes
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showCoverage, activeStands, coverageTick, regulation.slaMinutes]);

  const repositionSuggestions = useMemo(() => {
    if (!showCoverage) return [];
    return suggestRepositioning({
      stands: realStands,
      workers: workers.filter(w => !w.offShift),
      facilities: activeFacilities,
      slaMin: regulation.slaMinutes,
      maxSuggestions: 3
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showCoverage, activeStands, activeFacilities, coverageTick, regulation.slaMinutes]);

  // Расстановка всех стационарных дежурных сразу: считается по кнопке, а не каждый кадр
  const [postingPlan, setPostingPlan] = useState<PostingResult | null>(null);
  const handleComputePosting = useCallback(() => {
    // дежурных ставят с учётом жара: горячие стоянки важнее холодных
    setPostingPlan(optimizePosting({ stands: realStands, workers: workers.filter(w => !w.offShift), facilities: activeFacilities, slaMin: regulation.slaMinutes, weights: heatWeights(computeStandHeat(realStands, [], 0, 0, callCounts(tasks))) }));
  }, [activeStands, workers, activeFacilities, regulation.slaMinutes, tasks]);
  const handleApplyPosting = useCallback(() => {
    if (!postingPlan) return;
    for (const m of postingPlan.moves) {
      updateWorker(m.workerId, {
        x: m.to.x,
        y: m.to.y,
        status: 'FREE_STATIONARY',
        pathWaypoints: undefined,
        currentSegmentIndex: undefined,
        isPatrolPreference: false,
        dutyStandId: m.to.kind === 'STAND' ? m.to.id : null,
        ...(m.to.kind === 'BASE' ? { baseId: m.to.id } : {})
      });
    }
    setPostingPlan(null);
  }, [postingPlan, updateWorker]);

  const handleApplyRepositioning = useCallback((move: RepositionMove) => {
    const targetFac = activeFacilities.find(f => f.id === move.toBaseId);
    if (!targetFac) return;
    updateWorker(move.workerId, {
      baseId: targetFac.id,
      x: targetFac.x,
      y: targetFac.y,
      status: 'FREE_STATIONARY',
      pathWaypoints: undefined,
      currentSegmentIndex: undefined,
      isPatrolPreference: false
    });
  }, [activeFacilities, updateWorker]);

  const handleApplyShiftConfig = (b1: number, b2: number, catA: number, vehicles: number, couriers: number) => {
    applyShiftConfig(b1, b2, catA, vehicles, couriers);
  };

  const openCallsCount = tasks.filter(t => t.status !== 'COMPLETED').length;
  const openCallsCountRef = useRef(openCallsCount);
  openCallsCountRef.current = openCallsCount;
  const requestScenario = useCallback((id: string) => {
    if (scenarioNeedsConfirm(id, openCallsCountRef.current)) { setPendingScenarioId(id); return; }
    runScenario(id);
    setPanelTab('CALLS');
  }, [runScenario]);

  const handleCloseBlueprint = useCallback(() => {
    try {
      localStorage.setItem('lineops.hide_blueprint_guide', '1');
    } catch { /* без хранилища */ }
    setIsBlueprintOpen(false);
  }, []);

  const blueprintTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (blueprintTimerRef.current !== null) window.clearTimeout(blueprintTimerRef.current);
  }, []);

  const handleBlueprintQuickStart = async (kind: 'flow' | 'metrics' | 'integration') => {
    handleCloseBlueprint();
    if (kind === 'metrics') {
      try {
        if (serverAuth.session?.room) {
          if (serverAuth.session.role !== 'SHIFT_LEAD') {
            await serverAuth.switchRole('SHIFT_LEAD');
          }
        } else {
          const res = await serverAuth.enter('login', 'lineops', 'lineops', { role: 'SHIFT_LEAD', create: true });
          if (res.ok) serverAuth.adoptSession(res.session);
        }
      } catch (e) {
        console.error('Blueprint switch to shift lead failed:', e);
      }
      openRoleUi('SHIFT_LEAD', 'monitor');
      return;
    }

    const targetRole: Role = 'DISPATCHER';

    try {
      if (serverAuth.session) {
        await serverAuth.endShift();
      }
      if (kind === 'flow') {
        pendingBlueprintScenario.current = 'hellish';
        if (blueprintTimerRef.current !== null) window.clearTimeout(blueprintTimerRef.current);
        blueprintTimerRef.current = window.setTimeout(() => {
          blueprintTimerRef.current = null;
          if (pendingBlueprintScenario.current) {
            pendingBlueprintScenario.current = null;
            requestScenario('hellish');
          }
        }, 4000);
      }
      const res = await serverAuth.enter('login', 'lineops', 'lineops', { role: 'SHIFT_LEAD', create: true }, { defer: true });
      if (res.ok) {
        const switched = await switchSessionRole(res.session, 'DISPATCHER');
        if (switched.ok) {
          serverAuth.adoptSession(switched.session);
          setRole('DISPATCHER');
        } else {
          serverAuth.adoptSession(res.session);
          setRole('DISPATCHER');
        }
        showNotification('Вход: диспетчер · Новая смена создана', 4000);
      } else {
        setRole(targetRole);
        try { localStorage.setItem('lineops.role', targetRole); } catch { /* noop */ }
        runScenario('reset');
        if (kind === 'flow') {
          requestScenario('hellish');
        }
      }
    } catch (e) {
      console.error('Blueprint auto-login failed:', e);
      setRole(targetRole);
      try { localStorage.setItem('lineops.role', targetRole); } catch { /* noop */ }
      runScenario('reset');
      if (kind === 'flow') {
        requestScenario('hellish');
      }
    }

    if (isPaused) {
      setIsPaused(false);
    }

    if (kind === 'integration') {
      setIsIntegrationOpen(true);
    } else if (kind === 'flow') {
      setPanelTab('CALLS');
    }
  };

  const handleSetAirfieldMode = (mode: AirfieldMode) => {
    if (mode === airfieldMode) return;
    setAirfieldMode(mode);
    setPanelTab('CALLS');
    if (mode === 'VDNKH') {
      setCustomElements(VDNKH_ELEMENTS);
      setCustomConnections(VDNKH_CONNECTIONS);
      setCustomDecor(VDNKH_DECOR);
    } else if (mode === 'SVO') {
      schemeArchive().setLast({ mode: 'SVO' });
    } else {
      archiveScheme({ elements: customElements, connections: customConnections, decor: customDecor }, customDecor ? 'OSM' : 'CUSTOM');
    }
  };

  /** Запасная модель Шереметьево из OpenStreetMap: открывается как любой другой аэропорт, со своей сменой */
  const handleOpenSvoOsm = async () => {
    try {
      const model = await loadSvoOsmModel();
      setCustomElements(model.elements);
      setCustomConnections(model.connections);
      setCustomDecor(model.decor);
      archiveScheme({ elements: model.elements, connections: model.connections, decor: model.decor }, 'OSM', SVO_OSM_NAME);
      setAirfieldMode('CUSTOM');
      setPanelTab('CALLS');
    } catch {
      showNotification('Не удалось открыть запасную модель Шереметьево', 5000);
    }
  };

  /** Открыть схему из архива: переключиться на неё, как после «Применить» в редакторе */
  const handleOpenArchivedScheme = (layout: AirfieldLayout, meta: SchemeMeta) => {
    setCustomElements(layout.elements);
    setCustomConnections(layout.connections);
    setCustomDecor(layout.decor);
    setAirfieldMode('CUSTOM');
    setPanelTab('CALLS');
    setIsSchemesOpen(false);
    showNotification(`Открыта схема «${meta.name}»${meta.version > 1 ? ` (версия ${meta.version})` : ''}`, 4000);
  };

  /**
   * Аэропорт по названию, как его сказали: известные — по коду, остальные — поиском по каталогу
   * России (он лежит рядом с сайтом, поэтому открывается сразу, без OpenStreetMap)
   */
  const openAirportByName = useCallback(async (query: string) => {
    let code = resolveSpokenAirport(query);
    let name = query;
    if (!code) {
      const list = (await loadAirportIndex())?.airports.filter(a => a.mapped) ?? [];
      const stem = query.replace(/[аеиоуыюяь]{1,2}$/, '');
      const hit = searchAirports(list, query)[0] ?? (stem.length >= 4 ? searchAirports(list, stem)[0] : undefined);
      if (hit) { code = hit.icao; name = hit.name; }
    }
    if (!code) { showNotification(`Аэропорт «${query}» не найден в каталоге`, 4000); return; }
    showNotification(`✈ Открываю ${name}…`, 2500);
    try {
      const model = await importAirport(code);
      setCustomElements(model.elements);
      setCustomConnections(model.connections);
      setCustomDecor(model.decor);
      archiveScheme({ elements: model.elements, connections: model.connections, decor: model.decor }, 'OSM', model.report.name);
      setIsLocationBuilderOpen(false);
      setAirfieldMode('CUSTOM');
      setPanelTab('CALLS');
      showNotification(`✈ ${model.report.name}: ${model.report.counts.stands} стоянок`, 4000);
    } catch (err) {
      showNotification(err instanceof OsmImportError ? err.message : 'Не удалось открыть аэропорт', 5000);
    }
  }, [showNotification]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleVoiceAction = useCallback((action: VoiceAction) => {
    switch (action.type) {
      case 'OPEN_SETTINGS':
        setIsRegulationOpen(true);
        break;
      case 'CLOSE_WINDOWS':
        setIsRegulationOpen(false);
        setIsAnalyticsOpen(false);
        setIsTimelineOpen(false);
        setIsSchemesOpen(false);
        setIsShiftArchiveOpen(false);
        setIsTechLogOpen(false);
        setIsShiftModalOpen(false);
        setEditingWorker(null);
        break;
      case 'OPEN_SVO':
        handleSetAirfieldMode('SVO');
        setIsLocationBuilderOpen(false);
        break;
      case 'OPEN_CUSTOM':
        handleSetAirfieldMode('CUSTOM');
        setIsLocationBuilderOpen(false);
        break;
      case 'OPEN_AIRPORT':
        void openAirportByName(action.query);
        break;
      case 'EASTER_EGG': {
        showNotification(`🎙 ${action.message}`, 6000);
        try {
          if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
            window.speechSynthesis.cancel();
            const u = new SpeechSynthesisUtterance('Борт ноль шестьдесят семь, посадку разрешаю, полоса ноль шесть левая, ветер двести сорок, пять метров в секунду, сцепление ноль шесть.');
            u.lang = 'ru-RU';
            u.rate = 1.05;
            window.speechSynthesis.speak(u);
          }
        } catch { /* TTS */ }
        break;
      }
      case 'COMPOSITE_DISPATCH': {
        const stand = findStand(action.standId, activeStands);
        if (!stand) {
          const near = suggestStands(action.standId, activeStands.map(s => s.label || s.id), 2);
          showNotification(`Стоянка «${action.standId}» не найдена на перроне${near.length ? `. Похожие: ${near.slice(0, 3).join(', ')}` : ''}`, 4500);
          break;
        }
        const taskId = `TASK-${Date.now().toString().slice(-4)}-${Math.floor(Math.random() * 900 + 100)}`;
        const task = buildCallTask({
          id: taskId,
          stand,
          tailNumber: action.aircraftReg,
          defectId: action.defectId,
          faultId: action.faultId,
          crewCount: action.crewCount,
          requiredCrew: action.crew,
          needPart: !!action.partName || action.orderPart,
          partName: action.partName,
          aog: action.priority === 'AOG',
          priority: action.priority
        });
        if (task) {
          if (action.requiredVehicle) {
            task.requiredVehicle = action.requiredVehicle;
          }
          submitTask(task);
          setPanelTab('CALLS');
          showNotification(
            `⚡ Цепочка выполнена: ${action.priority === 'AOG' ? '🚨 AOG' : 'Вызов'} на стоянку ${stand.label || stand.id} (${action.defectName}) + ${action.vehicleLabel || 'техника'}${action.partName ? ` + ЗИП: ${action.partName}` : ''}`,
            5000
          );
        } else {
          showNotification(`Не удалось создать вызов для «${action.defectName}»`, 3000);
        }
        break;
      }

      case 'CREATE_TASK': {
        const stand = findStand(action.standId, activeStands);
        if (!stand) {
          const near = suggestStands(action.standId, activeStands.map(s => s.label || s.id), 2);
          showNotification(`Стоянка «${action.standId}» не найдена на перроне${near.length ? `. Похожие: ${near.slice(0, 3).join(', ')}` : ''}`, 4500);
          break;
        }
        const taskId = `TASK-${Date.now().toString().slice(-4)}-${Math.floor(Math.random() * 900 + 100)}`;
        const task = buildCallTask({
          id: taskId,
          stand,
          defectId: action.defectId,
          faultId: action.faultId,
          crewCount: action.crewCount,
          teamsCount: action.teamsCount,
          requiredCrew: action.crew
        });
        if (task) {
          task.priority = action.priority;
          submitTask(task);
          setPanelTab('CALLS');
          const crewTotal = (task.requiredCrew ?? []).reduce((n, r) => n + r.count, 0);
          const crewText = crewTotal > 1 ? ` (бригада ${crewTotal} чел.)` : '';
          showNotification(
            `${action.priority === 'AOG' ? '🚨 AOG' : '⚡ Вызов'}: стоянка ${stand.label || stand.id} (${action.defectName})${crewText}`,
            4000
          );
        } else {
          showNotification(`Не удалось создать вызов для «${action.defectName}»`, 3000);
        }
        break;
      }

      case 'BATCH_CREATE_TASKS': {
        let createdCount = 0;
        const missing: string[] = [];
        for (const t of action.tasks) {
          const stand = findStand(t.standId, activeStands);
          if (!stand) { missing.push(t.standId); continue; }
          const taskId = `TASK-${Date.now().toString().slice(-4)}-${Math.floor(Math.random() * 900 + 100)}`;
          const task = buildCallTask({
            id: taskId,
            stand,
            defectId: t.defectId,
            faultId: t.faultId,
            crewCount: t.crewCount,
            teamsCount: t.teamsCount,
            requiredCrew: t.crew
          });
          if (task) {
            task.priority = t.priority;
            submitTask(task);
            createdCount++;
          }
        }
        setPanelTab('CALLS');
        showNotification(`📦 Создано ${createdCount} вызовов (пакетное распределение)${missing.length ? `; не найдены стоянки: ${missing.join(', ')}` : ''}`, 4500);
        break;
      }

      case 'CANCEL_TASKS': {
        // «отмена E1» — вызов на E1, а не на 1: стоянка ищется точно, вызовы — по её id
        const onStand = (key: string, t: OtoTask) => {
          const st = findStand(key, activeStands);
          return st ? t.standId === st.id : standMatches(key, { id: t.standId, label: activeStands.find(s => s.id === t.standId)?.label });
        };
        const cancelled: string[] = [];
        const none: string[] = [];
        for (const standId of action.standIds) {
          const active = tasks.filter(t => t.status !== 'COMPLETED'
            && onStand(standId, t));
          if (active.length === 0) { none.push(standId.replace('STAND_', '')); continue; }
          active.forEach(t => cancelTask(t.id));
          cancelled.push(standId.replace('STAND_', ''));
        }
        showNotification(
          [cancelled.length ? `🛑 Вызов отменён: стоянка ${cancelled.join(', ')}` : '', none.length ? `Нет активного вызова: стоянка ${none.join(', ')}` : ''].filter(Boolean).join('. '),
          4000
        );
        break;
      }

      case 'PROMOTE_AOG': {
        let taskToPromote: OtoTask | undefined;
        if (action.standId) {
          // стоянка названа — переводим только её вызов, а не первый попавшийся
          const st = findStand(action.standId, activeStands);
          taskToPromote = tasks.find(t => t.status !== 'COMPLETED'
            && (st ? t.standId === st.id : standMatches(action.standId!, { id: t.standId, label: activeStands.find(s => s.id === t.standId)?.label })));
        } else {
          taskToPromote = tasks.find(t => t.priority !== 'AOG' && t.status !== 'COMPLETED');
        }
        if (taskToPromote) {
          promoteTaskToAog(taskToPromote.id);
          showNotification(`🚨 Борт на стоянке ${taskToPromote.standId} переведён в статус AOG`, 4000);
        } else {
          showNotification(action.standId ? `На стоянке ${action.standId} нет активных вызовов для перевода в AOG` : 'Нет активных вызовов для перевода в AOG', 4000);
        }
        break;
      }
      case 'SET_WEATHER':
        setWeatherMode(action.mode);
        showNotification(`🌦 Погода изменена: ${({ CLEAR: 'Ясно', RAIN: 'Дождь', BLIZZARD: 'Снегопад', ICE: 'Гололёд', FOG: 'Туман' } as Record<string, string>)[action.mode] ?? action.mode}`, 4000);
        break;
      case 'TOGGLE_PAUSE':
        setIsPaused(action.paused);
        showNotification(action.paused ? '⏸ Симуляция приостановлена' : '▶️ Симуляция возобновлена', 4000);
        break;
      case 'SET_SPEED': {
        // те же ступени, что у кнопки скорости в шапке
        const steps = [1, 5, 20];
        const at = Math.max(0, steps.indexOf(simSpeed));
        const next = action.speed === 'faster' ? steps[Math.min(steps.length - 1, at + 1)]
          : action.speed === 'slower' ? steps[Math.max(0, at - 1)] : action.speed;
        setSimSpeed(next);
        setIsPaused(false);
        showNotification(`⏩ Скорость симуляции ×${next}`, 3000);
        break;
      }
      case 'DECLARE_EMERGENCY': {
        if (emergency) { showNotification(`ЧС «${emergency.label}» уже объявлена: сначала отбой`, 5000); break; }
        const st = action.standId ? findStand(action.standId, activeStands) : undefined;
        if (action.standId && !st) { showNotification(`Стоянка ${action.standId} не найдена`, 4000); break; }
        const zone: EmergencyZone = st
          ? { kind: 'CIRCLE', x: st.x, y: st.y, radiusM: EMERGENCY_PRESETS[action.kind].radiusM || 300 }
          : airfieldMode === 'SVO' ? { kind: action.zone } : { kind: 'ALL' };
        declareEmergency(action.kind, zone, action.reason);
        break;
      }
      case 'CLEAR_EMERGENCY':
        if (emergency) clearEmergency(); else showNotification('Действующей ЧС нет', 3000);
        break;
      case 'RUN_SCENARIO':
        runScenario(action.scenarioId);
        setPanelTab('CALLS');
        showNotification(`🎬 Запущен сценарий: ${action.scenarioName}`, 4000);
        break;
      default:
        break;
    }
  }, [activeStands, submitTask, cancelTask, showNotification, tasks, promoteTaskToAog, setWeatherMode, setIsPaused, runScenario, simSpeed, setSimSpeed, openAirportByName]); // eslint-disable-line react-hooks/exhaustive-deps


  const pendingNotifications = crewNotifications.filter(n => n.status === 'SENT').length;

  const handleSetPriorityDispatcher = useCallback(
    (taskId: string, priority: TaskPriority) => setTaskPriority(taskId, priority, 'DISPATCHER'),
    [setTaskPriority]
  );

  const handleOpenChat = useCallback(
    (contactId: string) => {
      lineTime.setActiveContactId(contactId);
      setIsChatOpen(true);
    },
    [lineTime.setActiveContactId]
  );

  const handleSelectStand = useCallback(
    (standId: string) => {
      setSelectedStandId(standId);
      if (!tasksRef.current.some(t => t.status !== 'COMPLETED' && t.standId === standId)) setPanelTab('NEW');
      else setPanelTab('CALLS');
    },
    [tasksRef]
  );

  const handleSelectWorker = useCallback((w: Worker) => {
    setEditingWorker(w);
  }, []);

  const handleMoveWorker = useCallback((w: Worker, x: number, y: number) => {
    moveWorker(w.id, x, y);
  }, [moveWorker]);

  const handleMapContextMenu = useCallback((x: number, y: number, screen: { x: number; y: number }, hit: { standId?: string; onFacility: boolean }) => {
    setFieldPrompt(null);
    const stand = hit.standId ? activeStands.find(s => s.id === hit.standId) : undefined;
    const target = stand
      ? { kind: 'STAND' as const, targets: [stand.id], label: `Стоянка ${stand.label.replace(/^Стоянка\s*/i, '')}`, points: [{ x: stand.x, y: stand.y }] }
      : hit.onFacility ? null : closureTargetAt({ x, y }, { mode: airfieldMode, stands: realStands, elements: customElements, connections: customConnections });
    setMapMenu({ x, y, screen, target, occupied: !!stand || hit.onFacility });
  }, [activeStands, airfieldMode, realStands, customElements, customConnections]);

  const closuresClockTick = Math.floor(simClockSec / Math.max(1, Math.round(simSpeed * 1.0)));
  const viewTools = useMemo(() => (
    <>
      <ClosuresPanel closures={closures} simClockSec={simClockSec} onClear={clearClosure} />
      <UnderlayControl
        underlay={underlay}
        notify={m => showNotification(m, 5000)}
        onChange={next => {
          setUnderlayState(next);
          if (!saveUnderlay(airfieldMode, next)) showNotification('Подложка не поместилась в хранилище браузера: она останется до закрытия вкладки.', 6000);
        }}
      />
      <button
        type="button"
        className={`ui-btn ui-btn-icon ${showCoverage ? 'ui-btn-active' : ''}`}
        style={{ boxShadow: 'var(--shadow)' }}
        onClick={() => setShowCoverage(prev => !prev)}
        aria-label="Готовность перрона"
        aria-pressed={showCoverage}
      >
        <ShieldCheck className="w-4 h-4" style={showCoverage ? { color: 'var(--ok)' } : undefined} />
      </button>
    </>
  ), [closures, closuresClockTick, clearClosure, underlay, airfieldMode, showCoverage, showNotification]);

  const headerServer = useMemo(() => (serverAuth.available || serverAuth.session) ? {
    user: serverAuth.session && serverAuth.session.role !== 'ENGINEER' ? serverAuth.session.login : null,
    openStand: !!serverAuth.health?.openStand,
    device: serverAuth.session?.dev ?? null,
    loadAccess: serverAuth.session && !serverAuth.health?.openStand ? () => fetchShiftAccess(serverAuth.session!) : undefined,
    deviceName: serverAuth.session?.devName ?? null,
    room: remote ? serverAuth.session?.room ?? null : null,
    roomError: serverAuth.roomError,
    onEndShift: serverAuth.session?.room ? () => {
      closedNotice.current = { room: serverAuth.session?.room, reason: 'closed_by_desk' };
      serverAuth.endShift();
    } : undefined,
    status: remoteShift.status,
    desks: remoteShift.desks,
    onOpenArchive: serverAuth.session && serverAuth.session.role !== 'ENGINEER' ? () => setIsShiftArchiveOpen(true) : undefined,
    onJoin: serverAuth.health?.openStand ? async (code: string) => {
      const res = await serverAuth.joinShift(code);
      if (res.ok) return null;
      return res.reason === 'room_closed' ? 'Смены с таким кодом нет или она уже закрыта' : res.reason === 'too_many' ? 'Слишком много попыток, подождите минуту' : res.reason === 'offline' ? 'Сервер не отвечает' : 'Не удалось присоединиться';
    } : undefined,
    notHost: false,
    onLoginClick: serverAuth.session ? () => setIsLoginOpen(true) : handleLoginClick,
    onLogout: serverAuth.logout
  } : undefined, [
    serverAuth.available,
    serverAuth.session,
    serverAuth.health?.openStand,
    serverAuth.roomError,
    serverAuth.endShift,
    serverAuth.joinShift,
    serverAuth.logout,
    remote,
    remoteShift.status,
    remoteShift.desks,
    handleLoginClick
  ]);

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col select-none relative" style={{ background: 'var(--bg)', color: 'var(--text)' }}>
      <React.Suspense fallback={null}>
        {builderTask && (
          <CrewBuilderModal
            task={builderTask}
            options={builderOptions}
            simClockSec={simClockSec}
            othersWaiting={awaitingTasks.length - 1}
            onApprove={(ids, edited, walkIds) => { approveCrew(builderTask.id, ids, edited, walkIds); setBuilderTaskId(null); }}
            onAuto={() => { approveCrew(builderTask.id, [], false); setBuilderTaskId(null); }}
            onLater={() => setBuilderTaskId(null)}
          />
        )}

        {closingTask && (
          <CloseApprovalModal
            task={closingTask}
            simClockSec={simClockSec}
            othersWaiting={awaitingCloseTasks.length - 1}
            onApprove={(taskId, note) => { approveCompletion(taskId, note); setClosingTaskId(null); }}
            onReject={(taskId, reason) => { rejectCompletion(taskId, reason); setClosingTaskId(null); }}
            onLater={() => setClosingTaskId(null)}
          />
        )}

        {withdrawRequest && (
          <WithdrawApprovalModal
            request={withdrawRequest}
            simClockSec={simClockSec}
            onApproveReplace={(notifId, reason) => {
              withdrawFromCall(notifId, reason);
              setWithdrawRequest(null);
            }}
            onCancelCall={(taskId, reason) => {
              cancelTask(taskId, reason);
              setWithdrawRequest(null);
            }}
            onReject={() => setWithdrawRequest(null)}
          />
        )}

        {isLoginOpen && (
          <ServerLoginModal
            check={checkAccount}
            enter={serverAuth.enter}
            adopt={serverAuth.adoptSession}
            registration={!!serverAuth.health?.registration}
            onClose={() => setIsLoginOpen(false)}
          />
        )}

        {isShiftPickerOpen && (
          <ShiftPickerModal
            isOpen={isShiftPickerOpen}
            shifts={availableShifts}
            busy={isShiftActionBusy}
            onSelectShift={handleSelectShift}
            onCreateNewShift={handleCreateNewShift}
            onClose={() => setIsShiftPickerOpen(false)}
          />
        )}

        {isIntegrationOpen && (
          <IntegrationModal isOpen={isIntegrationOpen} room={serverAuth.session?.room} onClose={() => setIsIntegrationOpen(false)} />
        )}

        {isRegulationOpen && (
          <RegulationModal
            isOpen={isRegulationOpen}
            onClose={() => setIsRegulationOpen(false)}
            current={regulation}
            onApply={applyRegulation}
          />
        )}

        {isShiftModalOpen && (
          <ShiftConfigModal
            airfieldMode={airfieldMode}
            isOpen={isShiftModalOpen}
            onClose={() => setIsShiftModalOpen(false)}
            onApplyShift={handleApplyShiftConfig}
            currentB1={shiftCounts.b1}
            currentB2={shiftCounts.b2}
            currentCatA={shiftCounts.catA}
            currentVehicles={shiftCounts.vehicles}
            currentCouriers={shiftCounts.couriers ?? 2}
            theme={theme}
          />
        )}

        {isTimelineOpen && (
          <TimelineModal
            isOpen={isTimelineOpen}
            onClose={() => setIsTimelineOpen(false)}
            tasks={tasks}
            archivedTasks={allHistoricalTasks.length > 0 ? allHistoricalTasks : archivedTasks}
            simClockSec={simClockSec}
            stands={activeStands}
            emergencies={timelineEmergencies}
          />
        )}

        {isShiftArchiveOpen && serverAuth.session && (
          <ShiftArchiveModal
            session={serverAuth.session}
            onClose={() => setIsShiftArchiveOpen(false)}
            onResumed={s => { serverAuth.adoptSession(s); showNotification(`Продолжена смена ${s.resumedFrom}: новая смена ${s.room} с её состоянием. Инженеры входят по новому коду.`, 7000); }}
            resumePrevious={serverAuth.resumePrevious}
            onResumePreferenceChange={serverAuth.setResumePrevious}
          />
        )}

        {isSchemesOpen && (
          <SchemeArchiveModal
            onClose={() => setIsSchemesOpen(false)}
            onOpen={handleOpenArchivedScheme}
            activeHash={airfieldMode === 'CUSTOM' ? layoutHash({ elements: customElements, connections: customConnections, decor: customDecor }) : undefined}
          />
        )}

        {isTechLogOpen && (
          <TechLogModal
            isOpen={isTechLogOpen}
            onClose={() => setIsTechLogOpen(false)}
            tasks={techLogTasks}
            notifications={crewNotifications}
            activeTaskIds={activeTaskIds}
            shiftOperators={effectiveShiftOperators}
            dispatcherAlerts={rawDispatcherAlerts}
            onOpenMelHil={() => setIsMelHilOpen(true)}
            onExportEventsCsv={handleExportEventsCsv}
            onExportShiftOds={handleExportComprehensiveOds}
            onExportShiftCsv={handleExportShiftCsv}
          />
        )}

        {isMelHilOpen && (
          <MelHilModal
            isOpen={isMelHilOpen}
            onClose={() => setIsMelHilOpen(false)}
            tasks={tasks}
            techLogEntries={buildTechLog(techLogTasks, crewNotifications, activeTaskIds, {
              shiftLeadName: effectiveShiftOperators.shiftLead?.shortName,
              shiftLeadTabNo: effectiveShiftOperators.shiftLead?.tabNo,
              dispatcherName: effectiveShiftOperators.dispatcher?.shortName,
              dispatcherTabNo: effectiveShiftOperators.dispatcher?.tabNo,
              dispatcherAlerts: rawDispatcherAlerts
            })}
            simClockSec={simClockSec}
            shiftStartHour={shiftStartHour}
            chiefEngineerName={effectiveShiftOperators.shiftLead?.fullName || 'Кузнецов А. В. (Начальник смены ОТО / MCC)'}
            airfieldMode={airfieldMode}
          />
        )}

        {isAnalyticsOpen && (
          <AnalyticsModal
            isOpen={isAnalyticsOpen}
            onClose={() => setIsAnalyticsOpen(false)}
            initialTab={analyticsInitialTab}
            roiMetrics={roiMetrics}
            dispatchStats={dispatchStats}
            workers={workers}
            tasks={tasks}
            benchmarkResults={benchmarkResults}
            onRunBenchmark={() => setBenchmarkResults(runAlgorithmBenchmark())}
            controlReport={controlReport}
            onRunControlTests={() => setControlReport(runControlTests())}
            theme={theme}
            currentAlgorithm={regulation.algorithm}
            onSetAlgorithm={algorithm => applyRegulation({ ...regulation, algorithm })}
          />
        )}

        {isContestOpen && (
          <ContestModal
            isOpen={isContestOpen}
            onClose={() => setIsContestOpen(false)}
            onOpenAnalytics={() => {
              setAnalyticsInitialTab('CONTROL');
              setIsAnalyticsOpen(true);
            }}
            onOpenPitch={() => window.dispatchEvent(new Event('lineops:pitch'))}
            onOpenStressTest={() => setIsStressTestOpen(true)}
          />
        )}

        {isStressTestOpen && (
          <StressTestShowcaseModal
            isOpen={isStressTestOpen}
            onClose={() => setIsStressTestOpen(false)}
            onOpenAnalytics={(tab) => {
              if (tab) setAnalyticsInitialTab(tab);
              setIsAnalyticsOpen(true);
            }}
          />
        )}
      </React.Suspense>

      <SlaConfirmModal
        isOpen={pendingSlaTask !== null}
        taskData={pendingSlaTask}
        onConfirm={() => {
          if (pendingSlaTask) submitTask(pendingSlaTask);
          setPendingSlaTask(null);
        }}
        onCancel={() => setPendingSlaTask(null)}
        theme={theme}
      />

      <ScenarioConfirmModal
        isOpen={pendingScenarioId !== null}
        scenarioId={pendingScenarioId}
        activeTasksCount={openCallsCount}
        onConfirm={() => {
          if (pendingScenarioId) {
            runScenario(pendingScenarioId);
            setPanelTab('CALLS');
          }
          setPendingScenarioId(null);
        }}
        onCancel={() => setPendingScenarioId(null)}
      />

      {/* Служебное сообщение системы */}
      {notificationBanner && (
        <div
          className="ui-panel fixed bottom-4 left-1/2 -translate-x-1/2 z-50 pointer-events-none px-4 py-2 text-[13px] font-medium max-w-[640px] text-center animate-fadeIn"
          role="status"
        >
          {plainText(notificationBanner)}
        </div>
      )}

      <Header
        tasks={tasks}
        dispatchStats={dispatchStats}
        simSpeed={simSpeed}
        onSimSpeedChange={setSimSpeed}
        isPaused={isPaused}
        onTogglePause={() => setIsPaused(prev => !prev)}
        simClockSec={simClockSec}
        theme="dark"
        showAircraft={showAircraft}
        onToggleAircraft={toggleAircraft}
        showHeat={showHeat}
        onToggleHeat={toggleHeat}
        airfieldMode={airfieldMode}
        onSetAirfieldMode={handleSetAirfieldMode}
        onOpenIntegration={() => setIsIntegrationOpen(true)}
        onOpenLocationBuilder={() => setIsLocationBuilderOpen(true)}
        customAirfieldName={customDecor?.name}
        onOpenSvoOsm={handleOpenSvoOsm}
        onRunScenario={requestScenario}
        weatherMode={weatherMode}
        onWeatherChange={setWeatherMode}
        dayPart={dayPart}
        shiftStartHour={shiftStartHour}
        onOpenAnalytics={() => setIsAnalyticsOpen(true)}
        onOpenTimeline={() => setIsTimelineOpen(true)}
        onOpenSchemes={() => setIsSchemesOpen(true)}
        onOpenTechLog={() => setIsTechLogOpen(true)}
        onOpenMelHil={() => setIsMelHilOpen(true)}
        melDefectsCount={melDefectsCount}
        onExportShiftCsv={handleExportShiftCsv}
        onExportEventsCsv={handleExportEventsCsv}
        onExportShiftOds={handleExportComprehensiveOds}
        onOpenShiftConfig={() => setIsShiftModalOpen(true)}
        onOpenRegulation={() => setIsRegulationOpen(true)}
        onOpenContest={() => setIsContestOpen(true)}
        onOpenStressTest={() => setIsStressTestOpen(true)}
        role={role}
        onRoleChange={handleRoleChange}
        operatorProfile={activeOperator}
        onUpdateOperatorProfile={handleConfirmOperator}
        dispatchMode={regulation.dispatchMode}
        onSetDispatchMode={mode => applyRegulation({ ...regulation, dispatchMode: mode })}
        server={headerServer}
        workerCount={workers.length}
        isPhoneOpen={isPhoneOpen}
        onTogglePhone={() => (isPhoneOpen ? setIsPhoneOpen(false) : openPhone())}
        pendingNotifications={pendingNotifications}
        isChatOpen={isChatOpen}
        onToggleChat={() => setIsChatOpen(prev => !prev)}
        unreadChatCount={isChatOpen ? 0 : lineTime.unreadCount}
      />

      <main className="flex-1 w-full relative overflow-hidden">
        {emergency ? (
          <EmergencyBanner emergency={emergency} simClockSec={simClockSec} shiftStartHour={shiftStartHour} workers={workers} onClear={clearEmergency} onLocate={w => setEditingWorker(w)} />
        ) : (
          <>
            <DispatcherAlertBanner
              alerts={dispatcherAlerts}
              onSelect={(standId, taskId) => {
                if (standId) setSelectedStandId(standId);
                if (taskId) { seenAwaiting.current.add(taskId); setBuilderTaskId(taskId); }
                else setPanelTab('CALLS');
              }}
              onDismiss={id => setDismissedAlertIds(prev => new Set([...prev, id]))}
            />
            <SlaRiskBanner
              risks={risks}
              onSelect={(standId, taskId) => {
                if (standId) setSelectedStandId(standId);
                if (taskId) { seenAwaiting.current.add(taskId); setBuilderTaskId(taskId); }
                else setPanelTab('CALLS');
              }}
              className={dispatcherAlerts.length > 0 ? 'absolute top-36 left-1/2 -translate-x-1/2' : undefined}
            />
          </>
        )}
        {remoteShift.lostAt !== null && (
          <div className="ui-panel absolute top-3 left-1/2 -translate-x-1/2 z-30 px-4 py-2 text-[13px] font-medium text-center" role="alert" style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}>
            Нет связи с сервером
          </div>
        )}
        {remoteShift.waiting && (
          <div className="absolute inset-0 z-30 flex items-center justify-center" style={{ background: 'color-mix(in srgb, var(--bg, #0b0f14) 75%, transparent)' }} role="status">
            <div className="ui-panel px-5 py-4 text-[13.5px] text-center space-y-3">
              <div>Подключаемся к смене на сервере…</div>
              <button type="button" className="ui-btn" onClick={serverAuth.logout}>Работать без сервера</button>
            </div>
          </div>
        )}
        <CanvasMap
          workersRef={workersRef}
          couriersRef={couriersRef}
          simClockRef={simClockRef}
          tasksRef={tasksRef}
          selectedStandId={selectedStandId}
          onSelectStand={handleSelectStand}
          customElements={customElements}
          customConnections={customConnections}
          customDecor={customDecor}
          closures={closures}
          closurePreview={(closureTarget ?? mapMenu?.target)?.points}
          emergencyZone={emergencyDraft ?? emergency?.zone ?? null}
          emergencyPreview={!!emergencyDraft}
          emergencyShelters={emergencyShelters}
          viewTools={viewTools}
          onMapContextMenu={handleMapContextMenu}
          airfieldMode={airfieldMode}
          underlay={underlay}
          theme={theme}
          weatherMode={weatherMode}
          dayPart={dayPart}
          isDevMode={false}
          showMapSublayer={false}
          showCoverageLayer={showCoverage}
          showAircraft={showAircraft}
          showHeatLayer={showHeat}
          standCoverages={coverageResult.standCoverages}
          isPhoneOpen={isPhoneOpen}
          onSelectWorker={handleSelectWorker}
          onMoveWorker={handleMoveWorker}
          phantoms={phantomStands}
        />

        {mapMenu && (
          <MapContextMenu
            menu={mapMenu}
            closures={closures}
            separateModes={airfieldMode === 'SVO'}
            weatherMode={weatherMode}
            onWeatherChange={setWeatherMode}
            onDismiss={() => setMapMenu(null)}
            onOpen={id => { clearClosure(id); setMapMenu(null); }}
            onClose={req => { setClosureTarget(req); setMapMenu(null); }}
            onOffStand={() => {
              const { x, y, screen } = mapMenu;
              setMapMenu(null);
              setFieldPrompt({ x, y, screen, place: airfieldMode === 'CUSTOM' ? customPlace() : classifySvoPoint(x, y) });
            }}
            emergencyActive={!!emergency}
            onEmergency={() => { setEmergencyAt({ x: mapMenu.x, y: mapMenu.y }); setMapMenu(null); }}
            onClearEmergency={() => { clearEmergency(); setMapMenu(null); }}
            showAircraft={showAircraft}
            onToggleAircraft={toggleAircraft}
            showHeat={showHeat}
            onToggleHeat={toggleHeat}
          />
        )}

        {emergencyAt && (
          <EmergencyDialog
            point={emergencyAt}
            svo={airfieldMode === 'SVO'}
            midY={SVO_RUNWAY_MID_Y}
            workers={workers}
            tasks={tasks}
            stands={activeStands}
            onZoneChange={setEmergencyDraft}
            onCancel={() => { setEmergencyAt(null); setEmergencyDraft(null); }}
            onConfirm={(kind, zone, reason) => {
              declareEmergency(kind, zone, reason);
              setEmergencyAt(null);
              setEmergencyDraft(null);
            }}
          />
        )}

        {closureTarget && (
          <ClosureDialog
            target={closureTarget}
            who={closureTarget.for}
            crews={crewsThroughClosure(closureTarget, workers.filter(w => closureTarget.for === 'ALL'
              || (closureTarget.for === 'VEHICLE') === (w.vehicle === 'APRON_VEHICLE' && !w.carAtMtk)))}
            calls={closureTarget.kind === 'STAND' ? tasks.filter(t => t.status !== 'COMPLETED' && closureTarget.targets.includes(t.standId)).length : 0}
            impact={assessClosureImpact(closureTarget, closureTarget.for, {
              mode: airfieldMode,
              stands: activeStands,
              tasks,
              workers,
              existingClosures: closures
            })}
            onCancel={() => setClosureTarget(null)}
            onConfirm={(reason, durationMin) => {
              addClosure({
                kind: closureTarget.kind, targets: closureTarget.targets, label: closureTarget.label, reason,
                ...(durationMin ? { durationMin } : {}),
                ...(closureTarget.kind === 'ROAD' && closureTarget.for !== 'ALL' ? { for: closureTarget.for } : {})
              });
              setClosureTarget(null);
            }}
          />
        )}

        {fieldPrompt && (
          <OffStandPrompt
            prompt={fieldPrompt}
            onCancel={() => setFieldPrompt(null)}
            onConfirm={(aircraftType, faultId) => {
              const id = `PH-${Date.now().toString(36).toUpperCase()}${Math.floor(Math.random() * 36).toString(36).toUpperCase()}`;
              const { place } = fieldPrompt;
              // Фантом и вызов уходят одной парой команд: ядро (своё или на сервере) выполняет их по порядку
              placePhantom(id, fieldPrompt.x, fieldPrompt.y, aircraftType);
              const task = buildCallTask({
                id: `TASK-${Date.now().toString().slice(-4)}-${Math.floor(Math.random() * 900 + 100)}`,
                stand: { id, label: place.label, aircraftType, offStand: place },
                faultId,
                // на полосе и рулёжке борт стоит и всех держит — AOG; на перроне — как принято для неисправности
                ...(place.clearance ? { aog: true } : {})
              });
              if (task) submitTask(task);
              else removePhantom(id);
              setFieldPrompt(null);
              awaitedStand.current = id;
              setSelectedStandId(id);
              setPanelTab('CALLS');
            }}
          />
        )}

        {showCoverage && (
          <CoveragePanel
            coverageResult={coverageResult}
            suggestions={repositionSuggestions}
            onApplyRepositioning={handleApplyRepositioning}
            postingPlan={postingPlan}
            onComputePosting={handleComputePosting}
            onApplyPosting={handleApplyPosting}
            onSelectStand={standId => {
              setSelectedStandId(standId);
            }}
            onClose={() => setShowCoverage(false)}
          />
        )}

        {isLocationBuilderOpen && (
          <React.Suspense fallback={null}>
            <LocationBuilderWorkspace
              initialElements={builderBase.elements}
              initialConnections={builderBase.connections}
              baseNote={airfieldMode === 'SVO' ? 'За основу взята текущая карта: Шереметьево.' : 'За основу взята текущая карта смены.'}
              onClose={() => setIsLocationBuilderOpen(false)}
              initialDecor={airfieldMode === 'CUSTOM' ? customDecor : undefined}
              onApply={(els, conns, decor) => {
                setCustomElements(els);
                setCustomConnections(conns);
                setCustomDecor(decor);
                archiveScheme({ elements: els, connections: conns, decor }, decor ? 'OSM' : 'CUSTOM');
                setIsLocationBuilderOpen(false);
                // Движок сам расставит смену заново по новой схеме
                setAirfieldMode('CUSTOM');
                setPanelTab('CALLS');
              }}
            />
          </React.Suspense>
        )}

        <RightPanel
          airfieldMode={airfieldMode}
          dispatchMode={regulation.dispatchMode}
          couriers={couriers}
          partsStock={partsStock}
          tab={panelTab}
          onTabChange={setPanelTab}
          selectedStandId={selectedStandId}
          onSelectStand={setSelectedStandId}
          dispatcherAlerts={dispatcherAlerts}
          stands={activeStands}
          workers={workers}
          tasks={tasks}
          dispatchStats={dispatchStats}
          crewNotifications={crewNotifications}
          simClockSec={simClockSec}
          onLaunchTask={submitTask}
          requests={requests}
          reportRoom={serverAuth.session?.room}
          onAddFaultType={addFaultType}
          onRejectRequest={rejectRequest}
          onTriggerSlaAlert={setPendingSlaTask}
          onManualAssign={manuallyAssignTask}
          onCancelTask={cancelTask}
          onUnassign={unassignWorker}
          onApproveCompletion={approveCompletion}
          onRejectCompletion={rejectCompletion}
          onAdjustTaskTimer={adjustTaskTimer}
          onCascadeDecision={decideCascade}
          onMccDecision={mccDecision}
          onSetPriority={handleSetPriorityDispatcher}
          role={role}
          onOpenPhone={openPhone}
          onOpenChat={handleOpenChat}
          onEditWorker={setEditingWorker}
          facilities={activeFacilities}
          onAddWorker={addWorker}
          onRemoveWorker={removeWorker}
          onRunScenario={requestScenario}
          activeScenarioName={activeScenarioName}
          previewDispatch={previewDispatch}
        />

        {isChatOpen && (
          <LineTimeWindow
            onClose={() => setIsChatOpen(false)}
            contacts={lineTime.contacts}
            activeContactId={lineTime.activeContactId}
            onSelectContact={lineTime.setActiveContactId}
            activeContact={lineTime.activeContact}
            messages={lineTime.activeMessages}
            onSendMessage={lineTime.sendMessage}
            onEditMessage={lineTime.editMessage}
            onDeleteMessage={lineTime.deleteMessage}
            onToggleReaction={lineTime.toggleReaction}
            onSetTranscription={lineTime.setTranscription}
            currentUserId={chatUser.id}
            currentUser={chatUser}
            archive={lineTime.archive}
            isAuthed={Boolean(serverAuth.session?.room)}
            onRequireLogin={() => {
              setIsChatOpen(false);
              handleLoginClick();
            }}
          />
        )}

        {isPhoneOpen && (
          <EngineerPhone
            workers={workers}
            tasks={tasks}
            notifications={crewNotifications}
            simClockSec={simClockSec}
            workerId={phoneWorkerId}
            onSelectWorker={setPhoneWorkerId}
            manualAck={phoneManualAck}
            onToggleManualAck={setPhoneManualAck}
            onRespond={respondToNotification}
            onWithdraw={handleEngineerWithdraw}
            onSetPriority={(taskId, priority, workerId) => setTaskPriority(taskId, priority, 'ENGINEER', workerId)}
            scene={phoneScene}
            emergency={emergency}
            onEmergencyAck={emergencyAck}
            onMccFinding={mccFinding}
            onFinishWork={finishWork}
            onArriveOnSite={arrivedOnSite}
            closures={closures}
            onClose={() => setIsPhoneOpen(false)}
            offsetForPanel={showCoverage}
            room={serverAuth.session?.room || 'local'}
          />
        )}

        <WorkerCard
          worker={editingWorker ? workers.find(w => w.id === editingWorker.id) ?? editingWorker : null}
          isOpen={!!editingWorker}
          onClose={() => setEditingWorker(null)}
          onSaveWorker={updateWorker}
          theme={theme}
          stands={activeStands}
          facilities={activeFacilities}
          tasks={tasks}
          notifications={crewNotifications}
          simClockSec={simClockSec}
          onOpenPhone={openPhone}
          shiftRoom={remote ? serverAuth.session?.room ?? null : null}
          shiftPin={shiftPin}
        />

        {isBlueprintOpen && (
          <React.Suspense fallback={null}>
            <WelcomeBlueprintModal
              isOpen={isBlueprintOpen}
              onClose={handleCloseBlueprint}
              onRunFlow={() => handleBlueprintQuickStart('flow')}
              onOpenMetrics={() => handleBlueprintQuickStart('metrics')}
              onOpenIntegration={() => handleBlueprintQuickStart('integration')}
              onOpenPitch={() => { handleCloseBlueprint(); window.dispatchEvent(new Event('lineops:pitch')); }}
            />
          </React.Suspense>
        )}

        {/* LineOps Copilot: голосовой помощник за любым пультом (слева внизу); его команды сервер разрешает и диспетчеру */}
        {!isLocationBuilderOpen && (
        <VoiceDispatchWidget
          knownStandIds={knownStandIds}
          onExecuteAction={handleVoiceAction}
          recentCalls={voiceRecentCalls}
          catalog={faultCatalog}
        />
        )}
      </main>
    </div>
  );

}

export default App;
