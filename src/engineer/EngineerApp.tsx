/**
 * ============================================================================
 * ПРИЛОЖЕНИЕ ИНЖЕНЕРА (PWA, `#/engineer`)
 * ----------------------------------------------------------------------------
 * Экран сотрудника ОТО на весь телефон: вызов, маршрут, «Принял» / «Не могу».
 *
 * Два режима, выбираются автоматически:
 *   — сервер на связи: вход под ID сотрудника и PIN смены, вызовы приходят на
 *     этот телефон, ответ уходит диспетчеру через сервер;
 *   — сервера нет: данные из диспетчерской вкладки этого же браузера (мост
 *     BroadcastChannel), как в статической сборке.
 * В Android-приложении (services/nativeShell) — всегда сервер: вызов приходит
 * уведомлением с вибрацией, даже когда экран погашен.
 * Без диспетчерской на связи показывает последнее известное состояние и
 * предупреждение.
 * ============================================================================
 */
import { setClockOrigin } from '../utils/time';
import { DEFAULT_SHIFT_START_HOUR } from '../core/dayPart';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { followPath } from '../engine/motion';
import { BridgeSnapshot, isSnapshotFresh, openBridgeChannel, parseBridgeMessage } from '../services/engineerBridge';
import { LinkStatus, ServerLink, Session, WorkerOption, apiFetch, fetchWorkers, login, loadSession, logoutRemote, probeServer, saveSession } from '../services/serverLink';
import { EngineerFeed, selectEngineerView } from '../components/EngineerFeed';
import { CATEGORY_WORD, EngineerProfile } from '../components/EngineerProfile';
import { AogAlarm, AogRaisedBanner, aogNoticeKey, isAogAlarm, isAogRaisedNotice, useAogAlarmSound, useAogNoticeAcks } from '../components/AogAlarm';
import { CategoryCode, CrewNotification, MccFinding, MelCategory, TaskPriority, Worker, OtoTask } from '../types';
import { useEngineerScene } from '../hooks/useEngineerScene';
import { formatSimClock } from '../utils/time';
import { GpsMapper, GpsProblem, watchGps } from '../services/gpsTracker';
import { VDNKH_GEO } from '../constants/vdnkh';
import { CommandQueue, QueuedCommand, withPendingAnswers } from '../services/commandQueue';
import { LogoMark } from '../components/Logo';
import { NetSettings } from '../components/NetSettings';
import { Megaphone, QrCode as QrIcon, Settings, MessageSquare, ShieldAlert, Sun, FileText } from 'lucide-react';
import { MelHilModal } from '../components/MelHilModal';
import { QrLogin } from './QrLogin';
import { ReportForm } from './ReportForm';
import { EngineerChat } from './EngineerChat';
import { useLineTime } from '../hooks/useLineTime';
import { ChatRole } from '../types/chat';
import { cancelNotificationText, isNativeApp, nativeCall, nativeEmergency, nativeNotice, nativeShift, nativeChatNotice } from '../services/nativeShell';
import { EmergencyAlarm } from '../components/EmergencyAlarm';
import { playEasterEggSound } from '../utils/easterEgg';
import {
  saveOfflineGpsBatch,
  saveOfflineGpsPoint,
  getOfflineGpsPoints,
  clearOfflineGpsPoints,
  getOfflineGpsCount,
  GpsTrackPoint
} from '../services/gpsOfflineStore';

const STORAGE_KEY = 'lineops.engineer.workerId';

const ROOM_KEY = 'lineops.engineer.room';
const GPS_PROBLEM_TEXT: Record<GpsProblem, string> = {
  denied: 'Нет разрешения на геопозицию',
  off: 'На телефоне выключена геолокация',
  lost: 'Сигнал GPS потерян: позиция считается по маршруту',
  insecure: 'В браузере геопозиция работает только по HTTPS. Откройте защищённый адрес или приложение LineOps',
  none: 'Телефон не отдаёт геопозицию'
};
const SNAPSHOT_KEY = 'lineops.engineer.snapshot';
const PIN_KEY = 'lineops.engineer.pin';
try { localStorage.removeItem(PIN_KEY); } catch { /* без хранилища */ }

const EMPTY_WORKERS: Worker[] = [];
const EMPTY_TASKS: OtoTask[] = [];
const EMPTY_IDS: string[] = [];

/** Код смены на сервере: из ссылки (?room=K7Q2) или запомненный */
function readInitialRoom(): string {
  const fromHash = new URLSearchParams((window.location.hash || '').split('?')[1] || '').get('room');
  const fromSearch = new URLSearchParams(window.location.search || '').get('room');
  const room = fromHash || fromSearch;
  if (room) return room.toUpperCase();
  try { return localStorage.getItem(ROOM_KEY) || ''; } catch { return ''; }
}

function readInitialWorkerId(): string | null {
  const fromHash = new URLSearchParams((window.location.hash || '').split('?')[1] || '').get('w');
  const fromSearch = new URLSearchParams(window.location.search || '').get('w');
  const w = fromHash || fromSearch;
  if (w) return w.toLowerCase().startsWith('w-') ? w.toLowerCase() : `w-${w.toLowerCase()}`;
  try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
}

function readInitialPin(): string {
  const fromHash = new URLSearchParams((window.location.hash || '').split('?')[1] || '').get('pin');
  const fromSearch = new URLSearchParams(window.location.search || '').get('pin');
  return fromHash || fromSearch || '';
}

