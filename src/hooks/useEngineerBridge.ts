/**
 * Диспетчерская сторона моста: раз в секунду и при каждом изменении уведомлений
 * публикует снимок состояния, принимает ответы инженеров.
 *
 * Два транспорта работают одновременно:
 *   — BroadcastChannel: приложение инженера в соседней вкладке этого же браузера;
 *   — сервер (WebSocket), если диспетчерская вошла в систему: телефоны инженеров.
 *
 * Пока инженер подключён за сотрудника, он отвечает сам — движок не
 * подтверждает вызов за него автоматически.
 */
import { useEffect, useRef, useState } from 'react';
import { CrewNotification, OtoTask, Worker } from '../types';
import { buildSnapshot, openBridgeChannel, parseBridgeMessage } from '../services/engineerBridge';
import { LinkStatus, ServerLink, Session } from '../services/serverLink';

interface Params {
  workers: Worker[];
  tasks: OtoTask[];
  notifications: CrewNotification[];
  simClockSec: number;
  onRespond: (notificationId: string, accept: boolean) => void;
  /** Вход на сервер; null — работаем без сервера */
  session: Session | null;
}

export interface EngineerBridgeState {
  /** Сотрудники, за которых сейчас отвечают инженеры (вкладка или телефон) */
  connectedWorkerIds: string[];
  /** Состояние связи с сервером; null, если входа нет */
  serverStatus: LinkStatus | null;
  /** Сервер отказал в ведении смены: она уже ведётся в другой диспетчерской */
  notHost: boolean;
}

const DESK_ROLES = new Set(['DISPATCHER', 'SHIFT_LEAD']);

export function useEngineerBridge({ workers, tasks, notifications, simClockSec, onRespond, session }: Params): EngineerBridgeState {
  const [tabIds, setTabIds] = useState<string[]>([]);
  const [remoteIds, setRemoteIds] = useState<string[]>([]);
  const [serverStatus, setServerStatus] = useState<LinkStatus | null>(null);
  const [notHost, setNotHost] = useState(false);

  const channelRef = useRef<BroadcastChannel | null>(null);
  const linkRef = useRef<ServerLink | null>(null);
  const latest = useRef({ workers, tasks, notifications, simClockSec });
  const respondRef = useRef(onRespond);
  latest.current = { workers, tasks, notifications, simClockSec };
  respondRef.current = onRespond;

  const publish = () => {
    const { workers: w, tasks: t, notifications: n, simClockSec: c } = latest.current;
    const snap = buildSnapshot(w, t, n, c, Date.now());
    try { channelRef.current?.postMessage(snap); } catch { /* канал закрыт */ }
    linkRef.current?.send(snap as unknown as Record<string, unknown>);
  };
  const publishRef = useRef(publish);
  publishRef.current = publish;

  // Соседняя вкладка того же браузера
  useEffect(() => {
    const ch = openBridgeChannel();
    channelRef.current = ch;
    if (!ch) return;
    ch.onmessage = ev => {
      const msg = parseBridgeMessage(ev.data);
      if (!msg) return;
      if (msg.t === 'hello') { setTabIds(prev => (prev.includes(msg.workerId) ? prev : [...prev, msg.workerId])); publishRef.current(); }
      else if (msg.t === 'bye') setTabIds(prev => prev.filter(id => id !== msg.workerId));
      else if (msg.t === 'ping') publishRef.current();
      else if (msg.t === 'respond') respondRef.current(msg.notificationId, msg.accept);
    };
    return () => { ch.close(); channelRef.current = null; };
  }, []);

  // Сервер: только для диспетчера и начальника смены
  useEffect(() => {
    if (!session || !DESK_ROLES.has(session.role)) {
      linkRef.current = null;
      setServerStatus(null);
      setRemoteIds([]);
      setNotHost(false);
      return;
    }
    const link = new ServerLink(session, {
      onStatus: s => {
        setServerStatus(s);
        if (s !== 'open') setRemoteIds([]);
        if (s === 'open') publishRef.current();
      },
      onMessage: m => {
        if (m.t === 'hello' && typeof m.workerId === 'string') {
          const id = m.workerId;
          setRemoteIds(prev => (prev.includes(id) ? prev : [...prev, id]));
          publishRef.current();
        } else if (m.t === 'bye' && typeof m.workerId === 'string') {
          const id = m.workerId;
          setRemoteIds(prev => prev.filter(x => x !== id));
        } else if (m.t === 'respond' && typeof m.notificationId === 'string' && typeof m.accept === 'boolean') {
          respondRef.current(m.notificationId, m.accept);
        } else if (m.t === 'error' && m.code === 'not_host') setNotHost(true);
        else if (m.t === 'host' && m.online === true) setNotHost(false);
      }
    });
    linkRef.current = link;
    return () => { link.close(); if (linkRef.current === link) linkRef.current = null; };
  }, [session?.token, session?.role]);

  useEffect(() => {
    const timer = window.setInterval(() => publishRef.current(), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Сразу после изменения уведомлений — не ждём секундного тика
  useEffect(() => { publishRef.current(); }, [notifications]);

  const connectedWorkerIds = [...new Set([...tabIds, ...remoteIds])];
  return { connectedWorkerIds, serverStatus, notHost };
}
