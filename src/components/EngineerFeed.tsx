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
import { Closure, CrewNotification, DeferredDefect, MelCategory, OtoTask, TaskPriority, Worker } from '../types';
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
import { ChevronDown } from 'lucide-react';
import { isPointInVdnkhZone } from '../constants/vdnkh';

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
  SENT: { label: 'ждет ответа', cls: 'text-[var(--warn)]' },
  ACCEPTED: { label: 'принят', cls: 'text-[var(--ok)]' },
  DECLINED: { label: 'отказ', cls: 'text-[var(--danger)]' },
  CANCELLED: { label: 'снят', cls: 'text-[var(--text-3)]' }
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
  task?: Pick<OtoTask, 'createdAtSimSec'> & { id?: string; priority?: TaskPriority; basePriority?: TaskPriority; aogBy?: 'DISPATCHER' | 'ENGINEER' | 'MCC'; mcc?: EngineerMcc; transitProgressPct?: number };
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
  /** Действующие отложенные дефекты (ATLB) для проверки повторной отсрочки по MEL */
  deferredDefects?: DeferredDefect[];
  /** Осмотр закончен: что нашёл (решение MCC). Без ответа за минуту дефект считается подтверждённым */
  onFinding?: (taskId: string, finding: MccFinding, note?: string, mel?: { melCategory?: MelCategory; dueDays?: number }) => void;
  /** Завершить работы по вызову */
  onFinishWork?: (taskId: string, note?: string) => void;
  /** Прибыл к борту */
  onArriveOnSite?: (taskId: string) => void;
}

/** Последний вызов, закрытый без устранения: отложен по MEL или дефект не подтвердился — «вы свободны» */
export function recentClosure(history: CrewNotification[], dismissed: ReadonlySet<string>): CrewNotification | undefined {
  return history.find(n => n.status === 'ACCEPTED' && n.closure && !dismissed.has(n.id));
}

const WITHDRAW_REASONS = ['плохое самочувствие (стало плохо)', 'поломка машины', 'другое срочное поручение', 'другая причина'];

