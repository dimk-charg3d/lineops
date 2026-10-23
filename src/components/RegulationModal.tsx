/**
 * ============================================================================
 * РЕГЛАМЕНТ СМЕНЫ (REGULATION MODAL)
 * ----------------------------------------------------------------------------
 * Норматив прибытия бригады к борту (по заданию — 15 минут), что важнее при
 * нехватке людей (AOG или норматив), время ожидания ответа инженера и скорость
 * ремонта в симуляции. Меняется для новых вызовов; идущие работы не пересчитываются.
 * ============================================================================
 */

import React, { useState, useEffect } from 'react';
import { X, RotateCcw } from 'lucide-react';
import { Regulation, PriorityMode, DEFAULT_REGULATION, REGULATION_LIMITS } from '../services/regulation';

interface RegulationModalProps {
  isOpen: boolean;
  onClose: () => void;
  current: Regulation;
  onApply: (next: Regulation) => void;
}

const Slider: React.FC<{
  label: string; hint: string; value: number; min: number; max: number; unit: string; onChange: (v: number) => void;
}> = ({ label, hint, value, min, max, unit, onChange }) => (
  <div className="space-y-1.5">
    <div className="flex items-baseline justify-between gap-3">
      <div className="text-[13.5px] font-medium">{label}</div>
      <div className="num font-semibold">{value} {unit}</div>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      value={value}
      onChange={e => onChange(parseInt(e.target.value))}
      className="w-full"
      aria-label={label}
    />
    <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>{hint}</div>
  </div>
);

const PRIORITY_OPTIONS: { id: PriorityMode; label: string; hint: string }[] = [
  { id: 'AOG_FIRST', label: 'Сначала AOG', hint: 'Борт на земле получает людей первым, даже если норматив уже не выдержать.' },
  { id: 'SLA_FIRST', label: 'Сначала норматив', hint: 'Первыми обслуживаются вызовы, которые успевают в норматив. AOG выигрывает только при равных шансах.' }
];

export const RegulationModal: React.FC<RegulationModalProps> = ({ isOpen, onClose, current, onApply }) => {
  const [sla, setSla] = useState(current.slaMinutes);
  const [speedup, setSpeedup] = useState(current.repairSpeedup);
  const [priorityMode, setPriorityMode] = useState<PriorityMode>(current.priorityMode);
  const [replySec, setReplySec] = useState(current.replySec);
  const [aogReplySec, setAogReplySec] = useState(current.aogReplySec);

  useEffect(() => {
    if (isOpen) {
      setSla(current.slaMinutes);
      setSpeedup(current.repairSpeedup);
      setPriorityMode(current.priorityMode);
      setReplySec(current.replySec);
      setAogReplySec(current.aogReplySec);
    }
  }, [isOpen, current.slaMinutes, current.repairSpeedup, current.priorityMode, current.replySec, current.aogReplySec]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 animate-fadeIn" role="dialog" aria-modal="true">
      <form
        className="ui-panel w-full max-w-md p-5 space-y-4"
        onSubmit={e => {
          e.preventDefault();
          onApply({ slaMinutes: sla, priorityMode, replySec, aogReplySec, repairSpeedup: speedup });
          onClose();
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-[16px] font-bold">Настройки регламента</h3>
            <p className="text-[13px] mt-0.5" style={{ color: 'var(--text-3)' }}>Действует для новых вызовов. Идущие работы не пересчитываются.</p>
          </div>
          <button type="button" className="ui-btn ui-btn-icon" onClick={onClose} aria-label="Закрыть"><X className="w-4 h-4" /></button>
        </div>

        <div className="ui-card p-3.5 space-y-4">
          <Slider
            label="Норматив прибытия бригады"
            hint={`По заданию ${DEFAULT_REGULATION.slaMinutes} минут. Если никто не успевает, вызов уходит начальнику смены.`}
            value={sla}
            min={REGULATION_LIMITS.slaMinutes.min}
            max={REGULATION_LIMITS.slaMinutes.max}
            unit="мин"
            onChange={setSla}
          />
          <div className="border-t pt-3.5 space-y-2" style={{ borderColor: 'var(--border)' }}>
            <div className="text-[13.5px] font-medium">Что важнее при нехватке людей</div>
            <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="Что важнее при нехватке людей">
              {PRIORITY_OPTIONS.map(o => (
                <button
                  key={o.id}
                  type="button"
                  role="radio"
                  aria-checked={priorityMode === o.id}
                  className={`ui-btn ${priorityMode === o.id ? 'ui-btn-active' : ''}`}
                  style={{ height: 36 }}
                  onClick={() => setPriorityMode(o.id)}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>{PRIORITY_OPTIONS.find(o => o.id === priorityMode)!.hint}</div>
          </div>
          <div className="border-t pt-3.5" style={{ borderColor: 'var(--border)' }}>
            <Slider
              label="Ожидание ответа на обычный вызов"
              hint="Если инженер не ответил за это время, вызов передаётся другому."
              value={replySec}
              min={REGULATION_LIMITS.replySec.min}
              max={REGULATION_LIMITS.replySec.max}
              unit="с"
              onChange={setReplySec}
            />
          </div>
          <div className="border-t pt-3.5" style={{ borderColor: 'var(--border)' }}>
            <Slider
              label="Ожидание ответа на AOG"
              hint="Для AOG ждут меньше, а неотвеченная тревога уходит диспетчеру."
              value={aogReplySec}
              min={REGULATION_LIMITS.aogReplySec.min}
              max={REGULATION_LIMITS.aogReplySec.max}
              unit="с"
              onChange={setAogReplySec}
            />
          </div>
          <div className="border-t pt-3.5" style={{ borderColor: 'var(--border)' }}>
            <Slider
              label="Скорость ремонта в симуляции"
              hint="Работа на борту по справочнику идёт 10–30 минут. Здесь она сжимается, чтобы не ждать в демонстрации."
              value={speedup}
              min={REGULATION_LIMITS.repairSpeedup.min}
              max={REGULATION_LIMITS.repairSpeedup.max}
              unit="×"
              onChange={setSpeedup}
            />
          </div>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            className="ui-btn"
            style={{ height: 38 }}
            onClick={() => { setSla(DEFAULT_REGULATION.slaMinutes); setSpeedup(DEFAULT_REGULATION.repairSpeedup); setPriorityMode(DEFAULT_REGULATION.priorityMode); setReplySec(DEFAULT_REGULATION.replySec); setAogReplySec(DEFAULT_REGULATION.aogReplySec); }}
            title="Вернуть значения по умолчанию"
          >
            <RotateCcw className="w-4 h-4" />
          </button>
          <button type="button" className="ui-btn flex-1" style={{ height: 38 }} onClick={onClose}>Отмена</button>
          <button type="submit" className="ui-btn ui-btn-primary flex-1" style={{ height: 38 }}>Применить</button>
        </div>
      </form>
    </div>
  );
};

export default RegulationModal;
