/**
 * ============================================================================
 * ЖУРНАЛ ТЕХНИЧЕСКОГО ОБСЛУЖИВАНИЯ (TECH LOG)
 * ----------------------------------------------------------------------------
 * Записи по образцу технического бортового журнала (Aircraft Technical Log)
 * и журнала смены линейной станции ТО: на каждый вызов — одна запись.
 *   - номер записи, бортовой номер и тип ВС, стоянка;
 *   - глава ATA, описание дефекта, источник, приоритет, возможность отложить
 *     по MEL;
 *   - исполнители с табельным номером и категорией свидетельства;
 *   - хронология: открытие, выезд, отказы и замены, прибытие, начало и конец
 *     работ; время прибытия против регламента 15 минут;
 *   - спецтехника и деталь ЗИП;
 *   - выполненные работы и запись о допуске к эксплуатации (CRS):
 *     подписывает специалист той категории, которая требуется для дефекта.
 *
 * Модуль ничего не хранит: запись собирается из истории вызовов,
 * уведомлений и состава смены, поэтому журнал одинаков в браузере и при
 * работе через сервер.
 * ============================================================================
 */

import type { CategoryCode, CrewNotification, DayPart, MccDecision, MccFinding, MelCategory, OtoTask, TaskClosure, TaskPriority } from '../types';
import type { DispatcherAlert } from './dispatcherAlerts';
import { ATA_CHAPTER_NAMES, MEL_INTERVAL_LABEL, VEHICLE_KIND_LABELS, getFaultById } from '../constants';
import { normalizeAircraftType } from '../core/qualification';
import { DAY_PART_PROFILES, taskLaborCost } from '../core/dayPart';
import { loadStoredOperatorProfile, loadStoredPartnerProfile, formatShortName } from './operatorProfile';
import { loadSession } from './serverLink';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

export type TechLogStatus = 'OPEN' | 'EN_ROUTE' | 'IN_WORK' | 'CLOSED' | 'CANCELLED';

export const TECH_LOG_STATUS_LABEL: Record<TechLogStatus, string> = {
  OPEN: 'Открыта',
  EN_ROUTE: 'Бригада в пути',
  IN_WORK: 'Работы на борту',
  CLOSED: 'Закрыта, CRS',
  CANCELLED: 'Снята'
};

export interface TechLogSigner {
  name: string;
  /** Табельный номер */
  tabNo: string;
  category: CategoryCode | string;
  roleTitle?: string;
}

export interface TechLogCrs extends TechLogSigner {
  /** Уникальный номер сертификата допуска ВС (CRS-SVO-101-0001-A4B7F9) */
  code: string;
  atSimSec: number;
  text: string;
  /** Контрольная сумма верификации целостности записи */
  hash: string;
  certifier: TechLogSigner;
  /** Вся бригада исполнителей, задействованная в устранении */
  crew: TechLogSigner[];
  /** Начальник смены ОТО */
  shiftLead: TechLogSigner;
  /** Диспетчер ОТО */
  dispatcher: TechLogSigner;
  /** Требуется подтверждение специалистом B1/B2 по ФАП-147 (при единоличной работе категории A на сложных работах) */
  requiresB1B2Confirmation?: boolean;
  /** Синоним флага подтверждения */
  requiresConfirmation?: boolean;
}

export interface TechLogEvent {
  atSimSec: number;
  text: string;
}

export interface TechLogShiftContext {
  shiftLeadName?: string;
  shiftLeadTabNo?: string;
  dispatcherName?: string;
  dispatcherTabNo?: string;
  dispatcherAlerts?: DispatcherAlert[];
}

export const DEFAULT_SHIFT_LEAD: TechLogSigner = {
  name: 'Начальник смены ОТО',
  tabNo: '0001',
  category: 'CHIEF',
  roleTitle: 'Начальник смены ОТО'
};

export const DEFAULT_DISPATCHER: TechLogSigner = {
  name: 'Диспетчер ОТО',
  tabNo: '0002',
  category: 'DISP',
  roleTitle: 'Диспетчер ОТО'
};

/** Быстрый хэш строки cyrb53 для формирования контрольного отпечатка CRS */
export function cyrb53(text: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).toUpperCase().padStart(8, '0');
}

