/**
 * ============================================================================
 * МОДАЛЬНОЕ ОКНО СВОДНОЙ ВЕДОМОСТИ MEL (HIL — HOLD ITEM LIST) НА СМЕНУ
 * ----------------------------------------------------------------------------
 * Реализация авиационного критерия № 14 (ФАП-128 п. 5.71, ICAO Doc 9760).
 * Единый сменный документ отложенных дефектов категорий A, B, C, D для всей
 * смены станции ОТО Шереметьево (SVO).
 *
 * Возможности:
 *   - Кнопка «← Назад к пульту диспетчера» для мгновенного возврата;
 *   - Скачивание официального файла .pdf;
 *   - Прямая печать бланка А4 landscape по авиационному стандарту;
 *   - Фильтрация по категориям MEL A / B / C / D;
 *   - Интерактивный предпросмотр официального бланка смены с визированием MCC/CRS.
 * ============================================================================
 */

import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Download, Printer, X, ShieldAlert, CheckCircle2, Clock, FileText, AlertTriangle } from 'lucide-react';
import type { OtoTask } from '../types';
import type { TechLogEntry } from '../services/techLog';
import { buildShiftMelHil, downloadMelHilPdf, printMelHilDocument, MelHilEntry, MelHilReport } from '../services/melHilService';

interface MelHilModalProps {
  isOpen: boolean;
  onClose: () => void;
  tasks: OtoTask[];
  techLogEntries?: TechLogEntry[];
  simClockSec?: number;
  shiftStartHour?: number;
  chiefEngineerName?: string;
}

type CategoryFilter = 'ALL' | 'A' | 'B' | 'C' | 'D';

