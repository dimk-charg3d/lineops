/**
 * Смена на сервере: диспетчерская получает состояние ядра по WebSocket
 * (push, без опроса) и отправляет команды. Пока связи нет или вход не
 * выполнен, remote === null и интерфейс работает с ядром в этой вкладке.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { EngineCommand, EngineState } from '../engine/ShiftEngine';
import { LinkStatus, ServerLink, Session } from '../services/serverLink';
import type { RemoteShift } from './useSimulationEngine';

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
  desks: { login: string; role: string; count: number }[];
  /** Смена закрыта на сервере: почему (closed_by_desk, idle, evicted…) */
  closedReason: string | null;
}

export function useRemoteShift(session: Session | null): RemoteShiftLink {
  const [state, setState] = useState<EngineState | null>(null);
  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState<LinkStatus | null>(null);
  const [engineers, setEngineers] = useState<string[]>([]);
  const [desks, setDesks] = useState<{ login: string; role: string; count: number }[]>([]);
  const [toast, setToast] = useState<RemoteShift['toast']>(null);
  const [closedReason, setClosedReason] = useState<string | null>(null);
  const linkRef = useRef<ServerLink | null>(null);
  const seq = useRef(0);
  const toastSeq = useRef(0);

  const isDesk = !!session && DESK_ROLES.has(session.role);

  useEffect(() => {
    setState(null);
    setStatus(null);
    setEngineers([]);
    setDesks([]);
    setClosedReason(null);
    if (!session || !isDesk) return;
    const link = new ServerLink(session, {
      onStatus: s => {
        setStatus(s);
        // Без связи показывать устаревшую смену как живую нельзя
        if (s !== 'open') setState(null);
      },
      onMessage: m => {
        if (m.t === 'room_closed') {
          setClosedReason(typeof m.reason === 'string' ? m.reason : 'closed');
        } else if (m.t === 'state' && m.state) {
          // История смены приходит не в каждом снимке (server/host.mjs): между ними — прежняя
          const next = m.state as EngineState;
          setState(prev => (next.allHistoricalTasks || !prev ? next : { ...next, allHistoricalTasks: prev.allHistoricalTasks, archivedTasks: prev.archivedTasks }));
          setRevision(typeof m.rev === 'number' ? m.rev : r => r + 1);
        } else if (m.t === 'toast' && typeof m.message === 'string') {
          setToast({ message: m.message, durationMs: typeof m.durationMs === 'number' ? m.durationMs : 4000, id: ++toastSeq.current });
        } else if (m.t === 'presence' && Array.isArray(m.engineers)) {
          setEngineers(m.engineers.filter((x): x is string => typeof x === 'string'));
          if (Array.isArray(m.desks)) {
            setDesks((m.desks as { login?: unknown; role?: unknown; count?: unknown }[])
              .filter(d => typeof d?.login === 'string' && typeof d?.role === 'string')
              .map(d => ({ login: String(d.login), role: String(d.role), count: Number(d.count) || 1 })));
          }
        } else if (m.t === 'ack' && m.ok === false && typeof m.error === 'string') {
          // Текст присылает сервер; свой словарь — на случай прежней версии сервера
          const text = typeof m.message === 'string' && m.message ? m.message : REJECT_TEXT[m.error] || `Сервер отклонил действие: ${m.error}`;
          setToast({ message: text, durationMs: 5000, id: ++toastSeq.current });
        }
      }
    });
    linkRef.current = link;
    return () => { link.close(); if (linkRef.current === link) linkRef.current = null; };
  }, [session?.token, isDesk]); // eslint-disable-line react-hooks/exhaustive-deps

  const remote = useMemo<RemoteShift | null>(() => {
    if (!state || status !== 'open') return null;
    return {
      state,
      revision,
      toast,
      send: (cmd: EngineCommand) => {
        const ok = linkRef.current?.send({ t: 'cmd', id: ++seq.current, cmd });
        if (!ok) setToast({ message: 'Нет связи с сервером: действие не отправлено.', durationMs: 4000, id: ++toastSeq.current });
      }
    };
  }, [state, status, revision, toast]);

  return { remote, status, engineers, desks, closedReason };
}
