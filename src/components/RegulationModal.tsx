/**
 * ============================================================================
 * ПАРАМЕТРЫ СМЕНЫ (REGULATION MODAL)
 * ----------------------------------------------------------------------------
 * Регламент смены по вкладкам: норматив и что важнее при нехватке людей (AOG
 * или норматив), ожидание ответа инженера, правила ядра назначения, слагаемые
 * времени прибытия и скорость ремонта в симуляции. Окно строится по реестру
 * REGULATION_PARAMS — новый параметр появляется здесь сам. Меняется для новых
 * вызовов; идущие работы не пересчитываются.
 * ============================================================================
 */

import React, { useState, useEffect } from 'react';
import { X, RotateCcw } from 'lucide-react';
import {
  Regulation, RegulationGroup, RegulationParam, NumberParam, DEFAULT_REGULATION, REGULATION_GROUPS, REGULATION_PARAMS, normalizeRegulation
} from '../services/regulation';

interface RegulationModalProps {
  isOpen: boolean;
  onClose: () => void;
  current: Regulation;
  onApply: (next: Regulation) => void;
}

/** Готовые наборы: от значений по заданию, меняют только перечисленное */
const PRESETS: { id: string; label: string; hint: string; values: Partial<Regulation> }[] = [
  { id: 'DEFAULT', label: 'По заданию', hint: 'Норматив 15 минут, AOG первым, правила назначения по замерам.', values: {} },
  { id: 'SLA', label: 'Строго норматив', hint: 'Сначала вызовы, которые успевают в норматив; AOG не снимает людей с работ.', values: { priorityMode: 'SLA_FIRST', cascade: false } },
  { id: 'CALM', label: 'Без лишних перебросок', hint: 'Назначенный едет до конца, свободных не переставляют: меньше дёрганий людей.', values: { reassign: false, reposition: false } }
];

const fmt = (v: number) => String(v).replace('.', ',');

const NumberField: React.FC<{ p: NumberParam; value: number; disabled: boolean; onChange: (v: number) => void }> = ({ p, value, disabled, onChange }) => {
  // Ввод с клавиатуры принимается по выходу из поля или Enter: иначе «20» после первой цифры стало бы минимумом
  const [text, setText] = useState(fmt(value));
  useEffect(() => setText(fmt(value)), [value]);
  const commit = () => {
    const v = parseFloat(text.replace(',', '.'));
    if (!Number.isFinite(v)) { setText(fmt(value)); return; }
    const snapped = Number((Math.round(Math.min(p.max, Math.max(p.min, v)) / p.step) * p.step).toFixed(3));
    onChange(snapped);
    setText(fmt(snapped));
  };
  return (
    <div className="space-y-1.5" style={{ opacity: disabled ? 0.45 : 1 }}>
      <div className="flex items-baseline justify-between gap-3">
        <div className="text-[13.5px] font-medium">{p.label}</div>
        <div className="flex items-center gap-1.5 shrink-0">
          <input
            type="text"
            inputMode="decimal"
            className="ui-input num text-right"
            style={{ width: 64, height: 26, padding: '0 6px' }}
            value={text}
            disabled={disabled}
            onChange={e => setText(e.target.value)}
            onBlur={commit}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }}
            aria-label={`${p.label}, ${p.unit}`}
          />
          {p.unit && <span className="text-[12.5px]" style={{ color: 'var(--text-3)', minWidth: 22 }}>{p.unit}</span>}
        </div>
      </div>
      <input
        type="range"
        min={p.min}
        max={p.max}
        step={p.step}
        value={value}
        disabled={disabled}
        onChange={e => onChange(parseFloat(e.target.value))}
        className="w-full"
        aria-label={p.label}
      />
      <div className="flex justify-between text-[11.5px] num" style={{ color: 'var(--text-3)' }}>
        <span>{fmt(p.min)}</span>
        <span>{fmt(p.max)} {p.unit}</span>
      </div>
    </div>
  );
};

