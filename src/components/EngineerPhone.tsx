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
import { EngineerFeed, selectEngineerView } from './EngineerFeed';
import { formatSimClock } from '../utils/time';
import { X } from 'lucide-react';
import { LogoMark } from './Logo';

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
  onClose,
  offsetForPanel
}) => {
  const { worker, current, history, task } = useMemo(
    () => selectEngineerView(workerId, workers, notifications, tasks),
    [workerId, workers, notifications, tasks]
  );

  if (!worker) return null;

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
            onClick={() => window.open(`${window.location.pathname}#/engineer?w=${encodeURIComponent(worker.id)}`, '_blank', 'width=420,height=800')}
            title="Откроет приложение инженера в отдельном окне: оно получает вызовы от этой диспетчерской"
          >
            Открыть как приложение инженера ↗
          </button>
        </div>

        <EngineerFeed worker={worker} current={current} history={history} task={task} simClockSec={simClockSec} onRespond={onRespond} onWithdraw={onWithdraw} />
      </div>
    </div>
  );
};

export default EngineerPhone;
