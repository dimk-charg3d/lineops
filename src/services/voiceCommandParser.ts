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

import { DEFECT_TYPES, defectClassByVoice, matchFaultByVoice } from '../constants';
import type { FaultCatalogState } from '../constants/faultCatalog';
import { ATA_CHAPTER_NAMES, VEHICLE_KIND_LABELS } from '../constants/faultCatalog';
import { WeatherMode, CrewRequirement, VehicleKind } from '../types';
import { resolveAirportCode } from './osmImport';
import { applyAviationPhonetics } from './voicePhonetics';

export interface AtomicIntentStep {
  id: 'defect' | 'priority' | 'crew_vehicle' | 'spare_part';
  title: string;
  detail: string;
  status: 'done' | 'pending';
}

export type VoiceAction = (
  | {
      type: 'COMPOSITE_DISPATCH';
      standId: string;
      aircraftReg?: string;
      defectId: string;
      defectName: string;
      faultId?: string;
      ataChapter?: string;
      priority: 'ROUTINE' | 'URGENT' | 'AOG';
      crewCount?: number;
      crew?: CrewRequirement[];
      requiredVehicle?: VehicleKind;
      vehicleLabel?: string;
      partName?: string;
      orderPart?: boolean;
      atomicSteps: AtomicIntentStep[];
      description: string;
      rawText: string;
    }
  | {
      type: 'CREATE_TASK';
      standId: string;
      defectId: string;
      defectName: string;
      faultId?: string;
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
        faultId?: string;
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
      /** «отмена 104», «отмена вызова на 104 и 115»: снять активные вызовы на названных стоянках */
      type: 'CANCEL_TASKS';
      standIds: string[];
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
      /** «скорость двадцать», «ускорь», «нормальная скорость»: число — множитель, faster/slower — на шаг */
      type: 'SET_SPEED';
      speed: number | 'faster' | 'slower';
      rawText: string;
    }
  | {
      type: 'RUN_SCENARIO';
      scenarioId: string;
      scenarioName: string;
      rawText: string;
    }
  /**
   * ЧС: «воздушная тревога», «режим ковёр на севере», «пожар на 104», «подозрительный предмет у 32».
   * zone — весь аэродром или комплекс; standId — круг вокруг стоянки (пожар, предмет)
   */
  | { type: 'DECLARE_EMERGENCY'; kind: 'AIR' | 'FIRE' | 'BOMB' | 'STORM'; zone: 'ALL' | 'NORTH' | 'SOUTH'; standId?: string; reason: string; rawText: string }
  /** «отбой», «отбой тревоги», «сними ЧС» */
  | { type: 'CLEAR_EMERGENCY'; rawText: string }
  /** «открой параметры»: окно параметров смены */
  | { type: 'OPEN_SETTINGS'; rawText: string }
  /** «закрой окно»: закрыть открытые окна поверх карты */
  | { type: 'CLOSE_WINDOWS'; rawText: string }
  /** «вернись в Шереметьево» */
  | { type: 'OPEN_SVO'; rawText: string }
  /** «открой свой полигон»: последняя своя схема */
  | { type: 'OPEN_CUSTOM'; rawText: string }
  /** «открой аэропорт Пулково», «перейди в Казань»: аэропорт из каталога России (query — как сказано) */
  | { type: 'OPEN_AIRPORT'; query: string; rawText: string }
  /** Пасхалки и кодовые фразы диспетчера */
  | { type: 'EASTER_EGG'; message: string; rawText: string }
  | {
      type: 'UNKNOWN';
      rawText: string;
      reason: string;
    }
) & {
  /** Номера стоянок, исправленные по ближайшей существующей: «E28» услышано → «E38» выбрано */
  corrections?: Array<{ heard: string; standId: string }>;
};

/** Недавний вызов, на который можно сослаться голосом: «ещё один на 16», «теперь тревога», «отмена» */
export interface VoiceContextCall {
  standId: string;
  defectId: string;
  defectName: string;
  faultId?: string;
  priority: 'ROUTINE' | 'URGENT' | 'AOG';
  crew?: CrewRequirement[];
  /** Вызов ещё не закрыт: его можно повысить или отменить */
  active: boolean;
}
/** Недавние вызовы, новые первыми. Пусто — ссылаться не на что, и фразы «про последний» не распознаются */
export interface VoiceContext {
  recent: VoiceContextCall[];
  catalog?: FaultCatalogState;
}

const NO_RECENT = 'Не распознано: нет недавнего вызова, на который можно сослаться';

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

