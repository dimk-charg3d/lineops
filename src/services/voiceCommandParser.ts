/**
 * ============================================================================
 * ГОЛОСОВОЙ ПАРСЕР ДИСПЕТЧЕРА LINEOPS (Offline First + Fallback)
 * ----------------------------------------------------------------------------
 * Парсит голосовые команды начальника смены / диспетчера на русском языке:
 * - Вызов на стоянку с типом дефекта и приоритетом («Срочный вызов на стоянку 114, течь гидравлики»)
 * - Перевод в AOG («Борт на 105 объявляю AOG»)
 * - Управление погодой («Включи снегопад», «Погода ясно»)
 * - Управление симуляцией («Пауза», «Продолжить»)
 * - Запуск сценариев («Сценарий перехват AOG», «Сброс смены»)
 * ============================================================================
 */

import { DEFECT_TYPES } from '../constants';
import { WeatherMode } from '../types';

export type VoiceAction = (
  | {
      type: 'CREATE_TASK';
      standId: string;
      defectId: string;
      defectName: string;
      priority: 'ROUTINE' | 'URGENT' | 'AOG';
      crewCount?: number;
      description: string;
      rawText: string;
    }
  | {
      type: 'BATCH_CREATE_TASKS';
      tasks: Array<{
        standId: string;
        defectId: string;
        defectName: string;
        priority: 'ROUTINE' | 'URGENT' | 'AOG';
        crewCount?: number;
      }>;
      description: string;
      rawText: string;
    }
  | {
      type: 'PROMOTE_AOG';
      standId?: string;
      rawText: string;
    }
  | {
      type: 'SET_WEATHER';
      mode: WeatherMode;
      rawText: string;
    }
  | {
      type: 'TOGGLE_PAUSE';
      paused: boolean;
      rawText: string;
    }
  | {
      type: 'RUN_SCENARIO';
      scenarioId: string;
      scenarioName: string;
      rawText: string;
    }
  | {
      type: 'UNKNOWN';
      rawText: string;
      reason: string;
    }
) & {
  isAiEnhanced?: boolean;
};

// Таблица числительных для распознавания номеров стоянок словом
const NUMBER_WORDS: Record<string, number> = {
  ноль: 0, один: 1, одна: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5,
  шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10, одиннадцать: 11,
  двенадцать: 12, тринадцать: 13, четырнадцать: 14, пятнадцать: 15,
  шестнадцать: 16, семнадцать: 17, восемнадцать: 18, девятнадцать: 19,
  двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50,
  шестьдесят: 60, семьдесят: 70, восемьдесят: 80, девяносто: 90,
  сто: 100, двести: 200
};

/** Извлекает номер стоянки из фразы (цифрами или словами: «114», «сто четырнадцать», «двадцать один») */
export function extractStandId(text: string, knownStandIds: string[] = []): string | null {
  const norm = text.toLowerCase().replace(/ё/g, 'е');

  // 1. Прямое совпадение со списком известных стоянок
  for (const id of knownStandIds) {
    const reg = new RegExp(`(?:стоянк[а-я]*|борт[а-я]*|мест[а-я]*|позици[а-я]*)?\\s*\\b${id.toLowerCase()}\\b`, 'i');
    if (reg.test(norm)) return id;
  }

  // 2. Поиск префикса стоянки с цифрами (например: «стоянка 114», «борт 24», «112»)
  const digitMatch = norm.match(/(?:стоянк[а-я]*|борт[а-я]*|номер|мест[а-я]*|г[еэ]йт[а-я]*)?\s*([a-zа-я]?-?\d{1,4})/i);
  if (digitMatch && digitMatch[1]) {
    const candidate = digitMatch[1].toUpperCase();
    if (candidate.length >= 2 || /\d/.test(candidate)) {
      // Проверяем, есть ли такой среди известных или похож на номер
      const exact = knownStandIds.find(s => s.toUpperCase() === candidate);
      if (exact) return exact;
      return candidate;
    }
  }

  // 3. Поиск составного числительного («сто четырнадцать» -> 114)
  const words = norm.split(/\s+/);
  let total = 0;
  let foundNum = false;
  for (const w of words) {
    if (NUMBER_WORDS[w] !== undefined) {
      total += NUMBER_WORDS[w];
      foundNum = true;
    }
  }
  if (foundNum && total > 0) {
    const strVal = String(total);
    const exact = knownStandIds.find(s => s === strVal || s.endsWith(strVal));
    return exact || strVal;
  }

  return null;
}

