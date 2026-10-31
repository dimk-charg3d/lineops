/**
 * Вкладка «Алгоритмы»: какие алгоритмы назначения есть, как каждый работает,
 * какой рабочий в смене — и лаборатория: прогон выбранных на одних и тех же
 * сменах настоящим ядром с разницей против LineOps и 95% интервалом.
 * Ниже — быстрый замер на текущей очереди (снимок, без хода времени).
 */
import React, { useRef, useState } from 'react';
import { ChevronDown, Play, Square, Check } from 'lucide-react';
import { ASSIGN_ALGORITHMS, assignAlgorithmInfo } from '../../core/assignment';
import { LOADS } from '../../services/tuningStudy';
import { LAB_METRICS, LAB_VARIANTS, BASE_VARIANT, LabReport, LabProgress, LabRow, LabMetric, runLab } from '../../services/algorithmLab';
import type { AnalyticsModel } from './model';

const SHIFT_OPTIONS = [3, 5, 10];
const fmt = (v: number, digits = 1) => (Number.isFinite(v) ? v.toFixed(digits).replace('.', ',') : '—');

/** Разница с LineOps: знак, единицы, интервал; значимая — если интервал не накрывает ноль */
function DiffCell({ row, metric }: { row: LabRow; metric: (typeof LAB_METRICS)[number] }) {
  if (row.variant.id === BASE_VARIANT) return <span style={{ color: 'var(--text-3)' }}>база сравнения</span>;
  const d = row.diff[metric.key];
  if (!Number.isFinite(d.mean)) return <span style={{ color: 'var(--text-3)' }}>—</span>;
  const unit = metric.unit === '%' ? ' п.п.' : metric.unit ? ` ${metric.unit}` : '';
  const significant = Number.isFinite(d.ci) && Math.abs(d.mean) > d.ci;
  const good = metric.better === 'higher' ? d.mean > 0 : d.mean < 0;
  const color = !significant ? 'var(--text-3)' : good ? 'var(--ok)' : 'var(--danger)';
  return (
    <span className="num" style={{ color }} title={significant ? 'Разница не случайна: 95% интервал не накрывает ноль' : 'В пределах разброса между сменами: по этим сменам не отличить'}>
      {d.mean > 0 ? '+' : d.mean < 0 ? '−' : ''}{fmt(Math.abs(d.mean), metric.key === 'loadCv' ? 2 : 1)}{unit}
      {Number.isFinite(d.ci) && <span style={{ color: 'var(--text-3)' }}> ±{fmt(d.ci, metric.key === 'loadCv' ? 2 : 1)}</span>}
    </span>
  );
}

function MetricBlock({ report, metric }: { report: LabReport; metric: (typeof LAB_METRICS)[number] }) {
  const values = report.rows.map(r => r.mean[metric.key as LabMetric]);
  const finite = values.filter(Number.isFinite);
  const max = Math.max(...finite, metric.unit === '%' ? 100 : 0) || 1;
  const best = metric.better === 'higher' ? Math.max(...finite) : Math.min(...finite);
  const digits = metric.key === 'loadCv' ? 2 : 1;
  return (
    <div className="py-3 border-t" style={{ borderColor: 'var(--border)' }}>
      <div className="flex items-baseline justify-between gap-3 mb-2">
        <div className="text-[13.5px] font-semibold">{metric.label}{metric.unit && <span style={{ color: 'var(--text-3)' }}>, {metric.unit}</span>}</div>
        <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>{metric.better === 'higher' ? 'больше — лучше' : 'меньше — лучше'}</div>
      </div>
      <div className="space-y-1.5">
        {report.rows.map((row, i) => {
          const v = values[i];
          const isBase = row.variant.id === BASE_VARIANT;
          return (
            <div key={row.variant.id} className="grid items-center gap-3 text-[12.5px]" style={{ gridTemplateColumns: '190px 1fr 64px 150px' }}>
              <span className="truncate" style={{ color: isBase ? 'var(--text)' : 'var(--text-2)', fontWeight: isBase ? 600 : 400 }}>{row.variant.title}</span>
              <div className="h-2 rounded-full" style={{ background: 'var(--surface-2)' }}>
                <div className="h-2 rounded-full" style={{ width: `${Number.isFinite(v) ? Math.max(2, (v / max) * 100) : 0}%`, background: isBase ? 'var(--accent)' : 'var(--text-3)', opacity: isBase ? 1 : 0.55 }} />
              </div>
              <span className="num text-right" style={{ fontWeight: v === best ? 700 : 400 }}>{fmt(v, digits)}</span>
              <span className="text-right text-[11.5px]"><DiffCell row={row} metric={metric} /></span>
            </div>
          );
        })}
      </div>
      <div className="text-[11.5px] mt-2" style={{ color: 'var(--text-3)' }}>{metric.hint}</div>
    </div>
  );
}

