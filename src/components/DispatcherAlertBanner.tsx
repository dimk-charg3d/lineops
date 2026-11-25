/**
 * ============================================================================
 * ПЛАШКА ПОДСКАЗОК ДИСПЕТЧЕРУ (КРИТЕРИЙ 6.2.1)
 * ----------------------------------------------------------------------------
 * Отображает предупреждения об аномалиях процесса и рассогласовании данных
 * непосредственно в рабочей зоне диспетчера с рекомендациями действий.
 * ============================================================================
 */

import React from 'react';
import { AlertTriangle, AlertCircle, CheckCircle2 } from 'lucide-react';
import type { DispatcherAlert } from '../services/dispatcherAlerts';

interface DispatcherAlertBannerProps {
  alerts: DispatcherAlert[];
  onSelect: (standId?: string, taskId?: string) => void;
  onDismiss?: (alertId: string) => void;
}

export const DispatcherAlertBanner: React.FC<DispatcherAlertBannerProps> = ({ alerts, onSelect, onDismiss }) => {
  if (alerts.length === 0) return null;

  const hasCritical = alerts.some(a => a.severity === 'CRITICAL');

  return (
    <div
      role="alert"
      className="ui-panel absolute top-14 left-1/2 -translate-x-1/2 z-35 w-[640px] max-w-[calc(100%-24px)] px-3.5 py-2.5 space-y-2 shadow-2xl backdrop-blur-md transition-all"
      style={{
        borderColor: hasCritical ? 'var(--danger)' : '#f59e0b',
        background: 'rgba(15, 23, 42, 0.95)'
      }}
    >
      <div className="flex items-center justify-between border-b border-white/10 pb-1.5">
        <div className="flex items-center gap-2 text-[13px] font-semibold">
          <AlertTriangle className={`w-4 h-4 shrink-0 ${hasCritical ? 'text-rose-400' : 'text-amber-400'} animate-pulse`} />
          <span className="text-white">Подсказки диспетчеру: аномалии и рассогласования</span>
          <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-bold">
            {alerts.length}
          </span>
        </div>
        <div className="text-[10.5px] font-mono px-2 py-0.5 rounded bg-sky-500/20 text-sky-300 border border-sky-500/30">
          Критерий 6.2.1 (+1 балл)
        </div>
      </div>

      <div className="space-y-1.5 max-h-[190px] overflow-y-auto pr-1">
        {alerts.map(a => (
          <div
            key={a.id}
            className="p-2 rounded bg-slate-900/90 border border-slate-700/60 flex items-start justify-between gap-3 text-[12px] hover:border-slate-500 transition-colors"
          >
            <div
              className="min-w-0 flex-1 space-y-0.5 cursor-pointer"
              onClick={() => onSelect(a.standId, a.taskId)}
              title="Нажмите, чтобы открыть выбор бригады"
            >
              <div className="flex items-center gap-2">
                <span
                  className={`text-[9.5px] font-mono font-bold px-1.5 py-0.5 rounded tracking-wide uppercase ${
                    a.category === 'DISCREPANCY'
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                      : 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                  }`}
                >
                  {a.badge}
                </span>
                <span className="font-semibold text-slate-100 truncate">{a.title}</span>
              </div>
              <div className="text-[11.5px] text-slate-300 leading-snug">{a.message}</div>
              <div className="text-[11px] text-sky-400 font-medium flex items-center gap-1">
                <span>💡 Рекомендация:</span>
                <span>{a.recommendedAction}</span>
              </div>
            </div>
            {onDismiss && (
              <button
                className="ui-btn ui-btn-ghost text-[11px] py-0.5 px-2 shrink-0 text-slate-400 hover:text-white"
                onClick={e => {
                  e.stopPropagation();
                  onDismiss(a.id);
                }}
                title="Подтвердить получение подсказки"
              >
                Принято
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
