/**
 * ============================================================================
 * ДИАГРАММА ГАНТА: ГРАФИК ЗАЯВОК СМЕНЫ (TIMELINE MODAL)
 * ----------------------------------------------------------------------------
 * Каждый вызов раскладывается на фазы по меткам времени ядра: ожидание в очереди,
 * путь бригады, ожидание на борту (подтверждение, деталь) и работы. Сделанное
 * рисуется сплошным цветом, прогноз по ETA и нормативу работ — штриховкой.
 * Красная черта на полосе — срок прибытия по нормативу (15 минут от вызова),
 * вертикальная линия — «сейчас» по часам симуляции.
 *
 * Три вида одних и тех же данных: по вызовам, по стоянкам (где пересекаются
 * вызовы, они идут на разные дорожки) и по сотрудникам (кто сколько занят).
 * Расчёт фаз — services/ganttModel, здесь только отрисовка. Описание для
 * пользователя — docs/tech/GANTT.md и подсказка «Как читать» в окне.
 * ============================================================================
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, Download, HelpCircle, Crosshair, ZoomIn, ZoomOut } from 'lucide-react';
import type { Emergency, OtoTask, Stand } from '../types';
import { formatSimClock } from '../utils/time';
import {
  buildBars, buildRows, summarize, toCsv, PHASE_LABEL,
  type GanttBar, type GanttItem, type GanttPhase, type GanttSegment, type GanttView
} from '../services/ganttModel';
import { exportGanttToOds } from '../services/odsExport';

interface TimelineModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Вызовы текущей смены */
  tasks: OtoTask[];
  /** Завершённые и снятые: берутся из истории смены */
  archivedTasks?: OtoTask[];
  simClockSec?: number;
  /** Стоянки текущего аэродрома: подписи строк */
  stands?: Stand[];
  /** ЧС смены: красные полосы на шкале — время, когда вызовы в зоне стояли на паузе */
  emergencies?: Emergency[];
}

type Filter = 'ALL' | 'OPEN' | 'BREACHED';

const VIEW_LABEL: Record<GanttView, string> = { CALLS: 'Вызовы', STANDS: 'Стоянки', CREW: 'Сотрудники' };
const FILTER_LABEL: Record<Filter, string> = { ALL: 'Все', OPEN: 'Открытые', BREACHED: 'С нарушением' };

const PHASES: GanttPhase[] = ['QUEUE', 'TRANSIT', 'WAIT', 'INSPECT', 'MCC', 'WORK'];
const PHASE_COLOR: Record<GanttPhase, string> = {
  QUEUE: 'var(--text-3)',
  TRANSIT: 'var(--st-transit)',
  WAIT: 'var(--warn)',
  INSPECT: 'var(--accent)',
  MCC: 'var(--danger)',
  WORK: 'var(--st-work)'
};
const PHASE_HINT: Record<GanttPhase, string> = {
  QUEUE: 'Вызов создан, бригада ещё не назначена: нет свободных допущенных или спецтехники.',
  TRANSIT: 'Бригада назначена и едет или идёт к борту по дорожному графу перрона.',
  WAIT: 'Бригада у борта, работы не начаты: ждут подтверждения от всех или деталь со склада.',
  INSPECT: 'Осмотр и поиск неисправности: идёт, пока деталь ещё в пути. Заканчивается находкой инженера.',
  MCC: 'Деталь нескоро, пункт MEL допускает отсрочку: ждём решения MCC. Без решения дефект устраняют.',
  WORK: 'Работы на борту. Длительность берётся из нормативов каталога неисправностей.'
};

const LABEL_W = 208;
const LANE_H = 26;
const BAR_H = 18;
const TICK_STEPS = [1, 2, 5, 10, 15, 30, 60];
const ZOOM_MIN = 4;
const ZOOM_MAX = 48;

const clock = (sec: number) => formatSimClock(sec).slice(0, 5);
const clockSec = (sec: number) => formatSimClock(sec);
const minutes = (sec: number) => `${(Math.round((sec / 60) * 10) / 10).toFixed(1)} мин`;

