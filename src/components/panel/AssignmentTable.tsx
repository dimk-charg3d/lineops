/** Логика назначения одной таблицей: кто подошёл, кто нет и почему, по всем инженерам смены с нужной категорией */
import React from 'react';
import type { DispatchCandidate } from '../../engine/types';
import type { CandidateExplanation } from '../../services/candidateExplain';
import type { CategoryCode } from '../../types';

interface Row {
  id: string;
  name: string;
  category: CategoryCode;
  licence: string;
  busy: string;
  eta: string;
  verdict: string;
  tone: 'chosen' | 'ok' | 'no';
}

export function assignmentRows(candidates: DispatchCandidate[], recommendedId: string | undefined, slaMin: number, ex: CandidateExplanation | null): Row[] {
  const free: Row[] = candidates.map(c => ({
    id: c.workerId, name: c.workerName, category: c.categoryCode, licence: 'есть', busy: 'свободен',
    eta: `${c.etaMinutes.toFixed(1)} мин`,
    verdict: c.workerId === recommendedId ? 'Предложен: прибудет первым' : c.etaMinutes <= slaMin ? 'В запасе' : `Не успеет за ${slaMin} мин`,
    tone: c.workerId === recommendedId ? 'chosen' : 'ok'
  }));
  if (!ex) return free;
  const blocked: Row[] = (ex.blockedRoute || []).map(b => ({
    id: b.workerId, name: b.workerName, category: b.categoryCode, licence: 'есть',
    busy: 'свободен', eta: 'нет пути', verdict: 'Проезд заблокирован: нет маршрута к стоянке', tone: 'no'
  }));
  const busy: Row[] = ex.busyQualified.map(b => ({
    id: b.workerId, name: b.workerName, category: b.categoryCode, licence: 'есть',
    busy: b.standLabel ?? 'занят', eta: '—', verdict: 'Занят: снимать с работы только ради более срочного', tone: 'no'
  }));
  const off: Row[] = ex.offDuty.map(o => ({
    id: o.workerId, name: o.workerName, category: o.categoryCode, licence: 'есть',
    busy: o.offShift ? 'не на смене' : 'недоступен', eta: '—', verdict: 'Недоступен', tone: 'no'
  }));
  const rejected: Row[] = ex.rejected.filter(r => r.code !== 'WRONG_CATEGORY').map(r => ({
    id: r.workerId, name: r.workerName, category: r.categoryCode, licence: 'нет', busy: '—', eta: '—', verdict: r.reason, tone: 'no'
  }));
  return [...free, ...blocked, ...busy, ...off, ...rejected];
}

export const AssignmentTable: React.FC<{ rows: Row[] }> = ({ rows }) => {
  if (rows.length === 0) return null;
  return (
    <details className="ui-card mt-2">
      <summary className="cursor-pointer px-3 py-2 text-[12.5px]" style={{ color: 'var(--text-2)' }}>Таблица назначения ({rows.length})</summary>
      <div className="px-2 pb-2 overflow-x-auto border-t" style={{ borderColor: 'var(--border)' }}>
        <table className="w-full text-[11.5px]">
          <thead>
            <tr className="text-left" style={{ color: 'var(--text-3)' }}>
              <th className="py-1 pr-2 font-medium">Инженер</th>
              <th className="py-1 pr-2 font-medium">Допуск</th>
              <th className="py-1 pr-2 font-medium">Сейчас</th>
              <th className="py-1 pr-2 font-medium">Прибытие</th>
              <th className="py-1 font-medium">Решение</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.id} className="align-top border-t" style={{ borderColor: 'var(--border)', ...(r.tone === 'chosen' ? { background: 'var(--accent-soft)' } : {}) }}>
                <td className="py-1 pr-2" style={{ color: 'var(--text)' }}>{r.name} <span className="num" style={{ color: 'var(--text-3)' }}>{r.category}</span></td>
                <td className="py-1 pr-2">{r.licence}</td>
                <td className="py-1 pr-2">{r.busy}</td>
                <td className="py-1 pr-2 num whitespace-nowrap">{r.eta}</td>
                <td className="py-1" style={{ color: r.tone === 'no' ? 'var(--text-3)' : 'var(--text)' }}>{r.verdict}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
};
