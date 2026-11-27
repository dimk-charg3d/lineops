/** Красное предупреждение диспетчеру и начальнику смены: кто сейчас не успевает к борту, срочные сверху */
import React from 'react';
import { AlertTriangle } from 'lucide-react';
import type { SlaRisk } from '../services/slaRisk';

const SHOWN = 4;

function riskText(r: SlaRisk): string {
  const left = r.slaLeftMin > 0 ? `до срока ${r.slaLeftMin.toFixed(1)} мин` : `срок прошёл ${(-r.slaLeftMin).toFixed(1)} мин назад`;
  const etaText = r.etaLeftMin === null ? `инженер не назначен, ${left}` : `прибытие через ${r.etaLeftMin.toFixed(1)} мин, ${left}`;
  if (r.alternativeWorkerName) {
    const margin = r.alternativeMarginMin != null && r.alternativeMarginMin > 0 ? ` (запас ${r.alternativeMarginMin.toFixed(1)} мин)` : '';
    return `${etaText} · Решение: ${r.alternativeWorkerName}${margin}`;
  }
  return etaText;
}

export const SlaRiskBanner: React.FC<{ risks: SlaRisk[]; onSelect: (standId: string, taskId?: string) => void; className?: string }> = ({ risks, onSelect, className }) => {
  if (risks.length === 0) return null;
  return (
    <div role="alert" className={`ui-panel z-30 w-[560px] max-w-[calc(100%-24px)] px-3 py-2 space-y-1 ${className || 'absolute top-14 left-1/2 -translate-x-1/2'}`} style={{ borderColor: 'var(--danger)' }}>
      <div className="flex items-center gap-2 text-[13px] font-semibold" style={{ color: 'var(--danger)' }}>
        <AlertTriangle className="w-4 h-4 shrink-0" />
        Не успеваем к норме прибытия: {risks.length}
      </div>
      {risks.slice(0, SHOWN).map(r => (
        <button key={r.taskId} className="w-full flex items-baseline gap-2 text-left text-[12.5px] cursor-pointer" onClick={() => onSelect(r.standId, r.taskId)} title={r.defectLabel}>
          {r.priority === 'AOG' && <span className="font-semibold" style={{ color: 'var(--danger)' }}>AOG</span>}
          <span className="font-medium shrink-0">{r.standLabel}</span>
          <span className="min-w-0 truncate" style={{ color: 'var(--text-2)' }}>{riskText(r)}</span>
        </button>
      ))}
      {risks.length > SHOWN && <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>И ещё {risks.length - SHOWN}: все во вкладке «Вызовы»</div>}
    </div>
  );
};
