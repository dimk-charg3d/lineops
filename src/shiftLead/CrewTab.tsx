/**
 * Смена: люди, численность и регламент. Приём и снятие сотрудников идут
 * обычными командами ядра; пересборка численности предупреждает, что идущие
 * вызовы вернутся в очередь.
 */
import React, { useEffect, useState } from 'react';
import { Car, Pencil, RotateCcw, Settings2, ShieldCheck, UserMinus, UserPlus, Users } from 'lucide-react';
import type { EngineCommand } from '../engine/ShiftEngine';
import type { CategoryCode, Facility, VehicleKind, Worker } from '../types';
import type { Regulation as Reg } from '../services/regulation';
const RegulationModal = React.lazy(() => import('../components/RegulationModal'));
import { DEFAULT_POSITION, validateNewWorker, type NewWorkerInput } from '../engine/roster';
import { CATEGORY_NAME, workerStatusOf } from '../utils/workerStatus';
import { formatSimClock } from '../utils/time';
import { getVehiclePool, gseSummary } from '../services/vehiclePool';
import { VEHICLE_KIND_LABELS } from '../constants';
import { Inset, Panel } from './ui';

const CATEGORIES: CategoryCode[] = ['B1', 'B2', 'A'];
const hasKinds = (k: Partial<Record<VehicleKind, number>>) => Object.values(k).some(v => (v ?? 0) > 0);

export interface CrewTabProps {
  workers: Worker[];
  facilities: Facility[];
  regulation: Reg;
  shiftCounts: { b1: number; b2: number; catA: number; vehicles: number; couriers?: number };
  simClockSec: number;
  connectedEngineers: string[];
  send: (cmd: EngineCommand) => void;
}

const emptyHire = (baseId: string): NewWorkerInput => ({
  lastName: '', firstName: '', middleName: '', categoryCode: 'B1', baseId,
  vehicle: 'WALK', position: DEFAULT_POSITION.B1, phone: '', aircraftGroups: ['NARROW', 'WIDE', 'REGIONAL']
});

