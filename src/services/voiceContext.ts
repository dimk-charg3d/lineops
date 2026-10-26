/**
 * Недавние вызовы для голосовых ссылок («ещё один на 16», «теперь тревога», «отмена»).
 * Стоянка в контексте называется так же, как её назовёт диспетчер и как её знает парсер: «10», а не «Стоянка 10».
 */
import type { OtoTask, Stand } from '../types';
import { DEFECT_TYPES } from '../constants';
import { FAULT_CATALOG } from '../constants/faultCatalog';
import type { VoiceContextCall } from './voiceCommandParser';

/** «Стоянка 10» → «10»: название вызова хранит подпись, а голосом называют номер */
export function voiceStandLabel(label: string): string {
  return label.replace(/^\s*стоянк[а-я]*\s*/i, '').trim();
}

/** Три последних вызова, новые первыми. tasks уже идут от новых к старым */
export function buildVoiceRecentCalls(tasks: OtoTask[], stands: Stand[], limit = 3): VoiceContextCall[] {
  return tasks.slice(0, limit).map(task => {
    const stand = stands.find(s => s.id === task.standId);
    const fault = task.faultId ? FAULT_CATALOG.find(f => f.id === task.faultId) : undefined;
    // Без каталожной неисправности глава ATA хранится в подписи категории («ATA 32») или в названии («Шасси и тормоза»)
    const byLabel = DEFECT_TYPES.find(d => d.ataLabel === task.categoryLabel || d.name === task.defectLabel);
    return {
      standId: stand?.label || voiceStandLabel(task.standLabel || '') || task.standId,
      defectId: fault?.defectId ?? byLabel?.id ?? (task.ata ? `ATA${task.ata}` : 'ATA72'),
      defectName: fault?.name ?? task.defectLabel ?? 'Неисправность',
      faultId: task.faultId,
      priority: task.priority,
      crew: task.requiredCrew,
      active: task.status !== 'COMPLETED'
    };
  });
}
