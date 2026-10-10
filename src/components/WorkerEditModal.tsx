/**
 * ============================================================================
 * КАРТОЧКА СОТРУДНИКА (WORKER EDIT MODAL)
 * ----------------------------------------------------------------------------
 * Имитация входных данных, которые в промышленной версии приходят из табеля
 * смены и системы геолокации. Здесь можно:
 *   - изменить квалификацию (B1 / B2 / A) и базу приписки;
 *   - выдать или забрать закрепленный спецавтомобиль;
 *   - задать местоположение: на стоянке, кликом по карте или вводом координат.
 * Изменения сразу учитываются ядром назначения в следующих вызовах.
 * ============================================================================
 */

import React, { useState, useEffect, useMemo } from 'react';
import { Worker, CategoryCode, ThemeMode, Stand, Facility } from '../types';
import { SVO_STANDS, SVO_FACILITIES } from '../constants';
import { X, Crosshair, Smartphone } from 'lucide-react';

interface WorkerEditModalProps {
  worker: Worker | null;
  isOpen: boolean;
  onClose: () => void;
  onSaveWorker: (workerId: string, updates: Partial<Worker>) => void;
  theme: ThemeMode;
  stands?: Stand[];
  facilities?: Facility[];
  /** Перейти в режим указания местоположения кликом по карте */
  onPickOnMap?: (worker: Worker) => void;
  onOpenPhone?: (workerId: string) => void;
}

const CATEGORY: { code: CategoryCode; name: string; category: Worker['category'] }[] = [
  { code: 'B1', name: 'Планер и двигатели', category: 'ENGINES_AIRFRAME' },
  { code: 'B2', name: 'Авионика', category: 'AVIONICS' },
  { code: 'A', name: 'Линейный техник', category: 'GENERAL_MECHANIC' }
];

// Карта перрона: 100 × 100 условных единиц = 4000 × 2800 м
const toMetersX = (x: number) => Math.round(x * 40);
const toMetersY = (y: number) => Math.round(y * 28);

