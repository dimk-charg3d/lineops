import React, { useEffect } from 'react';
import { PlayCircle, AlertTriangle } from 'lucide-react';
import { describeScenario } from './scenarioList';

interface ScenarioConfirmModalProps {
  isOpen: boolean;
  scenarioId: string | null;
  /** Открытые вызовы смены: запуск сценария снимает их */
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
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onCancel]);

  if (!isOpen || !scenarioId) return null;

  const sc = describeScenario(scenarioId);
  const isReset = scenarioId === 'reset';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 animate-fadeIn"
      role="dialog"
      aria-modal="true"
      onClick={e => { if (e.target === e.currentTarget) onCancel(); }}
    >
      <div className="ui-panel w-full max-w-md p-5 space-y-4" style={{ borderColor: 'var(--accent)' }}>
        <div className="flex items-start gap-3">
          <PlayCircle className="w-6 h-6 shrink-0 mt-0.5" style={{ color: 'var(--accent-text)' }} />
          <div>
            <h3 className="text-[16px] font-bold">{isReset ? 'Сбросить смену?' : `Запустить сценарий «${sc.label}»?`}</h3>
            <p className="text-[13px] mt-1 leading-relaxed" style={{ color: 'var(--text-2)' }}>
              {sc.title}
            </p>
          </div>
        </div>

        {activeTasksCount > 0 && (
          <div className="ui-card p-3 flex items-start gap-2 text-[12.5px]" style={{ borderColor: 'var(--warning)', background: 'var(--surface-2)' }}>
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--warning)' }} />
            <div>
              Открытых вызовов: <strong>{activeTasksCount}</strong>. Они будут сняты и перенесены в архив смены.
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
            {isReset ? 'Сбросить' : 'Запустить'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ScenarioConfirmModal;
