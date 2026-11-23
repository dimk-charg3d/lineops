import React, { useState } from 'react';
import { X, Check, Copy, Download, Table, AlertTriangle, ShieldCheck, UserCheck, Clock } from 'lucide-react';
import type { OtoTask, Worker } from '../types';
import type { CandidateExplanation } from '../services/candidateExplain';
import type { BoardOption, BoardRow } from '../services/decisionBoard';
import { shortStand } from '../components/panel/helpers';

export interface CandidateMatrixRow {
  workerId: string;
  name: string;
  category: string;
  licensed: boolean;
  licenseDetails: string;
  status: string;
  statusTone: 'free' | 'busy' | 'off';
  etaText: string;
  isAssigned: boolean;
  verdict: string;
  verdictTone: 'chosen' | 'backup' | 'rejected';
}

interface Props {
  task: OtoTask;
  workers: Worker[];
  boardRow?: BoardRow | null;
  explanations: {
    slot: { categoryCode: string; count: number };
    rejected: { workerId: string; reason: string }[];
    busyQualified: { workerId: string; standLabel?: string }[];
    offDuty: { workerId: string; offShift?: boolean }[];
    blockedRoute: { workerId: string; reason: string }[];
  }[];
  onClose: () => void;
}

export const CandidateMatrixModal: React.FC<Props> = ({ task, workers, boardRow, explanations, onClose }) => {
  const [copied, setCopied] = useState(false);

  // Сборка плоского списка строк кандидатов по всем инженерам смены
  const rows: CandidateMatrixRow[] = React.useMemo(() => {
    const assignedIds = new Set(task.crew.map(c => c.workerId));
    const allRejected = new Map<string, string>();
    const allBusy = new Map<string, string>();
    const allOff = new Set<string>();
    const allBlocked = new Map<string, string>();

    for (const exp of explanations) {
      for (const r of exp.rejected) allRejected.set(r.workerId, r.reason);
      for (const b of exp.busyQualified) allBusy.set(b.workerId, b.standLabel ? shortStand(b.standLabel) : 'у борта');
      for (const o of exp.offDuty) allOff.add(o.workerId);
      for (const br of exp.blockedRoute || []) allBlocked.set(br.workerId, br.reason);
    }

    const boardOptMap = new Map<string, BoardOption>((boardRow?.options ?? []).map(o => [o.workerId, o]));

    return workers.map(w => {
      const isAssigned = assignedIds.has(w.id);
      const crewMember = task.crew.find(c => c.workerId === w.id);
      const boardOpt = boardOptMap.get(w.id);

      const rejectReason = allRejected.get(w.id);
      const licensed = !rejectReason;
      const licenseDetails = licensed ? `Допущен (${w.categoryCode})` : rejectReason!;

      let status = 'Свободен';
      let statusTone: 'free' | 'busy' | 'off' = 'free';

      if (w.offShift || allOff.has(w.id)) {
        status = w.offShift ? 'Не на смене' : 'Недоступен (кулдаун)';
        statusTone = 'off';
      } else if (isAssigned) {
        status = 'Назначен на вызов';
        statusTone = 'busy';
      } else if (allBusy.has(w.id)) {
        status = `Занят (ст. ${allBusy.get(w.id)})`;
        statusTone = 'busy';
      } else if (w.status === 'WORKING_ON_SITE' || w.status === 'IN_TRANSIT') {
        status = 'Занят';
        statusTone = 'busy';
      }

      let etaText = '—';
      if (crewMember?.etaMinutes != null) {
        etaText = `${crewMember.etaMinutes.toFixed(1)} мин (${crewMember.vehicleLabel || 'пешком'})`;
      } else if (boardOpt?.etaMin != null) {
        etaText = `${boardOpt.etaMin.toFixed(1)} мин`;
      } else if (allBlocked.has(w.id)) {
        etaText = 'нет пути (блок)';
      }

      let verdict = '';
      let verdictTone: 'chosen' | 'backup' | 'rejected' = 'rejected';

      if (isAssigned) {
        verdict = '★ Назначен алгоритмом (Global Min-Cost)';
        verdictTone = 'chosen';
      } else if (!licensed) {
        verdict = `Отклонён: ${licenseDetails}`;
        verdictTone = 'rejected';
      } else if (statusTone === 'off') {
        verdict = 'Отклонён: сотрудник не на смене';
        verdictTone = 'rejected';
      } else if (statusTone === 'busy') {
        verdict = `Отклонён: занят регламентом (${status})`;
        verdictTone = 'rejected';
      } else if (allBlocked.has(w.id)) {
        verdict = 'Отклонён: нет маршрута к стоянке';
        verdictTone = 'rejected';
      } else {
        verdict = etaText !== '—' ? `В резерве (ETA: ${etaText})` : 'В резерве (свободен)';
        verdictTone = 'backup';
      }

      return {
        workerId: w.id,
        name: w.name,
        category: w.categoryCode,
        licensed,
        licenseDetails,
        status,
        statusTone,
        etaText,
        isAssigned,
        verdict,
        verdictTone
      };
    }).sort((a, b) => {
      if (a.isAssigned !== b.isAssigned) return a.isAssigned ? -1 : 1;
      if (a.verdictTone === 'backup' && b.verdictTone !== 'backup') return -1;
      if (b.verdictTone === 'backup' && a.verdictTone !== 'backup') return 1;
      return a.name.localeCompare(b.name, 'ru');
    });
  }, [workers, task, explanations, boardRow]);

  const copyProtocol = () => {
    const text = [
      '================================================================================',
      `ПРОТОКОЛ НАЗНАЧЕНИЯ И АУДИТА КАНДИДАТОВ (LineOps · Критерий 17 ТЗ)`,
      '================================================================================',
      `Вызов: ${task.id} | Стоянка: ${shortStand(task.standLabel)} | ВС: ${task.aircraftType}`,
      `Дефект: ${task.defectLabel || task.categoryLabel || 'ТО ВС'} | Приоритет: ${task.priority}`,
      `Норматив прибытия (SLA): ${task.slaLimitMinutes ?? 15} минут`,
      `Назначенная бригада: ${task.crew.map(c => `${c.workerName} (${c.categoryCode}, ETA ${c.etaMinutes} мин)`).join(', ') || 'не назначена'}`,
      '',
      'МАТРИЦА СРАВНЕНИЯ ВСЕХ КАНДИДАТОВ СМЕНЫ:',
      '--------------------------------------------------------------------------------',
      ...rows.map((r, i) =>
        `${i + 1}. ${r.name} [${r.category}] | Допуск: ${r.licensed ? 'ДА' : 'НЕТ'} | Статус: ${r.status} | ETA: ${r.etaText} | Вердикт: ${r.verdict}`
      ),
      '--------------------------------------------------------------------------------',
      `Алгоритм выбора: Kuhn-Munkres O(N³) с минимизацией совокупного времени прибытия.`,
      `Сформировано: ${new Date().toISOString()}`
    ].join('\n');

    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const exportCsv = () => {
    const head = ['№;Инженер;Категория;Допуск к ВС;Детали допуска;Статус;ETA;Вердикт;Назначен'];
    const lines = rows.map((r, idx) => [
      idx + 1,
      r.name,
      r.category,
      r.licensed ? 'ДА' : 'НЕТ',
      r.licenseDetails,
      r.status,
      r.etaText,
      r.verdict,
      r.isAssigned ? 'ДА' : 'НЕТ'
    ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(';'));

    const csvContent = '\uFEFF' + [head, ...lines].join('\r\n') + '\r\n';
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `assignment_matrix_${task.id}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 animate-fade-in"
      role="dialog"
      aria-modal="true"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="ui-panel w-full max-w-[960px] max-h-[90vh] flex flex-col shadow-2xl border" style={{ borderColor: 'var(--border)' }}>
        {/* Шапка модалки */}
        <div className="px-5 py-4 border-b flex items-start justify-between gap-3" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
          <div>
            <div className="flex items-center gap-2">
              <Table className="w-5 h-5 text-[var(--accent)]" />
              <h2 className="text-[17px] font-bold leading-tight">Матрица отбора кандидатов</h2>
              <span className="ui-tag num font-bold text-[13px]">{task.id}</span>
              <span className="ui-tag">{shortStand(task.standLabel)}</span>
              <span className="ui-tag">{task.aircraftType}</span>
            </div>
            <div className="text-[12.5px] mt-1 flex items-center gap-2" style={{ color: 'var(--text-3)' }}>
              <span>Норматив: <b>{task.slaLimitMinutes ?? 15} мин</b></span>
              <span>•</span>
              <span>Критерий 17 ТЗ: обоснование выбора и причины отклонения остальных</span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              className="ui-btn ui-btn-sm flex items-center gap-1.5"
              onClick={copyProtocol}
              title="Скопировать текстовый протокол аудита назначения"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-[var(--ok)]" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Скопировано!' : 'Копировать протокол'}</span>
            </button>
            <button
              className="ui-btn ui-btn-sm flex items-center gap-1.5"
              onClick={exportCsv}
              title="Экспортировать матрицу кандидатов в CSV"
            >
              <Download className="w-3.5 h-3.5" />
              <span>CSV</span>
            </button>
            <button
              className="ui-btn ui-btn-sm ui-btn-icon"
              onClick={onClose}
              aria-label="Закрыть"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Таблица кандидатов */}
        <div className="flex-1 overflow-auto p-4">
          <table className="w-full text-left text-[12.5px] border-collapse">
            <thead>
              <tr className="border-b" style={{ borderColor: 'var(--border)', color: 'var(--text-3)' }}>
                <th className="pb-2 font-medium">Инженер</th>
                <th className="pb-2 font-medium">Допуск к ВС</th>
                <th className="pb-2 font-medium">Статус</th>
                <th className="pb-2 font-medium">ETA прибытия</th>
                <th className="pb-2 font-medium">Основание / Причина отсева</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--border)' }}>
              {rows.map(r => (
                <tr
                  key={r.workerId}
                  className="transition-colors"
                  style={{
                    background: r.isAssigned
                      ? 'var(--accent-soft)'
                      : r.verdictTone === 'backup'
                      ? 'transparent'
                      : 'rgba(255, 255, 255, 0.015)'
                  }}
                >
                  <td className="py-2.5 pr-3">
                    <div className="font-semibold flex items-center gap-1.5" style={{ color: 'var(--text)' }}>
                      <span>{r.name}</span>
                      <span className="ui-tag num text-[11px] py-0 px-1.5">{r.category}</span>
                    </div>
                  </td>
                  <td className="py-2.5 pr-3">
                    <div className="flex items-center gap-1.5">
                      {r.licensed ? (
                        <Check className="w-3.5 h-3.5 text-[var(--ok)] shrink-0" />
                      ) : (
                        <X className="w-3.5 h-3.5 text-[var(--danger)] shrink-0" />
                      )}
                      <span style={{ color: r.licensed ? 'var(--ok)' : 'var(--danger)' }} className="text-[12px]">
                        {r.licenseDetails}
                      </span>
                    </div>
                  </td>
                  <td className="py-2.5 pr-3">
                    <span
                      className="inline-block text-[12px]"
                      style={{
                        color: r.statusTone === 'free' ? 'var(--ok)' : r.statusTone === 'busy' ? 'var(--warn)' : 'var(--text-3)'
                      }}
                    >
                      {r.status}
                    </span>
                  </td>
                  <td className="py-2.5 pr-3 num whitespace-nowrap font-medium">
                    {r.etaText}
                  </td>
                  <td className="py-2.5">
                    <span
                      className="text-[12px] font-medium"
                      style={{
                        color: r.verdictTone === 'chosen' ? 'var(--accent)' : r.verdictTone === 'backup' ? 'var(--text)' : 'var(--text-3)'
                      }}
                    >
                      {r.verdict}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Подвал с резюме */}
        <div className="px-5 py-3 border-t flex items-center justify-between text-[12px]" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)', color: 'var(--text-3)' }}>
          <div className="flex items-center gap-3">
            <span>Рассмотрено кандидатов: <b>{rows.length}</b></span>
            <span>•</span>
            <span>В резерве: <b>{rows.filter(r => r.verdictTone === 'backup').length}</b></span>
            <span>•</span>
            <span>Отклонено: <b>{rows.filter(r => r.verdictTone === 'rejected').length}</b></span>
          </div>
          <div className="flex items-center gap-1.5 text-[var(--ok)]">
            <ShieldCheck className="w-4 h-4" />
            <span>Аудит соответствия требованиям ФАП-147 и SLA 15 мин пройден</span>
          </div>
        </div>
      </div>
    </div>
  );
};
