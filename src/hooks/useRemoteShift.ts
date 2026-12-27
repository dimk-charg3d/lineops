/**
 * Смена на сервере: диспетчерская получает состояние ядра по WebSocket
 * (push, без опроса) и отправляет команды. Без входа remote === null и
 * интерфейс работает с ядром в этой вкладке. Связь пропала посреди смены —
 * смена продолжается на сервере: экран держит последнее состояние с пометкой
 * (lostAt), команды не уходят, а не выполняются в локальном ядре.
 */
import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import type { EngineCommand, EngineState } from '../engine/ShiftEngine';
import { LinkStatus, ServerLink, Session } from '../services/serverLink';
import type { RemoteShift } from './useSimulationEngine';
import type { Worker, OtoTask } from '../types';
import type { Courier } from '../services/partsLogistics';

const DESK_ROLES = new Set(['DISPATCHER', 'SHIFT_LEAD']);

/** Почему сервер отклонил команду — текст для диспетчера */
const REJECT_TEXT: Record<string, string> = {
  shift_lead_only: 'Действие доступно только начальнику смены.',
  unknown_stand: 'Такой стоянки нет на аэродроме смены.',
  duplicate_task: 'Вызов с таким номером уже есть.',
  forbidden: 'Недостаточно прав.',
  engine_error: 'Сервер не смог выполнить команду.'
};

export interface RemoteShiftLink {
  remote: RemoteShift | null;
  status: LinkStatus | null;
  /** Инженеры, подключённые к серверу со своих телефонов */
  engineers: string[];
  /** Кто сейчас за пультом смены: логин, роль и число подключений (несколько человек могут вести одну смену) */
  desks: { login: string; role: string; count: number; devices?: string[] }[];
  /** Смена закрыта на сервере: почему (closed_by_desk, idle, evicted…) */
  closedReason: string | null;
  /** С какого момента на экране последнее полученное состояние, а связи нет; null — связь есть */
  lostAt: number | null;
  /** Вход в смену есть, а её состояния ещё нет: подключаемся */
  waiting: boolean;
  /** Активное соединение с сервером для передачи служебных сообщений (чат и др.) */
  link?: ServerLink | null;
}

/** Сервер шлёт каждый маршрут один раз, у бригады вызова: сотруднику и уведомлению он возвращается здесь */
function restoreRoutes(state: EngineState & { routesCompact?: boolean }): EngineState {
  if (!state.routesCompact) return state;
  const routes = new Map<string, { x: number; y: number }[]>();
  for (const t of state.tasks) for (const m of t.crew) if (m.waypoints?.length) routes.set(m.workerId, m.waypoints);
  return {
    ...state,
    workers: state.workers.map(w => ((w as { pathFromCrew?: boolean }).pathFromCrew ? { ...w, pathWaypoints: routes.get(w.id) } : w)),
    notifications: state.notifications.map(n => (n.waypoints?.length ? n : { ...n, waypoints: routes.get(n.workerId) ?? [] }))
  };
}

