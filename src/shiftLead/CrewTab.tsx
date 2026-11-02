/**
 * Смена: люди, численность и регламент. Приём и снятие сотрудников идут
 * обычными командами ядра; пересборка численности предупреждает, что идущие
 * вызовы вернутся в очередь.
 */
import React, { useEffect, useState } from 'react';
import { Pencil, RotateCcw, Settings2, UserMinus, UserPlus } from 'lucide-react';
import type { EngineCommand } from '../engine/ShiftEngine';
import type { CategoryCode, Facility, VehicleKind, Worker } from '../types';
import type { Regulation as Reg } from '../services/regulation';
import { RegulationModal } from '../components/RegulationModal';
import { DEFAULT_POSITION, validateNewWorker, type NewWorkerInput } from '../engine/roster';
import { CATEGORY_NAME, WORKER_STATUS } from '../utils/workerStatus';
import { formatSimClock } from '../utils/time';
import { getVehiclePool, gseSummary } from '../services/vehiclePool';
import { VEHICLE_KIND_LABELS } from '../constants';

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
    <div className="grid gap-3" style={{ gridTemplateColumns: 'minmax(0, 1.4fr) minmax(320px, 1fr)' }}>
      <div className="space-y-3 min-w-0">
        <section className="ui-card p-3">
          <div className="flex items-center gap-2 mb-2">
            <h2 className="text-[12px] font-semibold uppercase tracking-wide flex-1" style={{ color: 'var(--text-2)' }}>Сотрудники · {workers.length}</h2>
            <button className={`ui-btn ui-btn-sm ${hireOpen ? 'ui-btn-active' : ''}`} onClick={() => setHireOpen(v => !v)}><UserPlus className="w-3.5 h-3.5" /> Принять</button>
          </div>

          {hireOpen && (
            <form className="rounded-lg p-2.5 mb-2 space-y-2" style={{ background: 'var(--surface-2)' }} onSubmit={e => { e.preventDefault(); if (!hireError) { send({ type: 'ADD_WORKER', worker: { ...hire, baseId: hire.baseId || bases[0]?.id || '' } }); setHire(emptyHire(hire.baseId || bases[0]?.id || '')); setHireOpen(false); } }}>
              <div className="grid grid-cols-2 gap-2">
                <input className="ui-input" placeholder="Фамилия" value={hire.lastName} onChange={e => setHire({ ...hire, lastName: e.target.value })} />
                <input className="ui-input" placeholder="Имя" value={hire.firstName} onChange={e => setHire({ ...hire, firstName: e.target.value })} />
                <div className="ui-seg w-full">{CATEGORIES.map(c => <button key={c} type="button" data-active={hire.categoryCode === c} onClick={() => setHire({ ...hire, categoryCode: c })} className="flex-1 num">{c}</button>)}</div>
                <select className="ui-input" value={hire.baseId} onChange={e => setHire({ ...hire, baseId: e.target.value })}>{bases.map(b => <option key={b.id} value={b.id}>{b.code}</option>)}</select>
                <select className="ui-input" value={hire.vehicle} onChange={e => setHire({ ...hire, vehicle: e.target.value as 'WALK' | 'APRON_VEHICLE' })}>
                  <option value="WALK">Пешком</option><option value="APRON_VEHICLE">Служебная машина</option>
                </select>
                <input className="ui-input num" placeholder="Телефон" value={hire.phone ?? ''} onChange={e => setHire({ ...hire, phone: e.target.value })} />
              </div>
              {hireError && (hire.lastName || hire.firstName) && <div className="text-[11.5px]" style={{ color: 'var(--danger)' }}>{hireError}</div>}
              <div className="flex gap-2">
                <button className="ui-btn ui-btn-primary flex-1" type="submit" disabled={!!hireError}>Принять на смену</button>
                <button className="ui-btn" type="button" onClick={() => setHireOpen(false)}>Отмена</button>
              </div>
            </form>
          )}

          <div className="space-y-1 max-h-[calc(100vh-300px)] overflow-y-auto">
            {workers.map(w => {
              const st = w.offShift ? { label: 'не на смене', color: 'var(--text-3)' } : w.awaitingAck ? { label: 'не ответил', color: 'var(--warn)' } : WORKER_STATUS[w.status];
              return (
                <div key={w.id} className="rounded-lg px-2 py-1.5 hover:bg-[var(--surface-2)]">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: st.color }} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-1.5">
                        <span className="text-[13px] font-medium truncate">{w.name}</span>
                        <span className="ui-tag num">{w.categoryCode}</span>
                        {!w.offShift && !connected.has(w.id) && <span className="ui-tag" title="Нет подключения телефона к серверу">телефон не в сети</span>}
                      </div>
                      <div className="text-[11.5px] truncate" style={{ color: 'var(--text-3)' }}>
                        {w.position ?? DEFAULT_POSITION[w.categoryCode]} · {facilities.find(f => f.id === w.baseId)?.code ?? w.baseId} · {st.label}
                        {w.currentTaskId ? ` · ${w.currentTaskId}` : ''}
                      </div>
                    </div>
                    <button className="ui-btn ui-btn-sm ui-btn-icon" style={{ width: 28 }} onClick={() => beginEdit(w)} title="Изменить сотрудника"><Pencil className="w-3.5 h-3.5" /></button>
                    <button className="ui-btn ui-btn-sm ui-btn-icon" style={{ width: 28 }} disabled={!!w.currentTaskId} title={w.currentTaskId ? 'Сначала снимите с вызова' : 'Снять со смены'} onClick={() => send({ type: 'REMOVE_WORKER', workerId: w.id })}><UserMinus className="w-3.5 h-3.5" /></button>
                  </div>
                  {editing?.id === w.id && edit && (
                    <div className="mt-2 rounded-lg p-2 space-y-2" style={{ background: 'var(--surface-2)' }}>
                      <div className="grid grid-cols-2 gap-2">
                        <input className="ui-input" value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} aria-label="ФИО" />
                        <input className="ui-input num" value={edit.phone} onChange={e => setEdit({ ...edit, phone: e.target.value })} aria-label="Телефон" />
                        <div className="ui-seg w-full">{CATEGORIES.map(c => <button key={c} type="button" data-active={edit.categoryCode === c} onClick={() => setEdit({ ...edit, categoryCode: c })} className="flex-1 num">{c}</button>)}</div>
                        <label className="flex items-center gap-2 text-[12px]"><input type="checkbox" checked={edit.offShift} onChange={e => setEdit({ ...edit, offShift: e.target.checked })} /> не на смене</label>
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
        </section>
      </div>

      <div className="space-y-3 min-w-0">
        <section className="ui-card p-3">
          <div className="flex items-center gap-2 mb-2">
            <Settings2 className="w-4 h-4" style={{ color: 'var(--text-2)' }} />
            <h2 className="text-[12px] font-semibold uppercase tracking-wide" style={{ color: 'var(--text-2)' }}>Численность и парк</h2>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {([['b1', 'B1'], ['b2', 'B2'], ['catA', 'A'], ['vehicles', 'машины']] as const).map(([k, label]) => (
              <label key={k} className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>{label}
                <input className="ui-input num mt-1" type="number" min={0} max={200} value={counts[k]} onChange={e => setCounts({ ...counts, [k]: Math.max(0, Math.min(200, Number(e.target.value) || 0)) })} />
              </label>
            ))}
          </div>
          <div className="text-[11.5px] mt-2" style={{ color: 'var(--danger)' }}>Пересборка смены снимет текущие бригады: все вызовы вернутся в очередь.</div>
          {!confirmConfig ? (
            <button className="ui-btn w-full mt-2" onClick={() => setConfirmConfig(true)}>Пересобрать смену</button>
          ) : (
            <div className="flex gap-2 mt-2">
              <button className="ui-btn ui-btn-danger flex-1" onClick={() => { send({ type: 'CONFIGURE_SHIFT', ...counts }); setConfirmConfig(false); }}>Точно пересобрать</button>
              <button className="ui-btn" onClick={() => setConfirmConfig(false)}>Отмена</button>
            </div>
          )}
        </section>

        <section className="ui-card p-3">
          <div className="flex items-center gap-2 mb-2">
            <h2 className="text-[12px] font-semibold uppercase tracking-wide flex-1" style={{ color: 'var(--text-2)' }}>Регламент</h2>
            <button className="ui-btn ui-btn-sm" onClick={() => setRegOpen(true)}><Pencil className="w-3.5 h-3.5" /> Изменить</button>
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[12px]">
            <div>Норматив: <b className="num">{regulation.slaMinutes} мин</b></div>
            <div>Ожидание: <b className="num">{regulation.replySec} с</b></div>
            <div>Порог очереди: <b className="num">{regulation.anomalyQueueMin} мин</b></div>
            <div>Порог ответа: <b className="num">{regulation.anomalyReplySec} с</b></div>
            <div>Застой пути: <b className="num">{regulation.anomalyRouteStallSec} с</b></div>
            <div>GPS: <b className="num">{regulation.anomalyGpsLostSec} с</b></div>
          </div>
        </section>

        <section className="ui-card p-3">
          <div className="flex items-center gap-2 mb-2">
            <h2 className="text-[12px] font-semibold uppercase tracking-wide flex-1" style={{ color: 'var(--text-2)' }}>Автопарки</h2>
            <button className="ui-btn ui-btn-sm" onClick={() => send({ type: 'SET_VEHICLE_PARK', parkings: park.map(p => ({ id: p.id, capacity: p.capacity, kinds: p.kinds })) })}>Сохранить парк</button>
          </div>
          <div className="space-y-2 max-h-72 overflow-y-auto">
            {park.map((p, pi) => (
              <details key={p.id} className="rounded-lg p-2" style={{ background: 'var(--surface-2)' }}>
                <summary className="cursor-pointer flex items-baseline gap-2 text-[12px]">
                  <span className="truncate font-medium">{p.label}</span>
                  <span className="num ml-auto" style={{ color: 'var(--text-3)' }}>{p.capacity} машин</span>
                </summary>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <label className="text-[11px]" style={{ color: 'var(--text-3)' }}>служебные машины
                    <input className="ui-input num mt-1" type="number" min={0} max={200} value={p.capacity}
                      onChange={e => setPark(prev => prev.map((x, i) => i === pi ? { ...x, capacity: Math.max(0, Math.min(200, Number(e.target.value) || 0)) } : x))} />
                  </label>
                  {(Object.keys(VEHICLE_KIND_LABELS) as VehicleKind[]).map(k => {
                    return (
                      <label key={k} className="text-[11px]" style={{ color: 'var(--text-3)' }}>{VEHICLE_KIND_LABELS[k]}
                        <input className="ui-input num mt-1" type="number" min={0} max={100} value={p.kinds[k] ?? 0}
                          onChange={e => setPark(prev => prev.map((x, i) => i === pi ? { ...x, kinds: { ...x.kinds, [k]: Math.max(0, Math.min(100, Number(e.target.value) || 0)) } } : x))} />
                      </label>
                    );
                  })}
                </div>
                {!hasKinds(p.kinds) && <div className="text-[11px] mt-1" style={{ color: 'var(--text-3)' }}>Все виды на нуле.</div>}
              </details>
            ))}
            {gse.map(g => (
              <div key={`total-${g.kind}`} className="flex items-baseline gap-2 text-[11.5px]">
                <span className="truncate" style={{ color: 'var(--text-2)' }}>{VEHICLE_KIND_LABELS[g.kind]}</span>
                <span className="num ml-auto" style={{ color: g.free === 0 ? 'var(--danger)' : 'var(--text-3)' }}>свободно {g.free} из {g.total}</span>
              </div>
            ))}
          </div>
          <div className="text-[11px] mt-2" style={{ color: 'var(--text-3)' }}>Меньше занятых машин поставить нельзя: рейс не отбирается. Служебные машины меняются и численностью смены.</div>
        </section>

        <section className="ui-card p-3">
          <div className="flex items-center gap-2 mb-1">
            <RotateCcw className="w-4 h-4" style={{ color: 'var(--text-3)' }} />
            <span className="text-[12px] font-medium">Смена идёт</span>
          </div>
          <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>{formatSimClock(simClockSec, 0)} с начала. Настройки каталога и состава не пересчитывают идущие работы молча.</div>
        </section>
      </div>

      <RegulationModal isOpen={regOpen} current={regulation as unknown as Reg} onClose={() => setRegOpen(false)} onApply={next => {
        const diff = Object.fromEntries(Object.entries(next).filter(([k, v]) => (regulation as unknown as Record<string, unknown>)[k] !== v));
        if (Object.keys(diff).length) send({ type: 'SET_REGULATION', regulation: diff });
      }} />
    </div>
  );
};

export default CrewTab;
