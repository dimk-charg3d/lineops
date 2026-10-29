/**
 * ============================================================================
 * РАБОЧАЯ ПАНЕЛЬ ДИСПЕТЧЕРА (RIGHT PANEL)
 * ----------------------------------------------------------------------------
 * Три вкладки — три вопроса диспетчера:
 *   «Вызовы»      — что сейчас происходит: очередь, бригады в пути и на борту,
 *                   запас по регламенту 15 минут, обоснование каждого назначения.
 *   «Новый вызов» — зафиксировать вызов экипажа: стоянка + неисправность.
 *                   Предложение считает то же ядро, что и реальное назначение.
 *   «Смена»       — кто где: статус, квалификация и транспорт каждого сотрудника,
 *                   остаток машин на автопарках, дефицит квалификаций.
 * ============================================================================
 */

import { canServe } from '../core/qualification';
import { buildEscalation, ESCALATION_TITLE } from '../core/escalation';
import { Role, can, deniedReason } from '../core/roles';
import { explainCandidates } from '../services/candidateExplain';
import React, { useEffect, useMemo, useState } from 'react';
import { OtoTask, TaskCrewMember, Worker, Stand, CrewNotification, DispatchStat, CategoryCode, TaskPriority, PartPlan } from '../types';
import { CrewRequirement, getFaultById, getFaultsBySystem, filterFaults, FAULT_CATALOG, FAULT_SYSTEMS, ATA_CHAPTER_NAMES, MEL_INTERVAL_LABEL, VEHICLE_KIND_LABELS } from '../constants';
import type { FaultType } from '../constants';
import { buildPredictiveLoadInsights, getVehiclePool, gseSummary } from '../services';
import { calculateTaskTransitProgressPct, formatCompletedTaskDuration } from '../utils';
import { formatSimClock } from '../utils/time';
import { WORKER_STATUS, CATEGORY_NAME } from '../utils/workerStatus';
import { phoneFor, employeePageUrl } from '../utils/contact';
import { Courier, courierStatusText } from '../services/partsLogistics';
import { buildCallTask } from '../services/callFactory';
import { simulatedWorkSec } from '../services/regulation';
import { ChevronDown, ChevronRight, Send, MessageSquare, X, Car, Footprints, AlertTriangle, CheckCircle2, Pencil, UserMinus, ExternalLink } from 'lucide-react';

export type PanelTab = 'CALLS' | 'NEW' | 'SHIFT';

interface RightPanelProps {
  /** Шаттлы ЗИП смены */
  couriers?: Courier[];
  tab: PanelTab;
  onTabChange: (tab: PanelTab) => void;
  selectedStandId: string | null;
  onSelectStand: (standId: string) => void;
  stands: Stand[];
  workers: Worker[];
  tasks: OtoTask[];
  dispatchStats: DispatchStat[];
  crewNotifications: CrewNotification[];
  simClockSec: number;
  onLaunchTask: (task: OtoTask) => void;
  onTriggerSlaAlert: (task: OtoTask) => void;
  onManualAssign: (taskId: string, workerId: string) => void;
  /** Отмена вызова с причиной: её видят инженер, журнал ТО и диаграмма Ганта */
  onCancelTask: (taskId: string, reason?: string) => void;
  /** Снять исполнителя с вызова (бригада в пути) с причиной */
  onUnassign: (taskId: string, workerId: string, reason: string) => void;
  /** Приоритет вызова в обе стороны; пересчёт очереди и назначений делает ядро */
  onSetPriority: (taskId: string, priority: TaskPriority) => void;
  role: Role;
  onOpenPhone: (workerId: string) => void;
  onEditWorker: (worker: Worker) => void;
  onRunScenario: (scenarioId: string) => void;
  activeScenarioName: string;
  /** Предложение ядра назначения для черновика заявки (без изменения состояния) */
  previewDispatch: (task: OtoTask) => { crew: TaskCrewMember[]; waitingReason?: string; partPlan?: PartPlan };
}

const SLA_LIMIT = 15.0;

/** Сколько рядов стоянок видно сразу; остальные раскрываются списком */
const STAND_ROWS = 3;
const STAND_COLS = 5;

/** Частые причины отмены: выбираются одним нажатием, чтобы подтверждение не замедляло работу */
const CANCEL_REASONS = ['ложный вызов', 'устранено экипажем', 'борт переставили', 'ошибка диспетчера'];

const PRIORITY_LABEL: Record<TaskPriority, string> = { AOG: 'AOG', URGENT: 'Срочный', ROUTINE: 'Плановый' };
const PRIORITY_TAG: Record<TaskPriority, string> = { AOG: 'ui-tag-danger', URGENT: 'ui-tag-warn', ROUTINE: '' };
const PRIORITY_RANK: Record<TaskPriority, number> = { AOG: 0, URGENT: 1, ROUTINE: 2 };


const shortStand = (label: string) => label.replace(/^Стоянка\s*/i, '');
const shortAircraft = (type: string) => type.split(' (')[0];
const cleanLabel = (label: string) => label.replace(/^[^\p{L}\p{N}]+/u, '').trim();
const fmtMin = (m: number) => `${(Math.round(m * 10) / 10).toFixed(1)} мин`;
/** Состав бригады словами: «2 механика + техник» вместо «2×B1 + A» */
const CREW_WORDS: Record<string, [string, string, string]> = {
  B1: ['механик', 'механика', 'механиков'],
  B2: ['авионик', 'авионика', 'авиоников'],
  A: ['техник', 'техника', 'техников']
};
const plural = (n: number, [one, few, many]: [string, string, string]) =>
  n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many;
const crewText = (reqs: CrewRequirement[]) => reqs.map(r => {
  const words = CREW_WORDS[r.categoryCode];
  if (!words) return r.count > 1 ? `${r.count}×${r.categoryCode}` : r.categoryCode;
  return r.count > 1 ? `${r.count} ${plural(r.count, words)}` : words[0];
}).join(' + ');
const crewCodes = (reqs: CrewRequirement[]) => reqs.map(r => (r.count > 1 ? `${r.count}×${r.categoryCode}` : r.categoryCode)).join(' + ');
const PRIORITY_HINT: Record<TaskPriority, string> = {
  AOG: 'Вылет невозможен, отложить нельзя — вызов вне очереди',
  URGENT: 'Устранить до вылета или отложить по MEL',
  ROUTINE: 'На вылет не влияет'
};

const VehicleIcon: React.FC<{ member: TaskCrewMember }> = ({ member }) =>
  member.vehicle === 'APRON_VEHICLE' || member.viaParkingId
    ? <Car className="w-3.5 h-3.5 shrink-0" />
    : <Footprints className="w-3.5 h-3.5 shrink-0" />;