/** Штриховка прогноза: цвет фазы, но полосой, чтобы не путать с фактом */
const segmentStyle = (s: GanttSegment): React.CSSProperties => {
  const c = PHASE_COLOR[s.phase];
  return s.planned
    ? { background: `repeating-linear-gradient(135deg, ${c} 0 3px, transparent 3px 7px)`, border: `1px dashed ${c}`, opacity: 0.75 }
    : { background: c };
};

const Stat: React.FC<{ label: string; value: React.ReactNode; tone?: 'danger' }> = ({ label, value, tone }) => (
  <span>
    {label} <b className="num" style={tone === 'danger' ? { color: 'var(--danger)' } : undefined}>{value}</b>
  </span>
);

const HelpPanel: React.FC = () => (
  <div className="px-4 sm:px-5 py-3 border-b text-[12.5px] leading-relaxed grid gap-x-6 gap-y-2 sm:grid-cols-2" style={{ borderColor: 'var(--border)', color: 'var(--text-2)' }}>
    <div>
      <div className="ui-label mb-1">Фазы вызова</div>
      <ul className="space-y-1">
        {PHASES.map(p => (
          <li key={p} className="flex gap-2">
            <span className="mt-1 w-3 h-3 rounded-sm shrink-0" style={{ background: PHASE_COLOR[p] }} />
            <span><b style={{ color: 'var(--text)' }}>{PHASE_LABEL[p]}.</b> {PHASE_HINT[p]}</span>
          </li>
        ))}
      </ul>
    </div>
    <div>
      <div className="ui-label mb-1">Как читать</div>
      <ul className="space-y-1">
        <li><b style={{ color: 'var(--text)' }}>Сплошная полоса</b> — уже случилось. <b style={{ color: 'var(--text)' }}>Штриховка</b> — прогноз по ETA и нормативу работ, он сдвигается с каждым тиком.</li>
        <li><b style={{ color: 'var(--text)' }}>Красная черта</b> — срок прибытия по нормативу вызова (по заданию 15 минут, меняется в «Параметрах смены»). Если бригада пришла позже, строка отмечена как нарушение.</li>
        <li><b style={{ color: 'var(--text)' }}>Серый крестик</b> — вызов отменён диспетчерской: фазы обрываются на этот момент, прогноза нет, причина в подробностях.</li>
        <li><b style={{ color: 'var(--text)' }}>Синяя линия</b> — «сейчас» по часам смены. Время на шкале — часы симуляции.</li>
        <li><b style={{ color: 'var(--text)' }}>Красная штриховка во всю высоту</b> — ЧС: вызовы в зоне стояли на паузе, время паузы в норматив не входит, срок сдвинут на неё.</li>
        <li><b style={{ color: 'var(--text)' }}>Вид «Стоянки»:</b> вызовы на одной стоянке, идущие одновременно, ложатся на разные дорожки. <b style={{ color: 'var(--text)' }}>Вид «Сотрудники»:</b> очередь не считается, «Занят» — суммарное время в пути, на борту и в работах.</li>
        <li>Клик по полосе открывает подробности вызова. Колесо мыши с Shift прокручивает время, кнопки лупы меняют масштаб.</li>
      </ul>
    </div>
  </div>
);

