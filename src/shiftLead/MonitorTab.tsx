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

const Card: React.FC<{ title: string; icon?: React.ReactNode; right?: React.ReactNode; children: React.ReactNode; tone?: 'danger' | 'warn' }> = ({ title, icon, right, children, tone }) => (
  <section className="ui-card p-3 min-w-0" style={tone ? { borderColor: tone === 'danger' ? 'var(--danger)' : 'var(--warn)' } : undefined}>
    <div className="flex items-center gap-2 mb-2">
      <span style={{ color: tone === 'danger' ? 'var(--danger)' : tone === 'warn' ? 'var(--warn)' : 'var(--text-2)' }}>{icon}</span>
      <h2 className="text-[12px] font-semibold uppercase tracking-wide flex-1" style={{ color: 'var(--text-2)' }}>{title}</h2>
      {right}
    </div>
    {children}
  </section>
);

const Stat: React.FC<{ value: React.ReactNode; label: string; tone?: 'danger' | 'warn' | 'ok' }> = ({ value, label, tone }) => (
  <div className="min-w-0">
    <div className="num text-[24px] font-bold leading-none" style={{ color: tone === 'danger' ? 'var(--danger)' : tone === 'warn' ? 'var(--warn)' : tone === 'ok' ? 'var(--ok)' : 'var(--text)' }}>{value}</div>
    <div className="text-[11.5px] mt-1" style={{ color: 'var(--text-3)' }}>{label}</div>
  </div>
);

const TaskButton: React.FC<{ task: OtoTask; onClick: () => void }> = ({ task, onClick }) => (
  <button type="button" className="w-full text-left rounded-lg px-2 py-1.5 hover:bg-[var(--surface-2)]" onClick={onClick} title="Открыть вызов на карте">
    <div className="flex items-baseline gap-2">
      <span className="num text-[12px] font-semibold">{task.id}</span>
      <span className="ui-tag num">{shortStand(task.standLabel)}</span>
      {task.priority !== 'ROUTINE' && <span className={`ui-tag ${task.priority === 'AOG' ? 'ui-tag-danger' : 'ui-tag-warn'}`}>{task.priority}</span>}
      <span className="ml-auto text-[11px]" style={{ color: 'var(--text-3)' }}>{TASK_STATUS_LABEL[task.status] ?? task.status}</span>
    </div>
    <div className="text-[12px] truncate mt-0.5" style={{ color: 'var(--text-2)' }}>{task.defectLabel || task.categoryLabel}</div>
  </button>
);