export const EngineerFeed: React.FC<EngineerFeedProps> = ({ worker, current, history, task, simClockSec, onRespond, onWithdraw, onSetPriority, scene, closures, emergency, onEmergencyAck, deferredDefects, onFinding, onFinishWork, onArriveOnSite }) => {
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
  const [melPick, setMelPick] = React.useState<MelCategory | ''>('');
  const [melDueDays, setMelDueDays] = React.useState(3);
  React.useEffect(() => { setFindingNote(''); setMelPick(''); setMelDueDays(3); }, [current?.id]);
  const priorAtlb = React.useMemo(() => {
    if (!deferredDefects || !task) return [];
    const tail = (task as Partial<OtoTask>).tailNumber;
    const ata = (task as Partial<OtoTask>).ata;
    if (!tail || !ata) return [];
    return deferredDefects.filter(d => d.tailNumber === tail && d.ata === ata);
  }, [deferredDefects, task]);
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
  const targetStandId = current?.standLabel || current?.taskId || '';
  const isInsideStandPoly = targetStandId ? isPointInVdnkhZone(targetStandId, { x: worker.x, y: worker.y }, 8.0) : false;
  // Попадание в полигон стоянки (с адаптивным буфером GPS 8 м) или радиус 10 м
  const isNearStand = isInsideStandPoly || distToStandM <= 10 || isOnSite;

  // Автофиксация прибытия к ВС через геозоны (Zero-Click Arrival):
  // Фиксация прибытия только при подтверждении минимум 2 точек подряд внутри геозоны
  const consecutiveInsideRef = React.useRef(0);
  React.useEffect(() => {
    if (!onArriveOnSite || !current?.taskId || current.status !== 'ACCEPTED' || isOnSite) {
      consecutiveInsideRef.current = 0;
      return;
    }
    if (isInsideStandPoly || distToStandM <= 10) {
      consecutiveInsideRef.current += 1;
      if (consecutiveInsideRef.current >= 2) {
        onArriveOnSite(current.taskId);
      }
    } else {
      consecutiveInsideRef.current = 0;
    }
  }, [distToStandM, isInsideStandPoly, onArriveOnSite, current?.taskId, current?.status, isOnSite]);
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
                <div className="text-[13.5px] font-semibold" style={{ color: 'var(--accent, #3b82f6)' }}>
                  Перекомплектация бригады
                </div>
                <div className="text-[12.5px] leading-snug" style={{ color: 'var(--text-2)' }}>
                  {cancelled.closeReason ? `${cancelled.closeReason}. ` : ''}
                  {worker.status === 'RETURNING_TO_BASE' ? 'Возвращайтесь на базу дислокации.' : 'Ожидайте нового назначения.'}
                </div>
                <button className="ui-btn ui-btn-sm" onClick={() => setDismissedCancels(prev => new Set(prev).add(cancelled.id))}>Понял</button>
              </div>
            ) : (
              <div className="rounded-xl p-3 space-y-1.5" role="alert" style={{ background: 'var(--danger-soft)', border: '1px solid var(--danger)' }}>
                <div className="text-[13.5px] font-semibold" style={{ color: 'var(--danger)' }}>Вызов на стоянку {cancelled.standLabel} снят</div>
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
          {!current && !cancelled && !closed && (
            <div className="rounded-xl p-4 text-[13px] text-center" style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text-3)' }}>
              Новых вызовов нет.<br />
              Когда система назначит этого сотрудника, сюда придет сообщение с маршрутом.
            </div>
          )}
          {current ? (
            <div className="space-y-3">
              <div className="space-y-0.5">
                <div className="flex items-baseline gap-2">
                  <span className="text-[26px] font-bold leading-none">Стоянка</span>
                  <span className="num text-[26px] font-bold leading-none">{current.standLabel}</span>
                  <span className="text-[13px] truncate" style={{ color: 'var(--text-2)' }}>{(current.aircraftType || 'ВС').split(' (')[0]}</span>
                  {isAog && <span className="ui-tag ui-tag-danger ml-auto shrink-0" title={task?.aogBy ? `AOG объявил ${task.aogBy === 'ENGINEER' ? 'инженер' : task.aogBy === 'MCC' ? 'MCC' : 'диспетчер'}` : undefined}>AOG</span>}
                </div>
                <div className="text-[13.5px] font-medium leading-tight">{current.defectLabel}</div>
              </div>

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

                // Действующий путь: стабильный маршрут из путевых точек, чтобы не перестраивать геометрию на каждом кадре
                const stablePlanned = (worker.pathWaypoints && worker.pathWaypoints.length >= 2)
                  ? worker.pathWaypoints
                  : (current.waypoints && current.waypoints.length >= 2 ? current.waypoints : []);
                const navPath = isOnSite
                  ? (targetStandPt ? [{ x: targetStandPt.x - 0.001, y: targetStandPt.y - 0.001 }, targetStandPt] : [{ x: worker.x, y: worker.y }, { x: worker.x, y: worker.y }])
                  : (stablePlanned.length >= 2 ? stablePlanned : current.waypoints);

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
                      isVehicle={isVehicle}
                      isOnSite={isOnSite}
                    />

                    {!isOnSite && (
                      <div className="space-y-1.5">
                        <div className="grid grid-cols-3 gap-1.5 text-center">
                          <div className="rounded-lg py-2" style={{ background: 'var(--surface-2)' }}>
                            <div className="num text-[15px] font-bold">{liveEta} мин</div>
                            <div className="text-[10.5px] uppercase tracking-wider" style={{ color: 'var(--text-3)' }}>время</div>
                          </div>
                          <div className="rounded-lg py-2" style={{ background: 'var(--surface-2)' }}>
                            <div className="num text-[15px] font-bold">{Math.round(liveDistance)} м</div>
                            <div className="text-[10.5px] uppercase tracking-wider" style={{ color: 'var(--text-3)' }}>дистанция</div>
                          </div>
                          <div className="rounded-lg py-2" style={{ background: 'var(--surface-2)' }}>
                            <div className="text-[13px] font-bold">{isVehicle ? 'на машине' : 'пешком'}</div>
                            <div className="text-[10.5px] uppercase tracking-wider" style={{ color: 'var(--text-3)' }}>способ</div>
                          </div>
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}

              {current.status === 'SENT' ? (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button className="ui-btn ui-btn-danger" onClick={() => onRespond(current.id, false)}>Не могу</button>
                  <button className="ui-btn ui-btn-primary" onClick={() => onRespond(current.id, true)}>Принял</button>
                </div>
              ) : stage && stage.text !== 'Осмотр закончен. Что нашли?' ? (
                <div className="rounded-lg px-2.5 py-2 text-[12.5px] font-medium" style={{ background: 'var(--accent-soft)', color: stage.color }}>
                  {stage.text}
                </div>
              ) : null}

              {/* Всплывающее окно при физическом приближении к складу ЗИП / ПТО */}
              {storeCheck.near && !hasTools && !storePromptDismissed && current.status === 'ACCEPTED' && (
                <div className="rounded-xl p-3 space-y-2 border shadow-lg animate-fade-in" style={{ background: 'var(--surface)', borderColor: '#a855f7' }}>
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-white">Вы у склада ЗИП / ПТО</div>
                    <div className="text-[11.5px]" style={{ color: 'var(--text-2)' }}>{storeCheck.name ? `${storeCheck.name}. ` : ''}Инструмент получен?</div>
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
                      className="ui-btn ui-btn-sm ui-btn-primary"
                      style={{ background: '#a855f7', borderColor: '#a855f7' }}
                      onClick={() => {
                        setHasTools(true);
                        setStorePromptDismissed(true);
                      }}
                    >
                      Получен
                    </button>
                  </div>
                </div>
              )}

              {/* Кнопка «Прибыл к борту / Начать осмотр» — появляется ТОЛЬКО при приближении к стоянке */}
              {onArriveOnSite && current.status === 'ACCEPTED' && !isOnSite && isNearStand && (
                <div className="pt-1">
                  <button
                    type="button"
                    className="ui-btn ui-btn-primary w-full py-2.5 font-semibold text-[13px] shadow-sm flex items-center justify-center animate-fade-in"
                    onClick={() => onArriveOnSite(current.taskId)}
                  >
                    Прибыл к борту · Начать осмотр
                  </button>
                </div>
              )}

              {/* Осмотр дефекта / findings — ТОЛЬКО когда прибыл на место (isOnSite) */}
              {isOnSite && askFinding && task?.id && (
                <div className="rounded-xl p-2.5 space-y-2" style={{ background: mcc!.phase === 'FINDING' ? 'var(--warn-soft)' : 'var(--surface-2)', border: `1px solid ${mcc!.phase === 'FINDING' ? 'var(--warn)' : 'var(--border)'}` }}>
                  <input
                    className="ui-input"
                    maxLength={200}
                    value={findingNote}
                    onChange={e => setFindingNote(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        onFinding!(task.id!, 'CONFIRMED', findingNote.trim() || undefined);
                      }
                    }}
                    placeholder="Коротко, что видно (необязательно)"
                  />
                  <div className="grid gap-1.5">
                    <button className="ui-btn ui-btn-primary" onClick={() => onFinding!(task.id!, 'CONFIRMED', findingNote.trim() || undefined)}>Дефект подтверждён</button>
                    <button className="ui-btn ui-btn-danger" onClick={() => onFinding!(task.id!, 'AOG', findingNote.trim() || undefined)}>Вылет невозможен — AOG</button>
                    <button className="ui-btn" onClick={() => onFinding!(task.id!, 'NOT_CONFIRMED', findingNote.trim() || undefined)}>Дефект не подтвердился</button>
                  </div>
                  {!isAog && task.priority !== 'AOG' && (
                    <div className="pt-1.5 border-t space-y-1.5" style={{ borderColor: 'var(--border)' }}>
                      {((task as Partial<OtoTask>).tailNumber && (task as Partial<OtoTask>).ata) && (
                        <div className="text-[11px]" style={{ color: priorAtlb.length > 0 ? 'var(--danger)' : 'var(--text-3)' }}>
                          {priorAtlb.length > 0
                            ? `ATLB: по ATA ${(task as Partial<OtoTask>).ata} уже отложено ${priorAtlb.length} (${priorAtlb.map(d => d.id).join(', ')}) — повторный MEL запрещён`
                            : `ATLB: повторных отсрочек по ATA ${(task as Partial<OtoTask>).ata} нет`}
                        </div>
                      )}
                      {priorAtlb.length === 0 && (
                        <div className="flex items-center gap-1.5">
                          <select
                            className="ui-input text-[12px] py-1"
                            value={melPick || ((task as Partial<OtoTask>).mel ?? '')}
                            onChange={e => setMelPick(e.target.value as MelCategory | '')}
                            aria-label="Категория MEL"
                          >
                            <option value="">MEL кат.</option>
                            <option value="A">MEL A</option>
                            <option value="B">MEL B (3 сут)</option>
                            <option value="C">MEL C (10 сут)</option>
                            <option value="D">MEL D (120 сут)</option>
                          </select>
                          {(melPick || (task as Partial<OtoTask>).mel) === 'A' && (
                            <input
                              type="number"
                              min={1}
                              max={365}
                              className="ui-input w-16 text-[12px] py-1 num"
                              value={melDueDays}
                              onChange={e => setMelDueDays(Math.max(1, Math.min(365, Number(e.target.value) || 1)))}
                              title="Срок по пункту MEL (сут)"
                            />
                          )}
                          <button
                            type="button"
                            className="ui-btn ui-btn-sm shrink-0"
                            disabled={!(melPick || (task as Partial<OtoTask>).mel)}
                            onClick={() => {
                              const cat = (melPick || (task as Partial<OtoTask>).mel) as MelCategory;
                              onFinding!(task.id!, 'CONFIRMED', findingNote.trim() || undefined, {
                                melCategory: cat,
                                ...(cat === 'A' ? { dueDays: melDueDays } : {})
                              });
                            }}
                          >
                            Отложить по MEL
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Детали и оснастка — ТОЛЬКО после осмотра */}
              {isOnSite && !askFinding && current.partNote && (
                <div className="rounded-lg p-2 text-[12px]" style={{ background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
                  <button
                    type="button"
                    className="w-full flex items-center justify-between gap-1.5 text-left font-medium"
                    onClick={() => setPartNoteExpanded(v => !v)}
                    style={{ color: 'var(--text)' }}
                  >
                    <div className="min-w-0">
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

              {/* Действия у борта: инструмент и завершение работ — ТОЛЬКО после завершения осмотра (!askFinding) */}
              {current.status === 'ACCEPTED' && isOnSite && !askFinding && (
                <div className="space-y-1.5 pt-1">
                  <input
                    className="ui-input text-[12.5px]"
                    maxLength={200}
                    value={findingNote}
                    onChange={e => setFindingNote(e.target.value)}
                    placeholder="Причина / выполненные работы (необязательно)"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      className={`ui-btn py-2.5 font-semibold text-[13px] shadow-sm flex items-center justify-center ${hasTools ? 'ui-btn-primary' : ''}`}
                      onClick={() => {
                        if (storeCheck.near || hasTools) {
                          setHasTools(prev => !prev);
                        } else {
                          setShowStoreToast(true);
                          setTimeout(() => setShowStoreToast(false), 3500);
                        }
                      }}
                    >
                      {hasTools ? 'Инструмент ✓' : 'Инструмент'}
                    </button>
                    {onFinishWork && task?.id && (
                      <button
                        type="button"
                        className="ui-btn ui-btn-primary py-2.5 font-semibold text-[13px] shadow-sm flex items-center justify-center"
                        onClick={() => onFinishWork(task.id!, findingNote.trim() || undefined)}
                      >
                        Работы выполнены
                      </button>
                    )}
                  </div>
                  {showStoreToast && (
                    <div className="rounded-md px-2.5 py-1 text-[11px] font-medium text-center animate-fade-in" style={{ background: 'var(--warn-soft)', color: 'var(--warn)', border: '1px solid var(--warn)' }}>
                      Инструмент выдается только при приближении к складу ЗИП или ПТО
                    </div>
                  )}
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
                  <div className="space-y-1.5 pt-1">
                    <div className="text-[12px] leading-snug" style={{ color: 'var(--text-2)' }}>
                      Почему не можете продолжить? Доклад поступит диспетчеру:
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {WITHDRAW_REASONS.map(r => (
                        <button key={r} className="ui-btn ui-btn-sm ui-btn-danger" onClick={() => { onWithdraw!(current!.id, r); setConfirmWithdraw(false); }}>{r}</button>
                      ))}
                      <button className="ui-btn ui-btn-sm" onClick={() => setConfirmWithdraw(false)}>продолжаю</button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="text-[12px] text-[var(--text-3)] hover:text-[var(--danger)] py-1.5 w-full text-center transition-colors cursor-pointer"
                    onClick={() => setConfirmWithdraw(true)}
                  >
                    Не могу продолжить — доложить диспетчеру
                  </button>
                )
              )}
            </div>
          ) : null}

          {history.length > 0 && (
            <div className="space-y-1.5 pt-2 border-t" style={{ borderColor: 'var(--border)' }}>
              <div className="ui-label px-1">Ранее</div>
              {history.map(n => (
                <div key={n.id} className="flex items-center gap-2 rounded-xl px-2.5 py-2 text-[12px]" style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
                  <span className="num font-semibold">{n.standLabel}</span>
                  <span className="truncate flex-1" style={{ color: 'var(--text-3)' }} title={n.closeReason}>{n.defectLabel}{n.status === 'CANCELLED' && n.closeReason ? ` · ${n.closeReason}` : ''}</span>
                  <span className={`text-[11.5px] font-medium shrink-0 ${STATUS_TEXT[n.status].cls}`}>
                    {n.status === 'DECLINED' && n.closeReason?.startsWith('нет ответа') ? 'нет ответа' : STATUS_TEXT[n.status].label}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
  );
};