const Detail: React.FC<{ bar: GanttBar; standLabel: string; onClose: () => void }> = ({ bar, standLabel, onClose }) => {
  const t = bar.task;
  const lateMin = bar.arrivalSec != null ? (bar.arrivalSec - bar.deadlineSec) / 60 : null;
  return (
    <div className="px-4 sm:px-5 py-3 border-t text-[12.5px]" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <b className="num">{t.id}</b>
            <span>стоянка <b className="num">{standLabel}</b></span>
            <span className="truncate">{t.defectLabel || t.categoryLabel}</span>
            {t.priority !== 'ROUTINE' && <span className={`ui-tag ${t.priority === 'AOG' ? 'ui-tag-danger' : 'ui-tag-warn'}`}>{t.priority}</span>}
            {bar.breached && <span className="ui-tag ui-tag-danger">норматив нарушен</span>}
            {bar.cancelled && <span className="ui-tag">отменён</span>}
          </div>
          <div className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2 lg:grid-cols-4">
            <div>Создан <b className="num">{clockSec(bar.createdSec)}</b></div>
            <div>Выезд <b className="num">{t.startedAtSimSec != null ? clockSec(t.startedAtSimSec) : '—'}</b></div>
            <div>
              Прибытие <b className="num">{bar.arrivalSec != null ? clockSec(bar.arrivalSec) : '—'}</b>
              {bar.arrivalPlanned && <span style={{ color: 'var(--text-3)' }}> (прогноз)</span>}
            </div>
            <div>Срок по регламенту <b className="num">{clockSec(bar.deadlineSec)}</b>
              {lateMin != null && (
                <span style={{ color: lateMin > 0 ? 'var(--danger)' : 'var(--ok)' }}>
                  {' '}({lateMin > 0 ? `позже на ${lateMin.toFixed(1)} мин` : `запас ${(-lateMin).toFixed(1)} мин`})
                </span>
              )}
            </div>
          </div>
          {bar.cancelled && (
            <div className="mt-2" style={{ color: 'var(--text-2)' }}>
              Отменён диспетчерской в <b className="num">{clockSec(bar.cancelled.atSec)}</b>{bar.cancelled.reason ? `: ${bar.cancelled.reason}` : ''}. Дальше прогноза нет.
            </div>
          )}
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            {bar.segments.map((s, i) => (
              <span key={i} className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm" style={segmentStyle(s)} />
                {PHASE_LABEL[s.phase]} <b className="num">{minutes(s.end - s.start)}</b>{s.planned && <span style={{ color: 'var(--text-3)' }}>план</span>}
              </span>
            ))}
          </div>
          {t.crew.length > 0 && (
            <div className="mt-2" style={{ color: 'var(--text-2)' }}>
              Бригада: {t.crew.map(m => `${m.workerName} (${m.categoryCode})`).join(', ')}
            </div>
          )}
        </div>
        <button type="button" className="ui-btn ui-btn-icon shrink-0" onClick={onClose} aria-label="Скрыть подробности"><X className="w-4 h-4" /></button>
      </div>
    </div>
  );
};

