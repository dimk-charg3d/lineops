/**
 * Вкладка «Смена»: кто на смене и чем занят, приём и снятие сотрудников, транспорт.
 * Сверху — дефицит по категориям и сводка по состояниям; затем список людей с поиском
 * и фильтрами; ниже — шаттлы ЗИП, машины и спецтехника на автопарках.
 */
import React, { useState, useEffect, useRef } from 'react';
import { CategoryCode, Worker } from '../../types';
import { VEHICLE_KIND_LABELS } from '../../constants';
import { buildPredictiveLoadInsights, getVehiclePool, gseSummary } from '../../services';
import { buildVehicleRoster } from '../../services/vehicleRoster';
import { workerStatusOf, CATEGORY_NAME } from '../../utils/workerStatus';
import { phoneFor, employeePageUrl } from '../../utils/contact';
import { courierStatusText, partShortName, stockLine } from '../../services/partsLogistics';
import { AIRCRAFT_GROUP_LABEL, AircraftGroup, licenseMark, AUTHORIZATION_LABEL, AUTHORIZATION_SHORT } from '../../core/qualification';
import { canRemove, DEFAULT_POSITION, POSITION_SUGGESTIONS, validateNewWorker } from '../../engine/roster';
import { MessageSquare, Smartphone, Car, Pencil, ExternalLink, UserPlus, UserMinus, Search, X } from 'lucide-react';
import { shortStand } from './helpers';
import { emptyHire } from './model';
import type { PanelModel } from './model';

const CATEGORIES: CategoryCode[] = ['B1', 'B2', 'A'];
const GROUPS: AircraftGroup[] = ['NARROW', 'WIDE', 'REGIONAL'];

