/** Карточка вызова: бригада, путь и запас по регламенту, обоснование, действия диспетчера и начальника смены */
import React from 'react';
import { canServe } from '../../core/qualification';
import { ESCALATION_TITLE } from '../../core/escalation';
import { can, deniedReason } from '../../core/roles';
import { TaskPriority, OtoTask } from '../../types';
import { calculateTaskTransitProgressPct, formatCompletedTaskDuration } from '../../utils';
import { formatSimClock } from '../../utils/time';
import { ChevronDown, MessageSquare, Smartphone, X, AlertTriangle, UserMinus } from 'lucide-react';
import { slaLimit, CANCEL_REASONS, PRIORITY_LABEL, PRIORITY_TAG, shortStand, shortAircraft, cleanLabel, fmtMin, VehicleIcon, UNASSIGN_REASONS } from './helpers';
import { getRegulation } from '../../services/regulation';
import { CLEARANCE_BY, clearanceMinutes } from '../../services/offStand';
import { stockLine } from '../../services/partsLogistics';
import type { PanelModel } from './model';
import { MccDecisionCard } from '../MccDecisionCard';
import { MCC_FINDING_LABEL } from '../../services/mcc';

export function renderTask(m: PanelModel, task: OtoTask) {
  const { manualReasonByTask, setManualReasonByTask, onSelectStand, workers, simClockSec, onManualAssign, onCancelTask, onUnassign, onCascadeDecision, onSetPriority, role, onOpenPhone, expandedTaskId, setExpandedTaskId, cancelAsk, setCancelAsk, manualWorkerByTask, setManualWorkerByTask, unassignTarget, setUnassignTarget, unassignReason, setUnassignReason, workerById, active, statByTask, notesByTask } = m;
  const isExpanded = expandedTaskId === task.id;
  // Борт вне стоянки (фантом): где он и кто разрешает выезд к нему
  const offStand = m.stands.find(st => st.id === task.standId)?.offStand;
  const isCompleted = task.status === 'COMPLETED';
  const stat = statByTask.get(task.id);
  const notes = (notesByTask.get(task.id) ?? []).filter(n => task.crew.some(m => m.workerId === n.workerId));
  const awaiting = task.status === 'DISPATCHED' && task.crew.some(m => workerById.get(m.workerId)?.awaitingAck);
  const departSec = notes.filter(n => n.status === 'ACCEPTED' && n.respondedAtSimSec != null)
    .reduce((max, n) => Math.max(max, n.respondedAtSimSec as number), -1);

  // Норматив вызова — тот, что действовал при его создании; отсчёт идёт от вызова
  const taskSla = task.slaLimitMinutes || slaLimit();
  // Сколько вызов прождал без бригады: в очереди — по часам смены (растёт), после назначения — замершее
  const queueMin = task.status === 'QUEUED' && task.createdAtSimSec != null
    ? Math.max(0, simClockSec - task.createdAtSimSec) / 60
    : (task.elapsedQueueSec || 0) / 60;
  // Запас: в очереди — сколько ещё можно ждать; у назначенного — норматив − прождал − время в пути
  const slaRemaining = task.status === 'QUEUED' ? taskSla - queueMin : taskSla - queueMin - (task.maxEtaMinutes || 0);
  // На паузе ЧС норматив не идёт: ни красной рамки, ни обратного отсчёта
  const slaState = task.emergencyHold || task.partHold ? 'ok' : slaRemaining <= 0 ? 'breach' : slaRemaining <= getRegulation().slaWarnMin ? 'warning' : 'ok';
  const slaColor = slaState === 'breach' ? 'var(--danger)' : slaState === 'warning' ? 'var(--warn)' : 'var(--ok)';

  const transitPct = calculateTaskTransitProgressPct(task, workers);
  const workPct = Math.min(100, Math.floor(((task.elapsedWorkSec || 0) / (task.targetWorkSec || 40)) * 100));

  let statusText: string;
  let barPct = 0;
  let barColor = 'var(--accent)';
  if (task.status === 'QUEUED') {
    statusText = task.partHold ? 'Ждёт деталь · бригада отпущена' : 'В очереди';
  } else if (awaiting) {
    statusText = 'Уведомление отправлено, ждем подтверждения';
    barColor = 'var(--warn)';
  } else if (task.status === 'DISPATCHED' && task.crew.length > 0 && task.arrivedCount >= task.crew.length
    && task.partPlan && task.partPlan.mode !== 'VIA_STORE' && task.partPlan.mode !== 'NONE' && !task.partPlan.delivered) {
    statusText = task.partPlan.mode === 'ORDER' ? 'Бригада у борта · ждём поставку детали'
      : task.partPlan.mode === 'QUEUED' ? 'Бригада у борта · ждём свободный шаттл'
      : `Бригада у борта · ждём деталь (${task.partPlan.courierLabel})`;
    barPct = 100;
    barColor = 'var(--warn)';
  } else if (task.status === 'DISPATCHED') {
    statusText = task.waitingReason ? task.waitingReason : `Бригада в пути · ${transitPct}%`;
    barPct = transitPct;
    if (task.waitingReason) barColor = 'var(--warn)';
  } else if (task.status === 'WORKING' && task.mcc && task.mcc.phase !== 'DECIDED') {
    // Осмотр у борта и решение MCC: работы до конца не идут
    const mcc = task.mcc;
    const inspectPct = Math.min(100, Math.floor(((task.elapsedWorkSec || 0) / Math.max(1, mcc.inspectSec)) * 100));
    statusText = mcc.phase === 'INSPECTING' ? `Осмотр у борта · ${inspectPct}%`
      : mcc.phase === 'FINDING' ? 'Осмотр закончен · ждём, что нашёл инженер'
      : `${mcc.finding ? `${MCC_FINDING_LABEL[mcc.finding]} · ` : ''}ждём решения MCC`;
    barPct = mcc.phase === 'INSPECTING' ? inspectPct : 100;
    barColor = 'var(--warn)';
  } else if (task.status === 'WORKING' && task.mcc && task.partPlan && !task.partPlan.delivered && task.partPlan.mode !== 'VIA_STORE' && task.partPlan.mode !== 'NONE') {
    statusText = task.partPlan.mode === 'ORDER' ? 'Устранение · ждём поставку детали'
      : task.partPlan.mode === 'QUEUED' ? 'Устранение · ждём свободный шаттл'
      : `Устранение · ждём деталь (${task.partPlan.courierLabel})`;
    barPct = workPct;
    barColor = 'var(--warn)';
  } else if (task.status === 'WORKING') {
    statusText = `Работы на борту · ${workPct}%`;
    barPct = workPct;
    barColor = 'var(--ok)';
  } else if (task.closure === 'DEFERRED') {
    statusText = `Отложен по MEL${task.mel ? ` кат. ${task.mel}` : ''}${task.mcc?.dueAtMs ? ` до ${new Date(task.mcc.dueAtMs).toLocaleDateString('ru-RU')}` : ''}${task.mcc?.melRef ? ` · ${task.mcc.melRef}` : ''}`;
  } else if (task.closure === 'NO_FAULT') {
    statusText = 'Дефект при осмотре не подтвердился · ВС допущено';
  } else {
    statusText = `Завершен за ${formatCompletedTaskDuration(task)}`;
  }

  const requiredSlots = task.requiredCrew?.reduce((sum, r) => sum + r.count, 0) || 1;
  const manualCandidates = task.status === 'QUEUED' && requiredSlots === 1
    ? workers.filter(w =>
        !w.offShift && canServe(w, task.categoryCode, task.aircraftType) &&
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
          <span className="text-[12px] truncate" style={{ color: 'var(--text-3)' }}>{task.tailNumber ? `${task.tailNumber} · ` : ''}{shortAircraft(task.aircraftType)}</span>
          <span className="flex-1" />
          {isCompleted
            ? <span className={`ui-tag ${task.closure === 'DEFERRED' ? 'ui-tag-warn' : 'ui-tag-ok'}`}>{task.closure === 'DEFERRED' ? 'Отложен MEL' : task.closure === 'NO_FAULT' ? 'Не подтв.' : 'Готово'}</span>
            : <span className={`ui-tag ${PRIORITY_TAG[task.priority]}`}>{PRIORITY_LABEL[task.priority]}</span>}
          <ChevronDown className={`w-4 h-4 transition-transform ${isExpanded ? 'rotate-180' : ''}`} style={{ color: 'var(--text-3)' }} />
        </div>

        <div className="mt-1.5 text-[13px] font-medium truncate">{task.defectLabel || task.categoryLabel}</div>

        {offStand && (
          <div className="mt-1 text-[12px] leading-snug" style={{ color: 'var(--danger)' }}>
            Борт вне стоянки{offStand.clearance ? ` · выезд по разрешению ${CLEARANCE_BY[offStand.zone]}, в расчёте ~${String(clearanceMinutes(offStand.zone)).replace('.', ',')} мин` : ''}
          </div>
        )}

        {task.escalation && !isCompleted && (task.escalation.reason === 'SLA_BREACH' || task.status === 'QUEUED') && (
          <div className="mt-1.5 text-[12px] font-medium" style={{ color: 'var(--danger)' }} title={task.escalation.message}>
            ⚠ Эскалация начальнику смены: {ESCALATION_TITLE[task.escalation.reason]}
          </div>
        )}

        {task.cascadeProposal && (
          <div className="mt-1.5 ui-card p-2 space-y-1.5" style={{ borderColor: 'var(--danger)' }} onClick={e => e.stopPropagation()}>
            <div className="text-[12px] leading-snug">
              Снять <b>{task.cascadeProposal.workerName}</b> с вызова {task.cascadeProposal.lowTaskId} ({shortStand(task.cascadeProposal.lowStandLabel)}, {task.cascadeProposal.repairStarted ? 'ремонт начат, ' : ''}выполнено {task.cascadeProposal.progressPct}%)? У борта через {fmtMin(task.cascadeProposal.etaMinutes)}.
            </div>
            {can(role, 'UNASSIGN_WORKER') ? (
              <div className="flex gap-1.5">
                <button className="ui-btn ui-btn-sm ui-btn-danger" onClick={() => onCascadeDecision(task.id, task.cascadeProposal!.workerId, true)}>Снять</button>
                <button className="ui-btn ui-btn-sm" onClick={() => onCascadeDecision(task.id, task.cascadeProposal!.workerId, false)}>Не снимать</button>
              </div>
            ) : (
              <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>{deniedReason(role, 'UNASSIGN_WORKER')}</div>
            )}
          </div>
        )}

        {!isCompleted && task.mcc && (
          <div className="mt-1.5">
            <MccDecisionCard
              task={task}
              decisionSec={getRegulation().mccDecisionSec}
              canDecide={!!m.onMccDecision && can(role, 'MCC_DECISION')}
              deniedText={deniedReason(role, 'MCC_DECISION')}
              workerName={id => workerById.get(id)?.name}
              onDecide={input => m.onMccDecision?.(task.id, input)}
              compact
            />
          </div>
        )}

        <div className="mt-1.5 flex items-center justify-between gap-2 text-[12px]">
          <span style={{ color: awaiting || task.waitingReason ? 'var(--warn)' : 'var(--text-2)' }}>{statusText}</span>
          {task.status === 'QUEUED' && task.emergencyHold && (
            <span className="shrink-0 font-semibold" style={{ color: 'var(--danger)' }} title="Вызов ждёт отбоя ЧС; время паузы в норматив не входит">пауза ЧС</span>
          )}
          {task.status === 'QUEUED' && !task.emergencyHold && !task.partHold && (
            <span className="num shrink-0" style={{ color: slaColor }} title={`Ждёт бригаду с момента вызова; норматив ${taskSla} мин от вызова`}>
              ждёт {fmtMin(queueMin)}{slaState === 'breach' ? ' · норматив сорван' : ` · осталось ${fmtMin(slaRemaining)}`}
            </span>
          )}
          {!isCompleted && task.status === 'DISPATCHED' && task.crew.length > 0 && (
            <span className="num shrink-0" style={{ color: slaColor }} title={`Прогноз: прождал ${fmtMin(queueMin)} + в пути ${fmtMin(task.maxEtaMinutes || 0)} против норматива ${taskSla} мин`}>
              {slaState === 'breach' ? `+${fmtMin(Math.abs(slaRemaining))} сверх ${taskSla}` : `запас ${fmtMin(slaRemaining)}`}
            </span>
          )}
        </div>

        {(task.status === 'DISPATCHED' || task.status === 'WORKING') && (
          <div className="ui-progress mt-2">
            <div style={{ width: `${awaiting ? 4 : barPct}%`, background: barColor }} />
          </div>
        )}

        {(task.status === 'QUEUED' || (task.status === 'DISPATCHED' && task.waitingReason)) && task.waitingReason && (
          <div className="mt-2 flex items-start gap-1.5 text-[12px] leading-snug" style={{ color: 'var(--warn)' }}>
            <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span>{cleanLabel(task.waitingReason)}</span>
          </div>
        )}
      </button>

      {/* Полуавтомат: вызов ждёт одобрения — открыть конструктор бригады */}
      {task.status === 'QUEUED' && task.awaitingApproval && (
        <div className="px-3 pb-3 -mt-1">
          <button type="button" className="ui-btn ui-btn-primary ui-btn-sm w-full justify-center" onClick={() => window.dispatchEvent(new CustomEvent('lineops:crew-builder', { detail: task.id }))}>
            Собрать бригаду
          </button>
        </div>
      )}

      {isExpanded && (
        <div className="px-3 pb-3 space-y-3 border-t" style={{ borderColor: 'var(--border)' }}>
          {/* Хронология: вызов → убытие → прибытие */}
          <div className="grid grid-cols-4 gap-2 pt-3 text-[12px]">
            <div>
              <div className="ui-label">Вызов</div>
              <div className="num mt-0.5">{task.createdAtSimSec != null ? formatSimClock(task.createdAtSimSec) : '—'}</div>
            </div>
            <div title="Сколько вызов ждал бригаду: от вызова до назначения (в очереди — растёт)">
              <div className="ui-label">Без бригады</div>
              <div className="num mt-0.5">{fmtMin(queueMin)}</div>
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
                    <span className="num text-[13px] font-semibold shrink-0" style={{ color: member.etaMinutes <= taskSla ? 'var(--text)' : 'var(--danger)' }}>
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
                    {m.onOpenChat && (
                      <button
                        className="ui-btn ui-btn-sm ui-btn-icon shrink-0 mr-1"
                        style={{ width: 28 }}
                        onClick={() => m.onOpenChat?.(member.workerId)}
                        title="Написать сотруднику в LineTime"
                        aria-label={`Чат: ${member.workerName}`}
                      >
                        <MessageSquare className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                      </button>
                    )}
                    <button
                      className="ui-btn ui-btn-sm ui-btn-icon shrink-0"
                      style={{ width: 28 }}
                      onClick={() => onOpenPhone(member.workerId)}
                      title="Открыть телефон этого сотрудника"
                      aria-label={`Телефон: ${member.workerName}`}
                    >
                      <Smartphone className="w-3.5 h-3.5" />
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

          {/* Деталь и (или) комплект оснастки со склада ЗИП: как попадут к борту и почему так */}
          {(task.part || task.tool) && (
            <div className="text-[12px] leading-relaxed rounded-lg px-2.5 py-2" style={{ background: 'var(--surface-2)', color: 'var(--text-2)' }}>
              <div className="flex items-center justify-between mb-1">
                <span className="ui-label">{task.part ? `Деталь · ${task.part.name}` : `Комплект · ${task.tool!.name}`}</span>
                {task.partPlan && (
                  <span className={`ui-tag ${task.partPlan.delivered && task.partPlan.mode !== 'NONE' ? 'ui-tag-ok' : 'ui-tag-warn'}`}>
                    {task.partPlan.delivered && task.partPlan.mode !== 'NONE' ? 'у борта'
                      : task.partPlan.mode === 'COURIER' ? `шаттл · ${task.partPlan.partEtaMin} мин`
                      : task.partPlan.mode === 'QUEUED' ? 'ждём шаттл'
                      : task.partPlan.mode === 'ORDER' ? 'нет на складах'
                      : task.partPlan.mode === 'VIA_STORE' ? 'инженер через склад' : 'нет маршрута'}
                  </span>
                )}
              </div>
              {task.partPlan
                ? task.partPlan.explanation
                : 'План доставки составится, когда будет назначена бригада.'}
              {task.part && task.tool && (
                <div className="mt-1" style={{ color: 'var(--text-3)' }}>С деталью — комплект «{task.tool.name}»: вернётся на склад после работ.</div>
              )}
              {(m.couriers?.length ?? 0) > 0 && (
                <div className="mt-1 num" style={{ color: 'var(--text-3)' }}>Свободно на складах: {stockLine(m.partsStock, (task.part ?? task.tool)!.name)}{task.part && task.tool ? ` · комплектов: ${stockLine(m.partsStock, task.tool.name)}` : ''}</div>
              )}
            </div>
          )}

          {/* Кто создал вызов и кто одобрил бригаду: логин и отпечаток устройства */}
          {(task.createdBy || task.approval) && (
            <div className="text-[12px] leading-relaxed space-y-0.5" style={{ color: 'var(--text-2)' }}>
              {task.createdBy && <div>Создал: <b>{task.createdBy.login}</b>{task.createdBy.device ? <span className="num" style={{ color: 'var(--text-3)' }}> · #{task.createdBy.device}</span> : null}</div>}
              {task.approval && (
                <div>
                  {task.approval.crewSize > 0 ? `Бригаду одобрил${task.approval.edited ? ' с правками' : ''}: ` : 'Отдал системе: '}
                  <b>{task.approval.by}</b>{task.approval.device ? <span className="num" style={{ color: 'var(--text-3)' }}> · #{task.approval.device}</span> : null}
                  <span className="num" style={{ color: 'var(--text-3)' }}> · {formatSimClock(task.approval.atSimSec)}</span>
                </div>
              )}
            </div>
          )}

          {task.overrideReason && (
            <div className="text-[12px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
              <div className="ui-label mb-1">Назначен вручную</div>
              {task.overrideReason}
            </div>
          )}

          {/* Обоснование назначения */}
          {task.crew.length > 0 && !task.overrideReason && !task.approval?.edited && (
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
                <button className="ui-btn" disabled={!manualWorkerByTask[task.id] || (manualReasonByTask[task.id] ?? '').trim().length < 3} onClick={() => onManualAssign(task.id, manualWorkerByTask[task.id], manualReasonByTask[task.id].trim())}>
                  Назначить
                </button>
              </div>
              <input className="ui-input mt-1.5 w-full" value={manualReasonByTask[task.id] ?? ''} maxLength={200} onChange={e => setManualReasonByTask(prev => ({ ...prev, [task.id]: e.target.value }))} placeholder="Причина (в журнал)" aria-label="Причина ручного назначения" />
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
                    {PRIORITY_LABEL[last.to]}: {last.by === 'ENGINEER' ? `инженер${last.workerName ? ` ${last.workerName}` : ''}` : last.by === 'MCC' ? 'решение MCC' : 'диспетчер'}, <span className="num">{formatSimClock(last.atSimSec)}</span>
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
}