export const TimelineModal: React.FC<TimelineModalProps> = ({ isOpen, onClose, tasks, archivedTasks = [], simClockSec = 0, stands, emergencies = [] }) => {
  const [view, setView] = useState<GanttView>('CALLS');
  const [filter, setFilter] = useState<Filter>('ALL');
  const [pxPerMin, setPxPerMin] = useState(16);
  const [showHelp, setShowHelp] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const standLabels = useMemo(() => new Map((stands ?? []).map(s => [s.id, s.label || s.id])), [stands]);
  const labelOf = (standId: string) => standLabels.get(standId) ?? standId.replace(/^(CUST-)?(ST|STAND)[-_]?/i, '');

  // Вызов может быть и в активных, и в истории: в истории он свежее
  const allBars = useMemo(() => {
    const byId = new Map<string, OtoTask>();
    for (const t of tasks) byId.set(t.id, t);
    for (const t of archivedTasks) if (!byId.has(t.id)) byId.set(t.id, t);
    return buildBars([...byId.values()], simClockSec);
  }, [tasks, archivedTasks, simClockSec]);

  const bars = useMemo(() => allBars.filter(b =>
    filter === 'ALL' ? true : filter === 'BREACHED' ? b.breached : b.task.status !== 'COMPLETED' && !b.cancelled), [allBars, filter]);

  const rows = useMemo(() => buildRows(bars, view, labelOf), [bars, view, standLabels]); // eslint-disable-line react-hooks/exhaustive-deps
  const summary = useMemo(() => summarize(allBars), [allBars]);

  // Шкала времени: от первого события до «сейчас» + запас, границы по 5 минут
  const { t0, t1 } = useMemo(() => {
    const first = bars.length ? Math.min(...bars.map(b => b.startSec)) : simClockSec;
    const last = bars.length ? Math.max(...bars.map(b => Math.max(b.endSec, b.deadlineSec))) : simClockSec;
    const from = Math.floor(first / 300) * 300;
    const to = Math.ceil(Math.max(last, simClockSec + 300, from + 1800) / 300) * 300;
    return { t0: from, t1: to };
  }, [bars, simClockSec]);

  const x = (sec: number) => ((sec - t0) / 60) * pxPerMin;
  const chartW = Math.max(1, x(t1));
  const tickStepMin = TICK_STEPS.find(m => m * pxPerMin >= 56) ?? 60;
  const ticks = useMemo(() => {
    const out: number[] = [];
    const step = tickStepMin * 60;
    for (let s = Math.ceil(t0 / step) * step; s <= t1; s += step) out.push(s);
    return out;
  }, [t0, t1, tickStepMin]);

  const scrollToNow = (smooth = true) => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ left: Math.max(0, x(simClockSec) - (el.clientWidth - LABEL_W) * 0.6), behavior: smooth ? 'smooth' : 'auto' });
  };
  useEffect(() => { if (isOpen) scrollToNow(false); }, [isOpen, view]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectedBar = selectedId ? allBars.find(b => b.task.id === selectedId) ?? null : null;

  const exportCsv = () => {
    const blob = new Blob([toCsv(allBars, labelOf, clockSec)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'lineops-gantt.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const renderItem = (item: GanttItem, rowView: GanttView) => {
    const top = 6 + item.lane * LANE_H;
    const picked = selectedId === item.bar.task.id;
    return (
      <React.Fragment key={`${item.bar.task.id}-${item.lane}`}>
        {item.segments.map((s, i) => (
          <button
            key={i}
            type="button"
            onClick={() => setSelectedId(picked ? null : item.bar.task.id)}
            title={`${item.bar.task.id}: ${PHASE_LABEL[s.phase]}${s.planned ? ' (прогноз)' : ''}\n${clockSec(s.start)} – ${clockSec(s.end)} · ${minutes(s.end - s.start)}`}
            className="absolute rounded-[4px] cursor-pointer"
            style={{
              left: x(s.start), width: Math.max(2, x(s.end) - x(s.start)), top, height: BAR_H,
              outline: picked ? '2px solid var(--text)' : undefined, outlineOffset: 1,
              ...segmentStyle(s)
            }}
          />
        ))}
        {item.bar.cancelled && rowView !== 'CREW' && (
          <span
            className="absolute pointer-events-none flex items-center justify-center rounded-full"
            title={`Вызов отменён в ${clockSec(item.bar.cancelled.atSec)}${item.bar.cancelled.reason ? `: ${item.bar.cancelled.reason}` : ''}`}
            style={{ left: x(item.bar.cancelled.atSec) - 8, top: top + 1, width: 16, height: 16, background: 'var(--text-2)', color: 'var(--surface)' }}
          >
            <X className="w-3 h-3" />
          </span>
        )}
        {rowView !== 'CREW' && (
          <span
            className="absolute pointer-events-none"
            title={`Срок прибытия по регламенту: ${clockSec(item.bar.deadlineSec)}`}
            style={{ left: x(item.bar.deadlineSec) - 1, width: 2, top: top - 3, height: BAR_H + 6, background: 'var(--danger)', borderRadius: 1 }}
          />
        )}
      </React.Fragment>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 animate-fadeIn" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="ui-panel w-full max-w-7xl max-h-[94vh] flex flex-col" onClick={ev => ev.stopPropagation()}>
        <div className="p-4 sm:p-5 flex items-start justify-between gap-3 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="min-w-0">
            <h3 className="text-[16px] font-bold">График заявок</h3>
            <p className="text-[13px] mt-0.5" style={{ color: 'var(--text-3)' }}>
              Диаграмма Ганта по часам смены: сколько каждый вызов ждал, как долго бригада была в пути и сколько работала на борту.
              Сейчас <b className="num">{clockSec(simClockSec)}</b>.
            </p>
          </div>
          <button type="button" className="ui-btn ui-btn-icon shrink-0" onClick={onClose} aria-label="Закрыть"><X className="w-4 h-4" /></button>
        </div>

        <div className="px-4 sm:px-5 py-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-b text-[13px]" style={{ borderColor: 'var(--border)' }}>
          <Stat label="Вызовов" value={summary.total} />
          <Stat label="В очереди" value={summary.queued} />
          <Stat label="В работе" value={summary.active} />
          <Stat label="Завершено" value={summary.completed} />
          {summary.cancelled > 0 && <Stat label="Отменено" value={summary.cancelled} />}
          <Stat label="Норматив нарушен" value={summary.breached} tone={summary.breached > 0 ? 'danger' : undefined} />
          <span title="От создания вызова до прибытия всей бригады, по фактическим прибытиям">
            Прибытие в среднем <b className="num">{summary.avgArrivalMin != null ? `${summary.avgArrivalMin.toFixed(1)} мин` : '—'}</b>
            {summary.maxArrivalMin != null && <span style={{ color: 'var(--text-3)' }}> · максимум {summary.maxArrivalMin.toFixed(1)}</span>}
          </span>
          <span title="Среднее время, которое вызов провёл без бригады">
            Ожидание в очереди <b className="num">{summary.avgQueueMin != null ? `${summary.avgQueueMin.toFixed(1)} мин` : '—'}</b>
          </span>
        </div>

        <div className="px-4 sm:px-5 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2 border-b" style={{ borderColor: 'var(--border)' }}>
          <div className="ui-seg" role="tablist" aria-label="Вид диаграммы">
            {(Object.keys(VIEW_LABEL) as GanttView[]).map(v => (
              <button key={v} type="button" data-active={view === v} onClick={() => setView(v)}>{VIEW_LABEL[v]}</button>
            ))}
          </div>
          <div className="ui-seg" aria-label="Фильтр">
            {(Object.keys(FILTER_LABEL) as Filter[]).map(f => (
              <button key={f} type="button" data-active={filter === f} onClick={() => setFilter(f)}>{FILTER_LABEL[f]}</button>
            ))}
          </div>
          <div className="hidden md:flex items-center gap-3 text-[12px]" style={{ color: 'var(--text-2)' }}>
            {PHASES.map(p => (
              <span key={p} className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-sm" style={{ background: PHASE_COLOR[p] }} />{PHASE_LABEL[p]}
              </span>
            ))}
            <span className="inline-flex items-center gap-1.5"><span className="w-3 h-3 rounded-sm" style={segmentStyle({ phase: 'WORK', start: 0, end: 1, planned: true })} />Прогноз</span>
            <span className="inline-flex items-center gap-1.5"><span className="w-0.5 h-3" style={{ background: 'var(--danger)' }} />Срок</span>
          </div>
          <div className="flex-1" />
          <button type="button" className="ui-btn ui-btn-sm" onClick={() => scrollToNow()} title="Прокрутить к текущему моменту"><Crosshair className="w-3.5 h-3.5" /> Сейчас</button>
          <button type="button" className="ui-btn ui-btn-sm ui-btn-icon" onClick={() => setPxPerMin(z => Math.max(ZOOM_MIN, Math.round(z / 1.4)))} disabled={pxPerMin <= ZOOM_MIN} aria-label="Уменьшить масштаб"><ZoomOut className="w-3.5 h-3.5" /></button>
          <button type="button" className="ui-btn ui-btn-sm ui-btn-icon" onClick={() => setPxPerMin(z => Math.min(ZOOM_MAX, Math.round(z * 1.4)))} disabled={pxPerMin >= ZOOM_MAX} aria-label="Увеличить масштаб"><ZoomIn className="w-3.5 h-3.5" /></button>
          <button type="button" className="ui-btn ui-btn-sm" onClick={exportCsv} disabled={allBars.length === 0} title="Выгрузить расписание в CSV для Excel"><Download className="w-3.5 h-3.5" /> CSV</button>
          <button type="button" className="ui-btn ui-btn-sm" onClick={() => exportGanttToOds(allBars, labelOf, clockSec)} disabled={allBars.length === 0} title="Выгрузить расписание в ODS (LibreOffice / МойОфис / ГОСТ Р ИСО/МЭК 26300)"><Download className="w-3.5 h-3.5" /> ODS (LibreOffice)</button>
          <button type="button" className="ui-btn ui-btn-sm" onClick={() => setShowHelp(v => !v)} aria-expanded={showHelp}><HelpCircle className="w-3.5 h-3.5" /> Как читать</button>
        </div>

        {showHelp && <HelpPanel />}

        {rows.length === 0 ? (
          <div className="p-8 text-center text-[13px]" style={{ color: 'var(--text-3)' }}>
            {allBars.length === 0 ? 'Вызовов пока нет: создайте вызов или запустите сценарий.' : 'Под выбранный фильтр вызовов нет.'}
          </div>
        ) : (
          <div ref={scrollRef} className="flex-1 min-h-[200px] overflow-auto relative" onWheel={e => { if (e.shiftKey && scrollRef.current) { scrollRef.current.scrollLeft += e.deltaY; e.preventDefault(); } }}>
            <div className="relative" style={{ width: LABEL_W + chartW }}>
              {/* Шкала времени */}
              <div className="flex sticky top-0 z-20 border-b" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
                <div className="sticky left-0 z-30 shrink-0 px-3 flex items-center ui-label" style={{ width: LABEL_W, background: 'var(--surface)', borderRight: '1px solid var(--border)' }}>
                  {VIEW_LABEL[view]} ({rows.length})
                </div>
                <div className="relative h-8" style={{ width: chartW }}>
                  {ticks.map(s => (
                    <span key={s} className="absolute top-0 bottom-0 num text-[11px] pl-1.5 flex items-center" style={{ left: x(s), borderLeft: '1px solid var(--border-strong)', color: 'var(--text-3)' }}>
                      {clock(s)}
                    </span>
                  ))}
                </div>
              </div>

              {/* Сетка и линия «сейчас» поверх строк */}
              <div className="absolute pointer-events-none" style={{ left: LABEL_W, top: 32, bottom: 0, width: chartW }}>
                {ticks.map(s => <span key={s} className="absolute top-0 bottom-0" style={{ left: x(s), borderLeft: '1px solid var(--border)' }} />)}
                {emergencies.filter(e => (e.clearedSimSec ?? simClockSec) >= t0).map(e => {
                  const from = Math.max(t0, e.declaredSimSec);
                  const to = e.clearedSimSec ?? simClockSec;
                  return (
                    <span
                      key={e.id}
                      className="absolute top-0 bottom-0"
                      style={{ left: x(from), width: Math.max(2, x(to) - x(from)), background: 'repeating-linear-gradient(135deg, rgba(239,68,68,.16) 0 6px, rgba(239,68,68,.06) 6px 12px)', borderLeft: '2px solid var(--danger)' }}
                      title={`ЧС: ${e.label} · ${clockSec(e.declaredSimSec)}–${e.clearedSimSec != null ? clockSec(e.clearedSimSec) : 'идёт'}. Вызовы в зоне на паузе, норматив не шёл`}
                    />
                  );
                })}
                <span className="absolute top-0 bottom-0 z-10" style={{ left: x(simClockSec) - 1, width: 2, background: 'var(--accent)' }} title={`Сейчас ${clockSec(simClockSec)}`} />
              </div>

              {rows.map(row => {
                const breached = row.items.some(i => i.bar.breached);
                return (
                  <div key={row.key} className="flex border-b" style={{ borderColor: 'var(--border)' }}>
                    <div className="sticky left-0 z-10 shrink-0 px-3 py-1.5 min-w-0" style={{ width: LABEL_W, background: 'var(--surface)', borderRight: '1px solid var(--border)' }}>
                      <div className="flex items-center gap-1.5 text-[12.5px] font-semibold truncate">
                        <span className="truncate">{row.label}</span>
                        {breached && view !== 'CREW' && <span className="ui-tag ui-tag-danger shrink-0">срок</span>}
                      </div>
                      <div className="text-[11.5px] truncate" style={{ color: 'var(--text-3)' }}>
                        {row.sub}{view !== 'CALLS' && <span className="num"> · занят {minutes(row.busySec)}</span>}
                      </div>
                    </div>
                    <div className="relative" style={{ width: chartW, height: row.lanes * LANE_H + 12 }}>
                      {row.items.map(item => renderItem(item, view))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {selectedBar && <Detail bar={selectedBar} standLabel={labelOf(selectedBar.task.standId)} onClose={() => setSelectedId(null)} />}
      </div>
    </div>
  );
};

export default TimelineModal;
