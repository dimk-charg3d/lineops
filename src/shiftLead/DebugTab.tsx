/**
 * Отладка решения: по любому вызову — кто рассматривался, кого выбрали и
 * почему, причина ожидания и история смены приоритета. Рядом — лента журнала
 * смены с фильтрами, включая отклонённые команды.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Bug, History, Search } from 'lucide-react';
import type { EngineState, EngineCommand } from '../engine/ShiftEngine';
import type { OtoTask } from '../types';
import type { TimelineRow } from '../services/serverLink';
import { explainCandidates } from '../services/candidateExplain';
import { shortStand } from '../components/panel/helpers';
import { formatSimClock } from '../utils/time';
import { PRIORITY_LABEL, TASK_STATUS_LABEL, workerStatusLabel } from './labels';

export interface DebugTabProps {
  state: EngineState;
  stands: { id: string; label: string; aircraftType: string }[];
  timeline: TimelineRow[];
  loading: boolean;
  onRefresh: () => void;
  initialTaskId?: string | null;
  send: (cmd: EngineCommand) => void;
}

type JournalFilter = 'ALL' | 'COMMAND' | 'DECISION' | 'REJECTED';

const JOURNAL_LABEL: Record<JournalFilter, string> = {
  ALL: 'Всё', COMMAND: 'Команды', DECISION: 'Решения', REJECTED: 'Отклонённые'
};

const fmt = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v * 10) / 10}`.replace('.', ','));

const Card: React.FC<{
  title: string;
  icon: React.ReactNode;
  right?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
}> = ({ title, icon, right, children, className = '', style }) => (
  <section
    className={`p-6 min-w-0 rounded-2xl border shadow-sm ${className}`}
    style={{ background: 'var(--surface)', borderColor: 'var(--border)', ...style }}
  >
    <div className="flex items-center gap-3 mb-4 pb-2.5 border-b" style={{ borderColor: 'var(--border)' }}>
      <span className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style={{ background: 'var(--surface-2)', color: 'var(--accent)' }}>
        {icon}
      </span>
      <h2 className="text-[15px] font-bold text-[var(--text)] tracking-tight flex-1">{title}</h2>
      {right}
    </div>
    {children}
  </section>
);

const Label: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className = '' }) => (
  <div className={`text-[12px] font-bold uppercase tracking-wide mb-2 ${className}`} style={{ color: 'var(--text-3)' }}>
    {children}
  </div>
);

export const DebugTab: React.FC<DebugTabProps> = ({ state, stands, timeline, loading, onRefresh, initialTaskId, send }) => {
  const [taskId, setTaskId] = useState<string | null>(initialTaskId ?? state.tasks[0]?.id ?? null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<JournalFilter>('ALL');
  const [crewDraft, setCrewDraft] = useState<Record<string, number>>({ B1: 0, B2: 0, A: 0 });
  const [rebuild, setRebuild] = useState(false);
  const [assignId, setAssignId] = useState('');
  const [cancelWhy, setCancelWhy] = useState('');
  useEffect(() => {
    if (initialTaskId) setTaskId(initialTaskId);
  }, [initialTaskId]);
  const tasks = [...state.tasks, ...state.allHistoricalTasks.filter(t => !state.tasks.some(x => x.id === t.id))];
  const selected = tasks.find(t => t.id === taskId) ?? state.tasks[0] ?? tasks[0] ?? null;
  const stand = selected ? stands.find(s => s.id === selected.standId) : undefined;
  const stat = selected ? state.dispatchStats.find(s => s.taskId === selected.id) : undefined;
  const slots = selected?.requiredCrew?.length ? selected.requiredCrew : selected ? [{ categoryCode: selected.categoryCode, count: 1 }] : [];
  useEffect(() => {
    const next: Record<string, number> = { B1: 0, B2: 0, A: 0 };
    for (const s of slots) next[s.categoryCode] = s.count;
    setCrewDraft(next);
    setRebuild(false);
    setAssignId('');
    setCancelWhy('');
  }, [selected?.id, selected?.requiredCrew]); // eslint-disable-line react-hooks/exhaustive-deps
  const explanations = selected && stand
    ? slots.map(slot => ({ slot, ...explainCandidates({ catCode: slot.categoryCode, stand, workers: state.workers, tasks: state.tasks, simClockSec: state.simClockSec }) }))
    : [];
  const workerById = new Map(state.workers.map(w => [w.id, w]));
  const freeWorkers = state.workers.filter(w => !w.offShift && (w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING'));
  const canEdit = !!selected && selected.status !== 'COMPLETED' && !selected.cancelledAtSimSec;
  const totalDraft = Object.values(crewDraft).reduce((n, v) => n + v, 0);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return timeline.filter(r => {
      if (filter === 'COMMAND' && r.kind !== 'command') return false;
      if (filter === 'DECISION' && r.kind !== 'decision') return false;
      if (filter === 'REJECTED' && r.type !== 'command_rejected') return false;
      if (q && !`${r.summary} ${r.actor ?? ''} ${r.type}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [timeline, filter, query]);

  const priorityHistory = selected?.priorityLog ?? [];

  return (
    <div className="grid gap-6" style={{ gridTemplateColumns: 'minmax(0, 1.25fr) minmax(360px, 1fr)' }}>
      <div className="space-y-6 min-w-0">
        <Card
          title="Разбор вызова"
          icon={<Bug className="w-4 h-4" />}
          right={
            <select className="ui-input" style={{ width: 280, height: 36, borderRadius: 10 }} value={selected?.id ?? ''} onChange={e => setTaskId(e.target.value)} aria-label="Вызов">
              {tasks.map(t => <option key={t.id} value={t.id}>{t.id} · {shortStand(t.standLabel)} · {t.defectLabel || t.categoryLabel}</option>)}
            </select>
          }
        >
          {!selected && <div className="text-[14px]" style={{ color: 'var(--text-3)' }}>В смене пока нет вызовов.</div>}
          {selected && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-2 pb-4 border-b" style={{ borderColor: 'var(--border)' }}>
                <b className="num text-[20px] font-extrabold tracking-tight">{selected.id}</b>
                <span className="ui-tag num">{shortStand(selected.standLabel)}</span>
                <span className={`ui-tag ${selected.priority === 'AOG' ? 'ui-tag-danger' : selected.priority === 'URGENT' ? 'ui-tag-warn' : ''}`}>{PRIORITY_LABEL[selected.priority]}</span>
                <span className="ui-tag">{TASK_STATUS_LABEL[selected.status]}</span>
                <span className="text-[14px] font-medium" style={{ color: 'var(--text-2)' }}>{selected.defectLabel || selected.categoryLabel}</span>
                <span className="ml-auto num text-[13px]" style={{ color: 'var(--text-3)' }}>
                  создан {formatSimClock(selected.createdAtSimSec ?? 0, state.shiftStartHour)}
                </span>
              </div>

              <div className="grid gap-x-5 gap-y-2 text-[13.5px] sm:grid-cols-2">
                <div>Норматив: <b className="num">{selected.slaLimitMinutes} мин</b></div>
                <div>Ожидание в очереди: <b className="num">{fmt((selected.elapsedQueueSec ?? 0) / 60)} мин</b></div>
                <div>В пути: <b className="num">{fmt((selected.elapsedTransitSec ?? 0) / 60)} мин</b></div>
                <div>Работы: <b className="num">{fmt((selected.elapsedWorkSec ?? 0) / 60)} / {fmt(selected.targetWorkSec / 60)} мин</b></div>
                <div>Состав по вызову: <b>{slots.map(s => `${s.categoryCode}×${s.count}`).join(' + ') || '—'}</b></div>
                <div>Назначено: <b>{selected.crew.length} чел.</b></div>
              </div>

              {selected.waitingReason && (
                <div className="rounded-xl px-4 py-3 text-[13.5px] border" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)', color: 'var(--text-2)' }}>
                  <b>Причина ожидания:</b> {selected.waitingReason}
                </div>
              )}
              {selected.escalation && (
                <div className="rounded-xl px-4 py-3 text-[13.5px] border" style={{ background: 'var(--warn-soft)', borderColor: 'var(--warn)', color: 'var(--warn)' }}>
                  <b>Эскалация:</b> {selected.escalation.message}
                </div>
              )}

              <div>
                <Label>Кого выбрали</Label>
                {selected.crew.length === 0 && <div className="text-[13.5px]" style={{ color: 'var(--text-3)' }}>Бригада ещё не назначена.</div>}
                <div className="space-y-1.5">
                  {selected.crew.map(m => {
                    const w = workerById.get(m.workerId);
                    return (
                      <div key={m.workerId} className="flex items-baseline gap-2.5 text-[13.5px] rounded-xl px-3 py-2 border" style={{ background: 'var(--accent-soft)', borderColor: 'var(--border)' }}>
                        <span className="font-semibold">{m.workerName}</span>
                        <span className="ui-tag num">{m.categoryCode}</span>
                        <span style={{ color: 'var(--text-2)' }}>{m.vehicleLabel}</span>
                        <span className="ml-auto num font-medium" style={{ color: 'var(--text-3)' }}>{m.etaMinutes} мин</span>
                        {w && <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>{workerStatusLabel(w)}</span>}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div>
                <Label>Почему выбран этот</Label>
                {!stat && <div className="text-[13.5px]" style={{ color: 'var(--text-3)' }}>В журнале решений по этому вызову записи нет — объяснять нечего.</div>}
                {stat && (
                  <div className="grid gap-x-5 gap-y-2 text-[13.5px] rounded-xl px-4 py-3 border" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
                    <div>Прибытие системы: <b className="num">{fmt(stat.systemEtaMinutes)} мин</b></div>
                    <div>«На глаз»: <b className="num">{fmt(stat.intuitiveEtaMinutes)} мин</b></div>
                    <div>Рассмотрено доступных: <b className="num">{stat.candidateCount ?? '—'}</b></div>
                    <div>Аудит: <b style={{ color: stat.auditOk === false ? 'var(--danger)' : 'var(--ok)' }}>{stat.auditOk === false ? 'нарушение' : stat.auditOk ? 'пройден' : 'нет данных'}</b></div>
                    <div>Быстрейший по правилу: <b className="num">{fmt(stat.fastestAvailableEta)} мин</b></div>
                    <div>В норматив: <b style={{ color: stat.within15 ? 'var(--ok)' : 'var(--danger)' }}>{stat.within15 ? 'да' : 'нет'}</b></div>
                  </div>
                )}
              </div>

              <div>
                <Label>Кого рассматривали и почему не выбрали</Label>
                {explanations.length === 0 && <div className="text-[13.5px]" style={{ color: 'var(--text-3)' }}>Нет данных о стоянке и слотах.</div>}
                <div className="space-y-2">
                  {explanations.map(({ slot, rejected, busyQualified, offDuty }) => (
                    <div key={slot.categoryCode} className="rounded-xl p-3.5 border" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
                      <div className="text-[13.5px] font-bold mb-2">Слот {slot.categoryCode} × {slot.count}</div>
                      <div className="grid gap-x-4 gap-y-1 text-[12.5px] sm:grid-cols-2">
                        <div><b style={{ color: 'var(--ok)' }}>Годятся:</b>{' '}
                          {state.workers.filter(w => !rejected.some(r => r.workerId === w.id) && !offDuty.some(o => o.workerId === w.id) && !busyQualified.some(b => b.workerId === w.id)).map(w => w.name).join(', ') || 'никого'}
                        </div>
                        <div><b style={{ color: 'var(--accent)' }}>Заняты:</b>{' '}
                          {busyQualified.map(b => `${b.workerName}${b.standLabel ? ` (${shortStand(b.standLabel)})` : ''}`).join(', ') || 'нет'}
                        </div>
                        <div><b style={{ color: 'var(--warn)' }}>Недоступны:</b>{' '}
                          {offDuty.map(o => `${o.workerName}${o.offShift ? ' (не на смене)' : ` до ${formatSimClock(o.unavailableUntilSimSec, state.shiftStartHour)}`}`).join(', ') || 'нет'}
                        </div>
                        <div><b style={{ color: 'var(--danger)' }}>Не допущены:</b>{' '}
                          {rejected.map(r => `${r.workerName}: ${r.reason}`).join('; ') || 'нет'}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {canEdit && (
                <div className="rounded-xl p-4 space-y-3.5 border" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
                  <div className="text-[13px] font-bold uppercase tracking-wide" style={{ color: 'var(--text-2)' }}>Изменить идущий вызов</div>
                  <div className="text-[12.5px] leading-snug" style={{ color: 'var(--text-3)' }}>Изменения — только этого вызова. Новые требования не пересчитывают работы у борта, пока вы явно не пересоберёте бригаду.</div>
                  <div className="flex flex-wrap items-end gap-2.5">
                    {(['B1', 'B2', 'A'] as const).map(c => (
                      <label key={c} className="text-[12px] font-semibold" style={{ color: 'var(--text-3)' }}>{c}
                        <input className="ui-input num mt-1" style={{ width: 66, height: 34 }} type="number" min={0} max={20} value={crewDraft[c] ?? 0}
                          onChange={e => setCrewDraft({ ...crewDraft, [c]: Math.max(0, Math.min(20, Number(e.target.value) || 0)) })} />
                      </label>
                    ))}
                    <label className="flex items-center gap-1.5 text-[13px] font-medium pb-2">
                      <input type="checkbox" checked={rebuild} onChange={e => setRebuild(e.target.checked)} />
                      пересобрать бригаду
                    </label>
                    <button className="ui-btn" disabled={totalDraft === 0} onClick={() => send({
                      type: 'SET_TASK_REQUIRED_CREW', taskId: selected.id,
                      requiredCrew: (['B1', 'B2', 'A'] as const).filter(c => (crewDraft[c] ?? 0) > 0).map(c => ({ categoryCode: c, count: crewDraft[c] })),
                      rebuild, reason: 'решение начальника смены'
                    })}>Сохранить состав</button>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-medium" style={{ color: 'var(--text-3)' }}>Приоритет:</span>
                    {(['AOG', 'URGENT', 'ROUTINE'] as const).map(p => (
                      <button key={p} className={`ui-btn ui-btn-sm ${selected.priority === p ? 'ui-btn-active' : ''}`} onClick={() => send({ type: 'SET_PRIORITY', taskId: selected.id, priority: p, by: 'DISPATCHER' })}>
                        {PRIORITY_LABEL[p]}
                      </button>
                    ))}
                  </div>
                  {(selected.status === 'QUEUED' || selected.status === 'DISPATCHED') && (
                    <div className="flex items-center gap-2">
                      <select className="ui-input flex-1" style={{ height: 34 }} value={assignId} onChange={e => setAssignId(e.target.value)}>
                        <option value="">{selected.status === 'DISPATCHED' ? 'усилить бригаду свободным…' : 'назначить свободного исполнителя…'}</option>
                        {freeWorkers.map(w => <option key={w.id} value={w.id}>{w.name} · {w.categoryCode}</option>)}
                      </select>
                      <button className="ui-btn" disabled={!assignId} onClick={() => { send({ type: 'MANUAL_ASSIGN', taskId: selected.id, workerId: assignId, reason: 'ручной выбор начальника смены' }); setAssignId(''); }}>Назначить</button>
                    </div>
                  )}
                  {selected.crew.length > 0 && (
                    <div className="space-y-1.5">
                      {selected.crew.map(m => (
                        <div key={m.workerId} className="flex items-center gap-2 text-[13px]">
                          <span className="truncate font-medium">{m.workerName}</span>
                          <span className="ui-tag num">{m.categoryCode}</span>
                          <button className="ui-btn ui-btn-sm ui-btn-danger ml-auto" onClick={() => send({ type: 'UNASSIGN', taskId: selected.id, workerId: m.workerId, reason: 'снят начальником смены' })}>Снять</button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="flex items-center gap-2">
                    <input className="ui-input flex-1" style={{ height: 34 }} value={cancelWhy} onChange={e => setCancelWhy(e.target.value)} placeholder="причина отмены (необязательно)" />
                    <button className="ui-btn ui-btn-danger" onClick={() => send({ type: 'CANCEL_CALL', taskId: selected.id, ...(cancelWhy.trim() ? { reason: cancelWhy.trim() } : {}) })}>Отменить вызов</button>
                  </div>
                </div>
              )}

              <div>
                <Label>История приоритета</Label>
                {priorityHistory.length === 0 && <div className="text-[13.5px]" style={{ color: 'var(--text-3)' }}>Приоритет не менялся.</div>}
                <div className="space-y-1 text-[13px]">
                  {priorityHistory.map((p, i) => (
                    <div key={i} className="flex items-baseline gap-2">
                      <span className="num" style={{ color: 'var(--text-3)' }}>{formatSimClock(p.atSimSec, state.shiftStartHour)}</span>
                      <span>{PRIORITY_LABEL[p.from]} → <b>{PRIORITY_LABEL[p.to]}</b></span>
                      <span style={{ color: 'var(--text-3)' }}>{p.by === 'ENGINEER' ? `инженер ${p.workerName ?? ''}` : 'диспетчерская'}</span>
                    </div>
                  ))}
                </div>
                {(selected.removedWorkers ?? []).length > 0 && (
                  <>
                    <div className="text-[12px] font-bold uppercase tracking-wide mt-3 mb-1.5" style={{ color: 'var(--text-3)' }}>Снятые исполнители</div>
                    {selected.removedWorkers!.map((r, i) => (
                      <div key={i} className="text-[13px]" style={{ color: 'var(--text-2)' }}>
                        {formatSimClock(r.atSimSec, state.shiftStartHour)} · {r.workerName}: {r.reason}
                      </div>
                    ))}
                  </>
                )}
              </div>
            </div>
          )}
        </Card>
      </div>

      <Card
        title="Лента журнала"
        icon={<History className="w-4 h-4" />}
        className="flex flex-col"
        style={{ maxHeight: 'calc(100vh - 130px)' }}
        right={<button className="ui-btn" style={{ height: 34 }} onClick={onRefresh} disabled={loading}>{loading ? 'Обновляю…' : 'Обновить'}</button>}
      >
        <div className="flex items-center gap-2 mb-3">
          <div className="ui-seg flex-1">
            {(Object.keys(JOURNAL_LABEL) as JournalFilter[]).map(f => (
              <button key={f} data-active={filter === f} onClick={() => setFilter(f)} className="flex-1">{JOURNAL_LABEL[f]}</button>
            ))}
          </div>
        </div>
        <div className="relative mb-3">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-3)' }} />
          <input className="ui-input" style={{ paddingLeft: 34, height: 38, borderRadius: 10 }} value={query} onChange={e => setQuery(e.target.value)} placeholder="Кто, что, вызов" aria-label="Поиск по журналу" />
        </div>
        {rows.length === 0 && <div className="text-[13.5px]" style={{ color: 'var(--text-3)' }}>Записей нет. Журнал сервера хранит команды и решения этой смены.</div>}
        <div className="space-y-1.5 overflow-y-auto min-h-0 pr-1">
          {rows.map(r => {
            const rejected = r.type === 'command_rejected';
            return (
              <div key={`${r.kind}:${r.id}`} className="rounded-xl px-3 py-2.5 border" style={{ background: rejected ? 'var(--danger-soft)' : 'var(--surface-2)', borderColor: rejected ? 'var(--danger)' : 'var(--border)' }}>
                <div className="flex items-baseline gap-2">
                  <span className="num text-[12px]" style={{ color: 'var(--text-3)' }}>{new Date(r.ts).toLocaleTimeString('ru-RU', { hour12: false })}</span>
                  <span className="ui-tag">{r.kind === 'decision' ? 'решение' : r.kind === 'command' ? 'команда' : 'событие'}</span>
                  {rejected && <span className="ui-tag ui-tag-danger">отклонено</span>}
                  <span className="ml-auto text-[12px] truncate" style={{ color: 'var(--text-3)' }}>{r.actor}</span>
                </div>
                <div className="text-[13px] mt-1 leading-snug" style={{ color: rejected ? 'var(--danger)' : 'var(--text)' }}>{r.summary}</div>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
};

export default DebugTab;
