import React from 'react';
import { CheckCircle2, X, ShieldCheck, Wrench } from 'lucide-react';
import type { OtoTask } from '../types';
import { formatSimClock } from '../utils/time';

interface Props {
  task: OtoTask;
  simClockSec: number;
  othersWaiting: number;
  onApprove: (taskId: string, note?: string) => void;
  onReject?: (taskId: string, reason: string) => void;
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
  const [isAborting, setIsAborting] = React.useState(false);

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
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold leading-tight text-[var(--text)]">
                  Подтверждение закрытия работ
                </h2>
                {othersWaiting > 0 && (
                  <span
                    className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-400 border border-amber-500/40"
                    title={`Ещё ${othersWaiting} вызов(ов) ожидают закрытия диспетчером`}
                  >
                    +{othersWaiting}
                  </span>
                )}
              </div>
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

          {(task.engineerNote || task.mcc?.findingNote) && (
            <div className="p-3 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] space-y-1">
              <div className="text-[11px] font-semibold text-[var(--accent)] uppercase tracking-wider">
                Доклад инженера у борта
              </div>
              <div className="text-xs text-[var(--text)] leading-relaxed font-medium">
                «{task.engineerNote || task.mcc?.findingNote}»
              </div>
            </div>
          )}

        </div>

        {/* Футер с кнопками */}
        <div className="px-5 py-3.5 border-t border-[var(--border)] bg-[var(--surface-2)]">
          {!isAborting ? (
            <div className="flex items-center justify-between gap-3">
              {onReject && (
                <button
                  type="button"
                  className="ui-btn ui-btn-sm text-[var(--danger)] hover:bg-red-500/10"
                  onClick={() => setIsAborting(true)}
                >
                  Прекратить вызов
                </button>
              )}
              <div className="flex items-center gap-2 flex-1 justify-end">
                <button
                  type="button"
                  className="ui-btn ui-btn-primary flex-1 max-w-[260px] py-2.5 font-semibold text-[13.5px] flex items-center justify-center gap-2 shadow-sm"
                  onClick={() => onApprove(task.id)}
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Одобрить закрытие (CRS)</span>
                  {othersWaiting > 0 && (
                    <span className="w-5 h-5 rounded-full bg-white/20 text-white text-[11px] font-bold flex items-center justify-center leading-none">
                      +{othersWaiting}
                    </span>
                  )}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="text-xs text-[var(--danger)] font-medium">
                Причина прекращения вызова (подтверждение диспетчера):
              </div>
              <div className="flex flex-wrap gap-1.5">
                {['плохое самочувствие (стало плохо)', 'неисправность спецтехники', 'устранено экипажем', 'другая причина'].map(r => (
                  <button
                    key={r}
                    type="button"
                    className="ui-btn ui-btn-sm ui-btn-danger"
                    onClick={() => onReject?.(task.id, r)}
                  >
                    {r}
                  </button>
                ))}
                <button
                  type="button"
                  className="ui-btn ui-btn-sm"
                  onClick={() => setIsAborting(false)}
                >
                  Отмена
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
