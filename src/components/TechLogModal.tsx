/**
 * ============================================================================
 * ЖУРНАЛ ТЕХНИЧЕСКОГО ОБСЛУЖИВАНИЯ СМЕНЫ (TECH LOG MODAL)
 * ----------------------------------------------------------------------------
 * Одна строка — одна запись журнала по вызову: борт, глава ATA, дефект,
 * время прибытия против регламента, статус. В раскрытой записи — бригада,
 * спецтехника, деталь, хронология, выполненные работы и запись о допуске
 * к эксплуатации (CRS). Журнал выгружается в CSV.
 * Записи собирает services/techLog из истории вызовов смены.
 * ============================================================================
 */

import React, { useEffect, useMemo, useState } from 'react';
import { X, Download, ChevronRight, FileText } from 'lucide-react';
import type { CrewNotification, OtoTask } from '../types';
import type { ShiftOperatorsState } from '../engine/types';
import { DAY_PART_PROFILES } from '../core/dayPart';
import { buildTechLog, logClock, techLogSummary, techLogToCsv, TECH_LOG_STATUS_LABEL, TechLogEntry } from '../services/techLog';
import type { DispatcherAlert } from '../services/dispatcherAlerts';
import { exportTechLogToOds } from '../services/odsExport';
import { loadStoredOperatorProfile, loadStoredPartnerProfile } from '../services/operatorProfile';
import { loadSession } from '../services/serverLink';

interface TechLogModalProps {
  isOpen: boolean;
  onClose: () => void;
  tasks: OtoTask[];
  notifications: CrewNotification[];
  /** Вызовы текущей смены: незавершённые вне набора показываются снятыми */
  activeTaskIds: ReadonlySet<string>;
  /** Операторы рабочих мест (начальник смены, диспетчер) */
  shiftOperators?: ShiftOperatorsState;
  /** Подсказки диспетчеру и рассогласования (п. 6.2.1 ТЗ) */
  dispatcherAlerts?: DispatcherAlert[];
  /** Открыть сводную ведомость отложенных дефектов по MEL (HIL) на смену (Критерий 14) */
  onOpenMelHil?: () => void;
  /** Журнал событий по п. 3.2 ТЗ / Критерий 22 (CSV с точностью до мс) */
  onExportEventsCsv?: () => void;
  /** Сводный отчёт смены (ГОСТ ODS) */
  onExportShiftOds?: () => void;
  /** Реестр вызовов смены (CSV) */
  onExportShiftCsv?: () => void;
}

type Filter = 'ALL' | 'OPEN' | 'CLOSED';

const PRIORITY_TAG: Record<string, string> = { AOG: 'ui-tag-danger', URGENT: 'ui-tag-warn', ROUTINE: '' };

const statusTag = (e: TechLogEntry) =>
  e.status === 'CLOSED' ? 'ui-tag-ok' : e.status === 'OPEN' ? 'ui-tag-warn' : e.status === 'CANCELLED' ? '' : 'ui-tag-accent';

const rub = (v: number) => `${v.toLocaleString('ru-RU')} ₽`;

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="min-w-0">
    <div className="ui-label">{label}</div>
    <div className="text-[12.5px] mt-0.5 leading-snug">{children}</div>
  </div>
);