/** Определение дефекта по ключевым словам */
export function extractDefectId(text: string): { defectId: string; defectName: string } {
  const norm = text.toLowerCase();

  // ATA 49: ВСУ / APU (проверяем перед двигателем, так как может быть "вспомогательная силовая установка")
  if (/всу|аварийный всу|apu|вспомогат/i.test(norm)) {
    const d = DEFECT_TYPES.find(x => x.id === 'ATA49')!;
    return { defectId: d.id, defectName: d.name };
  }
  // ATA 72: Двигатель
  if (/двигател|мотор|силов|турбин|реверс|масл.*двиг/i.test(norm)) {
    const d = DEFECT_TYPES.find(x => x.id === 'ATA72')!;
    return { defectId: d.id, defectName: d.name };
  }
  // ATA 32: Шасси, колеса, тормоза, гидравлика выпуска
  if (/шасси|колес|тормоз|стойк|пневматик|давлен.*шин|гидравлик/i.test(norm)) {
    const d = DEFECT_TYPES.find(x => x.id === 'ATA32')!;
    return { defectId: d.id, defectName: d.name };
  }
  // ATA 34: Навигация, авионика, радио
  if (/навигац|авионик|радио|диспле|радар|глубин|tcars|fms|gps/i.test(norm)) {
    const d = DEFECT_TYPES.find(x => x.id === 'ATA34')!;
    return { defectId: d.id, defectName: d.name };
  }
  // ATA 24: Электрика, генераторы, сеть
  if (/электр|генератор|питани|сеть|аккумулятор|шина/i.test(norm)) {
    const d = DEFECT_TYPES.find(x => x.id === 'ATA24')!;
    return { defectId: d.id, defectName: d.name };
  }

  // По умолчанию — дефект двигателя как наиболее частый
  const d = DEFECT_TYPES[0];
  return { defectId: d.id, defectName: d.name };
}

/**
 * Быстрый офлайн-парсер авиационных голосовых команд
 */
export function parseVoiceCommandOffline(text: string, knownStandIds: string[] = []): VoiceAction {
  const raw = text.trim();
  let norm = raw.toLowerCase().replace(/ё/g, 'е');

  // Фонетическое исправление частых искажений Web Speech API в шуме
  norm = norm
    .replace(/\b(а\s*ок|а\s*ог|ауг)\b/gi, 'aog')
    .replace(/\b(д|дэ)\s*(\d+)\b/gi, 'd$2')
    .replace(/\bдвижок\b/gi, 'двигатель');

  if (!norm) {
    return { type: 'UNKNOWN', rawText: raw, reason: 'Пустая голосовая команда' };
  }

  // 1. Управление симуляцией: Пауза / Пуск
  if (/^(пауза|останови|стоп|остановить|замри)/i.test(norm)) {
    return { type: 'TOGGLE_PAUSE', paused: true, rawText: raw };
  }
  if (/^(пуск|старт|продолжи|поехали|запуск|возобнови)/i.test(norm)) {
    return { type: 'TOGGLE_PAUSE', paused: false, rawText: raw };
  }

  // 2. Управление погодой
  if (/снег|метел|снегопад|буран/i.test(norm)) {
    return { type: 'SET_WEATHER', mode: 'BLIZZARD', rawText: raw };
  }
  if (/дожд|ливень|слякоть/i.test(norm)) {
    return { type: 'SET_WEATHER', mode: 'RAIN', rawText: raw };
  }
  if (/ясно|солн|хорош.*погод|чисто/i.test(norm)) {
    return { type: 'SET_WEATHER', mode: 'CLEAR', rawText: raw };
  }


  // 3. Запуск сценариев или сброс
  if (/сброс|очист.*смен/i.test(norm)) {
    return { type: 'RUN_SCENARIO', scenarioId: 'reset', scenarioName: 'Сброс смены', rawText: raw };
  }
  if (/сценар|запусти/i.test(norm)) {
    if (/aog|аог|перехват/i.test(norm)) {
      return { type: 'RUN_SCENARIO', scenarioId: 'aog', scenarioName: 'Перехват AOG', rawText: raw };
    }
    if (/детал|склад|запчаст|шаттл/i.test(norm)) {
      return { type: 'RUN_SCENARIO', scenarioId: 'part', scenarioName: 'Деталь со склада', rawText: raw };
    }
    if (/снег|метел/i.test(norm)) {
      return { type: 'RUN_SCENARIO', scenarioId: 'snow', scenarioName: 'Снегопад', rawText: raw };
    }
    if (/дефицит|мало люд/i.test(norm)) {
      return { type: 'RUN_SCENARIO', scenarioId: 'deficit', scenarioName: 'Дефицит персонала', rawText: raw };
    }
    if (/поток|нагрузк|аврал/i.test(norm)) {
      return { type: 'RUN_SCENARIO', scenarioId: 'hellish', scenarioName: 'Поток вызовов', rawText: raw };
    }
  }


  // 4. Перевод в AOG существующего борта
  if (/объяви.*aog|переведи.*aog|статус aog|тревог.*aog|аог/i.test(norm) && !/вызов|создай|новый/i.test(norm)) {
    const standId = extractStandId(norm, knownStandIds);
    return { type: 'PROMOTE_AOG', standId: standId || undefined, rawText: raw };
  }

  // 5. Создание вызова
  const isAog = /\baog\b|аог|критическ|тревог|авария/i.test(norm);
  const isUrgent = /срочн|быстр|экстренн/i.test(norm);
  const priority: 'AOG' | 'URGENT' | 'ROUTINE' = isAog ? 'AOG' : isUrgent ? 'URGENT' : 'ROUTINE';

  const standId = extractStandId(norm, knownStandIds);
  if (standId) {
    const { defectId, defectName } = extractDefectId(norm);
    return {
      type: 'CREATE_TASK',
      standId,
      defectId,
      defectName,
      priority,
      description: `Голосовая команда диспетчера: ${raw}`,
      rawText: raw
    };
  }

  return {
    type: 'UNKNOWN',
    rawText: raw,
    reason: 'Не удалось определить стоянки или тип команды'
  };
}
