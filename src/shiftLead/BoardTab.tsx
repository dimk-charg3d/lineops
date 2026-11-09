/**
 * Решения по вызовам: все открытые вызовы одной таблицей, сверху — те, что не успевают.
 * Строка: кто едет, сколько до срока, кто поедет вместо него. По клику — разбор:
 * назначенные, свободные по времени прибытия, занятые с этапом работ и причиной,
 * почему их можно или нельзя снять. Данные считает ядро (services/decisionBoard).
 */
import React, { useState } from 'react';
import { ChevronDown, ChevronRight, MapPin, Scale } from 'lucide-react';
import type { EngineState } from '../engine/types';
import type { EngineCommand } from '../engine/ShiftEngine';
import type { BoardOption, BoardRisk, BoardRow } from '../services/decisionBoard';
import type { MapFocus } from './focus';
import { PRIORITY_LABEL } from './labels';
import { Panel, Stat } from './ui';

const fmtMin = (min: number) => `${Math.round(min * 10) / 10} мин`.replace('.', ',');
const shortStand = (label: string) => label.replace(/^Стоянка\s*/i, '');

const RISK: Record<BoardRisk, { label: string; color: string; tag: string }> = {
  LATE: { label: 'не успевает', color: 'var(--danger)', tag: 'ui-tag-danger' },
  TIGHT: { label: 'впритык', color: 'var(--warn)', tag: 'ui-tag-warn' },
  OK: { label: 'успевает', color: 'var(--ok)', tag: 'ui-tag-ok' },
  ON_SITE: { label: 'у борта', color: 'var(--text-2)', tag: '' },
  PAUSED: { label: 'пауза', color: 'var(--text-3)', tag: '' }
};

const KIND_LABEL: Record<BoardOption['kind'], string> = { ASSIGNED: 'назначен', FREE: 'свободен', BUSY: 'занят' };

const Options: React.FC<{ row: BoardRow }> = ({ row }) => (
  <table className="w-full text-[12px]">
    <thead>
      <tr className="text-left" style={{ color: 'var(--text-3)' }}>
        <th className="py-1 pr-3 font-medium">Инженер</th>
        <th className="py-1 pr-3 font-medium">Сейчас</th>
        <th className="py-1 pr-3 font-medium">У борта через</th>
        <th className="py-1 font-medium">Почему</th>
      </tr>
    </thead>
    <tbody>
      {row.options.map(o => (
        <tr key={o.workerId} className="border-t align-top" style={{ borderColor: 'var(--border)', ...(o.kind === 'ASSIGNED' ? { background: 'var(--accent-soft)' } : {}) }}>
          <td className="py-1 pr-3 whitespace-nowrap">{o.name} <span className="num" style={{ color: 'var(--text-3)' }}>{o.category}</span></td>
          <td className="py-1 pr-3 whitespace-nowrap" style={{ color: 'var(--text-2)' }}>{KIND_LABEL[o.kind]}</td>
          <td className="py-1 pr-3 num whitespace-nowrap">{o.etaMin != null ? fmtMin(o.etaMin) : '—'}</td>
          <td className="py-1" style={{ color: o.usable ? 'var(--text)' : 'var(--text-3)' }}>{o.note}</td>
        </tr>
      ))}
      {row.options.length === 0 && (
        <tr><td colSpan={4} className="py-1.5" style={{ color: 'var(--text-3)' }}>Свободных с допуском нет, снять некого.</td></tr>
      )}
    </tbody>
  </table>
);