export interface TechLogEntry {
  /** Номер записи в журнале смены («0007») */
  recordNo: string;
  taskId: string;
  status: TechLogStatus;
  /** Условный бортовой номер (RA-…): в модели борт определяется стоянкой */
  registration: string;
  aircraftType: string;
  stand: string;
  /** Глава ATA («32»); null — вызов по группе без конкретной неисправности */
  ata: string | null;
  ataName: string | null;
  defect: string;
  source: string;
  priority: TaskPriority;
  mel?: MelCategory;
  /** «Можно отложить по MEL, кат. C (10 суток)» или «Отложить нельзя» */
  melNote: string;
  openedAtSimSec: number;
  dispatchedAtSimSec?: number;
  arrivedAtSimSec?: number;
  workStartedAtSimSec?: number;
  closedAtSimSec?: number;
  /** Минуты от открытия до прибытия всей бригады */
  arrivalMin: number | null;
  /** Прибытие в регламент; null — бригада ещё не у борта */
  withinSla: boolean | null;
  crew: TechLogSigner[];
  /** Время суток вызова: от него зависит тариф */
  dayPart: DayPart;
  /** Человеко-часы в пути и на борту */
  manHours: number;
  /** Стоимость труда бригады, ₽ */
  laborCostRub: number;
  /** Множитель тарифа времени суток (1 — день, 1.2 — ночь) */
  laborFactor: number;
  equipment: string[];
  part: string | null;
  /** Выполненные работы — только у закрытой записи */
  action: string | null;
  crs: TechLogCrs | null;
  /** Флаг требования подтверждения B1/B2 по ФАП-147 */
  requiresB1B2Confirmation?: boolean;
  /** Вызов отменён диспетчерской: когда и почему (причина может быть пустой) */
  cancelled: { atSimSec: number; reason: string | null } | null;
  /** Закрыта без устранения: отложено по MEL или дефект не подтвердился */
  closure: TaskClosure | null;
  /** Запись об отсрочке по MEL: пункт, категория, срок, процедуры, плакард, кто решил */
  deferral: { melRef: string; mel: MelCategory | null; dueAtMs: number | null; procedures: { m: boolean; o: boolean }; placard: boolean; decidedBy: string; comment: string | null } | null;
  /** Время работы алгоритма назначения (мс) */
  algoDurationMs?: number;
  events: TechLogEvent[];
}

const CRS_TEXT = 'Работы выполнены в соответствии с действующей документацией по ТО. ВС к эксплуатации допущено.';
const NO_FAULT_CRS_TEXT = 'Осмотр выполнен, заявленный дефект не подтвердился. ВС к эксплуатации допущено.';
const dateRu = (ms?: number) => (ms ? new Date(ms).toLocaleDateString('ru-RU') : '—');
const deferralCrsText = (ref: string, mel: MelCategory | null, dueAtMs?: number) =>
  `ВС допущено к эксплуатации с отложенным дефектом по MEL ${ref}${mel ? `, кат. ${mel}` : ''}. Срок устранения — до ${dateRu(dueAtMs)}.`;
const MCC_FINDING_TEXT: Record<MccFinding, string> = { CONFIRMED: 'дефект подтверждён', AOG: 'вылет невозможен (AOG)', NOT_CONFIRMED: 'дефект не подтвердился' };
const MCC_DECISION_TEXT: Record<MccDecision, string> = { RECTIFY: 'устранить', DEFER: 'отложить по MEL', AOG: 'AOG — борт на земле', NO_FAULT: 'в допусках, дефект не подтвердился' };
const decidedByText = (by?: string) => (by === 'engineer' ? 'инженер на месте' : by === 'timeout' ? 'нет решения MCC в срок — устранить' : by === 'regulation' ? 'решение MCC выключено' : `MCC: ${by ?? '—'}`);