export const RegulationModal: React.FC<RegulationModalProps> = ({ isOpen, onClose, current, onApply }) => {
  const [draft, setDraft] = useState<Regulation>(current);
  const [group, setGroup] = useState<RegulationGroup>('RULES');

  useEffect(() => { if (isOpen) setDraft(current); }, [isOpen, current]);

  if (!isOpen) return null;

  const set = (patch: Partial<Regulation>) => setDraft(d => normalizeRegulation({ ...d, ...patch }));
  const changed = (r: Regulation, p: RegulationParam) => r[p.key] !== DEFAULT_REGULATION[p.key];
  const pending = REGULATION_PARAMS.filter(p => draft[p.key] !== current[p.key]).length;
  const nonDefault = (g: RegulationGroup) => REGULATION_PARAMS.filter(p => p.group === g && changed(draft, p)).length;
  const params = REGULATION_PARAMS.filter(p => p.group === group);
  const groupInfo = REGULATION_GROUPS.find(g => g.id === group)!;

  const renderParam = (p: RegulationParam) => {
    const disabled = !!p.requires && !draft[p.requires];
    const mark = changed(draft, p) && (
      <button type="button" className="ui-tag" title="Вернуть значение по умолчанию" onClick={() => set({ [p.key]: DEFAULT_REGULATION[p.key] })}>
        изменено · {p.kind === 'bool' ? (DEFAULT_REGULATION[p.key] ? 'вкл.' : 'выкл.') : p.kind === 'choice' ? p.options.find(o => o.id === DEFAULT_REGULATION[p.key])?.label : fmt(DEFAULT_REGULATION[p.key] as number)} по умолч.
      </button>
    );
    if (p.kind === 'number') {
      return (
        <div key={p.key} className="space-y-1">
          <NumberField p={p} value={draft[p.key] as number} disabled={disabled} onChange={v => set({ [p.key]: v })} />
          <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>{p.hint}</div>
          {mark}
        </div>
      );
    }
    if (p.kind === 'bool') {
      const on = !!draft[p.key];
      return (
        <div key={p.key} className="space-y-1">
          <label className="flex items-start gap-3 cursor-pointer">
            <input type="checkbox" className="mt-1" checked={on} onChange={e => set({ [p.key]: e.target.checked })} />
            <span className="flex-1">
              <span className="block text-[13.5px] font-medium">{p.label}</span>
              <span className="block text-[12px]" style={{ color: 'var(--text-3)' }}>{p.hint}</span>
            </span>
          </label>
          {mark}
        </div>
      );
    }
    const selected = p.options.find(o => o.id === draft[p.key]) ?? p.options[0];
    return (
      <div key={p.key} className="space-y-2">
        <div className="text-[13.5px] font-medium">{p.label}</div>
        <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${p.options.length}, 1fr)` }} role="radiogroup" aria-label={p.label}>
          {p.options.map(o => (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={selected.id === o.id}
              className={`ui-btn ${selected.id === o.id ? 'ui-btn-active' : ''}`}
              style={{ height: 36 }}
              onClick={() => set({ [p.key]: o.id })}
            >
              {o.label}
            </button>
          ))}
        </div>
        <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>{selected.hint}</div>
        {mark}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 animate-fadeIn" role="dialog" aria-modal="true" aria-label="Параметры смены">
      <form
        className="ui-panel w-full max-w-xl p-5 space-y-4 flex flex-col"
        style={{ maxHeight: 'calc(100vh - 32px)' }}
        onSubmit={e => {
          e.preventDefault();
          onApply(draft);
          onClose();
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-[16px] font-bold">Параметры смены</h3>
            <p className="text-[13px] mt-0.5" style={{ color: 'var(--text-3)' }}>Действуют для новых вызовов и следующего подбора. Идущие работы не пересчитываются.</p>
          </div>
          <button type="button" className="ui-btn ui-btn-icon" onClick={onClose} aria-label="Закрыть"><X className="w-4 h-4" /></button>
        </div>

        <div className="flex flex-wrap gap-1.5" aria-label="Готовые наборы">
          {PRESETS.map(pr => (
            <button key={pr.id} type="button" className="ui-btn" style={{ height: 30 }} title={pr.hint}
              onClick={() => setDraft(normalizeRegulation({ ...DEFAULT_REGULATION, ...pr.values }))}>
              {pr.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-5 gap-1" role="tablist" aria-label="Разделы параметров">
          {REGULATION_GROUPS.map(g => {
            const n = nonDefault(g.id);
            return (
              <button
                key={g.id}
                type="button"
                role="tab"
                aria-selected={group === g.id}
                className={`ui-btn ${group === g.id ? 'ui-btn-active' : ''}`}
                style={{ height: 34, fontSize: 12.5 }}
                onClick={() => setGroup(g.id)}
                title={g.hint}
              >
                {g.label}{n > 0 && <span className="num ml-1" style={{ color: 'var(--accent)' }}>·{n}</span>}
              </button>
            );
          })}
        </div>

        <div className="ui-card p-3.5 space-y-4 overflow-y-auto" style={{ minHeight: 0 }} role="tabpanel">
          <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>{groupInfo.hint}</div>
          {params.map((p, i) => (
            <div key={p.key} className={i > 0 ? 'border-t pt-3.5' : ''} style={{ borderColor: 'var(--border)' }}>
              {renderParam(p)}
            </div>
          ))}
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            className="ui-btn"
            style={{ height: 38 }}
            onClick={() => setDraft({ ...DEFAULT_REGULATION })}
            title="Вернуть все значения по умолчанию"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
          <button type="button" className="ui-btn flex-1" style={{ height: 38 }} onClick={onClose}>Отмена</button>
          <button type="submit" className="ui-btn ui-btn-primary flex-1" style={{ height: 38 }} disabled={pending === 0}>
            {pending > 0 ? `Применить (${pending})` : 'Без изменений'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default RegulationModal;
