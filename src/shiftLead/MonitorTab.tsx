/**
 * Главный экран кабинета: что происходит в смену прямо сейчас. Сверху — то,
 * что требует вмешательства: AOG, риск норматива, сообщения извне. Ниже —
 * люди, транспорт, детали. Всё считается из состояния смены, без выдуманных
 * графиков.
 */
import React from 'react';
import { AlertTriangle, ArrowUpRight, Clock, MapPin, PhoneOff, Radio, Wrench, Car, Package, Users } from 'lucide-react';
import type { EngineState } from '../engine/ShiftEngine';
import type { OtoTask, Worker } from '../types';
import type { SlaRisk } from '../services/slaRisk';
import type { ShiftAnomaly } from '../services/shiftAnomalies';
import { VEHICLE_KIND_LABELS } from '../constants';
import { getVehiclePool, gseSummary } from '../services/vehiclePool';
import { buildVehicleRoster } from '../services/vehicleRoster';
import { courierStatusText } from '../services/partsLogistics';
import { formatSimClock } from '../utils/time';
import { TASK_STATUS_LABEL, workerStatusLabel } from './labels';
import type { MapFocus } from './focus';
import { Panel, Stat } from './ui';

const shortStand = (label: string) => label.replace(/^Стоянка\s*/i, '');
type SlaVerdict = 'ok' | 'late' | 'pending';
/** Уложился ли вызов в норматив: по факту прибытия бригады; не прибывшая сверх нормы — уже просрочка. */
const slaVerdict = (t: OtoTask, nowSec: number): SlaVerdict => {
  const created = t.createdAtSimSec ?? 0;
  const limitSec = t.slaLimitMinutes * 60;
  if (t.arrivedAtSimSec != null) return t.arrivedAtSimSec - created <= limitSec ? 'ok' : 'late';
  return nowSec - created > limitSec ? 'late' : 'pending';
};
const fmtMin = (min: number) => `${Math.max(0, Math.round(min * 10) / 10).toString().replace('.', ',')} мин`;

const TaskButton: React.FC<{ task: OtoTask; onClick: () => void }> = ({ task, onClick }) => (
  <button type="button" className="w-full text-left rounded-lg px-2 py-1.5 hover:bg-[var(--surface-2)]" onClick={onClick} title="Открыть вызов на карте">
    <div className="flex items-baseline gap-2">
      <span className="num text-[13px] font-semibold">{task.id}</span>
      <span className="ui-tag num">{shortStand(task.standLabel)}</span>
      {task.priority !== 'ROUTINE' && <span className={`ui-tag ${task.priority === 'AOG' ? 'ui-tag-danger' : 'ui-tag-warn'}`}>{task.priority}</span>}
      <span className="ml-auto text-[11.5px]" style={{ color: 'var(--text-3)' }}>{TASK_STATUS_LABEL[task.status] ?? task.status}</span>
    </div>
    <div className="text-[12.5px] truncate mt-0.5" style={{ color: 'var(--text-2)' }}>{task.defectLabel || task.categoryLabel}</div>
  </button>
);

export interface MonitorTabProps {
  state: EngineState;
  stands: { id: string; label: string; aircraftType: string }[];
  risks: SlaRisk[];
  anomalies: ShiftAnomaly[];
  connectedEngineers: string[];
  onDebug: (taskId: string) => void;
  onMap: (focus: MapFocus) => void;
}

