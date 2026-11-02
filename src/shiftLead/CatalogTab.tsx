/**
 * Правка каталога поломок как данных смены. Одна позиция — состав бригады по
 * категориям, норматив работ, спецтехника, деталь, приоритет, ATA, MEL и
 * ключевые слова. Сохранение действует на новые вызовы; идущие не трогаем.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Check, Plus, RotateCcw, Search, Trash2, X } from 'lucide-react';
import type { FaultCatalogEntry, FaultPatch, FaultType } from '../constants/faultCatalog';
import { FAULT_SYSTEMS, MEL_INTERVAL_LABEL, VEHICLE_KIND_LABELS, faultsForAdmin } from '../constants';
import type { EngineCommand } from '../engine/ShiftEngine';
import type { FaultCatalogState } from '../constants/faultCatalog';
import type { CategoryCode, CrewRequirement, MelCategory, TaskPriority, VehicleKind } from '../types';

const CATEGORIES: CategoryCode[] = ['B1', 'B2', 'A'];
const PRIORITIES: TaskPriority[] = ['AOG', 'URGENT', 'ROUTINE'];
const PRIORITY_LABEL: Record<TaskPriority, string> = { AOG: 'AOG', URGENT: 'Срочный', ROUTINE: 'Плановый' };
const VEHICLES = Object.keys(VEHICLE_KIND_LABELS) as VehicleKind[];
const MEL: (MelCategory | '')[] = ['', 'A', 'B', 'C', 'D'];
const ATA = FAULT_SYSTEMS.flatMap(s => s.chapters);

interface Draft {
  name: string;
  ata: string;
  category: CategoryCode;
  priority: TaskPriority;
  crew: Record<CategoryCode, number>;
  workMin: number;
  vehicle: VehicleKind | '';
  part: string;
  mel: MelCategory | '';
  keywords: string;
  hidden: boolean;
}

const emptyDraft = (): Draft => ({
  name: '', ata: '52', category: 'B1', priority: 'URGENT',
  crew: { B1: 1, B2: 0, A: 0 }, workMin: 10, vehicle: '', part: '', mel: '', keywords: '', hidden: false
});

const draftOf = (fault: FaultType): Draft => {
  const crew: Record<CategoryCode, number> = { B1: 0, B2: 0, A: 0 };
  for (const r of fault.requiredCrew) crew[r.categoryCode] = r.count;
  return {
    name: fault.name, ata: fault.ata, category: fault.category, priority: fault.priority,
    crew, workMin: Math.round((fault.workSec / 60) * 10) / 10, vehicle: fault.requiredVehicle ?? '',
    part: fault.part?.name ?? '', mel: fault.mel ?? '', keywords: fault.keywords ?? '', hidden: false
  };
};

const crewOf = (d: Draft): CrewRequirement[] =>
  CATEGORIES.filter(c => d.crew[c] > 0).map(c => ({ categoryCode: c, count: Math.max(1, Math.min(20, Math.round(d.crew[c]))) }));

const patchOf = (d: Draft): FaultPatch => ({
  name: d.name.trim(), ata: d.ata, category: d.category, priority: d.priority,
  requiredCrew: crewOf(d), workSec: Math.max(10, Math.round(d.workMin * 60)),
  requiredVehicle: d.vehicle || null, part: d.part.trim() ? { name: d.part.trim() } : null,
  mel: d.mel || null, keywords: d.keywords
});

const entryOf = (id: string, d: Draft): FaultCatalogEntry => ({
  id, name: d.name.trim(), ata: d.ata, category: d.category, specialization: 'авиатехник', priority: d.priority,
  ...(d.mel ? { mel: d.mel } : {}), requiredCrew: crewOf(d), ...(d.vehicle ? { requiredVehicle: d.vehicle } : {}),
  workSec: Math.max(10, Math.round(d.workMin * 60)), part: d.part.trim() ? { name: d.part.trim() } : null,
  action: 'Проверка по замечанию, неисправность устранена.', ...(d.keywords ? { keywords: d.keywords } : {})
});

const Field: React.FC<{ label: string; hint?: string; children: React.ReactNode }> = ({ label, hint, children }) => (
  <label className="block min-w-0">
    <span className="block text-[13px] font-semibold text-[var(--text)] mb-1.5">{label}</span>
    <div>{children}</div>
    {hint && <span className="block text-[12px] mt-1.5 font-normal" style={{ color: 'var(--text-3)' }}>{hint}</span>}
  </label>
);

export interface CatalogTabProps {
  catalog: FaultCatalogState;
  send: (cmd: EngineCommand) => void;
}

export const CatalogTab: React.FC<CatalogTabProps> = ({ catalog, send }) => {
  const rows = useMemo(() => faultsForAdmin(catalog), [catalog]);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>(rows[0]?.fault.id ?? '');
  const selected = rows.find(r => r.fault.id === selectedId) ?? rows[0];
  const [draft, setDraft] = useState<Draft>(() => selected ? draftOf(selected.fault) : emptyDraft());
  const [adding, setAdding] = useState(false);
  const [addDraft, setAddDraft] = useState<Draft>(emptyDraft);
  const [confirmReset, setConfirmReset] = useState(false);

  useEffect(() => {
    if (selected) setDraft(draftOf(selected.fault));
  }, [selected?.fault.id, selected?.fault.name, selected?.fault.workSec, selected?.fault.priority, selected?.fault.requiredCrew, selected?.fault.requiredVehicle, selected?.fault.part, selected?.fault.mel, selected?.fault.keywords]);

  const list = rows.filter(r => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return `${r.fault.id} ${r.fault.name} ${r.fault.ata} ${r.fault.keywords ?? ''}`.toLowerCase().includes(q);
  });

  if (!selected) return <div className="ui-card p-4 text-[12.5px]">Каталог пуст.</div>;

  const totalCrew = crewOf(draft).reduce((n, r) => n + r.count, 0);
  const addTotal = crewOf(addDraft).reduce((n, r) => n + r.count, 0);
  const save = () => {
    if (!totalCrew || !draft.name.trim()) return;
    send({ type: 'SET_FAULT_CATALOG', faultId: selected.fault.id, patch: patchOf(draft) });
  };
  const add = () => {
    if (!addTotal || addDraft.name.trim().length < 3) return;
    const id = `custom_${Date.now().toString(36)}`;
    send({ type: 'ADD_FAULT', fault: entryOf(id, addDraft) });
    setSelectedId(id);
    setAdding(false);
    setAddDraft(emptyDraft());
  };

  const num = (v: number, f: (n: number) => void) => (
    <input className="ui-input num" type="number" min={0} max={20} step={1} value={v} onChange={e => f(Math.max(0, Math.min(20, Number(e.target.value) || 0)))} />
  );

  return (
    <div className="grid gap-6" style={{ gridTemplateColumns: 'minmax(320px, 380px) minmax(0, 1fr)' }}>
      <section className="p-5 min-w-0 rounded-2xl border flex flex-col shadow-sm" style={{ background: 'var(--surface)', borderColor: 'var(--border)', maxHeight: 'calc(100vh - 130px)' }}>
        <div className="flex items-center gap-2 mb-3 pb-2 border-b" style={{ borderColor: 'var(--border)' }}>
          <h2 className="text-[15px] font-bold tracking-tight flex-1 text-[var(--text)]">Каталог работ · {rows.length}</h2>
          <button className="ui-btn ui-btn-sm" onClick={() => setAdding(v => !v)} title="Добавить тип неисправности">
            {adding ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />} Добавить
          </button>
        </div>
        <div className="relative mb-3">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-3)' }} />
          <input className="ui-input" style={{ paddingLeft: 34, height: 38, borderRadius: 10 }} value={query} onChange={e => setQuery(e.target.value)} placeholder="Поиск по названию, ATA, ключевому слову" aria-label="Поиск по каталогу" />
        </div>
        <div className="space-y-1.5 overflow-y-auto min-h-0 pr-1">
          {list.map(r => (
            <button
              key={r.fault.id}
              type="button"
              className={`w-full text-left rounded-xl p-3 border transition-all cursor-pointer ${r.fault.id === selected.fault.id ? 'border-[var(--accent)] bg-[var(--surface-2)] shadow-sm' : 'border-[var(--border)] hover:bg-[var(--surface-2)]'}`}
              onClick={() => setSelectedId(r.fault.id)}
              style={r.hidden ? { opacity: 0.55 } : undefined}
            >
              <div className="flex items-baseline gap-2">
                <span className="num text-[12px] font-bold" style={{ color: 'var(--text-3)' }}>ATA {r.fault.ata}</span>
                <span className={`ui-tag ${r.fault.priority === 'AOG' ? 'ui-tag-danger' : r.fault.priority === 'URGENT' ? 'ui-tag-warn' : ''}`}>{PRIORITY_LABEL[r.fault.priority]}</span>
                {r.source === 'CUSTOM' && <span className="ui-tag ui-tag-accent">свой</span>}
                {r.overridden && <span className="ui-tag">изменён</span>}
                {r.hidden && <span className="ui-tag ui-tag-danger">скрыт</span>}
              </div>
              <div className="text-[14px] font-semibold leading-snug mt-1 text-[var(--text)]">{r.fault.name}</div>
              <div className="text-[12.5px] mt-0.5" style={{ color: 'var(--text-3)' }}>{r.fault.requiredCrew.map(c => `${c.categoryCode}×${c.count}`).join(' + ')} · {Math.round(r.fault.workSec / 60)} мин</div>
            </button>
          ))}
          {list.length === 0 && <div className="text-[13px] px-2 py-4" style={{ color: 'var(--text-3)' }}>Ничего не нашлось.</div>}
        </div>
        <div className="pt-3 mt-3 border-t flex gap-2" style={{ borderColor: 'var(--border)' }}>
          <button className="ui-btn ui-btn-sm flex-1" onClick={() => setConfirmReset(true)} title="Вернуть все позиции к исходным">Сбросить каталог</button>
          <button className="ui-btn ui-btn-sm" onClick={() => setSelectedId(rows[0]?.fault.id ?? '')} title="Выбрать первую позицию">В начало</button>
        </div>
        {confirmReset && (
          <div className="rounded-xl p-3 mt-3 text-[13px] border" style={{ background: 'var(--danger-soft)', borderColor: 'var(--danger)', color: 'var(--danger)' }}>
            Сбросить весь каталог этой смены к исходному? Добавленные типы исчезнут.
            <div className="flex gap-2 mt-2">
              <button className="ui-btn ui-btn-sm ui-btn-danger" onClick={() => { send({ type: 'RESET_FAULT_CATALOG' }); setConfirmReset(false); }}>Сбросить</button>
              <button className="ui-btn ui-btn-sm" onClick={() => setConfirmReset(false)}>Отмена</button>
            </div>
          </div>
        )}
      </section>

      <section className="p-6 min-w-0 rounded-2xl border overflow-y-auto shadow-sm" style={{ background: 'var(--surface)', borderColor: 'var(--border)', maxHeight: 'calc(100vh - 130px)' }}>
        <div className="flex items-start gap-3 mb-4 pb-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="min-w-0 flex-1">
            <h2 className="text-[18px] font-bold text-[var(--text)] tracking-tight truncate">{selected.fault.name}</h2>
            <div className="text-[13px] font-medium mt-0.5" style={{ color: 'var(--text-3)' }}>
              {selected.fault.id}{selected.source === 'BASE' ? ' · базовая позиция' : ' · добавлено в этой смене'}{selected.overridden ? ' · изменена' : ''}
            </div>
          </div>
          {selected.source === 'BASE' ? (
            <button className="ui-btn" style={{ height: 34 }} onClick={() => send({ type: 'REMOVE_FAULT', faultId: selected.fault.id })} title="Скрыть позицию в форме вызова">
              <Trash2 className="w-4 h-4" /> Скрыть
            </button>
          ) : (
            <button className="ui-btn ui-btn-danger" style={{ height: 34 }} onClick={() => send({ type: 'REMOVE_FAULT', faultId: selected.fault.id })}>
              <Trash2 className="w-4 h-4" /> Удалить
            </button>
          )}
          {(selected.overridden || selected.source === 'CUSTOM') && (
            <button className="ui-btn" style={{ height: 34 }} onClick={() => send({ type: 'RESET_FAULT_CATALOG', faultId: selected.fault.id })} title="Вернуть исходные значения">
              <RotateCcw className="w-4 h-4" /> Сбросить
            </button>
          )}
          {selected.hidden && (
            <button className="ui-btn" style={{ height: 34 }} onClick={() => send({ type: 'SET_FAULT_CATALOG', faultId: selected.fault.id, patch: { hidden: false } })}>
              Вернуть
            </button>
          )}
        </div>

        <div className="rounded-lg px-3 py-2 mb-3 text-[12px]" style={{ background: 'var(--accent-soft)', color: 'var(--text-2)' }}>
          Действует на <b>новые вызовы</b>. Идущие вызовы сохраняют свой состав и норматив; состав идущего меняется в разделе «Вызов».
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          <div className="md:col-span-2"><Field label="Название"><input className="ui-input" value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} /></Field></div>
          <Field label="Глава ATA">
            <input className="ui-input num" list="lead-ata" value={draft.ata} onChange={e => setDraft({ ...draft, ata: e.target.value.replace(/\D/g, '').slice(0, 2) })} />
            <datalist id="lead-ata">{ATA.map(a => <option key={a} value={a} />)}</datalist>
          </Field>
          <Field label="Категория допуска">
            <div className="ui-seg w-full">
              {CATEGORIES.map(c => <button key={c} type="button" data-active={draft.category === c} onClick={() => setDraft({ ...draft, category: c })} className="flex-1 num">{c}</button>)}
            </div>
          </Field>
          <Field label="Приоритет по умолчанию">
            <div className="ui-seg w-full">
              {PRIORITIES.map(p => <button key={p} type="button" data-active={draft.priority === p} onClick={() => setDraft({ ...draft, priority: p })} className="flex-1">{PRIORITY_LABEL[p]}</button>)}
            </div>
            <span className="block text-[11px] mt-1" style={{ color: 'var(--text-3)' }}>AOG из каталога не объявляется: его ставит диспетчер.</span>
          </Field>
          <Field label="Норматив работ, мин">
            <input className="ui-input num" type="number" min={1} max={480} step={0.5} value={draft.workMin} onChange={e => setDraft({ ...draft, workMin: Math.max(1, Number(e.target.value) || 1) })} />
          </Field>
          <div className="md:col-span-2">
            <span className="ui-label">Состав бригады</span>
            <div className="grid grid-cols-3 gap-2 mt-1">
              {CATEGORIES.map(c => (
                <label key={c} className="flex items-center gap-2">
                  <span className="num text-[12px] font-semibold" style={{ width: 24 }}>{c}</span>
                  {num(draft.crew[c], v => setDraft({ ...draft, crew: { ...draft.crew, [c]: v } }))}
                </label>
              ))}
            </div>
            {totalCrew === 0 && <div className="text-[11.5px] mt-1" style={{ color: 'var(--danger)' }}>Нужен хотя бы один человек.</div>}
          </div>
          <Field label="Спецтехника">
            <select className="ui-input" value={draft.vehicle} onChange={e => setDraft({ ...draft, vehicle: e.target.value as VehicleKind | '' })}>
              <option value="">не требуется</option>
              {VEHICLES.map(v => <option key={v} value={v}>{VEHICLE_KIND_LABELS[v]}</option>)}
            </select>
          </Field>
          <Field label="Деталь ЗИП">
            <input className="ui-input" value={draft.part} onChange={e => setDraft({ ...draft, part: e.target.value })} placeholder="пусто — деталь не нужна" />
          </Field>
          <Field label="Категория MEL">
            <select className="ui-input" value={draft.mel} onChange={e => setDraft({ ...draft, mel: e.target.value as MelCategory | '' })}>
              {MEL.map(m => <option key={m || 'none'} value={m}>{m ? `Кат. ${m} — ${MEL_INTERVAL_LABEL[m]}` : 'отложить нельзя'}</option>)}
            </select>
          </Field>
          <Field label="Ключевые слова">
            <input className="ui-input" value={draft.keywords} onChange={e => setDraft({ ...draft, keywords: e.target.value })} placeholder="течь, дымит, лампочка" />
          </Field>
        </div>

        <div className="flex gap-2 mt-4">
          <button className="ui-btn ui-btn-primary" onClick={save} disabled={!totalCrew || !draft.name.trim()}><Check className="w-4 h-4" /> Сохранить</button>
          <button className="ui-btn" onClick={() => setDraft(draftOf(selected.fault))}>Отменить правки</button>
        </div>
      </section>

      {adding && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60" role="dialog" aria-modal="true" aria-label="Новый тип неисправности">
          <div className="ui-panel w-full max-w-xl p-4 space-y-3" style={{ maxHeight: 'calc(100vh - 32px)', overflowY: 'auto' }}>
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-bold">Новый тип неисправности</h3>
              <button className="ui-btn ui-btn-icon" onClick={() => setAdding(false)} aria-label="Закрыть"><X className="w-4 h-4" /></button>
            </div>
            <Field label="Название"><input className="ui-input" autoFocus value={addDraft.name} onChange={e => setAddDraft({ ...addDraft, name: e.target.value })} placeholder="Стук в районе грузового люка" /></Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Глава ATA"><input className="ui-input num" list="lead-ata-add" value={addDraft.ata} onChange={e => setAddDraft({ ...addDraft, ata: e.target.value.replace(/\D/g, '').slice(0, 2) })} /><datalist id="lead-ata-add">{ATA.map(a => <option key={a} value={a} />)}</datalist></Field>
              <Field label="Категория"><div className="ui-seg w-full">{CATEGORIES.map(c => <button key={c} type="button" data-active={addDraft.category === c} onClick={() => setAddDraft({ ...addDraft, category: c })} className="flex-1 num">{c}</button>)}</div></Field>
            </div>
            <Field label="Состав бригады">
              <div className="grid grid-cols-3 gap-2">
                {CATEGORIES.map(c => <label key={c} className="flex items-center gap-1.5"><span className="num text-[12px]">{c}</span>{num(addDraft.crew[c], v => setAddDraft({ ...addDraft, crew: { ...addDraft.crew, [c]: v } }))}</label>)}
              </div>
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Норматив, мин"><input className="ui-input num" type="number" min={1} max={480} value={addDraft.workMin} onChange={e => setAddDraft({ ...addDraft, workMin: Math.max(1, Number(e.target.value) || 1) })} /></Field>
              <Field label="Приоритет"><select className="ui-input" value={addDraft.priority} onChange={e => setAddDraft({ ...addDraft, priority: e.target.value as TaskPriority })}>{PRIORITIES.map(p => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}</select></Field>
            </div>
            <div className="flex gap-2">
              <button className="ui-btn ui-btn-primary flex-1" onClick={add} disabled={!addTotal || addDraft.name.trim().length < 3}>Добавить</button>
              <button className="ui-btn" onClick={() => setAdding(false)}>Отмена</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default CatalogTab;
