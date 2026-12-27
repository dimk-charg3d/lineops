/**
 * ============================================================================
 * ХУК СМЕНЫ (USE SIMULATION ENGINE)
 * ----------------------------------------------------------------------------
 * Тонкий адаптер между интерфейсом и ядром смены (engine/ShiftEngine).
 * Вся предметная логика — в ядре; хук только:
 *   — крутит часы (кадры, пока вкладка видима; таймер, пока скрыта);
 *   — отдаёт состояние React не чаще 10 раз в секунду (карта читает
 *     workersRef/tasksRef каждый кадр напрямую);
 *   — превращает вызовы интерфейса в команды ядра.
 *
 * Источник смены:
 *   — локальный: ядро работает в этой вкладке (статическая сборка, без сервера);
 *   — серверный: ядро работает на сервере, сюда приходит его состояние, а
 *     команды уходят туда (см. hooks/useRemoteShift).
 * ============================================================================
 */

import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { setFaultCatalog } from '../constants/faultCatalog';
import { CategoryCode, Worker, OtoTask, WeatherMode, AirportElement, AirportConnection, AirfieldMode, TaskCrewMember, PartPlan, TaskPriority, PriorityActor, CrewRequirement } from '../types/index';
import { ShiftEngine, EngineCommand, EngineState } from '../engine/ShiftEngine';
import type { ShiftOperatorInfo } from '../engine/types';
import { restoreVehiclePool } from '../services/vehiclePool';
import type { NewWorkerInput } from '../engine/roster';
import { notifyDesktop } from '../services/desktop';
import { AlgorithmBenchmarkResult } from '../services/algorithmBenchmark';
import type { Courier } from '../services/partsLogistics';
import { runControlTestSuite, ControlTestReport } from '../services/controlTests';
import type { Closure, DispatchStat, EmergencyKind, EmergencyZone, MccFinding } from '../types/index';
import type { MccDecisionInput } from '../services/mcc';
import { setActivePartsStores, storesOfLayout, SVO_PARTS_STORES } from '../services/partsLogistics';
import { setClockOrigin } from '../utils/time';
import { Regulation, DEFAULT_REGULATION, activateRegulation, getRegulation, regulationDiff, setRegulation, withRegulation } from '../services/regulation';

export type { DispatchStat };

/** Источник смены на сервере: состояние приходит оттуда, команды уходят туда */
export interface RemoteShift {
  state: EngineState;
  /** Монотонно растёт с каждым новым состоянием */
  revision: number;
  send: (cmd: EngineCommand) => void;
  /** Последнее сообщение для диспетчера с сервера */
  toast: { message: string; durationMs: number; id: number } | null;
  simClockRef?: React.MutableRefObject<{ sim: number; rate: number } | null>;
  workersRef?: React.MutableRefObject<Worker[]>;
  couriersRef?: React.MutableRefObject<Courier[]>;
  tasksRef?: React.MutableRefObject<OtoTask[]>;
}

/** Не чаще этого интервала состояние уходит в React */
const RENDER_INTERVAL_MS = 100;

