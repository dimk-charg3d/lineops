/**
 * Вызов ОТО из стоянки и неисправности — одинаково для формы диспетчерской и
 * бота начальника смены: приоритет AOG для ВСУ и двигателя, состав бригады
 * по главе ATA, деталь со склада по умолчанию для неисправности.
 */
import type { OtoTask, Stand, TaskPriority } from '../types';
import { DEFECT_TYPES, CrewRequirement } from '../constants';
import { PART_BY_DEFECT } from './partsLogistics';

export const SLA_LIMIT_MIN = 15;

/** Неисправности, при которых борт не может вылететь: вызов сразу AOG */
export const isAogDefect = (id: string) => id === 'ATA72' || id === 'ATA49';

export function buildCallTask(opts: {
  id: string;
  stand: Pick<Stand, 'id' | 'label' | 'aircraftType'>;
  defectId: string;
  /** null — как принято для неисправности */
  needPart?: boolean | null;
  partName?: string;
}): OtoTask | null {
  const defect = DEFECT_TYPES.find(d => d.id === opts.defectId);
  if (!defect) return null;
  const defaultPart = PART_BY_DEFECT[defect.id];
  const needPart = opts.needPart ?? !!defaultPart;
  const priority: TaskPriority = isAogDefect(defect.id) ? 'AOG' : 'URGENT';
  return {
    id: opts.id,
    standId: opts.stand.id,
    standLabel: `Стоянка ${opts.stand.label}`,
    aircraftType: opts.stand.aircraftType,
    categoryCode: defect.categoryCode,
    categoryLabel: defect.ataLabel,
    defectLabel: defect.name,
    priority,
    status: 'QUEUED',
    part: needPart ? { name: opts.partName ?? defaultPart ?? 'сменный блок (LRU)' } : null,
    requiredCrew: defect.requiredCrew as CrewRequirement[],
    crew: [],
    arrivedCount: 0,
    maxEtaMinutes: 0,
    withinSla: true,
    slaLimitMinutes: SLA_LIMIT_MIN,
    createdAt: new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }),
    elapsedWorkSec: 0,
    targetWorkSec: 40
  };
}
