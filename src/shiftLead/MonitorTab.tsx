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

const shortStand = (label: string) => label.replace(/^Стоянка\s*/i, '');
const fmtMin = (min: number) => `${Math.max(0, Math.round(min * 10) / 10).toString().replace('.', ',')} мин`;

const Card: React.FC<{
  title: string;
  icon?: React.ReactNode;
  right?: React.ReactNode;
  children: React.ReactNode;
  tone?: 'danger' | 'warn';
  className?: string;
}> = ({ title, icon, right, children, tone, className = '' }) => (
  <section
    className={`p-6 min-w-0 rounded-2xl border transition-all ${className}`}
    style={{
      background: 'var(--surface)',
      borderColor: tone === 'danger' ? 'var(--danger)' : tone === 'warn' ? 'var(--warn)' : 'var(--border)',
      boxShadow: tone === 'danger' ? '0 0 0 1px var(--danger), var(--shadow)' : tone === 'warn' ? '0 0 0 1px var(--warn), var(--shadow)' : 'var(--shadow)',
    }}
  >
    <div className="flex items-center gap-3 mb-4 pb-2.5 border-b" style={{ borderColor: 'var(--border)' }}>
      {icon && (
        <span
          className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
          style={{
            background: tone === 'danger' ? 'var(--danger-soft)' : tone === 'warn' ? 'var(--warn-soft)' : 'var(--surface-2)',
            color: tone === 'danger' ? 'var(--danger)' : tone === 'warn' ? 'var(--warn)' : 'var(--accent)',
          }}
        >
          {icon}
        </span>
      )}
      <h2 className="text-[15px] font-bold text-[var(--text)] tracking-tight flex-1">{title}</h2>
      {right}
    </div>
    {children}
  </section>
);

const Stat: React.FC<{ value: React.ReactNode; label: string; tone?: 'danger' | 'warn' | 'ok' }> = ({ value, label, tone }) => (
  <div
    className="min-w-0 p-4 rounded-xl border flex flex-col justify-between transition-all"
    style={{
      background: 'var(--surface-2)',
      borderColor: tone === 'danger' ? 'rgba(210, 52, 47, 0.35)' : tone === 'warn' ? 'rgba(183, 121, 31, 0.35)' : 'var(--border)',
    }}
  >
    <div
      className="num text-[34px] font-extrabold leading-none tracking-tight"
      style={{
        color: tone === 'danger' ? 'var(--danger)' : tone === 'warn' ? 'var(--warn)' : tone === 'ok' ? 'var(--ok)' : 'var(--text)',
      }}
    >
      {value}
    </div>
    <div className="text-[13px] font-medium mt-2 leading-snug" style={{ color: 'var(--text-2)' }}>
      {label}
    </div>
  </div>
);

const TaskButton: React.FC<{ task: OtoTask; onClick: () => void }> = ({ task, onClick }) => (
  <button
    type="button"
    className="w-full text-left rounded-xl p-3 border transition-all cursor-pointer hover:border-[var(--accent)]"
    style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}
    onClick={onClick}
    title="Открыть вызов на карте"
  >
    <div className="flex items-baseline gap-2.5">
      <span className="num text-[14px] font-bold text-[var(--text)]">{task.id}</span>
      <span className="ui-tag num">{shortStand(task.standLabel)}</span>
      {task.priority !== 'ROUTINE' && (
        <span className={`ui-tag ${task.priority === 'AOG' ? 'ui-tag-danger' : 'ui-tag-warn'}`}>
          {task.priority}
        </span>
      )}
      <span className="ml-auto text-[13px] font-medium" style={{ color: 'var(--text-3)' }}>
        {TASK_STATUS_LABEL[task.status] ?? task.status}
      </span>
    </div>
    <div className="text-[14px] truncate mt-1.5 font-medium" style={{ color: 'var(--text-2)' }}>
      {task.defectLabel || task.categoryLabel}
    </div>
  </button>
);

