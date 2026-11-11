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
import { CrewNotification, Emergency, MccFinding, OtoTask, TaskPriority, Worker } from '../types';
import { engineerEmergencies, engineerMccOf } from '../services/engineerBridge';
import { EngineerFeed, selectEngineerView } from './EngineerFeed';
import { EmergencyAlarm } from './EmergencyAlarm';
import { useAogAlarmSound } from './AogAlarm';
import { formatSimClock } from '../utils/time';
import { X, GripHorizontal } from 'lucide-react';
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
  onClose: () => void;
  /** Слева открыта панель готовности: телефон сдвигается правее неё */
  offsetForPanel?: boolean;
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
  onClose,
  offsetForPanel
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

  if (!worker) return null;

  return (
    <div
      ref={boxRef}
      className={`absolute z-30 w-[320px] ${pos ? '' : 'bottom-3'}`}
      style={pos ? { left: pos.x, top: pos.y } : { left: offsetForPanel ? 384 : 12, maxHeight: 'calc(100% - 68px)' }}
    >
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
        {/* Строка состояния телефона: за неё телефон двигают, двойной клик возвращает на место */}
        <div
          className="flex items-center justify-between px-5 pt-2.5 pb-1 text-[11px] num select-none"
          style={{ color: 'var(--text-3)', cursor: 'grab', touchAction: 'none' }}
          onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}
          onDoubleClick={resetPos}
          title="Потяните, чтобы переместить телефон; двойной клик — вернуть на место"
        >
          <span>{formatSimClock(simClockSec).slice(0, 5)}</span>
          <GripHorizontal className="w-5 h-4" aria-hidden />
          <button onClick={onClose} className="cursor-pointer" title="Закрыть телефон" aria-label="Закрыть телефон"><X className="w-4 h-4" /></button>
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
            className="ui-btn ui-btn-sm mt-2 w-full"
            onClick={() => window.open(`${window.location.pathname}#/engineer?w=${encodeURIComponent(worker.id)}`, '_blank')}
            title="Откроет приложение инженера в отдельной вкладке: оно получает вызовы от этой диспетчерской"
          >
            Открыть в новой вкладке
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
              soundEnabled={soundEnabled}
              onEnableSound={enableSound}
              onAck={sheltered => onEmergencyAck && workerId && onEmergencyAck(workerId, sheltered)}
            />
          )}
          <EngineerFeed worker={worker} current={current} history={history} task={task ? { ...task, mcc: engineerMccOf(task) } : undefined} simClockSec={simClockSec} onRespond={onRespond} onWithdraw={onWithdraw} scene={scene} emergency={myEmergency} onEmergencyAck={onEmergencyAck && workerId ? sheltered => onEmergencyAck(workerId, sheltered) : undefined} onSetPriority={onSetPriority && manualAck ? (taskId, priority) => onSetPriority(taskId, priority, worker.id) : undefined} onFinding={onMccFinding && manualAck ? (taskId, finding, note) => onMccFinding(taskId, finding, worker.id, note) : undefined} />
        </div>
      </div>
    </div>
  );
};

export default EngineerPhone;
