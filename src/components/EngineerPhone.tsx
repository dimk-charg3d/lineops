/**
 * ============================================================================
 * ТЕЛЕФОН ИНЖЕНЕРА (ENGINEER PHONE)
 * ----------------------------------------------------------------------------
 * Вторая сторона системы — то, что видит сотрудник ОТО на перроне.
 * Требование задания: система «через программный интерфейс (корпоративный бот,
 * приложение) уведомляет [сотрудника] и предлагает приступить к перемещению».
 *
 * Экран показывает сообщение корпоративного бота выбранному сотруднику:
 * стоянку, борт, неисправность, маршрут по дорожному графу, время в пути и
 * способ перемещения. Сотрудник отвечает «Принял» или «Не могу».
 *   - «Принял»  — фиксируется время убытия, сотрудник начинает движение;
 *   - «Не могу» — система сразу подбирает замену, а отказавшийся на 5 минут
 *                 выбывает из подбора;
 *   - нет ответа 90 секунд — вызов передается другому автоматически.
 * Остальные сотрудники симуляции подтверждают вызовы сами через 4–12 секунд.
 * ============================================================================
 */

import React, { useMemo } from 'react';
import { CrewNotification, OtoTask, Worker } from '../types';
import { buildMessageText } from '../services';
import { formatSimClock } from '../utils/time';
import { X, Check, Car, Footprints, MapPin, Clock, Route } from 'lucide-react';

interface EngineerPhoneProps {
  workers: Worker[];
  tasks: OtoTask[];
  notifications: CrewNotification[];
  simClockSec: number;
  workerId: string | null;
  onSelectWorker: (workerId: string) => void;
  /** Отвечает ли за выбранного сотрудника человек (иначе — автоподтверждение) */
  manualAck: boolean;
  onToggleManualAck: (manual: boolean) => void;
  onRespond: (notificationId: string, accept: boolean) => void;
  onClose: () => void;
  /** Слева открыта панель готовности: телефон сдвигается правее неё */
  offsetForPanel?: boolean;
}

