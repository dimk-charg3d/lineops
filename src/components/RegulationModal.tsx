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
import { X, RotateCcw, SlidersHorizontal } from 'lucide-react';
import {
  Regulation, RegulationGroup, RegulationParam, NumberParam, DEFAULT_REGULATION, REGULATION_GROUPS, REGULATION_PARAMS, normalizeRegulation
} from '../services/regulation';

interface RegulationModalProps {
  isOpen: boolean;
  onClose: () => void;
  current: Regulation;
  onApply: (next: Regulation) => void;
}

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
    <div className="space-y-2" style={{ opacity: disabled ? 0.45 : 1 }}>
      <div className="flex items-center justify-between gap-3">
        <div className="text-[13.5px] font-medium text-[var(--text-1)]">{p.label}</div>
        <div className="flex items-center gap-1.5 shrink-0 bg-[var(--surface-2)]/80 px-2.5 py-1 rounded-md border border-[var(--border)]">
          <input
            type="text"
            inputMode="decimal"
            className="ui-input num text-right bg-transparent border-0 focus:outline-none"
            style={{ width: 64, height: 22, padding: 0, fontSize: 13 }}
            value={text}
            disabled={disabled}
            onChange={e => setText(e.target.value)}
            onBlur={commit}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }}
            aria-label={`${p.label}, ${p.unit}`}
          />
          {p.unit && <span className="text-[12px] font-medium text-[var(--text-3)] min-w-[20px]">{p.unit}</span>}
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
        className="w-full accent-sky-400 cursor-pointer"
        aria-label={p.label}
      />
      <div className="flex justify-between text-[11px] num text-[var(--text-3)]">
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

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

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
      <div className="pt-1">
        <button
          type="button"
          className="ui-tag text-[11px] text-sky-300 bg-sky-500/10 border-sky-500/30 hover:bg-sky-500/20 transition-colors"
          title="Вернуть значение по умолчанию"
          onClick={() => set({ [p.key]: DEFAULT_REGULATION[p.key] })}
        >
          изменено · {p.kind === 'bool' ? (DEFAULT_REGULATION[p.key] ? 'вкл.' : 'выкл.') : p.kind === 'choice' ? p.options.find(o => o.id === DEFAULT_REGULATION[p.key])?.label : fmt(DEFAULT_REGULATION[p.key] as number)} по умолч. ↺
        </button>
      </div>
    );

    if (p.kind === 'number') {
      return (
        <div key={p.key} className="p-3.5 rounded-lg border border-[var(--border)] bg-[var(--surface-1)]/60 hover:border-sky-500/30 transition-colors space-y-2.5">
          <NumberField p={p} value={draft[p.key] as number} disabled={disabled} onChange={v => set({ [p.key]: v })} />
          <div className="text-[12px] leading-relaxed" style={{ color: 'var(--text-3)' }}>{p.hint}</div>
          {mark}
        </div>
      );
    }

    if (p.kind === 'bool') {
      const on = !!draft[p.key];
      return (
        <div key={p.key} className="p-3.5 rounded-lg border border-[var(--border)] bg-[var(--surface-1)]/60 hover:border-sky-500/30 transition-colors space-y-2">
          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4 rounded accent-sky-500 cursor-pointer"
              checked={on}
              onChange={e => set({ [p.key]: e.target.checked })}
            />
            <span className="flex-1">
              <span className="block text-[13.5px] font-medium text-[var(--text-1)]">{p.label}</span>
              <span className="block text-[12px] leading-relaxed mt-0.5" style={{ color: 'var(--text-3)' }}>{p.hint}</span>
            </span>
          </label>
          {mark}
        </div>
      );
    }

    const selected = p.options.find(o => o.id === draft[p.key]) ?? p.options[0];
    return (
      <div key={p.key} className="p-3.5 rounded-lg border border-[var(--border)] bg-[var(--surface-1)]/60 hover:border-sky-500/30 transition-colors space-y-2.5">
        <div className="text-[13.5px] font-medium text-[var(--text-1)]">{p.label}</div>
        <div
          className="grid gap-2"
          style={{ gridTemplateColumns: p.options.length > 2 ? 'repeat(auto-fit, minmax(130px, 1fr))' : `repeat(${p.options.length}, 1fr)` }}
          role="radiogroup"
          aria-label={p.label}
        >
          {p.options.map(o => (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={selected.id === o.id}
              className={`ui-btn transition-all text-[12.5px] font-medium h-9 px-3 ${
                selected.id === o.id ? 'ui-btn-active !bg-sky-500/20 !border-sky-500/50 text-sky-200' : 'hover:bg-white/5'
              }`}
              onClick={() => set({ [p.key]: o.id })}
            >
              {o.label}
            </button>
          ))}
        </div>
        <div className="text-[12px] leading-relaxed" style={{ color: 'var(--text-3)' }}>{selected.hint}</div>
        {mark}
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs select-none animate-fadeIn"
      role="dialog"
      aria-modal="true"
      aria-label="Параметры смены"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <form
        className="ui-panel w-full max-w-3xl p-6 space-y-4 flex flex-col shadow-2xl border border-sky-500/30"
        style={{ maxHeight: 'calc(100vh - 48px)' }}
        onSubmit={e => {
          e.preventDefault();
          onApply(draft);
          onClose();
        }}
      >
        <div className="flex items-start justify-between gap-3 border-b pb-4" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center shrink-0">
              <SlidersHorizontal className="w-5 h-5 text-sky-400" />
            </div>
            <div>
              <h3 className="text-[18px] font-bold text-[var(--text-1)]">Параметры смены</h3>
              <p className="text-[12.5px] mt-0.5" style={{ color: 'var(--text-3)' }}>
                Действуют для новых вызовов и следующего подбора. Идущие работы не пересчитываются.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="ui-btn ui-btn-icon shrink-0 hover:bg-white/10"
            onClick={onClose}
            aria-label="Закрыть"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 p-1 rounded-xl bg-[var(--surface-2)]/60 border border-[var(--border)]" role="tablist" aria-label="Разделы параметров">
          {REGULATION_GROUPS.map(g => {
            const n = nonDefault(g.id);
            const active = group === g.id;
            return (
              <button
                key={g.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`ui-btn transition-all text-[12.5px] font-medium h-9 px-2 truncate ${
                  active ? 'ui-btn-active !bg-sky-500/20 !border-sky-500/40 text-sky-300' : 'hover:bg-white/5'
                }`}
                onClick={() => setGroup(g.id)}
                title={g.hint}
              >
                <span>{g.label}</span>
                {n > 0 && <span className="num ml-1 px-1 py-0.2 text-[10.5px] rounded bg-sky-500/30 text-sky-200">·{n}</span>}
              </button>
            );
          })}
        </div>

        <div className="space-y-3 overflow-y-auto pr-1" style={{ minHeight: 0 }} role="tabpanel">
          <div className="text-[12.5px] px-3.5 py-2.5 rounded-lg bg-sky-500/[0.05] border border-sky-500/15 text-[var(--text-2)] flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full bg-sky-400 shrink-0" />
            <span>{groupInfo.hint}</span>
          </div>
          {params.map(p => renderParam(p))}
        </div>

        <div className="flex items-center gap-2.5 pt-3 border-t" style={{ borderColor: 'var(--border)' }}>
          <button
            type="button"
            className="ui-btn h-9.5 px-3 hover:border-sky-500/40"
            onClick={() => setDraft({ ...DEFAULT_REGULATION })}
            title="Вернуть все значения по умолчанию"
          >
            <RotateCcw className="w-4 h-4 text-sky-400" />
          </button>
          <button type="button" className="ui-btn flex-1 h-9.5" onClick={onClose}>
            Отмена
          </button>
          <button
            type="submit"
            className="ui-btn ui-btn-primary flex-1 h-9.5 font-medium"
            disabled={pending === 0}
          >
            {pending > 0 ? `Применить (${pending})` : 'Без изменений'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default RegulationModal;
