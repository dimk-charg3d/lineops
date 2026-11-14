/**
 * Мониторинг смены. Читается сверху вниз: общий вердикт и главные цифры,
 * затем то, что требует вмешательства (одной лентой, по важности), затем
 * конвейер вызовов и ресурсы. Всё считается из состояния смены.
 */
import React from 'react';
import { AlertTriangle, ArrowUpRight, CheckCircle2, ClipboardCheck, Clock, MapPin, Package, PhoneOff, Car, Users, Workflow, Activity, ShieldCheck, Siren } from 'lucide-react';
import { MccDecisionCard } from '../components/MccDecisionCard';
import { rollSummary, zoneLabel } from '../services/emergency';
import { closureLeft } from '../services/closureTarget';
import type { EngineCommand } from '../engine/ShiftEngine';
import type { EngineState } from '../engine/ShiftEngine';
import type { OtoTask } from '../types';
import type { SlaRisk } from '../services/slaRisk';
import type { ShiftAnomaly } from '../services/shiftAnomalies';
import { VEHICLE_KIND_LABELS } from '../constants';
import { getVehiclePool, gseSummary } from '../services/vehiclePool';
import { buildVehicleRoster } from '../services/vehicleRoster';
import { courierStatusText } from '../services/partsLogistics';
import type { MapFocus } from './focus';
import { Panel, Pips, Stat } from './ui';
import { EtaBars, SlaChart } from './MonitorCharts';
import { etaStats, hourlySlices, slaSummary } from './monitorMetrics';

const shortStand = (label: string) => label.replace(/^Стоянка\s*/i, '');
const fmtMin = (min: number) => `${Math.max(0, Math.round(min * 10) / 10).toString().replace('.', ',')} мин`;
const toneColor = (tone: 'danger' | 'warn') => (tone === 'danger' ? 'var(--danger)' : 'var(--warn)');

type Level = 'ok' | 'warn' | 'danger';

/** Одна строка ленты «Требует вмешательства». */
interface Attention {
  key: string;
  tone: 'danger' | 'warn';
  kind: string;
  taskId?: string;
  stand?: string;
  title: string;
  detail?: string;
  side?: string;
  onClick?: () => void;
}

const AttentionRow: React.FC<{ item: Attention }> = ({ item }) => (
  <button type="button" className="w-full text-left flex items-stretch gap-3 rounded-lg pl-1 pr-2.5 py-1.5 hover:bg-[var(--surface-2)]" onClick={item.onClick} disabled={!item.onClick}>
    <span className="w-[3px] rounded-full shrink-0" style={{ background: toneColor(item.tone) }} />
    <div className="min-w-0 flex-1">
      <div className="flex items-baseline gap-2">
        <span className={`ui-tag ${item.tone === 'danger' ? 'ui-tag-danger' : 'ui-tag-warn'}`}>{item.kind}</span>
        {item.taskId && <span className="num text-[15px] font-semibold">{item.taskId}</span>}
        {item.stand && <span className="ui-tag num">{shortStand(item.stand)}</span>}
        {item.side && <span className="ml-auto num text-[14px] shrink-0" style={{ color: toneColor(item.tone) }}>{item.side}</span>}
      </div>
      <div className="text-[14.5px] mt-0.5 truncate" style={{ color: 'var(--text-2)' }}>{item.title}</div>
      {item.detail && <div className="text-[13.5px] truncate" style={{ color: 'var(--text-3)' }}>{item.detail}</div>}
    </div>
    {item.onClick && <ArrowUpRight className="w-3.5 h-3.5 shrink-0 self-center" style={{ color: 'var(--text-3)' }} />}
  </button>
);

/** Карточка вызова в конвейере: что за вызов и на каком он шаге. */
const CallRow: React.FC<{ task: OtoTask; onClick: () => void }> = ({ task, onClick }) => {
  const meta =
    task.status === 'QUEUED'
      ? task.partHold ? 'ждёт деталь, бригада отпущена' : `ждёт ${fmtMin((task.elapsedQueueSec ?? 0) / 60)}`
      : task.status === 'DISPATCHED'
        ? `у борта ${task.arrivedCount}/${task.crew.length} · ETA ${fmtMin(task.maxEtaMinutes ?? 0)}`
        : `${task.crew.length} чел. на борту`;
  return (
    <button type="button" className="w-full text-left rounded-lg px-2 py-1 hover:bg-[var(--surface-2)]" onClick={onClick} title="Открыть вызов на карте">
      <div className="flex items-baseline gap-2">
        <span className="num text-[15px] font-semibold whitespace-nowrap">{task.id}</span>
        <span className="ui-tag num">{shortStand(task.standLabel)}</span>
        {task.priority !== 'ROUTINE' && <span className={`ui-tag ${task.priority === 'AOG' ? 'ui-tag-danger' : ''}`}>{task.priority}</span>}
      </div>
      <div className="text-[14.5px] truncate mt-0.5" style={{ color: 'var(--text-2)' }}>{task.defectLabel || task.categoryLabel}</div>
      <div className="text-[13.5px] num" style={{ color: 'var(--text-3)' }}>{meta}</div>
    </button>
  );
};

