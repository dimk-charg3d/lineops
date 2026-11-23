import React, { useState } from 'react';
import { CheckCircle2, RotateCcw, X, AlertTriangle, ShieldCheck, Wrench, Clock } from 'lucide-react';
import type { OtoTask } from '../types';
import { formatSimClock } from '../utils/time';

interface Props {
  task: OtoTask;
  simClockSec: number;
  othersWaiting: number;
  onApprove: (taskId: string, note?: string) => void;
  onReject: (taskId: string, reason: string) => void;
  onLater: () => void;
}

export const CloseApprovalModal: React.FC<Props> = ({
  task,
  simClockSec,
  othersWaiting,
  onApprove,
  onReject,
  onLater
}) => {
  const defaultCrs = `CRS-${task.id.replace(/^TASK-/, '')}-${Math.floor(simClockSec / 60)}`;
  const [crsNote, setCrsNote] = useState(defaultCrs);
  const [rejectReason, setRejectReason] = useState('');
  const [isRejecting, setIsRejecting] = useState(false);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-fade-in">
      <div
        className="w-full max-w-lg rounded-2xl border border-[var(--border)] shadow-2xl overflow-hidden flex flex-col"
        style={{ background: 'var(--surface)' }}
      >
        {/* Шапка модалки */}
        <div className="px-5 py-4 border-b border-[var(--border)] flex items-center justify-between bg-[var(--surface-2)]">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-[var(--accent-glow)] text-[var(--accent)]">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold leading-tight text-[var(--text)]">
                Подтверждение закрытия работ
              </h2>
              <div className="text-xs text-[var(--text-3)] mt-0.5">
                Оформление свидетельства о ТО (CRS) · {task.standLabel}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="p-1.5 rounded-lg text-[var(--text-3)] hover:text-[var(--text)] hover:bg-[var(--surface-3)] transition-colors"
            onClick={onLater}
            title="Отложить решение"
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
                {task.defectLabel || 'Техническое обслуживание'}
              </span>
              <span className={`ui-tag ${task.priority === 'AOG' ? 'ui-tag-danger' : 'ui-tag-warn'}`}>
                {task.priority}
              </span>
            </div>
            <div className="text-xs text-[var(--text-2)] flex flex-wrap gap-x-4 gap-y-1">
              <span>Борт: <strong className="text-[var(--text)]">{task.aircraftType || 'ВС'}</strong></span>
              <span>Стоянка: <strong className="text-[var(--text)]">{task.standLabel}</strong></span>
              <span>Время: <strong className="text-[var(--text)]">{formatSimClock(simClockSec)}</strong></span>
            </div>
          </div>

          {/* Бригада у борта */}
          <div>
            <div className="text-xs font-medium text-[var(--text-3)] mb-1.5">Исполнители у борта (доложили об окончании):</div>
            <div className="space-y-1">
              {task.crew.map(m => (
                <div key={m.workerId} className="flex items-center justify-between px-3 py-2 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] text-xs">
                  <span className="font-medium text-[var(--text)]">{m.workerName}</span>
                  <span className="text-[var(--ok)] flex items-center gap-1 font-mono">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Работы завершены
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Поле ввода номера CRS */}
          {!isRejecting ? (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--text-2)] flex items-center gap-1">
                <span>Номер свидетельства / CRS:</span>
              </label>
              <input
                type="text"
                className="ui-input w-full font-mono text-sm"
                value={crsNote}
                onChange={e => setCrsNote(e.target.value)}
                placeholder="CRS-XXXX"
              />
              <div className="text-[11px] text-[var(--text-3)]">
                Подписание CRS освобождает инженеров в резерв и открывает стоянку.
              </div>
            </div>
          ) : (
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--danger)] flex items-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>Причина возврата на доработку:</span>
              </label>
              <input
                type="text"
                className="ui-input w-full text-sm border-[var(--danger)]"
                value={rejectReason}
                onChange={e => setRejectReason(e.target.value)}
                placeholder="Например: замечания по контровке / затяжке болтов"
                autoFocus
              />
            </div>
          )}

          {othersWaiting > 0 && (
            <div className="text-xs text-[var(--warn)] bg-[var(--warn-glow)] px-3 py-2 rounded-lg border border-[var(--warn)]/20">
              Ещё {othersWaiting} вызов(ов) ожидают закрытия диспетчером.
            </div>
          )}
        </div>

        {/* Футер с кнопками */}
        <div className="px-5 py-3.5 border-t border-[var(--border)] bg-[var(--surface-2)] flex items-center justify-between gap-2">
          {!isRejecting ? (
            <>
              <button
                type="button"
                className="ui-btn ui-btn-sm text-[var(--warn)] hover:bg-[var(--warn-glow)]"
                onClick={() => setIsRejecting(true)}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                На доработку
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="ui-btn ui-btn-sm"
                  onClick={onLater}
                >
                  Позже
                </button>
                <button
                  type="button"
                  className="ui-btn ui-btn-primary ui-btn-sm font-semibold flex items-center gap-1.5"
                  onClick={() => onApprove(task.id, crsNote.trim() || defaultCrs)}
                >
                  <CheckCircle2 className="w-4 h-4" />
                  Одобрить закрытие (CRS)
                </button>
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                className="ui-btn ui-btn-sm"
                onClick={() => setIsRejecting(false)}
              >
                Отмена
              </button>
              <button
                type="button"
                className="ui-btn ui-btn-danger ui-btn-sm font-semibold flex items-center gap-1.5"
                disabled={!rejectReason.trim()}
                onClick={() => onReject(task.id, rejectReason.trim())}
              >
                <RotateCcw className="w-4 h-4" />
                Подтвердить возврат
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
