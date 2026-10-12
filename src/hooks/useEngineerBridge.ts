/**
 * Диспетчерская сторона моста: раз в секунду и при каждом изменении уведомлений
 * публикует снимок состояния, принимает ответы инженера из приложения `#/engineer`.
 * Пока приложение инженера подключено за сотрудника, он отвечает сам — движок
 * не подтверждает вызов за него автоматически.
 */
import { useEffect, useRef, useState } from 'react';
import { CrewNotification, OtoTask, Worker } from '../types';
import { buildSnapshot, openBridgeChannel, parseBridgeMessage } from '../services/engineerBridge';

interface Params {
  workers: Worker[];
  tasks: OtoTask[];
  notifications: CrewNotification[];
  simClockSec: number;
  onRespond: (notificationId: string, accept: boolean) => void;
}

/** @returns ID сотрудника, за которого сейчас отвечает приложение инженера (или null) */
export function useEngineerBridge({ workers, tasks, notifications, simClockSec, onRespond }: Params): string | null {
  const [connectedWorkerId, setConnectedWorkerId] = useState<string | null>(null);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const latest = useRef({ workers, tasks, notifications, simClockSec });
  const respondRef = useRef(onRespond);
  latest.current = { workers, tasks, notifications, simClockSec };
  respondRef.current = onRespond;

  const publish = () => {
    const ch = channelRef.current;
    if (!ch) return;
    const { workers: w, tasks: t, notifications: n, simClockSec: c } = latest.current;
    try { ch.postMessage(buildSnapshot(w, t, n, c, Date.now())); } catch { /* канал закрыт */ }
  };

  useEffect(() => {
    const ch = openBridgeChannel();
    channelRef.current = ch;
    if (!ch) return;
    ch.onmessage = ev => {
      const msg = parseBridgeMessage(ev.data);
      if (!msg) return;
      if (msg.t === 'hello') { setConnectedWorkerId(msg.workerId); publish(); }
      else if (msg.t === 'bye') setConnectedWorkerId(prev => (prev === msg.workerId ? null : prev));
      else if (msg.t === 'ping') publish();
      else if (msg.t === 'respond') respondRef.current(msg.notificationId, msg.accept);
    };
    const timer = window.setInterval(publish, 1000);
    return () => {
      window.clearInterval(timer);
      ch.close();
      channelRef.current = null;
    };
  }, []);

  // Сразу после изменения уведомлений — не ждём секундного тика
  useEffect(() => { publish(); }, [notifications]);

  return connectedWorkerId;
}
