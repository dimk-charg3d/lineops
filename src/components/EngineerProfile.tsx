/**
 * ============================================================================
 * ПРОФИЛЬ СОТРУДНИКА (ENGINEER PROFILE)
 * ----------------------------------------------------------------------------
 * Личная информация на странице сотрудника (`#/engineer?w=ID`): кто он, где,
 * чем занят. Коротко: на телефоне важен вызов, а не анкета. Строится из снимка
 * диспетчерской, поэтому страница появляется для любого сотрудника любой
 * смены без отдельной регистрации.
 * ============================================================================
 */
import React from 'react';
import type { BridgeWorker } from '../services/engineerBridge';
import { aircraftGroupOf, AIRCRAFT_GROUP_LABEL } from '../core/qualification';
import { VEHICLE_LABEL, WORKER_STATUS } from '../utils/workerStatus';
import type { CategoryCode } from '../types';

/** Категория одним словом */
export const CATEGORY_WORD: Record<CategoryCode, string> = { B1: 'Механик', B2: 'Авионик', A: 'Техник' };

/** Группа допуска по перечню типов: «узкофюзеляжные», либо сами типы, если группа смешанная */
export function ratingTitle(types: string[]): string {
  const groups = new Set(types.map(t => aircraftGroupOf(t)));
  if (groups.size === 1) {
    const g = [...groups][0];
    if (g) return AIRCRAFT_GROUP_LABEL[g];
  }
  return types.join(', ');
}

export const EngineerProfile: React.FC<{ worker: BridgeWorker }> = ({ worker }) => {
  const st = WORKER_STATUS[worker.status];

  return (
    <div className="px-4 py-3 border-b space-y-2" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
      <div className="flex items-center gap-2 text-[12.5px]">
        <span className="w-2 h-2 rounded-full shrink-0" style={{ background: st.color }} />
        <span className="font-medium">{st.label}</span>
      </div>
      {(worker.fullName || worker.position) && (
        <div className="text-[12.5px] leading-snug">
          {worker.fullName && <div className="font-semibold">{worker.fullName}</div>}
          {worker.position && <div style={{ color: 'var(--text-3)' }}>{worker.position}</div>}
        </div>
      )}

      <dl className="grid grid-cols-3 gap-2 text-[11.5px]">
        <div>
          <dt style={{ color: 'var(--text-3)' }}>Табельный</dt>
          <dd className="num font-semibold truncate">{worker.id}</dd>
        </div>
        <div>
          <dt style={{ color: 'var(--text-3)' }}>Категория</dt>
          <dd className="font-semibold">{CATEGORY_WORD[worker.categoryCode]}</dd>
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

    </div>
  );
};
