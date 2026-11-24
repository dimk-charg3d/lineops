/**
 * ============================================================================
 * РЕШЕНИЯ И РАЗБОР ВЫЗОВОВ (ЕДИНЫЙ КОМАНДНЫЙ ЦЕНТР ЯДРА)
 * ----------------------------------------------------------------------------
 * Объединённый раздел кабинета начальника смены:
 * 1. Сводная таблица всех решений алгоритма по вызовам с оценкой рисков SLA
 *    (не успевает, впритык, бригада у борта, запасные варианты, каскадные снятия).
 * 2. Детальный разбор любого выбранного вызова:
 *    - Почему выбран назначенный исполнитель (система vs «на глаз», аудит);
 *    - Матрица кандидатов по категориям B1/B2/A (годятся, заняты, недопущены);
 *    - Оперативное вмешательство: изменение состава бригады, пересборка,
 *      ручное назначение/снятие, смена приоритета (AOG/URGENT/ROUTINE).
 * 3. Оперативный журнал смены с фильтрами по командам, решениям и отклонённым.
 * ============================================================================
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Scale,
  Bug,
  History,
  Search,
  MapPin,
  ChevronRight,
  ChevronDown,
  AlertTriangle,
  CheckCircle,
  Clock,
  Users,
  ShieldAlert,
  ArrowRight,
  Lock,
  Download,
  FileCheck,
  CheckCircle2,
  Table
} from 'lucide-react';
import type { EngineState, EngineCommand } from '../engine/ShiftEngine';
import type { OtoTask } from '../types';
import type { TimelineRow } from '../services/serverLink';
import type { BoardOption, BoardRisk, BoardRow } from '../services/decisionBoard';
import type { MapFocus } from './focus';
import { explainCandidates } from '../services/candidateExplain';
import { shortStand } from '../components/panel/helpers';
import { formatSimClock } from '../utils/time';
import { Panel, Stat, Inset } from './ui';
import { PRIORITY_LABEL, TASK_STATUS_LABEL, workerStatusLabel } from './labels';
import { buildTechLog, techLogToCsv, TechLogEntry, logClock, TECH_LOG_STATUS_LABEL } from '../services/techLog';
import { detectDispatcherAlerts } from '../services/dispatcherAlerts';
import { loadStoredOperatorProfile, loadStoredPartnerProfile } from '../services/operatorProfile';
import { CandidateMatrixModal } from './CandidateMatrixModal';

export interface BoardTabProps {
  state: EngineState;
  stands: { id: string; label: string; aircraftType: string }[];
  timeline: TimelineRow[];
  loading: boolean;
  onRefresh: () => void;
  initialTaskId?: string | null;
  onMap: (f: MapFocus) => void;
  send: (cmd: EngineCommand) => void;
}

type RightPaneMode = 'DEBUG' | 'JOURNAL';
type JournalFilter = 'ALL' | 'COMMAND' | 'DECISION' | 'REJECTED';

const JOURNAL_LABEL: Record<JournalFilter, string> = {
  ALL: 'Всё',
  COMMAND: 'Команды',
  DECISION: 'Решения',
  REJECTED: 'Отклонённые'
};

const RISK: Record<BoardRisk, { label: string; color: string; tag: string }> = {
  LATE: { label: 'не успевает', color: 'var(--danger)', tag: 'ui-tag-danger' },
  TIGHT: { label: 'впритык', color: 'var(--warn)', tag: 'ui-tag-warn' },
  OK: { label: 'успевает', color: 'var(--ok)', tag: 'ui-tag-ok' },
  ON_SITE: { label: 'у борта', color: 'var(--text-2)', tag: '' },
  PAUSED: { label: 'пауза', color: 'var(--text-3)', tag: '' }
};

const KIND_LABEL: Record<BoardOption['kind'], string> = {
  ASSIGNED: 'назначен',
  FREE: 'свободен',
  BUSY: 'занят'
};

const fmtMin = (min: number | null | undefined) => (min == null ? '—' : `${Math.round(min * 10) / 10} мин`.replace('.', ','));
const fmtNum = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v * 10) / 10}`.replace('.', ','));

/** Карточка ключевого показателя вызова */
const Fact: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="rounded-lg px-2.5 py-1.5 min-w-0 border" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
    <div className="text-[13px]" style={{ color: 'var(--text-3)' }}>{label}</div>
    <div className="num text-[15.5px] font-semibold mt-0.5 truncate">{children}</div>
  </div>
);

