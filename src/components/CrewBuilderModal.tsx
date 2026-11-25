/**
 * ============================================================================
 * КОНСТРУКТОР БРИГАДЫ (ПОЛУАВТОМАТ)
 * ----------------------------------------------------------------------------
 * Новый вызов не уходит сам: система показывает, кого отправила бы, и всех
 * свободных с временем прибытия. Диспетчер одобряет предложение как есть,
 * меняет людей или добавляет сколько нужно. На телефоны вызов уходит только
 * после «Отправить бригаду». «Отдать системе» — подберёт ядро, как в автомате.
 * ============================================================================
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Cpu, Footprints, Minus, Plus, RotateCcw, Users, X } from 'lucide-react';
import type { OtoTask } from '../types';
import type { CrewOption, CrewOptions } from '../engine';
import { PRIORITY_LABEL } from './panel/helpers';

interface Props {
  task: OtoTask;
  /** Варианты ядра; null — считаются */
  options: CrewOptions | null;
  simClockSec: number;
  /** Сколько ещё вызовов ждут одобрения, кроме этого */
  othersWaiting: number;
  onApprove: (workerIds: string[], edited: boolean, walkWorkerIds?: string[]) => void;
  onAuto: () => void;
  onLater: () => void;
}

const fmtMin = (m: number) => (m < 10 ? m.toFixed(1).replace('.', ',') : String(Math.round(m)));
const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');

/** Сколько требований закрывает выбранный состав: жадно, каждый человек закрывает одно место */
function coverage(need: CrewOptions['need'], chosen: CrewOption[]) {
  const left = chosen.map(w => w.fits);
  return need.map(r => {
    let got = 0;
    for (let i = 0; i < left.length && got < r.count; i++) {
      if (left[i].includes(r.categoryCode)) { got++; left[i] = []; }
    }
    return { ...r, got };
  });
}