/** Метрика смены: крупная цифра, «из скольких», пояснение и мини-график по часам */
interface Kpi {
  label: string;
  value: React.ReactNode;
  unit?: string;
  of?: number;
  tone?: 'ok' | 'warn' | 'danger';
  sub: string;
  spark?: (number | null)[];
  sparkColor?: string;
}

const TONE_COLOR = { ok: 'var(--ok)', warn: 'var(--warn)', danger: 'var(--danger)' } as const;

/** Линия по часам смены; пустые часы — разрыв линии */
const Spark: React.FC<{ values: (number | null)[]; color: string }> = ({ values, color }) => {
  const nums = values.filter((v): v is number => v != null);
  if (nums.length < 2) return null;
  const max = Math.max(...nums, 1);
  const n = values.length;
  const pts = values.map((v, i) => (v == null ? null : `${(i / Math.max(1, n - 1)) * 100},${28 - (v / max) * 24}`));
  const runs: string[] = [];
  let cur: string[] = [];
  pts.forEach(p => { if (p == null) { if (cur.length > 1) runs.push(cur.join(' ')); cur = []; } else cur.push(p); });
  if (cur.length > 1) runs.push(cur.join(' '));
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="w-full h-6 block" aria-hidden>
      {runs.map((r, i) => <polyline key={i} points={r} fill="none" stroke={color} strokeWidth={1.75} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />)}
    </svg>
  );
};

/** Ячейка полосы метрик: подпись, крупная цифра, пояснение; мини-график — справа от цифры */
const KpiCell: React.FC<{ k: Kpi }> = ({ k }) => (
  <div className="px-3.5 py-2.5 min-w-0" style={{ background: 'var(--surface)' }}>
    <div className="text-[14px] font-medium truncate" style={{ color: 'var(--text-2)' }}>{k.label}</div>
    <div className="mt-1.5 flex items-end justify-between gap-3">
      <div className="flex items-baseline gap-1 min-w-0">
        <span className="num text-[30px] font-bold leading-none" style={{ color: k.tone ? TONE_COLOR[k.tone] : 'var(--text)' }}>{k.value}</span>
        {k.of != null && <span className="num text-[16px] font-semibold" style={{ color: 'var(--text-3)' }}>/ {k.of}</span>}
        {k.unit && <span className="text-[15px]" style={{ color: 'var(--text-3)' }}>{k.unit}</span>}
      </div>
      {k.spark && <div className="w-16 shrink-0 opacity-90"><Spark values={k.spark} color={k.sparkColor ?? (k.tone ? TONE_COLOR[k.tone] : 'var(--ok)')} /></div>}
    </div>
    <div className="text-[13.5px] mt-1.5 truncate" style={{ color: 'var(--text-3)' }}>{k.sub}</div>
  </div>
);

export interface MonitorTabProps {
  state: EngineState;
  stands: { id: string; label: string; aircraftType: string }[];
  risks: SlaRisk[];
  anomalies: ShiftAnomaly[];
  connectedEngineers: string[];
  onDebug: (taskId: string) => void;
  onMap: (focus: MapFocus) => void;
  send: (cmd: EngineCommand) => void;
}

