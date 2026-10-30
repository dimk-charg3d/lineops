/** Строка каталога неисправностей: название, глава ATA, приоритет, бригада; у выбранной — подробности */
import React from 'react';
import type { FaultType } from '../../constants';
import { ATA_CHAPTER_NAMES, MEL_INTERVAL_LABEL, VEHICLE_KIND_LABELS } from '../../constants';
import { simulatedWorkSec } from '../../services/regulation';
import { crewText, crewCodes, PRIORITY_HINT } from './helpers';
import type { PanelModel } from './model';

export function renderFaultRow(m: PanelModel, f: FaultType) {
  const { faultId, setFaultId } = m;
  const isSel = f.id === faultId;
  return (
    <button
      key={f.id}
      type="button"
      onClick={() => setFaultId(isSel ? '' : f.id)}
      className="w-full text-left px-2 py-1.5 border-b cursor-pointer transition-colors hover:bg-[var(--surface-2)]"
      style={isSel ? { borderColor: 'var(--border)', background: 'var(--accent-soft)', boxShadow: 'inset 2px 0 0 var(--accent)' } : { borderColor: 'var(--border)' }}
      aria-pressed={isSel}
    >
      <div className="flex items-center gap-1.5">
        <span className="text-[12.5px] font-medium flex-1 min-w-0 truncate" title={f.name}>{f.name}</span>
        <span className="ui-tag num shrink-0" title={ATA_CHAPTER_NAMES[f.ata]}>ATA {f.ata}</span>
        {f.priority !== 'URGENT' && (
          <span className="ui-tag shrink-0" title={f.priority === 'AOG' ? 'Часто приводит к AOG: галочку ставит диспетчер' : PRIORITY_HINT[f.priority]}>{f.priority === 'AOG' ? 'часто AOG' : f.priority}</span>
        )}
        <span className="ui-tag num shrink-0" title={`Бригада: ${crewText(f.requiredCrew)}`}>{crewCodes(f.requiredCrew)}</span>
      </div>
      {isSel && (
        <div className="mt-1.5 text-[11.5px] leading-snug space-y-0.5" style={{ color: 'var(--text-2)' }}>
          <div>Бригада: {crewText(f.requiredCrew)} · {f.specialization}</div>
          <div>Спецтехника: {f.requiredVehicle ? VEHICLE_KIND_LABELS[f.requiredVehicle] : 'не нужна'} · работы ~{Math.max(1, Math.round(simulatedWorkSec(f.workSec) / 60))} мин</div>
          <div>{f.priority === 'AOG' ? 'Часто приводит к AOG — отметьте ниже, если борт не может вылететь' : PRIORITY_HINT[f.priority]}{f.mel ? ` · MEL кат. ${f.mel} (${MEL_INTERVAL_LABEL[f.mel]})` : ''}</div>
        </div>
      )}
    </button>
  );
}