export const BoardTab: React.FC<BoardTabProps> = ({
  state,
  stands,
  timeline,
  loading,
  onRefresh,
  initialTaskId,
  onMap,
  send
}) => {
  const board = state.decisionBoard;
  const rows = board?.rows ?? [];

  // Фиксация порядка строк при наведении курсора:
  // чтобы при ежесекундном пересчете рисков ядром строки не скакали под мышью
  const [isHovered, setIsHovered] = useState(false);
  const frozenOrderRef = useRef<string[]>([]);

  useEffect(() => {
    if (!isHovered) {
      frozenOrderRef.current = rows.map(r => r.taskId);
    }
  }, [rows, isHovered]);

  const displayRows = useMemo(() => {
    if (!isHovered || frozenOrderRef.current.length === 0) {
      return rows;
    }
    const rowMap = new Map(rows.map(r => [r.taskId, r]));
    const ordered: BoardRow[] = [];
    for (const id of frozenOrderRef.current) {
      const r = rowMap.get(id);
      if (r) {
        ordered.push(r);
        rowMap.delete(id);
      }
    }
    for (const r of rowMap.values()) {
      ordered.push(r);
    }
    return ordered;
  }, [rows, isHovered]);

  // Все вызовы смены (для выбора в разборе)
  const allTasks = useMemo(() => {
    return [...state.tasks, ...state.allHistoricalTasks.filter(t => !state.tasks.some(x => x.id === t.id))];
  }, [state.tasks, state.allHistoricalTasks]);

  // Выбранный для разбора вызов
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(() => {
    return initialTaskId ?? rows[0]?.taskId ?? state.tasks[0]?.id ?? null;
  });

  useEffect(() => {
    if (initialTaskId) setSelectedTaskId(initialTaskId);
  }, [initialTaskId]);

  const selected = useMemo(() => {
    if (!selectedTaskId) return state.tasks[0] ?? allTasks[0] ?? null;
    return allTasks.find(t => t.id === selectedTaskId) ?? state.tasks[0] ?? allTasks[0] ?? null;
  }, [selectedTaskId, allTasks, state.tasks]);

  // Переключение режима правой панели (Разбор вызова vs Журнал смены)
  const [rightMode, setRightMode] = useState<RightPaneMode>('DEBUG');
  const [showMatrixModal, setShowMatrixModal] = useState(false);

  // Фильтры журнала
  const [journalFilter, setJournalFilter] = useState<JournalFilter>('ALL');
  const [journalQuery, setJournalQuery] = useState('');
  const [journalSource, setJournalSource] = useState<'TECH_LOG' | 'SERVER_EVENTS'>('TECH_LOG');
  const [techLogFilter, setTechLogFilter] = useState<'ALL' | 'CRS' | 'ISSUES'>('ALL');
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  // Состояние редактирования бригады для выбранного вызова
  const [crewDraft, setCrewDraft] = useState<Record<string, number>>({ B1: 0, B2: 0, A: 0 });
  const [rebuild, setRebuild] = useState(false);
  const [assignId, setAssignId] = useState('');
  const [cancelWhy, setCancelWhy] = useState('');

  const slots = selected?.requiredCrew?.length
    ? selected.requiredCrew
    : selected ? [{ categoryCode: selected.categoryCode, count: 1 }] : [];

  useEffect(() => {
    const next: Record<string, number> = { B1: 0, B2: 0, A: 0 };
    for (const s of slots) next[s.categoryCode] = s.count;
    setCrewDraft(next);
    setRebuild(false);
    setAssignId('');
    setCancelWhy('');
  }, [selected?.id, selected?.requiredCrew]); // eslint-disable-line react-hooks/exhaustive-deps

  const stand = selected ? stands.find(s => s.id === selected.standId) : undefined;
  const stat = selected ? state.dispatchStats.find(s => s.taskId === selected.id) : undefined;

  const explanations = selected && stand
    ? slots.map(slot => ({
        slot,
        ...explainCandidates({
          catCode: slot.categoryCode,
          stand,
          workers: state.workers,
          tasks: state.tasks,
          simClockSec: state.simClockSec
        })
      }))
    : [];

  const workerById = useMemo(() => new Map(state.workers.map(w => [w.id, w])), [state.workers]);
  const freeWorkers = state.workers.filter(w => !w.offShift && (w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING'));
  const canEdit = !!selected && selected.status !== 'COMPLETED' && !selected.cancelledAtSimSec;
  const totalDraft = Object.values(crewDraft).reduce((n, v) => n + v, 0);

  // Фильтрация записей журнала
  const journalRows = useMemo(() => {
    const q = journalQuery.trim().toLowerCase();
    return timeline.filter(r => {
      if (journalFilter === 'COMMAND' && r.kind !== 'command') return false;
      if (journalFilter === 'DECISION' && r.kind !== 'decision') return false;
      if (journalFilter === 'REJECTED' && r.type !== 'command_rejected') return false;
      if (q && !`${r.summary} ${r.actor ?? ''} ${r.type} ${r.device ? `#${r.device}` : ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [timeline, journalFilter, journalQuery]);

  const effectiveOperators = useMemo(() => {
    const base = { ...(state.shiftOperators ?? {}) };
    const lead = loadStoredOperatorProfile('SHIFT_LEAD');
    if (lead && !base.shiftLead) {
      base.shiftLead = { ...lead, role: 'SHIFT_LEAD' };
    }
    const disp = loadStoredOperatorProfile('DISPATCHER');
    if (disp && !base.dispatcher) {
      base.dispatcher = { ...disp, role: 'DISPATCHER' };
    }
    const partner = loadStoredPartnerProfile();
    if (partner) {
      if (partner.role === 'SHIFT_LEAD' && !base.shiftLead) {
        base.shiftLead = { ...partner, role: 'SHIFT_LEAD' };
      } else if (partner.role === 'DISPATCHER' && !base.dispatcher) {
        base.dispatcher = { ...partner, role: 'DISPATCHER' };
      }
    }
    return base;
  }, [state.shiftOperators]);

  const alerts = useMemo(() => {
    return detectDispatcherAlerts(state.tasks, state.workers, stands as any, state.simClockSec);
  }, [state.tasks, state.workers, stands, state.simClockSec]);

  const techLogEntries = useMemo(() => {
    return buildTechLog(
      allTasks,
      state.notifications,
      new Set(state.tasks.map(t => t.id)),
      {
        shiftLeadName: effectiveOperators.shiftLead?.shortName,
        shiftLeadTabNo: effectiveOperators.shiftLead?.tabNo,
        dispatcherName: effectiveOperators.dispatcher?.shortName,
        dispatcherTabNo: effectiveOperators.dispatcher?.tabNo,
        dispatcherAlerts: alerts
      }
    );
  }, [allTasks, state.notifications, state.tasks, effectiveOperators, alerts]);

  const filteredTechLog = useMemo(() => {
    const q = journalQuery.trim().toLowerCase();
    return techLogEntries.filter(e => {
      if (techLogFilter === 'CRS' && !e.crs) return false;
      if (techLogFilter === 'ISSUES' && !e.cancelled && (e.withinSla ?? true) && !e.events.some(x => x.text.includes('снят') || x.text.includes('отказ') || x.text.includes('Отклонено'))) return false;
      if (q) {
        const hay = `${e.recordNo} ${e.registration} ${e.stand} ${e.defect} ${e.crs?.code ?? ''} ${e.crew.map(c => c.name).join(' ')} ${e.events.map(ev => ev.text).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [techLogEntries, techLogFilter, journalQuery]);

  const handleExportCsv = () => {
    const blob = new Blob(['\ufeff' + techLogToCsv(techLogEntries)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tech-log-svo-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const onSiteCount = rows.filter(r => r.risk === 'ON_SITE').length;
  const escalatedCount = state.tasks.filter(x => x.escalation && x.status !== 'COMPLETED').length;

  return (
    <div className="space-y-3">
      {/* Сводные показатели раздела Решений и Разбора */}
      <div className="ui-panel px-3.5 py-3 grid grid-cols-2 md:grid-cols-6 gap-3">
        <Stat value={rows.length} label="Открытых вызовов" />
        <Stat value={board?.late ?? 0} label="Не успевают" tone={board?.late ? 'danger' : undefined} />
        <Stat value={board?.tight ?? 0} label="Впритык" tone={board?.tight ? 'warn' : undefined} />
        <Stat value={onSiteCount} label="Бригада у борта" />
        <Stat value={board?.paused ?? 0} label="На паузе" />
        <Stat value={escalatedCount} label="Эскалации" tone={escalatedCount ? 'warn' : undefined} />
      </div>

      {/* Двухпанельный командный центр */}
      <div className="grid gap-3 grid-cols-1 lg:grid-cols-12">
        {/* Левая панель: Таблица решений алгоритма по вызовам */}
        <div className="lg:col-span-7 space-y-3">
          <Panel
            title="Решения по вызовам"
            icon={<Scale className="w-4 h-4" />}
            count={displayRows.length}
            tone={board?.late ? 'danger' : undefined}
            right={isHovered ? (
              <span className="text-[12px] font-mono flex items-center gap-1" style={{ color: 'var(--accent)' }}>
                <Lock className="w-3 h-3" />
                <span>порядок зафиксирован</span>
              </span>
            ) : undefined}
          >
            {displayRows.length === 0 ? (
              <div className="text-[14px] py-6 text-center" style={{ color: 'var(--text-3)' }}>
                Открытых вызовов нет
              </div>
            ) : (
              <div
                className="overflow-x-auto"
                onMouseEnter={() => setIsHovered(true)}
                onMouseLeave={() => setIsHovered(false)}
              >
                <table className="w-full text-[14px]">
                  <thead>
                    <tr className="text-left border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-3)' }}>
                      <th className="py-2 pl-1 pr-2 font-medium">#</th>
                      <th className="py-2 pr-2.5 font-medium">Вызов / Стоянка</th>
                      <th className="py-2 pr-2.5 font-medium">Приоритет</th>
                      <th className="py-2 pr-2.5 font-medium">До срока</th>
                      <th className="py-2 pr-2.5 font-medium">Кто едет</th>
                      <th className="py-2 pr-2.5 font-medium">Прибудет</th>
                      <th className="py-2 pr-2 font-medium">Запасной</th>
                      <th className="py-2 pr-1 font-medium">Риск</th>
                    </tr>
                  </thead>
                  <tbody>
                    {displayRows.map(r => {
                      const isSelected = selected?.id === r.taskId;
                      const risk = RISK[r.risk];
                      return (
                        <React.Fragment key={r.taskId}>
                          <tr
                            className="border-b cursor-pointer transition-colors align-top"
                            style={{
                              borderColor: 'var(--border)',
                              background: isSelected ? 'var(--accent-soft)' : undefined
                            }}
                            onClick={() => setSelectedTaskId(r.taskId)}
                          >
                            <td className="py-2.5 pl-1 pr-2 num font-semibold" style={{ color: 'var(--text-3)' }}>
                              {r.rank}
                            </td>
                            <td className="py-2.5 pr-2.5">
                              <div className="whitespace-nowrap font-medium flex items-center gap-1">
                                <b className="num">{r.taskId}</b> · {shortStand(r.standLabel)}
                                {isSelected && <ArrowRight className="w-3.5 h-3.5 ml-0.5" style={{ color: 'var(--accent)' }} />}
                              </div>
                              <div className="text-[12.5px] truncate max-w-[170px]" style={{ color: 'var(--text-3)' }}>
                                {r.aircraftType} · {r.defectLabel}
                              </div>
                            </td>
                            <td className="py-2.5 pr-2.5 whitespace-nowrap">
                              <span className={`ui-tag ${r.priority === 'AOG' ? 'ui-tag-danger' : r.priority === 'URGENT' ? 'ui-tag-warn' : ''}`}>
                                {PRIORITY_LABEL[r.priority]}
                              </span>
                            </td>
                            <td
                              className="py-2.5 pr-2.5 num whitespace-nowrap font-medium"
                              style={{ color: r.slaLeftMin != null && r.slaLeftMin <= 0 ? 'var(--danger)' : undefined }}
                            >
                              {r.slaLeftMin == null ? '—' : r.slaLeftMin <= 0 ? `-${fmtMin(-r.slaLeftMin)}` : fmtMin(r.slaLeftMin)}
                            </td>
                            <td className="py-2.5 pr-2.5">
                              <div className="whitespace-nowrap font-medium">
                                {r.crew.length ? r.crew.join(', ') : <span style={{ color: 'var(--text-3)' }}>—</span>}
                              </div>
                              <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>
                                {r.stage}
                              </div>
                            </td>
                            <td className="py-2.5 pr-2.5 num whitespace-nowrap">
                              {r.etaMin != null ? fmtMin(r.etaMin) : '—'}
                            </td>
                            <td className="py-2.5 pr-2 text-[13px]">
                              {r.backup ? (
                                <div className="whitespace-nowrap">
                                  {r.backup.name}
                                  {r.backup.etaMin != null && <span className="num font-semibold"> ({fmtMin(r.backup.etaMin)})</span>}
                                </div>
                              ) : (
                                <span style={{ color: 'var(--text-3)' }}>—</span>
                              )}
                            </td>
                            <td className="py-2.5 pr-1 whitespace-nowrap">
                              <span className={`ui-tag ${risk.tag}`}>
                                {risk.label}
                                {r.risk === 'LATE' && r.lateMin > 0 ? ` +${fmtMin(r.lateMin)}` : ''}
                              </span>
                            </td>
                          </tr>

                          {/* Каскадное предложение алгоритма ядра */}
                          {r.cascade && (
                            <tr style={{ background: 'var(--surface-2)' }}>
                              <td />
                              <td colSpan={7} className="p-2 border-b" style={{ borderColor: 'var(--border)' }}>
                                <div className="p-2 rounded border space-y-1.5 text-[12px]" style={{ borderColor: 'var(--danger)' }}>
                                  <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--danger)' }}>
                                    <AlertTriangle className="w-3.5 h-3.5" /> Каскадное переназначение
                                  </div>
                                  <div>
                                    Снять <b>{r.cascade.workerName}</b> с вызова <b>{r.cascade.lowTaskId}</b> ({shortStand(r.cascade.lowStandLabel)},{' '}
                                    {r.cascade.repairStarted ? 'ремонт начат, ' : ''}выполнено {r.cascade.progressPct}%)? Прибудет через{' '}
                                    <span className="num font-bold">{fmtMin(r.cascade.etaMinutes)}</span>.
                                  </div>
                                  <div className="flex gap-2 pt-1">
                                    <button
                                      className="ui-btn ui-btn-sm ui-btn-danger"
                                      onClick={() => send({ type: 'CASCADE_DECISION', taskId: r.taskId, workerId: r.cascade!.workerId, approve: true })}
                                    >
                                      Подтвердить снятие
                                    </button>
                                    <button
                                      className="ui-btn ui-btn-sm"
                                      onClick={() => send({ type: 'CASCADE_DECISION', taskId: r.taskId, workerId: r.cascade!.workerId, approve: false })}
                                    >
                                      Отклонить
                                    </button>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          {/* Панель оперативного управления вызовом */}
          {selected && canEdit && (
            <div className="p-3 rounded-lg border space-y-2.5" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
              <div className="flex items-center justify-between">
                <div className="ui-label font-bold text-[12px]">Ручное вмешательство начальника смены</div>
                <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>
                  Вызов <b className="num text-[var(--text)]">{selected.id}</b> · {shortStand(selected.standLabel)}
                </div>
              </div>

              {/* Изменение состава бригады */}
              <div className="flex flex-wrap items-end gap-2">
                {(['B1', 'B2', 'A'] as const).map(c => (
                  <label key={c} className="text-[13px] font-semibold" style={{ color: 'var(--text-3)' }}>
                    {c}
                    <input
                      className="ui-input num mt-0.5"
                      style={{ width: 56, height: 28 }}
                      type="number"
                      min={0}
                      max={10}
                      value={crewDraft[c] ?? 0}
                      onChange={e => setCrewDraft({ ...crewDraft, [c]: Math.max(0, Math.min(10, Number(e.target.value) || 0)) })}
                    />
                  </label>
                ))}
                <label className="flex items-center gap-1.5 text-[13.5px] pb-1 cursor-pointer">
                  <input type="checkbox" checked={rebuild} onChange={e => setRebuild(e.target.checked)} />
                  пересобрать
                </label>
                <button
                  className="ui-btn ui-btn-sm"
                  disabled={totalDraft === 0}
                  onClick={() =>
                    send({
                      type: 'SET_TASK_REQUIRED_CREW',
                      taskId: selected.id,
                      requiredCrew: (['B1', 'B2', 'A'] as const)
                        .filter(c => (crewDraft[c] ?? 0) > 0)
                        .map(c => ({ categoryCode: c, count: crewDraft[c] })),
                      rebuild,
                      reason: 'решение начальника смены'
                    })
                  }
                >
                  Применить
                </button>
              </div>

              {/* Смена приоритета */}
              <div className="space-y-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-[13px]" style={{ color: 'var(--text-3)' }}>Приоритет:</span>
                  {(['AOG', 'URGENT', 'ROUTINE'] as const).map(p => (
                    <button
                      key={p}
                      title={p === 'AOG' ? 'Только для демо: в реальной эксплуатации произвольная смена статуса AOG строго запрещена регламентом.' : undefined}
                      className={`ui-btn ui-btn-sm ${selected.priority === p ? 'ui-btn-active' : ''}`}
                      onClick={() => send({ type: 'SET_PRIORITY', taskId: selected.id, priority: p, by: 'DISPATCHER' })}
                    >
                      {PRIORITY_LABEL[p]}
                      {p === 'AOG' && <span className="text-[10px] opacity-75 ml-1 font-normal">(демо)</span>}
                    </button>
                  ))}
                </div>
                <div className="text-[11px] leading-tight" style={{ color: 'var(--warn)' }}>
                  ⚠️ Переключение на AOG — только демо-функция (в реальной эксплуатации произвольная установка статуса AOG запрещена регламентом).
                </div>
              </div>

              {/* Ручное назначение свободного */}
              {(selected.status === 'QUEUED' || selected.status === 'DISPATCHED') && (
                <div className="flex items-center gap-2">
                  <select className="ui-input flex-1 text-[13.5px]" value={assignId} onChange={e => setAssignId(e.target.value)}>
                    <option value="">Назначить свободного инженера...</option>
                    {freeWorkers.map(w => (
                      <option key={w.id} value={w.id}>
                        {w.name} · {w.categoryCode}
                      </option>
                    ))}
                  </select>
                  <button
                    className="ui-btn ui-btn-sm"
                    disabled={!assignId}
                    onClick={() => {
                      send({ type: 'MANUAL_ASSIGN', taskId: selected.id, workerId: assignId, reason: 'ручной выбор начальника смены' });
                      setAssignId('');
                    }}
                  >
                    Назначить
                  </button>
                </div>
              )}

              {/* Снятие сотрудников */}
              {selected.crew.length > 0 && (
                <div className="space-y-1">
                  {selected.crew.map(m => (
                    <div key={m.workerId} className="flex items-center justify-between text-[13.5px]">
                      <span>{m.workerName} ({m.categoryCode})</span>
                      <button
                        className="ui-btn ui-btn-sm ui-btn-danger"
                        onClick={() => send({ type: 'UNASSIGN', taskId: selected.id, workerId: m.workerId, reason: 'снят начальником смены' })}
                      >
                        Снять
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Отмена вызова */}
              <div className="flex items-center gap-2 pt-1 border-t" style={{ borderColor: 'var(--border)' }}>
                <input
                  className="ui-input flex-1 text-[13.5px]"
                  value={cancelWhy}
                  onChange={e => setCancelWhy(e.target.value)}
                  placeholder="Причина отмены..."
                />
                <button
                  className="ui-btn ui-btn-sm ui-btn-danger"
                  onClick={() => send({ type: 'CANCEL_CALL', taskId: selected.id, ...(cancelWhy.trim() ? { reason: cancelWhy.trim() } : {}) })}
                >
                  Отменить вызов
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Правая панель: Детальный разбор выбранного вызова или Журнал */}
        <div className="lg:col-span-5 space-y-3">
          <Panel
            title={
              <div className="flex items-center gap-2">
                <button
                  className={`text-[12.5px] font-semibold transition-colors flex items-center gap-1.5 ${rightMode === 'DEBUG' ? 'text-[var(--text)]' : 'text-[var(--text-3)] hover:text-[var(--text)]'}`}
                  onClick={() => setRightMode('DEBUG')}
                >
                  <Bug className="w-3.5 h-3.5" /> Разбор вызова
                </button>
                <span style={{ color: 'var(--border)' }}>|</span>
                <button
                  className={`text-[12.5px] font-semibold transition-colors flex items-center gap-1.5 ${rightMode === 'JOURNAL' ? 'text-[var(--text)]' : 'text-[var(--text-3)] hover:text-[var(--text)]'}`}
                  onClick={() => setRightMode('JOURNAL')}
                >
                  <History className="w-3.5 h-3.5" /> Журнал смены
                </button>
              </div>
            }
            right={
              rightMode === 'DEBUG' ? (
                <select
                  className="ui-input text-[11.5px]"
                  style={{ width: 170 }}
                  value={selected?.id ?? ''}
                  onChange={e => setSelectedTaskId(e.target.value)}
                  aria-label="Выбор вызова для разбора"
                >
                  {allTasks.map(t => (
                    <option key={t.id} value={t.id}>
                      {t.id} · {shortStand(t.standLabel)}
                    </option>
                  ))}
                </select>
              ) : journalSource === 'TECH_LOG' ? (
                <button
                  className="ui-btn ui-btn-sm text-[11.5px] flex items-center gap-1.5"
                  onClick={handleExportCsv}
                >
                  <Download className="w-3.5 h-3.5" /> Экспорт CSV
                </button>
              ) : (
                <button className="ui-btn ui-btn-sm" onClick={onRefresh} disabled={loading}>
                  {loading ? 'Обновление…' : 'Обновить'}
                </button>
              )
            }
          >
            {rightMode === 'JOURNAL' ? (
              /* Вид: Журнал смены */
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <div className="ui-seg flex-1">
                    <button
                      data-active={journalSource === 'TECH_LOG'}
                      onClick={() => setJournalSource('TECH_LOG')}
                      className="flex-1 text-[11px] font-semibold"
                    >
                      Журнал ТО и CRS ({techLogEntries.length})
                    </button>
                    <button
                      data-active={journalSource === 'SERVER_EVENTS'}
                      onClick={() => setJournalSource('SERVER_EVENTS')}
                      className="flex-1 text-[11px] font-semibold"
                    >
                      События сервера ({timeline.length})
                    </button>
                  </div>
                </div>

                {journalSource === 'TECH_LOG' ? (
                  <>
                    <div className="flex items-center gap-2">
                      <div className="ui-seg flex-1">
                        <button data-active={techLogFilter === 'ALL'} onClick={() => setTechLogFilter('ALL')} className="flex-1 text-[11px]">
                          Все ({techLogEntries.length})
                        </button>
                        <button data-active={techLogFilter === 'CRS'} onClick={() => setTechLogFilter('CRS')} className="flex-1 text-[11px]">
                          С допуском CRS ({techLogEntries.filter(e => e.crs).length})
                        </button>
                        <button data-active={techLogFilter === 'ISSUES'} onClick={() => setTechLogFilter('ISSUES')} className="flex-1 text-[11px]">
                          Отказы и SLA
                        </button>
                      </div>
                    </div>

                    <div className="relative">
                      <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-3)' }} />
                      <input
                        className="ui-input text-[12px] w-full"
                        style={{ paddingLeft: 28 }}
                        value={journalQuery}
                        onChange={e => setJournalQuery(e.target.value)}
                        placeholder="Поиск по бортам, дефектам, кодам CRS и событиям..."
                      />
                    </div>

                    {filteredTechLog.length === 0 ? (
                      <div className="text-[12px] py-6 text-center" style={{ color: 'var(--text-3)' }}>
                        Записей в журнале ТО не найдено.
                      </div>
                    ) : (
                      <div className="space-y-2 max-h-[560px] overflow-y-auto pr-1">
                        {filteredTechLog.map(e => {
                          const isExpanded = expandedLogId === e.taskId;
                          const hasIssue = e.cancelled || (e.arrivalMin != null && !e.withinSla);
                          return (
                            <div
                              key={e.taskId}
                              className="rounded-lg p-2.5 text-[12px] border transition-colors space-y-1.5"
                              style={{
                                background: hasIssue ? 'var(--danger-soft)' : 'var(--surface-2)',
                                borderColor: hasIssue ? 'var(--danger)' : 'var(--border)'
                              }}
                            >
                              <div className="flex items-center gap-1.5">
                                <span className="font-mono text-[11px] font-bold" style={{ color: 'var(--accent)' }}>
                                  №{e.recordNo}
                                </span>
                                <span className="font-semibold">{e.registration}</span>
                                <span style={{ color: 'var(--text-3)' }}>· ст. {shortStand(e.stand)}</span>
                                <span className={`ui-tag ${e.priority === 'AOG' ? 'ui-tag-danger' : e.priority === 'URGENT' ? 'ui-tag-warn' : ''}`}>
                                  {e.priority}
                                </span>
                                {e.algoDurationMs != null && (
                                  <span className="ui-tag font-mono text-[10px]" style={{ color: 'var(--accent)' }}>
                                    алгос: {e.algoDurationMs} мс
                                  </span>
                                )}
                                <span className={`ml-auto ui-tag ${e.status === 'CLOSED' ? 'ui-tag-ok' : e.status === 'OPEN' ? 'ui-tag-warn' : e.status === 'CANCELLED' ? 'ui-tag-danger' : 'ui-tag-accent'}`}>
                                  {e.closure === 'DEFERRED' ? 'Отложено по MEL' : e.closure === 'NO_FAULT' ? 'Дефект не подтвердился' : TECH_LOG_STATUS_LABEL[e.status]}
                                </span>
                              </div>

                              <div className="font-medium text-[12px] leading-snug">
                                {e.defect}
                              </div>

                              {e.crs && (
                                <div className="p-2 rounded border space-y-1" style={{ borderColor: 'var(--ok)', background: 'var(--surface-1)' }}>
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="font-mono font-bold text-[11px] text-[var(--accent)]">
                                      {e.crs.code}
                                    </span>
                                    <span className="text-[10px] font-mono" style={{ color: 'var(--text-3)' }}>
                                      хэш: {e.crs.hash} · {logClock(e.crs.atSimSec)}
                                    </span>
                                  </div>
                                  <div className="text-[11px] leading-snug" style={{ color: 'var(--text-2)' }}>
                                    {e.crs.text}
                                  </div>
                                  <div className="text-[10.5px] pt-0.5 border-t flex flex-wrap gap-x-2 gap-y-0.5 items-center" style={{ borderColor: 'var(--border)', color: 'var(--text-3)' }}>
                                    <span>Выпуск: <strong style={{ color: 'var(--text)' }}>{e.crs.name}</strong> [{e.crs.category}]</span>
                                    <span>· Нач. смены: <strong style={{ color: 'var(--text)' }}>{e.crs.shiftLead?.name || 'Начальник смены'}</strong></span>
                                    <span>· Диспетчер: <strong style={{ color: 'var(--text)' }}>{e.crs.dispatcher?.name || 'Диспетчер'}</strong></span>
                                    {e.crs.requiresB1B2Confirmation && (
                                      <span className="ui-tag ui-tag-warn text-[10px] ml-1">Требуется B1/B2 (ФАП-147)</span>
                                    )}
                                  </div>
                                </div>
                              )}

                              {e.cancelled && (
                                <div className="text-[11px] font-medium" style={{ color: 'var(--danger)' }}>
                                  Вызов отменён диспетчерской в {logClock(e.cancelled.atSimSec)}{e.cancelled.reason ? `: ${e.cancelled.reason}` : ''}
                                </div>
                              )}

                              {e.arrivalMin != null && !e.withinSla && (
                                <div className="text-[11px] font-medium" style={{ color: 'var(--danger)' }}>
                                  Превышение норматива 15 мин: прибытие через {e.arrivalMin} мин
                                </div>
                              )}

                              <div className="pt-0.5 flex items-center justify-between">
                                <button
                                  className="text-[11px] font-medium flex items-center gap-1 transition-colors"
                                  style={{ color: 'var(--text-3)' }}
                                  onClick={() => setExpandedLogId(isExpanded ? null : e.taskId)}
                                >
                                  {isExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                                  <span>Хронология событий ({e.events.length})</span>
                                </button>
                                <span className="text-[10.5px] font-mono" style={{ color: 'var(--text-3)' }}>
                                  {e.crew.length > 0 ? e.crew.map(c => `${c.name} (${c.category})`).join(', ') : 'без бригады'}
                                </span>
                              </div>

                              {isExpanded && (
                                <div className="pt-1.5 border-t space-y-1" style={{ borderColor: 'var(--border)' }}>
                                  {e.events.map((ev, idx) => (
                                    <div key={idx} className="flex items-start gap-1.5 text-[11px]">
                                      <span className="font-mono shrink-0" style={{ color: 'var(--text-3)' }}>{logClock(ev.atSimSec)}</span>
                                      <span className="leading-snug" style={{ color: 'var(--text-2)' }}>{ev.text}</span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <div className="flex items-center gap-2">
                      <div className="ui-seg flex-1">
                        {(Object.keys(JOURNAL_LABEL) as JournalFilter[]).map(f => (
                          <button key={f} data-active={journalFilter === f} onClick={() => setJournalFilter(f)} className="flex-1 text-[11px]">
                            {JOURNAL_LABEL[f]}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="relative">
                      <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-3)' }} />
                      <input
                        className="ui-input text-[12px] w-full"
                        style={{ paddingLeft: 28 }}
                        value={journalQuery}
                        onChange={e => setJournalQuery(e.target.value)}
                        placeholder="Поиск по журналу сервера..."
                      />
                    </div>

                    {journalRows.length === 0 ? (
                      <div className="text-[12px] py-6 text-center" style={{ color: 'var(--text-3)' }}>
                        Записей в журнале не найдено.
                      </div>
                    ) : (
                      <div className="space-y-1.5 max-h-[560px] overflow-y-auto pr-1">
                        {journalRows.map(r => {
                          const rejected = r.type === 'command_rejected';
                          return (
                            <div
                              key={`${r.kind}:${r.id}`}
                              className="rounded-lg px-2.5 py-1.5 text-[11.5px] border"
                              style={{
                                background: rejected ? 'var(--danger-soft)' : 'var(--surface-2)',
                                borderColor: rejected ? 'var(--danger)' : 'var(--border)'
                              }}
                            >
                              <div className="flex items-center gap-1.5">
                                <span className="num font-mono text-[10.5px]" style={{ color: 'var(--text-3)' }}>
                                  {new Date(r.ts).toLocaleTimeString('ru-RU', { hour12: false })}.{String(new Date(r.ts).getMilliseconds()).padStart(3, '0')}
                                </span>
                                <span className="ui-tag">{r.kind === 'decision' ? 'решение' : r.kind === 'command' ? 'команда' : 'событие'}</span>
                                {rejected && <span className="ui-tag ui-tag-danger">отклонено</span>}
                                <span className="ml-auto truncate" style={{ color: 'var(--text-3)' }}>
                                  {r.actor}
                                </span>
                              </div>
                              <div className="mt-1 font-medium leading-snug" style={{ color: rejected ? 'var(--danger)' : 'var(--text)' }}>
                                {r.summary}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                )}
              </div>
            ) : (
              /* Вид: Глубокий разбор вызова */
              !selected ? (
                <div className="text-[14px] py-8 text-center" style={{ color: 'var(--text-3)' }}>
                  Выберите вызов для анализа решений
                </div>
              ) : (
                <div className="space-y-3.5 text-[14px]">
                  {/* Шапка выбранного вызова */}
                  <div className="p-2.5 rounded-lg border space-y-2" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <b className="num text-[17px] font-bold">{selected.id}</b>
                      <span className="ui-tag num">{shortStand(selected.standLabel)}</span>
                      <span className={`ui-tag ${selected.priority === 'AOG' ? 'ui-tag-danger' : selected.priority === 'URGENT' ? 'ui-tag-warn' : ''}`}>
                        {PRIORITY_LABEL[selected.priority]}
                      </span>
                      <span className="ui-tag">{TASK_STATUS_LABEL[selected.status]}</span>
                      <button
                        className="ui-btn ui-btn-sm ml-auto flex items-center gap-1.5"
                        onClick={() => setShowMatrixModal(true)}
                        title="Матрица приоритетов и аудит отбора кандидатов (Критерий 17 ТЗ)"
                      >
                        <Table className="w-3.5 h-3.5 text-[var(--accent)]" /> Матрица кандидатов
                      </button>
                      <button
                        className="ui-btn ui-btn-sm"
                        onClick={() => onMap({ taskId: selected.id, standId: selected.standId })}
                      >
                        <MapPin className="w-3.5 h-3.5" /> На карте
                      </button>
                    </div>

                    <div className="text-[13.5px] font-medium" style={{ color: 'var(--text-2)' }}>
                      {selected.aircraftType} · {selected.defectLabel || selected.categoryLabel}
                    </div>

                    <div className="grid grid-cols-3 gap-2 pt-1">
                      <Fact label="Норматив">{selected.slaLimitMinutes} мин</Fact>
                      <Fact label="В очереди">{fmtNum((selected.elapsedQueueSec ?? 0) / 60)} мин</Fact>
                      <Fact label="В пути">{fmtNum((selected.elapsedTransitSec ?? 0) / 60)} мин</Fact>
                    </div>
                  </div>

                  {/* Причина ожидания или эскалация */}
                  {selected.waitingReason && (
                    <Inset tone="warn">
                      <b>Ожидание:</b> {selected.waitingReason}
                    </Inset>
                  )}
                  {selected.escalation && (
                    <Inset tone="danger">
                      <b>Эскалация:</b> {selected.escalation.message}
                    </Inset>
                  )}

                  {/* Почему выбран этот исполнитель */}
                  <div className="space-y-1.5">
                    <div className="ui-label flex items-center justify-between">
                      <span>Назначенная бригада</span>
                      <span className="num">{selected.crew.length} чел.</span>
                    </div>

                    {selected.crew.length === 0 ? (
                      <div className="text-[13.5px] p-2 rounded border" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)', color: 'var(--text-3)' }}>
                        Бригада не назначена
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {selected.crew.map(m => {
                          const w = workerById.get(m.workerId);
                          return (
                            <div
                              key={m.workerId}
                              className="flex items-center gap-2 p-2 rounded-lg border text-[13.5px]"
                              style={{ background: 'var(--accent-soft)', borderColor: 'var(--border)' }}
                            >
                              <span className="font-semibold">{m.workerName}</span>
                              <span className="ui-tag num">{m.categoryCode}</span>
                              <span style={{ color: 'var(--text-3)' }}>{m.vehicleLabel}</span>
                              <span className="ml-auto num font-semibold" style={{ color: 'var(--text-2)' }}>
                                {m.etaMinutes} мин
                              </span>
                              {w && <span className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>{workerStatusLabel(w)}</span>}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Статистика выбора ядра */}
                  {stat && (
                    <div className="p-2.5 rounded-lg border space-y-1.5 text-[13px]" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
                      <div className="ui-label">Оценка оптимальности назначения</div>
                      <div className="grid grid-cols-2 gap-x-3 gap-y-1">
                        <div>Прибытие системы: <b className="num">{fmtNum(stat.systemEtaMinutes)} мин</b></div>
                        <div>Выбор «на глаз»: <b className="num">{fmtNum(stat.intuitiveEtaMinutes)} мин</b></div>
                        <div>Сэкономлено времени: <b className="num" style={{ color: stat.savedMinutes > 0 ? 'var(--ok)' : undefined }}>{fmtNum(stat.savedMinutes)} мин</b></div>
                        <div>Рассмотрено кандидатов: <b className="num">{stat.candidateCount ?? '—'}</b></div>
                        <div>
                          Аудит правил: <b style={{ color: stat.auditOk === false ? 'var(--danger)' : 'var(--ok)' }}>{stat.auditOk === false ? 'нарушение' : 'пройден'}</b>
                        </div>
                        <div>
                          В норматив: <b style={{ color: stat.within15 ? 'var(--ok)' : 'var(--danger)' }}>{stat.within15 ? 'да' : 'нет'}</b>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Объяснимость матрицы кандидатов B1 / B2 / A */}
                  <div className="space-y-1.5">
                    <div className="ui-label flex items-center justify-between">
                      <span>Кандидаты и отсев</span>
                      <button
                        type="button"
                        className="text-[12px] text-[var(--accent)] hover:underline flex items-center gap-1 font-semibold cursor-pointer"
                        onClick={() => setShowMatrixModal(true)}
                        title="Открыть матрицу отбора всех кандидатов смены"
                      >
                        <Table className="w-3 h-3" /> Таблица отбора (ТЗ) →
                      </button>
                    </div>
                    {explanations.length === 0 ? (
                      <div className="text-[13px]" style={{ color: 'var(--text-3)' }}>Нет данных о квалификациях стоянки.</div>
                    ) : (
                      <div className="space-y-2">
                        {explanations.map(({ slot, rejected, busyQualified, offDuty, blockedRoute }) => (
                          <div
                            key={slot.categoryCode}
                            className="p-2 rounded-lg border text-[13px] space-y-1"
                            style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}
                          >
                            <div className="font-bold flex items-center justify-between">
                              <span>Квалификация {slot.categoryCode} × {slot.count}</span>
                            </div>
                            <div className="space-y-0.5">
                              <div>
                                <b style={{ color: 'var(--accent)' }}>Годятся:</b>{' '}
                                {state.workers
                                  .filter(w => !rejected.some(r => r.workerId === w.id) && !offDuty.some(o => o.workerId === w.id) && !busyQualified.some(b => b.workerId === w.id) && !(blockedRoute || []).some(br => br.workerId === w.id))
                                  .map(w => w.name)
                                  .join(', ') || 'никого'}
                              </div>
                              {blockedRoute && blockedRoute.length > 0 && (
                                <div>
                                  <b style={{ color: 'var(--accent)' }}>Нет проезда:</b>{' '}
                                  {blockedRoute.map(b => b.workerName).join(', ')}
                                </div>
                              )}
                              <div>
                                <b style={{ color: 'var(--accent)' }}>Заняты:</b>{' '}
                                {busyQualified.map(b => `${b.workerName}${b.standLabel ? ` (${shortStand(b.standLabel)})` : ''}`).join(', ') || 'нет'}
                              </div>
                              <div>
                                <b style={{ color: 'var(--accent)' }}>Недоступны:</b>{' '}
                                {offDuty.map(o => `${o.workerName}${o.offShift ? ' (не на смене)' : ''}`).join(', ') || 'нет'}
                              </div>
                              {rejected.length === 0 ? (
                                <div>
                                  <b style={{ color: 'var(--accent)' }}>Не допущены:</b> нет
                                </div>
                              ) : (
                                <details className="mt-1">
                                  <summary className="cursor-pointer select-none text-[13px] hover:opacity-85">
                                    <b style={{ color: 'var(--accent)' }}>Не допущены:</b>{' '}
                                    <span className="num font-semibold">{rejected.length} чел.</span>{' '}
                                    <span className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>— раскрыть список</span>
                                  </summary>
                                  <div
                                    className="mt-1.5 pl-2.5 py-1 border-l text-[12px] leading-relaxed max-h-44 overflow-y-auto"
                                    style={{ borderColor: 'var(--border)', color: 'var(--text-2)' }}
                                  >
                                    {rejected.map(r => `${r.workerName}: ${r.reason}`).join('; ')}
                                  </div>
                                </details>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )
            )}
          </Panel>
        </div>
      </div>

      {showMatrixModal && selected && (
        <CandidateMatrixModal
          task={selected}
          workers={state.workers}
          boardRow={displayRows.find(r => r.taskId === selected.id)}
          explanations={explanations}
          onClose={() => setShowMatrixModal(false)}
        />
      )}
    </div>
  );
};

export default BoardTab;