const WorkerButton: React.FC<{ worker: Worker; onClick?: () => void }> = ({ worker, onClick }) => (
  <button type="button" className="w-full text-left rounded-lg px-2 py-1.5 hover:bg-[var(--surface-2)]" onClick={onClick} title="Показать на карте">
    <div className="flex items-baseline gap-1.5">
      <span className="text-[12.5px] font-medium truncate">{worker.name}</span>
      <span className="ui-tag num">{worker.categoryCode}</span>
      <span className="ml-auto text-[11px] num" style={{ color: worker.awaitingAck ? 'var(--warn)' : 'var(--text-3)' }}>{worker.status}</span>
    </div>
    <div className="text-[11px] truncate" style={{ color: 'var(--text-3)' }}>{worker.position || worker.id}</div>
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
    <div className="grid gap-3" style={{ gridTemplateColumns: 'minmax(0, 1.45fr) minmax(320px, 1fr)' }}>
      <div className="space-y-3 min-w-0">
        <Card title="Смена сейчас" icon={<Clock className="w-4 h-4" />}>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-x-4 gap-y-3">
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

        <div className="grid gap-3 lg:grid-cols-2 min-w-0">
          <Card title={`AOG · ${aog.length}`} icon={<AlertTriangle className="w-4 h-4" />} tone={aog.length > 0 ? 'danger' : undefined}>
            {aog.length === 0 && <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>AOG нет. Диспетчер объявляет AOG сам — кабинет только показывает.</div>}
            <div className="space-y-1">
              {aog.map(t => <TaskButton key={t.id} task={t} onClick={() => goMap(t.id)} />)}
            </div>
          </Card>

          <Card title={`Риск норматива · ${risks.length}`} icon={<Clock className="w-4 h-4" />} tone={risks.length > 0 ? 'danger' : undefined}>
            {risks.length === 0 && <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>Все открытые вызовы успевают в норму.</div>}
            <div className="space-y-1">
              {risks.slice(0, 8).map(r => (
                <button key={r.taskId} type="button" className="w-full text-left rounded-lg px-2 py-1.5 hover:bg-[var(--surface-2)]" onClick={() => goMap(r.taskId)}>
                  <div className="flex items-baseline gap-2">
                    <span className="num text-[12px] font-semibold">{r.taskId}</span>
                    <span className="ui-tag num">{shortStand(r.standLabel)}</span>
                    <span className="ml-auto num text-[11.5px]" style={{ color: r.lateMin > 0 ? 'var(--danger)' : 'var(--warn)' }}>
                      {r.lateMin > 0 ? `опоздание ${fmtMin(r.lateMin)}` : `запас ${fmtMin(r.slaLeftMin)}`}
                    </span>
                  </div>
                  <div className="text-[11.5px] truncate" style={{ color: 'var(--text-3)' }}>{r.defectLabel}</div>
                </button>
              ))}
            </div>
          </Card>

          <Card title={`Сообщения извне · ${newRequests.length}`} icon={<Radio className="w-4 h-4" />} tone={newRequests.length > 0 ? 'warn' : undefined}>
            {newRequests.length === 0 && <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>Новых сообщений нет.</div>}
            <div className="space-y-1.5">
              {newRequests.map(r => (
                <div key={r.id} className="rounded-lg px-2 py-1.5" style={{ background: 'var(--danger-soft)' }}>
                  <div className="flex items-baseline gap-2">
                    <span className="num text-[12px] font-semibold">{r.id}</span>
                    <span className="ui-tag num">{shortStand(r.standLabel)}</span>
                    <span className="ml-auto text-[11px]" style={{ color: 'var(--text-3)' }}>{r.source}</span>
                  </div>
                  <div className="text-[12px] mt-0.5">{r.text}</div>
                  <button type="button" className="ui-btn ui-btn-sm mt-1.5" onClick={() => goMap(undefined)}>Открыть карту</button>
                </div>
              ))}
            </div>
          </Card>

          <Card title={`Ждут разбора · ${escalations.length}`} icon={<Wrench className="w-4 h-4" />} tone={escalations.length > 0 ? 'warn' : undefined}>
            {escalations.length === 0 && <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>Эскалаций нет.</div>}
            <div className="space-y-1">
              {escalations.map(t => (
                <button key={t.id} type="button" className="w-full text-left rounded-lg px-2 py-1.5 hover:bg-[var(--surface-2)]" onClick={() => onDebug(t.id)}>
                  <div className="flex items-baseline gap-2">
                    <span className="num text-[12px] font-semibold">{t.id}</span>
                    <span className="text-[11.5px] truncate" style={{ color: 'var(--text-2)' }}>{t.escalation?.message}</span>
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
                  {byStatus(s).length === 0 && <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>Нет</div>}
                  {byStatus(s).map(t => <TaskButton key={t.id} task={t} onClick={() => goMap(t.id)} />)}
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <div className="space-y-3 min-w-0">
        <Card title="Люди" icon={<Users className="w-4 h-4" />} right={<button className="ui-btn ui-btn-sm" onClick={() => goMap()}>На карту</button>}>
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
              <div key={w.id} className="flex items-center gap-2 text-[12px]" style={{ color: 'var(--warn)' }}>
                <PhoneOff className="w-3.5 h-3.5" />
                <span className="truncate">{w.name}</span>
                <span className="ml-auto num">{w.currentTaskId ?? '—'}</span>
              </div>
            ))}
            {gpsLost.slice(0, 4).map(w => (
              <div key={w.id} className="flex items-center gap-2 text-[12px]" style={{ color: 'var(--text-3)' }}>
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
              <div key={g.kind} className="flex items-center gap-2 text-[11.5px]">
                <span className="truncate" style={{ color: 'var(--text-2)' }}>{VEHICLE_KIND_LABELS[g.kind]}</span>
                <span className="num ml-auto" style={{ color: g.free === 0 ? 'var(--danger)' : 'var(--text-3)' }}>{g.free} из {g.total}</span>
              </div>
            ))}
            {(couriers ?? []).map(c => (
              <div key={c.id} className="flex items-center gap-2 text-[11.5px]">
                <Package className="w-3 h-3" style={{ color: 'var(--text-3)' }} />
                <span className="truncate">{c.label.replace(/^шаттл /, '')}</span>
                <span className="ml-auto truncate" style={{ color: 'var(--text-3)' }}>{courierStatusText(c, tasks)}</span>
              </div>
            ))}
            {partsWaiting.map(t => (
              <div key={t.id} className="flex items-center gap-2 text-[11.5px]">
                <Package className="w-3 h-3" style={{ color: 'var(--warn)' }} />
                <span className="num">{t.id}</span>
                <span className="truncate">{t.partPlan?.partName}</span>
                <span className="ml-auto" style={{ color: 'var(--text-3)' }}>{t.partPlan?.explanation}</span>
              </div>
            ))}
          </div>
        </Card>

        <Card title="Аномалии" icon={<AlertTriangle className="w-4 h-4" />} tone={anomalies.length ? 'warn' : undefined} right={<span className="text-[11px]" style={{ color: 'var(--text-3)' }}>{formatSimClock(simClockSec, state.shiftStartHour)}</span>}>
          {anomalies.length === 0 && <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>По текущим данным аномалий нет.</div>}
          <div className="space-y-1.5 max-h-56 overflow-y-auto">
            {anomalies.slice(0, 8).map(a => (
              <button key={a.id} type="button" className="w-full text-left rounded-lg px-2 py-1.5 hover:bg-[var(--surface-2)]" onClick={() => a.taskId ? goMap(a.taskId) : a.workerId ? goMap(undefined, a.workerId) : undefined}>
                <div className="text-[12px] font-medium" style={{ color: a.tone === 'danger' ? 'var(--danger)' : 'var(--warn)' }}>{a.title}</div>
                <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>{a.detail}</div>
                {a.action && <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-2)' }}>{a.action}</div>}
              </button>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
};

export default MonitorTab;