/** Условный бортовой номер, если в вызове номер не указан */
export function registrationFor(standId: string, aircraftType: string): string {
  let h = 0;
  for (const ch of standId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const tail = String(h % 1000).padStart(3, '0');
  return normalizeAircraftType(aircraftType) === 'Superjet 100' ? `RA-89${tail}` : `RA-73${tail}`;
}

/** Часы смены «ЧЧ:ММ:СС.мс» */
export function logClock(sec: number | undefined): string {
  if (sec == null) return '—';
  const total = Math.max(0, sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = Math.floor(total % 60);
  const ms = Math.floor((total - Math.floor(total)) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

function statusOf(t: OtoTask, activeIds?: ReadonlySet<string>): TechLogStatus {
  if (t.status === 'COMPLETED') return 'CLOSED';
  if (t.cancelledAtSimSec != null) return 'CANCELLED';
  if (activeIds && !activeIds.has(t.id)) return 'CANCELLED';
  if (t.status === 'WORKING') return 'IN_WORK';
  if (t.status === 'DISPATCHED') return 'EN_ROUTE';
  return 'OPEN';
}

function melNoteOf(priority: TaskPriority, mel?: MelCategory): string {
  if (mel) return `Можно отложить по MEL, кат. ${mel} (${MEL_INTERVAL_LABEL[mel]})`;
  return priority === 'ROUTINE' ? 'На вылет не влияет' : 'Отложить нельзя — устранить до вылета';
}

/**
 * Кто подписывает CRS согласно ФАП-147:
 * - Если задача требует B1/B2, в CRS подписывающим лицом должен выбираться специалист соответствующей
 *   категории B1/B2 из состава бригады;
 * - Если в бригаде нет требуемой категории дефекта, но есть B1/B2 специалист, выбирается он;
 * - Специалист категории A не имеет права единолично подписывать CRS на сложные работы (требующие B1/B2),
 *   при его назначении выставляется флаг требования подтверждения B1/B2.
 */
export function certifierOf(t: OtoTask, crew: TechLogSigner[]): TechLogSigner | null {
  if (crew.length === 0) return null;
  const isB1B2 = t.categoryCode === 'B1' || t.categoryCode === 'B2';

  // 1. Точное совпадение категории дефекта (B1 для B1, B2 для B2)
  const exact = crew.find(m => m.category === t.categoryCode);
  if (exact) return exact;

  // 2. Если задача требует B1/B2, выбирается специалист соответствующей категории B1/B2 из состава бригады
  if (isB1B2) {
    const bSigner = crew.find(m => m.category === 'B1' || m.category === 'B2');
    if (bSigner) return bSigner;
  }

  // 3. Иначе старший по рангу
  const rank: Record<string, number> = { B1: 0, B2: 0, A: 1 };
  return [...crew].sort((a, b) => (rank[a.category] ?? 9) - (rank[b.category] ?? 9))[0] ?? null;
}

/**
 * Проверка соблюдения требований ФАП-147:
 * Специалист категории A не имеет права единолично подписывать CRS на сложные работы (требующие квалификации B1 или B2).
 * Если задача требует B1/B2, а подписывающее лицо — категории A (или квалификация не соответствует),
 * выставляется флаг требования подтверждения B1/B2.
 */
export function checkRequiresB1B2Confirmation(t: OtoTask, certifier: TechLogSigner | null): boolean {
  if (!certifier) return false;
  const isB1B2 = t.categoryCode === 'B1' || t.categoryCode === 'B2';
  if (!isB1B2) return false;
  const isCorresponding = (t.categoryCode === 'B1' && certifier.category === 'B1') ||
                          (t.categoryCode === 'B2' && certifier.category === 'B2');
  return !isCorresponding;
}

/**
 * Определение начальника смены и диспетчера для оформления CRS:
 * 1. Явно переданные в контексте смены (context.shiftLeadName / dispatcherName);
 * 2. Профиль оператора из хранилища (loadStoredOperatorProfile / loadStoredPartnerProfile);
 * 3. Сессия текущего пользователя (login / workerId);
 * 4. Реальные данные инженера, выполнявшего работу (task.crew[0] или crew[1]), без фиктивных чужих фамилий;
 * 5. Служебные должности без хардкода фамилий.
 */
export function resolveSignersForTask(
  t: OtoTask,
  context?: TechLogShiftContext
): { shiftLead: TechLogSigner; dispatcher: TechLogSigner } {
  const storedLead = loadStoredOperatorProfile('SHIFT_LEAD')
    ?? (loadStoredPartnerProfile()?.role === 'SHIFT_LEAD' ? loadStoredPartnerProfile() : null);
  const storedDisp = loadStoredOperatorProfile('DISPATCHER')
    ?? (loadStoredPartnerProfile()?.role === 'DISPATCHER' ? loadStoredPartnerProfile() : null);

  const sessionDesk = loadSession('desk');
  const sessionEng = loadSession('engineer');
  const session = sessionDesk || sessionEng;

  const firstCrew = t.crew[0];
  const secondCrew = t.crew[1];

  let leadName = context?.shiftLeadName;
  let leadTab = context?.shiftLeadTabNo;

  if (!leadName) {
    if (storedLead) {
      leadName = storedLead.shortName || formatShortName(storedLead.fullName);
      leadTab = storedLead.tabNo;
    } else if (session?.role === 'SHIFT_LEAD') {
      leadName = session.login;
      leadTab = session.workerId || '0001';
    } else if (firstCrew) {
      leadName = firstCrew.workerName;
      leadTab = firstCrew.workerId;
    } else if (session?.login) {
      leadName = session.login;
      leadTab = session.workerId || '0001';
    } else {
      leadName = DEFAULT_SHIFT_LEAD.name;
      leadTab = DEFAULT_SHIFT_LEAD.tabNo;
    }
  }

  let dispName = context?.dispatcherName;
  let dispTab = context?.dispatcherTabNo;

  if (!dispName) {
    if (storedDisp) {
      dispName = storedDisp.shortName || formatShortName(storedDisp.fullName);
      dispTab = storedDisp.tabNo;
    } else if (session?.role === 'DISPATCHER') {
      dispName = session.login;
      dispTab = session.workerId || '0002';
    } else if (secondCrew) {
      dispName = secondCrew.workerName;
      dispTab = secondCrew.workerId;
    } else if (firstCrew) {
      dispName = firstCrew.workerName;
      dispTab = firstCrew.workerId;
    } else if (session?.login) {
      dispName = session.login;
      dispTab = session.workerId || '0002';
    } else {
      dispName = DEFAULT_DISPATCHER.name;
      dispTab = DEFAULT_DISPATCHER.tabNo;
    }
  }

  return {
    shiftLead: {
      name: leadName,
      tabNo: leadTab || '0001',
      category: 'CHIEF',
      roleTitle: 'Начальник смены ОТО'
    },
    dispatcher: {
      name: dispName,
      tabNo: dispTab || '0002',
      category: 'DISP',
      roleTitle: 'Диспетчер ОТО'
    }
  };
}

/**
 * activeIds — вызовы текущей смены; незавершённый вызов вне этого набора снят
 * (сценарий сменился, смена переконфигурирована) и закрывается без CRS.
 * context — ФИО и табельные номера начальника смены и диспетчера для оформления CRS.
 */
export function buildTechLog(
  tasks: OtoTask[],
  notifications: CrewNotification[] = [],
  activeIds?: ReadonlySet<string>,
  context?: TechLogShiftContext
): TechLogEntry[] {
  const ordered = [...tasks].sort((a, b) =>
    (a.createdAtSimSec ?? 0) - (b.createdAtSimSec ?? 0) || a.id.localeCompare(b.id));

  return ordered.map((t, i) => {
    const fault = t.faultId ? getFaultById(t.faultId) : undefined;
    const ata = t.ata ?? fault?.ata ?? null;
    // Настоящее время вызова; после ЧС отсчёт норматива (createdAtSimSec) сдвинут на паузу
    const openedAtSimSec = t.reportedAtSimSec ?? t.createdAtSimSec ?? 0;
    const slaFromSimSec = t.createdAtSimSec ?? openedAtSimSec;

    const crew: TechLogSigner[] = t.crew.map(m => ({ name: m.workerName, tabNo: m.workerId, category: m.categoryCode }));

    const equipment = Array.from(new Set(
      t.crew.map(m => m.borrowedVehicleKind).filter((k): k is NonNullable<typeof k> => !!k).map(k => VEHICLE_KIND_LABELS[k])
    ));
    if (equipment.length === 0 && t.requiredVehicle) equipment.push(VEHICLE_KIND_LABELS[t.requiredVehicle]);

    const arrivalMin = t.arrivedAtSimSec != null ? Math.round(((t.arrivedAtSimSec - slaFromSimSec) / 60) * 10) / 10 : null;

    const events: TechLogEvent[] = [{ atSimSec: openedAtSimSec, text: `Запись открыта: ${t.defectLabel || t.categoryLabel}` }];
    if (t.algoDurationMs != null) {
      events.push({ atSimSec: t.startedAtSimSec ?? openedAtSimSec, text: `Алгоритм назначения LineOps: выполнен за ${t.algoDurationMs} мс` });
    }
    if (t.overrideReason) {
      events.push({ atSimSec: openedAtSimSec, text: `Ручное назначение диспетчера: ${t.overrideReason}` });
    }
    if (t.approval) {
      events.push({
        atSimSec: t.approval.atSimSec,
        text: `Состав бригады утверждён (${t.approval.by === 'chief' ? 'Начальник смены' : 'Диспетчер'}): ${t.approval.edited ? 'с ручной корректировкой' : 'по алгоритму ядра'}`
      });
    }
    for (const p of t.priorityLog ?? []) {
      const byWho = p.by === 'DISPATCHER' ? 'Диспетчер' : p.by === 'MCC' ? 'Решение MCC' : (p.workerName ? `Инженер ${p.workerName}` : 'Инженер');
      events.push({
        atSimSec: p.atSimSec,
        text: `Изменение приоритета: ${p.from} → ${p.to} (${byWho})`
      });
    }
    if (t.cascadeApprovedWorkerId) {
      events.push({
        atSimSec: t.startedAtSimSec ?? openedAtSimSec,
        text: `Каскадное переназначение: привлечён инженер с другого борта по согласованию начальника смены`
      });
    }
    if (t.cascadeDeclinedWorkerIds?.length) {
      events.push({
        atSimSec: openedAtSimSec,
        text: `Каскадное переназначение отклонено начальником смены (сохранена плановая работа)`
      });
    }
    if (t.escalation) events.push({ atSimSec: openedAtSimSec, text: `Эскалация начальнику смены: ${t.escalation.message}` });
    for (const p of t.emergencyPauses ?? []) {
      events.push({ atSimSec: p.fromSimSec, text: `Пауза: ЧС «${p.label}», бригада в укрытии` });
      events.push({ atSimSec: p.toSimSec, text: `Отбой ЧС: вызов снова в подборе, пауза ${Math.round((p.toSimSec - p.fromSimSec) / 6) / 10} мин в регламент не входит` });
    }
    // Снятых диспетчером показываем по removedWorkers — с причиной, без дубля из уведомления
    const removedIds = new Set((t.removedWorkers ?? []).map(r => r.workerId));
    for (const n of notifications.filter(x => x.taskId === t.id)) {
      events.push({ atSimSec: n.sentAtSimSec, text: `Наряд ${n.workerName} (${n.categoryCode}), расчётное прибытие ${n.etaMinutes} мин` });
      if (n.respondedAtSimSec != null && n.status === 'ACCEPTED') events.push({ atSimSec: n.respondedAtSimSec, text: `${n.workerName}: «Принял», выезд` });
      // При отмене вызова целиком уведомления отдельными строками не дублируются: ниже одна запись об отмене
      if (n.respondedAtSimSec != null && (n.status === 'DECLINED' || n.status === 'CANCELLED') && !removedIds.has(n.workerId) && t.cancelledAtSimSec == null) {
        events.push({ atSimSec: n.respondedAtSimSec, text: `${n.workerName} снят с вызова${n.closeReason ? `: ${n.closeReason}` : ''}` });
      }
    }
    for (const r of t.removedWorkers ?? []) events.push({ atSimSec: r.atSimSec, text: `${r.workerName} снят с вызова: ${r.reason}` });
    const viaMember = t.crew.find(m => m.viaParkingId);
    const viaStore = t.partPlan?.mode === 'VIA_STORE';
    if (viaMember && viaStore) {
      const parkingName = viaMember.viaParkingId;
      const storeName = t.partPlan?.storeLabel || 'склад ЗИП';
      events.push({
        atSimSec: t.startedAtSimSec ?? openedAtSimSec,
        text: `Маршрут через 2 точки: база → автопарк (${parkingName}) → ${storeName} → стоянка ${t.standLabel}`
      });
    } else if (viaMember) {
      events.push({
        atSimSec: t.startedAtSimSec ?? openedAtSimSec,
        text: `Маршрут через автопарк (${viaMember.viaParkingId}): база → автопарк → стоянка ${t.standLabel}`
      });
    }
    if (t.partPlan && t.partPlan.mode !== 'NONE') events.push({ atSimSec: t.partPlan.plannedAtSimSec, text: `Деталь: ${t.partPlan.explanation}` });
    if (context?.dispatcherAlerts?.length) {
      const taskAlerts = context.dispatcherAlerts.filter(a =>
        a.taskId === t.id ||
        (a.standId && (a.standId === t.standId || a.standId === t.standLabel)) ||
        (a.workerId && t.crew.some(m => m.workerId === a.workerId))
      );
      for (const a of taskAlerts) {
        events.push({
          atSimSec: a.detectedAtSimSec ?? openedAtSimSec,
          text: `[${a.badge}] ${a.title}: ${a.message}. Рекомендация: ${a.recommendedAction}`
        });
      }
    }
    if (t.arrivedAtSimSec != null) events.push({ atSimSec: t.arrivedAtSimSec, text: `Бригада у борта через ${arrivalMin} мин${t.emergencyPauseSec ? ' (без паузы ЧС)' : ''} — ${arrivalMin! <= t.slaLimitMinutes ? 'в регламенте' : `регламент ${t.slaLimitMinutes} мин нарушен`}` });
    if (t.workStartedAtSimSec != null) events.push({ atSimSec: t.workStartedAtSimSec, text: t.mcc ? 'Начало работ на борту: осмотр' : 'Начало работ на борту' });
    // Осмотр и решение MCC
    const mcc = t.mcc;
    const noteText = t.engineerNote || mcc?.findingNote;
    if (mcc?.finding) {
      const atSimSec = mcc.findingAtSimSec ?? t.workStartedAtSimSec ?? openedAtSimSec;
      const by = mcc.findingBy === 'timeout' ? ' (нет ответа инженера — считается подтверждённым)' : mcc.findingBy === 'desk' ? ' (со слов инженера, отметила диспетчерская)' : '';
      events.push({ atSimSec, text: `Осмотр: ${MCC_FINDING_TEXT[mcc.finding] ?? mcc.finding}${by}${noteText ? ` — «${noteText}»` : ''}` });
      if (mcc.proposal?.decision === 'DEFER') events.push({ atSimSec, text: `Предложено отложить по MEL: ${mcc.proposal.reason}` });
    } else if (noteText) {
      events.push({ atSimSec: t.workStartedAtSimSec ?? openedAtSimSec, text: `Доклад инженера: «${noteText}»` });
    }
    if (mcc?.decision && mcc.decidedAtSimSec != null && !(mcc.decidedBy === 'engineer' && mcc.decision === 'RECTIFY')) {
      events.push({ atSimSec: mcc.decidedAtSimSec, text: `Решение: ${MCC_DECISION_TEXT[mcc.decision]} (${decidedByText(mcc.decidedBy)})${mcc.comment ? ` — ${mcc.comment}` : ''}` });
    }

    if (t.cancelledAtSimSec != null) {
      events.push({ atSimSec: t.cancelledAtSimSec, text: `Вызов отменён диспетчерской${t.cancelReason ? `: ${t.cancelReason}` : ''}` });
    }
    const status = statusOf(t, activeIds);
    const closed = status === 'CLOSED';
    const certifier = closed ? certifierOf(t, crew) : null;
    const closedAtSimSec = closed ? t.completedAtSimSec : undefined;
    const standClean = t.standLabel.replace(/^Стоянка\s*/i, '').trim() || t.standId;
    const recordNo = String(i + 1).padStart(4, '0');

    const { shiftLead, dispatcher } = resolveSignersForTask(t, context);

    let crs: TechLogCrs | null = null;
    const melOf = t.mel ?? fault?.mel ?? null;
    const requiresB1B2Confirmation = checkRequiresB1B2Confirmation(t, certifier);

    if (closed && certifier && closedAtSimSec != null) {
      const seed = `${t.id}:${recordNo}:${t.tailNumber || t.standId}:${standClean}:${t.defectLabel || t.categoryLabel || ''}:${crew.map(c => c.tabNo).join(',')}:${shiftLead.tabNo}:${dispatcher.tabNo}:${closedAtSimSec}`;
      const fullHash = bytesToHex(sha256(new TextEncoder().encode(seed))).toUpperCase();
      const hash = fullHash.slice(0, 8);
      const code = `CRS-SVO-${standClean}-${recordNo}-${hash.slice(0, 6)}`;
      let text = t.closure === 'DEFERRED'
        ? deferralCrsText(mcc?.melRef ?? 'MEL', melOf, mcc?.dueAtMs)
        : t.closure === 'NO_FAULT' ? NO_FAULT_CRS_TEXT : CRS_TEXT;

      if (requiresB1B2Confirmation) {
        text += ' (Требуется подтверждение B1/B2 по ФАП-147).';
      }

      crs = {
        ...certifier,
        atSimSec: closedAtSimSec,
        text,
        code,
        hash,
        certifier,
        crew,
        shiftLead,
        dispatcher,
        requiresB1B2Confirmation,
        requiresConfirmation: requiresB1B2Confirmation
      };

      const what = t.closure === 'DEFERRED' ? 'Дефект отложен по MEL' : t.closure === 'NO_FAULT' ? 'Дефект не подтвердился' : 'Работы завершены';
      const warnSuffix = requiresB1B2Confirmation ? ' [ТРЕБУЕТСЯ ПОДТВЕРЖДЕНИЕ B1/B2 (ФАП-147)]' : '';
      const crsDetails = ` · № ${code} [выпуск: ${certifier.name} (${certifier.category}), нач. смены: ${shiftLead.name}, диспетчер: ${dispatcher.name}]${warnSuffix}`;
      events.push({ atSimSec: closedAtSimSec, text: `${t.closure ? `${what}. ` : ''}CRS: ${certifier.name} (${certifier.category})${crsDetails}` });
    } else if (closed && closedAtSimSec != null) {
      const what = t.closure === 'DEFERRED' ? 'Дефект отложен по MEL' : t.closure === 'NO_FAULT' ? 'Дефект не подтвердился' : 'Работы завершены';
      events.push({ atSimSec: closedAtSimSec, text: what });
    }

    events.sort((a, b) => a.atSimSec - b.atSimSec);

    const part = t.part?.name ?? null;
    const labor = taskLaborCost(t);

    return {
      recordNo,
      taskId: t.id,
      status,
      registration: t.tailNumber ?? registrationFor(t.standId, t.aircraftType),
      aircraftType: t.aircraftType,
      stand: standClean,
      ata,
      ataName: ata ? ATA_CHAPTER_NAMES[ata] ?? null : null,
      defect: t.defectLabel || t.categoryLabel,
      source: fault && (fault.specialization === 'обработка замечаний экипажа' || fault.ata === '05') ? 'Замечание экипажа' : 'Вызов диспетчера ОТО',
      priority: t.priority,
      mel: t.mel ?? fault?.mel,
      melNote: melNoteOf(t.priority, t.mel ?? fault?.mel),
      openedAtSimSec,
      dispatchedAtSimSec: t.startedAtSimSec,
      arrivedAtSimSec: t.arrivedAtSimSec,
      workStartedAtSimSec: t.workStartedAtSimSec,
      closedAtSimSec,
      arrivalMin,
      withinSla: arrivalMin == null ? null : arrivalMin <= t.slaLimitMinutes,
      crew,
      dayPart: t.dayPart ?? 'DAY',
      manHours: labor.manHours,
      laborCostRub: labor.rub,
      laborFactor: labor.factor,
      equipment,
      part,
      action: !closed ? null
        : t.closure === 'DEFERRED' ? `Дефект отложен по MEL ${mcc?.melRef ?? ''}${melOf ? `, кат. ${melOf}` : ''}${mcc?.procedures?.m ? ', процедура (M) выполнена' : ''}${mcc?.procedures?.o ? ', процедура (O) передана экипажу' : ''}${mcc?.placard ? ', плакард INOP установлен' : ''}. Устранение — в срок по MEL.`
        : t.closure === 'NO_FAULT' ? `Осмотр выполнен, дефект не подтвердился${noteText ? `: «${noteText}»` : ''}.`
        : `${fault?.action ?? 'Неисправность устранена в соответствии с руководством по ТО (AMM).'}${noteText ? ` Причина / замечания инженера: «${noteText}».` : ''}${t.closeApproval?.note && !t.closeApproval.note.startsWith('CRS-') ? ` Примечание: «${t.closeApproval.note}».` : ''}`,
      crs,
      requiresB1B2Confirmation: crs?.requiresB1B2Confirmation ?? (closed ? requiresB1B2Confirmation : undefined),
      cancelled: t.cancelledAtSimSec != null ? { atSimSec: t.cancelledAtSimSec, reason: t.cancelReason ?? null } : null,
      closure: t.closure ?? null,
      deferral: t.closure === 'DEFERRED' && mcc ? {
        melRef: mcc.melRef ?? 'MEL', mel: melOf, dueAtMs: mcc.dueAtMs ?? null, procedures: mcc.procedures ?? { m: false, o: false },
        placard: !!mcc.placard, decidedBy: mcc.decidedBy ?? '—', comment: mcc.comment ?? null
      } : null,
      algoDurationMs: t.algoDurationMs,
      events: [...events].sort((a, b) => a.atSimSec - b.atSimSec)
    };
  });
}

/** Сводка журнала за смену */
export function techLogSummary(entries: TechLogEntry[]) {
  const arrived = entries.filter(e => e.arrivalMin != null);
  return {
    total: entries.length,
    closed: entries.filter(e => e.status === 'CLOSED').length,
    open: entries.filter(e => e.status !== 'CLOSED' && e.status !== 'CANCELLED').length,
    aog: entries.filter(e => e.priority === 'AOG').length,
    withinSla: arrived.filter(e => e.withinSla).length,
    arrived: arrived.length,
    laborCostRub: entries.reduce((s, e) => s + e.laborCostRub, 0),
    nightCalls: entries.filter(e => e.dayPart === 'NIGHT').length
  };
}

const csvCell = (v: string | number | null | undefined): string => {
  let s = v == null ? '' : String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Выгрузка журнала в CSV (разделитель «;» — открывается в Excel с русской локалью) */
export function techLogToCsv(entries: TechLogEntry[]): string {
  const head = ['№', 'Борт', 'Тип ВС', 'Стоянка', 'ATA', 'Дефект', 'Источник', 'Приоритет', 'MEL', 'Открыта', 'Выезд', 'Прибытие', 'Прибытие, мин', 'В регламенте', 'Начало работ', 'Закрыта', 'Время суток', 'Чел.-часов', 'Тариф', 'Стоимость труда, ₽', 'Бригада', 'Спецтехника', 'Деталь', 'Время алгоса, мс', 'Выполненные работы', 'CRS', 'Статус', 'Причина отмены', 'Отложено по MEL', 'Срок устранения'];
  const rows = entries.map(e => [
    e.recordNo, e.registration, e.aircraftType, e.stand, e.ata ?? '', e.defect, e.source, e.priority, e.melNote,
    logClock(e.openedAtSimSec), logClock(e.dispatchedAtSimSec), logClock(e.arrivedAtSimSec), e.arrivalMin ?? '',
    e.withinSla == null ? '' : e.withinSla ? 'да' : 'нет',
    logClock(e.workStartedAtSimSec), logClock(e.closedAtSimSec),
    DAY_PART_PROFILES[e.dayPart].label, e.manHours, `×${e.laborFactor}`, e.laborCostRub,
    e.crew.map(c => `${c.name} (${c.category}, таб. ${c.tabNo})`).join(', '),
    e.equipment.join(', '), e.part ?? '', e.algoDurationMs ?? '', e.action ?? '',
    e.crs ? `${e.crs.code} · ${e.crs.name} (${e.crs.category}) ${logClock(e.crs.atSimSec)} [нач: ${e.crs.shiftLead.name}, дисп: ${e.crs.dispatcher.name}]` : '',
    e.closure === 'DEFERRED' ? 'Закрыта, отложено по MEL' : e.closure === 'NO_FAULT' ? 'Закрыта, дефект не подтвердился' : TECH_LOG_STATUS_LABEL[e.status], e.cancelled?.reason ?? '',
    e.deferral ? `${e.deferral.melRef}${e.deferral.mel ? `, кат. ${e.deferral.mel}` : ''}` : '', e.deferral?.dueAtMs ? new Date(e.deferral.dueAtMs).toLocaleDateString('ru-RU') : ''
  ]);
  return [head, ...rows].map(r => r.map(csvCell).join(';')).join('\r\n');
}