export const MonitorTab: React.FC<MonitorTabProps> = ({ state, risks, anomalies, connectedEngineers, onDebug, onMap, send }) => {
  const proposals = state.tasks.filter(t => t.cascadeProposal);
  // Решение MCC: предложено отложить по MEL; деталь задерживается после «устранить» — можно отложить
  const mccPending = state.tasks.filter(t => t.status !== 'COMPLETED' && t.mcc?.phase === 'PENDING');
  const mccLate = state.tasks.filter(t => t.status === 'WORKING' && t.mcc?.phase === 'DECIDED' && t.mcc.decision === 'RECTIFY' && t.mel && t.priority !== 'AOG' && t.partPlan && !t.partPlan.delivered);
  const deferred = [...(state.deferredDefects ?? [])].reverse();
  const nowMs = Date.now();
  const closures = state.closures ?? [];
  const emergency = state.emergency ?? null;
  const { tasks, workers, simClockSec, requests, notifications, couriers } = state;
  const open = tasks.filter(t => t.status !== 'COMPLETED');
  const byStatus = (s: OtoTask['status']) => open.filter(t => t.status === s);
  const aog = open.filter(t => t.priority === 'AOG');
  const newRequests = requests.filter(r => r.status === 'NEW');
  const escalations = open.filter(t => t.escalation);
  const pool = getVehiclePool();
  const gse = gseSummary();
  const roster = buildVehicleRoster(pool, workers);
  const partsWaiting = open.filter(t => t.partPlan && !t.partPlan.delivered);
  const connected = new Set(connectedEngineers);
  const onShift = workers.filter(w => !w.offShift);
  const free = onShift.filter(w => w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING');
  const transit = onShift.filter(w => w.status === 'IN_TRANSIT' || w.status === 'BOARDING_VEHICLE');
  const onBoard = onShift.filter(w => w.status === 'WORKING_ON_SITE');
  const rest = onShift.length - free.length - transit.length - onBoard.length;
  const noReply = notifications.filter(n => n.status === 'SENT');
  const gpsLost = workers.filter(w => w.gps && !w.gps.live);
  const phoneOffline = onShift.filter(w => !connected.has(w.id));
  const sla = slaSummary(tasks, simClockSec);
  const eta = etaStats(tasks);

  const goMap = (taskId?: string, workerId?: string) => {
    const t = taskId ? tasks.find(x => x.id === taskId) : undefined;
    onMap({ ...(t ? { standId: t.standId, taskId: t.id } : {}), ...(workerId ? { workerId } : {}) });
  };

  // Лента вмешательства: сначала красное, потом жёлтое. AOG и риск по одному вызову — одна строка.
  const riskOf = new Map(risks.map(r => [r.taskId, r]));
  const riskText = (r?: SlaRisk) => (!r ? undefined : r.lateMin > 0 ? `опоздание ${fmtMin(r.lateMin)}` : `запас ${fmtMin(r.slaLeftMin)}`);
  const attention: Attention[] = [
    ...(emergency ? [(() => {
      const r = rollSummary(emergency);
      return {
        key: `em-${emergency.id}`, tone: 'danger' as const, kind: 'ЧС', title: `${emergency.label} · ${zoneLabel(emergency.zone)}`,
        detail: emergency.reason, side: `в укрытии ${r.sheltered} из ${r.total}`
      };
    })()] : []),
    ...aog.map<Attention>(t => ({
      key: `aog-${t.id}`, tone: 'danger', kind: 'AOG', taskId: t.id, stand: t.standLabel,
      title: t.defectLabel || t.categoryLabel, side: riskText(riskOf.get(t.id)), onClick: () => goMap(t.id)
    })),
    ...risks.filter(r => !aog.some(t => t.id === r.taskId)).map<Attention>(r => ({
      key: `risk-${r.taskId}`, tone: r.lateMin > 0 ? 'danger' : 'warn', kind: 'Норматив', taskId: r.taskId, stand: r.standLabel,
      title: r.defectLabel, side: riskText(r), onClick: () => goMap(r.taskId)
    })),
    ...mccPending.map<Attention>(t => ({
      key: `mcc-${t.id}`, tone: 'warn', kind: 'MCC', taskId: t.id, stand: t.standLabel,
      title: `Отложить по MEL${t.mel ? ` кат. ${t.mel}` : ''}? ${t.mcc?.proposal?.reason ?? ''}`, detail: 'Без решения дефект устраняют',
      side: `${Math.max(0, Math.round(state.regulation.mccDecisionSec - (t.mcc?.waitSec ?? 0)))} с`, onClick: () => goMap(t.id)
    })),
    ...escalations.map<Attention>(t => ({
      key: `esc-${t.id}`, tone: 'warn', kind: 'Эскалация', taskId: t.id, stand: t.standLabel,
      title: t.escalation?.message ?? 'Нужно решение начальника смены', detail: 'Открыть разбор вызова', onClick: () => onDebug(t.id)
    })),
    ...newRequests.map<Attention>(r => ({
      key: `req-${r.id}`, tone: 'warn', kind: 'Сообщение', taskId: r.id, stand: r.standLabel,
      title: r.text, side: r.source, onClick: () => goMap(undefined)
    })),
    ...anomalies.map<Attention>(a => ({
      key: `an-${a.id}`, tone: a.tone, kind: 'Аномалия', title: a.title, detail: [a.detail, a.action].filter(Boolean).join(' · '),
      onClick: a.taskId ? () => goMap(a.taskId) : a.workerId ? () => goMap(undefined, a.workerId) : undefined
    })),
  ].sort((a, b) => Number(b.tone === 'danger') - Number(a.tone === 'danger'));

  const level: Level = attention.some(a => a.tone === 'danger') ? 'danger' : attention.length > 0 ? 'warn' : 'ok';
  const dangerCount = attention.filter(a => a.tone === 'danger').length;
  const verdict = {
    ok: { title: 'Смена идёт в норме', sub: 'Вмешательство не требуется', color: 'var(--ok)', soft: 'var(--ok-soft)' },
    warn: { title: 'Есть на что посмотреть', sub: `Требуют внимания: ${attention.length}`, color: 'var(--warn)', soft: 'var(--warn-soft)' },
    danger: { title: 'Нужно вмешательство', sub: `Срочно: ${dangerCount} из ${attention.length}`, color: 'var(--danger)', soft: 'var(--danger-soft)' },
  }[level];
  const VerdictIcon = level === 'ok' ? CheckCircle2 : AlertTriangle;

  const stages: { status: OtoTask['status']; label: string; color: string }[] = [
    { status: 'QUEUED', label: 'Ждут бригаду', color: 'var(--st-await)' },
    { status: 'DISPATCHED', label: 'Бригада в пути', color: 'var(--st-transit)' },
    { status: 'WORKING', label: 'Работы у борта', color: 'var(--st-work)' },
  ];

  const crewBar = [
    { label: 'У борта', n: onBoard.length, color: 'var(--st-work)' },
    { label: 'В пути', n: transit.length, color: 'var(--st-transit)' },
    { label: 'Свободны', n: free.length, color: 'var(--st-free)' },
    { label: 'Прочие', n: rest, color: 'var(--st-return)' },
  ];

  // Сколько ждёт самый долгий вызов в очереди и почасовые ряды для мини-графиков
  const longestWaitMin = byStatus('QUEUED').filter(t => !t.partHold).reduce((m, t) => Math.max(m, t.createdAtSimSec != null ? (simClockSec - t.createdAtSimSec) / 60 : 0), 0);
  // Только прошедшие часы смены: будущие нули на мини-графике выглядели бы как спад
  const slices = hourlySlices(tasks, simClockSec).slice(0, Math.floor(simClockSec / 3600) + 1);
  const freeVehicles = roster.filter(v => !v.holderId).length;
  const gseFree = gse.reduce((n, g) => n + g.free, 0);
  const gseTotal = gse.reduce((n, g) => n + g.total, 0);
  const hasOtherDecisions = proposals.length > 0 || mccPending.length > 0 || mccLate.length > 0 || deferred.length > 0 || !!emergency || closures.length > 0;
  const hasDecisions = attention.length > 0 || proposals.length > 0 || mccPending.length > 0 || mccLate.length > 0 || deferred.length > 0 || !!emergency || closures.length > 0;
  const kpis: Kpi[] = [
    { label: 'В норматив', value: sla.pct == null ? '—' : `${sla.pct}%`, tone: sla.pct == null ? undefined : sla.pct < 95 ? 'danger' : 'ok',
      sub: sla.judged ? `${sla.ok} из ${sla.judged} · цель 95%` : 'оценивать пока нечего', spark: slices.map(x => x.pct) },
    { label: 'Среднее прибытие', value: eta.avgMin == null ? '—' : (Math.round(eta.avgMin * 10) / 10).toString().replace('.', ','), unit: eta.avgMin == null ? undefined : 'мин',
      tone: eta.avgMin != null && eta.avgMin > 15 ? 'danger' : undefined,
      sub: eta.total ? `до 5 мин: ${eta.buckets[0].count} · больше 15: ${eta.buckets[3].count}` : 'назначений пока нет' },
    { label: 'Открыто вызовов', value: open.length, sub: `в пути ${byStatus('DISPATCHED').length} · у борта ${byStatus('WORKING').length}`, spark: slices.map(x => x.count), sparkColor: 'var(--accent)' },
    { label: 'Ждут бригаду', value: byStatus('QUEUED').length, tone: byStatus('QUEUED').length ? 'warn' : undefined,
      sub: byStatus('QUEUED').length ? `дольше всех ${fmtMin(longestWaitMin)}` : 'очередь пуста' },
    { label: 'Люди свободны', value: free.length, of: onShift.length, sub: `у борта ${onBoard.length} · в пути ${transit.length}` },
    { label: 'Машины свободны', value: freeVehicles, of: roster.length, tone: roster.length && freeVehicles === 0 ? 'danger' : undefined,
      sub: `спецтехника ${gseFree} из ${gseTotal}` },
  ];

  return (
    <div className="space-y-2">
      {/* Вердикт смены: одна цветная полоса, под ней — метрики единым блоком */}
      <div
        className="flex items-center gap-3 rounded-xl px-3.5 py-2"
        style={{ background: verdict.soft, boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${verdict.color} 28%, transparent)` }}
      >
        <VerdictIcon className="w-[18px] h-[18px] shrink-0" style={{ color: verdict.color }} />
        <span className="text-[16px] font-semibold">{verdict.title}</span>
        <span className="text-[14.5px]" style={{ color: 'var(--text-2)' }}>{verdict.sub}</span>
        <span className="flex-1" />
        {level !== 'ok' && (
          <span className="flex items-center gap-3 text-[14px] num" style={{ color: 'var(--text-2)' }}>
            {dangerCount > 0 && <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full" style={{ background: 'var(--danger)' }} />срочно {dangerCount}</span>}
            {attention.length - dangerCount > 0 && <span className="flex items-center gap-1.5"><span className="w-2 h-2 rounded-full" style={{ background: 'var(--warn)' }} />внимание {attention.length - dangerCount}</span>}
          </span>
        )}
      </div>
      <div
        className="ui-panel overflow-hidden grid gap-px grid-cols-2 md:grid-cols-3 xl:grid-cols-6"
        style={{ background: 'var(--border)' }}
      >
        {kpis.map(k => <KpiCell key={k.label} k={k} />)}
      </div>

      {/* Что требует решения: слева — лента вмешательства, справа — решения по вызовам (только если есть) */}
      {hasDecisions && (
        <div className={`grid gap-2 items-start ${attention.length > 0 && hasOtherDecisions ? 'xl:grid-cols-2' : ''}`}>
          {attention.length > 0 && <div className="space-y-2 min-w-0">
          {attention.length > 0 && (
            <Panel title="Требует вмешательства" count={attention.length} icon={<AlertTriangle className="w-4 h-4" />} tone={level === 'ok' ? undefined : level}>
              <div className={`max-h-[340px] overflow-y-auto -my-1 ${hasOtherDecisions ? 'space-y-0.5' : 'grid gap-x-6 gap-y-0.5 xl:grid-cols-2 content-start'}`}>
                {attention.map(a => <AttentionRow key={a.key} item={a} />)}
              </div>
            </Panel>
          )}
          </div>}
          {hasOtherDecisions && <div className="space-y-2 min-w-0">
          {proposals.length > 0 && (
            <Panel title="Нужно решение" count={proposals.length} icon={<AlertTriangle className="w-4 h-4" />} tone="danger">
              <div className="space-y-2.5">
                {proposals.map(t => (
                  <div key={t.id} className="text-[13px] space-y-1.5">
                    <div>Снять <b>{t.cascadeProposal!.workerName}</b> с вызова {t.cascadeProposal!.lowTaskId} ({t.cascadeProposal!.lowStandLabel}, {t.cascadeProposal!.repairStarted ? 'ремонт начат, ' : ''}выполнено {t.cascadeProposal!.progressPct}%) ради {t.priority === 'AOG' ? 'AOG' : 'срочного вызова'} {t.id} на {t.standLabel}? У борта через {t.cascadeProposal!.etaMinutes} мин.</div>
                    <div className="flex gap-1.5">
                      <button className="ui-btn ui-btn-sm ui-btn-danger" onClick={() => send({ type: 'CASCADE_DECISION', taskId: t.id, workerId: t.cascadeProposal!.workerId, approve: true })}>Снять</button>
                      <button className="ui-btn ui-btn-sm" onClick={() => send({ type: 'CASCADE_DECISION', taskId: t.id, workerId: t.cascadeProposal!.workerId, approve: false })}>Не снимать</button>
                    </div>
                  </div>
                ))}
              </div>
            </Panel>
          )}

          {(mccPending.length > 0 || mccLate.length > 0) && (
            <Panel title="Решение MCC" count={mccPending.length + mccLate.length} icon={<ClipboardCheck className="w-4 h-4" />} tone="warn">
              <div className="space-y-2.5">
                {[...mccPending, ...mccLate].map(t => (
                  <div key={t.id} className="space-y-1.5">
                    <div className="flex items-baseline gap-2 text-[13px]">
                      <button className="num font-semibold hover:underline" onClick={() => goMap(t.id)}>{t.id}</button>
                      <span className="ui-tag num">{shortStand(t.standLabel)}</span>
                      <span className="truncate" style={{ color: 'var(--text-2)' }}>{t.defectLabel || t.categoryLabel}{t.tailNumber ? ` · ${t.tailNumber}` : ''}</span>
                    </div>
                    <MccDecisionCard
                      task={t}
                      decisionSec={state.regulation.mccDecisionSec}
                      canDecide
                      workerName={id => workers.find(w => w.id === id)?.name}
                      onDecide={input => send({ type: 'MCC_DECISION', taskId: t.id, ...input })}
                    />
                  </div>
                ))}
              </div>
            </Panel>
          )}

          {deferred.length > 0 && (
            <Panel title="Отложенные дефекты" count={deferred.length} icon={<ClipboardCheck className="w-4 h-4" />}>
              <div className="space-y-1 text-[12.5px] max-h-[220px] overflow-y-auto">
                {deferred.map(d => {
                  const overdue = d.dueAtMs < nowMs;
                  return (
                    <div key={d.id} className="grid grid-cols-[auto_1fr_auto] items-baseline gap-x-2" title={[d.comment, d.partName ? `деталь: ${d.partName}` : '', `решил: ${d.decidedBy}`].filter(Boolean).join(' · ')}>
                      <span className="num font-semibold">{d.id}</span>
                      <span className="truncate"><span className="ui-tag num mr-1">{shortStand(d.standLabel)}</span>{d.tailNumber ? `${d.tailNumber} · ` : ''}{d.defectLabel} · MEL {d.melRef}, кат. {d.mel}{d.placard ? ' · INOP' : ''}</span>
                      <span className="num shrink-0" style={{ color: overdue ? 'var(--danger)' : 'var(--text-3)' }}>{overdue ? 'срок вышел' : `до ${new Date(d.dueAtMs).toLocaleDateString('ru-RU')}`}</span>
                    </div>
                  );
                })}
              </div>
            </Panel>
          )}

          {emergency && (() => {
            const r = rollSummary(emergency);
            const rows = [...emergency.roll].sort((a, b) => Number(a.state === 'SHELTERED') - Number(b.state === 'SHELTERED'));
            return (
              <Panel
                title={`ЧС · ${emergency.label} · ${zoneLabel(emergency.zone)}`}
                icon={<Siren className="w-4 h-4" style={{ color: 'var(--danger)' }} />}
                right={<button className="ui-btn ui-btn-sm" onClick={() => send({ type: 'CLEAR_EMERGENCY' })}><ShieldCheck className="w-3.5 h-3.5" /> Отбой</button>}
              >
                <div className="text-[13px] mb-2">
                  В укрытии <b className="num" style={{ color: 'var(--ok)' }}>{r.sheltered}</b> из <b className="num">{r.total}</b>
                  {emergency.allShelteredSimSec != null && <> · все за <b className="num">{fmtMin((emergency.allShelteredSimSec - emergency.declaredSimSec) / 60)}</b></>}
                  {` · вызовов на паузе: ${emergency.heldTasks ?? 0}`}
                  {emergency.reason ? ` · ${emergency.reason}` : ''}
                </div>
                <div className="grid sm:grid-cols-2 gap-x-4 gap-y-0.5 text-[12.5px] max-h-[220px] overflow-y-auto">
                  {rows.map(x => (
                    <button key={x.workerId} className="flex items-baseline justify-between gap-2 text-left hover:underline" onClick={() => goMap(undefined, x.workerId)}>
                      <span className="truncate">{x.workerName}</span>
                      <span className="shrink-0" style={{ color: x.state === 'SHELTERED' ? 'var(--ok)' : x.phone && x.ackSimSec == null ? 'var(--danger)' : 'var(--text-3)' }}>
                        {x.state === 'SHELTERED' ? `в укрытии ${x.shelterLabel}` : x.ackSimSec != null ? `идёт в ${x.shelterLabel}` : x.phone ? 'нет ответа' : `идёт в ${x.shelterLabel}`}
                      </span>
                    </button>
                  ))}
                </div>
              </Panel>
            );
          })()}

          {closures.length > 0 && (
            <Panel title="Закрыто на перроне" count={closures.length} icon={<AlertTriangle className="w-4 h-4" />}>
              <div className="space-y-1.5 text-[13px]">
                {closures.map(c => (
                  <div key={c.id} className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate" title={`${c.label}: ${c.reason}`}><b>{c.label}</b> · {c.reason}</span>
                    <span className="shrink-0 text-[12px]" style={{ color: 'var(--text-3)' }}>{closureLeft(c, state.simClockSec)}</span>
                  </div>
                ))}
              </div>
            </Panel>
          )}
          </div>}
        </div>
      )}

      {/* Вызовы и люди */}
      <div className="grid gap-2 xl:grid-cols-12 xl:h-[var(--rowh)]" style={{ ["--rowh" as string]: "300px" }}>
        <div className="min-w-0 min-h-0 xl:col-span-8 flex flex-col">
          <Panel title="Вызовы в работе" count={open.length} icon={<Workflow className="w-4 h-4" />} bodyClassName="min-h-0 overflow-y-auto">
            {open.length === 0 ? (
              <div className="text-[14.5px]" style={{ color: 'var(--text-3)' }}>Открытых вызовов нет.</div>
            ) : (
            <div className="grid md:grid-cols-3 gap-x-3 gap-y-3">
              {stages.map(st => {
                const list = byStatus(st.status);
                return (
                  <div key={st.status} className="min-w-0">
                    <div className="flex items-center gap-2 pb-2 mb-1.5 border-b" style={{ borderColor: 'var(--border)' }}>
                      <span className="ui-label flex-1 truncate">{st.label}</span>
                      <span className="num text-[15px] font-bold">{list.length}</span>
                    </div>
                    <div className="space-y-0.5">
                      {list.length === 0 && <div className="text-[14px] px-2 py-1" style={{ color: 'var(--text-3)' }}>—</div>}
                      {list.map(t => <CallRow key={t.id} task={t} onClick={() => goMap(t.id)} />)}
                    </div>
                  </div>
                );
              })}
            </div>
            )}
          </Panel>
        </div>
        <div className="min-w-0 min-h-0 xl:col-span-4 flex flex-col">
          <Panel title="Люди на смене" count={onShift.length} icon={<Users className="w-4 h-4" />} right={<button className="ui-btn ui-btn-sm text-[13.5px]" onClick={() => goMap()}>На карту</button>} bodyClassName="min-h-0 overflow-y-auto">
            <div className="flex gap-[2px] h-2.5" role="img" aria-label="Состав смены по состоянию">
              {crewBar.filter(c => c.n > 0).map(c => (
                <div key={c.label} className="rounded-full" style={{ flex: c.n, background: c.color }} title={`${c.label}: ${c.n}`} />
              ))}
              {onShift.length === 0 && <div className="flex-1 rounded-full" style={{ background: 'var(--surface-3)' }} />}
            </div>
            <div className="grid grid-cols-4 gap-2 mt-2.5">
              {crewBar.map(c => (
                <div key={c.label} className="min-w-0">
                  <div className="num text-[20px] font-bold leading-none">{c.n}</div>
                  <div className="flex items-center gap-1.5 text-[13.5px] mt-1" style={{ color: 'var(--text-3)' }}>
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ background: c.color }} />
                    <span className="truncate">{c.label}</span>
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-3 pt-3 border-t space-y-1.5 text-[14.5px]" style={{ borderColor: 'var(--border)' }}>
              {[
                { label: 'Не ответили на вызов', n: noReply.length },
                { label: 'GPS потерян', n: gpsLost.length },
                { label: 'Телефон не в сети', n: phoneOffline.length },
              ].map(r => (
                <div key={r.label} className="flex items-center justify-between">
                  <span style={{ color: 'var(--text-2)' }}>{r.label}</span>
                  <span className={`ui-tag num text-[13px] ${r.n > 0 && r.label !== 'Телефон не в сети' ? 'ui-tag-warn' : ''}`}>{r.n}</span>
                </div>
              ))}
            </div>

            {(workers.some(w => w.awaitingAck) || gpsLost.length > 0) && (
              <div className="mt-2.5 space-y-1">
                {workers.filter(w => w.awaitingAck).slice(0, 5).map(w => (
                  <button key={w.id} type="button" className="w-full flex items-center gap-2 text-[14.5px] rounded-lg px-2 py-1 hover:bg-[var(--surface-2)]" style={{ color: 'var(--warn)' }} onClick={() => goMap(undefined, w.id)}>
                    <PhoneOff className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{w.name}</span>
                    <span className="ml-auto num">{w.currentTaskId ?? '—'}</span>
                  </button>
                ))}
                {gpsLost.slice(0, 4).map(w => (
                  <button key={w.id} type="button" className="w-full flex items-center gap-2 text-[14.5px] rounded-lg px-2 py-1 hover:bg-[var(--surface-2)]" style={{ color: 'var(--text-3)' }} onClick={() => goMap(undefined, w.id)}>
                    <MapPin className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">GPS: {w.name}</span>
                    <span className="ml-auto">по маршруту</span>
                  </button>
                ))}
              </div>
            )}
          </Panel>
        </div>
      </div>

      {/* Норматив и время прибытия */}
      <div className="grid gap-2 xl:grid-cols-12 xl:h-[var(--rowh)]" style={{ ["--rowh" as string]: "300px" }}>
        <div className="min-w-0 min-h-0 xl:col-span-8 flex flex-col">
        <Panel title="Соблюдение норматива" bodyClassName="min-h-0 overflow-y-auto" icon={<Activity className="w-4 h-4" />} right={<span className="text-[13.5px]" style={{ color: 'var(--text-3)' }}>по часам смены</span>}>
          <SlaChart tasks={tasks} simClockSec={simClockSec} shiftStartHour={state.shiftStartHour} />
        </Panel>
        </div>
        <div className="min-w-0 min-h-0 xl:col-span-4 flex flex-col">
        <Panel title="Время прибытия бригад" bodyClassName="min-h-0 overflow-y-auto" icon={<Clock className="w-4 h-4" />}>
          <EtaBars tasks={tasks} />
        </Panel>
        </div>
      </div>

      {/* Транспорт и детали */}
          <Panel title="Транспорт и детали" icon={<Car className="w-4 h-4" />}>
            <div className="grid gap-6 xl:grid-cols-12 items-start">
              <div className="xl:col-span-7 min-w-0">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-px rounded-lg overflow-hidden mb-3" style={{ background: 'var(--border)' }}>
                  {[
                    { v: `${freeVehicles}/${roster.length}`, l: 'машин свободно', tone: undefined },
                    { v: gseFree, l: 'спецтехники свободно', tone: undefined },
                    { v: couriers?.filter(c => c.status === 'IDLE').length ?? 0, l: 'шаттлов на складах', tone: undefined },
                    { v: partsWaiting.length, l: 'ждут деталь', tone: partsWaiting.length ? 'warn' as const : undefined },
                  ].map(x => (
                    <div key={x.l} className="px-3 py-2.5" style={{ background: 'var(--surface-2)' }}>
                      <Stat value={x.v} label={x.l} tone={x.tone} />
                    </div>
                  ))}
                </div>
                <div className="grid gap-x-8" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))' }}>
                  {gse.map(g => (
                    <div key={g.kind} className="flex items-center gap-2 min-w-0 text-[14.5px] py-1.5 border-b" style={{ borderColor: 'var(--border)' }} title={`${VEHICLE_KIND_LABELS[g.kind]}: свободно ${g.free} из ${g.total}`}>
                      <span className="truncate" style={{ color: g.free === 0 ? 'var(--danger)' : 'var(--text-2)' }}>{VEHICLE_KIND_LABELS[g.kind]}</span>
                      <span className="ml-auto shrink-0"><Pips free={g.free} total={g.total} /></span>
                    </div>
                  ))}
                </div>
              </div>
              {((couriers ?? []).length > 0 || partsWaiting.length > 0) && (
                <div className="xl:col-span-5 min-w-0 space-y-1.5 xl:border-l xl:pl-6 max-h-[260px] overflow-y-auto" style={{ borderColor: 'var(--border)' }}>
                  <div className="ui-label mb-1 text-[13px]">Доставка деталей</div>
                  {(couriers ?? []).map(c => (
                    <div key={c.id} className="flex items-start gap-2 text-[14.5px]">
                      <Package className="w-3.5 h-3.5 shrink-0 mt-0.5" style={{ color: 'var(--text-3)' }} />
                      <span className="shrink-0 w-14 truncate font-medium">{c.label.replace(/^шаттл /, '')}</span>
                      <span className="min-w-0 text-[13.5px]" style={{ color: 'var(--text-3)' }}>{courierStatusText(c, tasks)}</span>
                    </div>
                  ))}
                  {partsWaiting.map(t => (
                    <div key={t.id} className="min-w-0 rounded-lg px-2.5 py-2" style={{ background: 'var(--warn-soft)' }}>
                      <div className="flex items-center gap-2 text-[14.5px]">
                        <Package className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--warn)' }} />
                        <span className="num font-semibold shrink-0 whitespace-nowrap">{t.id}</span>
                        <span className="truncate" style={{ color: 'var(--text-2)' }}>{t.partPlan?.partName}</span>
                      </div>
                      {t.partPlan?.explanation && <div className="pl-[22px] mt-0.5 text-[13.5px] line-clamp-2" title={t.partPlan.explanation} style={{ color: 'var(--text-3)' }}>{t.partPlan.explanation}</div>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Panel>
    </div>
  );
};


export default MonitorTab;
