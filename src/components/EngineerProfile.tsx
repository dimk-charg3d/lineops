/**
 * ============================================================================
 * ПРОФИЛЬ СОТРУДНИКА (ENGINEER PROFILE)
 * ----------------------------------------------------------------------------
 * Личная информация на странице сотрудника (`#/engineer?w=ID`): кто он, где,
 * чем занят, на какие типы ВС допущен и до какого срока. Строится из снимка
 * диспетчерской, поэтому страница появляется для любого сотрудника любой
 * смены без отдельной регистрации.
 * ============================================================================
 */
import React from 'react';
import { Phone } from 'lucide-react';
import type { BridgeWorker } from '../services/engineerBridge';
import { SIM_TODAY, aircraftGroupOf, AIRCRAFT_GROUP_LABEL } from '../core/qualification';
import { CATEGORY_NAME, VEHICLE_LABEL, WORKER_STATUS } from '../utils/workerStatus';
import { phoneFor, telHref } from '../utils/contact';

/** Группа допуска по перечню типов: «узкофюзеляжные», либо сами типы, если группа смешанная */
export function ratingTitle(types: string[]): string {
  const groups = new Set(types.map(t => aircraftGroupOf(t)));
  if (groups.size === 1) {
    const g = [...groups][0];
    if (g) return AIRCRAFT_GROUP_LABEL[g];
  }
  return types.join(', ');
}

const fmtDate = (iso: string) => iso.split('-').reverse().join('.');

export const EngineerProfile: React.FC<{ worker: BridgeWorker }> = ({ worker }) => {
  const st = WORKER_STATUS[worker.status];
  const phone = phoneFor(worker.id);

  return (
    <div className="px-4 py-3 border-b space-y-2" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
      <div className="flex items-center gap-2 text-[12.5px]">
        <span className="w-2 h-2 rounded-full shrink-0" style={{ background: st.color }} />
        <span className="font-medium">{st.label}</span>
        <a className="num ml-auto inline-flex items-center gap-1" style={{ color: 'var(--accent-text)' }} href={telHref(phone)} title="Служебный номер">
          <Phone className="w-3.5 h-3.5" />{phone}
        </a>
      </div>

      <dl className="grid grid-cols-3 gap-2 text-[11.5px]">
        <div>
          <dt style={{ color: 'var(--text-3)' }}>Табельный</dt>
          <dd className="num font-semibold truncate">{worker.id}</dd>
        </div>
        <div>
          <dt style={{ color: 'var(--text-3)' }}>Категория</dt>
          <dd className="font-semibold">{worker.categoryCode} · {CATEGORY_NAME[worker.categoryCode]}</dd>
        </div>
        <div>
          <dt style={{ color: 'var(--text-3)' }}>Вызовов за смену</dt>
          <dd className="num font-semibold">{worker.dispatchedCount ?? 0}</dd>
        </div>
        {worker.baseId && (
          <div>
            <dt style={{ color: 'var(--text-3)' }}>База</dt>
            <dd className="font-semibold truncate">{worker.baseId}</dd>
          </div>
        )}
        {worker.vehicle && (
          <div>
            <dt style={{ color: 'var(--text-3)' }}>Транспорт</dt>
            <dd className="font-semibold">{VEHICLE_LABEL[worker.vehicle]}</dd>
          </div>
        )}
      </dl>

      <details className="text-[11.5px]">
        <summary className="cursor-pointer" style={{ color: 'var(--text-2)' }}>
          Допуски на типы ВС{worker.ratings ? ` · ${worker.ratings.length}` : ''}
        </summary>
        <div className="mt-1.5 space-y-1">
          {!worker.ratings || worker.ratings.length === 0 ? (
            <div style={{ color: 'var(--text-3)' }}>Ограничений по типам ВС нет.</div>
          ) : worker.ratings.map((r, i) => {
            const expired = r.validUntil < SIM_TODAY;
            return (
              <div key={i} className="flex items-start gap-2">
                <span className="flex-1">{ratingTitle(r.aircraftTypes)}</span>
                <span className={`ui-tag num ${expired ? 'ui-tag-danger' : 'ui-tag-ok'}`}>
                  {expired ? 'истёк' : 'до'} {fmtDate(r.validUntil)}
                </span>
              </div>
            );
          })}
          <div style={{ color: 'var(--text-3)' }}>Срок отметки проверяется на дату смены {fmtDate(SIM_TODAY)}.</div>
        </div>
      </details>
    </div>
  );
};
