/** Состояние и расчёты панели диспетчера: раскрытая карточка, черновик вызова и предложение ядра, фильтры смены */
import { useEffect, useMemo, useState } from 'react';
import { buildEscalation } from '../../core/escalation';
import { Role } from '../../core/roles';
import { explainCandidates } from '../../services/candidateExplain';
import { DefectRequest, OtoTask, TaskCrewMember, Worker, Stand, Facility, CrewNotification, DispatchStat, CategoryCode, TaskPriority, PartPlan, CrewRequirement, AirfieldMode } from '../../types';
import type { DispatcherAlert } from '../../services/dispatcherAlerts';
import type { NewWorkerInput } from '../../engine/roster';
import type { MccDecisionInput } from '../../services/mcc';
import { getFaultById, filterFaults } from '../../constants';
import { suggestFaults } from '../../constants/faultCatalog';
import { Courier, PartsStock } from '../../services/partsLogistics';
import { buildCallTask } from '../../services/callFactory';
import type { DispatchCandidate } from '../../engine/types';
import { normalizeAircraftType } from '../../core/qualification';
import { registrationFor } from '../../services/techLog';
import { slaLimit, PRIORITY_RANK, UNASSIGN_REASONS } from './helpers';
import type { PanelTab } from '../RightPanel';

export interface RightPanelProps {
  airfieldMode?: AirfieldMode;
  dispatchMode?: 'AUTO' | 'SEMI';
  /** Шаттлы ЗИП смены */
  couriers?: Courier[];
  /** Подсказки диспетчеру: аномалии процесса и рассогласования (критерий 6.2.1) */
  dispatcherAlerts?: DispatcherAlert[];
  /** Остатки складов ЗИП */
  partsStock?: PartsStock;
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
  /** Заявки извне и их разбор: вызов создаёт диспетчер */
  requests: DefectRequest[];
  /** Код смены для ссылки экипажу; без сервера заявку снаружи не подать */
  reportRoom?: string;
  onRejectRequest: (requestId: string, reason: string) => void;
  onAddFaultType: (name: string, ata: string, category: CategoryCode, requiredCrew?: CrewRequirement[]) => void;
  onTriggerSlaAlert: (task: OtoTask) => void;
  onManualAssign: (taskId: string, workerId: string, reason?: string) => void;
  /** Отмена вызова с причиной: её видят инженер, журнал ТО и диаграмма Ганта */
  onCancelTask: (taskId: string, reason?: string) => void;
  /** Снять исполнителя с вызова (бригада в пути) с причиной */
  onUnassign: (taskId: string, workerId: string, reason: string) => void;
  /** Одобрить закрытие вызова диспетчером / CRS */
  onApproveCompletion?: (taskId: string, note?: string) => void;
  /** Вернуть вызов на доработку */
  onRejectCompletion?: (taskId: string, reason: string) => void;
  onCascadeDecision: (taskId: string, workerId: string, approve: boolean) => void;
  /** Регулировка таймера выполнения заявки: добавить/отнять секунды или задать остаток */
  onAdjustTaskTimer?: (taskId: string, deltaSec?: number, setRemainingSec?: number) => void;
  /** Решение MCC по дефекту после осмотра (начальник смены) */
  onMccDecision?: (taskId: string, input: MccDecisionInput) => void;
  /** Приоритет вызова в обе стороны; пересчёт очереди и назначений делает ядро */
  onSetPriority?: (taskId: string, priority: TaskPriority) => void;
  role: Role;
  onOpenPhone: (workerId: string) => void;
  /** Открыть чат LineTime с выбранным сотрудником / заявителем */
  onOpenChat?: (contactId: string) => void;
  onEditWorker: (worker: Worker) => void;
  /** Базы смены (ПТО, ангары) — куда можно поставить принятого */
  facilities?: Facility[];
  /** Принять сотрудника на смену по анкете */
  onAddWorker?: (worker: NewWorkerInput) => void;
  /** Снять свободного сотрудника со смены */
  onRemoveWorker?: (workerId: string) => void;
  onRunScenario: (scenarioId: string) => void;
  activeScenarioName: string;
  /** Предложение ядра назначения для черновика заявки (без изменения состояния) */
  previewDispatch: (task: OtoTask) => { crew: TaskCrewMember[]; waitingReason?: string; partPlan?: PartPlan; candidates?: DispatchCandidate[]; noRoute?: boolean };
}

/** Пустая анкета: категория B1, пешком, допуск на все типы ВС */
export const emptyHire = (baseId = ''): NewWorkerInput => ({
  lastName: '', firstName: '', middleName: '', position: '', phone: '',
  categoryCode: 'B1', baseId, vehicle: 'WALK', aircraftGroups: ['NARROW', 'WIDE', 'REGIONAL']
});

