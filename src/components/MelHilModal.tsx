/**
 * ============================================================================
 * СВОДНАЯ ВЕДОМОСТЬ ОТЛОЖЕННЫХ ДЕФЕКТОВ ПО MEL (HIL) НА СМЕНУ
 * ----------------------------------------------------------------------------
 * Авиационный стандарт: ФАП-128 п. 5.71, ICAO Doc 9760, критерий конкурса № 14.
 * Единый общесменный перечень по категориям MEL A, B, C, D станции SVO.
 *
 * Строгий минималистичный интерфейс без лишних цветов:
 *   - Кнопка «Назад» для возврата;
 *   - Монохромный бланк авиационного образца;
 *   - Фильтрация по категориям A / B / C / D;
 *   - Скачивание PDF и прямая печать.
 * ============================================================================
 */

import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Download, Printer, X, FileText } from 'lucide-react';
import type { AirfieldMode, OtoTask } from '../types';
import type { TechLogEntry } from '../services/techLog';
import { buildShiftMelHil, downloadMelHilPdf, printMelHilDocument, MelHilReport } from '../services/melHilService';

interface MelHilModalProps {
  isOpen: boolean;
  onClose: () => void;
  tasks: OtoTask[];
  techLogEntries?: TechLogEntry[];
  simClockSec?: number;
  shiftStartHour?: number;
  chiefEngineerName?: string;
  airfieldMode?: AirfieldMode;
}

type CategoryFilter = 'ALL' | 'A' | 'B' | 'C' | 'D';

