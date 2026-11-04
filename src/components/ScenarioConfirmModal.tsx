import React from 'react';
import { PlayCircle, AlertTriangle } from 'lucide-react';
import { SCENARIOS } from './scenarioList';

interface ScenarioConfirmModalProps {
  isOpen: boolean;
  scenarioId: string | null;
  activeTasksCount: number;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ScenarioConfirmModal: React.FC<ScenarioConfirmModalProps> = ({
  isOpen,
  scenarioId,
  activeTasksCount,
  onConfirm,
  onCancel,
}) => {
  if (!isOpen || !scenarioId) return null;

  const sc = SCENARIOS.find(s => s.id === scenarioId) || {
    id: scenarioId,
    label: scenarioId === 'reset' ? 'Сброс смены' : scenarioId,
    title: 'Запуск предзагруженного сценария моделирования смены',
    watch: '',
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 animate-fadeIn" role="dialog" aria-modal="true">
      <div className="ui-panel w-full max-w-md p-5 space-y-4" style={{ borderColor: 'var(--accent)' }}>
        <div className="flex items-start gap-3">
          <PlayCircle className="w-6 h-6 shrink-0 mt-0.5" style={{ color: 'var(--accent-text)' }} />
          <div>
            <h3 className="text-[16px] font-bold">Запуск сценария «{sc.label}»</h3>
            <p className="text-[13px] mt-1 leading-relaxed" style={{ color: 'var(--text-2)' }}>
              {sc.title}
            </p>
          </div>
        </div>

        {activeTasksCount > 0 && (
          <div className="ui-card p-3 flex items-start gap-2 text-[12.5px]" style={{ borderColor: 'var(--warning)', background: 'var(--surface-2)' }}>
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--warning)' }} />
            <div>
              В текущей смене открыто <strong>{activeTasksCount}</strong> вызовов. Запуск сценария добавит новые задачи или изменит активное состояние смены.
            </div>
          </div>
        )}

        {sc.watch && (
          <div className="text-[12px] leading-snug p-2.5 rounded ui-card" style={{ color: 'var(--text-3)' }}>
            <strong>На что смотреть:</strong> {sc.watch}
          </div>
        )}

        <div className="flex gap-2 pt-1">
          <button className="ui-btn flex-1" style={{ height: 36 }} onClick={onCancel}>
            Отмена
          </button>
          <button
            className="ui-btn ui-btn-primary flex-1"
            style={{ height: 36, fontWeight: 600 }}
            onClick={onConfirm}
          >
            Запустить
          </button>
        </div>
      </div>
    </div>
  );
};

export default ScenarioConfirmModal;
