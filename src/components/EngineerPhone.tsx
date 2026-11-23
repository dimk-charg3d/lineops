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

import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Closure, CrewNotification, Emergency, MccFinding, OtoTask, TaskPriority, Worker } from '../types';
import { engineerEmergencies, engineerMccOf } from '../services/engineerBridge';
import { EngineerFeed, selectEngineerView } from './EngineerFeed';
import { EmergencyAlarm } from './EmergencyAlarm';
import { useAogAlarmSound } from './AogAlarm';
import { formatSimClock } from '../utils/time';
import { X, GripHorizontal, ExternalLink, Wifi, Battery } from 'lucide-react';
import { LogoMark } from './Logo';
import type { MapScene } from '../services/mapScene';

const POS_KEY = 'lineops.phonePos';
type Pos = { x: number; y: number };

const loadPos = (): Pos | null => {
  try {
    const p = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
    return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? p : null;
  } catch { return null; }
};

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
  onWithdraw?: (notificationId: string, reason: string) => void;
  /** Объявить или снять AOG от имени этого сотрудника */
  onSetPriority?: (taskId: string, priority: TaskPriority, workerId: string) => void;
  /** Карта аэродрома под маршрутом навигатора */
  scene?: MapScene | null;
  /** ЧС: перекличка смены и отметка от имени сотрудника */
  emergency?: Emergency | null;
  onEmergencyAck?: (workerId: string, sheltered: boolean) => void;
  /** Что нашёл при осмотре — от имени этого сотрудника */
  onMccFinding?: (taskId: string, finding: MccFinding, workerId: string, note?: string) => void;
  onFinishWork?: (taskId: string) => void;
  onArriveOnSite?: (taskId: string) => void;
  closures?: Closure[];
  onClose: () => void;
  /** Слева открыта панель готовности: телефон сдвигается правее неё */
  offsetForPanel?: boolean;
  /** Код смены (комната), в которой работает диспетчерская */
  room?: string;
}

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
  onWithdraw,
  onSetPriority,
  scene,
  emergency,
  onEmergencyAck,
  onMccFinding,
  onFinishWork,
  onArriveOnSite,
  closures,
  onClose,
  offsetForPanel,
  room
}) => {
  const myEmergency = useMemo(() => (workerId ? engineerEmergencies(emergency, workers, workerId)[0] : undefined), [emergency, workers, workerId]);
  const emergencyAlarm = !!myEmergency?.affected && myEmergency.state !== 'SHELTERED' && !myEmergency.acked;
  const { soundEnabled, enableSound } = useAogAlarmSound(emergencyAlarm);
  const { worker, current, history, task } = useMemo(
    () => selectEngineerView(workerId, workers, notifications, tasks),
    [workerId, workers, notifications, tasks]
  );

  // Положение задаёт пользователь, пока не тянул — телефон стоит в левом нижнем углу
  const [pos, setPos] = useState<Pos | null>(loadPos);
  const boxRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ dx: number; dy: number } | null>(null);

  /** Положение внутри родителя: телефон не уходит за границы области карты */
  const clamp = useCallback((x: number, y: number): Pos => {
    const box = boxRef.current, host = box?.offsetParent as HTMLElement | null;
    if (!box || !host) return { x, y };
    return {
      x: Math.min(Math.max(0, x), Math.max(0, host.clientWidth - box.offsetWidth)),
      y: Math.min(Math.max(0, y), Math.max(0, host.clientHeight - box.offsetHeight))
    };
  }, []);

  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const box = boxRef.current;
    if (!box) return;
    drag.current = { dx: e.clientX - box.offsetLeft, dy: e.clientY - box.offsetTop };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const moveDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current) setPos(clamp(e.clientX - drag.current.dx, e.clientY - drag.current.dy));
  };
  const endDrag = () => {
    if (!drag.current) return;
    drag.current = null;
    if (pos) localStorage.setItem(POS_KEY, JSON.stringify(pos));
  };
  const resetPos = () => { setPos(null); localStorage.removeItem(POS_KEY); };

  const openPhoneWindow = useCallback(() => {
    if (!worker) return;
    const roomParam = room ? `&room=${encodeURIComponent(room)}` : '';
    const url = `${window.location.pathname}#/engineer?w=${encodeURIComponent(worker.id)}${roomParam}&mode=tab`;
    const w = 412;
    const h = 915;
    const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - w) / 2));
    const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - h) / 2));
    const win = window.open(url, 'LineOpsEngineerPhone', `width=${w},height=${h},left=${left},top=${top},resizable=yes,scrollbars=yes`);
    if (!win) {
      window.open(url, '_blank');
    }
  }, [worker, room]);

  if (!worker) return null;

  return (
    <div
      ref={boxRef}
      className={`absolute z-30 w-[375px] select-none ${pos ? '' : 'bottom-3'}`}
      style={pos ? { left: pos.x, top: pos.y } : { left: offsetForPanel ? 384 : 12, maxHeight: 'calc(100% - 68px)' }}
      onDoubleClick={e => {
        const tag = (e.target as HTMLElement).tagName;
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'TEXTAREA') return;
        openPhoneWindow();
      }}
      title="Двойной клик по корпусу — открыть в отдельном окне с размерами смартфона (412×915)"
    >
      {/* Корпус устройства: строгие пропорции и реалистичные радиусы скругления */}
      <div
        className="flex flex-col overflow-hidden relative shadow-2xl"
        style={{
          height: 'min(740px, calc(100vh - 84px))',
          borderRadius: 20,
          border: '2px solid rgba(255, 255, 255, 0.14)',
          background: 'var(--surface)',
          boxShadow: '0 25px 60px -12px rgba(0, 0, 0, 0.85), 0 0 0 1px rgba(0, 0, 0, 0.5), inset 0 1px 0 rgba(255, 255, 255, 0.08)'
        }}
      >
        {/* Строка состояния устройства + фронтальная камера Punch-hole */}
        <div
          className="flex items-center justify-between px-3.5 pt-2 pb-1 text-[11px] num select-none relative z-10 border-b border-white/5"
          style={{ color: 'var(--text-3)', cursor: 'grab', touchAction: 'none', background: 'rgba(0, 0, 0, 0.25)' }}
          onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}
          onDoubleClick={e => { e.stopPropagation(); if (e.altKey) resetPos(); else openPhoneWindow(); }}
          title="Потяните, чтобы переместить телефон; двойной клик — открыть окно телефона (Alt+двойной клик — сбросить позицию)"
        >
          {/* Часы */}
          <span className="font-semibold text-[11px] tracking-tight">{formatSimClock(simClockSec).slice(0, 5)}</span>

          {/* Фронтальная камера */}
          <div
            className="w-2.5 h-2.5 rounded-full bg-black ring-1 ring-white/15 flex items-center justify-center cursor-pointer hover:ring-sky-500/50 transition-all shadow-inner"
            onClick={openPhoneWindow}
            title="Камера: клик откроет окно-телефон"
          >
            <div className="w-1 h-1 rounded-full bg-[#0d1527]" />
          </div>

          {/* Индикаторы связи и кнопки управления окном */}
          <div className="flex items-center gap-1.5">
            <span className="text-[9px] font-bold text-sky-400/90 leading-none">5G</span>
            <Wifi className="w-3 h-3 opacity-80" />
            <Battery className="w-3.5 h-3.5 opacity-80" />
            <button
              onClick={e => { e.stopPropagation(); openPhoneWindow(); }}
              className="cursor-pointer hover:text-white transition-colors ml-1"
              title="Открыть в отдельном окне с размерами Android (412×915)"
              aria-label="Открыть в окне"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={e => { e.stopPropagation(); onClose(); }}
              className="cursor-pointer hover:text-red-400 transition-colors ml-0.5"
              title="Закрыть телефон"
              aria-label="Закрыть телефон"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Шапка чата */}
        <div className="px-4 pb-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-full flex items-center justify-center shrink-0" style={{ background: 'var(--surface-2)', color: 'var(--text)' }}><LogoMark height={22} /></div>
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
          <button
            className="ui-btn ui-btn-sm mt-2 w-full flex items-center justify-center gap-1.5"
            onClick={openPhoneWindow}
            title="Откроет отдельное окно браузера с пропорциями Android-смартфона (412×915)"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>Открыть в окне телефона (412×915)</span>
          </button>
        </div>

        <div className="relative flex-1 min-h-0 flex flex-col">
          {emergencyAlarm && myEmergency && (
            <EmergencyAlarm
              embedded
              emergency={myEmergency}
              route={worker.pathWaypoints}
              position={{ x: worker.x, y: worker.y }}
              scene={scene}
              onAck={sheltered => onEmergencyAck && workerId && onEmergencyAck(workerId, sheltered)}
            />
          )}
          <EngineerFeed worker={worker} current={current} history={history} task={task ? { ...task, mcc: engineerMccOf(task) } : undefined} simClockSec={simClockSec} onRespond={onRespond} onWithdraw={onWithdraw} scene={scene} closures={closures} emergency={myEmergency} onEmergencyAck={onEmergencyAck && workerId ? sheltered => onEmergencyAck(workerId, sheltered) : undefined} onSetPriority={onSetPriority && manualAck ? (taskId, priority) => onSetPriority(taskId, priority, worker.id) : undefined} onFinding={onMccFinding && manualAck ? (taskId, finding, note) => onMccFinding(taskId, finding, worker.id, note) : undefined} onFinishWork={onFinishWork} onArriveOnSite={onArriveOnSite} />
        </div>

        {/* Нижняя полоса жестов */}
        <div
          className="py-1.5 flex justify-center cursor-pointer hover:opacity-80 transition-opacity bg-black/10"
          onClick={openPhoneWindow}
          onDoubleClick={e => { e.stopPropagation(); openPhoneWindow(); }}
          title="Навигация Android: клик или двойной клик откроет окно-телефон"
        >
          <div className="w-28 h-1 bg-white/25 rounded-full" />
        </div>
      </div>
    </div>
  );
};

export default EngineerPhone;