/** profile — карточка сотрудника: открывается нажатием на логотип, на экране вызова её нет */
const Shell: React.FC<{
  title: string;
  statusText: string;
  statusOk: boolean;
  clock?: number;
  profile?: React.ReactNode;
  children: React.ReactNode;
  onOpenChat?: () => void;
  unreadCount?: number;
  outdoorMode?: boolean;
  onToggleOutdoor?: () => void;
  onOpenMelHil?: () => void;
}> = ({ title, statusText, statusOk, clock, profile, children, onOpenChat, unreadCount = 0, outdoorMode = false, onToggleOutdoor, onOpenMelHil }) => {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  return (
  // На телефоне страница занимает весь экран, на широком мониторе — колонка телефонной ширины
  <div
    className={`h-screen w-screen flex justify-center overflow-hidden ${outdoorMode ? 'lineops-outdoor' : ''}`}
    style={{
      background: outdoorMode ? '#ffffff' : 'var(--surface-2)',
      color: outdoorMode ? '#000000' : 'var(--text)',
      filter: outdoorMode ? 'contrast(1.2)' : undefined
    }}
  >
    <div
      className="w-full max-w-[520px] h-full flex flex-col overflow-hidden md:border-x relative"
      style={{
        borderColor: outdoorMode ? '#000000' : 'var(--border)',
        background: outdoorMode ? '#ffffff' : undefined
      }}
    >
      <div
        className="px-3.5 py-1.5 border-b"
        style={{
          borderColor: outdoorMode ? '#000000' : 'var(--border)',
          background: outdoorMode ? '#f4f4f5' : 'var(--surface)'
        }}
      >
        <div className="flex items-center gap-2">
          {profile ? (
            <button type="button" className="shrink-0 rounded-lg" style={{ color: outdoorMode ? '#000000' : 'var(--text)', outline: profileOpen ? '2px solid var(--accent)' : undefined }} onClick={() => setProfileOpen(v => !v)} aria-expanded={profileOpen} aria-label="Мои данные" title="Мои данные">
              <LogoMark height={26} />
            </button>
          ) : (
            <span className="shrink-0" style={{ color: outdoorMode ? '#000000' : 'var(--text)' }}><LogoMark height={26} /></span>
          )}
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-bold leading-tight truncate" style={{ color: outdoorMode ? '#000000' : undefined }}>{title}</div>
            <div className="text-[11px] font-semibold" style={{ color: statusOk ? (outdoorMode ? '#15803d' : 'var(--ok)') : (outdoorMode ? '#b45309' : 'var(--warn)') }}>{statusText}</div>
          </div>
          {clock !== undefined && <span className="num text-[12px] font-bold mr-1" style={{ color: outdoorMode ? '#000000' : 'var(--text-3)' }}>{formatSimClock(clock)}</span>}
          {onOpenChat && (
            <button
              type="button"
              className="p-1.5 rounded-lg text-[var(--text)] hover:opacity-75 active:scale-95 transition-all relative flex items-center justify-center shrink-0 cursor-pointer"
              onClick={onOpenChat}
              aria-label="Чат с диспетчером"
              title="LineTime: связь с диспетчером"
            >
              <MessageSquare className="w-5 h-5" />
              {unreadCount > 0 && (
                <span className="num absolute -top-0.5 -right-0.5 min-w-[16px] h-[16px] px-1 rounded-full text-[9.5px] font-bold text-white flex items-center justify-center shadow" style={{ background: 'var(--danger)' }}>
                  {unreadCount}
                </span>
              )}
            </button>
          )}
          {onOpenMelHil && (
            <button
              type="button"
              className="p-1.5 rounded-lg text-[var(--text)] hover:opacity-75 active:scale-95 transition-all flex items-center justify-center shrink-0 cursor-pointer"
              onClick={onOpenMelHil}
              aria-label="Ведомость MEL / HIL"
              title="Ведомость отложенных дефектов по MEL (Hold Item List)"
            >
              <FileText className="w-5 h-5" />
            </button>
          )}
          <button
            type="button"
            className="p-1.5 rounded-lg text-[var(--text)] hover:opacity-75 active:scale-95 transition-all flex items-center justify-center shrink-0 cursor-pointer"
            onClick={() => setSettingsOpen(true)}
            aria-label="Серверы и связь"
            title="Серверы и связь"
          >
            <Settings className="w-5 h-5" />
          </button>
        </div>
      </div>
      {profile && profileOpen && <div onClick={() => setProfileOpen(false)}>{profile}</div>}
      {children}
      {settingsOpen && <NetSettings onClose={() => setSettingsOpen(false)} />}
    </div>
  </div>
  );
};

// ─── Режим сервера ────────────────────────────────────────────────────────────