/** Кириллица, похожая на латиницу: Web Speech пишет «А27», а на карте аэропорта из OSM стоянка «A27» */
const HOMOGLYPH: Record<string, string> = { а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', х: 'x' };
const latinLook = (s: string) => s.replace(/[авекмнорстх]/g, ch => HOMOGLYPH[ch]);

/** Ключ стоянки для точного сравнения: «STAND_101» и «101», «МС-01» и «MS-01», «1» и «01» — одно и то же */
export const standKey = (s: string) => {
  const norm = latinLook(s.toLowerCase().replace(/[^a-zа-я0-9]/g, ''));
  const clean = norm.replace(/^(stand|st|ms|mc|мс)/, '');
  const digits = clean.replace(/^0+/, '');
  return digits || clean;
};

/** Стоянка из списка по ключу из речи: сначала точное совпадение, потом нестрогое («b12» → «12», «1» → «MS-01») */
export function findStand<T extends { id: string; label?: string }>(key: string, stands: T[]): T | undefined {
  const k = standKey(key);
  return stands.find(s => standKey(s.id) === k || standKey(s.label ?? '') === k) ?? stands.find(s => standMatches(key, s));
}
const findKnown = (key: string, known: string[]) => findStand(key, known.map(id => ({ id })))?.id;

/** Совпадает ли ключ из речи («101», «1», «b12», «мс-01») с идентификатором или меткой стоянки */
export function standMatches(key: string, stand: { id: string; label?: string }): boolean {
  const k = standKey(key);
  if (!k) return false;
  const kId = standKey(stand.id);
  const kLabel = standKey(stand.label ?? '');
  if (k === kId || k === kLabel) return true;

  const kDigits = key.replace(/\D/g, '').replace(/^0+/, '');
  if (kDigits) {
    const idDigits = stand.id.replace(/\D/g, '').replace(/^0+/, '');
    const labelDigits = (stand.label ?? '').replace(/\D/g, '').replace(/^0+/, '');
    if (kDigits === idDigits || kDigits === labelDigits) return true;
  }
  const kWithoutLetter = k.replace(/^[bcdef]/, '');
  return [stand.id, stand.label ?? ''].some(v => {
    const n = standKey(v);
    return n === k || (kWithoutLetter.length > 0 && n === kWithoutLetter);
  });
}

/** Извлекает номер стоянки из фразы (цифрами или словами: «114», «сто четырнадцать», «двадцать один», «7», «МС-01») */
export function extractStandId(text: string, knownStandIds: string[] = []): string | null {
  const norm = normalizeSpeech(text);

  // 1. Прямое совпадение со списком известных стоянок (с учетом префиксов STAND_, MS-, МС-)
  for (const id of knownStandIds) {
    const clean = id.toLowerCase().replace(/^(stand|st|ms|mc)[_-]?/i, '');
    const num = clean.replace(/^0+/, '');
    const reg = new RegExp(`(?:стоянк[а-я]*|борт[а-я]*|мест[а-я]*|позици[а-я]*|г[еэ]йт[а-я]*)?\\s*\\b(?:мс|ms|mc)?[_-]?(${id.toLowerCase()}|${clean}|${num})\\b`, 'i');
    if (reg.test(norm)) return id;
  }

  // 2. Поиск префикса стоянки с буквами и цифрами (например: «стоянка МС-01», «борт 24», «МС-5», «борт 7»)
  const digitMatch = norm.match(/(?:стоянк[а-я]*|борт[а-я]*|номер|мест[а-я]*|г[еэ]йт[а-я]*)?\s*(?:(?:эм\s*эс|эм\s*си|мс|ms|mc)[_\s-]*)?([a-zа-я]?-?\d{1,4})/i);
  if (digitMatch && digitMatch[1]) {
    const candidate = digitMatch[1].toUpperCase();
    if (candidate.length >= 1 || /\d/.test(candidate)) {
      const exact = findKnown(candidate, knownStandIds);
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
    const exact = knownStandIds.find(s => s === strVal || s.endsWith(strVal) || standMatches(strVal, { id: s }));
    return exact || strVal;
  }

  return null;
}

/** Определение дефекта по ключевым словам; null, если в тексте нет ни одного ключевого слова */
export function matchDefect(text: string, catalog?: Partial<FaultCatalogState> | null): { defectId: string; defectName: string; faultId?: string } | null {
  const norm = text.toLowerCase();

  // --- Каталог неисправностей (наиболее точное соответствие) ---
  const f = matchFaultByVoice(norm, catalog);
  if (f) return { defectId: f.defectId, defectName: f.name, faultId: f.id };

  // --- Позиция не определилась: хотя бы класс дефекта по опорным словам ---
  const cls = defectClassByVoice(norm);
  if (cls) {
    const d = DEFECT_TYPES.find(x => x.id === cls)!;
    return { defectId: d.id, defectName: d.name };
  }

  return null;
}

/** Дефект по ключевым словам; по умолчанию — двигатель как наиболее частый */
export function extractDefectId(text: string, catalog?: Partial<FaultCatalogState> | null): { defectId: string; defectName: string; faultId?: string } {
  const found = matchDefect(text, catalog);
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
/** Число людей в составе: не больше двух знаков, иначе «на 104 а …» читалось бы как «104 техника категории A» */
const CREW_N_RE = `((?<!\\d)\\d{1,2}(?!\\d)|${Object.keys(COUNT_WORDS).join('|')})`;
const PEOPLE_RE = '(?:человек[а-я]*|чел\\.?|специалист[а-я]*|мастер[а-я]*|инженер[а-я]*)';
const TEAMS_RE = '(?:команд[а-я]*|бригад[а-я]*)';
/** Специалист по роли, как говорят на перроне: механик/слон — B1, авионик/авион — B2, техник/кабан — A */
const ROLE_RE = '(?:механик|двигателист|слон|авионик|авионщик|авион|электрик|радист|прибор[а-я]*ист|техник|кабан)[а-я]*';
const roleCategory = (w: string): 'B1' | 'B2' | 'A' =>
  /^(?:механик|двигателист|слон)/.test(w) ? 'B1' : /^(?:техник|кабан)/.test(w) ? 'A' : 'B2';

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
    // «отправьте двоих», «троих на 104»
    else {
      const group = norm.match(/(?<![а-я])(двоих|троих|четверых|пятерых|шестерых)(?![а-я])/);
      if (group) crewCount = { двоих: 2, троих: 3, четверых: 4, пятерых: 5, шестерых: 6 }[group[1]];
    }
  }

  return { crewCount, teamsCount };
}

// «а» как категория только перед концом, запятой, «и», «на», числом: иначе это союз («на 7 а нет, на 16»)
const CAT_RE = '(?:b1|b2|[aа](?=\\s*(?:$|[,.;:+]|(?:и|плюс|на|к|в|по|для|b1|b2)(?![а-я])|\\d)))(?![а-яa-z0-9])';
const NOT_A_STAND = '(?!\\d)(?!\\s*(?:' + PEOPLE_RE + '|' + TEAMS_RE + '|' + ROLE_RE + '|' + CAT_RE + '|минут|мин|секунд|раз(?![а-я])))';
// номер с буквой спереди («b12», «м12») или сзади («67a»: буква латиницей — её ставит spellStandLetters по карте)
const STAND_TOKEN = '(?:[a-zа-я]-?)?\\d{1,4}(?:[a-z](?![a-zа-я]))?';

const CREW_ITEM = `${COUNT_RE}\\s*(?:${PEOPLE_RE}|${TEAMS_RE}|${ROLE_RE}|${CAT_RE})`;
const CREW_CHAIN = `${CREW_ITEM}(?:\\s*(?:,|и|\\+|плюс)?\\s*${CREW_ITEM})*`;

/** Состав по квалификациям: «4 Б1 и 2 А» -> [{B1, 4}, {A, 2}]; «два механика и авионщик» -> [{B1, 2}, {B2, 1}] */
export function extractCrewComposition(text: string): CrewRequirement[] | undefined {
  const norm = text.toLowerCase().replace(/ё/g, 'е');
  const sum: Record<string, number> = {};
  for (const m of norm.matchAll(new RegExp(`${CREW_N_RE}\\s*(${CAT_RE})`, 'g'))) {
    const cat = m[2].startsWith('b') ? m[2].toUpperCase() : 'A';
    sum[cat] = (sum[cat] ?? 0) + parseCount(m[1]);
  }
  // роль без числа — один человек: «механика и техника»
  for (const m of norm.matchAll(new RegExp(`(?<![а-я])(?:${CREW_N_RE}\\s+)?(${ROLE_RE})`, 'g'))) {
    // «авионика» без числа — система (ATA 34), а не человек: «на 133 авионика»
    if (!m[1] && /^авионик(?:а|у|е|ой|и)$/.test(m[2])) continue;
    const cat = roleCategory(m[2]);
    sum[cat] = (sum[cat] ?? 0) + (m[1] ? parseCount(m[1]) : 1);
  }
  const out = (['B1', 'B2', 'A'] as const).filter(c => sum[c] > 0).map(c => ({ categoryCode: c, count: sum[c] }));
  return out.length ? out : undefined;
}

/** Сопоставление названий спецтехники перрона с кодами VehicleKind */
export const SPOKEN_VEHICLES: Array<{ pattern: RegExp; kind: VehicleKind; label: string }> = [
  { pattern: /гидротележк[а-я]*|гидроустановк[а-я]*/i, kind: 'HYDRAULIC_CART', label: 'Гидротележка' },
  { pattern: /автовышк[а-я]*|подъемник[а-я]*|гидроподъемник[а-я]*/i, kind: 'LIFT', label: 'Автовышка' },
  { pattern: /апа|аэродромн[а-я]*\s+источник|наземн[а-я]*\s+питани[а-я]*/i, kind: 'GPU', label: 'АПА (наземное питание)' },
  { pattern: /азотк[а-я]*|азотозарядн[а-я]*|баллон[а-я]*\s+азот/i, kind: 'NITROGEN_CART', label: 'Азотозарядная станция' },
  { pattern: /маслозаправщик[а-я]*|масловоз[а-я]*/i, kind: 'OIL_TRUCK', label: 'Маслозаправщик' },
  { pattern: /бороскоп[а-я]*/i, kind: 'BORESCOPE_CART', label: 'Тележка бороскопа' },
  { pattern: /машин[а-я]*\s+замены\s+колес|домкрат[а-я]*/i, kind: 'WHEEL_CHANGE_TRUCK', label: 'Машина замены колёс' },
  { pattern: /увз|установк[а-я]*\s+воздушного\s+запуск/i, kind: 'AIR_START_UNIT', label: 'УВЗ (воздушный запуск)' },
  { pattern: /кпа|лаборатори[а-я]*\s+авионик/i, kind: 'AVIONICS_TEST_SET', label: 'Лаборатория авионики (КПА)' },
  { pattern: /тза|топливозаправщик/i, kind: 'FUEL_TRUCK', label: 'ТЗА' }
];

export function extractVehicleFromSpeech(text: string): { kind: VehicleKind; label: string } | null {
  for (const v of SPOKEN_VEHICLES) {
    if (v.pattern.test(text)) {
      return { kind: v.kind, label: v.label };
    }
  }
  return null;
}

/** Извлечение брони детали со склада ЗИП (логистика) */
export function extractPartFromSpeech(text: string): { partName: string; orderPart: boolean } | null {
  const norm = text.toLowerCase();
  const partMention = norm.match(/(?:закажи(?:те)?|забронируй(?:те)?|выдай(?:те)?|доставь(?:те)?|нужен|нужна|привези(?:те)?|возьми(?:те)?)\s+(.+?)(?:\s+(?:со?\s+склада|из\s+зип|в\s+логистик[а-я]*|$))/i)
    || norm.match(/(?:со?\s+склада|из\s+зип|зип)\s+(?:нужен|нужна|закажи(?:те)?|забронируй(?:те)?)\s+(.+?)(?:$|[,.])/i)
    || norm.match(/\b(штуцер(?:а|ом|у)?(?:\s+гидросистем[а-я]*)?|фильтр|датчик|клапан|прокладк[а-я]*|манжет[а-я]*|насос|блок)\b/i);

  if (partMention) {
    const raw = (partMention[1] || partMention[0]).trim();
    const clean = raw.replace(/^(?:со?\s+склада|из\s+зип|деталь|запчасть)\s+/i, '').trim();
    let display = clean.charAt(0).toUpperCase() + clean.slice(1);
    if (/штуцер/i.test(display)) {
      display = 'Штуцер гидросистемы (MS21900-4)';
    }
    return { partName: display, orderPart: true };
  }
  if (/(?:закажи|забронируй)\s+.*со?\s+склада/i.test(norm) || /склад\S*\s+зип/i.test(norm)) {
    return { partName: 'Комплект ЗИП со склада', orderPart: true };
  }
  return null;
}

/** «б1», «b2»: категория специалиста, а не место: standMatches отбрасывает букву, и «b2» совпало бы со стоянкой 2 */
const CATEGORY_TOKEN = /^[bб]-?[12]$/i;

/**
 * Находит все места в фразе. Граница вызова всегда проходит по месту, а не по словам причины,
 * поэтому разбиение не зависит от размера словаря неисправностей: причина это любой текст между местами.
 *
 * Места бывают двух видов:
 *  - с предлогом или словом-указателем: «на 105», «стоянка 114», «стоянки 101, 102 и 103»;
 *  - «голые»: «104 течь масла, 16 шасси». Такой номер принимается только если он есть в списке стоянок
 *    и стоит в начале фразы или после разделителя (запятая, тире, «потом», «далее», «затем»), иначе
 *    «двигатель 2» или «давление 5» превратились бы в отдельные вызовы.
 * Возвращает места в порядке следования и позицию начала каждого.
 */
export function extractStandMentions(text: string, knownStandIds: string[] = []): Array<{ standId: string; index: number; cont?: boolean }> {
  const norm = text.toLowerCase().replace(/ё/g, 'е');
  const out: Array<{ standId: string; index: number; cont?: boolean }> = [];
  const spans: Array<[number, number]> = [];
  const toKnown = (c: string) => {
    const up = c.toUpperCase();
    return findKnown(c, knownStandIds) ?? up;
  };
  // перечисление после места: «стоянки 101, 102 и 103», «на 105 и 114»; возвращает позицию конца перечисления
  const continueList = (from: number): number => {
    const list = new RegExp(`\\s*(?:,|и|а также|потом)\\s*(${STAND_TOKEN})${NOT_A_STAND}`, 'y');
    list.lastIndex = from;
    let end = from;
    let l: RegExpExecArray | null;
    while ((l = list.exec(norm)) !== null) {
      out.push({ standId: toKnown(l[1]), index: l.index, cont: true });
      end = list.lastIndex;
    }
    spans.push([from, end]);
    return end;
  };

  // «по 104», «у 115», «к 133» тоже место, но только если такая стоянка есть: «по 3», «к 5 минутам» — не места
  const re = new RegExp(`(?:(стоянк[а-я]*|борт[а-я]*|мест[а-я]*|позици[а-я]*|г[еэ]йт[а-я]*|(?<![а-я])(?:мс|эмэс))|(?<![а-я])(на|по|у|ко?))\\s+(?:номер\\s+)?(${STAND_TOKEN})${NOT_A_STAND}`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(norm)) !== null) {
    const weakPrep = m[2] && m[2] !== 'на';
    if (weakPrep && !knownStandIds.some(s => s.toUpperCase() === m![3].toUpperCase() || standMatches(m![3], { id: s }))) continue;
    out.push({ standId: toKnown(m[3]), index: m.index });
    spans.push([m.index, re.lastIndex]);
    re.lastIndex = continueList(re.lastIndex);
  }

  if (knownStandIds.length > 0) {
    const START = '^(?:(?:вызов[а-я]*|создай(?:те)?|отправь(?:те)?|новый|срочн[а-я]*|тревог[а-я]*|aog|аог)\\s+){0,3}';
    const SEP = '[,;:]\\s*|\\s[-–—]\\s+|(?<![а-я])(?:потом|далее|затем|дальше|еще|следующ[а-я]*)\\s+';
    const bare = new RegExp(`(?:${START}|${SEP})(${STAND_TOKEN})${NOT_A_STAND}`, 'g');
    while ((m = bare.exec(norm)) !== null) {
      const at = m.index + m[0].length - m[1].length;
      const known = knownStandIds.some(s => s.toUpperCase() === m![1].toUpperCase() || standMatches(m![1], { id: s }));
      if (!known || CATEGORY_TOKEN.test(m[1]) || spans.some(([s, e]) => at >= s && at < e)) continue;
      out.push({ standId: toKnown(m[1]), index: at });
      spans.push([at, at + m[1].length]);
      bare.lastIndex = continueList(at + m[1].length);
    }
    // Речь без знаков препинания: «104 течь масла тревога 16 шасси». Место без разделителя принимается, если
    // перед ним уже есть место, номер из двух и более знаков (одна цифра это скорее номер агрегата: «двигатель 2»),
    // дальше не стоит единица измерения, а слово слева не называет величину («давление 16», «уровень 20»).
    const first = out.length ? Math.min(...out.map(o => o.index)) : -1;
    if (first >= 0) {
      const loose = /(?<=[а-яa-z0-9]\s)((?:[a-zа-я]-?\d{1,4}|\d{2,4})(?:[a-z](?![a-zа-я]))?)(?!\d)(?!\s*(?:бар|атм|процент|%|градус|гц|рпм|об|мм|см|метр|кг|литр|узл|вольт|ампер|раз|штук|час|секунд|минут|мин))/g;
      const QUANTITY = /(?:давлен|уровен|температур|напряжен|скорост|высот|угол|ток|обороты|вес|масс|номер|рейс|№)[а-я]*$/;
      while ((m = loose.exec(norm)) !== null) {
        const at = m.index;
        if (at <= first || spans.some(([s, e]) => at >= s && at < e)) continue;
        const prev = norm.slice(0, at).trimEnd().split(/\s+/).pop() ?? '';
        if (QUANTITY.test(prev) || CATEGORY_TOKEN.test(m[1])) continue;
        if (!knownStandIds.some(s => s.toUpperCase() === m![1].toUpperCase() || standMatches(m![1], { id: s }))) continue;
        out.push({ standId: toKnown(m[1]), index: at });
        spans.push([at, at + m[1].length]);
        loose.lastIndex = continueList(at + m[1].length);
      }
    }
    out.sort((x, y) => x.index - y.index);
  }
  return out;
}

