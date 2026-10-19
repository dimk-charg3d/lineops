/**
 * Вызов ОТО из стоянки и неисправности — одинаково для формы диспетчерской и
 * бота начальника смены: приоритет AOG для ВСУ и двигателя, состав бригады
 * по главе ATA, деталь со склада по умолчанию для неисправности.
 * Поддерживает детализированный каталог неисправностей (faultCatalog) со
 * специализацией и требуемым спецтранспортом.
 */
import type { OtoTask, Stand, TaskPriority } from '../types';
import { DEFECT_TYPES, CrewRequirement, DefectType, getFaultById } from '../constants';
import { PART_BY_DEFECT } from './partsLogistics';

export const SLA_LIMIT_MIN = 15;

/** Неисправности, при которых борт не может вылететь: вызов сразу AOG */
export const isAogDefect = (id: string) => id === 'ATA72' || id === 'ATA49';

/**
 * Рассчитывает требуемый состав бригады:
 * - Если задано точное количество специалистов crewCount (любое 1..10+): распределяет по квалификациям
 *   (B1/B2 в зависимости от дефекта, плюс Cat-A помощники).
 * - Если задано число команд/бригад teamsCount (любое 1..5+): масштабирует регламентный состав дефекта.
 * - По умолчанию: регламентный состав дефекта из DEFECT_TYPES.
 */
export function calculateRequiredCrew(opts: {
  defect: DefectType;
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
  stand: Pick<Stand, 'id' | 'label' | 'aircraftType'>;
  defectId?: string;
  faultId?: string;
  /** null — как принято для неисправности */
  needPart?: boolean | null;
  partName?: string;
  crewCount?: number;
  teamsCount?: number;
  requiredCrew?: CrewRequirement[];
}): OtoTask | null {
  const fault = opts.faultId ? getFaultById(opts.faultId) : undefined;
  const effectiveDefectId = opts.defectId || fault?.ataChapter;
  if (!effectiveDefectId) return null;

  const defect = DEFECT_TYPES.find(d => d.id === effectiveDefectId);
  if (!defect) return null;

  const defaultPart = fault?.part ? fault.part.name : PART_BY_DEFECT[defect.id];
  const needPart = opts.needPart ?? (fault ? !!fault.part : !!defaultPart);
  const priority: TaskPriority = isAogDefect(defect.id) ? 'AOG' : 'URGENT';
  const requiredCrew = calculateRequiredCrew({
    defect,
    crewCount: opts.crewCount,
    teamsCount: opts.teamsCount,
    requiredCrew: opts.requiredCrew ?? (fault?.requiredCrew ? fault.requiredCrew : undefined)
  });

  return {
    id: opts.id,
    standId: opts.stand.id,
    standLabel: `Стоянка ${opts.stand.label}`,
    aircraftType: opts.stand.aircraftType,
    categoryCode: defect.categoryCode,
    categoryLabel: defect.ataLabel,
    defectLabel: fault ? fault.name : defect.name,
    faultId: fault?.id,
    specialization: fault?.specialization,
    requiredVehicle: fault?.requiredVehicle,
    priority,
    status: 'QUEUED',
    part: needPart ? { name: opts.partName ?? defaultPart ?? 'сменный блок (LRU)' } : null,
    requiredCrew,
    crew: [],
    arrivedCount: 0,
    maxEtaMinutes: 0,
    withinSla: true,
    slaLimitMinutes: SLA_LIMIT_MIN,
    createdAt: new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }),
    elapsedWorkSec: 0,
    targetWorkSec: fault?.workSec ?? 40
  };
}
