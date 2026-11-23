/**
 * Вызов ОТО из стоянки и неисправности — одинаково для формы диспетчерской и
 * бота начальника смены. Для неисправности из каталога (faultCatalog)
 * приоритет, состав бригады, категория, глава ATA, спецтранспорт и деталь
 * берутся из каталога. Вызов по группе DEFECT_TYPES без конкретной
 * неисправности: срочный, состав бригады по группе. AOG справочник не включает: его отмечает диспетчер (опция aog).
 */
import type { CategoryCode, OtoTask, Stand, TaskPriority } from '../types';
import { DEFECT_TYPES, CrewRequirement, DefectType, getFaultById } from '../constants';
import type { FaultCatalogState } from '../constants/faultCatalog';
import { dispatchGroupOf } from '../constants/faultCatalog';
import { PART_BY_DEFECT } from './partsLogistics';
import { getRegulation, simulatedWorkSec, type Regulation } from './regulation';

/** Норматив по умолчанию; действующий задаётся в настройках (regulation.ts) */
export const SLA_LIMIT_MIN = 15;

/** Группы DEFECT_TYPES, по которым AOG бывает чаще всего. Приоритет сам не задаёт: AOG объявляет диспетчер галочкой */
export const isAogDefect = (id: string) => id === 'ATA72' || id === 'ATA49';

/**
 * Рассчитывает требуемый состав бригады:
 * - Если задано точное количество специалистов crewCount (любое 1..10+): распределяет по квалификациям
 *   (B1/B2 в зависимости от дефекта, плюс Cat-A помощники).
 * - Если задано число команд/бригад teamsCount (любое 1..5+): масштабирует регламентный состав дефекта.
 * - По умолчанию: регламентный состав неисправности из каталога или группы DEFECT_TYPES.
 */
export function calculateRequiredCrew(opts: {
  defect: Pick<DefectType, 'categoryCode' | 'requiredCrew'>;
  crewCount?: number;
  teamsCount?: number;
  requiredCrew?: CrewRequirement[];
}): CrewRequirement[] {
  if (opts.requiredCrew && opts.requiredCrew.length > 0) {
    return opts.requiredCrew;
  }

  const { defect, crewCount, teamsCount } = opts;
  const teams = typeof teamsCount === 'number' && teamsCount > 0 ? teamsCount : 1;

  if (typeof crewCount === 'number' && crewCount > 0) {
    const total = crewCount;
    if (defect.categoryCode === 'B2') {
      const b2Count = Math.max(1, Math.ceil(total * 0.5));
      const aCount = Math.max(0, total - b2Count);
      return [
        { categoryCode: 'B2', count: b2Count },
        ...(aCount > 0 ? [{ categoryCode: 'A' as const, count: aCount }] : [])
      ];
    } else {
      const b1Count = Math.max(1, Math.ceil(total * 0.6));
      const aCount = Math.max(0, total - b1Count);
      return [
        { categoryCode: 'B1', count: b1Count },
        ...(aCount > 0 ? [{ categoryCode: 'A' as const, count: aCount }] : [])
      ];
    }
  }

  if (teams > 1) {
    return defect.requiredCrew.map(r => ({
      categoryCode: r.categoryCode,
      count: r.count * teams
    }));
  }

  return defect.requiredCrew as CrewRequirement[];
}

export function buildCallTask(opts: {
  id: string;
  stand: Pick<Stand, 'id' | 'label' | 'aircraftType' | 'offStand'>;
  /** Какой борт стоит здесь сейчас; без него — обычный для этой стоянки тип */
  aircraftType?: string;
  tailNumber?: string;
  defectId?: string;
  faultId?: string;
  /** Неисправности нет в каталоге: своё описание, глава ATA и категория допуска */
  freeText?: { name: string; ata: string; categoryCode: CategoryCode; requiredCrew?: CrewRequirement[] };
  /** null — как принято для неисправности */
  needPart?: boolean | null;
  partName?: string;
  /** Борт на земле, вылет под угрозой. Только явное решение диспетчера, из справочника не берётся */
  aog?: boolean;
  /** Явный приоритет (по умолчанию 'URGENT'; при aog=true всегда 'AOG') */
  priority?: TaskPriority;
  crewCount?: number;
  teamsCount?: number;
  requiredCrew?: CrewRequirement[];
  /** Каталог смены: на сервере у бота смен несколько, общий модульный каталог не годится */
  catalog?: Partial<FaultCatalogState> | null;
  /** Регламент смены: от него норматив прибытия и сжатие работ */
  regulation?: Regulation;
}): OtoTask | null {
  const fault = opts.faultId ? getFaultById(opts.faultId, opts.catalog) : undefined;
  const free = fault ? undefined : opts.freeText;
  const effectiveDefectId = fault?.defectId ?? (free ? dispatchGroupOf(free.ata, free.categoryCode) : opts.defectId);
  if (!effectiveDefectId) return null;

  const defect = DEFECT_TYPES.find(d => d.id === effectiveDefectId);
  if (!defect) return null;

  const defaultPart = fault ? fault.part?.name : free ? undefined : PART_BY_DEFECT[defect.id];
  const needPart = opts.needPart ?? !!defaultPart;
  const priority: TaskPriority = opts.aog ? 'AOG' : (opts.priority ?? 'URGENT');
  const requiredCrew = calculateRequiredCrew({
    defect: fault ? { categoryCode: fault.category, requiredCrew: fault.requiredCrew } : defect,
    crewCount: opts.crewCount,
    teamsCount: opts.teamsCount,
    requiredCrew: opts.requiredCrew ?? (free?.requiredCrew ? free.requiredCrew : free ? [{ categoryCode: free.categoryCode, count: 1 }] : undefined)
  });
  const regulation = opts.regulation ?? getRegulation();

  return {
    id: opts.id,
    standId: opts.stand.id,
    standLabel: opts.stand.offStand ? opts.stand.label : `Стоянка ${opts.stand.label}`,
    aircraftType: opts.aircraftType ?? opts.stand.aircraftType,
    ...(opts.tailNumber ? { tailNumber: opts.tailNumber } : {}),
    categoryCode: fault?.category ?? free?.categoryCode ?? defect.categoryCode,
    categoryLabel: fault ? `ATA ${fault.ata}` : free ? `ATA ${free.ata}` : defect.ataLabel,
    defectLabel: fault ? fault.name : free ? free.name : defect.name,
    faultId: fault?.id,
    ata: fault?.ata ?? free?.ata,
    mel: fault?.mel,
    specialization: fault?.specialization,
    requiredVehicle: fault?.requiredVehicle,
    priority,
    status: 'QUEUED',
    part: needPart ? { name: opts.partName ?? defaultPart ?? 'сменный блок (LRU)' } : null,
    tool: fault?.tool ? { name: fault.tool.name } : null,
    requiredCrew,
    crew: [],
    arrivedCount: 0,
    maxEtaMinutes: 0,
    withinSla: true,
    slaLimitMinutes: regulation.slaMinutes,
    createdAt: new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }),
    elapsedWorkSec: 0,
    targetWorkSec: fault?.workSec != null ? simulatedWorkSec(fault.workSec, regulation) : 40
  };
}