export const CrewBuilderModal: React.FC<Props> = ({ task, options, simClockSec, othersWaiting, onApprove, onAuto, onLater }) => {
  const [selected, setSelected] = useState<string[]>([]);
  const [walkIds, setWalkIds] = useState<Set<string>>(() => new Set());
  const [showAll, setShowAll] = useState(false);
  const seeded = useRef<string | null>(null);

  // Предложение системы — стартовый состав; пересчёт вариантов выбор диспетчера не сбрасывает
  useEffect(() => {
    if (!options || seeded.current === task.id) return;
    seeded.current = task.id;
    setSelected(options.proposal);
    setWalkIds(new Set());
  }, [options, task.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onLater(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onLater]);

  const byId = useMemo(() => new Map((options?.workers ?? []).map(w => [w.workerId, w])), [options]);
  // Выбранный мог уехать на другой вызов, пока окно открыто: такие убираются из состава
  const chosen = selected.map(id => byId.get(id)).filter((w): w is CrewOption => !!w);
  const free = (options?.workers ?? []).filter(w => !selected.includes(w.workerId));
  const fitting = free.filter(w => w.fits.length > 0);
  const helpers = free.filter(w => w.fits.length === 0);
  const visible = showAll ? fitting : fitting.slice(0, 6);

  const proposal = options?.proposal ?? [];
  const chosenIds = chosen.map(w => w.workerId);
  const edited = !sameSet(chosenIds, proposal);
  const cover = options ? coverage(options.need, chosen) : [];
  const short = cover.filter(c => c.got < c.count);

  const waitedMin = Math.max(0, (simClockSec - (task.createdAtSimSec ?? simClockSec)) / 60);
  const sla = options?.slaMinutes ?? task.slaLimitMinutes ?? 15;
  const crewEta = chosen.length ? Math.max(...chosen.map(w => w.etaMinutes)) : null;
  const arrival = crewEta != null ? waitedMin + crewEta : null;
  const etaColor = (eta: number) => (waitedMin + eta > sla ? 'var(--danger)' : waitedMin + eta > sla - 3 ? 'var(--warn)' : 'var(--ok)');

  const add = (id: string) => setSelected(s => (s.includes(id) ? s : [...s, id]));
  const remove = (id: string) => setSelected(s => s.filter(x => x !== id));
  const toggleWalk = (id: string) => setWalkIds(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const chosenWalkIds = chosenIds.filter(id => walkIds.has(id));

  const row = (w: CrewOption, action: React.ReactNode, mark?: React.ReactNode) => {
    const isWalk = walkIds.has(w.workerId);
    return (
      <div key={w.workerId} className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg" style={{ background: 'var(--surface-2)' }}>
        <span className="ui-tag num shrink-0">{w.categoryCode}</span>
        <div className="flex-1 min-w-0">
          <div className="text-[13px] font-medium truncate">{w.workerName}{mark}</div>
          <div className="text-[11.5px] truncate" style={{ color: isWalk ? 'var(--accent-text)' : 'var(--text-3)' }}>
            {isWalk ? 'Пешком (принуд.)' : w.vehicleLabel}{w.fits.length === 0 ? ' · без допуска к этому вызову' : ''}
          </div>
        </div>
        <span className="num text-[13px] font-semibold shrink-0" style={{ color: etaColor(w.etaMinutes) }}>{fmtMin(w.etaMinutes)} мин</span>
        <button
          type="button"
          className="ui-btn ui-btn-sm"
          onClick={() => toggleWalk(w.workerId)}
          aria-pressed={isWalk}
          aria-label={`Отправить ${w.workerName} пешком`}
          title={isWalk ? 'Принудительно пешком (включено)' : 'Отправить принудительно пешком'}
          style={isWalk ? { background: 'var(--accent-soft)', color: 'var(--accent-text)', borderColor: 'var(--accent)' } : undefined}
        >
          <Footprints size={13} />
        </button>
        {action}
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55 animate-fadeIn"
      role="dialog"
      aria-modal="true"
      aria-label={`Бригада на вызов ${task.id}`}
      onClick={e => { if (e.target === e.currentTarget) onLater(); }}
    >
      <div className="ui-panel w-full max-w-[860px] max-h-[90vh] flex flex-col" style={{ borderColor: task.priority === 'AOG' ? 'var(--danger)' : undefined }}>
        {/* Вызов */}
        <div className="px-5 pt-4 pb-3 flex items-start gap-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="flex-1 min-w-0">
            <div className="flex items-baseline gap-2 flex-wrap">
              <h3 className="text-[18px] font-bold">{task.standLabel}</h3>
              <span className="ui-tag" style={task.priority === 'AOG' ? { background: 'var(--danger)', color: '#fff' } : undefined}>{PRIORITY_LABEL[task.priority] ?? task.priority}</span>
              <span className="text-[13px]" style={{ color: 'var(--text-2)' }}>{task.defectLabel || task.categoryLabel} · {task.aircraftType}</span>
            </div>
          </div>
          <div className="text-right shrink-0">
            <div className="ui-label">Ждёт</div>
            <div className="num text-[16px] font-semibold" style={{ color: waitedMin > sla / 2 ? 'var(--warn)' : 'var(--text)' }}>{fmtMin(waitedMin)} мин</div>
          </div>
          <button type="button" className="ui-btn" onClick={onLater} aria-label="Позже" title="Свернуть: вызов останется в списке с кнопкой «Собрать бригаду»"><X size={16} /></button>
        </div>

        {!options ? (
          <div className="p-6 text-[13px]" style={{ color: 'var(--text-3)' }}>Считаю варианты…</div>
        ) : (
          <div className="grid md:grid-cols-2 gap-4 p-5 overflow-auto">
            {/* Бригада */}
            <section className="space-y-2.5 min-w-0">
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4" style={{ color: 'var(--text-3)' }} />
                <span className="font-semibold text-[14px]">Бригада</span>
                <span className="ui-tag">{chosen.length} чел.</span>
                <span className="flex-1" />
                {edited && (
                  <button type="button" className="ui-btn ui-btn-sm" onClick={() => setSelected(proposal)} disabled={proposal.length === 0} title="Вернуть состав, который предложила система"><RotateCcw size={13} /> Как предложила система</button>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {cover.map(c => (
                  <span key={c.categoryCode} className="ui-tag num" style={{ color: c.got >= c.count ? 'var(--ok)' : 'var(--warn)' }}>
                    {c.got >= c.count ? <Check size={12} className="inline -mt-0.5" /> : null} {c.categoryCode} {c.got}/{c.count}
                  </span>
                ))}
              </div>
              <div className="space-y-1.5">
                {chosen.length === 0 && (
                  <div className="text-[12.5px] px-2.5 py-3 rounded-lg" style={{ background: 'var(--surface-2)', color: 'var(--text-3)' }}>
                    {proposal.length === 0 && options.waitingReason ? `Система сейчас никого не предлагает: ${options.waitingReason}` : 'Добавьте людей из списка справа.'}
                  </div>
                )}
                {chosen.map(w => row(w,
                  <button type="button" className="ui-btn ui-btn-sm" onClick={() => remove(w.workerId)} aria-label={`Убрать ${w.workerName}`}><Minus size={13} /></button>,
                  proposal.includes(w.workerId) ? null : <span className="text-[11px] ml-1.5" style={{ color: 'var(--accent-text)' }}>добавлен</span>
                ))}
              </div>
              {chosen.length > 0 && (
                <div className="text-[12.5px] flex justify-between px-1" style={{ color: 'var(--text-2)' }}>
                  <span>Прибытие бригады</span>
                  <span className="num font-semibold" style={{ color: etaColor(crewEta!) }}>
                    {fmtMin(crewEta!)} мин · {arrival! > sla ? `+${fmtMin(arrival! - sla)} сверх норматива ${sla}` : `в норматив ${sla} мин`}
                  </span>
                </div>
              )}
              {short.length > 0 && chosen.length > 0 && (
                <div className="text-[12px] px-1" style={{ color: 'var(--warn)' }}>
                  Не хватает: {short.map(c => `${c.categoryCode} ×${c.count - c.got}`).join(', ')}. Отправить можно и так.
                </div>
              )}
            </section>

            {/* Свободные */}
            <section className="space-y-2.5 min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-[14px]">Свободные</span>
              </div>
              <div className="space-y-1.5">
                {visible.map(w => row(w,
                  <button type="button" className="ui-btn ui-btn-sm" onClick={() => add(w.workerId)} aria-label={`Добавить ${w.workerName}`}><Plus size={13} /></button>
                ))}
                {fitting.length === 0 && <div className="text-[12.5px] px-1" style={{ color: 'var(--text-3)' }}>Свободных с допуском нет.</div>}
              </div>
              {(fitting.length > 6 || helpers.length > 0) && (
                <button type="button" className="ui-btn ui-btn-sm w-full justify-center" onClick={() => setShowAll(v => !v)}>
                  {showAll ? 'Свернуть' : `Показать всех: ${[fitting.length > 6 ? `ещё ${fitting.length - 6} с допуском` : '', helpers.length ? `${helpers.length} без допуска` : ''].filter(Boolean).join(', ')}`}
                </button>
              )}
              {showAll && helpers.length > 0 && (
                <div className="space-y-1.5">
                  <div className="ui-label pt-1">Без допуска к этому борту — в помощь</div>
                  {helpers.map(w => row(w,
                    <button type="button" className="ui-btn ui-btn-sm" onClick={() => add(w.workerId)} aria-label={`Добавить ${w.workerName}`}><Plus size={13} /></button>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* Решение */}
        <div className="px-5 py-3 flex items-center gap-2 flex-wrap border-t" style={{ borderColor: 'var(--border)' }}>
          <button type="button" className="ui-btn ui-btn-primary" style={{ height: 38 }} disabled={!options || chosen.length === 0} onClick={() => onApprove(chosenIds, edited || chosenWalkIds.length > 0, chosenWalkIds)}>
            <Check size={16} /> {edited ? 'Отправить свою бригаду' : 'Одобрить и отправить'} ({chosen.length})
          </button>
          <button type="button" className="ui-btn" style={{ height: 38 }} onClick={onAuto} title="Бригаду подберёт система, как в автомате">
            <Cpu size={15} /> Отдать системе
          </button>
          <span className="flex-1" />
          <button type="button" className="ui-btn" style={{ height: 38 }} onClick={onLater}>Позже</button>
        </div>
      </div>
    </div>
  );
};