/** Причины снятия исполнителя с вызова (попадают в карточку вызова) */
const UNASSIGN_REASONS = [
  'не выходит на связь',
  'неисправна машина',
  'нужен на другом вызове',
  'другая причина'
];

export const RightPanel = React.memo<RightPanelProps>(({
  couriers = [],
  tab,
  onTabChange,
  selectedStandId,
  onSelectStand,
  stands,
  workers,
  tasks,
  dispatchStats,
  crewNotifications,
  simClockSec,
  onLaunchTask,
  onTriggerSlaAlert,
  onManualAssign,
  onCancelTask,
  onUnassign,
  onSetPriority,
  role,
  onOpenPhone,
  onEditWorker,
  onRunScenario,
  activeScenarioName,
  previewDispatch
}) => {
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);
  const [cancelAsk, setCancelAsk] = useState<string | null>(null);
  const [manualWorkerByTask, setManualWorkerByTask] = useState<Record<string, string>>({});
  const [unassignTarget, setUnassignTarget] = useState<{ taskId: string; workerId: string } | null>(null);
  const [unassignReason, setUnassignReason] = useState<string>(UNASSIGN_REASONS[0]);
  const [faultId, setFaultId] = useState<string>('');
  const [systemId, setSystemId] = useState<string>('');
  const [faultQuery, setFaultQuery] = useState('');
  // Стоянки: на виду три ряда, остальные в выпадающем списке с поиском
  const [standsOpen, setStandsOpen] = useState(false);
  const [standQuery, setStandQuery] = useState('');
  // Нужна ли деталь со склада: null — по умолчанию для неисправности, иначе выбор диспетчера
  const [needPartChoice, setNeedPartChoice] = useState<boolean | null>(null);
  useEffect(() => { setNeedPartChoice(null); }, [faultId]);
  // AOG объявляет диспетчер галочкой; справочник его не включает
  const [aog, setAog] = useState(false);
  useEffect(() => { setAog(false); }, [faultId]);
  const [shiftFilter, setShiftFilter] = useState<'ALL' | CategoryCode>('ALL');
  const [explainOpen, setExplainOpen] = useState<{ rejected: boolean; busy: boolean; off: boolean }>({ rejected: false, busy: false, off: false });

  const workerById = useMemo(() => new Map(workers.map(w => [w.id, w])), [workers]);
  const currentStand = stands.find(s => s.id === selectedStandId) || stands[0];
  const selectedFault = faultId ? getFaultById(faultId) : undefined;
  const searchResults = useMemo(() => filterFaults(faultQuery).slice(0, 40), [faultQuery]);
  const defaultPartName = selectedFault?.part?.name;
  const needPart = needPartChoice ?? !!defaultPartName;
  const partName = defaultPartName ?? 'сменный блок (LRU)';

  const queued = useMemo(
    () => tasks.filter(t => t.status === 'QUEUED').sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]),
    [tasks]
  );
  const active = useMemo(() => tasks.filter(t => t.status === 'DISPATCHED' || t.status === 'WORKING'), [tasks]);
  const completed = useMemo(() => tasks.filter(t => t.status === 'COMPLETED'), [tasks]);
  const selectedStandOpenCalls = useMemo(() => tasks.filter(t => t.status !== 'COMPLETED' && t.standId === selectedStandId).length, [tasks, selectedStandId]);

  // Раскрываем карточку вызова, когда диспетчер выбрал его стоянку на карте
  const taskIdsKey = tasks.map(t => t.id).join('|');
  useEffect(() => {
    const onStand = tasks.find(t => t.status !== 'COMPLETED' && t.standId === selectedStandId);
    if (onStand) setExpandedTaskId(onStand.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedStandId, taskIdsKey]);

  const buildDraft = (id: string): OtoTask | null =>
    currentStand && faultId ? buildCallTask({ id, stand: currentStand, faultId, needPart, partName, aog }) : null;

  // Предложение считает то же ядро назначения, что и реальная отправка
  const preview = useMemo(() => {
    if (tab !== 'NEW') return null;
    const draft = buildDraft('DRAFT');
    return draft ? previewDispatch(draft) : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, faultId, needPart, aog, currentStand?.id, taskIdsKey, workers.length, Math.floor(simClockSec / 2), previewDispatch]);

  const previewCrew = preview?.crew || [];
  const previewEta = previewCrew.length ? Math.max(...previewCrew.map(m => m.etaMinutes)) : 0;
  const previewWithinSla = previewCrew.length > 0 && previewEta <= SLA_LIMIT;

  // Объяснение отбора: кого и почему система не предложила (по основной категории неисправности)
  const explanation = useMemo(() => {
    if (tab !== 'NEW' || !selectedFault || !currentStand) return null;
    return explainCandidates({
      catCode: selectedFault.category,
      stand: currentStand,
      workers,
      tasks,
      simClockSec
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, faultId, currentStand?.id, workers, taskIdsKey, Math.floor(simClockSec / 2)]);

  const handleLaunch = () => {
    const task = buildDraft(`TASK-${Date.now().toString().slice(-5)}`);
    if (!task) return;
    task.maxEtaMinutes = previewEta;
    task.withinSla = previewWithinSla || previewCrew.length === 0;
    // Если регламент недостижим или допущенных нет — фиксируем эскалацию начальнику смены
    task.escalation = buildEscalation({
      slaLimitMinutes: SLA_LIMIT,
      bestEtaMinutes: previewCrew.length ? previewEta : null,
      busyQualified: explanation?.busyQualified.length ?? 0,
      notQualified: explanation?.rejected.length ?? 0
    }) ?? undefined;
    if (previewCrew.length > 0 && !previewWithinSla) {
      onTriggerSlaAlert(task);
    } else {
      onLaunchTask(task);
      setExpandedTaskId(task.id);
    }
    setFaultId('');
    setFaultQuery('');
    onTabChange('CALLS');
  };

  // Строка каталога: название, глава ATA, приоритет, бригада; у выбранной — подробности
  const renderFaultRow = (f: FaultType) => {
    const isSel = f.id === faultId;
    return (
      <button
        key={f.id}
        type="button"
        onClick={() => setFaultId(isSel ? '' : f.id)}
        className="w-full text-left p-2 rounded-lg border cursor-pointer transition-colors"
        style={isSel ? { borderColor: 'var(--accent)', background: 'var(--accent-soft)' } : { background: 'var(--surface-2)', borderColor: 'var(--border)' }}
        aria-pressed={isSel}
      >
        <div className="flex items-center gap-1.5">
          <span className="text-[12.5px] font-medium flex-1 min-w-0 truncate" title={f.name}>{f.name}</span>
          <span className="ui-tag num shrink-0" title={ATA_CHAPTER_NAMES[f.ata]}>ATA {f.ata}</span>
          {f.priority !== 'URGENT' && (
            <span className="ui-tag shrink-0" title={f.priority === 'AOG' ? 'Часто приводит к AOG: галочку ставит диспетчер' : PRIORITY_HINT[f.priority]}>{f.priority === 'AOG' ? 'часто AOG' : f.priority}</span>
          )}
          <span className="ui-tag num shrink-0" title={`Бригада: ${crewText(f.requiredCrew)}`}>{crewCodes(f.requiredCrew)}</span>
        </div>
        {isSel && (
          <div className="mt-1.5 text-[11.5px] leading-snug space-y-0.5" style={{ color: 'var(--text-2)' }}>
            <div>Бригада: {crewText(f.requiredCrew)} · {f.specialization}</div>
            <div>Спецтехника: {f.requiredVehicle ? VEHICLE_KIND_LABELS[f.requiredVehicle] : 'не нужна'} · работы ~{Math.max(1, Math.round(simulatedWorkSec(f.workSec) / 60))} мин</div>
            <div>{f.priority === 'AOG' ? 'Часто приводит к AOG — отметьте ниже, если борт не может вылететь' : PRIORITY_HINT[f.priority]}{f.mel ? ` · MEL кат. ${f.mel} (${MEL_INTERVAL_LABEL[f.mel]})` : ''}</div>
          </div>
        )}
      </button>
    );
  };

  // ---------------------------------------------------------------------------
  // Карточка вызова
  // ---------------------------------------------------------------------------
  // Статистика и уведомления по вызовам — одним проходом: журнал уведомлений растёт всю смену,
  // и перебор его для каждой карточки на каждом такте тормозил панель
  const statByTask = new Map(dispatchStats.map(s => [s.taskId, s]));
  const notesByTask = new Map<string, CrewNotification[]>();
  for (const n of crewNotifications) {
    if (n.status === 'CANCELLED') continue;
    const list = notesByTask.get(n.taskId);
    if (list) list.push(n); else notesByTask.set(n.taskId, [n]);
  }
  const renderTask = (task: OtoTask) => {
    const isExpanded = expandedTaskId === task.id;
    const isCompleted = task.status === 'COMPLETED';
    const stat = statByTask.get(task.id);
    const notes = (notesByTask.get(task.id) ?? []).filter(n => task.crew.some(m => m.workerId === n.workerId));
    const awaiting = task.status === 'DISPATCHED' && task.crew.some(m => workerById.get(m.workerId)?.awaitingAck);
    const departSec = notes.filter(n => n.status === 'ACCEPTED' && n.respondedAtSimSec != null)
      .reduce((max, n) => Math.max(max, n.respondedAtSimSec as number), -1);

    const queueMin = (task.elapsedQueueSec || 0) / 60;
    const slaRemaining = SLA_LIMIT - queueMin - (task.maxEtaMinutes || 0);
    const slaState = slaRemaining <= 0 ? 'breach' : slaRemaining <= 5 ? 'warning' : 'ok';
    const slaColor = slaState === 'breach' ? 'var(--danger)' : slaState === 'warning' ? 'var(--warn)' : 'var(--ok)';

    const transitPct = calculateTaskTransitProgressPct(task, workers);
    const workPct = Math.min(100, Math.floor(((task.elapsedWorkSec || 0) / (task.targetWorkSec || 40)) * 100));

    let statusText: string;
    let barPct = 0;
    let barColor = 'var(--accent)';
    if (task.status === 'QUEUED') {
      statusText = 'В очереди';
    } else if (awaiting) {
      statusText = 'Уведомление отправлено, ждем подтверждения';
      barColor = 'var(--warn)';
    } else if (task.status === 'DISPATCHED' && task.crew.length > 0 && task.arrivedCount >= task.crew.length
      && task.partPlan?.mode === 'COURIER' && !task.partPlan.delivered) {
      statusText = `Бригада у борта · ждём деталь (${task.partPlan.courierLabel})`;
      barPct = 100;
      barColor = 'var(--warn)';
    } else if (task.status === 'DISPATCHED') {
      statusText = `Бригада в пути · ${transitPct}%`;
      barPct = transitPct;
    } else if (task.status === 'WORKING') {
      statusText = `Работы на борту · ${workPct}%`;
      barPct = workPct;
      barColor = 'var(--ok)';
    } else {
      statusText = `Завершен за ${formatCompletedTaskDuration(task)}`;
    }

    const requiredSlots = task.requiredCrew?.reduce((sum, r) => sum + r.count, 0) || 1;
    const manualCandidates = task.status === 'QUEUED' && requiredSlots === 1
      ? workers.filter(w =>
          canServe(w, task.categoryCode, task.aircraftType) &&
          (w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING') &&
          !(w.unavailableUntilSimSec && w.unavailableUntilSimSec > simClockSec))
      : [];

    return (
      <div
        key={task.id}
        className="ui-card overflow-hidden"
        style={{
          borderColor: !isCompleted && slaState === 'breach' ? 'var(--danger)' : isExpanded ? 'var(--border-strong)' : undefined,
          opacity: isCompleted ? 0.8 : 1
        }}
      >
        <button
          className="w-full text-left p-3 cursor-pointer"
          onClick={() => {
            setExpandedTaskId(prev => (prev === task.id ? null : task.id));
            onSelectStand(task.standId);
          }}
          aria-expanded={isExpanded}
        >
          <div className="flex items-center gap-2">
            <span className="num text-[17px] font-bold leading-none">{shortStand(task.standLabel)}</span>
            <span className="text-[12px] truncate" style={{ color: 'var(--text-3)' }}>{shortAircraft(task.aircraftType)}</span>
            <span className="flex-1" />
            {isCompleted
              ? <span className="ui-tag ui-tag-ok">Готово</span>
              : <span className={`ui-tag ${PRIORITY_TAG[task.priority]}`}>{PRIORITY_LABEL[task.priority]}</span>}
            <ChevronDown className={`w-4 h-4 transition-transform ${isExpanded ? 'rotate-180' : ''}`} style={{ color: 'var(--text-3)' }} />
          </div>

          <div className="mt-1.5 text-[13px] font-medium truncate">{task.defectLabel || task.categoryLabel}</div>

          {task.escalation && !isCompleted && (task.escalation.reason === 'SLA_BREACH' || task.status === 'QUEUED') && (
            <div className="mt-1.5 text-[12px] font-medium" style={{ color: 'var(--danger)' }} title={task.escalation.message}>
              ⚠ Эскалация начальнику смены: {ESCALATION_TITLE[task.escalation.reason]}
            </div>
          )}

          <div className="mt-1.5 flex items-center justify-between gap-2 text-[12px]">
            <span style={{ color: awaiting ? 'var(--warn)' : 'var(--text-2)' }}>{statusText}</span>
            {!isCompleted && task.status !== 'WORKING' && task.crew.length > 0 && (
              <span className="num shrink-0" style={{ color: slaColor }} title="Запас до регламентных 15 минут">
                {slaState === 'breach' ? `+${fmtMin(Math.abs(slaRemaining))} сверх 15` : `запас ${fmtMin(slaRemaining)}`}
              </span>
            )}
          </div>

          {(task.status === 'DISPATCHED' || task.status === 'WORKING') && (
            <div className="ui-progress mt-2">
              <div style={{ width: `${awaiting ? 4 : barPct}%`, background: barColor }} />
            </div>
          )}

          {task.status === 'QUEUED' && task.waitingReason && (
            <div className="mt-2 flex items-start gap-1.5 text-[12px] leading-snug" style={{ color: 'var(--warn)' }}>
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>{cleanLabel(task.waitingReason)}</span>
            </div>
          )}
        </button>

        {isExpanded && (
          <div className="px-3 pb-3 space-y-3 border-t" style={{ borderColor: 'var(--border)' }}>
            {/* Хронология: вызов → убытие → прибытие */}
            <div className="grid grid-cols-3 gap-2 pt-3 text-[12px]">
              <div>
                <div className="ui-label">Вызов</div>
                <div className="num mt-0.5">{task.createdAtSimSec != null ? formatSimClock(task.createdAtSimSec) : '—'}</div>
              </div>
              <div>
                <div className="ui-label">Убытие</div>
                <div className="num mt-0.5">{departSec >= 0 ? formatSimClock(departSec) : '—'}</div>
              </div>
              <div>
                <div className="ui-label">Прибытие</div>
                <div className="num mt-0.5">
                  {departSec >= 0 && task.crew.length > 0 ? formatSimClock(departSec + task.maxEtaMinutes * 60) : '—'}
                </div>
              </div>
            </div>

            {/* Бригада */}
            {task.crew.length > 0 && (
              <div className="space-y-1.5">
                <div className="ui-label">Бригада</div>
                {task.crew.map(member => {
                  const w = workerById.get(member.workerId);
                  const note = notes.find(n => n.workerId === member.workerId);
                  const ack = w?.awaitingAck
                    ? { text: 'ждет ответа', color: 'var(--warn)' }
                    : note?.status === 'ACCEPTED'
                      ? { text: `принял ${formatSimClock(note.respondedAtSimSec || 0)}`, color: 'var(--ok)' }
                      : null;
                  return (
                    <div key={member.workerId} className="flex items-center gap-2 rounded-lg px-2 py-1.5" style={{ background: 'var(--surface)' }}>
                      <span className="ui-tag ui-tag-accent num">{member.categoryCode}</span>
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-medium truncate">{member.workerName}</div>
                        <div className="flex items-center gap-1 text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                          <VehicleIcon member={member} />
                          <span className="truncate">{cleanLabel(member.vehicleLabel)}</span>
                          {ack && <span className="shrink-0" style={{ color: ack.color }}>· {ack.text}</span>}
                        </div>
                      </div>
                      <span className="num text-[13px] font-semibold shrink-0" style={{ color: member.etaMinutes <= SLA_LIMIT ? 'var(--text)' : 'var(--danger)' }}>
                        {fmtMin(member.etaMinutes)}
                      </span>
                      {task.status === 'DISPATCHED' && (
                        <button
                          className="ui-btn ui-btn-sm ui-btn-icon shrink-0"
                          style={{ width: 28 }}
                          disabled={!can(role, 'UNASSIGN_WORKER')}
                          onClick={() => setUnassignTarget({ taskId: task.id, workerId: member.workerId })}
                          title={deniedReason(role, 'UNASSIGN_WORKER') || 'Снять исполнителя с вызова'}
                          aria-label={`Снять: ${member.workerName}`}
                        >
                          <UserMinus className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        className="ui-btn ui-btn-sm ui-btn-icon shrink-0"
                        style={{ width: 28 }}
                        onClick={() => onOpenPhone(member.workerId)}
                        title="Открыть телефон этого сотрудника"
                        aria-label={`Телефон: ${member.workerName}`}
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {unassignTarget && unassignTarget.taskId === task.id && (
              <div className="rounded-lg p-2.5 space-y-2" style={{ background: 'var(--surface)', border: '1px solid var(--warn)' }}>
                <div className="text-[12.5px] font-medium">
                  Снять {workerById.get(unassignTarget.workerId)?.name || 'исполнителя'}? Бригада пересоберётся целиком, снятый
                  не будет предложен повторно несколько минут.
                </div>
                <select className="ui-input w-full" value={unassignReason} onChange={e => setUnassignReason(e.target.value)}>
                  {UNASSIGN_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
                </select>
                <div className="flex gap-2">
                  <button
                    className="ui-btn ui-btn-sm ui-btn-danger"
                    onClick={() => { onUnassign(unassignTarget.taskId, unassignTarget.workerId, unassignReason); setUnassignTarget(null); }}
                  >
                    Снять и пересобрать
                  </button>
                  <button className="ui-btn ui-btn-sm" onClick={() => setUnassignTarget(null)}>Не снимать</button>
                </div>
              </div>
            )}

            {task.removedWorkers && task.removedWorkers.length > 0 && (
              <div className="text-[12px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
                <div className="ui-label mb-1">Снимались с вызова</div>
                {task.removedWorkers.map((r, i) => (
                  <div key={i}>{r.workerName} — {r.reason}, {formatSimClock(r.atSimSec)}</div>
                ))}
              </div>
            )}

            {/* Деталь со склада ЗИП: как попадёт к борту и почему так */}
            {task.part && (
              <div className="text-[12px] leading-relaxed rounded-lg px-2.5 py-2" style={{ background: 'var(--surface-2)', color: 'var(--text-2)' }}>
                <div className="flex items-center justify-between mb-1">
                  <span className="ui-label">Деталь · {task.part.name}</span>
                  {task.partPlan && (
                    <span className={`ui-tag ${task.partPlan.delivered ? 'ui-tag-ok' : 'ui-tag-warn'}`}>
                      {task.partPlan.mode === 'COURIER'
                        ? (task.partPlan.delivered ? 'у борта' : `шаттл · ${task.partPlan.partEtaMin} мин`)
                        : task.partPlan.mode === 'VIA_STORE' ? 'инженер через склад' : 'нет маршрута'}
                    </span>
                  )}
                </div>
                {task.partPlan
                  ? task.partPlan.explanation
                  : 'План доставки составится, когда будет назначена бригада.'}
              </div>
            )}

            {/* Обоснование назначения */}
            {task.crew.length > 0 && (
              <div className="text-[12px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
                <div className="ui-label mb-1">Почему они</div>
                {stat && stat.candidateCount != null && stat.fastestAvailableEta != null ? (
                  <>
                    Быстрейший из {stat.candidateCount} доступных специалистов нужной квалификации
                    {stat.auditOk === false ? '' : ' — проверено аудитом'}.
                    {' '}Диспетчер «на глаз» (ближайший по прямой) получил бы <span className="num">{fmtMin(stat.intuitiveEtaMinutes)}</span>
                    {stat.savedMinutes > 0.05
                      ? <>, система экономит <span className="num" style={{ color: 'var(--ok)' }}>{fmtMin(stat.savedMinutes)}</span>.</>
                      : <> — в этом случае выбор совпал.</>}
                  </>
                ) : (
                  <>Полный состав бригады по главе ATA: каждый — быстрейший доступный своей квалификации с учетом дорог и транспорта.</>
                )}
              </div>
            )}

            {/* Ручное назначение для вызова в очереди */}
            {manualCandidates.length > 0 && !can(role, 'MANUAL_ASSIGN') && (
              <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>{deniedReason(role, 'MANUAL_ASSIGN')}</div>
            )}
            {manualCandidates.length > 0 && can(role, 'MANUAL_ASSIGN') && (
              <div>
                <div className="ui-label mb-1">Назначить вручную</div>
                <div className="flex gap-2">
                  <select
                    className="ui-input"
                    value={manualWorkerByTask[task.id] || ''}
                    onChange={e => setManualWorkerByTask(prev => ({ ...prev, [task.id]: e.target.value }))}
                  >
                    <option value="">Выбрать специалиста</option>
                    {manualCandidates.map(w => <option key={w.id} value={w.id}>{w.name} · {w.categoryCode}</option>)}
                  </select>
                  <button className="ui-btn" disabled={!manualWorkerByTask[task.id]} onClick={() => onManualAssign(task.id, manualWorkerByTask[task.id])}>
                    Назначить
                  </button>
                </div>
              </div>
            )}

            {!isCompleted && (
              <div>
                <div className="ui-label mb-1">Приоритет</div>
                <div className="ui-seg">
                  {(['AOG', 'URGENT', 'ROUTINE'] as TaskPriority[]).map(p => (
                    <button key={p} type="button" data-active={task.priority === p} onClick={() => { if (task.priority !== p) onSetPriority(task.id, p); }}>
                      {PRIORITY_LABEL[p]}
                    </button>
                  ))}
                </div>
                {(() => {
                  const last = task.priorityLog?.at(-1);
                  return last ? (
                    <div className="text-[12px] mt-1" style={{ color: 'var(--text-3)' }}>
                      {PRIORITY_LABEL[last.to]}: {last.by === 'ENGINEER' ? `инженер${last.workerName ? ` ${last.workerName}` : ''}` : 'диспетчер'}, <span className="num">{formatSimClock(last.atSimSec)}</span>
                    </div>
                  ) : null;
                })()}
              </div>
            )}

            {!isCompleted && (cancelAsk === task.id ? (
              <div className="rounded-lg p-2.5 space-y-2" style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
                <div className="text-[12px] leading-snug" style={{ color: 'var(--text-2)' }}>
                  Почему отменяете? {task.crew.length > 0 ? 'Бригада получит сообщение и вернётся на базу.' : 'Вызов уйдёт из очереди.'}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {CANCEL_REASONS.map(r => (
                    <button key={r} className="ui-btn ui-btn-sm ui-btn-danger" onClick={() => { onCancelTask(task.id, r); setCancelAsk(null); }}>{r}</button>
                  ))}
                  <button className="ui-btn ui-btn-sm" onClick={() => setCancelAsk(null)}>Не отменять</button>
                </div>
              </div>
            ) : (
              <button className="ui-btn ui-btn-sm ui-btn-danger" onClick={() => setCancelAsk(task.id)}>
                <X className="w-3.5 h-3.5" /> Отменить вызов
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  // ---------------------------------------------------------------------------
  // Вкладка «Смена»
  // ---------------------------------------------------------------------------
  const renderShift = () => {
    const insights = buildPredictiveLoadInsights(tasks, workers);
    const pool = getVehiclePool();
    const gse = gseSummary();
    const isFree = (w: Worker) => w.status === 'FREE_STATIONARY' || w.status === 'FREE_PATROLLING';
    const list = workers
      .filter(w => shiftFilter === 'ALL' || w.categoryCode === shiftFilter)
      .sort((a, b) => Number(isFree(a)) - Number(isFree(b)) || a.categoryCode.localeCompare(b.categoryCode) || a.name.localeCompare(b.name));

    return (
      <div className="space-y-3">
        <div className="grid grid-cols-3 gap-2">
          {insights.map(ins => {
            const total = workers.filter(w => w.categoryCode === ins.categoryCode).length;
            const free = workers.filter(w => w.categoryCode === ins.categoryCode && isFree(w)).length;
            return (
              <div key={ins.categoryCode} className="ui-card p-2.5" style={{ borderColor: ins.deficit > 0 ? 'var(--danger)' : undefined }}>
                <div className="flex items-baseline justify-between">
                  <span className="num text-[13px] font-bold">{ins.categoryCode}</span>
                  <span className="num text-[12px]" style={{ color: 'var(--text-3)' }}>{free}/{total}</span>
                </div>
                <div className="text-[11px] leading-tight mt-0.5" style={{ color: 'var(--text-3)' }}>{CATEGORY_NAME[ins.categoryCode]}</div>
                <div className="text-[11.5px] mt-1.5 font-medium" style={{ color: ins.deficit > 0 ? 'var(--danger)' : 'var(--ok)' }}>
                  {ins.deficit > 0 ? `не хватает ${ins.deficit}` : 'свободных хватает'}
                </div>
              </div>
            );
          })}
        </div>

        {couriers.length > 0 && (
          <div className="ui-card p-2.5">
            <div className="ui-label mb-1.5">Шаттлы ЗИП · {couriers.filter(c => c.status === 'IDLE').length}/{couriers.length} на складах</div>
            <div className="space-y-1">
              {couriers.map(c => (
                <div key={c.id} className="flex items-center gap-2 text-[12.5px]">
                  <span className="w-2 h-2 rounded-sm shrink-0" style={{ background: c.status === 'IDLE' ? 'var(--ok)' : 'var(--warn)' }} />
                  <span className="font-medium">{c.label.replace(/^шаттл /, '')}</span>
                  <span className="truncate" style={{ color: 'var(--text-3)' }}>{courierStatusText(c, tasks)}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {pool.some(p => p.capacity > 0) && (
          <div className="ui-card p-2.5">
            <div className="ui-label mb-1.5">Машины на автопарках</div>
            <div className="space-y-1">
              {pool.map(p => (
                <div key={p.id} className="flex items-center justify-between text-[12.5px]">
                  <span className="flex items-center gap-1.5 truncate"><Car className="w-3.5 h-3.5" style={{ color: 'var(--text-3)' }} />{p.label}</span>
                  <span className="num" style={{ color: p.available === 0 ? 'var(--danger)' : 'var(--text-2)' }}>{p.available} из {p.capacity}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {gse.length > 0 && (
          <div className="ui-card p-2.5">
            <div className="ui-label mb-1.5">Спецтехника на автопарках</div>
            <div className="grid grid-cols-1 gap-x-3 gap-y-0.5">
              {gse.map(g => (
                <div key={g.kind} className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="truncate" style={{ color: 'var(--text-2)' }}>{VEHICLE_KIND_LABELS[g.kind]}</span>
                  <span className="num shrink-0" style={{ color: g.free === 0 ? 'var(--danger)' : 'var(--text-2)' }}>{g.free} из {g.total}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex items-center justify-between">
          <div className="ui-label">Сотрудники · {list.length}</div>
          <div className="ui-seg">
            {(['ALL', 'B1', 'B2', 'A'] as const).map(f => (
              <button key={f} data-active={shiftFilter === f} onClick={() => setShiftFilter(f)} className={f === 'ALL' ? '' : 'num'}>
                {f === 'ALL' ? 'Все' : f}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1">
          {list.map(w => {
            const unavailable = !!w.unavailableUntilSimSec && w.unavailableUntilSimSec > simClockSec;
            const st = unavailable
              ? { label: 'Отказался от вызова, недоступен', color: 'var(--danger)' }
              : w.awaitingAck
                ? { label: 'Получил вызов, не ответил', color: 'var(--warn)' }
                : WORKER_STATUS[w.status];
            const task = w.currentTaskId ? tasks.find(t => t.id === w.currentTaskId) : undefined;
            return (
              <div key={w.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-[var(--surface-2)]">
                <span className="w-2 h-2 rounded-full shrink-0" style={{ background: st.color }} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[13px] font-medium truncate">{w.name}</span>
                    <span className="ui-tag num">{w.categoryCode}</span>
                    {w.vehicle === 'APRON_VEHICLE' && <Car className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-3)' }} />}
                  </div>
                  <div className="text-[11.5px] truncate" style={{ color: 'var(--text-3)' }}>
                    {st.label}{task ? ` · стоянка ${shortStand(task.standLabel)}` : ''}
                  </div>
                  <div className="num text-[11px] truncate" style={{ color: 'var(--text-3)' }}>{phoneFor(w.id)}</div>
                </div>
                <a
                  className="ui-btn ui-btn-sm ui-btn-icon"
                  style={{ width: 28 }}
                  href={employeePageUrl(w.id)}
                  target="_blank"
                  rel="noopener"
                  title="Личная страница сотрудника: уведомления, профиль, допуски. Ссылку можно открыть на телефоне"
                  aria-label={`Страница сотрудника: ${w.name}`}
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
                <button className="ui-btn ui-btn-sm ui-btn-icon" style={{ width: 28 }} onClick={() => onOpenPhone(w.id)} title="Телефон сотрудника" aria-label={`Телефон: ${w.name}`}>
                  <MessageSquare className="w-3.5 h-3.5" />
                </button>
                <button className="ui-btn ui-btn-sm ui-btn-icon" style={{ width: 28 }} onClick={() => onEditWorker(w)} title="Изменить квалификацию, базу или переместить" aria-label={`Изменить: ${w.name}`}>
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  // ---------------------------------------------------------------------------
  // Разметка панели
  // ---------------------------------------------------------------------------
  return (
    <aside className="ui-panel absolute right-3 top-3 bottom-3 w-[380px] z-30 flex flex-col overflow-hidden">
      <div className="p-2 border-b shrink-0" style={{ borderColor: 'var(--border)' }}>
        <div className="ui-seg w-full" role="tablist">
          <button className="flex-1" data-active={tab === 'CALLS'} onClick={() => onTabChange('CALLS')} role="tab">
            Вызовы{queued.length + active.length > 0 ? ` · ${queued.length + active.length}` : ''}
          </button>
          <button className="flex-1" data-active={tab === 'NEW'} onClick={() => onTabChange('NEW')} role="tab">Новый вызов</button>
          <button className="flex-1" data-active={tab === 'SHIFT'} onClick={() => onTabChange('SHIFT')} role="tab">Смена</button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-3">
        {tab === 'CALLS' && (
          tasks.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-6 gap-3">
              <CheckCircle2 className="w-8 h-8" style={{ color: 'var(--text-3)' }} />
              <div className="text-[14px] font-semibold">Активных вызовов нет</div>
              <div className="text-[13px] leading-relaxed" style={{ color: 'var(--text-3)' }}>
                Нажмите на стоянку на карте или создайте вызов вручную. Готовые ситуации — в меню «Сценарии».
              </div>
              <div className="flex gap-2">
                <button className="ui-btn ui-btn-primary" onClick={() => onTabChange('NEW')}>Новый вызов</button>
                <button className="ui-btn" onClick={() => onRunScenario('series')} title="4 вызова подряд с интервалом">Сценарий «Серия вызовов»</button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {activeScenarioName !== 'Оперативный план' && (
                <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>
                  Сценарий: <span style={{ color: 'var(--text-2)' }}>{activeScenarioName}</span>
                </div>
              )}
              {selectedStandOpenCalls > 0 && (
                <button className="ui-btn w-full" onClick={() => onTabChange('NEW')} title="Вызовы на одной стоянке независимы: у каждого своя бригада и свой приоритет">
                  Ещё вызов на эту стоянку ({selectedStandOpenCalls} уже есть)
                </button>
              )}
              {queued.length > 0 && (
                <section className="space-y-2">
                  <div className="ui-label flex items-center justify-between"><span>В очереди</span><span className="num">{queued.length}</span></div>
                  {queued.map(renderTask)}
                </section>
              )}
              {active.length > 0 && (
                <section className="space-y-2">
                  <div className="ui-label flex items-center justify-between"><span>В работе</span><span className="num">{active.length}</span></div>
                  {active.map(renderTask)}
                </section>
              )}
              {completed.length > 0 && (
                <section className="space-y-2">
                  <button className="ui-label w-full flex items-center justify-between cursor-pointer" onClick={() => setShowCompleted(v => !v)} aria-expanded={showCompleted}>
                    <span>Завершены</span>
                    <span className="flex items-center gap-1 num">{completed.length}<ChevronDown className={`w-3.5 h-3.5 transition-transform ${showCompleted ? 'rotate-180' : ''}`} /></span>
                  </button>
                  {showCompleted && completed.map(renderTask)}
                </section>
              )}
            </div>
          )
        )}

        {tab === 'NEW' && currentStand && (
          <div className="space-y-4">
            <section>
              <div className="ui-label mb-1.5">1. Стоянка</div>
              {(() => {
                const VISIBLE = STAND_ROWS * STAND_COLS;
                // Выбранная стоянка всегда на виду, даже если она за пределами первых рядов
                const head = stands.slice(0, VISIBLE);
                const shown = head.some(st => st.id === currentStand.id) ? head : [...head.slice(0, VISIBLE - 1), currentStand];
                const rest = stands.filter(st => !shown.some(h => h.id === st.id));
                const q = standQuery.trim().toLowerCase();
                const restFiltered = q ? rest.filter(st => st.label.toLowerCase().includes(q) || st.aircraftType.toLowerCase().includes(q)) : rest;
                const restBusy = rest.filter(st => tasks.some(t => t.status !== 'COMPLETED' && t.standId === st.id)).length;
                const standButton = (st: Stand) => {
                  const busy = tasks.some(t => t.status !== 'COMPLETED' && t.standId === st.id);
                  return (
                    <button
                      key={st.id}
                      onClick={() => onSelectStand(st.id)}
                      title={`${st.aircraftType}${busy ? ' · на стоянке уже есть вызов' : ''}`}
                      className={`ui-btn ui-btn-sm num relative ${st.id === currentStand.id ? 'ui-btn-active' : ''}`}
                      style={{ padding: '0 4px' }}
                    >
                      {st.label}
                      {busy && <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full" style={{ background: 'var(--warn)' }} />}
                    </button>
                  );
                };
                return (
                  <>
                    <div className="grid grid-cols-5 gap-1.5">{shown.map(standButton)}</div>
                    {rest.length > 0 && (
                      <div className="mt-1.5">
                        <button
                          className="ui-btn ui-btn-sm w-full flex items-center justify-between"
                          onClick={() => setStandsOpen(v => !v)}
                          aria-expanded={standsOpen}
                        >
                          <span>Все стоянки · ещё {rest.length}{restBusy > 0 ? ` (с вызовами: ${restBusy})` : ''}</span>
                          <ChevronDown className={`w-3.5 h-3.5 transition-transform ${standsOpen ? 'rotate-180' : ''}`} />
                        </button>
                        {standsOpen && (
                          <div className="ui-card p-2 mt-1.5 space-y-1.5">
                            <input
                              className="ui-input w-full"
                              placeholder="Номер или тип ВС: «A27», «320»…"
                              value={standQuery}
                              onChange={e => setStandQuery(e.target.value)}
                              aria-label="Поиск стоянки"
                            />
                            <div className="grid grid-cols-5 gap-1.5 overflow-y-auto" style={{ maxHeight: 168 }}>
                              {restFiltered.map(standButton)}
                            </div>
                            {restFiltered.length === 0 && <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>Такой стоянки нет</div>}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                );
              })()}
              <div className="mt-1.5 text-[12px]" style={{ color: 'var(--text-3)' }}>
                {currentStand.aircraftType} · стоянку можно выбрать кликом по карте
              </div>
            </section>

            <section>
              <div className="ui-label mb-1.5">2. Неисправность (каталог ОТО · {FAULT_CATALOG.length})</div>
              <input
                className="ui-input w-full mb-1.5"
                placeholder="Поиск: «течь», «не греет», «ATA 29», «дым»…"
                value={faultQuery}
                onChange={e => setFaultQuery(e.target.value)}
                aria-label="Поиск по каталогу неисправностей"
              />
              {faultQuery.trim() ? (
                <div className="space-y-1">
                  {searchResults.length === 0 && (
                    <div className="text-[12px] p-2" style={{ color: 'var(--text-3)' }}>Ничего не найдено — выберите «Другое» в разделе «Внеплановые осмотры и прочее».</div>
                  )}
                  {searchResults.map(renderFaultRow)}
                </div>
              ) : (
                <div className="space-y-1.5">
                  {FAULT_SYSTEMS.map(sys => {
                    const faults = getFaultsBySystem(sys.id);
                    const isOpen = sys.id === systemId;
                    const hasSelected = !!selectedFault && faults.some(f => f.id === selectedFault.id);
                    return (
                      <div key={sys.id} className="space-y-1">
                        <button
                          onClick={() => setSystemId(isOpen ? '' : sys.id)}
                          className="ui-card w-full p-2.5 text-left flex items-center gap-2 cursor-pointer transition-colors"
                          style={hasSelected ? { borderColor: 'var(--accent)', background: 'var(--accent-soft)' } : undefined}
                          aria-expanded={isOpen}
                        >
                          <ChevronRight className="w-4 h-4 shrink-0 transition-transform" style={{ color: 'var(--text-3)', transform: isOpen ? 'rotate(90deg)' : undefined }} />
                          <span className="text-[13px] font-medium flex-1 min-w-0 truncate" title={`ATA ${sys.chapters.join(', ')}`}>{sys.name}</span>
                          {hasSelected && <span className="text-[12px] truncate max-w-[45%]" style={{ color: 'var(--accent-text)' }}>{selectedFault!.name}</span>}
                          <span className="num text-[12px] shrink-0" style={{ color: 'var(--text-3)' }}>{faults.length}</span>
                        </button>
                        {isOpen && <div className="pl-2 space-y-1">{faults.map(renderFaultRow)}</div>}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {selectedFault && (
              <label className="flex items-start gap-2.5 ui-card p-2.5 cursor-pointer">
                <input type="checkbox" className="mt-0.5" checked={needPart} onChange={e => setNeedPartChoice(e.target.checked)} />
                <span className="text-[12.5px] leading-snug">
                  <span className="font-medium">Нужна деталь со склада ЗИП</span>
                  <span className="block" style={{ color: 'var(--text-3)' }}>
                    {partName}{defaultPartName ? ' — обычно нужна при этой неисправности' : ''}
                  </span>
                </span>
              </label>
            )}

            {selectedFault && (
              <label className="flex items-start gap-2.5 ui-card p-2.5 cursor-pointer" style={aog ? { borderColor: 'var(--danger)' } : undefined}>
                <input type="checkbox" className="mt-0.5" checked={aog} onChange={e => setAog(e.target.checked)} />
                <span className="text-[12.5px] leading-snug">
                  <span className="font-medium">AOG — борт не может вылететь</span>
                  <span className="block" style={{ color: 'var(--text-3)' }}>
                    {selectedFault.priority === 'AOG' ? 'Эта неисправность часто приводит к AOG. ' : ''}Вызов получит высший приоритет и тревогу
                  </span>
                </span>
              </label>
            )}

            {selectedFault && (
              <section>
                <div className="ui-label mb-1.5">3. Предложение системы</div>
                <div className="ui-card p-3 space-y-2" style={{ borderColor: previewCrew.length === 0 ? 'var(--warn)' : previewWithinSla ? 'var(--ok)' : 'var(--danger)' }}>
                  {previewCrew.length > 0 ? (
                    <>
                      {previewCrew.map(m => (
                        <div key={m.workerId} className="flex items-center gap-2">
                          <span className="ui-tag ui-tag-accent num">{m.categoryCode}</span>
                          <div className="min-w-0 flex-1">
                            <div className="text-[13px] font-medium truncate">{m.workerName}</div>
                            <div className="flex items-center gap-1 text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                              <VehicleIcon member={m} />
                              <span className="truncate">{cleanLabel(m.vehicleLabel)} · {Math.round(m.distanceMeters)} м</span>
                            </div>
                          </div>
                          <span className="num text-[13px] font-semibold" style={{ color: m.etaMinutes <= SLA_LIMIT ? 'var(--text)' : 'var(--danger)' }}>{fmtMin(m.etaMinutes)}</span>
                        </div>
                      ))}
                      {preview?.partPlan && (
                        <div className="pt-2 border-t text-[12px] leading-snug" style={{ borderColor: 'var(--border)', color: 'var(--text-2)' }}>
                          <span className="font-medium" style={{ color: 'var(--text)' }}>
                            Деталь: {preview.partPlan.mode === 'COURIER' ? `${preview.partPlan.courierLabel}, у борта через ${fmtMin(preview.partPlan.partEtaMin)}`
                              : preview.partPlan.mode === 'VIA_STORE' ? `${preview.partPlan.carrierName} через склад ЗИП ${preview.partPlan.storeLabel}`
                              : 'маршрута к складу нет'}
                          </span>
                          <span className="block" style={{ color: 'var(--text-3)' }}>Готовность к работам {fmtMin(preview.partPlan.readyEtaMin)}{preview.partPlan.alternativeEtaMin != null ? ` (другой вариант — ${fmtMin(preview.partPlan.alternativeEtaMin)})` : ''}</span>
                        </div>
                      )}
                      <div className="pt-2 border-t flex items-center justify-between text-[12.5px]" style={{ borderColor: 'var(--border)' }}>
                        <span style={{ color: 'var(--text-2)' }}>Прибытие бригады</span>
                        <span className="num font-semibold" style={{ color: previewWithinSla ? 'var(--ok)' : 'var(--danger)' }}>
                          {fmtMin(previewEta)} · {previewWithinSla ? 'в регламенте' : 'сверх 15 мин'}
                        </span>
                      </div>
                    </>
                  ) : (
                    <div className="flex items-start gap-2 text-[12.5px] leading-snug" style={{ color: 'var(--warn)' }}>
                      <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                      <span>{cleanLabel(preview?.waitingReason || 'Свободных специалистов нужной квалификации нет.')} Вызов встанет в очередь.</span>
                    </div>
                  )}
                </div>

                {explanation && (
                  <div className="mt-2 space-y-1.5">
                    {([
                      { key: 'rejected' as const, title: 'Нет допуска (тип ВС, срок отметки)', count: explanation.rejected.filter(r => r.code !== 'WRONG_CATEGORY').length },
                      { key: 'busy' as const, title: 'Заняты, допуск есть', count: explanation.busyQualified.length },
                      { key: 'off' as const, title: 'Недоступны', count: explanation.offDuty.length }
                    ]).map(group => (
                      <div key={group.key} className="ui-card">
                        <button
                          className="w-full flex items-center justify-between px-3 py-2 text-[12.5px] cursor-pointer"
                          style={{ color: group.count > 0 ? 'var(--text-2)' : 'var(--text-3)' }}
                          onClick={() => setExplainOpen(o => ({ ...o, [group.key]: !o[group.key] }))}
                          aria-expanded={explainOpen[group.key]}
                          disabled={group.count === 0}
                        >
                          <span>{group.title} ({group.count})</span>
                          <ChevronDown className={`w-3.5 h-3.5 transition-transform ${explainOpen[group.key] ? 'rotate-180' : ''}`} />
                        </button>
                        {explainOpen[group.key] && group.count > 0 && (
                          <div className="px-3 pb-2 space-y-1.5 border-t pt-2" style={{ borderColor: 'var(--border)' }}>
                            {group.key === 'rejected' && explanation.rejected.filter(r => r.code !== 'WRONG_CATEGORY').map(r => (
                              <div key={r.workerId} className="flex items-start gap-2 text-[12px]">
                                <span className="ui-tag num">{r.categoryCode}</span>
                                <div className="min-w-0 flex-1">
                                  <div className="truncate" style={{ color: 'var(--text)' }}>{r.workerName}</div>
                                  <div style={{ color: r.code === 'EXPIRED' ? 'var(--warn)' : 'var(--text-3)' }}>{r.reason}</div>
                                </div>
                              </div>
                            ))}
                            {group.key === 'rejected' && (
                              <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                                Ещё {explanation.rejected.filter(r => r.code === 'WRONG_CATEGORY').length} специалистов другой категории — не рассматриваются.
                              </div>
                            )}
                            {group.key === 'busy' && explanation.busyQualified.map(b => (
                              <div key={b.workerId} className="flex items-start gap-2 text-[12px]">
                                <span className="ui-tag num">{b.categoryCode}</span>
                                <div className="min-w-0 flex-1">
                                  <div className="truncate" style={{ color: 'var(--text)' }}>{b.workerName}</div>
                                  <div style={{ color: 'var(--text-3)' }}>
                                    {b.standLabel ? `${b.standLabel} · ` : ''}
                                    {b.busyUntilSimSec !== undefined
                                      ? `освободится ≈ ${formatSimClock(b.busyUntilSimSec)} (по окончании работ)`
                                      : 'время освобождения неизвестно'}
                                  </div>
                                </div>
                              </div>
                            ))}
                            {group.key === 'off' && explanation.offDuty.map(o => (
                              <div key={o.workerId} className="flex items-start gap-2 text-[12px]">
                                <span className="ui-tag num">{o.categoryCode}</span>
                                <div className="min-w-0 flex-1">
                                  <div className="truncate" style={{ color: 'var(--text)' }}>{o.workerName}</div>
                                  <div style={{ color: 'var(--text-3)' }}>недоступен до {formatSimClock(o.unavailableUntilSimSec)}</div>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}
          </div>
        )}

        {tab === 'SHIFT' && renderShift()}
      </div>

      {tab === 'NEW' && (
        <div className="p-3 border-t shrink-0" style={{ borderColor: 'var(--border)' }}>
          <button className="ui-btn ui-btn-primary w-full" style={{ height: 40 }} onClick={handleLaunch} disabled={!selectedFault}>
            <Send className="w-4 h-4" />
            {!selectedFault ? 'Выберите неисправность' : previewCrew.length > 0 ? 'Отправить бригаду' : 'Поставить в очередь'}
          </button>
        </div>
      )}
    </aside>
  );
});

export default RightPanel;