export function usePanelModel(p: RightPanelProps) {
  const { couriers = [], tab, onTabChange, selectedStandId, onSelectStand, stands, workers, tasks, dispatchStats, crewNotifications, simClockSec, onLaunchTask, onTriggerSlaAlert, onManualAssign, onCancelTask, onUnassign, onSetPriority, role, onOpenPhone, onEditWorker, facilities = [], onRunScenario, activeScenarioName, previewDispatch } = p;
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);
  const [cancelAsk, setCancelAsk] = useState<string | null>(null);
  const [manualWorkerByTask, setManualWorkerByTask] = useState<Record<string, string>>({});
  const [manualReasonByTask, setManualReasonByTask] = useState<Record<string, string>>({});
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
  // Борт на полосе или рулёжке — AOG сразу: он перекрывает движение
  useEffect(() => { setAog(!!stands.find(s => s.id === selectedStandId)?.offStand?.clearance); }, [faultId, selectedStandId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Вкладка «Смена»: поиск, база, приём на смену, снятие
  const [shiftQuery, setShiftQuery] = useState('');
  const [shiftBase, setShiftBase] = useState<string>('ALL');
  const [hireOpen, setHireOpen] = useState(false);
  const [hireDraft, setHireDraft] = useState<NewWorkerInput>(() => emptyHire());
  const [removeAsk, setRemoveAsk] = useState<string | null>(null);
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
  const active = useMemo(() => tasks.filter(t => t.status === 'DISPATCHED' || t.status === 'WORKING' || t.status === 'AWAITING_CLOSE'), [tasks]);
  const completed = useMemo(() => tasks.filter(t => t.status === 'COMPLETED'), [tasks]);
  const selectedStandOpenCalls = useMemo(() => tasks.filter(t => t.status !== 'COMPLETED' && t.standId === selectedStandId).length, [tasks, selectedStandId]);

  // Раскрываем карточку вызова, когда диспетчер выбрал его стоянку на карте
  const taskIdsKey = tasks.map(t => t.id).join('|');
  useEffect(() => {
    const onStand = tasks.find(t => t.status !== 'COMPLETED' && t.standId === selectedStandId);
    if (onStand) setExpandedTaskId(onStand.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedStandId, taskIdsKey]);

  // Борт не закреплён за стоянкой: диспетчер указывает, какой здесь стоит. На стоянке с открытым вызовом борт уже известен
  const standOpenCall = tasks.find(t => t.status !== 'COMPLETED' && t.standId === currentStand?.id);
  const [aircraftChoice, setAircraftChoice] = useState<{ standId: string; type: string; tail: string } | null>(null);
  const choice = aircraftChoice?.standId === currentStand?.id ? aircraftChoice : null;
  const draftAircraft = standOpenCall ? normalizeAircraftType(standOpenCall.aircraftType) : choice?.type || (currentStand ? normalizeAircraftType(currentStand.aircraftType) : '');
  const draftTailDefault = currentStand ? registrationFor(currentStand.id, draftAircraft) : '';
  const draftTailInput = standOpenCall?.tailNumber ?? choice?.tail ?? '';
  const draftTail = draftTailInput.length >= 2 ? draftTailInput : draftTailDefault;
  const setDraftAircraft = (type: string) => currentStand && setAircraftChoice({ standId: currentStand.id, type, tail: choice?.tail ?? '' });
  const setDraftTail = (tail: string) => currentStand && setAircraftChoice({ standId: currentStand.id, type: draftAircraft, tail });

  // «Принять» в плашке: обычная регистрация вызова со стоянкой и бортом из сообщения
  const [activeRequest, setActiveRequest] = useState<DefectRequest | null>(null);
  const startRequest = (r: DefectRequest) => {
    const stand = stands.find(s => s.id === r.standId);
    if (!stand) return;
    onSelectStand(stand.id);
    setAircraftChoice({ standId: stand.id, type: stand.aircraftType, tail: r.tailNumber ?? '' });
    setFaultId('');
    setFaultQuery('');
    setActiveRequest(r);
    onTabChange('NEW');
  };
  const requestSuggestions = useMemo(() => (activeRequest ? suggestFaults(activeRequest.text, 4) : []), [activeRequest]);

  const buildDraft = (id: string): OtoTask | null =>
    currentStand && faultId ? buildCallTask({ id, stand: currentStand, aircraftType: draftAircraft, tailNumber: draftTail, faultId, needPart, partName, aog }) : null;

  // Предложение считает то же ядро назначения, что и реальная отправка
  const preview = useMemo(() => {
    if (tab !== 'NEW') return null;
    const draft = buildDraft('DRAFT');
    return draft ? previewDispatch(draft) : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, faultId, needPart, aog, currentStand?.id, draftAircraft, taskIdsKey, workers.length, Math.floor(simClockSec / 2), previewDispatch]);

  const previewCrew = preview?.crew || [];
  // Начальник смены выбрал не предложенного: человек, причина, и сброс при смене вызова
  const [pick, setPick] = useState<{ workerId: string; reason: string } | null>(null);
  useEffect(() => { setPick(null); }, [faultId, currentStand?.id, draftAircraft]);
  const candidates = preview?.candidates ?? [];
  const recommendedId = previewCrew[0]?.workerId;
  const picked = pick && pick.workerId !== recommendedId ? candidates.find(c => c.workerId === pick.workerId) ?? null : null;
  const pickReady = !picked || pick!.reason.trim().length >= 3;
  const previewEta = previewCrew.length ? Math.max(...previewCrew.map(m => m.etaMinutes)) : 0;
  const previewWithinSla = previewCrew.length > 0 && previewEta <= slaLimit();

  // Объяснение отбора: кого и почему система не предложила (по основной категории неисправности)
  const explanation = useMemo(() => {
    if (tab !== 'NEW' || !selectedFault || !currentStand) return null;
    return explainCandidates({
      catCode: selectedFault.category,
      stand: { aircraftType: draftAircraft, id: currentStand.id },
      workers,
      tasks,
      simClockSec,
      requiredAuthorization: selectedFault.requiredAuthorization,
      isWorkerReachable: w => {
        if (!currentStand) return true;
        if (preview?.candidates && preview.candidates.some(c => c.workerId === w.id)) return true;
        if (preview?.noRoute || preview?.waitingReason?.includes('нет маршрута') || preview?.waitingReason?.includes('Проезд заблокирован')) {
          return false;
        }
        return true;
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, faultId, currentStand?.id, draftAircraft, workers, taskIdsKey, Math.floor(simClockSec / 2), preview?.waitingReason, preview?.noRoute]);

  const handleLaunch = () => {
    const task = buildDraft(`TASK-${Date.now().toString().slice(-5)}`);
    if (!task || !pickReady) return;
    if (activeRequest) { task.requestId = activeRequest.id; setActiveRequest(null); }
    task.maxEtaMinutes = picked ? picked.etaMinutes : previewEta;
    task.withinSla = picked ? picked.etaMinutes <= slaLimit() : previewWithinSla || previewCrew.length === 0;
    if (picked) { task.pinnedWorkerId = picked.workerId; task.overrideReason = pick!.reason.trim(); }
    const isNoRoute = !!preview?.noRoute || (preview?.waitingReason ? preview.waitingReason.includes('нет маршрута') || preview.waitingReason.includes('Проезд заблокирован') : false);
    if (isNoRoute) {
      task.noRoute = true;
      task.waitingReason = preview?.waitingReason;
    }
    // Если регламент недостижим или допущенных нет — фиксируем эскалацию начальнику смены
    task.escalation = buildEscalation({
      slaLimitMinutes: slaLimit(),
      bestEtaMinutes: previewCrew.length ? previewEta : null,
      busyQualified: explanation?.busyQualified.length ?? 0,
      notQualified: explanation?.rejected.length ?? 0,
      noRoute: isNoRoute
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

  // Статистика и уведомления по вызовам — одним проходом: журнал уведомлений растёт всю смену,
  // и перебор его для каждой карточки на каждом такте тормозил панель
  const statByTask = new Map(dispatchStats.map(s => [s.taskId, s]));
  const notesByTask = new Map<string, CrewNotification[]>();
  for (const n of crewNotifications) {
    if (n.status === 'CANCELLED') continue;
    const list = notesByTask.get(n.taskId);
    if (list) list.push(n); else notesByTask.set(n.taskId, [n]);
  }

  return { ...p, activeRequest, setActiveRequest, startRequest, requestSuggestions, manualReasonByTask, setManualReasonByTask, candidates, recommendedId, pick, setPick, picked, pickReady, standOpenCall, draftAircraft, draftTailInput, draftTailDefault, setDraftAircraft, setDraftTail, couriers, facilities, shiftQuery, setShiftQuery, shiftBase, setShiftBase, hireOpen, setHireOpen, hireDraft, setHireDraft, removeAsk, setRemoveAsk, expandedTaskId, setExpandedTaskId, showCompleted, setShowCompleted, cancelAsk, setCancelAsk, manualWorkerByTask, setManualWorkerByTask, unassignTarget, setUnassignTarget, unassignReason, setUnassignReason, faultId, setFaultId, systemId, setSystemId, faultQuery, setFaultQuery, standsOpen, setStandsOpen, standQuery, setStandQuery, needPartChoice, setNeedPartChoice, aog, setAog, shiftFilter, setShiftFilter, explainOpen, setExplainOpen, workerById, currentStand, selectedFault, searchResults, defaultPartName, needPart, partName, queued, active, completed, selectedStandOpenCalls, taskIdsKey, buildDraft, preview, previewCrew, previewEta, previewWithinSla, explanation, handleLaunch, statByTask, notesByTask };
}

export type PanelModel = ReturnType<typeof usePanelModel>;