const Row: React.FC<{
  row: BoardRow; open: boolean; onToggle: () => void; onMap: (f: MapFocus) => void; send: (cmd: EngineCommand) => void;
}> = ({ row, open, onToggle, onMap, send }) => {
  const risk = RISK[row.risk];
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <>
      <tr className="border-t cursor-pointer hover:bg-[var(--surface-2)] align-top" style={{ borderColor: 'var(--border)' }} onClick={onToggle}>
        <td className="py-1.5 pl-1 pr-2 num" style={{ color: 'var(--text-3)' }}><span className="inline-flex items-center gap-1"><Chevron className="w-3.5 h-3.5" />{row.rank}</span></td>
        <td className="py-1.5 pr-3">
          <div className="whitespace-nowrap"><b className="num">{row.taskId}</b> · {shortStand(row.standLabel)}</div>
          <div className="text-[11.5px] truncate max-w-[220px]" style={{ color: 'var(--text-3)' }} title={`${row.aircraftType} · ${row.defectLabel}`}>{row.aircraftType} · {row.defectLabel}</div>
        </td>
        <td className="py-1.5 pr-3"><span className={`ui-tag ${row.priority === 'AOG' ? 'ui-tag-danger' : row.priority === 'URGENT' ? 'ui-tag-warn' : ''}`}>{PRIORITY_LABEL[row.priority]}</span></td>
        <td className="py-1.5 pr-3 num whitespace-nowrap" style={{ color: row.slaLeftMin != null && row.slaLeftMin <= 0 ? 'var(--danger)' : undefined }}>
          {row.slaLeftMin == null ? '—' : row.slaLeftMin <= 0 ? `сорван на ${fmtMin(-row.slaLeftMin)}` : fmtMin(row.slaLeftMin)}
        </td>
        <td className="py-1.5 pr-3">
          <div>{row.crew.length ? row.crew.join(', ') : <span style={{ color: 'var(--text-3)' }}>—</span>}</div>
          <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>{row.stage}</div>
        </td>
        <td className="py-1.5 pr-3 num whitespace-nowrap">{row.etaMin != null ? fmtMin(row.etaMin) : '—'}</td>
        <td className="py-1.5 pr-3">
          {row.backup
            ? <><div className="whitespace-nowrap">{row.backup.name}{row.backup.etaMin != null && <span className="num"> — {fmtMin(row.backup.etaMin)}</span>}</div>
                {row.backup.kind === 'BUSY' && <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>{row.backup.note}</div>}</>
            : <span style={{ color: 'var(--text-3)' }}>{row.risk === 'ON_SITE' || row.risk === 'PAUSED' ? '—' : 'нет'}</span>}
        </td>
        <td className="py-1.5 pr-1">
          <span className={`ui-tag ${risk.tag} whitespace-nowrap`}>{risk.label}{row.risk === 'LATE' && row.lateMin > 0 ? ` +${fmtMin(row.lateMin)}` : ''}</span>
        </td>
      </tr>
      {open && (
        <tr style={{ background: 'var(--surface-2)' }}>
          <td />
          <td colSpan={7} className="pb-3 pt-1 pr-2">
            <div className="text-[12.5px] mb-1.5 flex items-start gap-2">
              <span className="flex-1" style={{ color: risk.color === 'var(--ok)' ? 'var(--text)' : risk.color }}>{row.why}</span>
              <button className="ui-btn ui-btn-sm shrink-0" onClick={e => { e.stopPropagation(); onMap({ taskId: row.taskId, standId: row.standId }); }}>
                <MapPin className="w-3.5 h-3.5" /> На карте
              </button>
            </div>
            {row.cascade && (
              <div className="ui-card p-2 mb-2 text-[12.5px] space-y-1.5" style={{ borderColor: 'var(--danger)' }} onClick={e => e.stopPropagation()}>
                <div>Снять <b>{row.cascade.workerName}</b> с вызова {row.cascade.lowTaskId} ({shortStand(row.cascade.lowStandLabel)}, {row.cascade.repairStarted ? 'ремонт начат, ' : ''}выполнено {row.cascade.progressPct}%)? У борта через {fmtMin(row.cascade.etaMinutes)}.</div>
                <div className="flex gap-1.5">
                  <button className="ui-btn ui-btn-sm ui-btn-danger" onClick={() => send({ type: 'CASCADE_DECISION', taskId: row.taskId, workerId: row.cascade!.workerId, approve: true })}>Снять</button>
                  <button className="ui-btn ui-btn-sm" onClick={() => send({ type: 'CASCADE_DECISION', taskId: row.taskId, workerId: row.cascade!.workerId, approve: false })}>Не снимать</button>
                </div>
              </div>
            )}
            <Options row={row} />
          </td>
        </tr>
      )}
    </>
  );
};

export const BoardTab: React.FC<{ state: EngineState; onMap: (f: MapFocus) => void; send: (cmd: EngineCommand) => void }> = ({ state, onMap, send }) => {
  const board = state.decisionBoard;
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const toggle = (id: string) => setOpen(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const rows = board?.rows ?? [];
  const onSite = rows.filter(r => r.risk === 'ON_SITE').length;

  return (
    <div className="space-y-3">
      <div className="ui-panel px-3.5 py-3 grid grid-cols-2 md:grid-cols-5 gap-3">
        <Stat value={rows.length} label="Открытых вызовов" />
        <Stat value={board?.late ?? 0} label="Не успевают" tone={board?.late ? 'danger' : undefined} />
        <Stat value={board?.tight ?? 0} label="Впритык" tone={board?.tight ? 'warn' : undefined} />
        <Stat value={onSite} label="Бригада у борта" />
        <Stat value={board?.paused ?? 0} label="На паузе" />
      </div>
      <Panel title="Решения по вызовам" icon={<Scale />} count={rows.length} tone={board?.late ? 'danger' : undefined}
        right={<span className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>сверху — кто не успевает; строка раскрывает разбор</span>}>
        {rows.length === 0 ? (
          <div className="text-[12.5px] py-6 text-center" style={{ color: 'var(--text-3)' }}>Открытых вызовов нет.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead>
                <tr className="text-left" style={{ color: 'var(--text-3)' }}>
                  <th className="py-1 pl-1 pr-2 font-medium">#</th>
                  <th className="py-1 pr-3 font-medium">Вызов</th>
                  <th className="py-1 pr-3 font-medium">Приоритет</th>
                  <th className="py-1 pr-3 font-medium">До срока</th>
                  <th className="py-1 pr-3 font-medium">Кто едет</th>
                  <th className="py-1 pr-3 font-medium">Прибудет</th>
                  <th className="py-1 pr-3 font-medium">Запасной вариант</th>
                  <th className="py-1 pr-1 font-medium">Риск</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => <Row key={r.taskId} row={r} open={open.has(r.taskId)} onToggle={() => toggle(r.taskId)} onMap={onMap} send={send} />)}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
};