export const WorkerEditModal: React.FC<WorkerEditModalProps> = ({
  worker,
  isOpen,
  onClose,
  onSaveWorker,
  stands,
  facilities,
  onPickOnMap,
  onOpenPhone
}) => {
  const availableStands = useMemo(() => (stands && stands.length > 0 ? stands : SVO_STANDS), [stands]);
  const availableFacilities = useMemo(() => (facilities && facilities.length > 0 ? facilities : SVO_FACILITIES), [facilities]);

  const [categoryCode, setCategoryCode] = useState<CategoryCode>('B1');
  const [baseId, setBaseId] = useState('');
  const [hasVehicle, setHasVehicle] = useState(false);
  const [targetStandId, setTargetStandId] = useState('');
  const [xMeters, setXMeters] = useState(0);
  const [yMeters, setYMeters] = useState(0);

  const workerId = worker?.id;
  useEffect(() => {
    if (!worker) return;
    setCategoryCode(worker.categoryCode);
    setBaseId(worker.baseId);
    setHasVehicle(worker.vehicle === 'APRON_VEHICLE');
    setTargetStandId('');
    setXMeters(toMetersX(worker.x));
    setYMeters(toMetersY(worker.y));
    // Форма заполняется при открытии карточки, а не на каждый тик симуляции
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workerId, isOpen]);

  if (!isOpen || !worker) return null;

  const isBusy = worker.status !== 'FREE_STATIONARY' && worker.status !== 'FREE_PATROLLING';

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const updates: Partial<Worker> = {
      categoryCode,
      category: CATEGORY.find(c => c.code === categoryCode)!.category,
      baseId
    };
    if (!isBusy) {
      // Машина из общего пула остается за сотрудником до возврата на автопарк
      if (!worker.borrowedVehicleFrom) updates.vehicle = hasVehicle ? 'APRON_VEHICLE' : 'WALK';
      const stand = availableStands.find(s => s.id === targetStandId);
      const x = stand ? stand.x : Math.max(0, Math.min(100, xMeters / 40));
      const y = stand ? stand.y : Math.max(0, Math.min(100, yMeters / 28));
      if (Math.abs(x - worker.x) > 0.05 || Math.abs(y - worker.y) > 0.05) {
        // Перемещенный вручную сотрудник остается на новом месте, а не уходит по маршруту обхода
        Object.assign(updates, { x, y, status: 'FREE_STATIONARY', pathWaypoints: undefined, currentSegmentIndex: undefined, isPatrolPreference: false });
      }
    }
    onSaveWorker(worker.id, updates);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 animate-fadeIn" role="dialog" aria-modal="true">
      <form className="ui-panel w-full max-w-md p-5 space-y-4" onSubmit={handleSave}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-[16px] font-bold truncate">{worker.name}</h3>
            <p className="text-[13px] mt-0.5" style={{ color: 'var(--text-3)' }}>
              Табельный № <span className="num">{worker.id}</span> · вызовов за смену: <span className="num">{worker.dispatchedCount || 0}</span>
            </p>
          </div>
          <div className="flex gap-2 shrink-0">
            {onOpenPhone && (
              <button type="button" className="ui-btn ui-btn-icon" onClick={() => { onOpenPhone(worker.id); onClose(); }} title="Открыть телефон сотрудника" aria-label="Телефон сотрудника">
                <Smartphone className="w-4 h-4" />
              </button>
            )}
            <button type="button" className="ui-btn ui-btn-icon" onClick={onClose} aria-label="Закрыть"><X className="w-4 h-4" /></button>
          </div>
        </div>

        <div>
          <div className="ui-label mb-1.5">Квалификация</div>
          <div className="grid grid-cols-3 gap-2">
            {CATEGORY.map(c => (
              <button
                type="button"
                key={c.code}
                onClick={() => setCategoryCode(c.code)}
                className={`ui-card p-2.5 text-left cursor-pointer ${categoryCode === c.code ? '' : 'hover:border-[var(--border-strong)]'}`}
                style={categoryCode === c.code ? { borderColor: 'var(--accent)', background: 'var(--accent-soft)' } : undefined}
                aria-pressed={categoryCode === c.code}
              >
                <div className="num text-[14px] font-bold">{c.code}</div>
                <div className="text-[11.5px] leading-tight mt-0.5" style={{ color: 'var(--text-3)' }}>{c.name}</div>
              </button>
            ))}
          </div>
        </div>

        <label className="block">
          <span className="ui-label">База приписки</span>
          <select className="ui-input mt-1.5" value={baseId} onChange={e => setBaseId(e.target.value)}>
            {availableFacilities.map(fac => <option key={fac.id} value={fac.id}>{fac.name}</option>)}
          </select>
        </label>

        {isBusy ? (
          <div className="ui-card p-3 text-[12.5px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
            Сотрудник сейчас на вызове. Местоположение и транспорт можно изменить, когда он освободится.
          </div>
        ) : (
          <>
            <label className="flex items-center gap-2.5 text-[13.5px] cursor-pointer">
              <input type="checkbox" checked={hasVehicle} disabled={!!worker.borrowedVehicleFrom} onChange={e => setHasVehicle(e.target.checked)} />
              <span>Закреплен спецавтомобиль <span style={{ color: 'var(--text-3)' }}>(20 км/ч вместо 4.5 пешком)</span></span>
            </label>

            <div>
              <div className="ui-label mb-1.5">Местоположение</div>
              <select className="ui-input" value={targetStandId} onChange={e => setTargetStandId(e.target.value)}>
                <option value="">По координатам ниже</option>
                {availableStands.map(stand => <option key={stand.id} value={stand.id}>У стоянки {stand.label}</option>)}
              </select>
              <div className="grid grid-cols-[1fr_1fr_auto] gap-2 mt-2">
                <label className="block">
                  <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>X, м (0–4000)</span>
                  <input className="ui-input num mt-1" type="number" min={0} max={4000} step={10} value={xMeters} disabled={!!targetStandId} onChange={e => setXMeters(Number(e.target.value))} />
                </label>
                <label className="block">
                  <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>Y, м (0–2800)</span>
                  <input className="ui-input num mt-1" type="number" min={0} max={2800} step={10} value={yMeters} disabled={!!targetStandId} onChange={e => setYMeters(Number(e.target.value))} />
                </label>
                {onPickOnMap && (
                  <button type="button" className="ui-btn self-end" onClick={() => { onPickOnMap(worker); onClose(); }} title="Указать новое место кликом по карте">
                    <Crosshair className="w-4 h-4" /> На карте
                  </button>
                )}
              </div>
            </div>
          </>
        )}

        <div className="flex gap-2 pt-1">
          <button type="button" className="ui-btn flex-1" style={{ height: 38 }} onClick={onClose}>Отмена</button>
          <button type="submit" className="ui-btn ui-btn-primary flex-1" style={{ height: 38 }}>Сохранить</button>
        </div>
      </form>
    </div>
  );
};

export default WorkerEditModal;