const ServerEngineer: React.FC<{ initial: Session | null }> = ({ initial }) => {
  const [session, setSession] = useState<Session | null>(initial);
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [isMelHilOpen, setIsMelHilOpen] = useState(false);
  const chatMsgHandler = useRef<(m: Record<string, unknown>) => void>(() => {});
  const checkAndNotifyChatRef = useRef<(m: unknown) => void>(() => {});
  const requestHistoryRef = useRef<(() => void) | null>(null);
  // Последний снимок хранится на телефоне: перезапуск без связи не оставляет инженера без вызова и маршрута
  const [snapshot, setSnapshot] = useState<BridgeSnapshot | null>(() => {
    if (!initial) return null;
    try { return JSON.parse(localStorage.getItem(`${SNAPSHOT_KEY}.${initial.room}.${initial.workerId}`) ?? 'null'); } catch { return null; }
  });

  // При смене смены или пользователя снимок старого сотрудника сбрасывается и подгружается актуальный
  useEffect(() => {
    if (!session) {
      setSnapshot(null);
      return;
    }
    try {
      const cached = JSON.parse(localStorage.getItem(`${SNAPSHOT_KEY}.${session.room}.${session.workerId}`) ?? 'null');
      setSnapshot(cached);
    } catch {
      setSnapshot(null);
    }
  }, [session?.room, session?.workerId]);
  useEffect(() => {
    if (!snapshot || !session) return;
    const t = window.setTimeout(() => {
      try { localStorage.setItem(`${SNAPSHOT_KEY}.${session.room}.${session.workerId}`, JSON.stringify(snapshot)); } catch { /* хранилище недоступно или полно */ }
    }, 3000);
    return () => window.clearTimeout(t);
  }, [snapshot, session]);
  syncClock(snapshot);
  const [lastMsgAt, setLastMsgAt] = useState(0);
  const [hostOnline, setHostOnline] = useState(true);
  const [status, setStatus] = useState<LinkStatus>('connecting');
  const [now, setNow] = useState(() => Date.now());
  const [notice, setNotice] = useState<string | null>(null);
  const [activeLink, setActiveLink] = useState<ServerLink | null>(null);
  const linkRef = useRef<ServerLink | null>(null);
  // Ответы инженера сначала сохраняются на телефоне: связь на перроне пропадает
  const queue = useMemo(() => {
    let storage: Storage | null = null;
    try { storage = localStorage; } catch { /* без хранилища очередь живёт до закрытия вкладки */ }
    return new CommandQueue(`lineops.outbox.${session?.room ?? ''}.${session?.workerId ?? ''}`, storage);
  }, [session?.room, session?.workerId]);
  const [queued, setQueued] = useState(queue.pending);
  const flushQueue = useCallback(() => {
    if (linkRef.current) queue.flush(m => linkRef.current!.send(m));
    setQueued([...queue.pending]);
  }, [queue]);

  const [workers, setWorkers] = useState<WorkerOption[]>([]);
  // У каждой диспетчерской своя смена: сотрудники и вход — в смене с этим кодом
  const [room, setRoom] = useState<string>(readInitialRoom);
  /** Заявка о неисправности без входа в смену */
  const [reporting, setReporting] = useState(false);
  /** Сканер QR сотрудника: смена, сотрудник и PIN подставляются автоматически */
  const [scanning, setScanning] = useState(false);
  const [pickId, setPickId] = useState<string>(() => readInitialWorkerId() || '');
  // PIN инженера хранится только в памяти сессии и не оседает в localStorage
  const [pin, setPin] = useState<string>(readInitialPin);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Пустой список сотрудников: смены нет или до сервера не достучаться
  const [unreachable, setUnreachable] = useState(false);

  const performLogin = useCallback(async (workerId: string, roomCode: string, pinCode: string) => {
    if (!workerId || !roomCode || !pinCode) return false;
    setBusy(true);
    setLoginError(null);
    const res = await login(workerId, pinCode, undefined, roomCode);
    setBusy(false);
    if (!res.ok) {
      setLoginError(res.reason === 'too_many' ? 'Слишком много попыток, подождите минуту' : res.reason === 'offline' ? 'Сервер не отвечает' : 'Неверный PIN');
      return false;
    }
    try {
      localStorage.setItem(STORAGE_KEY, workerId);
      localStorage.setItem(ROOM_KEY, roomCode);
      localStorage.removeItem(PIN_KEY);
    } catch { /* без хранилища */ }
    saveSession(res.session, 'engineer');
    setNotice(null);
    setSession(res.session);
    return true;
  }, []);

  const onScanned = useCallback((r: { room: string; workerId: string; pin?: string }) => {
    setScanning(false);
    setPickId(r.workerId);
    setRoom(r.room);
    if (r.pin) {
      setPin(r.pin);
      void performLogin(r.workerId, r.room, r.pin);
    }
  }, [performLogin]);

  const autoLoginAttempted = useRef(false);
  useEffect(() => {
    const initRoom = readInitialRoom();
    const initWorker = readInitialWorkerId();
    const initPin = readInitialPin();
    if (initRoom && initWorker && initPin) {
      const needsSwitch = !session || session.room !== initRoom || (session.workerId || session.login) !== initWorker;
      if (needsSwitch && !autoLoginAttempted.current) {
        autoLoginAttempted.current = true;
        void performLogin(initWorker, initRoom, initPin);
      }
    }
  }, [session, performLogin]);

  useEffect(() => {
    if (session) return;
    let alive = true;
    // Через VPN и мобильную сеть ответ иногда идёт секунды: «нет связи» — только после двух неудач подряд
    let misses = 0;
    const load = async () => {
      const list = room.length === 4 ? await fetchWorkers(undefined, room) : [];
      const down = list.length === 0 && !(await probeServer(undefined, 10000));
      if (!alive) return;
      misses = down ? misses + 1 : 0;
      setUnreachable(misses >= 2);
      setWorkers(list);
      setPickId(prev => (prev && list.some(w => w.id === prev) ? prev : list[0]?.id || ''));
    };
    load();
    const t = window.setInterval(load, 5000);
    return () => { alive = false; window.clearInterval(t); };
  }, [session, room]);

  useEffect(() => {
    if (!session) { setActiveLink(null); return; }
    const link = new ServerLink(session, {
      onStatus: s => {
        setStatus(s);
        if (s === 'open') {
          flushQueue();
          requestHistoryRef.current?.();
        } else {
          queue.linkLost();
        }
        // Сервер не принял токен (просрочен, смена пересобрана): вернуться к входу
        if (s === 'denied') { saveSession(null, 'engineer'); setSession(null); setSnapshot(null); setNotice('Сессия закончилась, войдите снова'); }
        // Смену закрыли в диспетчерской: её ID больше не действуют
        if (s === 'room_closed') { saveSession(null, 'engineer'); setSession(null); setSnapshot(null); setRoom(''); setNotice('Смена закрыта. Войдите в новую по её коду.'); }
      },
      onMessage: m => {
        setLastMsgAt(Date.now());
        if (m.t === 'ack' && typeof m.cid === 'string') {
          queue.ack(m.cid);
          if (m.ok === false || m.error) {
            setNotice(typeof m.message === 'string' && m.message ? m.message : `Ошибка синхронизации: ${m.error || 'действие отклонено сервером'}`);
          }
          flushQueue();
        }
        if (m.t === 'snapshot') { setSnapshot(m as unknown as BridgeSnapshot); setHostOnline(true); }
        else if (m.t === 'host') setHostOnline(m.online !== false);
        else if (m.t === 'chat_msg') {
          chatMsgHandler.current(m);
          if (m.message && typeof m.message === 'object') checkAndNotifyChatRef.current(m.message);
        } else if (m.t === 'chat_history' || m.t === 'chat_updated' || m.t === 'chat_read') {
          chatMsgHandler.current(m);
        } else if (m.t === 'easter_egg') {
          playEasterEggSound();
        }
        else if (m.t === 'error') {
          const text: Record<string, string> = {
            no_dispatcher: 'Диспетчерская не на связи, ответ не отправлен',
            not_pending: 'На этот вызов уже есть ответ',
            not_accepted: 'Отказаться можно только от принятого вызова',
            not_yours: 'Это не ваш вызов'
          };
          setNotice(typeof m.message === 'string' && m.message ? m.message : text[String(m.code)] || 'Сервер отклонил действие');
        }
      }
    });
    linkRef.current = link;
    setActiveLink(link);
    // Подтверждение могло потеряться: первое действие в очереди отправляется снова
    const retry = window.setInterval(flushQueue, 2000);
    return () => { window.clearInterval(retry); link.close(); linkRef.current = null; setActiveLink(null); };
  }, [session, queue, flushQueue]);

  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    (window as unknown as { __lineopsKeepalive?: () => void }).__lineopsKeepalive = () => {
      setNow(Date.now());
      if (linkRef.current) {
        if (linkRef.current.status !== 'open') {
          linkRef.current.reconnectNow();
        } else {
          linkRef.current.touch();
        }
      }
    };
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        setNow(Date.now());
        queue.linkLost();
        if (linkRef.current) {
          if (linkRef.current.status !== 'open') {
            linkRef.current.reconnectNow();
          } else {
            linkRef.current.touch();
          }
        }
        flushQueue();
      }
    };
    const onOnline = () => {
      queue.linkLost();
      linkRef.current?.reconnectNow();
      flushQueue();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      delete (window as unknown as { __lineopsKeepalive?: () => void }).__lineopsKeepalive;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, [queue, flushQueue]);

  const doLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pickId) return;
    await performLogin(pickId, room, pin);
  };

  const logout = () => {
    if (session) void logoutRemote(session);
    saveSession(null, 'engineer');
    try {
      localStorage.removeItem(PIN_KEY);
      localStorage.removeItem(STORAGE_KEY);
    } catch { /* без хранилища */ }
    setSession(null);
    setSnapshot(null);
    setPin('');
    setPickId('');
  };

  const scene = useEngineerScene(snapshot?.airfield, session);
  const view = useMemo(
    () => snapshot && session?.workerId
      ? selectEngineerView(session.workerId, snapshot.workers, withPendingAnswers(snapshot.notifications, queued), snapshot.tasks)
      : null,
    [snapshot, session?.workerId, queued]
  );
  // Свежесть считается по времени прихода сообщения: часы телефона и сервера могут расходиться
  const online = status === 'open' && hostOnline && lastMsgAt > 0 && now - lastMsgAt <= 5000;
  const act = useCallback((cmd: QueuedCommand['cmd']) => {
    queue.enqueue(cmd);
    flushQueue();
    if (!linkRef.current || status !== 'open') setNotice('Нет связи: действие сохранено на телефоне и уйдёт, когда связь появится');
  }, [queue, flushQueue, status]);

  const respond = useCallback((notificationId: string, accept: boolean) => act({ type: 'RESPOND', notificationId, accept }), [act]);

  const withdraw = useCallback((notificationId: string, reason: string) => act({ type: 'WITHDRAW', notificationId, reason }), [act]);

  // AOG по своему вызову: автора (инженер) и сотрудника сервер ставит сам
  const setPriority = useCallback((taskId: string, priority: TaskPriority) => act({ type: 'SET_PRIORITY', taskId, priority }), [act]);
  // Что нашёл при осмотре: сотрудника сервер ставит по входу
  const finding = useCallback((taskId: string, f: MccFinding, note?: string, mel?: { melCategory?: MelCategory; dueDays?: number }) => act({ type: 'MCC_FINDING', taskId, finding: f, ...(note ? { note } : {}), ...(mel?.melCategory ? { melCategory: mel.melCategory } : {}), ...(mel?.dueDays != null ? { dueDays: mel.dueDays } : {}) }), [act]);
  // Завершение работы у борта («Работы выполнены»)
  const finishWork = useCallback((taskId: string, note?: string) => act({ type: 'FINISH_WORK', taskId, ...(note ? { note } : {}) }), [act]);
  // Доклад о прибытии к борту («Прибыл»)
  const arriveOnSite = useCallback((taskId: string) => act({ type: 'ARRIVED_ON_SITE', taskId }), [act]);

  // GPS — по выбору инженера: разрешение спрашивает браузер, точки уходят, только пока есть связь
  // Офлайн-буфер GPS (IndexedDB с фоллбэком на localStorage): копит точки при обрыве сети и досылает пакетом в /api/v1/track
  const [gpsOn, setGpsOn] = useState(false);
  const toggleGps = useCallback(() => {
    setGpsOn(prev => {
      const next = !prev;
      if (!next && linkRef.current && status === 'open') {
        linkRef.current.send({ t: 'gps_mode', mode: 'synthetic' });
      }
      return next;
    });
  }, [status]);
  const [gpsState, setGpsState] = useState<string | null>(null);
  const [lastFixTimeMs, setLastFixTimeMs] = useState<number>(0);
  const [lastFixSecAgo, setLastFixSecAgo] = useState<number>(0);
  const [offlineCount, setOfflineCount] = useState<number>(0);
  const gpsLostReportedRef = useRef(false);

  const [outdoorMode, setOutdoorMode] = useState(() => {
    try { return localStorage.getItem('lineops.outdoor_mode') === 'true'; } catch { return false; }
  });
  const toggleOutdoorMode = useCallback(() => {
    setOutdoorMode(prev => {
      const next = !prev;
      try { localStorage.setItem('lineops.outdoor_mode', String(next)); } catch {}
      return next;
    });
  }, []);

  const meRef = useRef<{ x: number; y: number } | null>(null);
  const gpsWorker = snapshot?.workers.find(w => w.id === session?.workerId);
  meRef.current = gpsWorker ? { x: gpsWorker.x, y: gpsWorker.y } : null;
  const isVdnkh = (snapshot?.airfield?.mode ?? 'VDNKH') === 'VDNKH';
  const offlineCountRef = useRef(offlineCount);
  offlineCountRef.current = offlineCount;
  const mapperRef = useRef<GpsMapper | null>(null);

  useEffect(() => {
    getOfflineGpsCount().then(setOfflineCount).catch(() => {});
  }, []);

  // Мониторинг актуальности GPS: бейдж потери фикса и логирование событий LOST / RESTORED
  useEffect(() => {
    if (!gpsOn || lastFixTimeMs === 0) {
      setLastFixSecAgo(0);
      gpsLostReportedRef.current = false;
      return;
    }
    const t = window.setInterval(() => {
      const sec = Math.floor((Date.now() - lastFixTimeMs) / 1000);
      setLastFixSecAgo(sec);
      if (sec >= 25 && !gpsLostReportedRef.current) {
        gpsLostReportedRef.current = true;
        if (linkRef.current && status === 'open') {
          linkRef.current.send({ t: 'gps_state', state: 'LOST', lastFixSecAgo: sec });
        }
      } else if (sec < 25 && gpsLostReportedRef.current) {
        gpsLostReportedRef.current = false;
        if (linkRef.current && status === 'open') {
          linkRef.current.send({ t: 'gps_state', state: 'RESTORED' });
        }
      }
    }, 1000);
    return () => window.clearInterval(t);
  }, [gpsOn, lastFixTimeMs, status]);

  // Автоматический сброс накопленного офлайн-буфера (IndexedDB / localStorage) при восстановлении связи
  useEffect(() => {
    if (status === 'open') {
      getOfflineGpsPoints().then(async pts => {
        if (!pts || pts.length === 0) return;
        const chunk = pts.slice(0, 500);
        try {
          const res = await apiFetch('api/v1/track', undefined, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(session?.token ? { Authorization: `Bearer ${session.token}` } : {}),
              ...(session?.room ? { 'x-room': session.room } : {})
            },
            body: JSON.stringify({ points: chunk })
          });
          if (res.ok || res.status === 400) {
            await clearOfflineGpsPoints(chunk.length);
            const remain = await getOfflineGpsCount();
            setOfflineCount(remain);
          }
        } catch {}
      }).catch(() => {});
    }
  }, [status, session?.token, session?.room]);

  useEffect(() => {
    if (!gpsOn || status === 'preempted') { setGpsState(null); return; }
    const userSens = typeof window !== 'undefined'
      ? Number(new URLSearchParams(window.location.search || (window.location.hash || '').split('?')[1] || '').get('gps_sens'))
      : NaN;
    const sens = Number.isFinite(userSens) && userSens > 0 ? userSens : 1.0;
    if (!mapperRef.current) {
      mapperRef.current = isVdnkh
        ? new GpsMapper(VDNKH_GEO.latLonToMap, p => p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100, false, sens, true)
        : new GpsMapper(undefined, undefined, false, sens, false);
    }
    const mapper = mapperRef.current;
    return watchGps(
      (lat, lon, accuracy, speed, _bearing, timeMs) => {
        setLastFixTimeMs(Date.now());
        setLastFixSecAgo(0);
        const anchor = meRef.current || { x: 50, y: 50 };
        const fix = mapper.map(lat, lon, accuracy, anchor, timeMs);
        if (fix.jumpDetected) {
          const spdText = fix.jumpSpeed ? ` (${Math.round(fix.jumpSpeed)} м/с)` : '';
          setGpsState(`⚠️ Скачок GPS отклонён${spdText}`);
          return;
        }
        const pt: GpsTrackPoint = {
          obj: session?.workerId || 'e-01',
          lat,
          lon,
          t: timeMs ? new Date(timeMs).toISOString() : new Date().toISOString(),
          acc: fix.accuracyM,
          spd: Number.isFinite(speed) ? Math.round((speed || 0) * 10) / 10 : 0
        };
        if (linkRef.current && status === 'open') {
          getOfflineGpsPoints().then(async pending => {
            if (pending.length > 0) {
              const chunk = pending.slice(0, 500);
              const batch = [...chunk, pt];
              try {
                const res = await apiFetch('api/v1/track', undefined, {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    ...(session?.token ? { Authorization: `Bearer ${session.token}` } : {}),
                    ...(session?.room ? { 'x-room': session.room } : {})
                  },
                  body: JSON.stringify({ points: batch })
                });
                if (res.ok || res.status === 400) {
                  await clearOfflineGpsPoints(chunk.length);
                  const remain = await getOfflineGpsCount();
                  setOfflineCount(remain);
                } else {
                  await saveOfflineGpsPoint(pt);
                  const c = await getOfflineGpsCount();
                  setOfflineCount(c);
                }
              } catch {
                await saveOfflineGpsPoint(pt);
                const c = await getOfflineGpsCount();
                setOfflineCount(c);
              }
            }
          }).catch(() => {});
          linkRef.current.send({ t: 'gps', ...fix, lat, lon });
        } else {
          saveOfflineGpsPoint(pt).then(async () => {
            const c = await getOfflineGpsCount();
            setOfflineCount(c);
          }).catch(() => {});
        }
        const polyName = isVdnkh ? 'ВДНХ' : 'перрон';
        const offlineTag = offlineCountRef.current > 0 ? ` · Офлайн-буфер: ${offlineCountRef.current} тчк` : '';
        const sensTag = sens > 1.0 ? ` (×${sens})` : '';
        setGpsState(fix.relative
          ? `GPS${sensTag} · [${fix.x.toFixed(1)}%, ${fix.y.toFixed(1)}%] · ±${Math.round(fix.accuracyM)}м${offlineTag}`
          : `GPS на полигоне (${polyName}) · ±${Math.round(fix.accuracyM)}м${offlineTag}`);
      },
      p => setGpsState(GPS_PROBLEM_TEXT[p])
    );
  }, [gpsOn, status, isVdnkh, session?.workerId, session?.token, session?.room]);

  // Синтетическое автодвижение: если инженер выбирает синтетику («ФЕЙК МЕТРИКИ»),
  // он автоматически начинает двигаться по карте к назначенному борту.
  const [simMoving, setSimMoving] = useState(false);
  const simMovementRef = useRef<{
    taskId: string;
    idx: number;
    pos: { x: number; y: number };
  } | null>(null);

  useEffect(() => {
    if (gpsOn || status === 'preempted') {
      simMovementRef.current = null;
      setSimMoving(false);
      return;
    }

    const currentNotif = view?.current as CrewNotification | undefined;
    const worker = view?.worker;
    const isAccepted = currentNotif?.status === 'ACCEPTED' || worker?.status === 'IN_TRANSIT' || worker?.status === 'BOARDING_VEHICLE';

    if (!currentNotif || !isAccepted || worker?.status === 'WORKING_ON_SITE') {
      simMovementRef.current = null;
      setSimMoving(false);
      return;
    }

    const route = (worker?.pathWaypoints && worker.pathWaypoints.length >= 2)
      ? worker.pathWaypoints
      : (currentNotif.waypoints && currentNotif.waypoints.length >= 2 ? currentNotif.waypoints : null);

    if (!route || route.length < 2) {
      setSimMoving(false);
      return;
    }

    if (!simMovementRef.current || simMovementRef.current.taskId !== currentNotif.taskId) {
      simMovementRef.current = {
        taskId: currentNotif.taskId,
        idx: 0,
        pos: { x: worker?.x ?? route[0].x, y: worker?.y ?? route[0].y }
      };
    }

    setSimMoving(true);

    const timer = window.setInterval(() => {
      const sim = simMovementRef.current;
      if (!sim || sim.taskId !== currentNotif.taskId) return;

      const isCar = worker?.vehicle === 'APRON_VEHICLE';
      const stepBudget = isCar ? 0.8 : 0.45;

      const moved = followPath(sim.pos.x, sim.pos.y, route, sim.idx, stepBudget);
      sim.pos = { x: moved.x, y: moved.y };
      sim.idx = moved.idx;

      if (linkRef.current && status === 'open') {
        linkRef.current.send({
          t: 'gps',
          x: Math.round(moved.x * 100) / 100,
          y: Math.round(moved.y * 100) / 100,
          accuracyM: 2.0,
          relative: true
        });
      }

      if (moved.done) {
        window.clearInterval(timer);
        simMovementRef.current = null;
        setSimMoving(false);
      }
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [gpsOn, status, view?.current, view?.worker]);

  // Тревога AOG: полноэкранный сигнал с сиреной, пока вызов ждёт ответа;
  // и сирена с баннером, если принятый вызов стал AOG по объявлению другого (у объявившего её нет)
  const alarm = isAogAlarm(view?.current as CrewNotification | undefined);
  const { acks, ack } = useAogNoticeAcks();
  const raised = isAogRaisedNotice(view?.current as CrewNotification | undefined, acks);
  // ЧС: своя запись переклички; сирена — пока не отметился, что получил сигнал
  const emergency = snapshot?.emergencies?.find(e => e.workerId === session?.workerId);
  const emergencyAck = useCallback((sheltered: boolean) => act({ type: 'EMERGENCY_ACK', sheltered }), [act]);
  // Тревога ЧС на весь экран — пока в зоне и не ответил, как у AOG
  const emergencyAlarm = !!emergency?.affected && emergency.state !== 'SHELTERED' && !emergency.acked;
  const { soundEnabled, enableSound } = useAogAlarmSound(alarm || raised || emergencyAlarm);
  useEffect(() => { if (emergency) nativeEmergency(emergency); }, [emergency?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Android-приложение: «на смене» в шторке и уведомление о вызове, ждущем ответа
  const me = snapshot?.workers[0];
  const shiftTitle = me ? `${me.name} · ${CATEGORY_WORD[me.categoryCode]}` : '';
  useEffect(() => { nativeShift(!!session, shiftTitle); }, [session, shiftTitle]);
  const waiting = view?.current?.status === 'SENT' ? (view.current as CrewNotification) : null;
  useEffect(() => { nativeCall(waiting); }, [waiting?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Если инженер находится в мессенджере (LineTime) и поступает новый вызов / тревога / ЧС —
  // автоматически закрываем чат и перебрасываем в окно ТО
  const currentCallId = view?.current?.id;
  const prevCallIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (view?.current && currentCallId && currentCallId !== prevCallIdRef.current) {
      setIsChatOpen(false);
    }
    prevCallIdRef.current = currentCallId;
  }, [currentCallId, view?.current]);

  useEffect(() => {
    if (alarm || emergencyAlarm) {
      setIsChatOpen(false);
    }
  }, [alarm, emergencyAlarm]);

  const chatUser = useMemo(() => ({
    id: session?.workerId || 'engineer',
    name: me?.name || session?.workerId || 'Инженер ОТО',
    role: 'ENGINEER' as ChatRole
  }), [me?.name, session?.workerId]);

  const onlineEngineerIds = useMemo(() => snapshot?.workers?.map(w => w.id) || EMPTY_IDS, [snapshot?.workers]);

  const lineTime = useLineTime({
    room: session?.room || room || 'local',
    currentUser: chatUser,
    shiftWorkers: (snapshot?.workers as unknown as Worker[]) || EMPTY_WORKERS,
    shiftTasks: (snapshot?.tasks as unknown as OtoTask[]) || EMPTY_TASKS,
    onlineEngineers: onlineEngineerIds,
    serverLink: activeLink,
    simClockSec: snapshot?.simClockSec
  });
  chatMsgHandler.current = lineTime.handleIncomingServerMessage;
  requestHistoryRef.current = lineTime.requestHistory;

  // Диспетчер отменил вызов: уведомление на телефоне с причиной, а не тихо исчезнувшая карточка.
  // Что было отменено до входа или до этого снимка, не повторяется
  const seenCancelled = useRef<Set<string> | null>(null);
  useEffect(() => { seenCancelled.current = null; }, [session?.workerId]);
  useEffect(() => {
    if (!snapshot) return;
    const cancelled = snapshot.notifications.filter(n => n.status === 'CANCELLED');
    if (seenCancelled.current === null) { seenCancelled.current = new Set(cancelled.map(n => n.id)); return; }
    for (const n of cancelled) {
      if (seenCancelled.current.has(n.id)) continue;
      seenCancelled.current.add(n.id);
      const returning = snapshot.workers[0]?.status === 'RETURNING_TO_BASE';
      const { title, text } = cancelNotificationText(n, returning);
      nativeNotice(`cancel-${n.id}`, title, text);
    }
  }, [snapshot]);

  // Фоновый тихий WebAudio-контекст на смене в Android-приложении:
  // удерживает V8 и сокет активными при выключенном экране и скрытом окне
  useEffect(() => {
    if (!isNativeApp() || !session) return;
    let ctx: AudioContext | null = null;
    let osc: OscillatorNode | null = null;
    try {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (Ctor) {
        ctx = new Ctor();
        const gain = ctx.createGain();
        gain.gain.value = 0.00001;
        osc = ctx.createOscillator();
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
      }
    } catch {}
    return () => {
      try { osc?.stop(); void ctx?.close(); } catch {}
    };
  }, [session]);

  // Уведомления о сообщениях: минималистичные, без слопа и стикеров
  const seenChatMsgIds = useRef<Set<string>>(new Set());

  const checkAndNotifyChat = useCallback((rawMsg: unknown) => {
    if (!rawMsg || typeof rawMsg !== 'object') return;
    const msg = rawMsg as { id?: string; senderId?: string; recipientId?: string; text?: string; photoUrl?: string; videoUrl?: string; audioUrl?: string; transcription?: string; fileName?: string; senderName?: string };
    if (!msg.id || seenChatMsgIds.current.has(msg.id)) return;
    seenChatMsgIds.current.add(msg.id);

    // Не уведомляем о собственных сообщениях
    const isMine = msg.senderId === chatUser.id;
    if (isMine) return;

    // Если чат открыт и приложение на экране (не скрыто/не в фоне) — системное уведомление не нужно
    const isAppVisible = typeof document !== 'undefined' && !document.hidden;
    if (isChatOpen && isAppVisible) return;

    // Уведомляем только если адресовано всем, нашей бригаде/стоянке или нам лично
    const to = msg.recipientId || 'all';
    const myStand = (view?.current as CrewNotification | undefined)?.standLabel;
    const isForMe = to === 'all'
      || to === chatUser.id
      || (to === 'desk' && (chatUser.role === 'DISPATCHER' || chatUser.role === 'SHIFT_LEAD'))
      || to.startsWith('crew_')
      || (to.startsWith('stand_') && (to.includes(chatUser.id) || (myStand ? to.includes(myStand.trim()) : false)));
    if (!isForMe) return;

    let body = msg.text ? msg.text.slice(0, 140) : '';
    if (!body) {
      if (msg.photoUrl) body = 'Фотография';
      else if (msg.videoUrl) body = 'Видеозапись';
      else if (msg.audioUrl) body = msg.transcription ? `Голосовое: ${msg.transcription.slice(0, 100)}` : 'Голосовое сообщение';
      else if (msg.fileName) body = `Документ: ${msg.fileName}`;
      else body = 'Новое сообщение';
    }

    const channelName = to === 'all'
      ? 'Общий эфир'
      : to.startsWith('stand_')
        ? 'Бригада'
        : 'Диспетчерская';
    const title = `${msg.senderName || 'Диспетчер'} · ${channelName}`;

    nativeChatNotice(msg.id, title, body);
  }, [chatUser.id, chatUser.role, isChatOpen, view]);
  checkAndNotifyChatRef.current = checkAndNotifyChat;

  // При первой загрузке помечаем старые сообщения из истории, чтобы не спамить ими
  const initialHistorySeeded = useRef(false);
  useEffect(() => {
    if (initialHistorySeeded.current) return;
    const msgs = lineTime.messages;
    if (msgs && msgs.length > 0) {
      initialHistorySeeded.current = true;
      for (const m of msgs) {
        if (m.id) seenChatMsgIds.current.add(m.id);
      }
    }
  }, [lineTime.messages]);

  // Реактивная проверка новых сообщений из стейта
  useEffect(() => {
    if (!initialHistorySeeded.current) return;
    const msgs = lineTime.messages;
    if (!msgs || msgs.length === 0) return;
    const last = msgs[msgs.length - 1];
    if (last && !seenChatMsgIds.current.has(last.id)) {
      checkAndNotifyChat(last);
    }
  }, [lineTime.messages, checkAndNotifyChat]);

  if (status === 'preempted') {
    return (
      <Shell title="LineOps · инженер" statusText="Сессия завершена" statusOk={false}>
        <div className="p-6 flex flex-col items-center justify-center text-center gap-4 my-auto">
          <div className="w-14 h-14 rounded-full flex items-center justify-center" style={{ background: 'var(--danger-soft, rgba(229, 72, 77, 0.15))', color: 'var(--danger, #e5484d)' }}>
            <ShieldAlert size={32} />
          </div>
          <div className="space-y-1">
            <div className="text-[17px] font-semibold">Вход выполнен с другого устройства</div>
            <div className="text-[13px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
              Под профилем {me?.name || session?.workerId || 'инженера'} был выполнен вход на другом терминале. Работа на этом устройстве прекращена для исключения коллизий.
            </div>
          </div>
          <button
            type="button"
            className="ui-btn ui-btn-primary w-full justify-center mt-2"
            style={{ height: 44 }}
            onClick={() => {
              try { localStorage.removeItem('lineops.session'); } catch {}
              setSession(null);
              setStatus('connecting');
            }}
          >
            Войти заново
          </button>
        </div>
      </Shell>
    );
  }

  if (!session && reporting) {
    return (
      <Shell title="LineOps · заявка" statusText="Сообщить о неисправности" statusOk>
        <ReportForm onBack={() => setReporting(false)} />
      </Shell>
    );
  }

  if (!session) {
    return (
      <Shell title="LineOps · инженер" statusText="Вход в смену" statusOk>
        <form onSubmit={doLogin} className="px-4 py-5 flex flex-col gap-3">
          {notice && <div className="text-[12.5px]" style={{ color: 'var(--warn)' }}>{notice}</div>}
          <button type="button" className="ui-btn ui-btn-primary w-full justify-center" style={{ height: 44 }} onClick={() => setScanning(true)}>
            <QrIcon size={18} /> Войти по QR-коду
          </button>
          <label className="block">
            <span className="ui-label">Код смены</span>
            <input className="ui-input mt-1 num uppercase" maxLength={8} placeholder="Код из шапки" value={room} onChange={e => setRoom(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} />
          </label>
          {workers.length === 0 ? (
            (unreachable || room.length >= 4) && (
              <div className="text-[13px] leading-relaxed" style={{ color: 'var(--warn)' }}>
                {unreachable ? 'Нет связи с сервером LineOps. Проверьте интернет: приложение подключится само.' : 'Смена с таким кодом не найдена или уже закрыта.'}
              </div>
            )
          ) : (
            <>
              <label className="block">
                <span className="ui-label">Кто вы</span>
                <select className="ui-input mt-1" value={pickId} onChange={e => setPickId(e.target.value)}>
                  {workers.map(w => <option key={w.id} value={w.id}>{w.name} · {CATEGORY_WORD[w.categoryCode as CategoryCode] ?? w.categoryCode}</option>)}
                </select>
              </label>
              <label className="block">
                <span className="ui-label">PIN смены</span>
                <input className="ui-input mt-1" type="password" inputMode="numeric" autoComplete="one-time-code" value={pin} onChange={e => setPin(e.target.value)} />
              </label>
              {loginError && <div className="text-[12.5px]" role="alert" style={{ color: 'var(--danger, #e5484d)' }}>{loginError}</div>}
              <button type="submit" className="ui-btn ui-btn-primary" disabled={busy || !pin || !pickId}>{busy ? 'Вход…' : 'Войти'}</button>
            </>
          )}
          {scanning && <QrLogin onResult={onScanned} onClose={() => setScanning(false)} />}
          {/* Пилот, бортпроводник, наземная служба: заявка без входа в смену — текстом или голосом */}
          <div className="pt-3 mt-2 border-t" style={{ borderColor: 'var(--border)' }}>
            <button type="button" className="ui-btn w-full justify-center" onClick={() => setReporting(true)}>
              <Megaphone size={16} /> Сообщить о неисправности
            </button>
          </div>
        </form>
      </Shell>
    );
  }

  return (
    <Shell
      title={me ? `${me.name} · ${CATEGORY_WORD[me.categoryCode]}` : 'LineOps · инженер'}
      statusText={`${online ? 'прод жив' : `нет связи · данные на ${snapshot?.simClockSec != null ? new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '—'}`}${queued.length ? ` · ждут отправки: ${queued.length}` : ''}`}
      statusOk={online}
      clock={snapshot?.simClockSec}
      profile={view?.worker ? <EngineerProfile worker={view.worker} /> : undefined}
      onOpenChat={() => setIsChatOpen(true)}
      unreadCount={lineTime.unreadCount}
      onOpenMelHil={() => setIsMelHilOpen(true)}
      outdoorMode={outdoorMode}
      onToggleOutdoor={() => {
        setOutdoorMode(m => {
          const next = !m;
          try { localStorage.setItem('lineops.outdoor_mode', String(next)); } catch {}
          return next;
        });
      }}
    >
      {gpsOn && lastFixSecAgo >= 25 && (
        <div
          className="px-3 py-1.5 text-[12px] font-bold flex items-center justify-between border-b animate-pulse"
          style={{
            background: outdoorMode ? '#fee2e2' : 'rgba(239, 68, 68, 0.15)',
            color: outdoorMode ? '#b91c1c' : '#ef4444',
            borderColor: outdoorMode ? '#b91c1c' : '#ef4444'
          }}
        >
          <span>⚠️ GPS потерян (последний фикс {lastFixSecAgo} сек назад)</span>
          <span className="text-[10px] uppercase font-bold tracking-wider opacity-85">Инерциальный расчёт</span>
        </div>
      )}
      {raised && view?.current && (
        <AogRaisedBanner notification={view.current as CrewNotification} onAck={() => ack(aogNoticeKey(view.current as CrewNotification))} />
      )}
      {alarm && view?.current && snapshot && (
        <AogAlarm
          notification={view.current as CrewNotification}
          simClockSec={snapshot.simClockSec}
          position={view.worker ? { x: view.worker.x, y: view.worker.y } : undefined}
          soundEnabled={soundEnabled}
          onEnableSound={enableSound}
          onRespond={respond}
        />
      )}
      {emergencyAlarm && emergency && !(alarm && view?.current) && (
        <EmergencyAlarm
          emergency={emergency}
          route={view?.worker?.pathWaypoints}
          position={view?.worker ? { x: view.worker.x, y: view.worker.y } : undefined}
          scene={scene}
          onAck={emergencyAck}
        />
      )}
      {view?.worker ? (
        <EngineerFeed
          worker={view.worker}
          current={view.current as CrewNotification | undefined}
          history={view.history as CrewNotification[]}
          task={view.task}
          simClockSec={snapshot!.simClockSec}
          onRespond={respond}
          onWithdraw={withdraw}
          onSetPriority={setPriority}
          onFinding={finding}
          deferredDefects={snapshot?.deferredDefects}
          onFinishWork={finishWork}
          onArriveOnSite={arriveOnSite}
          scene={scene}
          closures={snapshot?.closures}
          emergency={emergency}
          onEmergencyAck={emergencyAck}
        />
      ) : (
        <div className="flex-1" />
      )}
      {notice && (
        <div className="px-4 py-2 text-[12px] flex items-center justify-between gap-3" style={{ color: 'var(--warn)' }}>
          <span>{notice}</span>
          <button className="underline" onClick={() => setNotice(null)}>ок</button>
        </div>
      )}
      <div className="px-4 py-2 border-t flex items-center justify-between gap-2" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-1.5 text-[11.5px] truncate">
          <span className="w-2 h-2 rounded-full inline-block flex-shrink-0" style={{ background: gpsOn ? 'var(--ok, #10b981)' : (simMoving ? 'var(--accent, #3b82f6)' : 'var(--text-3)') }} />
          <span style={{ color: 'var(--text-2)' }}>
            {gpsOn ? (gpsState || 'GPS: поиск позиции…') : (simMoving ? 'СИНТЕТИКА (В ПУТИ)' : 'ФЕЙК МЕТРИКИ')}
          </span>
        </div>
        <div className="flex items-center gap-2.5 flex-shrink-0">
          <button
            className="text-[12px] font-medium px-2 py-0.5 rounded border transition-colors"
            style={{
              borderColor: gpsOn ? 'var(--warn, #f59e0b)' : 'var(--border)',
              background: gpsOn ? 'rgba(245, 158, 11, 0.1)' : 'var(--surface-2)',
              color: gpsOn ? 'var(--warn, #f59e0b)' : 'var(--text-2)'
            }}
            onClick={toggleGps}
          >
            {gpsOn ? 'К моделированию' : 'Включить GPS'}
          </button>
          <button className="text-[12px] underline" style={{ color: 'var(--text-3)' }} onClick={logout}>Выход</button>
        </div>
      </div>
      {isChatOpen && (
        <EngineerChat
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
          currentWorkerId={chatUser.id}
          currentUser={chatUser}
          archive={lineTime.archive}
        />
      )}
      {isMelHilOpen && (
        <MelHilModal
          isOpen={isMelHilOpen}
          onClose={() => setIsMelHilOpen(false)}
          tasks={(snapshot?.tasks as unknown as OtoTask[]) || []}
          simClockSec={snapshot?.simClockSec || 0}
          shiftStartHour={snapshot?.shiftStartHour || DEFAULT_SHIFT_START_HOUR}
          chiefEngineerName="Кузнецов А. В. (Начальник смены ОТО / MCC)"
        />
      )}
    </Shell>
  );
};

// ─── Режим «одна вкладка с диспетчерской» ─────────────────────────────────────

const TabEngineer: React.FC = () => {
  const [snapshot, setSnapshot] = useState<BridgeSnapshot | null>(null);
  syncClock(snapshot);
  const [workerId, setWorkerId] = useState<string | null>(readInitialWorkerId);
  const [now, setNow] = useState(() => Date.now());
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [isMelHilOpen, setIsMelHilOpen] = useState(false);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const workerIdRef = useRef<string | null>(workerId);
  workerIdRef.current = workerId;

  const chatUser = useMemo(() => ({
    id: workerId || 'engineer',
    name: snapshot?.workers.find(w => w.id === workerId)?.name || workerId || 'Инженер ОТО',
    role: 'ENGINEER' as ChatRole
  }), [snapshot?.workers, workerId]);

  const currentRoom = snapshot?.room || readInitialRoom() || 'local';

  const onlineEngineerIds = useMemo(() => workerId ? [workerId] : EMPTY_IDS, [workerId]);

  const lineTime = useLineTime({
    room: currentRoom,
    currentUser: chatUser,
    shiftWorkers: (snapshot?.workers as unknown as Worker[]) || EMPTY_WORKERS,
    shiftTasks: (snapshot?.tasks as unknown as OtoTask[]) || EMPTY_TASKS,
    onlineEngineers: onlineEngineerIds,
    simClockSec: snapshot?.simClockSec
  });

  useEffect(() => {
    const ch = openBridgeChannel();
    channelRef.current = ch;
    if (!ch) return;
    ch.onmessage = ev => {
      const msg = parseBridgeMessage(ev.data);
      if (msg?.t === 'snapshot') setSnapshot(msg);
      if ((ev.data as Record<string, unknown>)?.t === 'easter_egg') playEasterEggSound();
    };
    ch.postMessage({ t: 'ping' });
    if (workerIdRef.current) ch.postMessage({ t: 'hello', workerId: workerIdRef.current });
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    const bye = () => { if (workerIdRef.current) ch.postMessage({ t: 'bye', workerId: workerIdRef.current }); };
    window.addEventListener('pagehide', bye);
    return () => { window.clearInterval(tick); window.removeEventListener('pagehide', bye); bye(); ch.close(); };
  }, []);

  // Выбор сотрудника: по умолчанию первый из снимка
  useEffect(() => {
    if (!snapshot) return;
    if (!workerId || !snapshot.workers.some(w => w.id === workerId)) {
      const first = snapshot.workers[0]?.id || null;
      if (first) selectWorker(first);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot?.workers.length]);

  const selectWorker = (id: string) => {
    const ch = channelRef.current;
    if (workerIdRef.current && workerIdRef.current !== id) ch?.postMessage({ t: 'bye', workerId: workerIdRef.current });
    setWorkerId(id);
    workerIdRef.current = id;
    try { localStorage.setItem(STORAGE_KEY, id); } catch { /* без хранилища */ }
    ch?.postMessage({ t: 'hello', workerId: id });
  };

  const scene = useEngineerScene(snapshot?.airfield, null);
  const view = useMemo(
    () => snapshot ? selectEngineerView(workerId, snapshot.workers, snapshot.notifications, snapshot.tasks) : null,
    [snapshot, workerId]
  );
  const online = isSnapshotFresh(snapshot, now);
  const respond = (notificationId: string, accept: boolean) => channelRef.current?.postMessage({ t: 'respond', notificationId, accept });
  const withdraw = (notificationId: string, reason: string) => channelRef.current?.postMessage({ t: 'withdraw', notificationId, reason });
  const setPriority = (taskId: string, priority: TaskPriority) => { if (workerId) channelRef.current?.postMessage({ t: 'priority', workerId, taskId, priority }); };
  const finding = (taskId: string, f: MccFinding, note?: string, mel?: { melCategory?: MelCategory; dueDays?: number }) => {
    if (workerId) channelRef.current?.postMessage({
      t: 'finding',
      workerId,
      taskId,
      finding: f,
      ...(note ? { note } : {}),
      ...(mel?.melCategory ? { melCategory: mel.melCategory } : {}),
      ...(mel?.dueDays != null ? { dueDays: mel.dueDays } : {})
    });
  };
  const finishWork = (taskId: string) => channelRef.current?.postMessage({ t: 'finish', taskId });
  const arriveOnSite = (taskId: string) => channelRef.current?.postMessage({ t: 'arrived', taskId });
  const alarm = isAogAlarm(view?.current as CrewNotification | undefined);
  const { acks, ack } = useAogNoticeAcks();
  const raised = isAogRaisedNotice(view?.current as CrewNotification | undefined, acks);
  const emergency = snapshot?.emergencies?.find(e => e.workerId === workerId);
  const emergencyAck = (sheltered: boolean) => { if (workerId) channelRef.current?.postMessage({ t: 'emergency', workerId, sheltered }); };
  const emergencyAlarm = !!emergency?.affected && emergency.state !== 'SHELTERED' && !emergency.acked;
  const { soundEnabled, enableSound } = useAogAlarmSound(alarm || raised || emergencyAlarm);

  // Если инженер находится в мессенджере (LineTime) и поступает новый вызов / тревога / ЧС —
  // автоматически закрываем чат и перебрасываем в окно ТО
  const currentCallId = view?.current?.id;
  const prevCallIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (view?.current && currentCallId && currentCallId !== prevCallIdRef.current) {
      setIsChatOpen(false);
    }
    prevCallIdRef.current = currentCallId;
  }, [currentCallId, view?.current]);

  useEffect(() => {
    if (alarm || emergencyAlarm) {
      setIsChatOpen(false);
    }
  }, [alarm, emergencyAlarm]);

  return (
    <Shell
      title="LineOps · инженер"
      statusText={online ? 'прод жив' : 'прод упал :('}
      statusOk={online}
      clock={snapshot?.simClockSec}
      profile={view?.worker ? <EngineerProfile worker={view.worker} /> : undefined}
      onOpenChat={() => setIsChatOpen(true)}
      unreadCount={lineTime.unreadCount}
      onOpenMelHil={() => setIsMelHilOpen(true)}
    >
      {snapshot && (
        <div className="px-4 pt-2 pb-3 border-b" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
          <label className="block">
            <span className="ui-label">Кто вы</span>
            <select className="ui-input mt-1" value={view?.worker?.id || ''} onChange={e => selectWorker(e.target.value)}>
              {snapshot.workers.map(w => <option key={w.id} value={w.id}>{w.name} · {CATEGORY_WORD[w.categoryCode]}</option>)}
            </select>
          </label>
        </div>
      )}

      {raised && view?.current && (
        <AogRaisedBanner notification={view.current as CrewNotification} onAck={() => ack(aogNoticeKey(view.current as CrewNotification))} />
      )}
      {alarm && view?.current && snapshot && (
        <AogAlarm
          notification={view.current as CrewNotification}
          simClockSec={snapshot.simClockSec}
          position={view.worker ? { x: view.worker.x, y: view.worker.y } : undefined}
          soundEnabled={soundEnabled}
          onEnableSound={enableSound}
          onRespond={respond}
        />
      )}
      {emergencyAlarm && emergency && !(alarm && view?.current) && (
        <EmergencyAlarm
          emergency={emergency}
          route={view?.worker?.pathWaypoints}
          position={view?.worker ? { x: view.worker.x, y: view.worker.y } : undefined}
          scene={scene}
          onAck={emergencyAck}
        />
      )}
      {view?.worker ? (
        <EngineerFeed
          worker={view.worker}
          current={view.current as CrewNotification | undefined}
          history={view.history as CrewNotification[]}
          task={view.task}
          simClockSec={snapshot!.simClockSec}
          onRespond={respond}
          onWithdraw={withdraw}
          onSetPriority={setPriority}
          onFinding={finding}
          deferredDefects={snapshot?.deferredDefects}
          onFinishWork={finishWork}
          onArriveOnSite={arriveOnSite}
          scene={scene}
          closures={snapshot?.closures}
          emergency={emergency}
          onEmergencyAck={emergencyAck}
        />
      ) : (
        <div className="flex-1" />
      )}

      {snapshot && !online && (
        <div className="px-4 py-2 text-[12px]" style={{ background: 'var(--warn-soft, var(--surface))', color: 'var(--warn)' }}>
          Связь потеряна. Последнее состояние — на {formatSimClock(snapshot.simClockSec)}.
        </div>
      )}
      {isChatOpen && (
        <EngineerChat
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
          currentWorkerId={chatUser.id}
          currentUser={chatUser}
          archive={lineTime.archive}
        />
      )}
      {isMelHilOpen && (
        <MelHilModal
          isOpen={isMelHilOpen}
          onClose={() => setIsMelHilOpen(false)}
          tasks={(snapshot?.tasks as unknown as OtoTask[]) || []}
          simClockSec={snapshot?.simClockSec || 0}
          shiftStartHour={snapshot?.shiftStartHour || DEFAULT_SHIFT_START_HOUR}
          chiefEngineerName="Кузнецов А. В. (Начальник смены ОТО / MCC)"
        />
      )}
    </Shell>
  );
};

// ─── Выбор режима ─────────────────────────────────────────────────────────────

// Пока снимок смены не пришёл — стандартный час старта; дальше — из снимка (syncClock)
setClockOrigin(DEFAULT_SHIFT_START_HOUR);
/** Часы телефона по часу старта смены из снимка: те же, что в диспетчерской */
const syncClock = (snap: { shiftStartHour?: number } | null | undefined) => setClockOrigin(snap?.shiftStartHour ?? DEFAULT_SHIFT_START_HOUR);

export const EngineerApp: React.FC = () => {
  // В Android-приложении соседней вкладки с диспетчерской не бывает: только сервер
  const [mode, setMode] = useState<'probing' | 'server' | 'tab'>(() => {
    if (isNativeApp()) return 'server';
    const params = new URLSearchParams((window.location.hash || '').split('?')[1] || '');
    if (params.get('mode') === 'tab') return 'tab';
    return 'probing';
  });

  useEffect(() => {
    if (mode !== 'probing') return;
    let alive = true;
    probeServer().then(h => { if (alive) setMode(h ? 'server' : 'tab'); });
    return () => { alive = false; };
  }, [mode]);

  if (mode === 'probing') {
    return (
      <Shell title="LineOps · инженер" statusText="проверка связи…" statusOk={false}>
        <div className="flex-1" />
      </Shell>
    );
  }
  if (mode === 'tab') return <TabEngineer />;
  const saved = loadSession('engineer');
  return <ServerEngineer initial={saved && saved.role === 'ENGINEER' ? saved : null} />;
};

export default EngineerApp;
