/**
 * Действующая ЧС поверх карты: что, где, сколько идёт, перекличка (в укрытии / в пути /
 * не отвечает) и отбой. Список не отвечающих — первым: их ищут по последней точке.
 */
import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Crosshair, ShieldCheck, Siren, Smartphone } from 'lucide-react';
import type { Emergency, Worker } from '../types';
import { EMERGENCY_ACK_SEC, rollSummary, zoneLabel } from '../services/emergency';
import { formatSimClock } from '../utils/time';

const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

export const EmergencyBanner: React.FC<{
  emergency: Emergency;
  simClockSec: number;
  shiftStartHour?: number;
  workers: Worker[];
  onClear: () => void;
  /** Показать сотрудника на карте */
  onLocate?: (worker: Worker) => void;
}> = ({ emergency: e, simClockSec, shiftStartHour, workers, onClear, onLocate }) => {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const sum = rollSummary(e);
  const since = simClockSec - e.declaredSimSec;
  const late = (r: Emergency['roll'][number]) => r.phone && r.state !== 'SHELTERED' && r.ackSimSec == null && since > EMERGENCY_ACK_SEC;
  const noAnswer = e.roll.filter(late).length;
  const rank = (r: Emergency['roll'][number]) => (late(r) ? 0 : r.state === 'SHELTERED' ? 2 : 1);
  const rows = [...e.roll].sort((a, b) => rank(a) - rank(b) || a.workerName.localeCompare(b.workerName, 'ru'));
  const byId = new Map(workers.map(w => [w.id, w]));

  return (
    <div role="alert" className="ui-panel absolute top-14 left-1/2 -translate-x-1/2 z-30 w-[600px] max-w-[calc(100%-24px)] p-0 overflow-hidden" style={{ borderColor: 'var(--danger)', boxShadow: 'var(--shadow)' }} onMouseDown={ev => ev.stopPropagation()}>
      <div className="flex items-center gap-3 px-3 py-2" style={{ background: 'var(--danger-soft)' }}>
        <Siren className="w-5 h-5 shrink-0 animate-pulse" style={{ color: 'var(--danger)' }} />
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] font-bold truncate" style={{ color: 'var(--danger)' }}>
            ЧС · {e.label} · {zoneLabel(e.zone)}
          </div>
          <div className="text-[12px] truncate" style={{ color: 'var(--text-2)' }}>
            {e.reason ? `${e.reason} · ` : ''}с {formatSimClock(e.declaredSimSec, shiftStartHour)}, идёт <span className="num">{mmss(since)}</span>
            {e.heldTasks ? ` · вызовов на паузе: ${e.heldTasks}` : ''}
          </div>
        </div>
        {confirm ? (
          <div className="flex items-center gap-1.5 shrink-0">
            <button className="ui-btn ui-btn-sm" onClick={() => setConfirm(false)}>Нет</button>
            <button className="ui-btn ui-btn-sm ui-btn-primary" onClick={() => { setConfirm(false); onClear(); }}>Да, отбой</button>
          </div>
        ) : (
          <button className="ui-btn ui-btn-sm shrink-0" onClick={() => setConfirm(true)}><ShieldCheck className="w-4 h-4" /> Отбой</button>
        )}
      </div>

      <button className="w-full flex items-center gap-3 px-3 py-2 text-[13px] text-left hover:bg-[var(--surface-2)]" onClick={() => setOpen(v => !v)} aria-expanded={open}>
        <span>В укрытии <b className="num" style={{ color: 'var(--ok)' }}>{sum.sheltered}</b> из <b className="num">{sum.total}</b></span>
        {sum.enRoute > 0 && <span style={{ color: 'var(--text-2)' }}>в пути <b className="num">{sum.enRoute - noAnswer}</b></span>}
        {noAnswer > 0 && <span style={{ color: 'var(--danger)' }}>не отвечают <b className="num">{noAnswer}</b></span>}
        {e.allShelteredSimSec != null && (
          <span style={{ color: 'var(--ok)' }}>все в укрытии за <span className="num">{mmss(e.allShelteredSimSec - e.declaredSimSec)}</span></span>
        )}
        <span className="ml-auto flex items-center gap-1" style={{ color: 'var(--text-3)' }}>Перекличка {open ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}</span>
      </button>

      {open && (
        <div className="max-h-[260px] overflow-y-auto border-t" style={{ borderColor: 'var(--border)' }}>
          {rows.length === 0 && <div className="px-3 py-2 text-[12.5px]" style={{ color: 'var(--text-3)' }}>В зоне никого не было</div>}
          {rows.map(r => {
            const w = byId.get(r.workerId);
            const isLate = late(r);
            const state = r.state === 'SHELTERED'
              ? { text: `в укрытии${r.shelteredSimSec != null ? ` · ${mmss(r.shelteredSimSec - e.declaredSimSec)}` : ''}`, color: 'var(--ok)' }
              : isLate
                ? { text: 'не отвечает', color: 'var(--danger)' }
                : { text: r.ackSimSec != null ? 'принял, идёт' : 'идёт', color: 'var(--text-2)' };
            return (
              <div key={r.workerId} className="flex items-center gap-2 px-3 py-1.5 text-[12.5px]">
                <span className="flex-1 min-w-0 truncate font-medium">{r.workerName}</span>
                {r.phone && <span title="С телефоном: в укрытии — по своей отметке или GPS"><Smartphone className="w-3.5 h-3.5" style={{ color: 'var(--text-3)' }} /></span>}
                <span className="w-[90px] truncate" style={{ color: 'var(--text-3)' }} title={`Укрытие ${r.shelterLabel}`}>{r.shelterLabel}</span>
                <span className="w-[130px] text-right" style={{ color: state.color }}>{state.text}</span>
                {onLocate && w && (
                  <button className="ui-btn ui-btn-sm" title="Показать на карте" aria-label={`Показать ${r.workerName} на карте`} onClick={() => onLocate(w)}><Crosshair className="w-3.5 h-3.5" /></button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