const WorkerButton: React.FC<{ worker: Worker; onClick?: () => void }> = ({ worker, onClick }) => (
  <button
    type="button"
    className="w-full text-left rounded-xl p-3 border transition-all cursor-pointer hover:border-[var(--accent)]"
    style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}
    onClick={onClick}
    title="Показать на карте"
  >
    <div className="flex items-baseline gap-2">
      <span className="text-[14px] font-semibold truncate text-[var(--text)]">{worker.name}</span>
      <span className="ui-tag num font-bold">{worker.categoryCode}</span>
      <span className="ml-auto text-[13px] num font-medium" style={{ color: worker.awaitingAck ? 'var(--warn)' : 'var(--text-3)' }}>
        {worker.status}
      </span>
    </div>
    <div className="text-[13px] truncate mt-1" style={{ color: 'var(--text-3)' }}>
      {worker.position || worker.id}
    </div>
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
    <div className="grid gap-6" style={{ gridTemplateColumns: 'minmax(0, 1.45fr) minmax(340px, 1fr)' }}>
      <div className="space-y-6 min-w-0">
        {/* 1. Сводные оперативные показатели смены */}
        <Card title="Смена сейчас" icon={<Clock className="w-5 h-5" />}>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Stat value={open.length} label="открытых вызовов" />
            <Stat value={byStatus('QUEUED').length} label="ждут бригаду" tone={byStatus('QUEUED').length > 0 ? 'warn' : undefined} />
            <Stat value={byStatus('DISPATCHED').length} label="бригады в пути" />
            <Stat value={byStatus('WORKING').length} label="работы у борта" />
            <Stat value={aog.length} label="AOG" tone={aog.length > 0 ? 'danger' : 'ok'} />
            <Stat value={risks.length} label="рисков по нормативу" tone={risks.length > 0 ? 'danger' : 'ok'} />
            <Stat value={newRequests.length} label="сообщений ждут разбора" tone={newRequests.length > 0 ? 'warn' : undefined} />
            <Stat value={anomalies.length} label="аномалий" tone={anomalies.length > 0 ? 'warn' : 'ok'} />
          </div>
        </Card>

        {/* 2. Графическая аналитика: Динамика SLA и утилизация */}
        <div className="grid gap-6 lg:grid-cols-2 min-w-0">
          {/* График динамики соблюдения норматива SLA (≤ 15 мин) */}
          <Card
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
                const onTime = inSlice.filter(t => t.withinSla || (t.maxEtaMinutes ?? 0) <= 15).length;
                const sla = count > 0 ? Math.round((onTime / count) * 100) : 100;
                return { hour: h + 1, count, onTime, sla };
              });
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

              const slaPoints = slices.map((s, i) => `${getX(i)},${getYSla(s.sla)}`).join(' ');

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
                      <polyline
                        fill="none"
                        stroke="var(--ok)"
                        strokeWidth={2}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        points={slaPoints}
                      />
                      {slices.map((s, i) => (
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
                    <span className="num font-bold" style={{ color: 'var(--ok)' }}>
                      {tasks.length > 0
                        ? `${Math.round((tasks.filter(t => t.withinSla || (t.maxEtaMinutes ?? 0) <= 15).length / tasks.length) * 100)}%`
                        : '100%'}
                    </span>
                  </div>
                </div>
              );
            })()}
          </Card>

          {/* Гистограмма распределения времени прибытия (ETA) */}
          <Card title="Распределение времени прибытия (ETA)" icon={<Clock className="w-4 h-4" />}>
            {(() => {
              const withEta = tasks.filter(t => (t.maxEtaMinutes ?? 0) > 0 || t.status !== 'QUEUED');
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
          </Card>
        </div>

        {/* 3. Инфографика: Загрузка квалификаций B1 / B2 / Cat A */}
        <Card title="Баланс квалификаций и утилизация смены" icon={<Users className="w-4 h-4" />}>
          <div className="grid gap-3 md:grid-cols-3">
            {(['B1', 'B2', 'A'] as const).map(cat => {
              const catWorkers = workers.filter(w => !w.offShift && w.categoryCode === cat);
              const total = catWorkers.length;
              const working = catWorkers.filter(w => w.status === 'WORKING_ON_SITE').length;
              const transitCat = catWorkers.filter(w => w.status === 'IN_TRANSIT' || w.status === 'BOARDING_VEHICLE').length;
              const freeCat = catWorkers.filter(w => w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING').length;
              const busy = working + transitCat;
              const utilPct = total > 0 ? Math.round((busy / total) * 100) : 0;

              const title = cat === 'B1' ? 'B1 · Планер и ДУ' : cat === 'B2' ? 'B2 · Авионика' : 'Cat A · Линейные техники';

              return (
                <div key={cat} className="p-2.5 rounded-lg border space-y-2" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
                  <div className="flex items-center justify-between">
                    <span className="text-[14px] font-bold">{title}</span>
                    <span className="ui-tag num font-bold" style={{ color: utilPct >= 80 ? 'var(--danger)' : utilPct >= 50 ? 'var(--warn)' : 'var(--ok)' }}>
                      {utilPct}%
                    </span>
                  </div>
                  <div className="flex items-baseline gap-1 text-[28px] font-bold num">
                    <span>{busy}</span>
                    <span className="text-[14px] font-normal" style={{ color: 'var(--text-3)' }}>из {total} заняты</span>
                  </div>
                  {/* Прогресс-бар с сегментами */}
                  <div className="w-full h-2 rounded-full overflow-hidden flex" style={{ background: 'var(--surface-3)' }}>
                    {total > 0 && (
                      <>
                        <div style={{ width: `${(working / total) * 100}%`, background: 'var(--st-work)' }} title={`На борту: ${working}`} />
                        <div style={{ width: `${(transitCat / total) * 100}%`, background: 'var(--st-transit)' }} title={`В пути: ${transitCat}`} />
                        <div style={{ width: `${(freeCat / total) * 100}%`, background: 'var(--st-free)' }} title={`Свободны: ${freeCat}`} />
                      </>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-1 text-[13px] pt-1" style={{ color: 'var(--text-3)' }}>
                    <div>Свободно: <b className="num" style={{ color: 'var(--ok)' }}>{freeCat}</b></div>
                    <div>В пути: <b className="num" style={{ color: 'var(--text-2)' }}>{transitCat}</b></div>
                    <div>У борта: <b className="num" style={{ color: 'var(--text-2)' }}>{working}</b></div>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>

        <div className="grid gap-3 lg:grid-cols-2 min-w-0">
          <Card title={`AOG · ${aog.length}`} icon={<AlertTriangle className="w-4 h-4" />} tone={aog.length > 0 ? 'danger' : undefined}>
            {aog.length === 0 && <div className="text-[14px]" style={{ color: 'var(--text-3)' }}>AOG нет. Диспетчер объявляет AOG сам — кабинет только показывает.</div>}
            <div className="space-y-1">
              {aog.map(t => <TaskButton key={t.id} task={t} onClick={() => goMap(t.id)} />)}
            </div>
          </Card>

          <Card title={`Риск норматива · ${risks.length}`} icon={<Clock className="w-4 h-4" />} tone={risks.length > 0 ? 'danger' : undefined}>
            {risks.length === 0 && <div className="text-[14px]" style={{ color: 'var(--text-3)' }}>Все открытые вызовы успевают в норму.</div>}
            <div className="space-y-1">
              {risks.slice(0, 8).map(r => (
                <button key={r.taskId} type="button" className="w-full text-left rounded-lg px-2 py-1.5 hover:bg-[var(--surface-2)]" onClick={() => goMap(r.taskId)}>
                  <div className="flex items-baseline gap-2">
                    <span className="num text-[14px] font-semibold">{r.taskId}</span>
                    <span className="ui-tag num">{shortStand(r.standLabel)}</span>
                    <span className="ml-auto num text-[13px]" style={{ color: r.lateMin > 0 ? 'var(--danger)' : 'var(--warn)' }}>
                      {r.lateMin > 0 ? `опоздание ${fmtMin(r.lateMin)}` : `запас ${fmtMin(r.slaLeftMin)}`}
                    </span>
                  </div>
                  <div className="text-[13px] truncate" style={{ color: 'var(--text-3)' }}>{r.defectLabel}</div>
                </button>
              ))}
            </div>
          </Card>

          <Card title={`Сообщения извне · ${newRequests.length}`} icon={<Radio className="w-4 h-4" />} tone={newRequests.length > 0 ? 'warn' : undefined}>
            {newRequests.length === 0 && <div className="text-[14px]" style={{ color: 'var(--text-3)' }}>Новых сообщений нет.</div>}
            <div className="space-y-1.5">
              {newRequests.map(r => (
                <div key={r.id} className="rounded-lg px-2 py-1.5" style={{ background: 'var(--danger-soft)' }}>
                  <div className="flex items-baseline gap-2">
                    <span className="num text-[14px] font-semibold">{r.id}</span>
                    <span className="ui-tag num">{shortStand(r.standLabel)}</span>
                    <span className="ml-auto text-[13px]" style={{ color: 'var(--text-3)' }}>{r.source}</span>
                  </div>
                  <div className="text-[14px] mt-0.5">{r.text}</div>
                  <button type="button" className="ui-btn ui-btn-sm mt-1.5" onClick={() => goMap(undefined)}>Открыть карту</button>
                </div>
              ))}
            </div>
          </Card>

          <Card title={`Ждут разбора · ${escalations.length}`} icon={<Wrench className="w-4 h-4" />} tone={escalations.length > 0 ? 'warn' : undefined}>
            {escalations.length === 0 && <div className="text-[14px]" style={{ color: 'var(--text-3)' }}>Эскалаций нет.</div>}
            <div className="space-y-1">
              {escalations.map(t => (
                <button key={t.id} type="button" className="w-full text-left rounded-lg px-2 py-1.5 hover:bg-[var(--surface-2)]" onClick={() => onDebug(t.id)}>
                  <div className="flex items-baseline gap-2">
                    <span className="num text-[14px] font-semibold">{t.id}</span>
                    <span className="text-[13px] truncate" style={{ color: 'var(--text-2)' }}>{t.escalation?.message}</span>
                    <ArrowUpRight className="w-3.5 h-3.5 ml-auto" />
                  </div>
                </button>
              ))}
            </div>
          </Card>
        </div>

        <Card title="Вызовы по состояниям" icon={<Wrench className="w-4 h-4" />}>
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
        </Card>
      </div>

      <div className="space-y-6 min-w-0">
        <Card title="Люди" icon={<Users className="w-5 h-5" />} right={<button className="ui-btn" style={{ height: 32, padding: '0 12px', fontSize: 13, borderRadius: 8 }} onClick={() => goMap()}>На карту</button>}>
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
              <div key={w.id} className="flex items-center gap-2 text-[14px]" style={{ color: 'var(--warn)' }}>
                <PhoneOff className="w-3.5 h-3.5" />
                <span className="truncate">{w.name}</span>
                <span className="ml-auto num">{w.currentTaskId ?? '—'}</span>
              </div>
            ))}
            {gpsLost.slice(0, 4).map(w => (
              <div key={w.id} className="flex items-center gap-2 text-[14px]" style={{ color: 'var(--text-3)' }}>
                <MapPin className="w-3.5 h-3.5" />
                <span className="truncate">GPS: {w.name}</span>
                <span className="ml-auto">по маршруту</span>
              </div>
            ))}
          </div>
        </Card>

        <Card title="Транспорт и детали" icon={<Car className="w-4 h-4" />}>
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
        </Card>

        <Card title="Аномалии" icon={<AlertTriangle className="w-4 h-4" />} tone={anomalies.length ? 'warn' : undefined} right={<span className="text-[13px]" style={{ color: 'var(--text-3)' }}>{formatSimClock(simClockSec, state.shiftStartHour)}</span>}>
          {anomalies.length === 0 && <div className="text-[14px]" style={{ color: 'var(--text-3)' }}>По текущим данным аномалий нет.</div>}
          <div className="space-y-1.5 max-h-56 overflow-y-auto">
            {anomalies.slice(0, 8).map(a => (
              <button key={a.id} type="button" className="w-full text-left rounded-lg px-2 py-1.5 hover:bg-[var(--surface-2)]" onClick={() => a.taskId ? goMap(a.taskId) : a.workerId ? goMap(undefined, a.workerId) : undefined}>
                <div className="text-[14px] font-medium" style={{ color: a.tone === 'danger' ? 'var(--danger)' : 'var(--warn)' }}>{a.title}</div>
                <div className="text-[13px]" style={{ color: 'var(--text-3)' }}>{a.detail}</div>
                {a.action && <div className="text-[13px] mt-0.5" style={{ color: 'var(--text-2)' }}>{a.action}</div>}
              </button>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
};

export default MonitorTab;