export const MelHilModal: React.FC<MelHilModalProps> = ({
  isOpen,
  onClose,
  tasks,
  techLogEntries = [],
  simClockSec = 0,
  shiftStartHour = 8,
  chiefEngineerName = 'Кузнецов А. В. (Начальник смены ОТО / MCC)',
  airfieldMode = 'SVO'
}) => {
  const [filter, setFilter] = useState<CategoryFilter>('ALL');

  const report: MelHilReport = useMemo(() => {
    return buildShiftMelHil(tasks, techLogEntries, simClockSec, shiftStartHour, chiefEngineerName, airfieldMode);
  }, [tasks, techLogEntries, simClockSec, shiftStartHour, chiefEngineerName, airfieldMode]);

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
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/70 animate-fadeIn"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="ui-panel w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* Верхняя панель: кнопка «Назад», название, экспорт */}
        <div className="p-3 sm:p-4 border-b flex items-center justify-between gap-3" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              className="ui-btn ui-btn-sm flex items-center gap-1.5"
              onClick={onClose}
              title="Вернуться"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Назад</span>
            </button>
            <div className="h-4 w-px bg-[var(--border)]" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4" style={{ color: 'var(--text-3)' }} />
                <h2 className="text-[14.5px] sm:text-[15px] font-bold truncate">
                  Ведомость отложенных дефектов MEL (HIL)
                </h2>
                <span className="ui-tag text-[10px]">Критерий 14</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              className="ui-btn ui-btn-sm"
              onClick={() => printMelHilDocument(report)}
              title="Печать официального бланка А4 landscape"
            >
              <Printer className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Печать</span>
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-sm"
              onClick={() => downloadMelHilPdf(report)}
              title="Скачать общесменный файл .pdf"
            >
              <Download className="w-3.5 h-3.5" />
              <span>PDF</span>
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-icon"
              onClick={onClose}
              aria-label="Закрыть"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Простой тулбар: сводка и фильтр категорий */}
        <div className="px-4 py-2 border-b flex flex-wrap items-center justify-between gap-2.5 text-[12px]" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-3 text-[var(--text-2)]">
            <span>Записей: <b className="num text-[var(--text-1)]">{report.summary.total}</b></span>
            <span>Бортов: <b className="num text-[var(--text-1)]">{report.summary.aircraftCount}</b></span>
            <span>Смена: <b className="num text-[var(--text-1)]">№{report.shiftNo}</b></span>
          </div>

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
            >
              A ({report.summary.catA})
            </button>
            <button
              type="button"
              data-active={filter === 'B'}
              onClick={() => setFilter('B')}
            >
              B ({report.summary.catB})
            </button>
            <button
              type="button"
              data-active={filter === 'C'}
              onClick={() => setFilter('C')}
            >
              C ({report.summary.catC})
            </button>
            <button
              type="button"
              data-active={filter === 'D'}
              onClick={() => setFilter('D')}
            >
              D ({report.summary.catD})
            </button>
          </div>
        </div>

        {/* Просмотр документа */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-5 bg-neutral-900/40">
          <div className="max-w-4xl mx-auto bg-white text-neutral-900 rounded p-5 sm:p-6 border border-neutral-300 font-sans text-[11px] leading-snug">
            {/* Заголовок бланка (ГОСТ Р 7.0.97-2016 / ФАП-128 п. 5.71) */}
            <div className="border-b-2 border-neutral-900 pb-2.5 mb-3 flex flex-col sm:flex-row justify-between items-start gap-2">
              <div>
                <div className="text-[9px] font-bold tracking-wider text-neutral-600 uppercase">
                  ПАО «АЭРОФЛОТ» · ЛИНЕЙНАЯ СТАНЦИЯ ОТО «ШЕРЕМЕТЬЕВО» (SVO) · ЛИЦЕНЗИЯ ФАП-285 № 285-18-042
                </div>
                <h1 className="text-[14.5px] font-black text-neutral-950 uppercase mt-0.5 tracking-tight">
                  СВОДНАЯ ВЕДОМОСТЬ ОТЛОЖЕННЫХ ДЕФЕКТОВ ПО MEL (HOLD ITEM LIST — HIL)
                </h1>
                <div className="text-[9.5px] text-neutral-500 mt-0.5">
                  Форма по ГОСТ 2.105-2019 · Регламент допуска ВС по ФАП-128 п. 5.71 / ICAO Doc 9760
                </div>
              </div>
              <div className="sm:text-right font-mono text-[10px] text-neutral-700 bg-neutral-50 p-2 rounded border border-neutral-200">
                <div><b>Смена:</b> №{report.shiftNo} ({report.shiftType.split(' ')[0]})</div>
                <div><b>Дата:</b> {report.shiftDate}</div>
                <div><b>Дежурный MCC:</b> {report.chiefEngineer}</div>
              </div>
            </div>

            {/* Сроки по категориям (монохромная справка) */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3 text-[10px]">
              <div className="p-1.5 rounded border border-neutral-200 bg-neutral-50">
                <div className="font-bold flex justify-between">
                  <span>КАТЕГОРИЯ A</span>
                  <span className="font-mono">{report.summary.catA}</span>
                </div>
                <div className="text-neutral-500 text-[9px]">Срок по пункту (до 24 ч)</div>
              </div>
              <div className="p-1.5 rounded border border-neutral-200 bg-neutral-50">
                <div className="font-bold flex justify-between">
                  <span>КАТЕГОРИЯ B</span>
                  <span className="font-mono">{report.summary.catB}</span>
                </div>
                <div className="text-neutral-500 text-[9px]">3 суток (72 ч)</div>
              </div>
              <div className="p-1.5 rounded border border-neutral-200 bg-neutral-50">
                <div className="font-bold flex justify-between">
                  <span>КАТЕГОРИЯ C</span>
                  <span className="font-mono">{report.summary.catC}</span>
                </div>
                <div className="text-neutral-500 text-[9px]">10 суток (240 ч)</div>
              </div>
              <div className="p-1.5 rounded border border-neutral-200 bg-neutral-50">
                <div className="font-bold flex justify-between">
                  <span>КАТЕГОРИЯ D</span>
                  <span className="font-mono">{report.summary.catD}</span>
                </div>
                <div className="text-neutral-500 text-[9px]">120 суток</div>
              </div>
            </div>

            {/* Таблица (ГОСТ 2.105-2019 п. 5.2: нумерация граф, строгие заголовки) */}
            <div className="overflow-x-auto border border-neutral-300 rounded">
              <table className="w-full border-collapse text-left text-[10px]">
                <thead>
                  <tr className="bg-neutral-800 text-white font-semibold text-[9px] uppercase">
                    <th className="p-1.5 text-center w-7">№ п/п</th>
                    <th className="p-1.5 w-18">Опознават. знак ВС</th>
                    <th className="p-1.5 w-24">Тип ВС</th>
                    <th className="p-1.5 text-center w-10">МС</th>
                    <th className="p-1.5 text-center w-20">Пункт MEL</th>
                    <th className="p-1.5">Неисправность и предписания (M)/(O)</th>
                    <th className="p-1.5 text-center w-12">Кат.</th>
                    <th className="p-1.5 text-center w-24">Срок устранения</th>
                    <th className="p-1.5 text-center w-14">(M)/(O)</th>
                    <th className="p-1.5 text-center w-16">Плакат</th>
                    <th className="p-1.5 w-24">Допуск CRS</th>
                  </tr>
                  <tr className="bg-neutral-100 text-neutral-500 font-mono text-[8.5px] border-b border-neutral-300">
                    <th className="p-0.5 text-center font-normal">1</th>
                    <th className="p-0.5 text-center font-normal">2</th>
                    <th className="p-0.5 text-center font-normal">3</th>
                    <th className="p-0.5 text-center font-normal">4</th>
                    <th className="p-0.5 text-center font-normal">5</th>
                    <th className="p-0.5 font-normal">6</th>
                    <th className="p-0.5 text-center font-normal">7</th>
                    <th className="p-0.5 text-center font-normal">8</th>
                    <th className="p-0.5 text-center font-normal">9</th>
                    <th className="p-0.5 text-center font-normal">10</th>
                    <th className="p-0.5 font-normal">11</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200">
                  {filteredEntries.map((e, idx) => (
                    <tr key={e.id} className="hover:bg-neutral-50">
                      <td className="p-1.5 text-center font-mono text-neutral-400">{idx + 1}</td>
                      <td className="p-1.5 font-mono font-bold text-neutral-900 whitespace-nowrap">
                        {e.registration}
                      </td>
                      <td className="p-1.5 text-neutral-600 whitespace-nowrap">{e.aircraftType}</td>
                      <td className="p-1.5 text-center font-mono">{e.stand}</td>
                      <td className="p-1.5 text-center font-mono">
                        <div className="font-semibold text-neutral-900">{e.melRef}</div>
                      </td>
                      <td className="p-1.5">
                        <div className="font-medium text-neutral-900">{e.defect}</div>
                        {e.procedureM && (
                          <div className="text-[9px] text-neutral-500 mt-0.5">
                            (M): {e.procedureMDesc}
                          </div>
                        )}
                        {e.procedureO && (
                          <div className="text-[9px] text-neutral-500">
                            (O): {e.procedureODesc}
                          </div>
                        )}
                      </td>
                      <td className="p-1.5 text-center font-mono font-bold">
                        <span className="px-1 py-0.5 border border-neutral-300 rounded bg-neutral-100 text-neutral-800 text-[9.5px]">
                          {e.category}
                        </span>
                      </td>
                      <td className="p-1.5 text-center font-mono text-[9px] whitespace-nowrap">
                        <div>{e.intervalText}</div>
                        <div className="text-neutral-400">{e.dueAt}</div>
                      </td>
                      <td className="p-1.5 text-center font-mono text-[9px]">
                        {e.procedureM ? 'M' : '—'}{e.procedureO ? ' / O' : ''}
                      </td>
                      <td className="p-1.5 text-center font-mono text-[9px]">
                        {e.placard ? (
                          <span className="px-1 py-0.5 border border-neutral-300 rounded bg-neutral-100 text-neutral-800 font-semibold">
                            INOP
                          </span>
                        ) : '—'}
                      </td>
                      <td className="p-1.5 text-[9px] font-mono text-neutral-600">
                        <div>{e.crsRef}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Подписи и визирование (ГОСТ Р 7.0.97-2016 п. 5.22, 5.23) */}
            <div className="mt-4 pt-2.5 border-t border-neutral-300 grid grid-cols-1 sm:grid-cols-3 gap-3 text-[9.5px] text-neutral-700">
              <div className="border border-neutral-200 p-2 rounded bg-neutral-50">
                <div><b>Дежурный инженер MCC (сдал смену):</b></div>
                <div className="mt-3 border-b border-neutral-400 pb-0.5 flex justify-between">
                  <span>{report.chiefEngineer}</span>
                  <span className="text-[8.5px] text-neutral-400">/ подпись /</span>
                </div>
              </div>
              <div className="border border-neutral-200 p-2 rounded bg-neutral-50">
                <div><b>Дежурный инженер MCC (принял смену):</b></div>
                <div className="mt-3 border-b border-neutral-400 pb-0.5 flex justify-between">
                  <span className="text-neutral-500">Принимающий инженер MCC</span>
                  <span className="text-[8.5px] text-neutral-400">/ подпись /</span>
                </div>
              </div>
              <div className="border border-neutral-200 p-2 rounded bg-neutral-50">
                <div><b>Контроль летной годности (CRS):</b></div>
                <div className="mt-3 border-b border-neutral-400 pb-0.5 flex justify-between">
                  <span className="font-semibold text-neutral-900">ФАП-128 / КРИТЕРИЙ 14</span>
                  <span className="text-[8.5px] text-neutral-400">/ штамп CRS /</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