export function AlgorithmsTab({ m }: { m: AnalyticsModel }) {
  const { currentAlgorithm, onSetAlgorithm, onRunBenchmark, algorithmRows } = m;
  const [selected, setSelected] = useState<string[]>(['LINEOPS', 'HUNGARIAN', 'GREEDY', 'FIFO']);
  const [open, setOpen] = useState<string | null>(null);
  const [loadId, setLoadId] = useState(LOADS[0].id);
  const [shifts, setShifts] = useState(5);
  const [progress, setProgress] = useState<LabProgress | null>(null);
  const [report, setReport] = useState<LabReport | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  const [snapOpen, setSnapOpen] = useState(false);
  const cancelled = useRef(false);
  const running = progress !== null && progress.current !== 'готово';

  const toggle = (id: string) => setSelected(s => (s.includes(id) ? s.filter(x => x !== id) : [...s, id]));

  const start = async () => {
    cancelled.current = false;
    setStartedAt(performance.now());
    setProgress({ done: 0, total: 1, current: 'подготовка' });
    const r = await runLab({ variantIds: selected, loadId, shifts, onProgress: setProgress, isCancelled: () => cancelled.current });
    if (r) setReport(r);
    setProgress(null);
  };

  const eta = (() => {
    if (!progress || progress.done === 0) return null;
    const per = (performance.now() - startedAt) / progress.done;
    return Math.max(0, Math.round((per * (progress.total - progress.done)) / 1000));
  })();
  const variantsCount = new Set([BASE_VARIANT, ...selected]).size;
  const work = assignAlgorithmInfo(currentAlgorithm);

  return (
    <div className="space-y-5 text-[13px]">
      {/* --- Рабочий алгоритм ------------------------------------------------------- */}
      <section className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-[16px] font-bold">Алгоритмы назначения</h3>
          <p className="mt-1 max-w-2xl" style={{ color: 'var(--text-3)' }}>
            Все пять работают в настоящем ядре смены, и любой можно сделать рабочим. Общие правила у всех одинаковые:
            допуск на тип ВС, сначала те, кто успевает в норматив, квалификация, полный состав бригады, спецтехника.
            Различается только то, кого и в каком порядке выбрать.
          </p>
        </div>
        <div className="shrink-0 text-right">
          <div className="ui-label">Рабочий в смене</div>
          <div className="font-semibold mt-0.5">{work.title}</div>
        </div>
      </section>

      {/* --- Список алгоритмов ------------------------------------------------------ */}
      <section>
        {LAB_VARIANTS.map(v => {
          const info = ASSIGN_ALGORITHMS.find(a => a.id === v.algorithm)!;
          const isLive = v.full || v.id !== 'HUNGARIAN';
          const isWork = isLive && currentAlgorithm === v.algorithm && (v.full || v.algorithm !== 'GLOBAL');
          const expanded = open === v.id;
          return (
            <div key={v.id} className="border-t py-2.5" style={{ borderColor: 'var(--border)' }}>
              <div className="flex items-center gap-3">
                <input
                  type="checkbox"
                  checked={v.id === BASE_VARIANT || selected.includes(v.id)}
                  disabled={v.id === BASE_VARIANT || running}
                  onChange={() => toggle(v.id)}
                  aria-label={`Сравнивать: ${v.title}`}
                  title={v.id === BASE_VARIANT ? 'С LineOps сравниваются остальные' : 'Включить в сравнение'}
                />
                <button type="button" className="flex-1 min-w-0 text-left cursor-pointer" onClick={() => setOpen(expanded ? null : v.id)} aria-expanded={expanded}>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold">{v.title}</span>
                    <span className="ui-tag">{v.id === 'HUNGARIAN' ? 'для сравнения' : info.kind}</span>
                    {isWork && <span className="ui-tag ui-tag-accent">рабочий</span>}
                  </div>
                  <div className="text-[12.5px] mt-0.5 truncate" style={{ color: 'var(--text-3)' }}>{v.note}</div>
                </button>
                <ChevronDown className={`w-4 h-4 shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`} style={{ color: 'var(--text-3)' }} />
              </div>
              {expanded && (
                <div className="mt-3 ml-7 grid gap-4" style={{ gridTemplateColumns: 'minmax(0, 3fr) minmax(0, 2fr)' }}>
                  <ol className="space-y-1.5 list-decimal pl-4" style={{ color: 'var(--text-2)' }}>
                    {info.steps.map((s, i) => <li key={i}>{s}</li>)}
                    {v.id === 'HUNGARIAN' && <li>Надстройки LineOps выключены: переброски в пути, каскада, резерва за заканчивающим, перестановки и ротации нет.</li>}
                  </ol>
                  <div className="space-y-2 text-[12.5px]">
                    <div><span className="font-semibold">Сильная сторона. </span><span style={{ color: 'var(--text-2)' }}>{info.strengths}</span></div>
                    <div><span className="font-semibold">Слабая сторона. </span><span style={{ color: 'var(--text-2)' }}>{info.weaknesses}</span></div>
                    {isLive && (
                      isWork
                        ? <div className="flex items-center gap-1.5" style={{ color: 'var(--ok)' }}><Check className="w-4 h-4" /> Работает в смене</div>
                        : <button type="button" className="ui-btn" style={{ height: 32 }} onClick={() => onSetAlgorithm(v.algorithm)}>Сделать рабочим в смене</button>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </section>

      {/* --- Прогон ---------------------------------------------------------------------- */}
      <section className="border-t pt-4" style={{ borderColor: 'var(--border)' }}>
        <h3 className="text-[15px] font-bold">Сравнить на сменах</h3>
        <p className="mt-1 max-w-3xl" style={{ color: 'var(--text-3)' }}>
          Каждый отмеченный алгоритм проигрывает одни и те же смены по 4 часа: тот же поток вызовов, те же стоянки и неисправности.
          Разница с LineOps считается по каждой смене отдельно, поэтому случайность потока на неё не влияет.
        </p>
        <div className="flex flex-wrap items-center gap-4 mt-3">
          <div>
            <div className="ui-label mb-1">Нагрузка</div>
            <div className="ui-seg">
              {LOADS.map(l => (
                <button key={l.id} type="button" data-active={loadId === l.id} disabled={running} onClick={() => setLoadId(l.id)} title={l.label}>
                  {l.id === 'normal' ? 'Обычная смена' : 'Пик, людей мало'}
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="ui-label mb-1">Смен на алгоритм</div>
            <div className="ui-seg">
              {SHIFT_OPTIONS.map(n => <button key={n} type="button" data-active={shifts === n} disabled={running} onClick={() => setShifts(n)}>{n}</button>)}
            </div>
          </div>
          <div className="flex-1" />
          {running
            ? <button type="button" className="ui-btn" style={{ height: 36 }} onClick={() => { cancelled.current = true; }}><Square className="w-3.5 h-3.5" /> Остановить</button>
            : <button type="button" className="ui-btn ui-btn-primary" style={{ height: 36 }} onClick={start}><Play className="w-3.5 h-3.5" /> Сравнить {variantsCount} × {shifts} смен</button>}
        </div>
        <div className="text-[12px] mt-2" style={{ color: 'var(--text-3)' }}>
          {LOADS.find(l => l.id === loadId)!.label}. Около секунды на смену: всего ~{variantsCount * shifts} с.
        </div>
        {running && progress && (
          <div className="mt-3">
            <div className="h-1.5 rounded-full" style={{ background: 'var(--surface-2)' }}>
              <div className="h-1.5 rounded-full transition-all" style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%`, background: 'var(--accent)' }} />
            </div>
            <div className="flex justify-between text-[12px] mt-1.5" style={{ color: 'var(--text-3)' }}>
              <span>{progress.current}</span>
              <span className="num">{progress.done} / {progress.total}{eta != null ? ` · ещё ~${eta} с` : ''}</span>
            </div>
          </div>
        )}
      </section>

      {/* --- Результаты ---------------------------------------------------------------- */}
      {report && (
        <section>
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="text-[15px] font-bold">Результат</h3>
            <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>
              {report.load.id === 'normal' ? 'обычная смена' : 'пик, людей мало'} · {report.seeds.length} смен · ~{Math.round(report.rows[0].mean.calls)} вызовов на смену · {fmt(report.seconds)} с
            </span>
          </div>
          <div className="text-[12px] mt-1 mb-1" style={{ color: 'var(--text-3)' }}>
            Справа — разница с LineOps и 95% интервал. Зелёная — лучше, красная — хуже, серая — по этим сменам не отличить. Больше смен — уже интервал.
          </div>
          {LAB_METRICS.map(metric => <MetricBlock key={metric.key} report={report} metric={metric} />)}
        </section>
      )}

      {/* --- Быстрый замер ------------------------------------------------------------- */}
      <section className="border-t pt-3" style={{ borderColor: 'var(--border)' }}>
        <button type="button" className="w-full flex items-center justify-between cursor-pointer" onClick={() => setSnapOpen(o => !o)} aria-expanded={snapOpen}>
          <span className="font-semibold">Быстрый замер на текущей очереди</span>
          <ChevronDown className={`w-4 h-4 transition-transform ${snapOpen ? 'rotate-180' : ''}`} style={{ color: 'var(--text-3)' }} />
        </button>
        {snapOpen && (
          <div className="mt-2">
            <div className="flex items-center justify-between gap-3">
              <p style={{ color: 'var(--text-3)' }}>
                Снимок без хода времени: шесть стратегий раздают текущую очередь (если она пуста — шесть типовых вызовов) тем, кто свободен сейчас.
                «Ручное по радио» — ближайший плюс 2 минуты на переговоры (допущение).
              </p>
              <button type="button" className="ui-btn shrink-0" style={{ height: 32 }} onClick={onRunBenchmark}><Play className="w-3.5 h-3.5" /> Пересчитать</button>
            </div>
            <table className="w-full text-[12.5px] mt-2">
              <thead style={{ color: 'var(--text-3)' }}>
                <tr className="text-left">
                  <th className="py-1.5 font-medium">Стратегия</th>
                  <th className="py-1.5 font-medium text-right">Среднее</th>
                  <th className="py-1.5 font-medium text-right">В норматив</th>
                  <th className="py-1.5 font-medium text-right">Путь</th>
                  <th className="py-1.5 font-medium text-right">Расчёт</th>
                  <th className="py-1.5 font-medium text-right">Назначено</th>
                </tr>
              </thead>
              <tbody>
                {algorithmRows.map(r => (
                  <tr key={r.id} className="border-t" style={{ borderColor: 'var(--border)' }}>
                    <td className="py-1.5">{r.title}</td>
                    <td className="py-1.5 text-right num">{r.eta == null ? '—' : `${fmt(r.eta, 2)} мин`}</td>
                    <td className="py-1.5 text-right num">{r.sla == null ? '—' : `${fmt(r.sla)}%`}</td>
                    <td className="py-1.5 text-right num">{r.distanceMeters ? `${Math.round(r.distanceMeters)} м` : '—'}</td>
                    <td className="py-1.5 text-right num">{r.calculationMs != null ? `${fmt(r.calculationMs)} мс` : '—'}</td>
                    <td className="py-1.5 text-right num">{r.note.split(' ')[0]} из {r.sample}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
