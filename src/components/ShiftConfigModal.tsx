/**
 * ============================================================================
 * ЧИСЛЕННОСТЬ СМЕНЫ И ПАРК СПЕЦТРАНСПОРТА (SHIFT CONFIG MODAL)
 * ----------------------------------------------------------------------------
 * Позволяет проверить алгоритм на другой смене: усиленной или урезанной.
 * Половина машин закрепляется за сотрудниками, остальные встают на автопарки
 * и выдаются по вызову. После изменения смена расставляется по базам заново.
 * ============================================================================
 */

import React, { useState, useEffect } from 'react';
import { ThemeMode, AirfieldMode } from '../types';
import { X, Minus, Plus } from 'lucide-react';

interface ShiftConfigModalProps {
  airfieldMode?: AirfieldMode;
  isOpen: boolean;
  onClose: () => void;
  onApplyShift: (b1Count: number, b2Count: number, catACount: number, vehiclesCount: number, couriersCount: number) => void;
  currentB1: number;
  currentB2: number;
  currentCatA: number;
  currentVehicles: number;
  /** Шаттлы ЗИП */
  currentCouriers: number;
  theme: ThemeMode;
}

const Stepper: React.FC<{ label: string; hint: string; value: number; max: number; onChange: (v: number) => void }> = ({ label, hint, value, max, onChange }) => (
  <div className="flex items-center gap-3">
    <div className="flex-1 min-w-0">
      <div className="text-[13.5px] font-medium">{label}</div>
      <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>{hint}</div>
    </div>
    <button type="button" className="ui-btn ui-btn-icon" onClick={() => onChange(Math.max(0, value - 1))} aria-label={`Меньше: ${label}`}><Minus className="w-4 h-4" /></button>
    <input
      type="number"
      min={0}
      max={max}
      value={value}
      onChange={e => onChange(Math.max(0, Math.min(max, parseInt(e.target.value) || 0)))}
      className="ui-input num text-center font-semibold"
      style={{ width: 64 }}
      aria-label={label}
    />
    <button type="button" className="ui-btn ui-btn-icon" onClick={() => onChange(Math.min(max, value + 1))} aria-label={`Больше: ${label}`}><Plus className="w-4 h-4" /></button>
  </div>
);

export const ShiftConfigModal: React.FC<ShiftConfigModalProps> = ({
  airfieldMode,
  isOpen,
  onClose,
  onApplyShift,
  currentB1,
  currentB2,
  currentCatA,
  currentVehicles,
  currentCouriers
}) => {
  const [b1, setB1] = useState(currentB1);
  const [b2, setB2] = useState(currentB2);
  const [catA, setCatA] = useState(currentCatA);
  const [vehicles, setVehicles] = useState(currentVehicles);
  const [couriers, setCouriers] = useState(currentCouriers);

  useEffect(() => {
    if (isOpen) {
      setB1(currentB1);
      setB2(currentB2);
      setCatA(currentCatA);
      setVehicles(currentVehicles);
      setCouriers(currentCouriers);
    }
  }, [isOpen, currentB1, currentB2, currentCatA, currentVehicles, currentCouriers]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;
  const total = b1 + b2 + catA;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 animate-fadeIn"
      role="dialog"
      aria-modal="true"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <form
        className="ui-panel w-full max-w-md p-5 space-y-4"
        onSubmit={e => {
          e.preventDefault();
          onApplyShift(b1, b2, catA, vehicles, couriers);
          onClose();
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-[16px] font-bold">Состав смены</h3>
            <p className="text-[13px] mt-0.5" style={{ color: 'var(--text-3)' }}>Смена будет расставлена по базам заново, вызовы вернутся в очередь.</p>
          </div>
          <button type="button" className="ui-btn ui-btn-icon" onClick={onClose} aria-label="Закрыть"><X className="w-4 h-4" /></button>
        </div>

        <div className="ui-card p-3.5 space-y-3.5">
          <Stepper label="B1" hint="Планер и двигатели" value={b1} max={60} onChange={setB1} />
          <Stepper label="B2" hint="Авионика и электрооборудование" value={b2} max={60} onChange={setB2} />
          <Stepper label="A" hint="Линейные техники" value={catA} max={60} onChange={setCatA} />
          <div className="border-t pt-3.5" style={{ borderColor: 'var(--border)' }}>
            <Stepper label="Спецавтомобили" hint="Стоят на автопарках, инженер берёт машину по вызову" value={vehicles} max={50} onChange={setVehicles} />
          </div>
          {airfieldMode !== 'VDNKH' && (
            <Stepper label="Шаттлы ЗИП" hint="Везут детали со складов к бортам, пока бригада идёт напрямую" value={couriers} max={10} onChange={setCouriers} />
          )}
        </div>

        <div className="flex items-center justify-between text-[13px]">
          <span style={{ color: 'var(--text-3)' }}>Всего в смене</span>
          <span className="num font-semibold">{total} чел. · {vehicles} машин{airfieldMode !== 'VDNKH' ? ` · ${couriers} шаттл. ЗИП` : ''}</span>
        </div>

        <div className="flex gap-2">
          <button type="button" className="ui-btn flex-1" style={{ height: 38 }} onClick={onClose}>Отмена</button>
          <button type="submit" className="ui-btn ui-btn-primary flex-1" style={{ height: 38 }} disabled={total === 0}>Применить</button>
        </div>
      </form>
    </div>
  );
};

export default ShiftConfigModal;
