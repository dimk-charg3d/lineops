/**
 * ============================================================================
 * ЛЕНТА ВЫЗОВОВ ИНЖЕНЕРА (ENGINEER FEED)
 * ----------------------------------------------------------------------------
 * Общая часть экрана сотрудника: сообщение бота с маршрутом, кнопки «Принял» /
 * «Не могу», история. Используется и в окне «Телефон инженера» диспетчерской,
 * и в отдельном приложении инженера (PWA, `#/engineer`).
 * ============================================================================
 */

import React from 'react';
import { Closure, CrewNotification, OtoTask, TaskPriority, Worker } from '../types';
import { buildMessageText } from '../services/crewNotifications';
import type { MapScene } from '../services/mapScene';
import { RouteNavigator } from './RouteNavigator';
import { EmergencyPhoneAlert } from './EmergencyPhoneAlert';
import type { EngineerMcc } from '../services/engineerBridge';
import type { MccFinding } from '../types';
import type { EngineerEmergency } from '../services/engineerBridge';
import { pathMeters, metersBetween } from '../services/emergency';
import { playNotificationChime } from '../services/alarmSound';
import { formatSimClock } from '../utils/time';
import { Check, Car, Footprints, MapPin, Clock, Route, Package, RefreshCw, Wrench, ChevronDown } from 'lucide-react';

/** Координаты складов ЗИП и баз ПТО для проверки физического присутствия инженера */
const STORE_COORDINATES = [
  // Шереметьево (SVO)
  { x: 38.53, y: 25.75, name: 'ПТО-1 / Склад ЗИП северного комплекса' },
  { x: 28.76, y: 68.37, name: 'ПТО-2 / Склад ЗИП южного комплекса' },
  { x: 21.53, y: 17.29, name: 'Ангарный комплекс СЗ' },
  { x: 65.87, y: 19.10, name: 'Ангар СВ' },
  { x: 10.98, y: 71.01, name: 'Ангар № 5' },
  // ВДНХ (полигон)
  { x: 55.93, y: 40.59, name: 'ПТО дежурной смены' },
  { x: 66.16, y: 59.00, name: 'Ангарный комплекс' },
  { x: 55.34, y: 44.81, name: 'Склад ЗИП №1' },
  { x: 59.21, y: 48.20, name: 'Склад ЗИП №2' }
];

export function checkNearStore(x: number, y: number, radiusM = 55): { near: boolean; name?: string } {
  for (const s of STORE_COORDINATES) {
    const d = Math.hypot((x - s.x) * 40, (y - s.y) * 28);
    if (d <= radiusM) return { near: true, name: s.name };
  }
  return { near: false };
}

