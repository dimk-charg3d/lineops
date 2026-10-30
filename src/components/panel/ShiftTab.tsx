/** Вкладка «Смена»: кто где, квалификация и транспорт, машины на автопарках, прогноз нагрузки */
import React from 'react';
import { Worker } from '../../types';
import { VEHICLE_KIND_LABELS } from '../../constants';
import { buildPredictiveLoadInsights, getVehiclePool, gseSummary } from '../../services';
import { WORKER_STATUS, CATEGORY_NAME } from '../../utils/workerStatus';
import { phoneFor, employeePageUrl } from '../../utils/contact';
import { courierStatusText } from '../../services/partsLogistics';
import { MessageSquare, Car, Pencil, ExternalLink } from 'lucide-react';
import { shortStand } from './helpers';
import type { PanelModel } from './model';

export function renderShift(m: PanelModel) {
  const { couriers, workers, tasks, simClockSec, onOpenPhone, onEditWorker, shiftFilter, setShiftFilter, active } = m;
  const insights = buildPredictiveLoadInsights(tasks, workers);
  const pool = getVehiclePool();
  const gse = gseSummary();
  const isFree = (w: Worker) => w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING';
  const list = workers
    .filter(w => shiftFilter === 'ALL' || w.categoryCode === shiftFilter)
    .sort((a, b) => Number(isFree(a)) - Number(isFree(b)) || a.categoryCode.localeCompare(b.categoryCode) || a.name.localeCompare(b.name));

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        {insights.map(ins => {
          const total = workers.filter(w => w.categoryCode === ins.categoryCode).length;
          const free = workers.filter(w => w.categoryCode === ins.categoryCode && isFree(w)).length;
          return (
            <div key={ins.categoryCode} className="ui-card p-2.5" style={{ borderColor: ins.deficit > 0 ? 'var(--danger)' : undefined }}>
              <div className="flex items-baseline justify-between">
                <span className="num text-[13px] font-bold">{ins.categoryCode}</span>
                <span className="num text-[12px]" style={{ color: 'var(--text-3)' }}>{free}/{total}</span>
              </div>
              <div className="text-[11px] leading-tight mt-0.5" style={{ color: 'var(--text-3)' }}>{CATEGORY_NAME[ins.categoryCode]}</div>
              <div className="text-[11.5px] mt-1.5 font-medium" style={{ color: ins.deficit > 0 ? 'var(--danger)' : 'var(--ok)' }}>
                {ins.deficit > 0 ? `не хватает ${ins.deficit}` : 'свободных хватает'}
              </div>
            </div>
          );
        })}
      </div>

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

      <div className="flex items-center justify-between">
        <div className="ui-label">Сотрудники · {list.length}</div>
        <div className="ui-seg">
          {(['ALL', 'B1', 'B2', 'A'] as const).map(f => (
            <button key={f} data-active={shiftFilter === f} onClick={() => setShiftFilter(f)} className={f === 'ALL' ? '' : 'num'}>
              {f === 'ALL' ? 'Все' : f}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-1">
        {list.map(w => {
          const unavailable = !!w.unavailableUntilSimSec && w.unavailableUntilSimSec > simClockSec;
          const st = unavailable
            ? { label: 'Отказался от вызова, недоступен', color: 'var(--danger)' }
            : w.awaitingAck
              ? { label: 'Получил вызов, не ответил', color: 'var(--warn)' }
              : WORKER_STATUS[w.status];
          const task = w.currentTaskId ? tasks.find(t => t.id === w.currentTaskId) : undefined;
          return (
            <div key={w.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-[var(--surface-2)]">
              <span className="w-2 h-2 rounded-full shrink-0" style={{ background: st.color }} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-[13px] font-medium truncate">{w.name}</span>
                  <span className="ui-tag num">{w.categoryCode}</span>
                  {w.vehicle === 'APRON_VEHICLE' && <Car className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-3)' }} />}
                </div>
                <div className="text-[11.5px] truncate" style={{ color: 'var(--text-3)' }}>
                  {st.label}{task ? ` · стоянка ${shortStand(task.standLabel)}` : ''}
                </div>
                <div className="num text-[11px] truncate" style={{ color: 'var(--text-3)' }}>{phoneFor(w.id)}</div>
              </div>
              <a
                className="ui-btn ui-btn-sm ui-btn-icon"
                style={{ width: 28 }}
                href={employeePageUrl(w.id)}
                target="_blank"
                rel="noopener"
                title="Личная страница сотрудника: уведомления, профиль, допуски. Ссылку можно открыть на телефоне"
                aria-label={`Страница сотрудника: ${w.name}`}
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
              <button className="ui-btn ui-btn-sm ui-btn-icon" style={{ width: 28 }} onClick={() => onOpenPhone(w.id)} title="Телефон сотрудника" aria-label={`Телефон: ${w.name}`}>
                <MessageSquare className="w-3.5 h-3.5" />
              </button>
              <button className="ui-btn ui-btn-sm ui-btn-icon" style={{ width: 28 }} onClick={() => onEditWorker(w)} title="Изменить квалификацию, базу или переместить" aria-label={`Изменить: ${w.name}`}>
                <Pencil className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
