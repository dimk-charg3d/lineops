/**
 * Решение MCC по дефекту: что нашёл инженер, что предлагает система и почему, обратный
 * отсчёт до «устранить» и четыре решения. «Отложить по MEL» открывает запись об отсрочке:
 * пункт MEL, процедуры (M) и (O), плакард INOP, срок (для категории A — обязателен).
 * Та же карточка — в карточке вызова на пульте и в кабинете начальника смены.
 */
import React, { useState } from 'react';
import { ClipboardCheck, Hourglass } from 'lucide-react';
import type { OtoTask } from '../types';
import { MCC_DECISION_LABEL, MCC_FINDING_LABEL, MEL_DUE_DAYS, defaultMelRef, mccDecisionError, type MccDecisionInput } from '../services/mcc';

const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.max(0, Math.floor(sec % 60))).padStart(2, '0')}`;
const byText = (by?: string) => (by === 'auto' ? 'инженер (модель)' : by === 'timeout' ? 'нет ответа — считается подтверждённым' : by === 'desk' ? 'диспетчерская, со слов инженера' : 'инженер');

export const MccDecisionCard: React.FC<{
  task: OtoTask;
  /** Сколько ждать решения MCC, с (регламент) */
  decisionSec: number;
  /** Начальник смены: может решать; диспетчер видит, что ждут решения */
  canDecide: boolean;
  deniedText?: string | null;
  workerName?: (id: string) => string | undefined;
  onDecide: (input: MccDecisionInput) => void;
  compact?: boolean;
}> = ({ task, decisionSec, canDecide, deniedText, workerName, onDecide, compact }) => {
  const m = task.mcc;
  const [form, setForm] = useState(false);
  const [melRef, setMelRef] = useState(() => defaultMelRef(task));
  const [proc, setProc] = useState({ m: false, o: false });
  const [placard, setPlacard] = useState(false);
  const [dueDays, setDueDays] = useState('');
  const [comment, setComment] = useState('');
  if (!m) return null;
  const pending = m.phase === 'PENDING';
  // Деталь задерживается после решения «устранить»: отложить ещё можно
  const lateDefer = m.phase === 'DECIDED' && m.decision === 'RECTIFY' && !!task.mel && task.priority !== 'AOG' && !!task.partPlan && !task.partPlan.delivered;
  if (!pending && !lateDefer) return null;

  const left = Math.max(0, decisionSec - m.waitSec);
  const can = (input: MccDecisionInput) => mccDecisionError(task, input) == null;
  const deferInput: MccDecisionInput = {
    decision: 'DEFER', melRef: melRef.trim() || undefined, procedures: proc, placard, comment: comment.trim() || undefined,
    ...(task.mel === 'A' ? { dueDays: Number(dueDays) || undefined } : {})
  };
  const dueText = task.mel === 'A'
    ? (Number(dueDays) >= 1 ? `до ${new Date(Date.now() + Number(dueDays) * 86_400_000).toLocaleDateString('ru-RU')}` : 'срок по пункту MEL — укажите')
    : task.mel ? `${MEL_DUE_DAYS[task.mel]} сут, до ${new Date(Date.now() + MEL_DUE_DAYS[task.mel] * 86_400_000).toLocaleDateString('ru-RU')}` : '';
  const finder = m.findingBy && !['auto', 'timeout', 'desk'].includes(m.findingBy) ? workerName?.(m.findingBy) : undefined;

  return (
    <div className="ui-card p-2.5 space-y-2" style={{ borderColor: pending ? 'var(--warn)' : 'var(--border)' }} onClick={e => e.stopPropagation()}>
      <div className="flex items-center gap-2">
        <ClipboardCheck className="w-4 h-4 shrink-0" style={{ color: 'var(--warn)' }} />
        <span className="text-[12.5px] font-semibold">{pending ? 'Нужно решение MCC' : 'Деталь задерживается: можно отложить по MEL'}</span>
        {pending && (
          <span className="ml-auto num text-[12px] flex items-center gap-1 shrink-0" style={{ color: left < 20 ? 'var(--danger)' : 'var(--text-3)' }} title="Нет решения к этому времени — дефект устраняют. Сама система дефект не откладывает">
            <Hourglass className="w-3.5 h-3.5" /> {mmss(left)} — потом устранить
          </span>
        )}
      </div>
      {!compact && m.finding && (
        <div className="text-[12px]" style={{ color: 'var(--text-2)' }}>
          Осмотр: <b>{MCC_FINDING_LABEL[m.finding].toLowerCase()}</b> · {finder ?? byText(m.findingBy)}{m.findingNote ? ` · «${m.findingNote}»` : ''}
        </div>
      )}
      {m.proposal && (
        <div className="text-[12px] leading-snug">
          Система: <b>{MCC_DECISION_LABEL[m.proposal.decision].toLowerCase()}</b>{task.mel ? ` (MEL кат. ${task.mel})` : ''}. <span style={{ color: 'var(--text-2)' }}>{m.proposal.reason}</span>
        </div>
      )}

      {!canDecide ? (
        <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>{deniedText ?? 'Решает начальник смены как дежурный инженер MCC.'}</div>
      ) : form ? (
        <div className="space-y-1.5">
          <div className="grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1.5 text-[12px]">
            <label htmlFor={`mel-${task.id}`} style={{ color: 'var(--text-3)' }}>Пункт MEL</label>
            <input id={`mel-${task.id}`} className="ui-input ui-input-sm" maxLength={40} value={melRef} onChange={e => setMelRef(e.target.value)} placeholder="32-41-01" />
            {task.mel === 'A' && <>
              <label htmlFor={`due-${task.id}`} style={{ color: 'var(--text-3)' }}>Срок, сут</label>
              <input id={`due-${task.id}`} className="ui-input ui-input-sm num" inputMode="numeric" value={dueDays} onChange={e => setDueDays(e.target.value.replace(/\D/g, '').slice(0, 3))} placeholder="по пункту MEL" />
            </>}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[12px]">
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={proc.m} onChange={e => setProc(p => ({ ...p, m: e.target.checked }))} /> (M) выполнена</label>
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={proc.o} onChange={e => setProc(p => ({ ...p, o: e.target.checked }))} /> (O) передана экипажу</label>
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={placard} onChange={e => setPlacard(e.target.checked)} /> плакард INOP</label>
          </div>
          <input className="ui-input ui-input-sm w-full" maxLength={200} value={comment} onChange={e => setComment(e.target.value)} placeholder="Комментарий: почему откладываем" />
          <div className="flex items-center gap-1.5">
            <span className="text-[12px] mr-auto" style={{ color: 'var(--text-3)' }}>Кат. {task.mel} · {dueText}</span>
            <button className="ui-btn ui-btn-sm" onClick={() => setForm(false)}>Назад</button>
            <button className="ui-btn ui-btn-sm ui-btn-primary" disabled={!can(deferInput)} onClick={() => { onDecide(deferInput); setForm(false); }}>Отложить</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {can({ decision: 'DEFER', dueDays: 1 }) && (
            <button className={`ui-btn ui-btn-sm ${m.proposal?.decision === 'DEFER' ? 'ui-btn-primary' : ''}`} onClick={() => setForm(true)}>Отложить по MEL…</button>
          )}
          {pending && <button className="ui-btn ui-btn-sm" onClick={() => onDecide({ decision: 'RECTIFY' })}>Устранить</button>}
          {can({ decision: 'AOG' }) && <button className="ui-btn ui-btn-sm ui-btn-danger" onClick={() => onDecide({ decision: 'AOG' })}>AOG</button>}
          {can({ decision: 'NO_FAULT' }) && <button className="ui-btn ui-btn-sm" onClick={() => onDecide({ decision: 'NO_FAULT' })}>Не подтвердился</button>}
        </div>
      )}
    </div>
  );
};