export function ShiftTab({ model: m }: { model: PanelModel }) {
  const [contextWorker, setContextWorker] = useState<{ worker: Worker; x: number; y: number } | null>(null);
  const contextRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!contextWorker) return;
    const close = () => setContextWorker(null);
    window.addEventListener('click', close);
    window.addEventListener('contextmenu', close);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('contextmenu', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextWorker]);

  const {
    couriers, workers, tasks, simClockSec, onOpenPhone, onEditWorker, shiftFilter, setShiftFilter, facilities,
    onAddWorker, onRemoveWorker, shiftQuery, setShiftQuery, shiftBase, setShiftBase, hireOpen, setHireOpen,
    hireDraft, setHireDraft, removeAsk, setRemoveAsk
  } = m;
  const insights = buildPredictiveLoadInsights(tasks, workers);
  const pool = getVehiclePool();
  const gse = gseSummary();
  const roster = buildVehicleRoster(pool, workers);
  const holderOf = (id?: string) => (id ? workers.find(w => w.id === id) : undefined);
  const bases = facilities.filter(f => f.type !== 'PARKING');
  const baseCode = (id: string) => facilities.find(f => f.id === id)?.code ?? id;
  const isFree = (w: Worker) => w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING';
  const q = shiftQuery.trim().toLowerCase();
  const list = workers
    .filter(w => shiftFilter === 'ALL' || w.categoryCode === shiftFilter)
    .filter(w => shiftBase === 'ALL' || w.baseId === shiftBase)
    .filter(w => !q || [w.name, w.fullName, w.position, w.phone || phoneFor(w.id), w.id].some(v => v?.toLowerCase().includes(q)))
    .sort((a, b) => Number(isFree(a)) - Number(isFree(b)) || a.categoryCode.localeCompare(b.categoryCode) || a.name.localeCompare(b.name));

  // Анкета приёма: та же проверка, что в ядре, — ошибка видна до отправки
  const draft = { ...hireDraft, baseId: hireDraft.baseId || bases[0]?.id || '' };
  const hireError = validateNewWorker(draft, facilities);
  const setField = <K extends keyof typeof draft>(k: K, v: (typeof draft)[K]) => setHireDraft({ ...draft, [k]: v });
  const toggleGroup = (g: AircraftGroup) => {
    const cur = draft.aircraftGroups ?? GROUPS;
    setField('aircraftGroups', cur.includes(g) ? cur.filter(x => x !== g) : [...cur, g]);
  };
  const submitHire = () => {
    if (hireError || !onAddWorker) return;
    onAddWorker(draft);
    setHireDraft(emptyHire(draft.baseId));
    setHireOpen(false);
  };

  const openParts = [...new Set(tasks.filter(t => t.part && t.status !== 'COMPLETED').map(t => t.part!.name))];

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        {insights.map(ins => {
          const total = workers.filter(w => w.categoryCode === ins.categoryCode).length;
          const free = workers.filter(w => w.categoryCode === ins.categoryCode && isFree(w)).length;
          return (
            <div key={ins.categoryCode} className="ui-card px-2.5 py-2" style={{ borderColor: ins.deficit > 0 ? 'var(--danger)' : undefined }}>
              <div className="flex items-baseline justify-between">
                <span className="num text-[13px] font-bold">{ins.categoryCode}</span>
                <span className="num text-[12px]" style={{ color: ins.deficit > 0 ? 'var(--danger)' : 'var(--text-3)' }}>{free}/{total}</span>
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex items-center justify-between gap-2">
        <div className="ui-label">Сотрудники · {list.length}{list.length !== workers.length ? ` из ${workers.length}` : ''}</div>
        {onAddWorker && (
          <button className={`ui-btn ui-btn-sm ${hireOpen ? 'ui-btn-active' : ''}`} onClick={() => setHireOpen(!hireOpen)} aria-expanded={hireOpen}>
            <UserPlus className="w-3.5 h-3.5" /> Принять на смену
          </button>
        )}
      </div>

      {hireOpen && onAddWorker && (
        <form className="ui-card p-2.5 space-y-2" onSubmit={e => { e.preventDefault(); submitHire(); }} aria-label="Приём на смену">
          <div className="grid grid-cols-2 gap-2">
            <label className="col-span-2">
              <span className="ui-label">Фамилия</span>
              <input className="ui-input mt-1" value={draft.lastName} onChange={e => setField('lastName', e.target.value)} autoFocus placeholder="Иванов" />
            </label>
            <label>
              <span className="ui-label">Имя</span>
              <input className="ui-input mt-1" value={draft.firstName} onChange={e => setField('firstName', e.target.value)} placeholder="Иван" />
            </label>
            <label>
              <span className="ui-label">Отчество</span>
              <input className="ui-input mt-1" value={draft.middleName ?? ''} onChange={e => setField('middleName', e.target.value)} placeholder="необязательно" />
            </label>
          </div>

          <div>
            <span className="ui-label">Категория допуска</span>
            <div className="ui-seg w-full mt-1">
              {CATEGORIES.map(c => (
                <button key={c} type="button" className="flex-1 num" data-active={draft.categoryCode === c} onClick={() => setField('categoryCode', c)} title={CATEGORY_NAME[c]}>{c}</button>
              ))}
            </div>
          </div>

          <label className="block">
            <span className="ui-label">Должность</span>
            <input className="ui-input mt-1" value={draft.position ?? ''} onChange={e => setField('position', e.target.value)} list="lineops-positions" placeholder={DEFAULT_POSITION[draft.categoryCode]} />
            <datalist id="lineops-positions">
              {POSITION_SUGGESTIONS[draft.categoryCode].map(p => <option key={p} value={p} />)}
            </datalist>
          </label>

          <div className="grid grid-cols-2 gap-2">
            <label>
              <span className="ui-label">База</span>
              <select className="ui-input mt-1" value={draft.baseId} onChange={e => setField('baseId', e.target.value)}>
                {bases.map(b => <option key={b.id} value={b.id}>{b.code} — {b.name}</option>)}
              </select>
            </label>
            <label>
              <span className="ui-label">Транспорт</span>
              <select className="ui-input mt-1" value={draft.vehicle} onChange={e => setField('vehicle', e.target.value as 'WALK' | 'APRON_VEHICLE')}>
                <option value="WALK">Пешком (машина из автопарка)</option>
                <option value="APRON_VEHICLE">Служебная машина</option>
              </select>
            </label>
          </div>

          <label className="block">
            <span className="ui-label">Телефон</span>
            <input className="ui-input mt-1 num" value={draft.phone ?? ''} onChange={e => setField('phone', e.target.value)} inputMode="tel" placeholder="необязательно, +7 9XX XXX-XX-XX" />
          </label>

          <div>
            <span className="ui-label">Допуски на типы ВС</span>
            <div className="flex flex-wrap gap-1.5 mt-1">
              {GROUPS.map(g => {
                const on = (draft.aircraftGroups ?? GROUPS).includes(g);
                return (
                  <button key={g} type="button" className={`ui-btn ui-btn-sm ${on ? 'ui-btn-active' : ''}`} aria-pressed={on} onClick={() => toggleGroup(g)}>{AIRCRAFT_GROUP_LABEL[g]}</button>
                );
              })}
            </div>
            {(draft.aircraftGroups ?? GROUPS).length < 3 && (
              <label className="flex items-center gap-2 mt-1.5 text-[12px]" style={{ color: 'var(--text-3)' }}>
                отметки действуют до
                <input type="date" className="ui-input num" style={{ width: 150 }} value={draft.ratingsValidUntil ?? '2027-06-30'} onChange={e => setField('ratingsValidUntil', e.target.value)} />
              </label>
            )}
          </div>

          {hireError && (draft.lastName || draft.firstName) && <div className="text-[12px]" style={{ color: 'var(--danger)' }} role="alert">{hireError}</div>}
          <div className="flex gap-2">
            <button type="submit" className="ui-btn ui-btn-primary flex-1" disabled={!!hireError}>Принять</button>
            <button type="button" className="ui-btn" onClick={() => setHireOpen(false)}>Отмена</button>
          </div>
          <div className="text-[11.5px] leading-snug" style={{ color: 'var(--text-3)' }}>
            Встанет на базу свободным и сразу может получить вызов из очереди. Табельный номер присвоится сам; войти в приложение инженера можно по коду смены.
          </div>
        </form>
      )}

      <div className="space-y-1.5">
        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-3)' }} />
          <input className="ui-input" style={{ paddingLeft: 28 }} value={shiftQuery} onChange={e => setShiftQuery(e.target.value)} placeholder="ФИО, должность, телефон, табельный" aria-label="Поиск сотрудника" />
          {shiftQuery && (
            <button className="absolute right-2 top-1/2 -translate-y-1/2" onClick={() => setShiftQuery('')} aria-label="Очистить поиск"><X className="w-3.5 h-3.5" /></button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <div className="ui-seg">
            {(['ALL', ...CATEGORIES] as const).map(f => (
              <button key={f} data-active={shiftFilter === f} onClick={() => setShiftFilter(f)} className={f === 'ALL' ? '' : 'num'}>
                {f === 'ALL' ? 'Все' : f}
              </button>
            ))}
          </div>
          <select className="ui-input flex-1 min-w-0" value={shiftBase} onChange={e => setShiftBase(e.target.value)} aria-label="База">
            <option value="ALL">Все базы</option>
            {bases.map(b => <option key={b.id} value={b.id}>{b.code}</option>)}
          </select>
        </div>
      </div>

      <details className="ui-card text-[12.5px]">
        <summary className="cursor-pointer px-3 py-2 ui-label">Транспорт · {roster.length} · свободно {roster.filter(v => !v.holderId).length}</summary>
        <div className="px-3 pb-2 space-y-1 border-t pt-2 max-h-64 overflow-y-auto" style={{ borderColor: 'var(--border)' }}>
          {roster.map(v => {
            const holder = holderOf(v.holderId);
            const trip = holder?.currentTaskId ? tasks.find(t => t.id === holder.currentTaskId) : undefined;
            return (
              <div key={v.callsign} className="flex items-baseline gap-2">
                <span className="num font-semibold shrink-0" style={{ width: 52 }}>{v.callsign}</span>
                <span className="flex-1 min-w-0 truncate" title={v.label} style={{ color: 'var(--text-2)' }}>{v.label}</span>
                <span className="shrink-0 truncate" style={{ maxWidth: 130, color: holder ? 'var(--accent)' : 'var(--text-3)' }} title={holder ? `${holder.name}${trip ? `, ${trip.standLabel}` : ''}` : v.parkingLabel}>
                  {holder ? `${holder.name}${trip ? ` → ${trip.standLabel.replace(/^Стоянка\s*/i, '')}` : ''}` : v.parkingLabel}
                </span>
              </div>
            );
          })}
        </div>
      </details>

      <div className="space-y-1">
        {list.length === 0 && <div className="text-[12.5px] px-2 py-3" style={{ color: 'var(--text-3)' }}>Никого не нашлось</div>}
        {list.map(w => {
          const unavailable = !!w.unavailableUntilSimSec && w.unavailableUntilSimSec > simClockSec;
          const st = w.offShift
            ? { label: 'Не на смене', color: 'var(--text-3)' }
            : unavailable
            ? { label: 'Отказался от вызова, недоступен', color: 'var(--danger)' }
            : w.awaitingAck
              ? { label: 'Получил вызов, не ответил', color: 'var(--warn)' }
              : workerStatusOf(w);
          const task = w.currentTaskId ? tasks.find(t => t.id === w.currentTaskId) : undefined;
          const removable = canRemove(w);
          return (
            <div
              key={w.id}
              className="rounded-lg px-2.5 py-1.5 hover:bg-[var(--surface-2)] transition-colors select-none cursor-pointer group"
              onClick={e => {
                setContextWorker({ worker: w, x: e.clientX, y: e.clientY });
              }}
              onContextMenu={e => {
                e.preventDefault();
                e.stopPropagation();
                setContextWorker({ worker: w, x: e.clientX, y: e.clientY });
              }}
            >
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full shrink-0" style={{ background: st.color }} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-[13px] font-medium truncate" title={w.fullName ?? w.name}>{w.name}</span>
                    <span className="ui-tag num font-bold" title={`ФАП-147: категория ${licenseMark(w.categoryCode)}`}>
                      {licenseMark(w.categoryCode)}
                    </span>
                    {w.vehicle === 'APRON_VEHICLE' && <Car className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-3)' }} />}
                  </div>

                  {/* Должность и местоположение (база отображается только если у сотрудника нет активного вызова) */}
                  <div className="text-[11.5px] truncate" style={{ color: 'var(--text-2)' }}>
                    {w.position ?? DEFAULT_POSITION[w.categoryCode]}{!task ? ` · ${baseCode(w.baseId)}` : ''}
                  </div>

                  {/* Статус выполнения: на вызове со стоянкой, либо текущий статус */}
                  <div className="text-[11.5px] truncate" style={{ color: 'var(--text-3)' }}>
                    {st.label}{task ? ` · стоянка ${shortStand(task.standLabel)}` : ''}
                  </div>

                  {/* Краткая информация по ФАП-147 / ФАП-285 вместо лишнего телефона */}
                  {(w.authorizations && w.authorizations.length > 0) || (w.ratings && w.ratings.length > 0) ? (
                    <div className="flex items-center gap-1.5 mt-0.5 text-[10.5px] truncate flex-wrap" style={{ color: 'var(--text-3)' }}>
                      <span className="font-mono text-[10px] px-1 py-0.2 rounded font-semibold" style={{ background: 'var(--surface-3)', color: 'var(--ok)' }} title={`ФАП-147: категория ${licenseMark(w.categoryCode)}`}>
                        ФАП-147
                      </span>
                      {w.authorizations && w.authorizations.length > 0 && (
                        <span
                          className="font-mono text-[10px] px-1 py-0.2 rounded font-medium"
                          style={{ background: 'var(--surface-3)', color: 'var(--accent)' }}
                          title={`Допуски ФАП-285: ${w.authorizations.map(a => AUTHORIZATION_LABEL[a] || a).join(', ')}`}
                        >
                          ФАП-285: {w.authorizations.map(a => AUTHORIZATION_SHORT[a] || a).join(', ')}
                        </span>
                      )}
                      {w.ratings && w.ratings.length > 0 && (
                        <span className="truncate text-[10px]" title={`Типы ВС: ${w.ratings.flatMap(r => r.aircraftTypes).join(', ')}`}>
                          · {w.ratings.flatMap(r => r.aircraftTypes).slice(0, 2).join(', ')}
                          {w.ratings.flatMap(r => r.aircraftTypes).length > 2 ? ` +${w.ratings.flatMap(r => r.aircraftTypes).length - 2}` : ''}
                        </span>
                      )}
                    </div>
                  ) : null}
                </div>
              </div>
              {removeAsk === w.id && onRemoveWorker && (
                <div className="flex items-center gap-2 mt-1.5 pl-4 text-[12px]" onClick={e => e.stopPropagation()}>
                  <span className="flex-1" style={{ color: 'var(--text-2)' }}>Снять {w.name} со смены?</span>
                  <button className="ui-btn ui-btn-sm" style={{ color: 'var(--danger)' }} onClick={() => { onRemoveWorker(w.id); setRemoveAsk(null); }}>Снять</button>
                  <button className="ui-btn ui-btn-sm" onClick={() => setRemoveAsk(null)}>Нет</button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {(couriers.length > 0 || pool.some(p => p.capacity > 0) || gse.length > 0) && <div className="ui-label pt-1">Транспорт и спецтехника</div>}

      {couriers.length > 0 && (
        <div className="ui-card p-2.5">
          <div className="ui-label mb-1.5">Шаттлы ЗИП · {couriers.filter(c => c.status === 'IDLE').length}/{couriers.length} на складах</div>
          <div className="space-y-1">
            {couriers.map(c => (
              <div key={c.id} className="flex items-center gap-2 text-[12.5px]">
                <span className="w-2 h-2 rounded-sm shrink-0" style={{ background: c.status === 'IDLE' ? 'var(--ok)' : 'var(--warn)' }} />
                <span className="font-medium">{c.label.replace(/^шаттл /, '')}</span>
                <span className="truncate" style={{ color: 'var(--text-3)' }}>{courierStatusText(c, tasks)}</span>
              </div>
            ))}
          </div>
          {openParts.length > 0 && (
            <>
              <div className="ui-label mt-2.5 mb-1.5">Детали открытых вызовов · свободно на складах</div>
              <div className="space-y-1">
                {openParts.map(name => (
                  <div key={name} className="flex items-center justify-between gap-2 text-[12.5px]">
                    <span className="truncate">{partShortName(name)}</span>
                    <span className="num shrink-0" style={{ color: 'var(--text-3)' }}>{stockLine(m.partsStock, name)}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {pool.some(p => p.capacity > 0) && (
        <div className="ui-card p-2.5">
          <div className="ui-label mb-1.5">Машины на автопарках</div>
          <div className="space-y-1">
            {pool.map(p => (
              <div key={p.id} className="flex items-center justify-between text-[12.5px]">
                <span className="flex items-center gap-1.5 truncate"><Car className="w-3.5 h-3.5" style={{ color: 'var(--text-3)' }} />{p.label}</span>
                <span className="num" style={{ color: p.available === 0 ? 'var(--danger)' : 'var(--text-2)' }}>{p.available} из {p.capacity}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {gse.length > 0 && (
        <div className="ui-card p-2.5">
          <div className="ui-label mb-1.5">Спецтехника на автопарках</div>
          <div className="grid grid-cols-1 gap-x-3 gap-y-0.5">
            {gse.map(g => (
              <div key={g.kind} className="flex items-center justify-between gap-2 text-[12px]">
                <span className="truncate" style={{ color: 'var(--text-2)' }}>{VEHICLE_KIND_LABELS[g.kind]}</span>
                <span className="num shrink-0" style={{ color: g.free === 0 ? 'var(--danger)' : 'var(--text-2)' }}>{g.free} из {g.total}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {contextWorker && (
        <div
          ref={contextRef}
          className="fixed z-50 min-w-[210px] py-1 ui-card shadow-2xl rounded-lg text-[13px] border animate-in fade-in zoom-in-95 duration-100"
          style={{
            left: Math.max(8, Math.min(contextWorker.x, window.innerWidth - 230)),
            top: Math.max(8, Math.min(contextWorker.y, window.innerHeight - 250)),
            background: 'var(--surface-1)',
            borderColor: 'var(--border)'
          }}
          onClick={e => e.stopPropagation()}
        >
          <div className="px-3 py-1.5 border-b text-[11.5px] font-medium truncate" style={{ borderColor: 'var(--border)', color: 'var(--text-3)' }}>
            {contextWorker.worker.name} · ФАП-147: {licenseMark(contextWorker.worker.categoryCode)}
          </div>
          <a
            className="flex items-center gap-2.5 px-3 py-2 hover:bg-[var(--surface-2)] transition-colors cursor-pointer text-[12.5px]"
            href={employeePageUrl(contextWorker.worker.id)}
            target="_blank"
            rel="noopener"
            onClick={() => setContextWorker(null)}
          >
            <ExternalLink className="w-3.5 h-3.5" style={{ color: 'var(--text-2)' }} />
            <span>Страница сотрудника</span>
          </a>
          {m.onOpenChat && (
            <button
              type="button"
              className="w-full flex items-center gap-2.5 px-3 py-2 hover:bg-[var(--surface-2)] transition-colors text-left text-[12.5px]"
              onClick={() => {
                m.onOpenChat?.(contextWorker.worker.id);
                setContextWorker(null);
              }}
            >
              <MessageSquare className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              <span>Написать в LineTime</span>
            </button>
          )}
          <button
            type="button"
            className="w-full flex items-center gap-2.5 px-3 py-2 hover:bg-[var(--surface-2)] transition-colors text-left text-[12.5px]"
            onClick={() => {
              onOpenPhone(contextWorker.worker.id);
              setContextWorker(null);
            }}
          >
            <Smartphone className="w-3.5 h-3.5" style={{ color: 'var(--text-2)' }} />
            <span>Телефон ({contextWorker.worker.phone || phoneFor(contextWorker.worker.id)})</span>
          </button>
          <button
            type="button"
            className="w-full flex items-center gap-2.5 px-3 py-2 hover:bg-[var(--surface-2)] transition-colors text-left text-[12.5px]"
            onClick={() => {
              onEditWorker(contextWorker.worker);
              setContextWorker(null);
            }}
          >
            <Pencil className="w-3.5 h-3.5" style={{ color: 'var(--text-2)' }} />
            <span>Редактировать данные</span>
          </button>
          {onRemoveWorker && (
            <button
              type="button"
              className="w-full flex items-center gap-2.5 px-3 py-2 hover:bg-[var(--surface-2)] transition-colors text-left text-[12.5px] border-t"
              style={{ borderColor: 'var(--border)', color: canRemove(contextWorker.worker) ? 'var(--danger)' : 'var(--text-3)' }}
              disabled={!canRemove(contextWorker.worker)}
              onClick={() => {
                const wId = contextWorker.worker.id;
                setContextWorker(null);
                setRemoveAsk(wId);
              }}
            >
              <UserMinus className="w-3.5 h-3.5" />
              <span>{canRemove(contextWorker.worker) ? 'Снять со смены' : 'На вызове (нельзя)'}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function renderShift(m: PanelModel) {
  return <ShiftTab model={m} />;
}