// ---------- числа словами → цифры ----------
const UNITS: Record<string, number> = {
  ноль: 0, один: 1, одна: 1, одну: 1, одно: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9,
  десять: 10, одиннадцать: 11, двенадцать: 12, тринадцать: 13, четырнадцать: 14, пятнадцать: 15, шестнадцать: 16,
  семнадцать: 17, восемнадцать: 18, девятнадцать: 19
};
const TENS: Record<string, number> = { двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, шестьдесят: 60, семьдесят: 70, восемьдесят: 80, девяносто: 90 };
const HUNDREDS: Record<string, number> = { сто: 100, двести: 200, триста: 300, четыреста: 400, пятьсот: 500 };
const ORDINAL_IRREGULAR: Record<string, string> = {
  перв: 'один', втор: 'два', трет: 'три', четверт: 'четыре', седьм: 'семь', восьм: 'восемь', сороков: 'сорок', сот: 'сто'
};

/** «сто четырнадцатая» → «114», «двадцать четыре» → «24», «пятая» → «5» */
function wordNumber(w: string): { kind: 'h' | 't' | 'u'; v: number } | null {
  // Регистр и «ё» не должны менять значение: «Сто», «четвёртой» и «сто», «четвертой» — одно и то же
  let word = w.toLowerCase().replace(/ё/g, 'е');
  const ord = word.match(/^(.+?)(ая|ую|ой|ый|ое|ого|ых|ья|ью|ьей)$/);
  if (ord) {
    const stem = ord[1];
    word = ORDINAL_IRREGULAR[stem] ?? (stem + 'ь');
    if (!(word in UNITS) && !(word in TENS) && !(word in HUNDREDS)) word = ORDINAL_IRREGULAR[stem] ?? stem;
  }
  if (word in HUNDREDS) return { kind: 'h', v: HUNDREDS[word] };
  if (word in TENS) return { kind: 't', v: TENS[word] };
  if (word in UNITS) return { kind: 'u', v: UNITS[word] };
  return null;
}

export function numberWordsToDigits(text: string): string {
  const parts = text.split(/(\s+)/);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const first = parts[i] && !/^\s+$/.test(parts[i]) ? wordNumber(parts[i].replace(/[,.;:!?]+$/, '')) : null;
    if (!first) { out.push(parts[i]); continue; }
    // жадно собираем составное число: сотни → десятки → единицы
    let total = first.v, last = first.kind, j = i;
    while (j + 2 < parts.length) {
      const next = wordNumber(parts[j + 2].replace(/[,.;:!?]+$/, ''));
      if (!next || !/^\s+$/.test(parts[j + 1])) break;
      const ok = (last === 'h' && (next.kind === 't' || next.kind === 'u')) || (last === 't' && next.kind === 'u' && next.v < 10);
      if (!ok) break;
      total += next.v; last = next.kind; j += 2;
    }
    const tail = parts[j].match(/[,.;:!?]+$/)?.[0] ?? '';
    out.push(String(total) + tail);
    i = j;
  }
  return out.join('');
}

/** Приводит фразу к виду, удобному парсеру: числа цифрами, буквы стоянок латиницей, частые искажения Web Speech API в шуме */
export function normalizeSpeech(raw: string): string {
  return numberWordsToDigits(raw.trim().toLowerCase().replace(/ё/g, 'е'))
    // номер по цифрам, как по радио: «один ноль четыре» → 104 (три-четыре цифры подряд — это номер, а не счёт)
    .replace(/(?<![\d,.])(?<![a-zа-я]-?)\d(?:[\s-]+\d(?!\d)){2,3}(?![\d,.]\d)/g, d => d.replace(/[\s-]+/g, ''))
    .replace(/(?<![а-яa-z])(?:эй\s*-?\s*оу?\s*-?\s*джи|эйоджи)(?![а-яa-z])/gi, 'aog')
    .replace(/(?<![а-яa-z])(а\s*ок|а\s*ог|ауг)(?![а-яa-z])/gi, 'aog')
    .replace(/(?<![а-яa-z])(?:терминал\s*)?(б|бэ|бе)\s*-?\s*(\d{2,4})(?!\d)/gi, 'b$2')
    .replace(/(?<![а-яa-z])(?:терминал\s*)?(цэ|си|це)\s*-?\s*(\d{1,4})(?!\d)/gi, 'c$2')
    .replace(/(?<![а-яa-z])(?:терминал\s*)?(д|дэ|де)\s*-?\s*(\d{1,4})(?!\d)/gi, 'd$2')
    .replace(/(?<![а-яa-z])(?:терминал\s*)?(е|э|иэ)\s*-?\s*(\d{1,4})(?!\d)/gi, 'e$2')
    .replace(/(?<![а-яa-z])(?:терминал\s*)?(ф|эф)\s*-?\s*(\d{1,4})(?!\d)/gi, 'f$2')
    .replace(/(?<![a-z])([bcdef])\s+(\d{1,4})(?!\d)/gi, '$1$2')
    .replace(/(?<![а-яa-z])(б|бэ|b)\s*-?\s*(1|один)(?![\d])/gi, 'b1')
    .replace(/(?<![а-яa-z])(б|бэ|b)\s*-?\s*(2|два)(?![\d])/gi, 'b2')
    .replace(/движ[ое]к/gi, 'двигатель');
}

// ---------------------------------------------------------------------------
// Навигация голосом: окна и аэропорты
// ---------------------------------------------------------------------------
const OPEN_VERB = '(?:открой(?:те)?|открыть|покажи(?:те)?|загрузи(?:те)?|перейди(?:те)?|переключи(?:сь|те)?|вернись|вернуться|верни(?:те)?|давай|иди)';
const NAV_SETTINGS = new RegExp(`(?<![а-я])${OPEN_VERB}\\s+(?:окно\\s+)?(?:параметр|настройк|регламент|константы)`);
const NAV_CLOSE = /(?<![а-я])(?:закрой(?:те)?|закрыть|сверни(?:те)?)\s+(?:вс[её]|окн|параметр|настройк|аналитик|журнал|меню)|^(?:закрой(?:те)?|закрыть)$/;
const NAV_SVO = new RegExp(`(?<![а-я])${OPEN_VERB}\\s+(?:(?:в|на)\\s+)?(?:аэропорт[а-я]*\\s+)?шереметьев`);
const NAV_CUSTOM = new RegExp(`(?<![а-я])${OPEN_VERB}\\s+(?:(?:в|на)\\s+)?(?:сво[йеи]|наш|мой)[а-я]*\\s+(?:полигон|аэродром|аэропорт|схем)`);
const NAV_AIRPORT = new RegExp(`(?<![а-я])${OPEN_VERB}\\s+(?:(?:в|на)\\s+)?(?:аэропорт|аэродром)[а-я]*\\s+(.+)$`);
const NAV_SHORT = new RegExp(`(?<![а-я])${OPEN_VERB}\\s+(?:(?:в|на)\\s+)?([а-я-]{4,}(?:\\s[а-я-]{4,})?)$`);