/** Схема маршрута: путевые точки, вписанные в рамку с сохранением пропорций */
const RoutePreview: React.FC<{ waypoints: { x: number; y: number }[]; position?: { x: number; y: number } }> = ({ waypoints, position }) => {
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

export const EngineerPhone: React.FC<EngineerPhoneProps> = ({
  workers,
  tasks,
  notifications,
  simClockSec,
  workerId,
  onSelectWorker,
  manualAck,
  onToggleManualAck,
  onRespond,
  onClose,
  offsetForPanel
}) => {
  const worker = workers.find(w => w.id === workerId) || workers[0];
  const mine = useMemo(() => notifications.filter(n => n.workerId === worker?.id), [notifications, worker?.id]);

  // Текущий вызов: неотвеченное уведомление или принятое по еще не закрытой задаче
  const current = mine.find(n => {
    if (n.status === 'SENT') return true;
    if (n.status !== 'ACCEPTED') return false;
    const t = tasks.find(x => x.id === n.taskId);
    return !!t && t.status !== 'COMPLETED' && t.crew.some(m => m.workerId === n.workerId);
  });
  const history = mine.filter(n => n !== current).slice(0, 6);
  const task = current ? tasks.find(t => t.id === current.taskId) : undefined;

  if (!worker) return null;

  const isVehicle = current ? /авто|машин|автопарк/i.test(current.vehicleLabel) : false;
  const deadlineSec = task?.createdAtSimSec != null ? task.createdAtSimSec + 15 * 60 : null;
  const departSec = current?.status === 'ACCEPTED' ? current.respondedAtSimSec ?? null : null;
  const arriveSec = departSec != null && current ? departSec + current.etaMinutes * 60 : null;

  let stage: { text: string; color: string } | null = null;
  if (current?.status === 'ACCEPTED') {
    if (worker.status === 'WORKING_ON_SITE') stage = { text: 'Вы на месте. Работы на борту.', color: 'var(--ok)' };
    else if (worker.status === 'BOARDING_VEHICLE') stage = { text: 'Получение машины и инструмента', color: 'var(--accent-text)' };
    else if (arriveSec != null) {
      const left = Math.max(0, arriveSec - simClockSec);
      stage = { text: `В пути. Осталось ${Math.floor(left / 60)} мин ${String(Math.floor(left % 60)).padStart(2, '0')} с`, color: 'var(--accent-text)' };
    }
  }

  return (
    <div className="absolute bottom-3 z-30 w-[320px]" style={{ left: offsetForPanel ? 384 : 12, maxHeight: 'calc(100% - 68px)' }}>
      <div
        className="flex flex-col overflow-hidden"
        style={{
          height: 'min(620px, calc(100vh - 140px))',
          borderRadius: 30,
          border: '6px solid var(--border-strong)',
          background: 'var(--surface)',
          boxShadow: 'var(--shadow)'
        }}
      >
        {/* Строка состояния телефона */}
        <div className="flex items-center justify-between px-5 pt-2.5 pb-1 text-[11px] num" style={{ color: 'var(--text-3)' }}>
          <span>{formatSimClock(simClockSec).slice(0, 5)}</span>
          <span className="w-16 h-1.5 rounded-full" style={{ background: 'var(--border-strong)' }} />
          <button onClick={onClose} className="cursor-pointer" title="Закрыть телефон" aria-label="Закрыть телефон"><X className="w-4 h-4" /></button>
        </div>

        {/* Шапка чата */}
        <div className="px-4 pb-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-full flex items-center justify-center text-white text-[12px] font-bold num shrink-0" style={{ background: 'var(--accent)' }}>LO</div>
            <div className="min-w-0">
              <div className="text-[14px] font-semibold leading-tight">LineOps · вызовы ОТО</div>
              <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>корпоративный бот</div>
            </div>
          </div>
          <label className="block mt-2.5">
            <span className="ui-label">Чей это телефон</span>
            <select className="ui-input mt-1" value={worker.id} onChange={e => onSelectWorker(e.target.value)}>
              {workers.map(w => <option key={w.id} value={w.id}>{w.name} · {w.categoryCode}</option>)}
            </select>
          </label>
          <label className="flex items-start gap-2 mt-2 text-[12px] leading-snug cursor-pointer" style={{ color: 'var(--text-2)' }}>
            <input type="checkbox" className="mt-0.5" checked={manualAck} onChange={e => onToggleManualAck(e.target.checked)} />
            <span>Отвечаю за него сам. Без галочки сотрудник подтверждает вызов автоматически, как остальные.</span>
          </label>
        </div>

        {/* Лента сообщений */}
        <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-3" style={{ background: 'var(--surface-2)' }}>
          {current ? (
            <div className="rounded-2xl rounded-tl-md p-3 space-y-2.5" style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold" style={{ color: 'var(--accent-text)' }}>Вызов ОТО</span>
                <span className="num text-[11px]" style={{ color: 'var(--text-3)' }}>{formatSimClock(current.sentAtSimSec)}</span>
              </div>

              <div className="flex items-baseline gap-2">
                <span className="num text-[26px] font-bold leading-none">{current.standLabel}</span>
                <span className="text-[12.5px]" style={{ color: 'var(--text-2)' }}>{current.aircraftType.split(' (')[0]}</span>
                {current.priority === 'AOG' && <span className="ui-tag ui-tag-danger ml-auto">AOG</span>}
              </div>
              <div className="text-[13.5px] font-medium">{current.defectLabel}</div>

              <RoutePreview waypoints={current.waypoints} position={current.status === 'ACCEPTED' && worker.status !== 'WORKING_ON_SITE' ? { x: worker.x, y: worker.y } : undefined} />

              <div className="grid grid-cols-3 gap-1.5 text-center">
                <div className="rounded-lg py-1.5" style={{ background: 'var(--surface-2)' }}>
                  <Clock className="w-3.5 h-3.5 mx-auto" style={{ color: 'var(--text-3)' }} />
                  <div className="num text-[13px] font-semibold mt-0.5">{current.etaMinutes} мин</div>
                </div>
                <div className="rounded-lg py-1.5" style={{ background: 'var(--surface-2)' }}>
                  <Route className="w-3.5 h-3.5 mx-auto" style={{ color: 'var(--text-3)' }} />
                  <div className="num text-[13px] font-semibold mt-0.5">{Math.round(current.distanceMeters)} м</div>
                </div>
                <div className="rounded-lg py-1.5" style={{ background: 'var(--surface-2)' }}>
                  {isVehicle ? <Car className="w-3.5 h-3.5 mx-auto" style={{ color: 'var(--text-3)' }} /> : <Footprints className="w-3.5 h-3.5 mx-auto" style={{ color: 'var(--text-3)' }} />}
                  <div className="text-[12px] font-semibold mt-0.5">{isVehicle ? 'на машине' : 'пешком'}</div>
                </div>
              </div>

              <div className="text-[12px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
                <div className="flex items-start gap-1.5"><MapPin className="w-3.5 h-3.5 mt-0.5 shrink-0" style={{ color: 'var(--text-3)' }} /><span>{current.vehicleLabel}. Старт: {current.startLocationText}</span></div>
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
                  <span className="truncate flex-1" style={{ color: 'var(--text-3)' }}>{n.defectLabel}</span>
                  <span className={`ui-tag ${STATUS_TEXT[n.status].cls}`}>{STATUS_TEXT[n.status].label}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default EngineerPhone;
