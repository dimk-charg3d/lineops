/**
 * ============================================================================
 * ПОДТВЕРЖДЕНИЕ ВЫЗОВА С НАРУШЕНИЕМ РЕГЛАМЕНТА (SLA CONFIRM MODAL)
 * ----------------------------------------------------------------------------
 * Если даже быстрейшая доступная бригада не успевает к борту за 15 минут,
 * система не блокирует вызов, а требует от диспетчера явного решения:
 * отправить всё равно или вернуться и изменить условия.
 * ============================================================================
 */

import React, { useEffect } from 'react';
import { OtoTask, ThemeMode } from '../types';
import { AlertTriangle } from 'lucide-react';

interface SlaConfirmModalProps {
  isOpen: boolean;
  taskData: OtoTask | null;
  onConfirm: () => void;
  onCancel: () => void;
  theme: ThemeMode;
}

export const SlaConfirmModal: React.FC<SlaConfirmModalProps> = ({ isOpen, taskData, onConfirm, onCancel }) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onCancel]);

  if (!isOpen || !taskData) return null;

  const slaLimit = taskData.slaLimitMinutes || 15;
  const crewEta = taskData.maxEtaMinutes;
  const over = Math.round((crewEta - slaLimit) * 10) / 10;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 animate-fadeIn"
      role="dialog"
      aria-modal="true"
      onClick={e => { if (e.target === e.currentTarget) onCancel(); }}
    >
      <div className="ui-panel w-full max-w-md p-5 space-y-4" style={{ borderColor: 'var(--danger)' }}>
        <div className="flex items-start gap-3">
          <AlertTriangle className="w-6 h-6 shrink-0 mt-0.5" style={{ color: 'var(--danger)' }} />
          <div>
            <h3 className="text-[16px] font-bold">Никто не успевает за {slaLimit} минут</h3>
            <p className="text-[13px] mt-1 leading-relaxed" style={{ color: 'var(--text-2)' }}>
              Система предлагает быстрейшую доступную бригаду, но регламент прибытия будет нарушен. Это может задержать вылет.
            </p>
          </div>
        </div>

        <div className="ui-card p-3 space-y-1.5 text-[13px]">
          <div className="flex justify-between"><span style={{ color: 'var(--text-3)' }}>Стоянка</span><span className="num font-semibold">{taskData.standLabel.replace(/^Стоянка\s*/i, '')}</span></div>
          <div className="flex justify-between"><span style={{ color: 'var(--text-3)' }}>Борт</span><span>{taskData.aircraftType}</span></div>
          <div className="flex justify-between"><span style={{ color: 'var(--text-3)' }}>Неисправность</span><span>{taskData.defectLabel || taskData.categoryLabel}</span></div>
          <div className="flex justify-between pt-1.5 border-t" style={{ borderColor: 'var(--border)' }}>
            <span style={{ color: 'var(--text-3)' }}>Расчетное прибытие</span>
            <span className="num font-semibold" style={{ color: 'var(--danger)' }}>{crewEta.toFixed(1)} мин · +{over.toFixed(1)} сверх регламента</span>
          </div>
        </div>

        {taskData.escalation && (
          <div className="ui-card p-3 space-y-1 text-[13px]" style={{ borderColor: 'var(--danger)' }}>
            <div className="font-semibold">Эскалация начальнику смены</div>
            <div style={{ color: 'var(--text-2)' }}>{taskData.escalation.message}</div>
            <div className="num text-[12px]" style={{ color: 'var(--text-3)' }}>
              Допущены, но заняты: {taskData.escalation.busyQualified} · не допущены: {taskData.escalation.notQualified}
            </div>
          </div>
        )}

        <div className="flex gap-2">
          <button className="ui-btn flex-1" style={{ height: 38 }} onClick={onCancel}>Вернуться</button>
          <button className="ui-btn flex-1" style={{ height: 38, background: 'var(--danger)', borderColor: 'var(--danger)', color: '#fff', fontWeight: 600 }} onClick={onConfirm}>
            Отправить всё равно
          </button>
        </div>
      </div>
    </div>
  );
};

export default SlaConfirmModal;