const EntryDetails: React.FC<{ e: TechLogEntry }> = ({ e }) => (
  <div className="px-3 pb-3 pt-1 space-y-3 text-[12.5px]">
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
      <Field label="Борт">{e.registration} · {e.aircraftType}</Field>
      <Field label="Источник">{e.source}</Field>
      <Field label="MEL">{e.melNote}</Field>
      <Field label="Спецтехника и ЗИП">{[...e.equipment, e.part ? `деталь: ${e.part}` : ''].filter(Boolean).join('; ') || '—'}</Field>
    </div>

    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
      <Field label="Открыта"><span className="num">{logClock(e.openedAtSimSec)}</span></Field>
      <Field label="Выезд"><span className="num">{logClock(e.dispatchedAtSimSec)}</span></Field>
      <Field label="У борта">
        <span className="num">{logClock(e.arrivedAtSimSec)}</span>
        {e.arrivalMin != null && <span className="num" style={{ color: e.withinSla ? 'var(--ok)' : 'var(--danger)' }}> · {e.arrivalMin} мин</span>}
      </Field>
      <Field label="Начало работ"><span className="num">{logClock(e.workStartedAtSimSec)}</span></Field>
      <Field label="Закрыта"><span className="num">{logClock(e.closedAtSimSec)}</span></Field>
    </div>

    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
      <Field label="Время суток">{e.laborFactor >= 1.2 ? DAY_PART_PROFILES.NIGHT.label : e.laborFactor > 1 ? 'день → ночь (пересёк 22:00)' : DAY_PART_PROFILES.DAY.label}</Field>
      <Field label="Чел.-часов"><span className="num">{e.manHours}</span></Field>
      <Field label="Тариф"><span className="num">×{e.laborFactor}</span>{e.laborFactor >= 1.2 ? ' ночной' : e.laborFactor > 1 ? ' день + ночная доплата' : ' обычный'}</Field>
      <Field label="Стоимость труда"><span className="num">{rub(e.laborCostRub)}</span></Field>
    </div>

    {e.algoDurationMs != null && (
      <div className="flex items-center justify-between px-2.5 py-1.5 rounded" style={{ background: 'var(--surface-2)' }}>
        <span className="ui-label">Время работы алгоритма назначения</span>
        <span className="num font-bold text-[var(--accent)]">{e.algoDurationMs} мс</span>
      </div>
    )}

    <Field label="Исполнители">
      {e.crew.length === 0 ? 'не назначены' : e.crew.map(c => `${c.name} (${c.category}, таб. ${c.tabNo})`).join(', ')}
    </Field>

    <div>
      <div className="ui-label mb-1">Хронология</div>
      <ol className="space-y-0.5">
        {e.events.map((ev, i) => (
          <li key={i} className="flex gap-2">
            <span className="num shrink-0" style={{ color: 'var(--text-3)' }}>{logClock(ev.atSimSec)}</span>
            <span className="min-w-0" style={{ color: 'var(--text-2)' }}>{ev.text}</span>
          </li>
        ))}
      </ol>
    </div>

    {e.action && <Field label="Выполненные работы">{e.action}</Field>}

    {e.deferral && (
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Field label="Пункт MEL">{e.deferral.melRef}{e.deferral.mel ? `, кат. ${e.deferral.mel}` : ''}</Field>
        <Field label="Срок устранения"><span className="num">{e.deferral.dueAtMs ? new Date(e.deferral.dueAtMs).toLocaleDateString('ru-RU') : '—'}</span></Field>
        <Field label="Процедуры и плакард">{[e.deferral.procedures.m ? '(M) выполнена' : '(M) —', e.deferral.procedures.o ? '(O) передана' : '(O) —', e.deferral.placard ? 'INOP установлен' : 'без плакарда'].join(' · ')}</Field>
        <Field label="Решение MCC">{e.deferral.decidedBy}{e.deferral.comment ? ` · ${e.deferral.comment}` : ''}</Field>
      </div>
    )}

    {e.crs ? (
      <div className="ui-card p-3 rounded-lg border space-y-2.5" style={{ borderColor: e.closure === 'DEFERRED' ? 'var(--warn)' : 'var(--ok)', background: 'var(--surface-2)' }}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-mono font-bold text-[13px] px-2 py-0.5 rounded tracking-wide" style={{ background: 'var(--surface-1)', color: 'var(--accent)' }}>
              {e.crs.code}
            </span>
            <span className="text-[12px] font-semibold" style={{ color: e.closure === 'DEFERRED' ? 'var(--warn)' : 'var(--ok)' }}>
              {e.closure === 'DEFERRED' ? 'Допуск с отложенным дефектом (MEL)' : 'Сертификат готовности ВС к вылету (CRS)'}
            </span>
            {e.crs.requiresB1B2Confirmation && (
              <span className="ui-tag ui-tag-warn text-[11px] font-semibold" title="Согласно ФАП-147 специалист кат. A не имеет права единолично выпускать ВС на работы уровня B1/B2">
                Требуется подтверждение B1/B2 (ФАП-147)
              </span>
            )}
          </div>
          <div className="text-[11px] font-mono text-right" style={{ color: 'var(--text-3)' }}>
            отпечаток: <span className="font-bold">{e.crs.hash}</span> · время: <span className="num">{logClock(e.crs.atSimSec)}</span>
          </div>
        </div>

        <div className="text-[12px] leading-snug">{e.crs.text}</div>

        {/* Тройственный блок подписи: Бригада + Начальник смены + Диспетчер */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-1 text-[11.5px]">
          <div className="p-2 rounded border" style={{ borderColor: e.crs.requiresB1B2Confirmation ? 'var(--warn)' : 'var(--border)', background: 'var(--surface-1)' }}>
            <div className="ui-label text-[10px] text-[var(--accent)] font-semibold uppercase tracking-wider">1. Сертифицирующий специалист</div>
            <div className="font-medium mt-0.5 flex items-center gap-1.5 flex-wrap">
              <span>{e.crs.name}</span>
              <span className="font-mono text-[10.5px]" style={{ color: e.crs.requiresB1B2Confirmation ? 'var(--warn)' : 'var(--ok)' }}>
                [ФАП-147: {e.crs.category === 'B1' ? 'B1.1' : e.crs.category === 'A' ? 'A1' : e.crs.category}]
              </span>
              {e.crs.requiresB1B2Confirmation && (
                <span className="text-[10px] px-1 py-0.2 rounded font-semibold" style={{ background: 'var(--warn-bg, rgba(234,179,8,0.15))', color: 'var(--warn)' }}>
                  Требует подтверждения B1/B2
                </span>
              )}
            </div>
            <div className="text-[10.5px] mt-0.5" style={{ color: 'var(--text-3)' }}>
              {e.crs.crew && e.crs.crew.length > 1
                ? `Бригада: ${e.crs.crew.map(c => `${c.name} (${c.category === 'B1' ? 'B1.1' : c.category === 'A' ? 'A1' : c.category})`).join(', ')}`
                : `табельный №${e.crs.tabNo}`}
            </div>
          </div>

          <div className="p-2 rounded border" style={{ borderColor: 'var(--border)', background: 'var(--surface-1)' }}>
            <div className="ui-label text-[10px] text-[var(--accent)] font-semibold uppercase tracking-wider">2. Начальник смены ОТО</div>
            <div className="font-medium mt-0.5 flex items-center gap-1.5 flex-wrap">
              <span>{e.crs.shiftLead?.name || 'Громов В.С.'}</span>
              <span className="font-mono text-[10.5px] text-[var(--accent)]">[ФАП-147: кат. C]</span>
            </div>
            <div className="text-[10.5px] mt-0.5" style={{ color: 'var(--text-3)' }}>
              {e.crs.shiftLead?.roleTitle || 'Начальник смены'} · таб. №{e.crs.shiftLead?.tabNo || '—'}
            </div>
          </div>

          <div className="p-2 rounded border" style={{ borderColor: 'var(--border)', background: 'var(--surface-1)' }}>
            <div className="ui-label text-[10px] text-[var(--accent)] font-semibold uppercase tracking-wider">3. Диспетчер ОТО</div>
            <div className="font-medium mt-0.5">{e.crs.dispatcher?.name || 'Диспетчер'}</div>
            <div className="text-[10.5px] mt-0.5" style={{ color: 'var(--text-3)' }}>
              {e.crs.dispatcher?.roleTitle || 'Диспетчер ОТО'} · таб. №{e.crs.dispatcher?.tabNo || '—'}
            </div>
          </div>
        </div>
      </div>
    ) : (
      <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>
        {e.cancelled
          ? `Вызов отменён диспетчерской в ${logClock(e.cancelled.atSimSec)}${e.cancelled.reason ? `: ${e.cancelled.reason}` : ''}. CRS не оформлялся.`
          : e.status === 'CANCELLED' ? 'Вызов снят при смене сценария или состава смены, CRS не оформлялся.' : 'CRS не оформлен: работы не завершены.'}
      </div>
    )}
  </div>
);

export const TechLogModal: React.FC<TechLogModalProps> = ({ isOpen, onClose, tasks, notifications, activeTaskIds, shiftOperators, dispatcherAlerts, onOpenMelHil, onExportEventsCsv, onExportShiftOds, onExportShiftCsv }) => {
  const [filter, setFilter] = useState<Filter>('ALL');
  const [openId, setOpenId] = useState<string | null>(null);

  const effectiveOperators = useMemo(() => {
    const base = { ...(shiftOperators ?? {}) };
    const lead = loadStoredOperatorProfile('SHIFT_LEAD');
    if (lead && !base.shiftLead) {
      base.shiftLead = { ...lead, role: 'SHIFT_LEAD' };
    }
    const disp = loadStoredOperatorProfile('DISPATCHER');
    if (disp && !base.dispatcher) {
      base.dispatcher = { ...disp, role: 'DISPATCHER' };
    }
    const partner = loadStoredPartnerProfile();
    if (partner) {
      if (partner.role === 'SHIFT_LEAD' && !base.shiftLead) {
        base.shiftLead = { ...partner, role: 'SHIFT_LEAD' };
      } else if (partner.role === 'DISPATCHER' && !base.dispatcher) {
        base.dispatcher = { ...partner, role: 'DISPATCHER' };
      }
    }
    const session = loadSession('desk') || loadSession('engineer');
    if (session) {
      if (session.role === 'SHIFT_LEAD' && !base.shiftLead) {
        base.shiftLead = { fullName: session.login, shortName: session.login, tabNo: session.workerId || '0001', role: 'SHIFT_LEAD' };
      } else if (session.role === 'DISPATCHER' && !base.dispatcher) {
        base.dispatcher = { fullName: session.login, shortName: session.login, tabNo: session.workerId || '0002', role: 'DISPATCHER' };
      }
    }
    const firstCrew = tasks.find(t => t.crew.length > 0)?.crew[0];
    if (firstCrew) {
      if (!base.shiftLead) {
        base.shiftLead = { fullName: firstCrew.workerName, shortName: firstCrew.workerName, tabNo: firstCrew.workerId, role: 'SHIFT_LEAD' };
      }
      if (!base.dispatcher) {
        const secondCrew = tasks.find(t => t.crew.length > 1)?.crew[1] || firstCrew;
        base.dispatcher = { fullName: secondCrew.workerName, shortName: secondCrew.workerName, tabNo: secondCrew.workerId, role: 'DISPATCHER' };
      }
    }
    return base;
  }, [shiftOperators, tasks]);

  const entries = useMemo(() => (isOpen ? buildTechLog(tasks, notifications, activeTaskIds, {
    shiftLeadName: effectiveOperators.shiftLead?.shortName,
    shiftLeadTabNo: effectiveOperators.shiftLead?.tabNo,
    dispatcherName: effectiveOperators.dispatcher?.shortName,
    dispatcherTabNo: effectiveOperators.dispatcher?.tabNo,
    dispatcherAlerts
  }) : []), [isOpen, tasks, notifications, activeTaskIds, effectiveOperators, dispatcherAlerts]);
  const summary = useMemo(() => techLogSummary(entries), [entries]);
  const shown = useMemo(() => {
    const done = (e: TechLogEntry) => e.status === 'CLOSED' || e.status === 'CANCELLED';
    const list = filter === 'ALL' ? entries : entries.filter(e => (filter === 'CLOSED') === done(e));
    return [...list].reverse();
  }, [entries, filter]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const exportCsv = () => {
    // BOM — чтобы Excel распознал UTF-8 и кириллицу
    const blob = new Blob(['﻿' + techLogToCsv(entries)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'lineops-tech-log.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 animate-fadeIn" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="ui-panel w-full max-w-5xl max-h-[92vh] flex flex-col" onClick={ev => ev.stopPropagation()}>
        <div className="p-4 sm:p-5 flex items-start justify-between gap-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="min-w-0">
            <h3 className="text-[16px] font-bold">Журнал ТО смены</h3>
            <p className="text-[13px] mt-0.5" style={{ color: 'var(--text-3)' }}>
              Запись на каждый вызов: дефект по ATA, бригада, время прибытия, выполненные работы и допуск к эксплуатации (CRS).
            </p>
          </div>
          <button type="button" className="ui-btn ui-btn-icon shrink-0" onClick={onClose} aria-label="Закрыть"><X className="w-4 h-4" /></button>
        </div>

        <div className="px-4 sm:px-5 py-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-b text-[13px]" style={{ borderColor: 'var(--border)' }}>
          <span>Записей <b className="num">{summary.total}</b></span>
          <span>Закрыто <b className="num">{summary.closed}</b></span>
          <span>Открыто <b className="num">{summary.open}</b></span>
          <span>AOG <b className="num">{summary.aog}</b></span>
          <span title="Труд бригад в пути и на борту; ночью тариф ×1.2">Стоимость труда <b className="num">{rub(summary.laborCostRub)}</b>{summary.nightCalls > 0 && <span style={{ color: 'var(--text-3)' }}> · ночных вызовов {summary.nightCalls}</span>}</span>
          <span title="Норматив — тот, что действовал при создании вызова">Прибытие в норматив <b className="num">{summary.withinSla} из {summary.arrived}</b></span>
          <div className="flex-1" />
          <div className="ui-seg">
            {(['ALL', 'OPEN', 'CLOSED'] as Filter[]).map(f => (
              <button key={f} type="button" data-active={filter === f} onClick={() => setFilter(f)}>
                {f === 'ALL' ? 'Все' : f === 'OPEN' ? 'Открытые' : 'Закрытые'}
              </button>
            ))}
          </div>
          <button type="button" className="ui-btn ui-btn-sm" onClick={exportCsv} disabled={entries.length === 0} title="Выгрузить журнал ТО в CSV">
            <Download className="w-3.5 h-3.5" /> Журнал ТО (CSV)
          </button>
          {onExportEventsCsv && (
            <button type="button" className="ui-btn ui-btn-sm" onClick={onExportEventsCsv} title="Журнал событий по п. 3.2 ТЗ / Критерий 22 (CSV с точностью до мс)">
              <Download className="w-3.5 h-3.5" /> Журнал событий (CSV)
            </button>
          )}
          <button type="button" className="ui-btn ui-btn-sm" onClick={onExportShiftOds ?? (() => exportTechLogToOds(entries))} disabled={!onExportShiftOds && entries.length === 0} title="Отчёт смены по ГОСТ Р ИСО/МЭК 26300 (ODS)">
            <Download className="w-3.5 h-3.5" /> Отчёт смены (ODS)
          </button>
          {onExportShiftCsv && (
            <button type="button" className="ui-btn ui-btn-sm" onClick={onExportShiftCsv} title="Реестр вызовов смены (CSV)">
              <Download className="w-3.5 h-3.5" /> Реестр вызовов (CSV)
            </button>
          )}
          {onOpenMelHil && (
            <button
              type="button"
              className="ui-btn ui-btn-sm"
              onClick={onOpenMelHil}
              title="Открыть сводную ведомость отложенных дефектов MEL (HIL) смены в PDF (Критерий 14)"
            >
              <FileText className="w-3.5 h-3.5" /> Ведомость MEL (PDF)
            </button>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-2 sm:p-3">
          {shown.length === 0 ? (
            <div className="p-6 text-center text-[13px]" style={{ color: 'var(--text-3)' }}>
              Записей пока нет: создайте вызов или запустите сценарий.
            </div>
          ) : (
            <div className="space-y-1.5">
              {shown.map(e => {
                const open = openId === e.taskId;
                return (
                  <div key={e.taskId} className="ui-card">
                    <button
                      type="button"
                      className="w-full p-2.5 text-left flex items-center gap-2.5 cursor-pointer"
                      onClick={() => setOpenId(open ? null : e.taskId)}
                      aria-expanded={open}
                    >
                      <ChevronRight className="w-4 h-4 shrink-0 transition-transform" style={{ color: 'var(--text-3)', transform: open ? 'rotate(90deg)' : undefined }} />
                      <span className="num text-[12px] shrink-0" style={{ color: 'var(--text-3)' }}>№{e.recordNo}</span>
                      <span className="num text-[12.5px] shrink-0 hidden sm:inline" title="Условный бортовой номер">{e.registration}</span>
                      <span className="num text-[12.5px] shrink-0">ст. {e.stand}</span>
                      {e.ata && <span className="ui-tag num shrink-0" title={e.ataName ?? undefined}>ATA {e.ata}</span>}
                      <span className="text-[13px] font-medium flex-1 min-w-0 truncate">{e.defect}</span>
                      {e.laborFactor > 1 && <span className="ui-tag shrink-0" title={`Ночная оплата, средний тариф ×${e.laborFactor}`}>ночь</span>}
                      {e.priority !== 'ROUTINE' && <span className={`ui-tag shrink-0 ${PRIORITY_TAG[e.priority]}`}>{e.priority}</span>}
                      {e.arrivalMin != null && (
                        <span className="num text-[12.5px] shrink-0" style={{ color: e.withinSla ? 'var(--ok)' : 'var(--danger)' }} title="Прибытие бригады от открытия записи">
                          {e.arrivalMin} мин
                        </span>
                      )}
                      <span className={`ui-tag shrink-0 hidden sm:inline-flex ${e.closure === 'DEFERRED' ? 'ui-tag-warn' : statusTag(e)}`}>{e.closure === 'DEFERRED' ? 'Закрыта, отложено по MEL' : e.closure === 'NO_FAULT' ? 'Закрыта, не подтвердился' : TECH_LOG_STATUS_LABEL[e.status]}</span>
                    </button>
                    {open && <EntryDetails e={e} />}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default TechLogModal;