/** Схема маршрута: путевые точки, вписанные в рамку с сохранением пропорций */
export const RoutePreview: React.FC<{ waypoints: { x: number; y: number }[]; position?: { x: number; y: number } }> = ({ waypoints, position }) => {
  const W = 256;
  const H = 96;
  const PAD = 14;
  if (waypoints.length < 2) return null;
  const xs = waypoints.map(p => p.x);
  const ys = waypoints.map(p => p.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const spanX = Math.max(0.001, Math.max(...xs) - minX);
  const spanY = Math.max(0.001, Math.max(...ys) - minY);
  // Карта перрона: 100 × 100 условных единиц соответствуют 4000 × 2800 м
  const scale = Math.min((W - PAD * 2) / (spanX * 40), (H - PAD * 2) / (spanY * 28));
  const offX = (W - spanX * 40 * scale) / 2;
  const offY = (H - spanY * 28 * scale) / 2;
  const toPx = (p: { x: number; y: number }) => ({ x: offX + (p.x - minX) * 40 * scale, y: offY + (p.y - minY) * 28 * scale });
  const pts = waypoints.map(toPx);
  const start = pts[0];
  const end = pts[pts.length - 1];
  const me = position ? toPx(position) : null;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full rounded-lg" style={{ background: 'var(--surface-3)' }} role="img" aria-label="Схема маршрута до стоянки">
      <polyline points={pts.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={start.x} cy={start.y} r="4" fill="var(--surface)" stroke="var(--text-3)" strokeWidth="2" />
      <circle cx={end.x} cy={end.y} r="5.5" fill="var(--accent)" />
      <circle cx={end.x} cy={end.y} r="2" fill="#fff" />
      {me && <circle cx={me.x} cy={me.y} r="4.5" fill="var(--ok)" stroke="var(--surface)" strokeWidth="2" />}
    </svg>
  );
};

const STATUS_TEXT: Record<CrewNotification['status'], { label: string; cls: string }> = {
  SENT: { label: 'ждет ответа', cls: 'ui-tag-warn' },
  ACCEPTED: { label: 'принят', cls: 'ui-tag-ok' },
  DECLINED: { label: 'отказ', cls: 'ui-tag-danger' },
  CANCELLED: { label: 'снят диспетчером', cls: '' }
};


/**
 * Свежий вызов, снятый диспетчером (отмена или снятие с вызова), о котором сотрудник
 * ещё не прочитал: баннер висит до «Понял» или 10 минут смены. Без него карточка
 * просто пропала бы с экрана.
 */
export function recentCancellation(history: CrewNotification[], dismissed: ReadonlySet<string>, simClockSec: number, windowSec = 600): CrewNotification | undefined {
  return history.find(n => n.status === 'CANCELLED' && n.respondedAtSimSec != null && simClockSec - n.respondedAtSimSec <= windowSec && !dismissed.has(n.id));
}

/** Текущий вызов сотрудника и недавняя история — без React, чтобы считать и в тестах */
export function selectEngineerView<W extends { id: string }, T extends { id: string; status: OtoTask['status']; crew: { workerId: string }[]; createdAtSimSec?: number }>(
  workerId: string | null,
  workers: W[] | undefined | null,
  notifications: CrewNotification[] | undefined | null,
  tasks: T[] | undefined | null
) {
  const ws = Array.isArray(workers) ? workers : [];
  const ns = Array.isArray(notifications) ? notifications : [];
  const ts = Array.isArray(tasks) ? tasks : [];
  const worker = ws.find(w => w.id === workerId) || ws[0];
  const mine = ns.filter(n => n.workerId === worker?.id);
  // Текущий вызов: неотвеченное уведомление или принятое по еще не закрытой задаче
  const current = mine.find(n => {
    if (n.status === 'SENT') return true;
    if (n.status !== 'ACCEPTED') return false;
    const t = ts.find(x => x.id === n.taskId);
    return !!t && t.status !== 'COMPLETED' && Array.isArray(t.crew) && t.crew.some(m => m.workerId === n.workerId);
  });
  const history = mine.filter(n => n !== current).slice(0, 6);
  const task = current ? ts.find(t => t.id === current.taskId) : undefined;
  return { worker, current, history, task };
}

/**
 * Остаток пути от текущей точки сотрудника: сервер присылает инженеру его
 * действующий маршрут, и после «Принял» схема показывает, сколько осталось,
 * а не план на момент вызова. null — данных о пути нет.
 */
export function remainingRoute(worker: Pick<Worker, 'x' | 'y' | 'pathWaypoints' | 'currentSegmentIndex'>): { x: number; y: number }[] | null {
  const wp = worker.pathWaypoints;
  if (!wp || wp.length < 2) return null;
  const rest = wp.slice((worker.currentSegmentIndex ?? 0) + 1);
  return rest.length > 0 ? [{ x: worker.x, y: worker.y }, ...rest] : null;
}

interface EngineerFeedProps {
  worker: Pick<Worker, 'status' | 'x' | 'y'> & Partial<Pick<Worker, 'pathWaypoints' | 'currentSegmentIndex' | 'vehicle' | 'baseId' | 'dutyStandId'>>;
  current?: CrewNotification;
  history: CrewNotification[];
  task?: Pick<OtoTask, 'createdAtSimSec'> & { id?: string; priority?: TaskPriority; basePriority?: TaskPriority; aogBy?: 'DISPATCHER' | 'ENGINEER' | 'MCC'; mcc?: EngineerMcc };
  simClockSec: number;
  onRespond: (notificationId: string, accept: boolean) => void;
  /** Отказ после подтверждения: место займёт ближайший подходящий, остальные продолжают путь */
  onWithdraw?: (notificationId: string, reason: string) => void;
  /** Объявить или снять AOG по этому вызову: инженер на месте видит, что с бортом, раньше диспетчера */
  onSetPriority?: (taskId: string, priority: TaskPriority) => void;
  /** Карта аэродрома под маршрутом навигатора; без неё — сетка */
  scene?: MapScene | null;
  /** Действующие перекрытия на перроне */
  closures?: Closure[];
  /** ЧС: сигнал, укрытие и отметки в перекличке */
  emergency?: EngineerEmergency;
  onEmergencyAck?: (sheltered: boolean) => void;
  /** Осмотр закончен: что нашёл (решение MCC). Без ответа за минуту дефект считается подтверждённым */
  onFinding?: (taskId: string, finding: MccFinding, note?: string) => void;
  /** Завершить работы по вызову */
  onFinishWork?: (taskId: string) => void;
  /** Прибыл к борту */
  onArriveOnSite?: (taskId: string) => void;
}

/** Последний вызов, закрытый без устранения: отложен по MEL или дефект не подтвердился — «вы свободны» */
export function recentClosure(history: CrewNotification[], dismissed: ReadonlySet<string>): CrewNotification | undefined {
  return history.find(n => n.status === 'ACCEPTED' && n.closure && !dismissed.has(n.id));
}

const WITHDRAW_REASONS = ['плохое самочувствие (стало плохо)', 'поломка машины', 'другое срочное поручение', 'другая причина'];

export const EngineerFeed: React.FC<EngineerFeedProps> = ({ worker, current, history, task, simClockSec, onRespond, onWithdraw, onSetPriority, scene, closures, emergency, onEmergencyAck, onFinding, onFinishWork, onArriveOnSite }) => {
  const [confirmWithdraw, setConfirmWithdraw] = React.useState(false);
  const [confirmPriority, setConfirmPriority] = React.useState(false);
  const [hasTools, setHasTools] = React.useState(true);
  const [storePromptDismissed, setStorePromptDismissed] = React.useState(false);
  const [showStoreToast, setShowStoreToast] = React.useState(false);
  const [showArriveToast, setShowArriveToast] = React.useState(false);
  const [partNoteExpanded, setPartNoteExpanded] = React.useState(false);
  const storeCheck = checkNearStore(worker.x, worker.y);

  // Сброс подтверждения склада при смене вызова
  React.useEffect(() => {
    setStorePromptDismissed(false);
  }, [current?.id]);

  const [dismissedCancels, setDismissedCancels] = React.useState<ReadonlySet<string>>(new Set());
  const cancelled = recentCancellation(history, dismissedCancels, simClockSec);
  const isReconfig = cancelled && !!(
    cancelled.closeReason?.includes('пересборк') ||
    cancelled.closeReason?.includes('перекомплект') ||
    cancelled.closeReason?.includes('замена исполнителя')
  );
  const lastChimeRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (cancelled && cancelled.id !== lastChimeRef.current) {
      lastChimeRef.current = cancelled.id;
      playNotificationChime();
    }
  }, [cancelled]);
  const closed = current ? undefined : recentClosure(history, dismissedCancels);
  const [findingNote, setFindingNote] = React.useState('');
  React.useEffect(() => { setFindingNote(''); }, [current?.id]);
  const mcc = current?.status === 'ACCEPTED' && worker.status === 'WORKING_ON_SITE' ? task?.mcc : undefined;
  // Что нашёл — после осмотра; закончил раньше — можно и во время осмотра
  const askFinding = !!onFinding && !!mcc && (mcc.phase === 'FINDING' || mcc.phase === 'INSPECTING');
  React.useEffect(() => { setConfirmWithdraw(false); }, [current?.id]);
  React.useEffect(() => { setConfirmPriority(false); }, [current?.id, current?.priority]);
  const isAog = current?.priority === 'AOG';
  const backTo: TaskPriority = task?.basePriority ?? 'URGENT';
  const isOnSite = worker.status === 'WORKING_ON_SITE';
  const targetStandPt = current?.waypoints && current.waypoints.length > 0
    ? current.waypoints[current.waypoints.length - 1]
    : null;
  const distToStandM = targetStandPt
    ? metersBetween({ x: worker.x, y: worker.y }, targetStandPt)
    : Infinity;
  const isNearStand = distToStandM <= 60 || isOnSite;
  // Отказаться / доложить о невозможности продолжить можно и в пути, и у борта
  const canWithdraw = !!onWithdraw && current?.status === 'ACCEPTED' && (worker.status === 'IN_TRANSIT' || worker.status === 'BOARDING_VEHICLE' || isOnSite);
  const isVehicle = current ? /авто|машин|автопарк/i.test(current.vehicleLabel) : false;
  const deadlineSec = task?.createdAtSimSec != null ? task.createdAtSimSec + 15 * 60 : null;
  const departSec = current?.status === 'ACCEPTED' ? current.respondedAtSimSec ?? null : null;
  const arriveSec = departSec != null && current ? departSec + current.etaMinutes * 60 : null;

  let stage: { text: string; color: string } | null = null;
  if (current?.status === 'ACCEPTED') {
    if (worker.status === 'WORKING_ON_SITE' && mcc) {
      stage = mcc.phase === 'INSPECTING' ? { text: 'Работы на борту', color: 'var(--ok)' }
        : mcc.phase === 'FINDING' ? { text: 'Осмотр закончен. Что нашли?', color: 'var(--warn)' }
        : mcc.phase === 'PENDING' ? { text: `Деталь нескоро: предложено отложить дефект по MEL${mcc.mel ? ` (кат. ${mcc.mel})` : ''}. Решает MCC — оставайтесь у борта.`, color: 'var(--warn)' }
        : mcc.decision === 'AOG' ? { text: 'AOG: борт на земле. Устраняем.', color: 'var(--danger)' }
        : mcc.waitingPart ? { text: 'Решение: устранить. Ждём деталь у борта.', color: 'var(--warn)' }
        : { text: 'Решение: устранить на месте. Работы на борту.', color: 'var(--ok)' };
    } else if (worker.status === 'WORKING_ON_SITE') stage = { text: 'Вы на месте. Работы на борту.', color: 'var(--ok)' };
    else if (worker.status === 'BOARDING_VEHICLE') stage = { text: 'Получение машины и инструмента', color: 'var(--accent-text)' };
    else if (arriveSec != null) {
      const left = Math.max(0, arriveSec - simClockSec);
      stage = { text: `В пути. Осталось ${Math.floor(left / 60)} мин ${String(Math.floor(left % 60)).padStart(2, '0')} с`, color: 'var(--accent-text)' };
    }
  }

  return (
        <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-3" style={{ background: 'var(--surface-2)' }}>
          {emergency && (
            <>
              <EmergencyPhoneAlert emergency={emergency} onAck={onEmergencyAck} />
              {emergency.affected && emergency.state !== 'SHELTERED' && worker.pathWaypoints && worker.pathWaypoints.length >= 2 && (() => {
                const left = remainingRoute(worker) ?? worker.pathWaypoints;
                const m = pathMeters(left);
                return (
                  <RouteNavigator
                    waypoints={worker.pathWaypoints}
                    position={{ x: worker.x, y: worker.y }}
                    destination={`Укрытие ${emergency.shelterLabel}`}
                    scene={scene}
                    closures={closures}
                    moving
                    distanceMeters={m}
                    etaMinutes={Math.max(1, Math.round(m / 75))}
                  />
                );
              })()}
            </>
          )}
          {cancelled && (
            isReconfig ? (
              <div className="rounded-xl p-3 space-y-1.5" role="status" style={{ background: 'var(--surface)', border: '1px solid var(--accent, #3b82f6)' }}>
                <div className="flex items-center gap-2 text-[13.5px] font-semibold" style={{ color: 'var(--accent, #3b82f6)' }}>
                  <RefreshCw className="w-4 h-4 animate-spin-slow" />
                  <span>Перекомплектация бригады</span>
                </div>
                <div className="text-[12.5px] leading-snug" style={{ color: 'var(--text-2)' }}>
                  {cancelled.closeReason ? `${cancelled.closeReason}. ` : ''}
                  {worker.status === 'RETURNING_TO_BASE' ? 'Возвращайтесь на базу дислокации.' : 'Ожидайте нового назначения.'}
                </div>
                <button className="ui-btn ui-btn-sm" onClick={() => setDismissedCancels(prev => new Set(prev).add(cancelled.id))}>Понял</button>
              </div>
            ) : (
              <div className="rounded-xl p-3 space-y-1.5" role="alert" style={{ background: 'var(--danger-soft)', border: '1px solid var(--danger)' }}>
                <div className="text-[13.5px] font-semibold" style={{ color: 'var(--danger)' }}>Вызов на стоянку {cancelled.standLabel} снят диспетчером</div>
                <div className="text-[12.5px] leading-snug" style={{ color: 'var(--text-2)' }}>
                  {cancelled.closeReason ? `Причина: ${cancelled.closeReason}. ` : ''}{worker.status === 'RETURNING_TO_BASE' ? 'Возвращайтесь на базу.' : 'Дальнейших действий не требуется.'}
                </div>
                <button className="ui-btn ui-btn-sm" onClick={() => setDismissedCancels(prev => new Set(prev).add(cancelled.id))}>Понял</button>
              </div>
            )
          )}
          {!current && worker.status === 'RETURNING_TO_BASE' && worker.pathWaypoints && worker.pathWaypoints.length >= 2 && (() => {
            const left = remainingRoute(worker) ?? worker.pathWaypoints;
            const m = pathMeters(left);
            const baseName = (worker as any).dutyStandId ? `Дежурная стоянка ${(worker as any).dutyStandId}` : ((worker as any).baseId ? `База ${(worker as any).baseId}` : 'База');
            return (
              <div className="rounded-xl overflow-hidden space-y-1.5 p-2.5" style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
                <div className="text-[12.5px] font-semibold px-1" style={{ color: 'var(--text-2)' }}>
                  Маршрут возвращения: {baseName}
                </div>
                <RouteNavigator
                  waypoints={worker.pathWaypoints}
                  position={{ x: worker.x, y: worker.y }}
                  destination={baseName}
                  scene={scene}
                  closures={closures}
                  moving
                  distanceMeters={m}
                  etaMinutes={Math.max(1, Math.round(m / (worker.vehicle === 'APRON_VEHICLE' ? 300 : 75)))}
                />
              </div>
            );
          })()}
          {closed && (
            <div className="rounded-xl p-3 space-y-1.5" role="status" style={{ background: 'var(--ok-soft)', border: '1px solid var(--ok)' }}>
              <div className="text-[13.5px] font-semibold" style={{ color: 'var(--ok)' }}>
                {closed.closure === 'DEFERRED' ? `Стоянка ${closed.standLabel}: дефект отложен по MEL` : `Стоянка ${closed.standLabel}: дефект не подтвердился`}
              </div>
              <div className="text-[12.5px] leading-snug" style={{ color: 'var(--text-2)' }}>
                {closed.closure === 'DEFERRED' ? 'Решение MCC: ВС допущено с отложенным дефектом. Вы свободны.' : 'ВС допущено. Вы свободны.'}
              </div>
              <button className="ui-btn ui-btn-sm" onClick={() => setDismissedCancels(prev => new Set(prev).add(closed.id))}>Понял</button>
            </div>
          )}
          {current ? (
            <div className="rounded-2xl rounded-tl-md p-3 space-y-2.5" style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold" style={{ color: 'var(--accent-text)' }}>Вызов ОТО</span>
                <span className="num text-[11px]" style={{ color: 'var(--text-3)' }}>{formatSimClock(current.sentAtSimSec)}</span>
              </div>

              <div className="flex items-baseline gap-2">
                <span className="text-[13px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-3)' }}>Стоянка</span>
                <span className="num text-[26px] font-bold leading-none">{current.standLabel}</span>
                <span className="text-[12.5px]" style={{ color: 'var(--text-2)' }}>{current.aircraftType.split(' (')[0]}</span>
                {isAog && <span className="ui-tag ui-tag-danger ml-auto" title={task?.aogBy ? `AOG объявил ${task.aogBy === 'ENGINEER' ? 'инженер' : task.aogBy === 'MCC' ? 'MCC' : 'диспетчер'}` : undefined}>AOG</span>}
              </div>
              <div className="text-[13.5px] font-medium">{current.defectLabel}</div>

              {(() => {
                const inTransit = current.status === 'ACCEPTED' && !isOnSite && (worker.status === 'IN_TRANSIT' || worker.status === 'BOARDING_VEHICLE');
                const rest = remainingRoute(worker);
                // Живой остаток дистанции и времени в пути
                const liveDistance = isOnSite ? 0 : (inTransit && rest && rest.length >= 2 ? pathMeters(rest) : current.distanceMeters);
                const liveEta = isOnSite ? 0 : (inTransit && rest && rest.length >= 2
                  ? Math.max(1, Math.round(liveDistance / (worker.vehicle === 'APRON_VEHICLE' ? 300 : 75)))
                  : current.etaMinutes);

                // Этапы: если требуется зайти за деталью / оснасткой — фиолетовый, обычный вызов и AOG — синий
                const isViaParts = !!(current.partNote && /склад|зип|детал/i.test(current.partNote)) || (task as any)?.partPlan?.mode === 'VIA_STORE';
                const activeColor = isViaParts && !hasTools ? '#a855f7' : '#3b82f6';

                // Действующий путь: на стоянке фиксируем маршрут на точке стоянки, чтобы не сбрасывался на базу
                const navPath = isOnSite
                  ? (targetStandPt ? [{ x: targetStandPt.x - 0.001, y: targetStandPt.y - 0.001 }, targetStandPt] : [{ x: worker.x, y: worker.y }, { x: worker.x, y: worker.y }])
                  : (inTransit && rest && rest.length >= 2
                    ? rest
                    : (worker.pathWaypoints && worker.pathWaypoints.length >= 2 ? worker.pathWaypoints : current.waypoints));

                return (
                  <>
                    <RouteNavigator
                      waypoints={navPath}
                      position={{ x: worker.x, y: worker.y }}
                      destination={current.standLabel}
                      scene={scene}
                      moving={inTransit}
                      distanceMeters={liveDistance}
                      etaMinutes={liveEta}
                      closures={closures}
                      viaParts={isViaParts && !hasTools && !isOnSite}
                      pathColor={activeColor}
                    />

                    <div className="grid grid-cols-3 gap-1.5 text-center">
                      <div className="rounded-lg py-1.5" style={{ background: 'var(--surface-2)' }}>
                        <Clock className="w-3.5 h-3.5 mx-auto" style={{ color: 'var(--text-3)' }} />
                        <div className="num text-[13px] font-semibold mt-0.5">{liveEta} мин</div>
                      </div>
                      <div className="rounded-lg py-1.5" style={{ background: 'var(--surface-2)' }}>
                        <Route className="w-3.5 h-3.5 mx-auto" style={{ color: 'var(--text-3)' }} />
                        <div className="num text-[13px] font-semibold mt-0.5">{Math.round(liveDistance)} м</div>
                      </div>
                      <div className="rounded-lg py-1.5" style={{ background: 'var(--surface-2)' }}>
                        {isVehicle ? <Car className="w-3.5 h-3.5 mx-auto" style={{ color: 'var(--text-3)' }} /> : <Footprints className="w-3.5 h-3.5 mx-auto" style={{ color: 'var(--text-3)' }} />}
                        <div className="text-[12px] font-semibold mt-0.5">{isVehicle ? 'на машине' : 'пешком'}</div>
                      </div>
                    </div>
                  </>
                );
              })()}

              <div className="text-[12px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
                <div className="flex items-start gap-1.5"><MapPin className="w-3.5 h-3.5 mt-0.5 shrink-0" style={{ color: 'var(--text-3)' }} /><span>{current.vehicleLabel}. Старт: {current.startLocationText}</span></div>
                {current.partNote && (
                  <div className="rounded-lg p-2 text-[12px] mt-1.5" style={{ background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
                    <button
                      type="button"
                      className="w-full flex items-center justify-between gap-1.5 text-left font-medium"
                      onClick={() => setPartNoteExpanded(v => !v)}
                      style={{ color: 'var(--text)' }}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Package className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent-text)' }} />
                        <span className="truncate">
                          {partNoteExpanded
                            ? 'Требуемые детали и оснастка'
                            : `Деталь: ${current.partNote.length > 28 ? current.partNote.slice(0, 28) + '…' : current.partNote}`}
                        </span>
                      </div>
                      <ChevronDown className={`w-3.5 h-3.5 shrink-0 transition-transform ${partNoteExpanded ? 'rotate-180' : ''}`} style={{ color: 'var(--text-3)' }} />
                    </button>
                    {partNoteExpanded && (
                      <div className="mt-1.5 pt-1.5 border-t text-[11.5px] leading-relaxed animate-fade-in select-text" style={{ borderColor: 'var(--border)', color: 'var(--text-2)' }}>
                        {current.partNote}
                      </div>
                    )}
                  </div>
                )}
                {deadlineSec != null && (
                  <div className="mt-1">Прибыть по регламенту до <span className="num font-semibold" style={{ color: 'var(--text)' }}>{formatSimClock(deadlineSec)}</span></div>
                )}
                {departSec != null && arriveSec != null && (
                  <div className="mt-1">Убытие <span className="num">{formatSimClock(departSec)}</span> → прибытие <span className="num">{formatSimClock(arriveSec)}</span></div>
                )}
              </div>

              {current.status === 'SENT' ? (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button className="ui-btn ui-btn-danger" onClick={() => onRespond(current.id, false)}>Не могу</button>
                  <button className="ui-btn ui-btn-primary" onClick={() => onRespond(current.id, true)}><Check className="w-4 h-4" /> Принял</button>
                </div>
              ) : stage && (
                <div className="rounded-lg px-2.5 py-2 text-[12.5px] font-medium" style={{ background: 'var(--accent-soft)', color: stage.color }}>
                  {stage.text}
                </div>
              )}

              {/* Всплывающее окно при физическом приближении к складу ЗИП / ПТО */}
              {storeCheck.near && !hasTools && !storePromptDismissed && current.status === 'ACCEPTED' && (
                <div className="rounded-xl p-3 space-y-2 border shadow-lg animate-fade-in" style={{ background: 'var(--surface)', borderColor: '#a855f7' }}>
                  <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0" style={{ background: 'rgba(168, 85, 247, 0.15)', color: '#a855f7' }}>
                      <Wrench className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-white">Вы у склада ЗИП / ПТО</div>
                      <div className="text-[11.5px]" style={{ color: 'var(--text-2)' }}>{storeCheck.name ? `${storeCheck.name}. ` : ''}Инструмент получен?</div>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm"
                      onClick={() => setStorePromptDismissed(true)}
                    >
                      Нет / позже
                    </button>
                    <button
                      type="button"
                      className="ui-btn ui-btn-sm ui-btn-primary gap-1"
                      style={{ background: '#a855f7', borderColor: '#a855f7' }}
                      onClick={() => {
                        setHasTools(true);
                        setStorePromptDismissed(true);
                      }}
                    >
                      <Check className="w-3.5 h-3.5" /> Получен
                    </button>
                  </div>
                </div>
              )}

              {/* Статус инструментария (заблокирован вне склада) */}
              {current.status === 'ACCEPTED' && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px]" style={{ background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
                    <div className="flex items-center gap-1.5 font-medium min-w-0">
                      <Wrench className="w-3.5 h-3.5 shrink-0" style={{ color: hasTools ? 'var(--ok)' : 'var(--warn)' }} />
                      <span className="truncate">Инструмент: {hasTools ? 'В наличии / получен' : (storeCheck.near ? 'Выдача у склада ЗИП' : 'Требуется со склада (выдача у ЗИП)')}</span>
                    </div>
                    <button
                      type="button"
                      className={`ui-btn ui-btn-sm shrink-0 ${hasTools ? 'ui-btn-primary' : ''}`}
                      onClick={() => {
                        if (storeCheck.near || hasTools) {
                          setHasTools(prev => !prev);
                        } else {
                          setShowStoreToast(true);
                          setTimeout(() => setShowStoreToast(false), 3500);
                        }
                      }}
                    >
                      {hasTools ? 'В наличии ✓' : 'Получить'}
                    </button>
                  </div>
                  {showStoreToast && (
                    <div className="rounded-md px-2.5 py-1 text-[11px] font-medium text-center animate-fade-in" style={{ background: 'var(--warn-soft)', color: 'var(--warn)', border: '1px solid var(--warn)' }}>
                      Инструмент выдается только при приближении к складу ЗИП или ПТО
                    </div>
                  )}
                </div>
              )}

              {/* Кнопка «Прибыл к борту» — пока инженер в пути */}
              {onArriveOnSite && current.status === 'ACCEPTED' && !isOnSite && (
                <div className="space-y-1 pt-1">
                  <button
                    type="button"
                    className={`ui-btn w-full py-2.5 font-semibold text-[13px] shadow-sm flex items-center justify-center gap-2 ${
                      isNearStand ? 'ui-btn-primary' : 'opacity-70'
                    }`}
                    onClick={() => {
                      if (isNearStand) {
                        onArriveOnSite(current.taskId);
                      } else {
                        setShowArriveToast(true);
                        setTimeout(() => setShowArriveToast(false), 3500);
                      }
                    }}
                  >
                    <MapPin className="w-4 h-4" />
                    {isNearStand ? 'Прибыл к борту' : `Прибыл (ещё ${Math.round(distToStandM)} м)`}
                  </button>
                  {showArriveToast && (
                    <div className="rounded-md px-2.5 py-1 text-[11px] font-medium text-center animate-fade-in" style={{ background: 'var(--warn-soft)', color: 'var(--warn)', border: '1px solid var(--warn)' }}>
                      Вы ещё далеко от стоянки {current.standLabel}. Доступно при приближении ближе 60 м (осталось {Math.round(distToStandM)} м).
                    </div>
                  )}
                </div>
              )}

              {/* Ручное подтверждение завершения работ инженером — ТОЛЬКО когда он уже прибыл (isOnSite) */}
              {onFinishWork && task?.id && current.status === 'ACCEPTED' && isOnSite && (
                <button
                  type="button"
                  className="ui-btn ui-btn-primary w-full py-2.5 font-semibold text-[13px] shadow-sm flex items-center justify-center gap-2"
                  onClick={() => onFinishWork(task.id!)}
                >
                  <Check className="w-4 h-4" />
                  Работы выполнены
                </button>
              )}

              {/* Осмотр дефекта / findings — ТОЛЬКО когда он прибыл на место (isOnSite) */}
              {isOnSite && askFinding && task?.id && (
                <div className="rounded-xl p-2.5 space-y-2" style={{ background: mcc!.phase === 'FINDING' ? 'var(--warn-soft)' : 'var(--surface-2)', border: `1px solid ${mcc!.phase === 'FINDING' ? 'var(--warn)' : 'var(--border)'}` }}>
                  <div className="text-[13px] font-semibold">{mcc!.phase === 'FINDING' ? 'Осмотр закончен — что нашли?' : 'Закончили осмотр раньше?'}</div>
                  <input className="ui-input" maxLength={200} value={findingNote} onChange={e => setFindingNote(e.target.value)} placeholder="Коротко, что видно (необязательно)" />
                  <div className="grid gap-1.5">
                    <button className="ui-btn ui-btn-primary" onClick={() => onFinding!(task.id!, 'CONFIRMED', findingNote.trim() || undefined)}>Дефект подтверждён</button>
                    <button className="ui-btn ui-btn-danger" onClick={() => onFinding!(task.id!, 'AOG', findingNote.trim() || undefined)}>Вылет невозможен — AOG</button>
                    <button className="ui-btn" onClick={() => onFinding!(task.id!, 'NOT_CONFIRMED', findingNote.trim() || undefined)}>Дефект не подтвердился</button>
                  </div>
                </div>
              )}

              {/* AOG объявляет только принявший вызов: непринятый ещё может уйти другому */}
              {onSetPriority && current.status === 'ACCEPTED' && !askFinding && (
                confirmPriority ? (
                  <div className="rounded-lg p-2.5 space-y-2" style={{ background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
                    <div className="text-[12px] leading-snug" style={{ color: 'var(--text-2)' }}>
                      {isAog
                        ? `Снять AOG? Вызов вернётся к приоритету «${backTo === 'ROUTINE' ? 'плановый' : 'срочный'}», тревога пропадёт.`
                        : 'Борт не может вылететь? Диспетчер сразу получит тревогу AOG (функция только для демонстрации сценариев: в реальной эксплуатации смена статуса AOG строго регламентирована).'}
                    </div>
                    <div className="flex gap-1.5">
                      <button
                        className={`ui-btn ui-btn-sm ${isAog ? '' : 'ui-btn-danger'}`}
                        title="Функция только для демо: в реальной эксплуатации произвольная смена AOG не допускается"
                        onClick={() => { onSetPriority(current.taskId, isAog ? backTo : 'AOG'); setConfirmPriority(false); }}
                      >
                        {isAog ? 'Снять AOG' : 'Объявить AOG (демо)'}
                      </button>
                      <button className="ui-btn ui-btn-sm" onClick={() => setConfirmPriority(false)}>{isAog ? 'Оставить' : 'Отмена'}</button>
                    </div>
                  </div>
                ) : (
                  <button className={`ui-btn ui-btn-sm w-full ${isAog ? '' : 'ui-btn-danger'}`} onClick={() => setConfirmPriority(true)}>
                    {isAog ? 'Снять AOG' : 'Объявить AOG'}
                  </button>
                )
              )}

              {canWithdraw && (
                confirmWithdraw ? (
                  <div className="rounded-lg p-2.5 space-y-2" style={{ background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
                    <div className="text-[12px] leading-snug" style={{ color: 'var(--text-2)' }}>
                      Почему не можете продолжить? Доклад поступит диспетчеру для подтверждения замены или прекращения вызова.
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {WITHDRAW_REASONS.map(r => (
                        <button key={r} className="ui-btn ui-btn-sm ui-btn-danger" onClick={() => { onWithdraw!(current!.id, r); setConfirmWithdraw(false); }}>{r}</button>
                      ))}
                      <button className="ui-btn ui-btn-sm" onClick={() => setConfirmWithdraw(false)}>продолжаю</button>
                    </div>
                  </div>
                ) : (
                  <button className="ui-btn ui-btn-sm w-full" onClick={() => setConfirmWithdraw(true)}>Не могу продолжить — доложить диспетчеру</button>
                )
              )}

              <details className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                <summary className="cursor-pointer">Текст сообщения для мессенджера</summary>
                <p className="mt-1 leading-relaxed select-text">{buildMessageText(current)}</p>
              </details>
            </div>
          ) : (
            <div className="text-center px-4 py-8 text-[13px] leading-relaxed" style={{ color: 'var(--text-3)' }}>
              Новых вызовов нет.<br />
              Когда система назначит этого сотрудника, сюда придет сообщение с маршрутом.
            </div>
          )}

          {history.length > 0 && (
            <div className="space-y-1.5">
              <div className="ui-label px-1">Ранее</div>
              {history.map(n => (
                <div key={n.id} className="flex items-center gap-2 rounded-xl px-2.5 py-2 text-[12px]" style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
                  <span className="num font-semibold">{n.standLabel}</span>
                  <span className="truncate flex-1" style={{ color: 'var(--text-3)' }} title={n.closeReason}>{n.defectLabel}{n.status === 'CANCELLED' && n.closeReason ? ` · ${n.closeReason}` : ''}</span>
                  <span className={`ui-tag ${STATUS_TEXT[n.status].cls}`}>
                    {n.status === 'DECLINED' && n.closeReason?.startsWith('нет ответа') ? 'нет ответа' : STATUS_TEXT[n.status].label}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
  );
};