export const CrewTab: React.FC<CrewTabProps> = ({ workers, facilities, regulation, shiftCounts, simClockSec, connectedEngineers, send }) => {
  const bases = facilities.filter(f => f.type !== 'PARKING');
  const [hire, setHire] = useState<NewWorkerInput>(() => emptyHire(bases[0]?.id ?? ''));
  const [hireOpen, setHireOpen] = useState(false);
  const [editing, setEditing] = useState<Worker | null>(null);
  const [edit, setEdit] = useState<{ name: string; phone: string; categoryCode: CategoryCode; offShift: boolean } | null>(null);
  const [counts, setCounts] = useState(shiftCounts);
  const [regOpen, setRegOpen] = useState(false);
  const [confirmConfig, setConfirmConfig] = useState(false);
  const connected = new Set(connectedEngineers);
  const pool = getVehiclePool();
  const gse = gseSummary();
  const [park, setPark] = useState(() => pool.map(p => ({ id: p.id, label: p.label, capacity: p.capacity, kinds: { ...(p.kindsCapacity ?? {}) } as Partial<Record<VehicleKind, number>> })));
  useEffect(() => {
    if (park.length === 0 && pool.length > 0) {
      setPark(pool.map(p => ({ id: p.id, label: p.label, capacity: p.capacity, kinds: { ...(p.kindsCapacity ?? {}) } })));
    }
  }, [park.length, pool.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const hireError = validateNewWorker({ ...hire, baseId: hire.baseId || bases[0]?.id || '' }, facilities);

  const beginEdit = (w: Worker) => {
    setEditing(w);
    setEdit({ name: w.fullName ?? w.name, phone: w.phone ?? '', categoryCode: w.categoryCode, offShift: !!w.offShift });
  };
  const saveEdit = () => {
    if (!editing || !edit) return;
    send({ type: 'UPDATE_WORKER', workerId: editing.id, updates: { fullName: edit.name, name: edit.name.split(/\s+/)[0] || editing.name, phone: edit.phone, categoryCode: edit.categoryCode, offShift: edit.offShift } });
    setEditing(null); setEdit(null);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_380px] xl:grid-cols-[minmax(0,1.2fr)_380px_340px] gap-3">
      <div className="space-y-3 min-w-0">
        <Panel
          title="Сотрудники на смене" count={workers.length}
          icon={<Users className="w-4 h-4" />}
          right={
            <button className={`ui-btn ui-btn-sm ${hireOpen ? 'ui-btn-active' : ''}`} onClick={() => setHireOpen(v => !v)}>
              <UserPlus className="w-3.5 h-3.5" /> Принять
            </button>
          }
        >

          {hireOpen && (
            <form className="rounded-lg p-3 mb-3 space-y-2.5" style={{ background: 'var(--surface-2)' }} onSubmit={e => { e.preventDefault(); if (!hireError) { send({ type: 'ADD_WORKER', worker: { ...hire, baseId: hire.baseId || bases[0]?.id || '' } }); setHire(emptyHire(hire.baseId || bases[0]?.id || '')); setHireOpen(false); } }}>
              <div className="grid grid-cols-2 gap-3">
                <input className="ui-input" placeholder="Фамилия" value={hire.lastName} onChange={e => setHire({ ...hire, lastName: e.target.value })} />
                <input className="ui-input" placeholder="Имя" value={hire.firstName} onChange={e => setHire({ ...hire, firstName: e.target.value })} />
                <div className="ui-seg w-full">{CATEGORIES.map(c => <button key={c} type="button" data-active={hire.categoryCode === c} onClick={() => setHire({ ...hire, categoryCode: c })} className="flex-1 num">{c}</button>)}</div>
                <select className="ui-input" value={hire.baseId} onChange={e => setHire({ ...hire, baseId: e.target.value })}>{bases.map(b => <option key={b.id} value={b.id}>{b.code}</option>)}</select>
                <select className="ui-input" value={hire.vehicle} onChange={e => setHire({ ...hire, vehicle: e.target.value as 'WALK' | 'APRON_VEHICLE' })}>
                  <option value="WALK">Пешком</option><option value="APRON_VEHICLE">Служебная машина</option>
                </select>
                <input className="ui-input num" placeholder="Телефон" value={hire.phone ?? ''} onChange={e => setHire({ ...hire, phone: e.target.value })} />
              </div>
              {hireError && (hire.lastName || hire.firstName) && <div className="text-[12.5px] font-medium" style={{ color: 'var(--danger)' }}>{hireError}</div>}
              <div className="flex gap-2 pt-1">
                <button className="ui-btn ui-btn-primary flex-1" type="submit" disabled={!!hireError}>Принять на смену</button>
                <button className="ui-btn" type="button" onClick={() => setHireOpen(false)}>Отмена</button>
              </div>
            </form>
          )}

          <div className="space-y-0.5 max-h-[calc(100vh-230px)] overflow-y-auto -mx-1 px-1">
            {workers.map(w => {
              const st = w.offShift ? { label: 'не на смене', color: 'var(--text-3)' } : w.awaitingAck ? { label: 'не ответил', color: 'var(--warn)' } : workerStatusOf(w);
              return (
                <div key={w.id} className="rounded-lg px-2.5 py-2 hover:bg-[var(--surface-2)]">
                  <div className="flex items-center gap-3">
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: st.color }} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <span className="text-[13px] font-semibold text-[var(--text)] truncate">{w.name}</span>
                        <span className="ui-tag num font-bold">{w.categoryCode}</span>
                        {!w.offShift && !connected.has(w.id) && <span className="ui-tag ui-tag-warn" title="Нет подключения телефона к серверу">телефон не в сети</span>}
                      </div>
                      <div className="text-[12.5px] truncate mt-0.5" style={{ color: 'var(--text-3)' }}>
                        {w.position ?? DEFAULT_POSITION[w.categoryCode]} · {facilities.find(f => f.id === w.baseId)?.code ?? w.baseId} · {st.label}
                        {w.currentTaskId ? ` · вызов ${w.currentTaskId}` : ''}
                      </div>
                    </div>
                    <button className="ui-btn ui-btn-icon ui-btn-sm" onClick={() => beginEdit(w)} title="Изменить сотрудника"><Pencil className="w-3.5 h-3.5" /></button>
                    <button className="ui-btn ui-btn-icon ui-btn-sm" disabled={!!w.currentTaskId} title={w.currentTaskId ? 'Сначала снимите с вызова' : 'Снять со смены'} onClick={() => send({ type: 'REMOVE_WORKER', workerId: w.id })}><UserMinus className="w-3.5 h-3.5" /></button>
                  </div>
                  {editing?.id === w.id && edit && (
                    <div className="mt-2 rounded-lg p-3 space-y-2.5" style={{ background: 'var(--surface-2)' }}>
                      <div className="grid grid-cols-2 gap-3">
                        <input className="ui-input" value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} aria-label="ФИО" />
                        <input className="ui-input num" value={edit.phone} onChange={e => setEdit({ ...edit, phone: e.target.value })} aria-label="Телефон" />
                        <div className="ui-seg w-full">{CATEGORIES.map(c => <button key={c} type="button" data-active={edit.categoryCode === c} onClick={() => setEdit({ ...edit, categoryCode: c })} className="flex-1 num">{c}</button>)}</div>
                        <label className="flex items-center gap-2 text-[13px] font-medium"><input type="checkbox" checked={edit.offShift} onChange={e => setEdit({ ...edit, offShift: e.target.checked })} /> не на смене</label>
                      </div>
                      <div className="flex gap-2">
                        <button className="ui-btn ui-btn-sm ui-btn-primary" onClick={saveEdit}>Сохранить</button>
                        <button className="ui-btn ui-btn-sm" onClick={() => { setEditing(null); setEdit(null); }}>Отмена</button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </Panel>
      </div>

      <div className="space-y-3 min-w-0">
        <Panel title="Численность и автопарк" icon={<Settings2 className="w-4 h-4" />}>
          <div className="grid grid-cols-2 gap-2">
            {([['b1', 'B1'], ['b2', 'B2'], ['catA', 'A'], ['vehicles', 'машины']] as const).map(([k, label]) => (
              <label key={k} className="text-[12px] font-semibold" style={{ color: 'var(--text-3)' }}>{label}
                <input className="ui-input num mt-1" type="number" min={0} max={200} value={counts[k]} onChange={e => setCounts({ ...counts, [k]: Math.max(0, Math.min(200, Number(e.target.value) || 0)) })} />
              </label>
            ))}
          </div>
          <div className="text-[12.5px] mt-2.5" style={{ color: 'var(--danger)' }}>Пересборка смены снимет текущие бригады: все вызовы вернутся в очередь.</div>
          {!confirmConfig ? (
            <button className="ui-btn w-full mt-2" onClick={() => setConfirmConfig(true)}>Пересобрать смену</button>
          ) : (
            <div className="flex gap-2 mt-2">
              <button className="ui-btn ui-btn-danger flex-1" onClick={() => { send({ type: 'CONFIGURE_SHIFT', ...counts }); setConfirmConfig(false); }}>Точно пересобрать</button>
              <button className="ui-btn" onClick={() => setConfirmConfig(false)}>Отмена</button>
            </div>
          )}
        </Panel>

        <Panel title="Автопарки и спецтехника" icon={<Car className="w-4 h-4" />} right={<button className="ui-btn ui-btn-sm" onClick={() => send({ type: 'SET_VEHICLE_PARK', parkings: park.map(p => ({ id: p.id, capacity: p.capacity, kinds: p.kinds })) })}>Сохранить парк</button>}>
          <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
            {park.map((p, pi) => (
              <details key={p.id} className="rounded-lg px-3 py-2" style={{ background: 'var(--surface-2)' }}>
                <summary className="cursor-pointer flex items-baseline gap-2 text-[13px] font-semibold text-[var(--text)]">
                  <span className="truncate">{p.label}</span>
                  <span className="num ml-auto font-normal" style={{ color: 'var(--text-3)' }}>{p.capacity} машин</span>
                </summary>
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <label className="text-[12px] font-medium" style={{ color: 'var(--text-3)' }}>служебные машины
                    <input className="ui-input num mt-1" type="number" min={0} max={200} value={p.capacity}
                      onChange={e => setPark(prev => prev.map((x, i) => i === pi ? { ...x, capacity: Math.max(0, Math.min(200, Number(e.target.value) || 0)) } : x))} />
                  </label>
                  {(Object.keys(VEHICLE_KIND_LABELS) as VehicleKind[]).map(k => {
                    return (
                      <label key={k} className="text-[12px] font-medium" style={{ color: 'var(--text-3)' }}>{VEHICLE_KIND_LABELS[k]}
                        <input className="ui-input num mt-1" type="number" min={0} max={100} value={p.kinds[k] ?? 0}
                          onChange={e => setPark(prev => prev.map((x, i) => i === pi ? { ...x, kinds: { ...x.kinds, [k]: Math.max(0, Math.min(100, Number(e.target.value) || 0)) } } : x))} />
                      </label>
                    );
                  })}
                </div>
                {!hasKinds(p.kinds) && <div className="text-[12px] mt-1.5" style={{ color: 'var(--text-3)' }}>Все виды на нуле.</div>}
              </details>
            ))}
            {gse.map(g => (
              <div key={`total-${g.kind}`} className="flex items-baseline gap-2 text-[13px] pt-1">
                <span className="truncate font-medium" style={{ color: 'var(--text-2)' }}>{VEHICLE_KIND_LABELS[g.kind]}</span>
                <span className="num ml-auto font-semibold" style={{ color: g.free === 0 ? 'var(--danger)' : 'var(--text-3)' }}>свободно {g.free} из {g.total}</span>
              </div>
            ))}
          </div>
        </Panel>
      </div>

      <div className="space-y-3 min-w-0">
        <Panel title="Регламент и нормативы" icon={<ShieldCheck className="w-4 h-4" />} right={<button className="ui-btn ui-btn-sm" onClick={() => setRegOpen(true)}><Pencil className="w-3.5 h-3.5" /> Изменить</button>}>
          <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-[13px]">
            <div>Норматив SLA: <b className="num text-[var(--ok)]">{regulation.slaMinutes} мин</b></div>
            <div>Ожидание ответа: <b className="num">{regulation.replySec} с</b></div>
            <div>Порог очереди: <b className="num">{regulation.anomalyQueueMin} мин</b></div>
            <div>Порог реакции: <b className="num">{regulation.anomalyReplySec} с</b></div>
            <div>Застой в пути: <b className="num">{regulation.anomalyRouteStallSec} с</b></div>
            <div>Потеря GPS: <b className="num">{regulation.anomalyGpsLostSec} с</b></div>
          </div>
        </Panel>

        <Inset>
          <div className="flex items-center gap-2 mb-0.5">
            <RotateCcw className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
            <span className="text-[12.5px] font-semibold" style={{ color: 'var(--text)' }}>Смена активна</span>
          </div>
          <div className="text-[12.5px]" style={{ color: 'var(--text-2)' }}>
            <span className="num font-semibold text-[var(--text)]">{formatSimClock(simClockSec, 0)}</span> с начала. Настройки каталога и состава не пересчитывают идущие работы молча.
          </div>
        </Inset>
      </div>

      {regOpen && (
        <React.Suspense fallback={null}>
          <RegulationModal isOpen={regOpen} current={regulation as unknown as Reg} onClose={() => setRegOpen(false)} onApply={next => {
            const diff = Object.fromEntries(Object.entries(next).filter(([k, v]) => (regulation as unknown as Record<string, unknown>)[k] !== v));
            if (Object.keys(diff).length) send({ type: 'SET_REGULATION', regulation: diff });
          }} />
        </React.Suspense>
      )}
    </div>
  );
};

export default CrewTab;