export function useSimulationEngine(
  customElements: AirportElement[] = [],
  customConnections: AirportConnection[] = [],
  airfieldMode: AirfieldMode = 'SVO',
  remote: RemoteShift | null = null,
  /**
   * С сервером: другой аэропорт — это другая смена (свой код). Вернуть true — переход взят на себя
   * (смену переключит вызывающий), и команда SET_AIRFIELD в текущую смену не уходит
   */
  onRemoteAirportChange?: (mode: AirfieldMode, elements: AirportElement[], connections: AirportConnection[]) => boolean
) {
  // Ядро в этой вкладке: при работе с сервером служит для предпросмотра и
  // бенчмарка на копии серверного состояния
  const engineRef = useRef<ShiftEngine | null>(null);
  if (!engineRef.current) engineRef.current = new ShiftEngine({ airfieldMode, customElements, customConnections });
  const engine = engineRef.current;

  const [localState, setLocalState] = useState<EngineState>(() => engine.getState());
  const state = remote ? remote.state : localState;
  // Часы на экране показывают время суток: смена стартует не в 00:00
  setClockOrigin(state.shiftStartHour);

  const [optimisticSpeed, setOptimisticSpeed] = useState<number | null>(null);
  const optimisticSpeedRef = useRef<number | null>(null);

  // Сбрасываем оптимистическую скорость, когда состояние ядра догнало её
  useEffect(() => {
    if (optimisticSpeed !== null && state.simSpeed === optimisticSpeed) {
      setOptimisticSpeed(null);
      optimisticSpeedRef.current = null;
    }
  }, [state.simSpeed, optimisticSpeed]);

  const effectiveSpeed = optimisticSpeed ?? state.simSpeed;

  const localWorkersRef = useRef<Worker[]>(state.workers);
  const localTasksRef = useRef<OtoTask[]>(state.tasks);
  const localCouriersRef = useRef<Courier[]>(state.couriers);
  const localSimClockRef = useRef<{ sim: number; rate: number } | null>(null);

  const workersRef = remote?.workersRef ?? localWorkersRef;
  const tasksRef = remote?.tasksRef ?? localTasksRef;
  const couriersRef = remote?.couriersRef ?? localCouriersRef;
  const simClockRef = remote?.simClockRef ?? localSimClockRef;

  if (remote) {
    if (!remote.workersRef) workersRef.current = remote.state.workers;
    if (!remote.tasksRef) tasksRef.current = remote.state.tasks;
    if (!remote.couriersRef) couriersRef.current = remote.state.couriers ?? [];
    if (!remote.simClockRef) {
      simClockRef.current = { sim: remote.state.simClockSec, rate: remote.state.isPaused ? 0 : effectiveSpeed };
    } else if (simClockRef.current) {
      simClockRef.current.rate = remote.state.isPaused ? 0 : effectiveSpeed;
    }
    // Подписи автопарков и список машин читают пул отсюда: он должен быть серверным, а не локальным
    restoreVehiclePool(remote.state.vehiclePool);
  } else {
    simClockRef.current = null;
  }

  const [notificationBanner, setNotificationBanner] = useState<string | null>(null);
  const bannerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showNotification = useCallback((msg: string, durationMs: number = 4000) => {
    setNotificationBanner(msg);
    if (bannerTimer.current) clearTimeout(bannerTimer.current);
    bannerTimer.current = setTimeout(() => setNotificationBanner(null), durationMs);
    const urgency = msg.includes('AOG') || msg.includes('ЧС') ? 'critical' : 'normal';
    notifyDesktop('LineOps', msg, { urgency });
  }, []);

  const lastPublish = useRef(0);
  /** Тик данных для canvas: растёт, когда состоянию есть что перерисовать (команда, снимок сервера, тик) */
  const visualRevRef = useRef(0);
  const publish = useCallback(() => {
    const s = engine.getState();
    workersRef.current = s.workers;
    tasksRef.current = s.tasks;
    couriersRef.current = s.couriers;
    visualRevRef.current++;
    setLocalState(s);
    lastPublish.current = Date.now();
  }, [engine]);

  // Серверный снимок — новый объект состояния: холсту пора перерисовать даже на паузе
  useEffect(() => {
    visualRevRef.current++;
  }, [remote?.state]);

  // Сообщения ядра → баннер диспетчера
  useEffect(() => engine.on(e => { if (e.type === 'toast' && !remote) showNotification(e.message, e.durationMs); }), [engine, remote, showNotification]);
  useEffect(() => { if (remote?.toast) showNotification(remote.toast.message, remote.toast.durationMs); }, [remote?.toast?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const remoteRef = useRef(remote);
  remoteRef.current = remote;

  /** Команда ядру: на сервер, если он ведёт смену, иначе в своё ядро */
  const send = useCallback((cmd: EngineCommand) => {
    if (remoteRef.current) { remoteRef.current.send(cmd); return; }
    engine.dispatch(cmd);
    publish();
  }, [engine, publish]);

  // Схема и режим аэродрома
  useEffect(() => {
    if (remote && onRemoteAirportChange?.(airfieldMode, customElements, customConnections)) return;
    send({ type: 'SET_AIRFIELD', mode: airfieldMode, customElements, customConnections });
  }, [airfieldMode, customElements, customConnections]); // eslint-disable-line react-hooks/exhaustive-deps

  // -----------------------------------------------------------------
  // Часы: работают только у локального ядра
  // -----------------------------------------------------------------
  useEffect(() => {
    if (remote) return;
    // На паузе локальное ядро не двигает часы: не крутим rAF и не публикуем
    // состояние каждые 100 мс, пока команда или снятие паузы не разбудят смену.
    if (state.isPaused) return;
    let animFrameId = 0;
    let timerId: number | null = null;
    let last = Date.now();

    const tick = () => {
      const now = Date.now();
      engine.advance((now - last) / 1000);
      last = now;
      // Карта читает живые массивы без сборки полного EngineState;
      // React-панели получают состояние не чаще RENDER_INTERVAL_MS
      const live = engine.getLiveArrays();
      workersRef.current = live.workers;
      tasksRef.current = live.tasks;
      couriersRef.current = live.couriers;
      if (now - lastPublish.current >= RENDER_INTERVAL_MS) publish();
      schedule();
    };
    // Кадры, пока вкладка видима; таймер, пока скрыта: браузер не вызывает
    // requestAnimationFrame в фоновой вкладке, и смена вставала бы
    function schedule() {
      if (typeof document !== 'undefined' && document.hidden) timerId = window.setTimeout(tick, 250);
      else animFrameId = requestAnimationFrame(tick);
    }
    const onVisibility = () => {
      cancelAnimationFrame(animFrameId);
      if (timerId !== null) { window.clearTimeout(timerId); timerId = null; }
      schedule();
    };
    document.addEventListener('visibilitychange', onVisibility);
    schedule();
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      cancelAnimationFrame(animFrameId);
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [remote, engine, publish, state.isPaused]);

  // -----------------------------------------------------------------
  // Действия интерфейса → команды ядра
  // -----------------------------------------------------------------
  const setSimSpeed = useCallback((speed: number) => {
    if (speed === optimisticSpeedRef.current || (optimisticSpeedRef.current === null && speed === (remote ? remote.state.simSpeed : localState.simSpeed))) {
      return;
    }
    setOptimisticSpeed(speed);
    optimisticSpeedRef.current = speed;
    setLocalState(prev => ({ ...prev, simSpeed: speed }));
    if (simClockRef.current) {
      const isPaused = remote ? remote.state.isPaused : engine.getState().isPaused;
      simClockRef.current.rate = isPaused ? 0 : speed;
    }
    send({ type: 'SET_SPEED', speed });
  }, [remote, engine, localState.simSpeed, send]);
  const setIsPaused = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    const value = typeof next === 'function' ? next(state.isPaused) : next;
    if (simClockRef.current) {
      simClockRef.current.rate = value ? 0 : (optimisticSpeedRef.current ?? state.simSpeed);
    }
    send({ type: 'SET_PAUSED', paused: value });
  }, [send, state.isPaused, state.simSpeed]);
  const submitTask = useCallback((task: OtoTask) => send({ type: 'CREATE_CALL', task }), [send]);
  const rejectRequest = useCallback((requestId: string, reason: string) => send({ type: 'REJECT_REQUEST', requestId, reason }), [send]);
  const addFaultType = useCallback((name: string, ata: string, category: CategoryCode, requiredCrew?: CrewRequirement[]) => send({ type: 'ADD_FAULT_TYPE', name, ata, category, requiredCrew }), [send]);
  useEffect(() => { setFaultCatalog(state.faultCatalog ?? { custom: (state.customFaults ?? []).map(c => ({ ...c, requiredCrew: [{ categoryCode: c.category, count: 1 }], priority: 'URGENT', specialization: 'авиатехник', workSec: 600, part: null, action: 'Проверка по замечанию, неисправность устранена.' })) }); }, [state.faultCatalog, state.customFaults]);
  const cancelTask = useCallback((taskId: string, reason?: string) => send({ type: 'CANCEL_CALL', taskId, ...(reason ? { reason } : {}) }), [send]);
  const promoteTaskToAog = useCallback((taskId: string) => send({ type: 'PROMOTE_AOG', taskId }), [send]);
  /** Смена приоритета в обе стороны; на сервере автора определяет роль, by нужен только локальной смене */
  const setTaskPriority = useCallback((taskId: string, priority: TaskPriority, by: PriorityActor = 'DISPATCHER', workerId?: string) =>
    send({ type: 'SET_PRIORITY', taskId, priority, by, workerId }), [send]);
  const applyShiftConfig = useCallback((b1: number, b2: number, catA: number, vehicles: number, couriers?: number) =>
    send({ type: 'CONFIGURE_SHIFT', b1, b2, catA, vehicles, couriers }), [send]);
  const updateWorker = useCallback((workerId: string, updates: Partial<Worker>) => send({ type: 'UPDATE_WORKER', workerId, updates }), [send]);
  const moveWorker = useCallback((workerId: string, x: number, y: number) => send({ type: 'MOVE_WORKER', workerId, x, y }), [send]);
  const addWorker = useCallback((worker: NewWorkerInput) => send({ type: 'ADD_WORKER', worker }), [send]);
  const removeWorker = useCallback((workerId: string) => send({ type: 'REMOVE_WORKER', workerId }), [send]);
  const placePhantom = useCallback((id: string, x: number, y: number, aircraftType: string) => send({ type: 'PLACE_PHANTOM', id, x, y, aircraftType }), [send]);
  const removePhantom = useCallback((id: string) => send({ type: 'REMOVE_PHANTOM', id }), [send]);
  const manuallyAssignTask = useCallback((taskId: string, workerId: string, reason?: string) => send({ type: 'MANUAL_ASSIGN', taskId, workerId, ...(reason ? { reason } : {}) }), [send]);
  const setWeatherMode = useCallback((mode: WeatherMode) => send({ type: 'SET_WEATHER', mode }), [send]);
  const runScenario = useCallback((scenarioId: string) => send({ type: 'RUN_SCENARIO', scenarioId }), [send]);
  const respondToNotification = useCallback((notificationId: string, accept: boolean) => send({ type: 'RESPOND', notificationId, accept }), [send]);
  const withdrawFromCall = useCallback((notificationId: string, reason?: string) => send({ type: 'WITHDRAW', notificationId, reason }), [send]);
  const decideCascade = useCallback((taskId: string, workerId: string, approve: boolean) => send({ type: 'CASCADE_DECISION', taskId, workerId, approve }), [send]);
  // Склады для панелей: в браузере их видно по схеме, даже когда смену считает сервер
  useEffect(() => {
    if (remote) setActivePartsStores(airfieldMode !== 'SVO' ? storesOfLayout(customElements) : SVO_PARTS_STORES);
  }, [remote, airfieldMode, customElements]);
  const addClosure = useCallback((c: { kind: Closure['kind']; targets: string[]; label: string; reason: string; durationMin?: number; for?: Closure['for'] }) => send({ type: 'ADD_CLOSURE', ...c }), [send]);
  const clearClosure = useCallback((id: string) => send({ type: 'CLEAR_CLOSURE', id }), [send]);
  const declareEmergency = useCallback((kind: EmergencyKind, zone: EmergencyZone, reason?: string) => send({ type: 'DECLARE_EMERGENCY', kind, zone, ...(reason ? { reason } : {}) }), [send]);
  const clearEmergency = useCallback(() => send({ type: 'CLEAR_EMERGENCY' }), [send]);
  const emergencyAck = useCallback((workerId: string, sheltered: boolean) => send({ type: 'EMERGENCY_ACK', workerId, sheltered }), [send]);
  /** Что нашёл инженер при осмотре; без workerId — отмечает диспетчерская (сообщил по рации) */
  const mccFinding = useCallback((taskId: string, finding: MccFinding, workerId?: string, note?: string) => send({ type: 'MCC_FINDING', taskId, finding, ...(workerId ? { workerId } : {}), ...(note ? { note } : {}) }), [send]);
  /** Решение MCC по дефекту: в браузере решающий — начальник смены за этим пультом */
  const mccDecision = useCallback((taskId: string, input: MccDecisionInput) => send({ type: 'MCC_DECISION', taskId, by: 'начальник смены', ...input }), [send]);
  const unassignWorker = useCallback((taskId: string, workerId: string, reason: string) => send({ type: 'UNASSIGN', taskId, workerId, reason }), [send]);
  const approveCompletion = useCallback((taskId: string, note?: string) => send({ type: 'APPROVE_COMPLETION', taskId, by: 'диспетчер', ...(note ? { note } : {}) }), [send]);
  const rejectCompletion = useCallback((taskId: string, reason: string) => send({ type: 'REJECT_COMPLETION', taskId, reason }), [send]);
  const adjustTaskTimer = useCallback((taskId: string, deltaSec?: number, setRemainingSec?: number) => send({ type: 'ADJUST_TASK_TIMER', taskId, deltaSec, setRemainingSec }), [send]);
  const finishWork = useCallback((taskId: string, note?: string) => send({ type: 'FINISH_WORK', taskId, ...(note ? { note } : {}) }), [send]);
  const arrivedOnSite = useCallback((taskId: string, workerId?: string) => send({ type: 'ARRIVED_ON_SITE', taskId, workerId }), [send]);

  // Регламент — у ядра смены. С сервером действует серверный: по нему и форма вызова считает норматив
  const regulation = state.regulation ?? getRegulation();
  useEffect(() => { if (remote && state.regulation) activateRegulation(state.regulation); }, [remote, state.regulation]);
  const applyRegulation = useCallback((next: Regulation) => {
    const diff = regulationDiff(regulation, next);
    if (Object.keys(diff).length === 0) return;
    // Без сервера выбор запоминается в браузере и откроется при следующем запуске
    if (!remote) setRegulation(next);
    send({ type: 'SET_REGULATION', regulation: diff });
  }, [regulation, remote, send]);

  const manualKey = useRef('');
  const setManualAckWorkerIds = useCallback((ids: readonly string[]) => {
    const key = [...ids].sort().join('|');
    if (key === manualKey.current) return;
    manualKey.current = key;
    send({ type: 'SET_MANUAL_ACK', workerIds: [...ids] });
  }, [send]);

  /**
   * Предпросмотр и бенчмарк считаются тем же ядром. При работе с сервером
   * локальное ядро сначала принимает серверное состояние — результат совпадает
   * с тем, что решит сервер.
   */
  const syncLocalCopy = useCallback(() => {
    if (!remote) return;
    engineRef.current = ShiftEngine.restore({
      ...engine.snapshot(),
      state: remote.state,
      customElements: remote.state.customElements,
      customConnections: remote.state.customConnections,
      vehiclePool: remote.state.vehiclePool,
      weatherSpeeds: remote.state.weatherSpeeds
    });
  }, [remote, engine]);

  const previewDispatch = useCallback((task: OtoTask): ReturnType<ShiftEngine['previewDispatch']> => {
    syncLocalCopy();
    return engineRef.current!.previewDispatch(task);
  }, [syncLocalCopy]);

  /** Полуавтомат: варианты для конструктора бригады — тем же ядром, что решит сервер */
  const crewOptions = useCallback((taskId: string) => {
    syncLocalCopy();
    return engineRef.current!.crewOptions(taskId);
  }, [syncLocalCopy]);
  /** Полуавтомат: диспетчер одобрил бригаду (пустой список — отдать вызов системе) */
  const approveCrew = useCallback((taskId: string, workerIds: string[], edited: boolean, walkWorkerIds?: string[]) =>
    send({ type: 'APPROVE_CREW', taskId, workerIds, edited, ...(walkWorkerIds?.length ? { walkWorkerIds } : {}) }), [send]);

  const runAlgorithmBenchmark = useCallback((): AlgorithmBenchmarkResult[] => {
    syncLocalCopy();
    return engineRef.current!.runBenchmark();
  }, [syncLocalCopy]);

  // Контрольные тесты задания: реальное ядро на графе SVO, изолированно от смены и по регламенту задания
  const runControlTests = useCallback((): ControlTestReport => withRegulation(DEFAULT_REGULATION, runControlTestSuite), []);

  // Стоянки аэродрома и фантомные (борт вне стоянки): фантомы — из состояния смены, в том числе серверной
  const phantoms = state.phantoms ?? [];
  const activeStands = useMemo(
    () => [...engine.getStands().filter(s => !s.offStand), ...phantoms],
    [engine, state.airfieldMode, customElements, phantoms] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const activeFacilities = useMemo(() => engine.getFacilities(), [engine, state.airfieldMode, customElements]); // eslint-disable-line react-hooks/exhaustive-deps

  const setShiftOperator = useCallback((profile: ShiftOperatorInfo) => {
    send({ type: 'SET_SHIFT_OPERATOR', profile });
  }, [send]);

  return {
    workers: state.workers,
    tasks: state.tasks,
    archivedTasks: state.archivedTasks,
    allHistoricalTasks: state.allHistoricalTasks,
    workersRef,
    tasksRef,
    couriersRef,
    simClockRef,
    visualRevRef,
    couriers: state.couriers,
    partsStock: state.partsStock,
    simSpeed: effectiveSpeed,
    setSimSpeed,
    isPaused: state.isPaused,
    setIsPaused,
    notificationBanner,
    showNotification,
    submitTask,
    requests: state.requests ?? [],
    addFaultType,
    rejectRequest,
    cancelTask,
    promoteTaskToAog,
    setTaskPriority,
    applyShiftConfig,
    updateWorker,
    moveWorker,
    addWorker,
    removeWorker,
    placePhantom,
    removePhantom,
    regulation,
    applyRegulation,
    /** Численность смены этого аэропорта: у каждого аэропорта своя */
    shiftCounts: state.shiftCounts,
    manuallyAssignTask,
    dispatchStats: state.dispatchStats,
    roiMetrics: state.roiMetrics,
    simClockSec: state.simClockSec,
    weatherMode: state.weatherMode,
    setWeatherMode,
    dayPart: state.dayPart,
    shiftStartHour: state.shiftStartHour,
    runScenario,
    activeScenarioName: state.activeScenarioName,
    isStressTestActive: state.isStressTestActive,
    runControlTests,
    runAlgorithmBenchmark,
    previewDispatch,
    crewOptions,
    approveCrew,
    activeStands,
    activeFacilities,
    crewNotifications: state.notifications,
    respondToNotification,
    withdrawFromCall,
    unassignWorker,
    approveCompletion,
    rejectCompletion,
    adjustTaskTimer,
    finishWork,
    arrivedOnSite,
    decideCascade,
    addClosure,
    clearClosure,
    closures: state.closures ?? [],
    emergency: state.emergency ?? null,
    emergencyLog: state.emergencyLog ?? [],
    declareEmergency,
    clearEmergency,
    emergencyAck,
    mccFinding,
    mccDecision,
    deferredDefects: state.deferredDefects ?? [],
    manualAckWorkerIds: state.manualAckWorkerIds,
    setManualAckWorkerIds,
    faultCatalog: state.faultCatalog,
    shiftOperators: state.shiftOperators,
    setShiftOperator
  };
}