export function useRemoteShift(session: Session | null, onWsMessage?: (m: Record<string, unknown>) => void): RemoteShiftLink {
  const [state, setState] = useState<EngineState | null>(null);
  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState<LinkStatus | null>(null);
  const [engineers, setEngineers] = useState<string[]>([]);
  const [desks, setDesks] = useState<{ login: string; role: string; count: number; devices?: string[] }[]>([]);
  const [toast, setToast] = useState<RemoteShift['toast']>(null);
  const [closedReason, setClosedReason] = useState<string | null>(null);
  const [lostAt, setLostAt] = useState<number | null>(null);
  const roomRef = useRef<string | undefined>(undefined);
  const [activeLink, setActiveLink] = useState<ServerLink | null>(null);
  const linkRef = useRef<ServerLink | null>(null);
  const seq = useRef(0);
  const toastSeq = useRef(0);
  const pendingSpeedRef = useRef<{ speed: number; cmdId: number; time: number } | null>(null);
  const lastServerSpeedRef = useRef<number>(1);

  const stateRef = useRef<EngineState | null>(null);
  const simClockRef = useRef<{ sim: number; rate: number } | null>(null);
  const remoteWorkersRef = useRef<Worker[]>([]);
  const remoteCouriersRef = useRef<Courier[]>([]);
  const remoteTasksRef = useRef<OtoTask[]>([]);

  const lastTickUiTimeRef = useRef(0);
  const tickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRevRef = useRef<number | null>(null);
  const TICK_UI_THROTTLE_MS = 100;

  const isDesk = !!session && DESK_ROLES.has(session.role);

  const flushTickUiUpdate = useCallback(() => {
    const cur = stateRef.current;
    if (!cur) return;
    setState(prev => {
      if (!prev) return cur;
      return {
        ...prev,
        simClockSec: cur.simClockSec,
        simSpeed: cur.simSpeed,
        tasks: prev.tasks.slice()
      };
    });
    if (pendingRevRef.current !== null) {
      setRevision(pendingRevRef.current);
    }
  }, []);

  useEffect(() => {
    // Продление входа в той же смене не должно сбрасывать экран; другая смена — другое состояние
    if (roomRef.current !== session?.room) {
      if (tickTimerRef.current) {
        clearTimeout(tickTimerRef.current);
        tickTimerRef.current = null;
      }
      setState(null);
      stateRef.current = null;
      pendingSpeedRef.current = null;
    }
    roomRef.current = session?.room;
    setLostAt(null);
    setStatus(null);
    setEngineers([]);
    setDesks([]);
    setClosedReason(null);
    if (!session || !isDesk) {
      setActiveLink(null);
      return;
    }
    const link = new ServerLink(session, {
      onStatus: s => {
        setStatus(s);
        setLostAt(prev => (s === 'open' ? null : prev ?? Date.now()));
        if (s === 'open') {
          link.send({ t: 'chat_history' });
        }
        // Смены больше нет или вход не принят: показывать нечего. При обрыве экран держит последнее состояние
        if (s === 'denied' || s === 'room_closed') {
          if (tickTimerRef.current) {
            clearTimeout(tickTimerRef.current);
            tickTimerRef.current = null;
          }
          setState(null);
          stateRef.current = null;
        }
      },
      onMessage: m => {
        if (m.t === 'room_closed') {
          setClosedReason(typeof m.reason === 'string' ? m.reason : 'closed');
        } else if (m.t === 'state' && m.state) {
          if (tickTimerRef.current) {
            clearTimeout(tickTimerRef.current);
            tickTimerRef.current = null;
          }
          // История и схема полигона приходят не в каждом снимке (server/host.mjs): между ними — прежние
          const next = restoreRoutes(m.state as EngineState);
          lastServerSpeedRef.current = next.simSpeed;

          let effectiveSimSpeed = next.simSpeed;
          if (pendingSpeedRef.current) {
            if (next.simSpeed === pendingSpeedRef.current.speed) {
              pendingSpeedRef.current = null;
            } else {
              // Сохраняем оптимистическую скорость без рывков, пока сервер не пришлёт снимок с новой скоростью
              effectiveSimSpeed = pendingSpeedRef.current.speed;
            }
          }

          const merged: EngineState = !stateRef.current ? { ...next, simSpeed: effectiveSimSpeed } : {
            ...next,
            simSpeed: effectiveSimSpeed,
            allHistoricalTasks: next.allHistoricalTasks ?? stateRef.current.allHistoricalTasks,
            archivedTasks: next.archivedTasks ?? stateRef.current.archivedTasks,
            customElements: next.customElements ?? stateRef.current.customElements,
            customConnections: next.customConnections ?? stateRef.current.customConnections
          };

          stateRef.current = merged;
          remoteWorkersRef.current = merged.workers;
          remoteCouriersRef.current = merged.couriers ?? [];
          remoteTasksRef.current = merged.tasks;
          if (simClockRef.current) {
            simClockRef.current.sim = merged.simClockSec;
            simClockRef.current.rate = merged.isPaused ? 0 : effectiveSimSpeed;
          } else {
            simClockRef.current = { sim: merged.simClockSec, rate: merged.isPaused ? 0 : effectiveSimSpeed };
          }

          setState(merged);
          setRevision(typeof m.rev === 'number' ? m.rev : r => r + 1);
          // Снимок получен: сервер шлёт следующий только после этого, поэтому при слабой связи очередь не копится
          if (typeof m.rev === 'number') linkRef.current?.send({ t: 'seen', rev: m.rev });
        } else if (m.t === 'tick') {
          // Короткий такт между снимками: часы, координаты и ход работ (server/host.mjs)
          if (typeof m.rev === 'number') linkRef.current?.send({ t: 'seen', rev: m.rev });

          const cur = stateRef.current;
          if (!cur) return;

          // 1. Быстрое in-place обновление координат для Canvas (без лишней аллокации)
          let changed = false;
          if (typeof m.sim === 'number') {
            if (m.sim !== cur.simClockSec) changed = true;
            cur.simClockSec = m.sim;
            if (simClockRef.current) simClockRef.current.sim = m.sim;
          }

          const effectiveSimSpeed = pendingSpeedRef.current ? pendingSpeedRef.current.speed : (typeof m.speed === 'number' ? m.speed : cur.simSpeed);
          if (effectiveSimSpeed !== cur.simSpeed) changed = true;
          cur.simSpeed = effectiveSimSpeed;
          if (simClockRef.current) {
            simClockRef.current.rate = cur.isPaused ? 0 : effectiveSimSpeed;
          }

          if (Array.isArray(m.w) && cur.workers) {
            const wMap = new Map((m.w as [string, number, number, number | null][]).map(x => [x[0], x]));
            for (let i = 0; i < cur.workers.length; i++) {
              const worker = cur.workers[i];
              const v = wMap.get(worker.id);
              if (v) {
                if (worker.x !== v[1] || worker.y !== v[2] || (v[3] == null ? worker.currentSegmentIndex != null : worker.currentSegmentIndex !== v[3])) changed = true;
                worker.x = v[1];
                worker.y = v[2];
                if (v[3] != null) worker.currentSegmentIndex = v[3];
                else delete worker.currentSegmentIndex;
              }
            }
          }

          if (Array.isArray(m.c) && cur.couriers) {
            const cMap = new Map((m.c as [string, number, number, number | null, number][]).map(x => [x[0], x]));
            for (let i = 0; i < cur.couriers.length; i++) {
              const courier = cur.couriers[i];
              const v = cMap.get(courier.id);
              if (v) {
                if (courier.x !== v[1] || courier.y !== v[2] || courier.loadSecRemaining !== v[4] ||
                  (v[3] == null ? courier.currentSegmentIndex != null : courier.currentSegmentIndex !== v[3])) changed = true;
                courier.x = v[1];
                courier.y = v[2];
                if (v[3] != null) courier.currentSegmentIndex = v[3];
                else delete courier.currentSegmentIndex;
                courier.loadSecRemaining = v[4];
              }
            }
          }

          if (Array.isArray(m.k) && cur.tasks) {
            const kMap = new Map((m.k as [string, number, number, number][]).map(x => [x[0], x]));
            for (let i = 0; i < cur.tasks.length; i++) {
              const task = cur.tasks[i];
              const v = kMap.get(task.id);
              if (v) {
                if (task.elapsedQueueSec !== v[1] || task.elapsedTransitSec !== v[2] || task.elapsedWorkSec !== v[3]) changed = true;
                task.elapsedQueueSec = v[1];
                task.elapsedTransitSec = v[2];
                task.elapsedWorkSec = v[3];
              }
            }
          }

          // 2. Троттлинг обновлений React state для UI панелей (таймеры, вызовы)
          // Массивы workers и couriers не пересоздаются — нет нагрузки на GC.
          // Если такт ничего не изменил (пауза), не будим React и перерисовку карты.
          if (changed) {
            pendingRevRef.current = typeof m.rev === 'number' ? m.rev : null;
            const now = Date.now();
            if (now - lastTickUiTimeRef.current >= TICK_UI_THROTTLE_MS) {
              if (tickTimerRef.current) {
                clearTimeout(tickTimerRef.current);
                tickTimerRef.current = null;
              }
              lastTickUiTimeRef.current = now;
              flushTickUiUpdate();
            } else if (!tickTimerRef.current) {
              tickTimerRef.current = setTimeout(() => {
                tickTimerRef.current = null;
                lastTickUiTimeRef.current = Date.now();
                flushTickUiUpdate();
              }, TICK_UI_THROTTLE_MS - (now - lastTickUiTimeRef.current));
            }
          }
        } else if (m.t === 'toast' && typeof m.message === 'string') {
          setToast({ message: m.message, durationMs: typeof m.durationMs === 'number' ? m.durationMs : 4000, id: ++toastSeq.current });
        } else if (m.t === 'presence' && Array.isArray(m.engineers)) {
          setEngineers(m.engineers.filter((x): x is string => typeof x === 'string'));
          if (Array.isArray(m.desks)) {
            setDesks((m.desks as { login?: unknown; role?: unknown; count?: unknown; devices?: unknown }[])
              .filter(d => typeof d?.login === 'string' && typeof d?.role === 'string')
              .map(d => ({
                login: String(d.login), role: String(d.role), count: Number(d.count) || 1,
                devices: Array.isArray(d.devices) ? d.devices.filter((x): x is string => typeof x === 'string' && /^[0-9A-F]{4}$/.test(x)) : []
              })));
          }
        } else if (m.t === 'ack') {
          if (m.ok === false && typeof m.error === 'string') {
            if (pendingSpeedRef.current && pendingSpeedRef.current.cmdId === m.id) {
              pendingSpeedRef.current = null;
              if (stateRef.current) stateRef.current.simSpeed = lastServerSpeedRef.current;
              if (simClockRef.current) simClockRef.current.rate = lastServerSpeedRef.current;
              setState(prev => (prev ? { ...prev, simSpeed: lastServerSpeedRef.current } : prev));
            }
            // Текст присылает сервер; свой словарь — на случай прежней версии сервера
            const text = typeof m.message === 'string' && m.message ? m.message : REJECT_TEXT[m.error] || `Сервер отклонил действие: ${m.error}`;
            setToast({ message: text, durationMs: 5000, id: ++toastSeq.current });
          }
        } else if (m.t === 'chat_msg' || m.t === 'chat_history' || m.t === 'chat_updated' || m.t === 'chat_read') {
          onWsMessage?.(m);
        }
      }
    });
    linkRef.current = link;
    setActiveLink(link);
    return () => {
      if (tickTimerRef.current) {
        clearTimeout(tickTimerRef.current);
        tickTimerRef.current = null;
      }
      link.close();
      if (linkRef.current === link) linkRef.current = null;
      setActiveLink(null);
    };
  }, [session?.token, isDesk, flushTickUiUpdate]); // eslint-disable-line react-hooks/exhaustive-deps

  const remote = useMemo<RemoteShift | null>(() => {
    if (!state) return null;
    return {
      state,
      revision,
      toast,
      simClockRef,
      workersRef: remoteWorkersRef,
      couriersRef: remoteCouriersRef,
      tasksRef: remoteTasksRef,
      send: (cmd: EngineCommand) => {
        if (cmd.type === 'SET_SPEED') {
          const currentEffectiveSpeed = pendingSpeedRef.current ? pendingSpeedRef.current.speed : state.simSpeed;
          if (currentEffectiveSpeed === cmd.speed && state.simSpeed === cmd.speed) {
            return;
          }
          const cmdId = ++seq.current;
          pendingSpeedRef.current = { speed: cmd.speed, cmdId, time: Date.now() };
          if (stateRef.current) stateRef.current.simSpeed = cmd.speed;
          if (simClockRef.current) simClockRef.current.rate = cmd.speed;
          setState(prev => (prev ? { ...prev, simSpeed: cmd.speed } : prev));
          const ok = linkRef.current?.send({ t: 'cmd', id: cmdId, cmd });
          if (!ok) {
            pendingSpeedRef.current = null;
            if (stateRef.current) stateRef.current.simSpeed = lastServerSpeedRef.current;
            if (simClockRef.current) simClockRef.current.rate = lastServerSpeedRef.current;
            setState(prev => (prev ? { ...prev, simSpeed: lastServerSpeedRef.current } : prev));
            setToast({ message: 'Нет связи с сервером: действие не отправлено.', durationMs: 4000, id: ++toastSeq.current });
          }
          return;
        }
        const ok = linkRef.current?.send({ t: 'cmd', id: ++seq.current, cmd });
        if (!ok) setToast({ message: 'Нет связи с сервером: действие не отправлено.', durationMs: 4000, id: ++toastSeq.current });
      }
    };
  }, [state, status, revision, toast]);

  return { remote, status, engineers, desks, closedReason, lostAt: state ? lostAt : null, waiting: isDesk && !state, link: activeLink };
}