/** Название как сказано → код ИКАО: «Казани», «Пулкове», «в Сочи» — по основе слова */
export function resolveSpokenAirport(query: string): string | null {
  const q = query.toLowerCase().replace(/ё/g, 'е').trim();
  const stem = q.replace(/[аеиоуыюяь]{1,2}$/, '');
  return resolveAirportCode(q)?.code ?? (stem.length >= 4 ? resolveAirportCode(stem)?.code : undefined) ?? null;
}

/** Окна и аэропорты: «открой параметры», «закрой окно», «перейди в Шереметьево», «открой аэропорт Пулково» */
export type NavAction =
  | { type: 'OPEN_SETTINGS' } | { type: 'CLOSE_WINDOWS' } | { type: 'OPEN_SVO' } | { type: 'OPEN_CUSTOM' }
  | { type: 'OPEN_AIRPORT'; query: string };

export function parseNavigation(said: string): NavAction | null {
  const t = said.toLowerCase().replace(/ё/g, 'е').replace(/[.,!?;:]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (NAV_SETTINGS.test(t)) return { type: 'OPEN_SETTINGS' };
  if (NAV_CLOSE.test(t)) return { type: 'CLOSE_WINDOWS' };
  if (NAV_SVO.test(t)) return { type: 'OPEN_SVO' };
  if (NAV_CUSTOM.test(t)) return { type: 'OPEN_CUSTOM' };
  const m = t.match(NAV_AIRPORT);
  if (m && m[1].trim()) return { type: 'OPEN_AIRPORT', query: m[1].trim() };
  // Без слова «аэропорт» — только известные: «открой Пулково», «перейди в Казань»
  const short = t.match(NAV_SHORT);
  if (short && resolveSpokenAirport(short[1])) return { type: 'OPEN_AIRPORT', query: short[1] };
  return null;
}

/** Как называют букву стоянки вслух и как её пишет распознавание */
const LETTER_SOUNDS: Record<string, string> = {
  a: 'а|a|эй', b: 'б|бэ|бе|b|би|в|вэ', c: 'с|си|цэ|це|c', d: 'д|дэ|де|ди|d', e: 'е|э|e', f: 'ф|эф|f',
  g: 'г|гэ|джи|g', h: 'н|эн|h|аш|эйч', k: 'к|ка|k', l: 'л|эль|l', m: 'м|эм|m', p: 'п|пэ|p', t: 'т|тэ|t'
};
/** Одна буква — она же предлог или союз: «а 27», «в 34», «к 12» — номер с буквой, только если номера без буквы на карте нет */
const LETTER_WORDS = new Set(['а', 'в', 'с', 'к', 'и', 'о', 'у']);

/**
 * Номера стоянок с буквой на аэропорте из OSM: «а 27», «эм 12», «б3» → «a27», «м12», «b3» — ровно как на карте.
 * Работает только по стоянкам карты: у Шереметьево номера без букв, там ничего не меняется
 */
function spellStandLetters(text: string, known: string[]): string {
  const plain = new Set(known.filter(s => /^\d+$/.test(s)));
  let out = text;
  for (const label of known) {
    // «67A» — MARS-вариант места 67: «67 а», «шестьдесят семь а» → «67a»
    const sfx = label.match(/^(\d{1,4})([a-zа-я])$/i);
    if (sfx) {
      const sounds = LETTER_SOUNDS[latinLook(sfx[2].toLowerCase())] ?? sfx[2].toLowerCase();
      const re = new RegExp(`(?<![а-яa-z\\d])${sfx[1]}(\\s*-?\\s*)(${sounds})(?![а-яa-z\\d])`, 'gi');
      // «67 а течь» — 67A; «67 а потом 68», «67 а на 68» — союз, место 67
      out = out.replace(re, (all, gap: string, said: string, at: number, whole: string) =>
        (/^\s+$/.test(gap) && LETTER_WORDS.has(said.toLowerCase()) && plain.has(sfx[1])
          && /^\s*(?:[,;]|$|\d|(?:также|потом|затем|еще|на|по|у|к)(?![а-я]))/.test(whole.slice(at + all.length))
          ? all : latinLook(label.toLowerCase())));
      continue;
    }
    const m = label.match(/^([a-zа-я])-?(\d{1,4})$/i);
    if (!m) continue;
    const letter = m[1].toLowerCase(), num = m[2];
    const sounds = LETTER_SOUNDS[latinLook(letter)] ?? letter;
    const re = new RegExp(`(?<![а-яa-z\\d])(${sounds})(\\s*-?\\s*)${num}(?!\\d)`, 'gi');
    out = out.replace(re, (all, said: string, gap: string) =>
      (/^\s+$/.test(gap) && LETTER_WORDS.has(said.toLowerCase()) && plain.has(num) ? all : label.toLowerCase()));
  }
  return out;
}

// ---------- ближайшая существующая стоянка ----------
const standCore = (s: string) => s.toLowerCase().replace(/[^a-zа-я0-9]/g, '').replace(/^(stand|st)/, '');

function levenshtein(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** Похожие на услышанный номер стоянки: «E28» → [E38]. Порядок — от ближайшей */
export function suggestStands(heard: string, knownStandIds: string[], maxDistance = 1): string[] {
  const k = standCore(heard);
  if (!k) return [];
  return knownStandIds
    .map(id => ({ id, d: levenshtein(k, standCore(id)) }))
    .filter(x => x.d <= maxDistance && x.d > 0)
    .sort((x, y) => x.d - y.d)
    .map(x => x.id);
}

/**
 * Начало команды отмены. Перед глаголом допускаются слова-вставки («да, отмена 104»), глагол бывает искажён
 * («отменяй», «от мена») или синонимом: «сними/убери/удали вызов на 104». Синонимы принимаются только рядом
 * со словом «вызов/заявка/задача», чтобы «убери шум» не стало отменой. Рядом с номером такая фраза никогда
 * не должна превращаться в новый вызов.
 */
const CANCEL_FILLER = '(?:(?:да|ну|так|вот|давай|пожалуйста|слушай|значит|короче|ладно|эй|алло|лайн\\s*-?\\s*опс)\\s+){0,2}';
const CANCEL_VERB = '(?:от\\s?мен[а-я]*|аннулир[а-я]*|отбо[йи]|отстав[а-я]*|забудь(?:те)?(?:\\s+(?:про|о|об))?|не\\s+надо|ложн[а-я]*\\s+(?:тревог|вызов)[а-я]*|(?:закро[йи](?:те)?|закрыть|погаси(?:те)?)(?=\\s+(?:[а-я]+\\s+)?(?:вызов|заявк|задач))|(?:сними(?:те)?|снять|убери(?:те)?|убрать|удали(?:те)?|удалить|сбрось(?:те)?)(?=\\s+(?:[а-я]+\\s+)?(?:вызов|заявк|задач)))';
const CANCEL_HEAD = new RegExp(`^${CANCEL_FILLER}${CANCEL_VERB}(?![а-я])\\s*(?:(?:вызов|заявк|задач|ремонт)[а-я]*\\s*)?`);

/** Слова, которыми диспетчер объявляет борт на земле: «срочно» и «тревога» значат AOG, отдельного «средней срочности» на радио нет */
// «аварийн-» в названиях оборудования (аварийное освещение, аварийный трап) это не приоритет, «авария» и «аварийная посадка» остаются
const AOG_WORDS = /\baog\b|аог|критическ|тревог|авари(?!йн(?:ое|ый|ая|ые|ого|ой|ых|ым|ую)\s+(?!посадк|ситуаци|вызов))|срочн|экстренн|немедленн|горим|не\s+выпуска|не\s+выпустим|вылет\s+(?:задерж|сорв|срыва|под\s+угроз)|задерж[а-я]*\s+(?:вылет|рейс)|(?:борт|самолет)\s+(?:стоит\s+)?на\s+земле|не\s+(?:вылетит|полетит|может\s+(?:лететь|вылететь))|(?:лететь|летать|вылетать)\s+нельзя|вылет\s+невозможен|пожар(?![а-я]*н)|задымлен|дым\s+в\s+(?:кабине|салоне)|мэйдэй|mayday|как\s+можно\s+скорее/i;
/** «не срочно», «не к спеху», «в плановом порядке»: явный плановый вызов, даже если рядом мелькнуло «срочн». «Не горит» сюда не входит: это неисправность огня или табло */
const ROUTINE_WORDS = /(?<![а-я])(?:не\s+срочн|несрочн|не\s+к\s+спеху|без\s+спешк|в\s+планов[а-я]*\s+порядк|планово|плановый|плановая|когда\s+(?:будет|появится)\s+время|по\s+возможности|в\s+свободн[а-я]*\s+время|не\s+торопясь|не\s+торопитесь|попозже|можно\s+позже|потом\s+посмотр)/i;
const URGENT_WORDS = /быстр|поскорее|скорее|поживее|пошустрее|не\s+откладыв|оперативн|в\s+темпе|живее|шустр|поторопи|без\s+промедлен|в\s+первую\s+очередь|важно|рейс\s+ждет|под\s+вылет|до\s+вылета|к\s+вылету|скоро\s+вылет|успеть/i;
const isAog = (t: string) => AOG_WORDS.test(t) && !ROUTINE_WORDS.test(t);
const priorityIn = (t: string): 'AOG' | 'URGENT' | 'ROUTINE' | null =>
  ROUTINE_WORDS.test(t) ? 'ROUTINE' : AOG_WORDS.test(t) ? 'AOG' : URGENT_WORDS.test(t) ? 'URGENT' : null;

/** Погода, которую можно назвать и убрать: «убери туман», «снег закончился» */
const WX_WORD = '(?:снег[а-я]*|метел[а-я]*|буран[а-я]*|туман[а-я]*|дожд[а-я]*|ливень|ливн[а-я]*|гололед[а-я]*|лед|осадк[а-я]*|непогод[а-я]*|обледенени[а-я]*)';
const WX_CLEAR = new RegExp(
  `(?<![а-я])(?:убери(?:те)?|убрать|выключи(?:те)?|отключи(?:те)?|отмени(?:те)?|хватит|стоп|прекрати(?:те)?|останови(?:те)?|без)\\s+${WX_WORD}`
  + `|(?<![а-я])${WX_WORD}\\s+(?:закончил|кончил|прекратил|прошел|прошла|прошли|рассеял|ушел|ушла|стих|растаял|сошел|сошл)`
  + `|(?<![а-я])погод[а-я]*\\s+(?:нормальн|хорош|обычн|летн|отличн)|(?<![а-я])(?:нормальн|хорош|обычн)[а-я]*\\s+погод`
);

const PAUSE_HEAD = new RegExp(`^${CANCEL_FILLER}(?:пауза|паузу|(?:поставь(?:те)?|стань|встань)\\s+на\\s+паузу|на\\s+паузу|останови(?:сь|те)?|остановить|приостанов[а-я]*|стоп|замри(?:те)?|погоди(?:те)?|подожди(?:те)?|секунд(?:у|очку)|минут(?:у|ку)|тормозни|заморозь|заморозить|хватит|стоять)(?![а-я])`);
const RESUME_HEAD = new RegExp(`^${CANCEL_FILLER}(?:пуск|старт|продолж[а-я]*|поехали|погнали|запуск|запускай|возобнов[а-я]*|сними(?:те)?\\s+(?:с\\s+паузы|паузу)|отомри(?:те)?|дальше|идем\\s+дальше|давай\\s+дальше|отпускай|включи(?:те)?\\s+время|время\\s+пошло)(?![а-я])`);
const SPEED_WORD = /(?<![а-я])(?:скорост[а-я]*|ускор[а-я]*|замедл[а-я]*|быстрее|медленнее|помедленнее|потише|реальн[а-я]*\s+времен[а-я]*|икс|x|х)(?![а-я])/;

/** Поправка на ходу: «на 104, а нет, на 115», «ой, то есть шасси» — сказанное до неё про это место не считается */
const CORRECTION = /[\s,.]*(?<![а-я])(?:а\s+нет|ой(?:\s+нет)?|то\s+есть|точнее|вернее|в\s+смысле|нет\s+нет|нет(?=[\s,]+(?:на|стоянк|по)\s))(?![а-я])[\s,.]*/g;
/** Сказанное целиком отменено: «на 104 двигатель… нет, отмена» */
const RETRACT_TAIL = /(?:^|[\s,.])(?:нет|ой|стоп)[\s,.]+(?:отмена|отбой|отставить|забудь(?:\s+это)?|не\s+надо)$/;

const isKnownStand = (id: string, known: string[]) => known.some(s => s === id || standMatches(id, { id: s }));

/** Отмена в конце фразы; группа 1 — всё, что до неё */
const CANCEL_TAIL = /^(.+?)[\s,.]*(?:от\s?мен[а-я]*|отбо[йи]|отстав[а-я]*|(?:больше\s+)?не\s+нужн[а-я]*|не\s+надо|сними(?:те)?|снять|убери(?:те)?|убрать|удали(?:те)?|удалить)(?:\s+(?:вызов|заявк|задач|ремонт)[а-я]*)?(?:\s+(?:пожалуйста|срочно))?[\s.,!?;:]*$/;
const STAND_IN_TEXT = /(?<![а-яa-z\d])(?:[a-zа-я]-?)?\d{1,4}(?:[a-z](?![a-zа-я]))?(?!\d)/g;
/** Во фразе только номера стоянок и служебные слова («на», «и», «стоянка», «вызов», «давай») */
function isOnlyStands(text: string): boolean {
  return text
    .replace(STAND_IN_TEXT, ' ')
    .replace(/(?<![а-яa-z])(?:на|и|в|у|с|со|стоянк[а-я]*|борт[а-я]*|вызов[а-я]*|заявк[а-я]*|мест[а-я]*|номер|да|ну|так|вот|давай|слушай|значит|короче|ладно|эй|алло)(?![а-яa-z])/g, ' ')
    .replace(/[\s,.;:!?+-]+/g, '') === '';
}
/**
 * Поправки на ходу. После «а нет / то есть / ой» снова названо место — прежнее место со своей причиной
 * выбрасывается («на 104, а нет, на 115 шасси» → «на 115 шасси»); названа только причина — заменяется
 * причина при том же месте («на 104 двигатель, ой, шасси» → «на 104 шасси»).
 */
function applyCorrections(text: string, known: string[]): string {
  let out = text;
  for (let guard = 0; guard < 4; guard++) {
    CORRECTION.lastIndex = 0;
    const m = CORRECTION.exec(out);
    if (!m) break;
    const before = out.slice(0, m.index), after = out.slice(m.index + m[0].length);
    const placed = extractStandMentions(before, known);
    if (!after || placed.length === 0) { out = `${before} ${after}`.trim(); continue; }
    const last = placed[placed.length - 1];
    if (/^(?:(?:на|по|у|к|стоянк[а-я]*|мс)\s+)?(?:[a-zа-я]-?)?\d/.test(after)) {
      out = `${before.slice(0, last.index)}${after}`.trim();
    } else {
      const num = before.slice(last.index).match(/\d{1,4}/);
      const end = num ? last.index + (num.index ?? 0) + num[0].length : before.length;
      out = `${before.slice(0, end)} ${after}`.trim();
    }
  }
  return out;
}

/** Неизвестная стоянка с одной ошибкой в номере — ближайшая существующая */
function nearestKnownStand(standId: string, known: string[]): string {
  if (known.length === 0 || isKnownStand(standId, known)) return standId;
  const near = suggestStands(standId, known, 1);
  return near.length === 1 ? near[0] : standId;
}

/**
 * Быстрый офлайн-парсер авиационных голосовых команд
 */
export function parseVoiceCommandOffline(text: string, knownStandIds: string[] = [], context?: VoiceContext): VoiceAction {
  const raw = text.trim();
  const phonetics = applyAviationPhonetics(raw);
  // Web Speech иногда ставит точку или запятую в конце: «Отмена.» не должно отличаться от «отмена»
  const said = spellStandLetters(normalizeSpeech(phonetics.normalized), knownStandIds).replace(/^[\s.,!?;:]+|[\s.,!?;:]+$/g, '');

  if (!said) {
    return { type: 'UNKNOWN', rawText: raw, reason: 'Пустая голосовая команда' };
  }
  // «на 104 двигатель… нет, отмена»: диспетчер передумал — ничего не делаем
  if (RETRACT_TAIL.test(said) && said.replace(RETRACT_TAIL, '').trim()) {
    return { type: 'UNKNOWN', rawText: raw, reason: 'Команда отменена голосом: ничего не сделано' };
  }
  const norm = applyCorrections(said, knownStandIds);

  // Пасхалки диспетчера: «шеф всё пропало», «six seven», «взлетаем»
  const cleanSaid = said.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
  if (
    /^(?:шеф\s+вс[её]\s+пропало|six\s*seven|сикс\s*севен|67|взлетаем|диспетчер\s+взлетаем)$/i.test(cleanSaid)
  ) {
    return {
      type: 'EASTER_EGG',
      message: 'Борт 067, посадку разрешаю, полоса 06L, ветер 240, 5 м/с, сцепление 0.6',
      rawText: raw
    };
  }

  // Навигация: окна и аэропорты. Без номера стоянки — иначе «открой вызов на 104» ушёл бы сюда
  const nav = parseNavigation(said);
  if (nav && extractStandMentions(said, knownStandIds).length === 0) return { ...nav, rawText: raw } as VoiceAction;

  // ЧС. Раньше вызовов и погоды: «пожар на 104» — не вызов, «гроза» — не погода. Одиночное «тревога» —
  // это AOG по вызову, поэтому воздушная опасность требует слова «воздушная», «ракетная», «ковёр», «БПЛА»
  const emergency = parseEmergency(norm, knownStandIds, context?.catalog);
  if (emergency) return { ...emergency, rawText: raw } as VoiceAction;

  // Погоду убрали: «убери туман», «снег закончился», «погода нормальная». Раньше отмены: «отмени снегопад» не про вызов
  if (WX_CLEAR.test(norm) && extractStandMentions(norm, knownStandIds).length === 0) {
    return { type: 'SET_WEATHER', mode: 'CLEAR', rawText: raw };
  }

  // 0. Отмена вызова: «отмена 104», «отмена вызова на 104 и 115». Слово «отмена» только первым в фразе,
  // чтобы причина вроде «отмена вылета» внутри вызова не снимала вызовы.
  const cancelHead = norm.match(CANCEL_HEAD);
  if (cancelHead) {
    const rest = norm.slice(cancelHead[0].length);
    const mentions = extractStandMentions(rest, knownStandIds);
    if (mentions.length === 0) {
      const single = extractStandId(rest, knownStandIds);
      if (single) mentions.push({ standId: single, index: 0 });
    }
    if (mentions.length === 0) {
      // «отмена», «отмени последний», «отмени его»: последний открытый вызов из контекста
      const lastRef = rest.trim() === '' || /^(?:последн|предыдущ|его|ее|этот)[а-я]*(?:\s+(?:вызов|заявк)[а-я]*)?$/.test(rest.trim());
      if (!lastRef) return { type: 'UNKNOWN', rawText: raw, reason: 'Для отмены назовите стоянку: «отмена 104»' };
      const last = context?.recent.find(c => c.active);
      if (!last) return { type: 'UNKNOWN', rawText: raw, reason: 'Не распознано: нет недавнего вызова, который можно отменить' };
      return { type: 'CANCEL_TASKS', standIds: [last.standId], rawText: raw };
    }
    const standIds = [...new Set(mentions.map(mn => {
      if (knownStandIds.length === 0 || isKnownStand(mn.standId, knownStandIds)) return mn.standId;
      const near = suggestStands(mn.standId, knownStandIds, 1);
      return near.length === 1 ? near[0] : mn.standId;
    }))];
    return { type: 'CANCEL_TASKS', standIds, rawText: raw };
  }

  // 0.05. Номер впереди: «104 отмена», «на 104 отменить вызов», «104 и 115 отбой». Слово отмены последнее,
  // а до него только стоянки и служебные слова — «на 104 отмена вылета, течь масла» остаётся вызовом.
  const cancelTail = norm.match(CANCEL_TAIL);
  if (cancelTail && isOnlyStands(cancelTail[1])) {
    // До слова отмены только номера и служебные слова: каждый номер — стоянка
    const tokens = cancelTail[1].match(STAND_IN_TEXT) ?? [];
    if (tokens.length > 0) {
      const standIds = [...new Set(tokens.map(t => {
        const known = findKnown(t, knownStandIds);
        return known ?? nearestKnownStand(t.toUpperCase(), knownStandIds);
      }))];
      return { type: 'CANCEL_TASKS', standIds, rawText: raw };
    }
  }

  // 0.1. «Ещё один на 16», «то же на 115», «то же что на 104 на 16»: копия недавнего вызова на другую стоянку.
  // Причина, приоритет и состав берутся из контекста; без контекста фраза не распознаётся.
  const clone = norm.match(/(?<![а-я])(?:еще\s+(?:один|одну|одно|1|вызов)|то\s*же(?:\s+самое)?|тоже\s+самое|такой\s+же|такую\s+же|такое\s+же|аналогичн[а-я]*|как\s+(?:предыдущ|последн)[а-я]*|туда\s+же|повтори(?:те)?|продублируй(?:те)?)(?![а-я])(?!\s*(?:b1|b2|а(?![а-я])|человек|инженер|специалист|техник|механик|авионик))/);
  if (clone) {
    const from = clone.index ?? 0, to = from + clone[0].length;
    const mentions = extractStandMentions(norm, knownStandIds).filter(mn => mn.index < from || mn.index > to);
    if (mentions.length === 0) return { type: 'UNKNOWN', rawText: raw, reason: 'Укажите стоянку: «ещё один на 16»' };
    if (!context || context.recent.length === 0) return { type: 'UNKNOWN', rawText: raw, reason: NO_RECENT };
    // «то же что на 104 на 16»: первая стоянка это образец, остальные цели
    const hasSource = mentions.length >= 2 && /(?:что|как)\s+(?:на|у|в)\s/.test(norm);
    const source = hasSource ? context.recent.find(c => standMatches(mentions[0].standId, { id: c.standId })) : context.recent[0];
    if (!source) return { type: 'UNKNOWN', rawText: raw, reason: `Не распознано: среди недавних вызовов нет стоянки ${mentions[0].standId}` };
    const targets = [...new Set((hasSource ? mentions.slice(1) : mentions).map(mn => mn.standId))];
    const explicit = priorityIn(norm);
    const tasks = targets.map(standId => ({
      standId, defectId: source.defectId, defectName: source.defectName, faultId: source.faultId,
      priority: explicit ?? source.priority, crew: source.crew
    }));
    const description = `Копия вызова на стоянке ${source.standId}`;
    return tasks.length > 1
      ? { type: 'BATCH_CREATE_TASKS', tasks, description, rawText: raw }
      : { type: 'CREATE_TASK', ...tasks[0], description, rawText: raw };
  }

  // 0.2. «104 теперь тревога», «сделай тревогой», «переведи в аог»: повысить существующий вызов.
  // Причина в фразе означает новый вызов, а не повышение.
  // Без глагола тоже: «104 тревога», если на 104 уже есть открытый вызов, — это его повышение, а не второй вызов
  const promoteVerb = /(?<![а-я])(?:теперь|уже|сделай(?:те)?|переведи(?:те)?|повысь(?:те)?|поменяй(?:те)?|измени(?:те)?|подними(?:те)?|поднимай(?:те)?|поднять|стал[аио]?|становится|объяви(?:те)?)(?![а-я])/.test(norm);
  const promoteByContext = !promoteVerb && !/(?<![а-я])(?:вызов|новый|еще|созда|отправ)/.test(norm) && (() => {
    const ms = extractStandMentions(norm, knownStandIds);
    const only = ms.length === 1 ? ms[0].standId : ms.length === 0 && /^\d{1,4}\s/.test(norm) ? norm.match(/^\d{1,4}/)![0] : null;
    return !!only && !!context?.recent.some(c => c.active && c.priority !== 'AOG' && standMatches(c.standId, { id: only }));
  })();
  if ((promoteVerb || promoteByContext) && isAog(norm) && !matchDefect(norm, context?.catalog)) {
    const mentions = extractStandMentions(norm, knownStandIds);
    if (mentions.length === 0) {
      const single = /\d/.test(norm) ? extractStandId(norm, knownStandIds) : null;
      if (single) mentions.push({ standId: single, index: 0 });
    }
    if (mentions.length > 1) return { type: 'UNKNOWN', rawText: raw, reason: 'Назовите одну стоянку: «104 теперь тревога»' };
    if (mentions.length === 1) return { type: 'PROMOTE_AOG', standId: mentions[0].standId, rawText: raw };
    const last = context?.recent.find(c => c.active);
    if (!last) return { type: 'UNKNOWN', rawText: raw, reason: 'Не распознано: нет недавнего вызова, который можно повысить' };
    return { type: 'PROMOTE_AOG', standId: last.standId, rawText: raw };
  }

  // 1. Управление симуляцией: Пауза / Пуск
  // «Остановить… срочно на 16 шасси» — вызов, а не пауза
  const hasStand = extractStandMentions(norm, knownStandIds).length > 0;
  // Остановить сценарий голосом: «стоп сценарий», «убери поток», «закончи показ» — раньше паузы, иначе «стоп» остановил бы время
  if (/(?<![а-я])(?:стоп|останови(?:те)?|выключи(?:те)?|убери(?:те)?|закончи(?:те)?|заверши(?:те)?|прекрати(?:те)?|отключи(?:те)?|хватит)\s+(?:эт[а-я]*\s+)?(?:сценари|показ|поток|демонстрац)/i.test(norm)) {
    return { type: 'RUN_SCENARIO', scenarioId: 'stop', scenarioName: 'Остановить сценарий', rawText: raw };
  }
  if (!hasStand && PAUSE_HEAD.test(norm)) {
    return { type: 'TOGGLE_PAUSE', paused: true, rawText: raw };
  }
  if (!hasStand && RESUME_HEAD.test(norm)) {
    return { type: 'TOGGLE_PAUSE', paused: false, rawText: raw };
  }

  // 1.5. Скорость симуляции: «скорость двадцать», «ускорь в пять раз», «нормальная скорость», «помедленнее».
  // Раньше вызова: иначе «скорость 20» стала бы вызовом на стоянку 20
  if (!hasStand && SPEED_WORD.test(norm) && !/(?<![а-я])(?:вызов|стоянк|борт)/.test(norm)) {
    const n = norm.match(/\d+/);
    if (/(?<![а-я])(?:нормальн|обычн|реальн|штатн)/.test(norm) && !n) return { type: 'SET_SPEED', speed: 1, rawText: raw };
    if (n) {
      const v = Number(n[0]);
      const speed = [1, 5, 20].reduce((best, x) => (Math.abs(x - v) < Math.abs(best - v) ? x : best), 1);
      return { type: 'SET_SPEED', speed, rawText: raw };
    }
    if (/(?<![а-я])(?:ускор|быстрее)/.test(norm)) return { type: 'SET_SPEED', speed: 'faster', rawText: raw };
    if (/(?<![а-я])(?:замедл|медленнее|помедленнее|потише)/.test(norm)) return { type: 'SET_SPEED', speed: 'slower', rawText: raw };
    return { type: 'UNKNOWN', rawText: raw, reason: 'Назовите скорость: 1, 5 или 20' };
  }

  // 2. Управление погодой. «Последний вызов на 104» не гололёд: слова ищем с границей слева,
  // а фраза с вызовом на стоянку считается вызовом, даже если в ней мелькнула погода.
  const isScenario = /сценар|запусти/i.test(norm);
  const looksLikeCall = isScenario || extractStandMentions(norm, knownStandIds).length > 0 && /вызов|отправ|создай|осмотр|неисправ|течь|отказ|сбой|срочн|аог|aog|тревог/i.test(norm);
  if (!looksLikeCall && /(?<![а-я])(?:гололед|обледене|ледян|лед(?![а-я]))/i.test(norm)) {
    return { type: 'SET_WEATHER', mode: 'ICE', rawText: raw };
  }
  if (!looksLikeCall && /(?<![а-я])туман|видимост.*(?:нулев|низк|плох)/i.test(norm)) {
    return { type: 'SET_WEATHER', mode: 'FOG', rawText: raw };
  }
  if (!looksLikeCall && /(?<![а-я])(?:снег|метел|буран)/i.test(norm)) {
    return { type: 'SET_WEATHER', mode: 'BLIZZARD', rawText: raw };
  }
  if (!looksLikeCall && /(?<![а-я])(?:дожд|ливень|ливн|слякоть)/i.test(norm)) {
    return { type: 'SET_WEATHER', mode: 'RAIN', rawText: raw };
  }
  if (!looksLikeCall && /(?<![а-я])(?:ясно|солнечн|хорош\S*\s+погод|чисто(?![а-я]))/i.test(norm)) {
    return { type: 'SET_WEATHER', mode: 'CLEAR', rawText: raw };
  }

  // 3. Запуск сценариев или сброс
  if (/(?<![а-я])сброс|очист\S*\s+смен/i.test(norm)) {
    return { type: 'RUN_SCENARIO', scenarioId: 'reset', scenarioName: 'Сброс смены', rawText: raw };
  }
  if (/сценар|запусти/i.test(norm)) {
    // Погода — не сценарий: она включается в шапке на любой симуляции, голосом тоже
    if (/снег|метел|буран/i.test(norm)) {
      return { type: 'SET_WEATHER', mode: 'BLIZZARD', rawText: raw };
    }
    if (/воздушн|ракетн|ков[её]р|тревог|укрыти|чс(?![а-я])|чрезвычайн/i.test(norm)) {
      return { type: 'RUN_SCENARIO', scenarioId: 'airRaid', scenarioName: 'Воздушная опасность', rawText: raw };
    }
    if (/(?:нескольк|волн|сразу)\S*\s+(?:aog|аог|эй\s*о\s*джи)|(?:aog|аог)\S*\s+сразу/i.test(norm)) {
      return { type: 'RUN_SCENARIO', scenarioId: 'aogWave', scenarioName: 'Несколько AOG сразу', rawText: raw };
    }
    if (/дефицит|мало люд|не\s+хватает\s+люд|нехватк|нет\s+люд|мало\s+инженер/i.test(norm)) {
      return { type: 'RUN_SCENARIO', scenarioId: 'deficit', scenarioName: 'Дефицит персонала', rawText: raw };
    }
    if (/поток|нагрузк|аврал|шквал|час\s+пик|пиков|напряженн|завал/i.test(norm)) {
      return { type: 'RUN_SCENARIO', scenarioId: 'hellish', scenarioName: 'Поток вызовов', rawText: raw };
    }
    if (/телефон|показ|демонстрац/i.test(norm)) {
      return { type: 'RUN_SCENARIO', scenarioId: 'phoneDemo', scenarioName: 'Показ с телефоном', rawText: raw };
    }
    if (/ночь|ночн|темнот/i.test(norm)) {
      return { type: 'RUN_SCENARIO', scenarioId: 'night', scenarioName: 'Наступление ночи', rawText: raw };
    }
    if (/спецтехник|бороскоп|специальн[а-я]*\s+техник|спец[- ]*авто/i.test(norm)) {
      return { type: 'RUN_SCENARIO', scenarioId: 'faultSpecialVehicle', scenarioName: 'Спец-авто', rawText: raw };
    }
    if (/молчит|без\s+ответа|не\s+отвечает|не\s+отвечают/i.test(norm)) {
      return { type: 'RUN_SCENARIO', scenarioId: 'aogSilent', scenarioName: 'AOG без ответа', rawText: raw };
    }
    if (/шаттл|мало\s+шаттлов/i.test(norm)) {
      return { type: 'RUN_SCENARIO', scenarioId: 'shuttles', scenarioName: 'Шаттлов меньше, чем заявок', rawText: raw };
    }
    if (/обычн|стандартн|простой|один\s+вызов|для\s+начала|показ/i.test(norm)) {
      return { type: 'RUN_SCENARIO', scenarioId: 'standard', scenarioName: 'Обычный вызов', rawText: raw };
    }
  }

  // 4. Перевод в AOG существующего борта (только если нет дефекта, спецтехники или ЗИП)
  // Служебные слова AOG-статуса не описывают неисправность, но matchDefect стеммит их до «стат»/«бор»
  // и находит чужие позиции каталога («статус AOG» → расхождение показаний, «борт … AOG» → кофемашина).
  // Поэтому в фразе со словом AOG они не участвуют в определении дефекта.
  const aogSaid = /(?<![а-я])(?:aog|аог)(?![а-я])/i.test(norm);
  const defectText = aogSaid
    ? norm.replace(/(?<![а-я])(?:статус|борт[а-я]*|объявл[а-я]*)(?![а-я])/g, ' ')
    : norm;
  const hasDefectOrComposite = matchDefect(defectText, context?.catalog) || extractVehicleFromSpeech(norm) || extractPartFromSpeech(norm);
  if (!hasDefectOrComposite && /объяв\S*.*(?:aog|аог)|переведи.*(?:aog|аог)|статус (?:aog|аог)|тревог.*(?:aog|аог)|аог/i.test(norm) && !/вызов|создай|новый/i.test(norm)) {
    const standId = extractStandId(norm, knownStandIds);
    return { type: 'PROMOTE_AOG', standId: standId || undefined, rawText: raw };
  }

  // 5. Создание вызова
  // «с 104 по 115» — диапазон: вызов на каждую стоянку подряд почти наверняка не то, что имели в виду
  if (/(?<![а-я])с\s+(?:[a-zа-я]-?)?\d{1,4}\s+(?:по|до)\s+(?:[a-zа-я]-?)?\d{1,4}(?!\d)/.test(norm)) {
    return { type: 'UNKNOWN', rawText: raw, reason: 'Диапазон стоянок не принимается: назовите их списком — «на 104, 105 и 106»' };
  }
  const mentions = extractStandMentions(norm, knownStandIds);
  if (mentions.length === 0) {
    const standId = extractStandId(norm, knownStandIds);
    if (standId) mentions.push({ standId, index: 0 });
  }
  if (mentions.length > 0) {
    // Группа = упоминание «на 105» вместе с перечислением («на 105 и 114»). Состав, стоящий прямо перед «на …»
    // («2 А на е38»), относится к следующей группе, остальной — к предыдущей.
    const heads = mentions.map((mn, i) => ({ mn, i })).filter(({ mn, i }) => i === 0 || !mn.cont);

    // 4.5. Составные цепочки команд (Multi-Intent Slot Filling):
    // «Копилот, на стоянке 42 течь гидросистемы, статус AOG, отправь туда ближайшего B1 с гидротележкой и закажи штуцер со склада»
    // Автоматический парсинг на 4 атомарных действия:
    // 1) Регистрация дефекта (ATA 29) -> 2) Эскалация приоритета -> 3) Расчет венгерским алгоритмом техники/допуска -> 4) Бронь ЗИП в логистике
    const vehicleIntent = extractVehicleFromSpeech(norm);
    const partIntent = extractPartFromSpeech(norm);
    const hasChainKeywords = vehicleIntent !== null || partIntent !== null || /(?:отправь|пошли|назначь).*с\s+/i.test(norm) || /(?:закажи|забронируй)/i.test(norm);

    if (heads.length === 1 && hasChainKeywords) {
      const primaryStand = mentions[0].standId;
      const resolvedStand = nearestKnownStand(primaryStand, knownStandIds);
      const defectMatch = matchDefect(norm, context?.catalog) ?? extractDefectId(norm, context?.catalog);
      const priority = priorityIn(norm) ?? (isAog(norm) ? 'AOG' : 'ROUTINE');
      const crewReq = extractCrewComposition(norm) ?? [{ categoryCode: 'B1', count: 1 }];
      const crewCountInfo = extractCrewAndTeamsCount(norm);

      let ataChapter = '29';
      if (defectMatch.faultId) {
        const f = context?.catalog ? matchFaultByVoice(norm, context?.catalog) : null;
        if (f?.ata) ataChapter = f.ata;
      } else if (/гидр/i.test(norm)) {
        ataChapter = '29';
      } else if (/шасси|колес/i.test(norm)) {
        ataChapter = '32';
      } else if (/двигател|масл/i.test(norm)) {
        ataChapter = '79';
      } else if (/всу/i.test(norm)) {
        ataChapter = '49';
      } else if (/генератор|электр/i.test(norm)) {
        ataChapter = '24';
      } else if (/двер|трап/i.test(norm)) {
        ataChapter = '52';
      }

      const vehicleKind = vehicleIntent?.kind ?? (ataChapter === '29' ? 'HYDRAULIC_CART' : undefined);
      const vehicleLabel = vehicleIntent?.label ?? (vehicleKind ? VEHICLE_KIND_LABELS[vehicleKind] : undefined);
      const partName = partIntent?.partName ?? (ataChapter === '29' && (/штуцер/i.test(norm) || /склад/i.test(norm)) ? 'Штуцер гидросистемы (MS21900-4)' : undefined);

      const crewDesc = crewReq.map(c => `${c.count} ${c.categoryCode}`).join(', ');

      const atomicSteps: AtomicIntentStep[] = [
        {
          id: 'defect',
          title: `Регистрация дефекта (ATA ${ataChapter})`,
          detail: `${defectMatch.defectName} на стоянке ${resolvedStand}${phonetics.aircraftReg ? ` [борт ${phonetics.aircraftReg}]` : ''}`,
          status: 'done'
        },
        {
          id: 'priority',
          title: 'Эскалация приоритета',
          detail: priority === 'AOG' ? '🚨 AOG (Aircraft On Ground)' : priority === 'URGENT' ? '⚡ Срочно' : 'Плановый',
          status: 'done'
        },
        {
          id: 'crew_vehicle',
          title: 'Расчет назначения (Hungarian Solver)',
          detail: `Инженер ${crewDesc}${vehicleLabel ? ` + ${vehicleLabel}` : ''}`,
          status: 'done'
        },
        {
          id: 'spare_part',
          title: 'Бронь ЗИП в логистике',
          detail: partName ? `${partName} (Склад ЗИП)` : `Расходные материалы ATA ${ataChapter}`,
          status: 'done'
        }
      ];

      return {
        type: 'COMPOSITE_DISPATCH',
        standId: resolvedStand,
        aircraftReg: phonetics.aircraftReg ?? undefined,
        defectId: defectMatch.defectId,
        defectName: defectMatch.defectName,
        faultId: defectMatch.faultId,
        ataChapter,
        priority,
        crew: crewReq,
        crewCount: crewCountInfo.crewCount,
        requiredVehicle: vehicleKind,
        vehicleLabel,
        partName,
        orderPart: !!partIntent?.orderPart,
        atomicSteps,
        description: `Цепочка: ${defectMatch.defectName} [ATA ${ataChapter}], ${priority}, ${crewDesc}${vehicleLabel ? ` + ${vehicleLabel}` : ''}${partName ? `, ЗИП: ${partName}` : ''}`,
        rawText: raw
      };
    }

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
    const sharedDefect = matchDefect(preamble, context?.catalog);
    const priorityOf = priorityIn;
    // Приоритет принадлежит тому вызову, в чьём куске он назван: «104 течь масла тревога 16 шасси» это AOG
    // только на 104. Общим он бывает в двух случаях: слово стоит до первого места («срочно на 7 … и на 51 …»)
    // или сказано «оба», «все».
    const sharedPriority = priorityOf(preamble) ?? (/(?<![а-я])(?:оба|обе|все|всем|всех)(?![а-я])/.test(norm) ? priorityOf(norm) : null);

    type Task = { standId: string; defectId: string; defectName: string; faultId?: string; priority: 'AOG' | 'URGENT' | 'ROUTINE'; crewCount?: number; teamsCount?: number; crew?: CrewRequirement[] };
    const tasks: Task[] = [];
    // Причина названа словами (а не взята по умолчанию): две разные причины на одной стоянке — два независимых вызова
    const explicit = new Set<Task>();
    heads.forEach(({ mn, i }, g) => {
      const standIds = [mn.standId, ...mentions.slice(i + 1).filter((x, k) => x.cont && mentions.slice(i + 1, i + 1 + k).every(y => y.cont)).map(x => x.standId)];
      const named = matchDefect(texts[g], context?.catalog);
      const { defectId, defectName, faultId } = named ?? sharedDefect ?? extractDefectId('', context?.catalog);
      const crew = sharedByAll ? own[0] : own[g];
      for (const standId of standIds) {
        const task: Task = { standId, defectId, defectName, faultId, priority: priorityOf(texts[g]) ?? sharedPriority ?? 'ROUTINE', crewCount: crew.crewCount, teamsCount: crew.teamsCount, crew: crew.crew };
        if (named) explicit.add(task);
        const sameKey = (t: Task) => (t.faultId ?? t.defectId) === (task.faultId ?? task.defectId);
        const same = tasks.find(t => t.standId === standId && (!named || !explicit.has(t) || sameKey(t)));
        if (!same) { tasks.push(task); continue; }
        // та же стоянка названа дважды («4 Б1 на е38 и 2 А на е38») — это один вызов с суммарным составом
        const byCat = new Map<string, number>();
        for (const r of [...(same.crew ?? []), ...(task.crew ?? [])]) byCat.set(r.categoryCode, (byCat.get(r.categoryCode) ?? 0) + r.count);
        same.crew = byCat.size ? (['B1', 'B2', 'A'] as const).filter(c => byCat.has(c)).map(c => ({ categoryCode: c, count: byCat.get(c)! })) : undefined;
        if (task.crewCount) same.crewCount = (same.crewCount ?? 0) + task.crewCount;
        if (task.teamsCount) same.teamsCount = Math.max(same.teamsCount ?? 0, task.teamsCount);
      }
    });

    // номер, которого нет на перроне («e28»), заменяем единственной похожей стоянкой («E38»); диспетчер увидит поправку в карточке
    const corrections: Array<{ heard: string; standId: string }> = [];
    if (knownStandIds.length > 0) {
      for (const t of tasks) {
        if (isKnownStand(t.standId, knownStandIds)) continue;
        const near = suggestStands(t.standId, knownStandIds, 1);
        if (near.length === 1) { corrections.push({ heard: t.standId, standId: near[0] }); t.standId = near[0]; }
      }
    }

    if (tasks.length > 1) {
      return {
        type: 'BATCH_CREATE_TASKS',
        tasks,
        description: `Пакетное создание ${tasks.length} вызовов ОТО`,
        rawText: raw,
        ...(corrections.length ? { corrections } : {})
      };
    }
    return {
      type: 'CREATE_TASK',
      ...tasks[0],
      description: `Голосовая команда диспетчера: ${raw}`,
      rawText: raw,
      ...(corrections.length ? { corrections } : {})
    };
  }

  return {
    type: 'UNKNOWN',
    rawText: raw,
    reason: 'Не удалось определить стоянки или тип команды'
  };
}

/**
 * Из нескольких гипотез распознавания (Web Speech отдаёт до 3) выбирает ту, которую парсер понял лучше всего:
 * все стоянки существуют > стоянка исправлена по похожей > стоянки нет в списке > не понято. При равенстве — первая (самая вероятная).
 */
export function pickBestTranscript(candidates: string[], knownStandIds: string[] = [], context?: VoiceContext): string {
  const uniq = [...new Set(candidates.map(c => c.trim()).filter(Boolean))];
  let best = uniq[0] ?? '', bestScore = -1;
  for (const c of uniq) {
    const a = parseVoiceCommandOffline(c, knownStandIds, context);
    let score = 0;
    if (a.type !== 'UNKNOWN') {
      const stands = a.type === 'COMPOSITE_DISPATCH' ? [a.standId] : a.type === 'CREATE_TASK' ? [a.standId] : a.type === 'BATCH_CREATE_TASKS' ? a.tasks.map(t => t.standId) : a.type === 'CANCEL_TASKS' ? a.standIds : null;
      if (a.type === 'COMPOSITE_DISPATCH') score = 4;
      else if (!stands || knownStandIds.length === 0) score = 3;
      else if (stands.every(id => isKnownStand(id, knownStandIds))) score = a.corrections?.length ? 2 : 3;
      else score = 1;
    }
    if (score > bestScore) { best = c; bestScore = score; }
  }
  return best;
}

/**
 * Итоговый разбор фразы: из гипотез распознавания берётся лучшая, дальше работает офлайн-парсер.
 * Без нейросети и без сети вообще: результат не зависит от внешних сервисов.
 */
const EM_CLEAR = /(?<![а-я])отбой|(?:сними|снять|отмени|отменить|заверши|завершить)\s+(?:режим\s+)?(?:чс|чрезвычайн\S*|воздушн\S*\s+тревог\S*|ков[её]р)/;
const EM_AIR = /воздушн\S*\s+(?:тревог|опасн)|ракетн\S*\s+(?:опасн|удар|угроз)|(?<![а-я])ков[её]р|беспилотн|(?<![а-я])бпла|(?<![а-я])дрон/;
const EM_FIRE = /(?<![а-я])пожар(?:а|ом|е|у)?(?![а-я])|возгоран|разлив\S*\s+(?:топлив|керосин)|задымлен/;
const EM_BOMB = /подозрительн\S*\s+предмет|бесхозн|угроз\S*\s+взрыв|(?<![а-я])минирован/;
const EM_STORM = /(?<![а-я])гроз(?:а|ы|у|ой)(?![а-я])|шквал/;
const EM_ANY = /(?<![а-я])чс(?![а-я])|чрезвычайн|все\s+в\s+укрыти|в\s+убежищ/;

/** ЧС голосом: что случилось, где; null — фраза не про ЧС */
function parseEmergency(norm: string, knownStandIds?: string[], catalog?: FaultCatalogState): { type: 'DECLARE_EMERGENCY' | 'CLEAR_EMERGENCY' | 'UNKNOWN'; [key: string]: unknown } | null {
  // Сценарий «Воздушная опасность» запускают как сценарий, а вызов с пожаром двигателя — как вызов
  if (/сценар|запусти/.test(norm) || /(?<![а-я])(?:вызов|отправ|создай)/.test(norm)) return null;
  const stands = extractStandMentions(norm, knownStandIds);
  // «104 отбой» — отмена вызова на стоянке, а не отбой ЧС
  if (EM_CLEAR.test(norm)) return stands.length === 0 ? { type: 'CLEAR_EMERGENCY' } : null;
  // Пожар у борта на стоянке («на 7 пожар», «пожар двигателя на 104») — вызов AOG, а не ЧС.
  // ЧС у стоянки объявляется явно: «ЧС, пожар на 104», «эвакуация, разлив у 32», «оцепление, предмет у 105»
  const explicit = EM_ANY.test(norm) || /эвакуац|оцеплен|объяв/.test(norm);
  if (stands.length > 0 && !explicit && (matchDefect(norm, catalog) || EM_FIRE.test(norm))) return null;
  const kind = EM_AIR.test(norm) ? 'AIR' : EM_FIRE.test(norm) ? 'FIRE' : EM_BOMB.test(norm) ? 'BOMB' : EM_STORM.test(norm) ? 'STORM' : null;
  if (!kind) {
    return EM_ANY.test(norm)
      ? { type: 'UNKNOWN', rawText: norm, reason: 'Назовите, что случилось: воздушная опасность, пожар, подозрительный предмет или гроза' }
      : null;
  }
  const zone = /(?<![а-я])север/.test(norm) ? 'NORTH' : /(?<![а-я])(?:юг|южн)/.test(norm) ? 'SOUTH' : 'ALL';
  const stand = kind === 'FIRE' || kind === 'BOMB' ? stands[0]?.standId : undefined;
  const reason = kind === 'AIR'
    ? (/ков[её]р/.test(norm) ? 'Режим «Ковёр»' : /беспилот|бпла|дрон/.test(norm) ? 'Опасность БПЛА' : /ракетн/.test(norm) ? 'Ракетная опасность' : 'Сигнал «Воздушная тревога»')
    : kind === 'FIRE' ? (/разлив/.test(norm) ? 'Разлив топлива' : /задымлен/.test(norm) ? 'Задымление' : 'Пожар')
      : kind === 'BOMB' ? 'Подозрительный предмет' : /шквал/.test(norm) ? 'Шквалистый ветер' : 'Гроза над аэродромом';
  return { type: 'DECLARE_EMERGENCY', kind, zone, ...(stand ? { standId: stand } : {}), reason };
}

export function resolveVoiceCommand(text: string, knownStandIds: string[] = [], alternatives: string[] = [], context?: VoiceContext): VoiceAction {
  return parseVoiceCommandOffline(pickBestTranscript([text, ...alternatives], knownStandIds, context), knownStandIds, context);
}
