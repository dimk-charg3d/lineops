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
import { WeatherMode, CrewRequirement } from '../types';

export type VoiceAction = (
  | {
      type: 'CREATE_TASK';
      standId: string;
      defectId: string;
      defectName: string;
      priority: 'ROUTINE' | 'URGENT' | 'AOG';
      crewCount?: number;
      teamsCount?: number;
      /** Точный состав по квалификациям: «4 Б1 и 2 А» */
      crew?: CrewRequirement[];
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
        teamsCount?: number;
        crew?: CrewRequirement[];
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

/** Совпадает ли ключ из речи («101», «b12») с идентификатором или меткой стоянки («STAND_101», «St-101», «B12») */
export function standMatches(key: string, stand: { id: string; label?: string }): boolean {
  const k = key.toLowerCase().replace(/[^a-zа-я0-9]/g, '');
  if (!k) return false;
  return [stand.id, stand.label ?? ''].some(v => {
    const n = v.toLowerCase().replace(/[^a-zа-я0-9]/g, '');
    return n === k || n.replace(/^(stand|st)/, '') === k;
  });
}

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

/** Определение дефекта по ключевым словам; null, если в тексте нет ни одного ключевого слова */
export function matchDefect(text: string): { defectId: string; defectName: string } | null {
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

  return null;
}

/** Дефект по ключевым словам; по умолчанию — двигатель как наиболее частый */
export function extractDefectId(text: string): { defectId: string; defectName: string } {
  const found = matchDefect(text);
  if (found) return found;
  const d = DEFECT_TYPES[0];
  return { defectId: d.id, defectName: d.name };
}

const COUNT_WORDS: Record<string, number> = {
  один: 1, одну: 1, одна: 1, одного: 1, одно: 1,
  два: 2, две: 2, двух: 2, три: 3, трех: 3, четыре: 4, четырех: 4,
  пять: 5, пяти: 5, шесть: 6, шести: 6, семь: 7, семи: 7,
  восемь: 8, восьми: 8, девять: 9, девяти: 9, десять: 10, десяти: 10
};
const COUNT_RE = `(\\d+|${Object.keys(COUNT_WORDS).join('|')})`;
const PEOPLE_RE = '(?:человек[а-я]*|чел\\.?|специалист[а-я]*|мастер[а-я]*|инженер[а-я]*|техник[а-я]*)';
const TEAMS_RE = '(?:команд[а-я]*|бригад[а-я]*)';

const parseCount = (str: string): number => {
  const s = str.trim().toLowerCase();
  const d = parseInt(s, 10);
  return isNaN(d) ? (COUNT_WORDS[s] ?? 1) : d;
};

/**
 * Извлекает количество специалистов (людей) и число бригад (команд) из голосовой команды:
 * «4 человека», «двух специалистов», «2 бригады», «две команды по 3 человека»
 */
export function extractCrewAndTeamsCount(text: string): { crewCount?: number; teamsCount?: number } {
  const norm = text.toLowerCase().replace(/ё/g, 'е');
  let teamsCount: number | undefined;
  let crewCount: number | undefined;

  const teamsMatch = norm.match(new RegExp(`${COUNT_RE}\\s*${TEAMS_RE}`));
  if (teamsMatch) teamsCount = parseCount(teamsMatch[1]);

  const perTeamMatch = norm.match(new RegExp(`по\\s*${COUNT_RE}\\s*${PEOPLE_RE}`));
  if (perTeamMatch && teamsCount) {
    crewCount = teamsCount * parseCount(perTeamMatch[1]);
    teamsCount = undefined; // состав уже посчитан по людям
  } else {
    const crewMatch = norm.match(new RegExp(`${COUNT_RE}\\s*${PEOPLE_RE}`));
    if (crewMatch) crewCount = parseCount(crewMatch[1]);
  }

  return { crewCount, teamsCount };
}

const CAT_RE = '(?:b1|b2|[aа])(?![а-яa-z0-9])(?!\\s+также)';
const NOT_A_STAND = '(?!\\d)(?!\\s*(?:' + PEOPLE_RE + '|' + TEAMS_RE + '|' + CAT_RE + '|минут|мин|секунд))';
const STAND_TOKEN = '(?:[a-zа-я]-?)?\\d{1,4}';

const CREW_ITEM = `${COUNT_RE}\\s*(?:${PEOPLE_RE}|${TEAMS_RE}|${CAT_RE})`;
const CREW_CHAIN = `${CREW_ITEM}(?:\\s*(?:,|и|\\+|плюс)?\\s*${CREW_ITEM})*`;

/** Состав по квалификациям: «4 Б1 и 2 А» -> [{B1, 4}, {A, 2}] */
export function extractCrewComposition(text: string): CrewRequirement[] | undefined {
  const norm = text.toLowerCase().replace(/ё/g, 'е');
  const sum: Record<string, number> = {};
  for (const m of norm.matchAll(new RegExp(`${COUNT_RE}\\s*(${CAT_RE})`, 'g'))) {
    const cat = m[2].startsWith('b') ? m[2].toUpperCase() : 'A';
    sum[cat] = (sum[cat] ?? 0) + parseCount(m[1]);
  }
  const out = (['B1', 'B2', 'A'] as const).filter(c => sum[c] > 0).map(c => ({ categoryCode: c, count: sum[c] }));
  return out.length ? out : undefined;
}

/**
 * Находит все упоминания стоянок: «на 105», «стоянка 114», «стоянки 101, 102 и 103».
 * Возвращает номера в порядке следования и позицию начала каждого упоминания в тексте.
 */
export function extractStandMentions(text: string, knownStandIds: string[] = []): Array<{ standId: string; index: number; cont?: boolean }> {
  const norm = text.toLowerCase().replace(/ё/g, 'е');
  const out: Array<{ standId: string; index: number; cont?: boolean }> = [];
  const toKnown = (c: string) => {
    const up = c.toUpperCase();
    return knownStandIds.find(s => s.toUpperCase() === up)
      ?? knownStandIds.find(s => standMatches(c, { id: s })) ?? up;
  };

  const re = new RegExp(`(?:(стоянк[а-я]*|борт[а-я]*|мест[а-я]*|позици[а-я]*|г[еэ]йт[а-я]*)|(?<![а-я])на)\\s+(?:номер\\s+)?(${STAND_TOKEN})${NOT_A_STAND}`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(norm)) !== null) {
    out.push({ standId: toKnown(m[2]), index: m.index });
    // перечисление: «стоянки 101, 102 и 103», «на 105 и 114»
    const list = new RegExp(`\\s*(?:,|и|а также|потом)\\s*(${STAND_TOKEN})${NOT_A_STAND}`, 'y');
    list.lastIndex = re.lastIndex;
    let l: RegExpExecArray | null;
    while ((l = list.exec(norm)) !== null) {
      out.push({ standId: toKnown(l[1]), index: l.index, cont: true });
      list.lastIndex = re.lastIndex = list.lastIndex;
    }
  }
  return out;
}

/**
 * Быстрый офлайн-парсер авиационных голосовых команд
 */
export function parseVoiceCommandOffline(text: string, knownStandIds: string[] = []): VoiceAction {
  const raw = text.trim();
  let norm = raw.toLowerCase().replace(/ё/g, 'е');

  // Фонетическое исправление частых искажений Web Speech API в шуме
  norm = norm
    .replace(/(?<![а-яa-z])(а\s*ок|а\s*ог|ауг)(?![а-яa-z])/gi, 'aog')
    .replace(/(?<![а-яa-z])(б|бэ|бе)\s*-?\s*(\d{2})(?!\d)/gi, 'b$2')
    .replace(/(?<![а-яa-z])(цэ|си)\s*-?\s*(\d{2})(?!\d)/gi, 'c$2')
    .replace(/(?<![а-яa-z])(д|дэ|де)\s*-?\s*(\d{2})(?!\d)/gi, 'd$2')
    .replace(/(?<![а-яa-z])(е|э|иэ)\s*-?\s*(\d{2})(?!\d)/gi, 'e$2')
    .replace(/(?<![а-яa-z])(ф|эф)\s*-?\s*(\d{2})(?!\d)/gi, 'f$2')
    .replace(/(?<![a-z])([bcdef])\s+(\d{2})(?!\d)/gi, '$1$2')
    .replace(/(?<![а-яa-z])(б|бэ|b)\s*-?\s*(1|один)(?![\d])/gi, 'b1')
    .replace(/(?<![а-яa-z])(б|бэ|b)\s*-?\s*(2|два)(?![\d])/gi, 'b2')
    .replace(/движ[ое]к/gi, 'двигатель');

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

  const mentions = extractStandMentions(norm, knownStandIds);
  if (mentions.length === 0) {
    const standId = extractStandId(norm, knownStandIds);
    if (standId) mentions.push({ standId, index: 0 });
  }
  if (mentions.length > 0) {
    // Группа = упоминание «на 105» вместе с перечислением («на 105 и 114»). Состав, стоящий прямо перед «на …»
    // («2 А на е38»), относится к следующей группе, остальной — к предыдущей.
    const heads = mentions.map((mn, i) => ({ mn, i })).filter(({ mn, i }) => i === 0 || !mn.cont);
    const cuts = heads.map(({ mn }, g) => {
      if (g === 0) return 0;
      const prevEnd = heads[g - 1].mn.index;
      const gap = norm.slice(prevEnd, mn.index);
      const chain = gap.match(new RegExp(`(${CREW_CHAIN})\\s+$`));
      return chain ? prevEnd + (chain.index ?? 0) : mn.index;
    });
    const texts = cuts.map((c, g) => norm.slice(c, cuts[g + 1] ?? norm.length));
    const preamble = norm.slice(0, mentions[0].index);
    const crewOf = (t: string) => ({ ...extractCrewAndTeamsCount(t), crew: extractCrewComposition(t) });
    const own = texts.map(crewOf);
    const hasCrew = (c: ReturnType<typeof crewOf>) => !!(c.crewCount || c.teamsCount || c.crew);
    // состав назван один раз до перечисления («3 человека на 105 и на 114») — он общий
    const sharedByAll = heads.length > 1 && hasCrew(crewOf(preamble)) && !own.slice(1).some(hasCrew);
    const sharedDefect = matchDefect(preamble);
    const priorityOf = (t: string) => /\baog\b|аог|критическ|тревог|авария/i.test(t) ? 'AOG' as const
      : /срочн|быстр|экстренн/i.test(t) ? 'URGENT' as const : null;

    type Task = { standId: string; defectId: string; defectName: string; priority: 'AOG' | 'URGENT' | 'ROUTINE'; crewCount?: number; teamsCount?: number; crew?: CrewRequirement[] };
    const tasks: Task[] = [];
    heads.forEach(({ mn, i }, g) => {
      const standIds = [mn.standId, ...mentions.slice(i + 1).filter((x, k) => x.cont && mentions.slice(i + 1, i + 1 + k).every(y => y.cont)).map(x => x.standId)];
      const { defectId, defectName } = matchDefect(texts[g]) ?? sharedDefect ?? extractDefectId('');
      const crew = sharedByAll ? own[0] : own[g];
      for (const standId of standIds) {
        const task: Task = { standId, defectId, defectName, priority: priorityOf(texts[g]) ?? priority, crewCount: crew.crewCount, teamsCount: crew.teamsCount, crew: crew.crew };
        const same = tasks.find(t => t.standId === standId);
        if (!same) { tasks.push(task); continue; }
        // та же стоянка названа дважды («4 Б1 на е38 и 2 А на е38») — это один вызов с суммарным составом
        const byCat = new Map<string, number>();
        for (const r of [...(same.crew ?? []), ...(task.crew ?? [])]) byCat.set(r.categoryCode, (byCat.get(r.categoryCode) ?? 0) + r.count);
        same.crew = byCat.size ? (['B1', 'B2', 'A'] as const).filter(c => byCat.has(c)).map(c => ({ categoryCode: c, count: byCat.get(c)! })) : undefined;
        if (task.crewCount) same.crewCount = (same.crewCount ?? 0) + task.crewCount;
        if (task.teamsCount) same.teamsCount = Math.max(same.teamsCount ?? 0, task.teamsCount);
      }
    });

    if (tasks.length > 1) {
      return {
        type: 'BATCH_CREATE_TASKS',
        tasks,
        description: `Пакетное создание ${tasks.length} вызовов ОТО`,
        rawText: raw
      };
    }
    return {
      type: 'CREATE_TASK',
      ...tasks[0],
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