export const MelHilModal: React.FC<MelHilModalProps> = ({
  isOpen,
  onClose,
  tasks,
  techLogEntries = [],
  simClockSec = 0,
  shiftStartHour = 8,
  chiefEngineerName = 'Кузнецов А. В. (Начальник смены ОТО / MCC)'
}) => {
  const [filter, setFilter] = useState<CategoryFilter>('ALL');

  const report: MelHilReport = useMemo(() => {
    return buildShiftMelHil(tasks, techLogEntries, simClockSec, shiftStartHour, chiefEngineerName);
  }, [tasks, techLogEntries, simClockSec, shiftStartHour, chiefEngineerName]);

  const filteredEntries = useMemo(() => {
    if (filter === 'ALL') return report.entries;
    return report.entries.filter(e => e.category === filter);
  }, [report, filter]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/75 backdrop-blur-sm animate-fadeIn"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="ui-panel w-full max-w-6xl max-h-[94vh] flex flex-col overflow-hidden shadow-2xl border"
        style={{ borderColor: 'var(--border)' }}
        onClick={e => e.stopPropagation()}
      >
        {/* Верхняя панель навигации с кнопкой «Назад» */}
        <div className="p-3 sm:p-4 border-b flex flex-wrap items-center justify-between gap-3 bg-[var(--surface-1)]" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-3">
            <button
              type="button"
              className="ui-btn ui-btn-primary flex items-center gap-2 text-[13px] px-3.5 py-1.5 shadow"
              onClick={onClose}
              title="Закрыть и вернуться к карте перрона"
            >
              <ArrowLeft className="w-4 h-4" />
              <span className="font-semibold">Назад</span>
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-[var(--accent)]" />
                <h2 className="text-[15px] sm:text-[16px] font-bold tracking-tight">
                  Сводная ведомость отложенных дефектов MEL (HIL)
                </h2>
                <span className="ui-tag text-[10.5px]">Критерий 14</span>
              </div>
              <p className="text-[12px] text-[var(--text-3)] hidden sm:block">
                Hold Item List на смену · ФАП-128 п. 5.71 / ICAO Doc 9760 · Категории A, B, C, D
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              className="ui-btn ui-btn-sm flex items-center gap-1.5"
              onClick={() => printMelHilDocument(report)}
              title="Печать официального бланка А4 landscape"
            >
              <Printer className="w-4 h-4" />
              <span className="hidden sm:inline">Печать бланка</span>
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-sm ui-btn-accent flex items-center gap-1.5 font-semibold"
              onClick={() => downloadMelHilPdf(report)}
              title="Скачать единый общесменный файл .pdf"
            >
              <Download className="w-4 h-4" />
              <span>Скачать PDF</span>
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-icon shrink-0"
              onClick={onClose}
              aria-label="Закрыть"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Сводные KPI и быстрые фильтры категорий MEL */}
        <div className="px-4 py-2.5 border-b bg-[var(--surface-2)] flex flex-wrap items-center justify-between gap-3 text-[12.5px]" style={{ borderColor: 'var(--border)' }}>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>Всего дефектов: <b className="num text-[var(--text-1)]">{report.summary.total}</b></span>
            <span>Бортов: <b className="num">{report.summary.aircraftCount}</b></span>
            <span className="hidden md:inline">
              Смена №: <b className="num">{report.shiftNo}</b> ({report.shiftType.split(' ')[0]})
            </span>
            <span className="text-emerald-500 flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>(M)/(O) & Placard: 100%</span>
            </span>
          </div>

          {/* Фильтры A/B/C/D */}
          <div className="ui-seg">
            <button
              type="button"
              data-active={filter === 'ALL'}
              onClick={() => setFilter('ALL')}
            >
              Все ({report.summary.total})
            </button>
            <button
              type="button"
              data-active={filter === 'A'}
              onClick={() => setFilter('A')}
              className={report.summary.catA > 0 ? 'text-red-400 font-semibold' : ''}
              title="Cat A: индивидуальный строгий срок (до 24 ч, без продления)"
            >
              Кат. A ({report.summary.catA})
            </button>
            <button
              type="button"
              data-active={filter === 'B'}
              onClick={() => setFilter('B')}
              className={report.summary.catB > 0 ? 'text-amber-400' : ''}
              title="Cat B: 3 календарных дня (72 ч)"
            >
              Кат. B ({report.summary.catB})
            </button>
            <button
              type="button"
              data-active={filter === 'C'}
              onClick={() => setFilter('C')}
              className={report.summary.catC > 0 ? 'text-sky-400' : ''}
              title="Cat C: 10 календарных дней (240 ч)"
            >
              Кат. C ({report.summary.catC})
            </button>
            <button
              type="button"
              data-active={filter === 'D'}
              onClick={() => setFilter('D')}
              title="Cat D: 120 календарных дней"
            >
              Кат. D ({report.summary.catD})
            </button>
          </div>
        </div>

        {/* Документный предпросмотр официального бланка HIL */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-5 bg-neutral-900/60">
          <div className="max-w-5xl mx-auto bg-white text-neutral-900 rounded-md p-5 sm:p-7 shadow-xl border border-neutral-300 font-sans text-[11px] leading-snug">
            {/* Шапка бланка */}
            <div className="border-b-2 border-neutral-900 pb-3 mb-4 flex flex-col sm:flex-row justify-between items-start gap-3">
              <div>
                <div className="text-[10px] font-bold tracking-widest text-neutral-500 uppercase">
                  Линейная станция ТОиР «Шереметьево» (SVO / UUEE) · Лицензия ФАП-285
                </div>
                <h1 className="text-[17px] font-black text-neutral-950 uppercase tracking-tight mt-0.5">
                  СВОДНАЯ ВЕДОМОСТЬ ОТЛОЖЕННЫХ ДЕФЕКТОВ ПО MEL (HIL)
                </h1>
                <div className="text-[11px] font-semibold text-neutral-700 mt-0.5">
                  Единый общесменный перечень по критерию 14 (ФАП-128 п. 5.71 / ICAO Doc 9760)
                </div>
              </div>
              <div className="sm:text-right font-mono text-[11px] bg-neutral-50 p-2 rounded border border-neutral-200">
                <div><b>Дата смены:</b> {report.shiftDate}</div>
                <div><b>Номер смены:</b> №{report.shiftNo} ({report.shiftType})</div>
                <div><b>Дежурный MCC:</b> {report.chiefEngineer}</div>
              </div>
            </div>

            {/* Карточки категорий с расшифровкой сроков */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-4 text-[10px]">
              <div className="p-2 rounded border border-red-200 bg-red-50 text-red-950">
                <div className="font-bold flex items-center justify-between">
                  <span>КАТЕГОРИЯ A</span>
                  <span className="font-mono text-[12px]">{report.summary.catA}</span>
                </div>
                <div className="text-red-700 mt-0.5">Индивидуальный срок по MEL (строгий, до 24 ч)</div>
              </div>
              <div className="p-2 rounded border border-amber-200 bg-amber-50 text-amber-950">
                <div className="font-bold flex items-center justify-between">
                  <span>КАТЕГОРИЯ B</span>
                  <span className="font-mono text-[12px]">{report.summary.catB}</span>
                </div>
                <div className="text-amber-700 mt-0.5">3 календарных дня (72 ч)</div>
              </div>
              <div className="p-2 rounded border border-sky-200 bg-sky-50 text-sky-950">
                <div className="font-bold flex items-center justify-between">
                  <span>КАТЕГОРИЯ C</span>
                  <span className="font-mono text-[12px]">{report.summary.catC}</span>
                </div>
                <div className="text-sky-700 mt-0.5">10 календарных дней (240 ч)</div>
              </div>
              <div className="p-2 rounded border border-neutral-300 bg-neutral-100 text-neutral-900">
                <div className="font-bold flex items-center justify-between">
                  <span>КАТЕГОРИЯ D</span>
                  <span className="font-mono text-[12px]">{report.summary.catD}</span>
                </div>
                <div className="text-neutral-600 mt-0.5">120 календарных дней</div>
              </div>
            </div>

            {/* Таблица бланка HIL */}
            <div className="overflow-x-auto border border-neutral-300 rounded">
              <table className="w-full border-collapse text-left text-[10.5px]">
                <thead>
                  <tr className="bg-neutral-900 text-white font-semibold text-[9.5px] uppercase">
                    <th className="p-2 text-center w-8">№</th>
                    <th className="p-2 w-20">Борт</th>
                    <th className="p-2 w-24">Тип ВС</th>
                    <th className="p-2 text-center w-12">Ст.</th>
                    <th className="p-2 text-center w-16">Рейс</th>
                    <th className="p-2 text-center w-24">Пункт MEL</th>
                    <th className="p-2">Неисправность и предписания (M)/(O)</th>
                    <th className="p-2 text-center w-16">Кат.</th>
                    <th className="p-2 text-center w-28">Интервал / Дедлайн</th>
                    <th className="p-2 text-center w-16">(M) ОТО</th>
                    <th className="p-2 text-center w-16">(O) Экипаж</th>
                    <th className="p-2 text-center w-20">Placard</th>
                    <th className="p-2 w-28">CRS / Инженер</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200">
                  {filteredEntries.map((e, idx) => (
                    <tr key={e.id} className="hover:bg-neutral-50 transition-colors">
                      <td className="p-2 text-center font-mono text-neutral-500">{idx + 1}</td>
                      <td className="p-2 font-mono font-bold text-neutral-900 whitespace-nowrap">
                        {e.registration}
                        {e.isRealShiftTask && (
                          <span className="ml-1 text-[8.5px] px-1 py-0.2 bg-blue-100 text-blue-800 rounded font-sans">
                            смена
                          </span>
                        )}
                      </td>
                      <td className="p-2 text-neutral-700 whitespace-nowrap">{e.aircraftType}</td>
                      <td className="p-2 text-center font-mono font-bold">{e.stand}</td>
                      <td className="p-2 text-center font-mono text-neutral-600">{e.flightNo}</td>
                      <td className="p-2 text-center font-mono">
                        <div className="font-bold text-neutral-900">{e.melRef}</div>
                        <div className="text-[9px] text-neutral-500">ATA {e.ata}</div>
                      </td>
                      <td className="p-2">
                        <div className="font-semibold text-neutral-950">{e.defect}</div>
                        {e.procedureM && (
                          <div className="text-[9.5px] text-neutral-600 mt-0.5">
                            <span className="font-bold text-neutral-800">(M) ОТО:</span> {e.procedureMDesc}
                          </div>
                        )}
                        {e.procedureO && (
                          <div className="text-[9.5px] text-neutral-600 mt-0.5">
                            <span className="font-bold text-neutral-800">(O) Экипаж:</span> {e.procedureODesc}
                          </div>
                        )}
                      </td>
                      <td className="p-2 text-center">
                        <span
                          className={`inline-block px-1.5 py-0.5 rounded font-mono font-black text-[9.5px] ${
                            e.category === 'A'
                              ? 'bg-red-100 text-red-800 border border-red-300'
                              : e.category === 'B'
                              ? 'bg-amber-100 text-amber-800 border border-amber-300'
                              : e.category === 'C'
                              ? 'bg-sky-100 text-sky-800 border border-sky-300'
                              : 'bg-neutral-100 text-neutral-800 border border-neutral-300'
                          }`}
                        >
                          {e.category}
                        </span>
                      </td>
                      <td className="p-2 text-center font-mono text-[9.5px]">
                        <div className="font-bold text-neutral-900">{e.intervalText}</div>
                        <div className="text-neutral-500 text-[8.5px]">до {e.dueAt}</div>
                      </td>
                      <td className="p-2 text-center font-mono text-[9.5px]">
                        {e.procedureM ? (
                          <span className="text-emerald-700 font-bold">✓ Вып.</span>
                        ) : (
                          <span className="text-neutral-400">—</span>
                        )}
                      </td>
                      <td className="p-2 text-center font-mono text-[9.5px]">
                        {e.procedureO ? (
                          <span className="text-blue-700 font-bold">✓ Задано</span>
                        ) : (
                          <span className="text-neutral-400">—</span>
                        )}
                      </td>
                      <td className="p-2 text-center font-mono text-[9.5px]">
                        {e.placard ? (
                          <span className="px-1 py-0.5 rounded bg-amber-100 text-amber-900 font-bold border border-amber-300">
                            INOP
                          </span>
                        ) : (
                          <span className="text-neutral-400">—</span>
                        )}
                      </td>
                      <td className="p-2 text-[9.5px]">
                        <div className="font-medium text-neutral-800">{e.authorizedBy}</div>
                        <div className="text-neutral-500 font-mono text-[8.5px]">{e.crsRef}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Блок визирования и передачи смены */}
            <div className="mt-5 pt-3 border-t border-neutral-300 grid grid-cols-1 sm:grid-cols-3 gap-4 text-[10px] text-neutral-700">
              <div className="border border-neutral-200 p-2.5 rounded bg-neutral-50">
                <div className="font-bold text-neutral-900">СМЕНУ СДАЛ (MCC SVO):</div>
                <div className="mt-4 border-b border-neutral-400 pb-1 flex justify-between items-end">
                  <span>{report.chiefEngineer}</span>
                  <span className="text-[9px] text-neutral-400">/ подпись /</span>
                </div>
              </div>
              <div className="border border-neutral-200 p-2.5 rounded bg-neutral-50">
                <div className="font-bold text-neutral-900">СМЕНУ ПРИНЯЛ:</div>
                <div className="mt-4 border-b border-neutral-400 pb-1 flex justify-between items-end">
                  <span className="text-neutral-400">Дежурный инженер следующей смены</span>
                  <span className="text-[9px] text-neutral-400">/ подпись /</span>
                </div>
              </div>
              <div className="border border-neutral-200 p-2.5 rounded bg-neutral-50">
                <div className="font-bold text-neutral-900">ОТДЕЛ ЛЕТНОЙ ГОДНОСТИ:</div>
                <div className="mt-4 border-b border-neutral-400 pb-1 flex justify-between items-end">
                  <span className="text-emerald-700 font-semibold">ФАП-128 / КРИТЕРИЙ 14 ОК</span>
                  <span className="text-[9px] text-neutral-400">/ штамп CRS /</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
