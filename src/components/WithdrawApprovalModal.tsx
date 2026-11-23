import React from 'react';
import { AlertTriangle, CheckCircle2, UserMinus, X, ShieldAlert, Wrench, HeartCrack } from 'lucide-react';
import { formatSimClock } from '../utils/time';

export interface WithdrawRequestData {
  notificationId: string;
  taskId: string;
  workerId: string;
  workerName: string;
  standLabel: string;
  aircraftType: string;
  defectLabel: string;
  priority: string;
  reason: string;
}

interface Props {
  request: WithdrawRequestData;
  simClockSec: number;
  onApproveReplace: (notificationId: string, reason: string) => void;
  onCancelCall: (taskId: string, reason: string) => void;
  onReject: () => void;
}

export const WithdrawApprovalModal: React.FC<Props> = ({
  request,
  simClockSec,
  onApproveReplace,
  onCancelCall,
  onReject
}) => {
  const isHealth = request.reason.includes('плохо') || request.reason.includes('самочувств');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-fade-in">
      <div
        className="w-full max-w-lg rounded-2xl border border-[var(--border)] shadow-2xl overflow-hidden flex flex-col"
        style={{ background: 'var(--surface)' }}
      >
        {/* Шапка модалки */}
        <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between bg-[var(--surface-2)]">
          <div className="flex items-center gap-2.5">
            <div className={`p-2 rounded-lg ${isHealth ? 'bg-red-500/20 text-red-400' : 'bg-amber-500/20 text-amber-400'}`}>
              {isHealth ? <HeartCrack className="w-5 h-5" /> : <ShieldAlert className="w-5 h-5" />}
            </div>
            <div>
              <h2 className="text-base font-semibold leading-tight text-[var(--text)]">
                Подтверждение прекращения вызова
              </h2>
              <div className="text-xs text-[var(--text-3)] mt-0.5">
                Доклад исполнителя о невозможности продолжить работу · {request.standLabel}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="p-1.5 rounded-lg text-[var(--text-3)] hover:text-[var(--text)] hover:bg-[var(--surface-3)] transition-colors"
            onClick={onReject}
            title="Закрыть"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Тело модалки */}
        <div className="p-5 space-y-4 text-sm">
          {/* Инфо о вызове */}
          <div className="p-3.5 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[var(--text)] flex items-center gap-1.5">
                <Wrench className="w-4 h-4 text-[var(--accent)]" />
                {request.defectLabel}
              </span>
              <span className={`ui-tag ${request.priority === 'AOG' ? 'ui-tag-danger' : 'ui-tag-warn'}`}>
                {request.priority}
              </span>
            </div>
            <div className="text-xs text-[var(--text-2)] flex flex-wrap gap-x-4 gap-y-1">
              <span>Борт: <strong className="text-[var(--text)]">{request.aircraftType}</strong></span>
              <span>Стоянка: <strong className="text-[var(--text)]">{request.standLabel}</strong></span>
              <span>Время: <strong className="text-[var(--text)]">{formatSimClock(simClockSec)}</strong></span>
            </div>
          </div>

          {/* Карточка доклада сотрудника */}
          <div className="p-3.5 rounded-xl border border-red-500/30 bg-red-500/10 space-y-2">
            <div className="text-xs font-medium text-red-300 flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
              <span>Доклад от исполнителя:</span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-[var(--text)]">{request.workerName}</span>
              <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-red-500/20 text-red-300 border border-red-500/30">
                {request.reason}
              </span>
            </div>
            <div className="text-[12px] text-[var(--text-2)] leading-relaxed">
              Сотрудник сообщил о невозможности продолжить работу. Выберите действие: заменить сотрудника из резерва или полностью прекратить вызов.
            </div>
          </div>
        </div>

        {/* Футер с кнопками */}
        <div className="px-5 py-3.5 border-t border-[var(--border)] bg-[var(--surface-2)] flex items-center justify-between gap-2.5">
          <button
            type="button"
            className="ui-btn ui-btn-sm text-[var(--text-2)] hover:text-[var(--text)]"
            onClick={onReject}
          >
            Отклонить
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="ui-btn ui-btn-danger ui-btn-sm font-semibold flex items-center gap-1.5"
              onClick={() => onCancelCall(request.taskId, request.reason)}
            >
              <X className="w-4 h-4" />
              Прекратить вызов полностью
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-primary ui-btn-sm font-semibold flex items-center gap-1.5 shadow-sm"
              onClick={() => onApproveReplace(request.notificationId, request.reason)}
            >
              <UserMinus className="w-4 h-4" />
              Одобрить замену
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