export const MonitorTab: React.FC<MonitorTabProps> = ({ state, stands, risks, anomalies, connectedEngineers, onDebug, onMap }) => {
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
  const free = workers.filter(w => !w.offShift && (w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING'));
  const transit = workers.filter(w => w.status === 'IN_TRANSIT' || w.status === 'BOARDING_VEHICLE');
  const onBoard = workers.filter(w => w.status === 'WORKING_ON_SITE');
  const noReply = notifications.filter(n => n.status === 'SENT');
  const gpsLost = workers.filter(w => w.gps && !w.gps.live);
  const phoneOffline = workers.filter(w => !w.offShift && !connected.has(w.id));
  const goMap = (taskId?: string, workerId?: string) => {
    const t = taskId ? tasks.find(x => x.id === taskId) : undefined;
    onMap({ ...(t ? { standId: t.standId, taskId: t.id } : {}), ...(workerId ? { workerId } : {}) });
  };

  return (
    <div className="grid gap-3" style={{ gridTemplateColumns: 'minmax(0, 1.45fr) minmax(340px, 1fr)' }}>
      <div className="space-y-3 min-w-0">
        {/* 1. Сводные оперативные показатели смены */}
        <Panel title="Смена сейчас" icon={<Clock className="w-4 h-4" />}>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-x-4 gap-y-4">
            <Stat value={open.length} label="открытых вызовов" />
            <Stat value={byStatus('QUEUED').length} label="ждут бригаду" tone={byStatus('QUEUED').length > 0 ? 'warn' : undefined} />
            <Stat value={byStatus('DISPATCHED').length} label="бригады в пути" />
            <Stat value={byStatus('WORKING').length} label="работы у борта" />
            <Stat value={aog.length} label="AOG" tone={aog.length > 0 ? 'danger' : 'ok'} />
            <Stat value={risks.length} label="рисков по нормативу" tone={risks.length > 0 ? 'danger' : 'ok'} />
            <Stat value={newRequests.length} label="сообщений ждут разбора" tone={newRequests.length > 0 ? 'warn' : undefined} />
            <Stat value={anomalies.length} label="аномалий" tone={anomalies.length > 0 ? 'warn' : 'ok'} />
          </div>
        </Panel>

        {/* 2. Графическая аналитика: Динамика SLA и утилизация */}
        <div className="grid gap-3 lg:grid-cols-2 min-w-0">
          {/* График динамики соблюдения норматива SLA (≤ 15 мин) */}
          <Panel
            title="Динамика соблюдения норматива SLA (15 мин)"
            icon={<Clock className="w-4 h-4" />}
            right={
              <div className="flex items-center gap-2 text-[13px] num">
                <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full" style={{ background: 'var(--accent)' }} /> Вызовы</span>
                <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full" style={{ background: 'var(--ok)' }} /> SLA %</span>
              </div>
            }
          >
            {(() => {
              // Построение почасовых срезов смены
              const currentHour = Math.max(1, Math.ceil(simClockSec / 3600));
              const hoursCount = Math.max(6, Math.min(12, currentHour + 1));
              const slices = Array.from({ length: hoursCount }, (_, h) => {
                const startSec = h * 3600;
                const endSec = (h + 1) * 3600;
                const inSlice = tasks.filter(t => (t.createdAtSimSec ?? 0) >= startSec && (t.createdAtSimSec ?? 0) < endSec);
                const count = inSlice.length;
                const verdicts = inSlice.map(t => slaVerdict(t, simClockSec)).filter(v => v !== 'pending');
                const onTime = verdicts.filter(v => v === 'ok').length;
                // Час без оценённых вызовов не рисуем: «100%» там означало бы, что проверять было нечего
                const sla = verdicts.length > 0 ? Math.round((onTime / verdicts.length) * 100) : null;
                return { hour: h + 1, count, sla };
              });
              const judged = tasks.map(t => slaVerdict(t, simClockSec)).filter(v => v !== 'pending');
              const totalSla = judged.length > 0 ? Math.round((judged.filter(v => v === 'ok').length / judged.length) * 100) : null;
              const maxCount = Math.max(5, ...slices.map(s => s.count));

              // SVG размеры
              const w = 420;
              const h = 130;
              const padX = 28;
              const padY = 16;
              const chartW = w - padX * 2;
              const chartH = h - padY * 2;

              const getX = (i: number) => padX + (i / (slices.length - 1)) * chartW;
              const getYCount = (val: number) => padY + chartH - (val / maxCount) * chartH;
              const getYSla = (val: number) => padY + chartH - (val / 100) * chartH;

              const slaSegments: string[] = [];
              let run: string[] = [];
              slices.forEach((s, i) => {
                if (s.sla == null) { if (run.length) slaSegments.push(run.join(' ')); run = []; return; }
                run.push(`${getX(i)},${getYSla(s.sla)}`);
              });
              if (run.length) slaSegments.push(run.join(' '));

              return (
                <div className="space-y-2">
                  <div className="relative w-full overflow-hidden" style={{ height: h }}>
                    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-full">
                      {/* Сетка и шкала 95% SLA */}
                      <line x1={padX} y1={getYSla(95)} x2={w - padX} y2={getYSla(95)} stroke="var(--ok)" strokeDasharray="3 3" opacity={0.35} />
                      <text x={padX - 4} y={getYSla(95) + 3} textAnchor="end" fontSize="9" fill="var(--ok)" opacity={0.8} className="num">95%</text>

                      {/* Базовые уровни 0 и 100% */}
                      <line x1={padX} y1={padY + chartH} x2={w - padX} y2={padY + chartH} stroke="var(--border)" strokeWidth={1} />
                      <line x1={padX} y1={padY} x2={w - padX} y2={padY} stroke="var(--border)" strokeDasharray="2 2" opacity={0.3} />

                      {/* Столбцы нагрузки */}
                      {slices.map((s, i) => {
                        const barW = Math.max(8, chartW / slices.length - 8);
                        const bx = getX(i) - barW / 2;
                        const by = getYCount(s.count);
                        const bh = Math.max(2, padY + chartH - by);
                        return (
                          <g key={s.hour}>
                            <rect
                              x={bx}
                              y={by}
                              width={barW}
                              height={bh}
                              rx={2}
                              fill="var(--accent)"
                              opacity={s.count > 0 ? 0.45 : 0.1}
                            />
                            {s.count > 0 && (
                              <text x={getX(i)} y={by - 3} textAnchor="middle" fontSize="9" fill="var(--text-3)" className="num">
                                {s.count}
                              </text>
                            )}
                            <text x={getX(i)} y={h - 2} textAnchor="middle" fontSize="9.5" fill="var(--text-3)" className="num">
                              {s.hour}ч
                            </text>
                          </g>
                        );
                      })}

                      {/* Линия SLA */}
                      {slaSegments.map((pts, i) => (
                        <polyline
                          key={`l-${i}`}
                          fill="none"
                          stroke="var(--ok)"
                          strokeWidth={2}
                          strokeLinejoin="round"
                          strokeLinecap="round"
                          points={pts}
                        />
                      ))}
                      {slices.map((s, i) => s.sla == null ? null : (
                        <circle
                          key={`c-${s.hour}`}
                          cx={getX(i)}
                          cy={getYSla(s.sla)}
                          r={s.sla < 95 ? 3.5 : 2.5}
                          fill={s.sla < 95 ? 'var(--danger)' : 'var(--ok)'}
                          stroke="var(--surface)"
                          strokeWidth={1.5}
                        />
                      ))}
                    </svg>
                  </div>
                  <div className="flex items-center justify-between text-[13px] pt-1 border-t" style={{ borderColor: 'var(--border)' }}>
                    <span style={{ color: 'var(--text-3)' }}>Текущий средний SLA:</span>
                    <span className="num font-bold" style={{ color: totalSla == null ? 'var(--text-3)' : totalSla < 95 ? 'var(--danger)' : 'var(--ok)' }}>
                      {totalSla == null ? '—' : `${totalSla}%`}
                    </span>
                  </div>
                </div>
              );
            })()}
          </Panel>

          {/* Гистограмма распределения времени прибытия (ETA) */}
          <Panel title="Распределение времени прибытия (ETA)" icon={<Clock className="w-4 h-4" />}>
            {(() => {
              const withEta = tasks.filter(t => t.crew.length > 0);
              const total = Math.max(1, withEta.length);
              const bExpress = withEta.filter(t => (t.maxEtaMinutes ?? 0) < 5).length;
              const bOpt = withEta.filter(t => (t.maxEtaMinutes ?? 0) >= 5 && (t.maxEtaMinutes ?? 0) < 10).length;
              const bNorm = withEta.filter(t => (t.maxEtaMinutes ?? 0) >= 10 && (t.maxEtaMinutes ?? 0) <= 15).length;
              const bLate = withEta.filter(t => (t.maxEtaMinutes ?? 0) > 15).length;

              const groups = [
                { label: 'Экспресс (< 5 мин)', count: bExpress, color: 'var(--ok)', tone: 'ok' },
                { label: 'Штатно (5–10 мин)', count: bOpt, color: 'var(--accent)', tone: 'accent' },
                { label: 'В лимите (10–15 мин)', count: bNorm, color: 'var(--warn)', tone: 'warn' },
                { label: 'Превышение (> 15 мин)', count: bLate, color: 'var(--danger)', tone: 'danger' }
              ];

              return (
                <div className="space-y-2.5">
                  <div className="space-y-1.5">
                    {groups.map(g => {
                      const pct = Math.round((g.count / total) * 100);
                      return (
                        <div key={g.label} className="space-y-0.5">
                          <div className="flex items-center justify-between text-[13px]">
                            <span style={{ color: 'var(--text-2)' }}>{g.label}</span>
                            <span className="num font-semibold" style={{ color: g.count > 0 ? g.color : 'var(--text-3)' }}>
                              {g.count} <span className="font-normal text-[12px]" style={{ color: 'var(--text-3)' }}>({pct}%)</span>
                            </span>
                          </div>
                          <div className="w-full h-2 rounded-full overflow-hidden" style={{ background: 'var(--surface-3)' }}>
                            <div
                              className="h-full rounded-full transition-all duration-300"
                              style={{ width: `${pct}%`, background: g.color }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="flex items-center justify-between text-[13px] pt-1.5 border-t" style={{ borderColor: 'var(--border)' }}>
                    <span style={{ color: 'var(--text-3)' }}>Среднее время выезда:</span>
                    <span className="num font-semibold">
                      {withEta.length > 0
                        ? `${(withEta.reduce((acc, t) => acc + (t.maxEtaMinutes ?? 0), 0) / withEta.length).toFixed(1)} мин`
                        : '—'}
                    </span>
                  </div>
                </div>
              );
            })()}
          </Panel>
        </div>

        <div className="grid gap-3 lg:grid-cols-2 min-w-0">
          <Panel title={`AOG · ${aog.length}`} icon={<AlertTriangle className="w-4 h-4" />} tone={aog.length > 0 ? 'danger' : undefined}>
            {aog.length === 0 && <div className="text-[13px]" style={{ color: 'var(--text-3)' }}>AOG нет. Диспетчер объявляет AOG сам — кабинет только показывает.</div>}
            <div className="space-y-1">
              {aog.map(t => <TaskButton key={t.id} task={t} onClick={() => goMap(t.id)} />)}
            </div>
          </Panel>

          <Panel title={`Риск норматива · ${risks.length}`} icon={<Clock className="w-4 h-4" />} tone={risks.length > 0 ? 'danger' : undefined}>
            {risks.length === 0 && <div className="text-[13px]" style={{ color: 'var(--text-3)' }}>Все открытые вызовы успевают в норму.</div>}
            <div className="space-y-1">
              {risks.slice(0, 8).map(r => (
                <button key={r.taskId} type="button" className="w-full text-left rounded-lg px-2 py-1.5 hover:bg-[var(--surface-2)]" onClick={() => goMap(r.taskId)}>
                  <div className="flex items-baseline gap-2">
                    <span className="num text-[13px] font-semibold">{r.taskId}</span>
                    <span className="ui-tag num">{shortStand(r.standLabel)}</span>
                    <span className="ml-auto num text-[13px]" style={{ color: r.lateMin > 0 ? 'var(--danger)' : 'var(--warn)' }}>
                      {r.lateMin > 0 ? `опоздание ${fmtMin(r.lateMin)}` : `запас ${fmtMin(r.slaLeftMin)}`}
                    </span>
                  </div>
                  <div className="text-[13px] truncate" style={{ color: 'var(--text-3)' }}>{r.defectLabel}</div>
                </button>
              ))}
            </div>
          </Panel>

          <Panel title={`Сообщения извне · ${newRequests.length}`} icon={<Radio className="w-4 h-4" />} tone={newRequests.length > 0 ? 'warn' : undefined}>
            {newRequests.length === 0 && <div className="text-[13px]" style={{ color: 'var(--text-3)' }}>Новых сообщений нет.</div>}
            <div className="space-y-1.5">
              {newRequests.map(r => (
                <div key={r.id} className="rounded-lg px-2 py-1.5" style={{ background: 'var(--danger-soft)' }}>
                  <div className="flex items-baseline gap-2">
                    <span className="num text-[13px] font-semibold">{r.id}</span>
                    <span className="ui-tag num">{shortStand(r.standLabel)}</span>
                    <span className="ml-auto text-[13px]" style={{ color: 'var(--text-3)' }}>{r.source}</span>
                  </div>
                  <div className="text-[13px] mt-0.5">{r.text}</div>
                  <button type="button" className="ui-btn ui-btn-sm mt-1.5" onClick={() => goMap(undefined)}>Открыть карту</button>
                </div>
              ))}
            </div>
          </Panel>

          <Panel title={`Ждут разбора · ${escalations.length}`} icon={<Wrench className="w-4 h-4" />} tone={escalations.length > 0 ? 'warn' : undefined}>
            {escalations.length === 0 && <div className="text-[13px]" style={{ color: 'var(--text-3)' }}>Эскалаций нет.</div>}
            <div className="space-y-1">
              {escalations.map(t => (
                <button key={t.id} type="button" className="w-full text-left rounded-lg px-2 py-1.5 hover:bg-[var(--surface-2)]" onClick={() => onDebug(t.id)}>
                  <div className="flex items-baseline gap-2">
                    <span className="num text-[13px] font-semibold">{t.id}</span>
                    <span className="text-[13px] truncate" style={{ color: 'var(--text-2)' }}>{t.escalation?.message}</span>
                    <ArrowUpRight className="w-3.5 h-3.5 ml-auto" />
                  </div>
                </button>
              ))}
            </div>
          </Panel>
        </div>

        <Panel title="Вызовы по состояниям" icon={<Wrench className="w-4 h-4" />}>
          <div className="grid gap-3 md:grid-cols-3">
            {([['QUEUED', 'Ждут бригаду'], ['DISPATCHED', 'В пути'], ['WORKING', 'На борту']] as const).map(([s, label]) => (
              <div key={s} className="min-w-0">
                <div className="ui-label mb-1">{label} · {byStatus(s).length}</div>
                <div className="space-y-1">
                  {byStatus(s).length === 0 && <div className="text-[13px]" style={{ color: 'var(--text-3)' }}>Нет</div>}
                  {byStatus(s).map(t => <TaskButton key={t.id} task={t} onClick={() => goMap(t.id)} />)}
                </div>
              </div>
            ))}
          </div>
        </Panel>
      </div>

      <div className="space-y-3 min-w-0">
        <Panel title="Люди" icon={<Users className="w-4 h-4" />} right={<button className="ui-btn ui-btn-sm" onClick={() => goMap()}>На карту</button>}>
          <div className="grid grid-cols-3 gap-x-3 gap-y-3">
            <Stat value={free.length} label="свободны" tone="ok" />
            <Stat value={transit.length} label="в пути" />
            <Stat value={onBoard.length} label="на борту" />
            <Stat value={noReply.length} label="не отвечают" tone={noReply.length ? 'warn' : undefined} />
            <Stat value={gpsLost.length} label="GPS потерян" tone={gpsLost.length ? 'warn' : undefined} />
            <Stat value={phoneOffline.length} label="телефон не в сети" />
          </div>
          <div className="mt-3 space-y-1">
            {workers.filter(w => w.awaitingAck).slice(0, 5).map(w => (
              <div key={w.id} className="flex items-center gap-2 text-[13px]" style={{ color: 'var(--warn)' }}>
                <PhoneOff className="w-3.5 h-3.5" />
                <span className="truncate">{w.name}</span>
                <span className="ml-auto num">{w.currentTaskId ?? '—'}</span>
              </div>
            ))}
            {gpsLost.slice(0, 4).map(w => (
              <div key={w.id} className="flex items-center gap-2 text-[13px]" style={{ color: 'var(--text-3)' }}>
                <MapPin className="w-3.5 h-3.5" />
                <span className="truncate">GPS: {w.name}</span>
                <span className="ml-auto">по маршруту</span>
              </div>
            ))}
          </div>
        </Panel>

        <Panel title="Транспорт и детали" icon={<Car className="w-4 h-4" />}>
          <div className="grid grid-cols-2 gap-2">
            <Stat value={`${roster.filter(v => !v.holderId).length}/${roster.length}`} label="машин свободно" />
            <Stat value={couriers?.filter(c => c.status === 'IDLE').length ?? 0} label="шаттлов на складах" />
            <Stat value={partsWaiting.length} label="вызовов ждут деталь" tone={partsWaiting.length ? 'warn' : undefined} />
            <Stat value={gse.reduce((n, g) => n + g.free, 0)} label="спецтехники свободно" />
          </div>
          <div className="mt-2 space-y-1 max-h-48 overflow-y-auto">
            {gse.map(g => (
              <div key={g.kind} className="flex items-center gap-2 text-[13px]">
                <span className="truncate" style={{ color: 'var(--text-2)' }}>{VEHICLE_KIND_LABELS[g.kind]}</span>
                <span className="num ml-auto" style={{ color: g.free === 0 ? 'var(--danger)' : 'var(--text-3)' }}>{g.free} из {g.total}</span>
              </div>
            ))}
            {(couriers ?? []).map(c => (
              <div key={c.id} className="flex items-center gap-2 text-[13px]">
                <Package className="w-3 h-3" style={{ color: 'var(--text-3)' }} />
                <span className="truncate">{c.label.replace(/^шаттл /, '')}</span>
                <span className="ml-auto truncate" style={{ color: 'var(--text-3)' }}>{courierStatusText(c, tasks)}</span>
              </div>
            ))}
            {partsWaiting.map(t => (
              <div key={t.id} className="flex items-center gap-2 text-[13px]">
                <Package className="w-3 h-3" style={{ color: 'var(--warn)' }} />
                <span className="num">{t.id}</span>
                <span className="truncate">{t.partPlan?.partName}</span>
                <span className="ml-auto" style={{ color: 'var(--text-3)' }}>{t.partPlan?.explanation}</span>
              </div>
            ))}
          </div>
        </Panel>

        <Panel title="Аномалии" icon={<AlertTriangle className="w-4 h-4" />} tone={anomalies.length ? 'warn' : undefined} right={<span className="text-[13px]" style={{ color: 'var(--text-3)' }}>{formatSimClock(simClockSec, state.shiftStartHour)}</span>}>
          {anomalies.length === 0 && <div className="text-[13px]" style={{ color: 'var(--text-3)' }}>По текущим данным аномалий нет.</div>}
          <div className="space-y-1.5 max-h-56 overflow-y-auto">
            {anomalies.slice(0, 8).map(a => (
              <button key={a.id} type="button" className="w-full text-left rounded-lg px-2 py-1.5 hover:bg-[var(--surface-2)]" onClick={() => a.taskId ? goMap(a.taskId) : a.workerId ? goMap(undefined, a.workerId) : undefined}>
                <div className="text-[13px] font-medium" style={{ color: a.tone === 'danger' ? 'var(--danger)' : 'var(--warn)' }}>{a.title}</div>
                <div className="text-[13px]" style={{ color: 'var(--text-3)' }}>{a.detail}</div>
                {a.action && <div className="text-[13px] mt-0.5" style={{ color: 'var(--text-2)' }}>{a.action}</div>}
              </button>
            ))}
          </div>
        </Panel>
      </div>
    </div>
  );
};

export default MonitorTab;
