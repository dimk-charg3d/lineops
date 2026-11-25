/**
 * Мост с приложением инженера в соседней вкладке этого же браузера
 * (BroadcastChannel): раз в секунду и при изменении уведомлений публикует
 * снимок, принимает ответы. Телефоны инженеров на других устройствах
 * подключаются к серверу напрямую (server/host.mjs), мост для них не нужен.
 *
 * Пока инженер подключён за сотрудника, он отвечает сам — ядро не
 * подтверждает вызов за него автоматически.
 */
import { useEffect, useRef, useState } from 'react';
import { AirfieldMode, Closure, CrewNotification, DeferredDefect, Emergency, MccFinding, MelCategory, OtoTask, TaskPriority, Worker } from '../types';
import { buildSnapshot, openBridgeChannel, parseBridgeMessage } from '../services/engineerBridge';

interface Params {
  workers: Worker[];
  tasks: OtoTask[];
  notifications: CrewNotification[];
  simClockSec: number;
  /** Час старта смены: часы в приложении инженера совпадают с диспетчерской */
  shiftStartHour?: number;
  /** Аэродром смены: приложение инженера в соседней вкладке рисует под маршрутом Шереметьево или полигон ВДНХ */
  airfieldMode?: AirfieldMode;
  onRespond: (notificationId: string, accept: boolean) => void;
  /** Отказ после подтверждения из приложения инженера */
  onWithdraw?: (notificationId: string, reason?: string) => void;
  /** AOG объявлен или снят из приложения инженера: workerId — кто именно */
  onSetPriority?: (taskId: string, priority: TaskPriority, workerId: string) => void;
  /** ЧС: перекличка уходит на телефоны, отметки — обратно */
  emergency?: Emergency | null;
  onEmergencyAck?: (workerId: string, sheltered: boolean) => void;
  /** Инженер сообщил, что нашёл при осмотре */
  onMccFinding?: (taskId: string, finding: MccFinding, workerId: string, note?: string, mel?: { melCategory?: MelCategory; dueDays?: number }) => void;
  /** Завершить работы по вызову */
  onFinishWork?: (taskId: string) => void;
  /** Инженер прибыл к борту */
  onArriveOnSite?: (taskId: string, workerId?: string) => void;
  /** Перекрытия на перроне */
  closures?: Closure[];
  /** Действующие отложенные дефекты (ATLB) */
  deferredDefects?: DeferredDefect[];
  /** Код смены (комната), в которой работает диспетчерская */
  room?: string;
}

export interface EngineerBridgeState {
  /** Сотрудники, за которых отвечают приложения инженера в соседних вкладках */
  connectedWorkerIds: string[];
}

export function useEngineerBridge({ workers, tasks, notifications, simClockSec, shiftStartHour, airfieldMode, onRespond, onWithdraw, onSetPriority, emergency, onEmergencyAck, onMccFinding, onFinishWork, closures, deferredDefects, room }: Params): EngineerBridgeState {
  const [tabIds, setTabIds] = useState<string[]>([]);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const latest = useRef({ workers, tasks, notifications, simClockSec, shiftStartHour, airfieldMode, emergency, closures, deferredDefects, room });
  const emergencyAckRef = useRef(onEmergencyAck);
  emergencyAckRef.current = onEmergencyAck;
  const findingRef = useRef(onMccFinding);
  findingRef.current = onMccFinding;
  const finishWorkRef = useRef(onFinishWork);
  finishWorkRef.current = onFinishWork;
  const respondRef = useRef(onRespond);
  const withdrawRef = useRef(onWithdraw);
  const priorityRef = useRef(onSetPriority);
  latest.current = { workers, tasks, notifications, simClockSec, shiftStartHour, airfieldMode, emergency, closures, deferredDefects, room };
  respondRef.current = onRespond;
  withdrawRef.current = onWithdraw;
  priorityRef.current = onSetPriority;

  const publish = () => {
    const { workers: w, tasks: t, notifications: n, simClockSec: c, shiftStartHour: h, airfieldMode: a, emergency: e, closures: cl, deferredDefects: dd, room: r } = latest.current;
    try { channelRef.current?.postMessage(buildSnapshot(w, t, n, c, Date.now(), a, h, e, r, cl, dd)); } catch { /* канал закрыт */ }
  };
  const publishRef = useRef(publish);
  publishRef.current = publish;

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
      else if (msg.t === 'withdraw') withdrawRef.current?.(msg.notificationId, msg.reason);
      else if (msg.t === 'priority') priorityRef.current?.(msg.taskId, msg.priority, msg.workerId);
      else if (msg.t === 'emergency') emergencyAckRef.current?.(msg.workerId, msg.sheltered);
      else if (msg.t === 'finding') findingRef.current?.(msg.taskId, msg.finding, msg.workerId, msg.note, (msg.melCategory || msg.dueDays != null) ? { ...(msg.melCategory ? { melCategory: msg.melCategory } : {}), ...(msg.dueDays != null ? { dueDays: msg.dueDays } : {}) } : undefined);
      else if (msg.t === 'finish') finishWorkRef.current?.(msg.taskId);
    };
    const timer = window.setInterval(() => publishRef.current(), 1000);
    return () => { window.clearInterval(timer); ch.onmessage = null; ch.close(); channelRef.current = null; };
  }, []);

  // Сразу после изменения уведомлений — не ждём секундного тика
  useEffect(() => { publishRef.current(); }, [notifications, emergency]);

  return { connectedWorkerIds: tabIds };
}
