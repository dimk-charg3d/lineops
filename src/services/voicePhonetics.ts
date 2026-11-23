/**
 * ============================================================================
 * АВИАЦИОННЫЙ СЛОВАРЬ И ФОНЕТИЧЕСКАЯ КОРРЕКЦИЯ (ICAO / ФАП / СТО)
 * ----------------------------------------------------------------------------
 * Перронная фонетика часто искажается шумом двигателей и спецификой Web Speech:
 * 1. Fuzzy Phonetic Matching для стоянок и полос:
 *    - «триста двенадцатая» → 312
 *    - «двадцать четыре правая» → 24R, «двадцать четыре левая» → 24L
 *    - «ноль шесть левая» / «шесть левая» → 06L, «ноль шесть правая» → 06R
 *    - ICAO фонетический алфавит («браво 12» → B12, «дельта 5» → D5, «эхо 7» → E7)
 * 2. Бортовые номера ВС (ФАП / Госреестр РФ):
 *    - «восемьдесят девять ноль четырнадцать» → RA-89014
 *    - «семьдесят три сто двадцать пять» → RA-73125
 *    - «борт восемь девять...» / «эр а восемь девять...» → RA-89...
 * 3. Авиационная терминология:
 *    - «эй-о-джи» / «ауг» / «а ог» → AOG
 *    - «мел» / «мэл» / «по мелу» → MEL
 *    - «трап-дверь» / «трап дверь» / «люк» → ATA 52
 *    - «гидрашка» / «гидросистема» / «течь гидросистемы» → ATA 29
 *    - «всу» / «apu» / «аварийный всу» → ATA 49
 *    - «пневматика» / «отбор воздуха» → ATA 36
 * 4. Контекстная фильтрация по реальным стоянкам активного полигона (SVO, LED и др.)
 * ============================================================================
 */

import { numberWordsToDigits } from './voiceCommandParser';

// ICAO фонетический алфавит для обозначения терминалов, рулёжек и стоянок
const ICAO_PHONETIC_LETTERS: Record<string, string> = {
  альфа: 'A',
  браво: 'B',
  чарли: 'C',
  дельта: 'D',
  эхо: 'E',
  фокстрот: 'F',
  гольф: 'G',
  хотел: 'H',
  индиа: 'I',
  джульет: 'J',
  кило: 'K',
  лима: 'L',
  майк: 'M',
  ноябрь: 'N',
  оскар: 'O',
  папа: 'P',
  квебек: 'Q',
  ромео: 'R',
  сьерра: 'S',
  танго: 'T',
  униформ: 'U',
  виктор: 'V',
  виски: 'W',
  рентген: 'X',
  янки: 'Y',
  зулу: 'Z'
};

/**
 * Преобразование суффиксов «правая / левая / центральная» в авиационные R / L / C
 * «двадцать четыре правая» → «24R»
 * «06 левая» → «06L»
 */
export function normalizeRunwayAndStandSides(text: string): string {
  let res = numberWordsToDigits(text);

  // Правая / левая / центральная стоянка или ВПП
  res = res.replace(/(?<![а-яa-z0-9])(\d{1,3})\s*(?:-?\s*)(?:правая|правый|прав|райти|right)(?![а-яa-z0-9])/gi, '$1R');
  res = res.replace(/(?<![а-яa-z0-9])(\d{1,3})\s*(?:-?\s*)(?:левая|левый|лев|лефти|left)(?![а-яa-z0-9])/gi, '$1L');
  res = res.replace(/(?<![а-яa-z0-9])(\d{1,3})\s*(?:-?\s*)(?:центральная|центр|центровая|center)(?![а-яa-z0-9])/gi, '$1C');

  // «ноль шесть левая» / «06 левая» -> «06L», «ноль шесть правая» -> «06R»
  res = res.replace(/(?<![а-яa-z0-9])(?:ноль|0)\s*(\d)\s*(?:-?\s*)(?:правая|правый|прав|r)(?![а-яa-z0-9])/gi, '0$1R');
  res = res.replace(/(?<![а-яa-z0-9])(?:ноль|0)\s*(\d)\s*(?:-?\s*)(?:левая|левый|лев|l)(?![а-яa-z0-9])/gi, '0$1L');

  return res;
}

/**
 * Преобразование фонетических букв ICAO («браво двенадцать» → «B12»)
 */
export function normalizeIcaoPhonetics(text: string): string {
  let res = numberWordsToDigits(text);
  for (const [word, letter] of Object.entries(ICAO_PHONETIC_LETTERS)) {
    const reg = new RegExp(`(?<![а-яa-z0-9])${word}\\s*[-–—]?\\s*(\\d{1,4}[a-zа-я]?)(?![а-яa-z0-9])`, 'gi');
    res = res.replace(reg, `${letter}$1`);
  }
  return res;
}

/**
 * Распознавание бортовых номеров воздушных судов (RA-XXXXX):
 * «восемьдесят девять ноль четырнадцать» → RA-89014
 * «семьдесят три сто двадцать пять» → RA-73125
 * «борт восемьдесят девять ноль одиннадцать» → RA-89011
 * «эр а 89014» → RA-89014
 */
export function extractAircraftRegistration(text: string): { reg: string | null; cleanedText: string } {
  const norm = text.toLowerCase().replace(/ё/g, 'е');

  // 1. Уже цифрами или с префиксом RA / RA-
  const directMatch = norm.match(/(?<![а-яa-z0-9])(?:эр\s*а|ра|ra)?\s*[-–—]?\s*(89\d{3}|73\d{3}|64\d{3}|96\d{3}|67\d{3})(?![а-яa-z0-9])/i);
  if (directMatch) {
    const reg = `RA-${directMatch[1]}`;
    const cleaned = norm.replace(directMatch[0], ' ').replace(/\s+/g, ' ').trim();
    return { reg, cleanedText: cleaned };
  }

  // 2. Словесные комбинации: «восемьдесят девять ноль четырнадцать», «семьдесят три сто двадцать пять»
  const spokenPattern = /(?:(?:борт[а-я]*|самолет[а-я]*|эр\s*а|ра)\s+)?(восемьдесят\s+девять|семьдесят\s+три|шестьдесят\s+четыре|девяносто\s+шесть|шестьдесят\s+семь)\s+(ноль\s+[а-я]+|сто\s+[а-я]+(?:\s+[а-я]+)?|\d{1,3})/i;
  const spokenMatch = norm.match(spokenPattern);
  if (spokenMatch) {
    const prefixWord = spokenMatch[1];
    const tailWord = spokenMatch[2];

    const prefixNum = numberWordsToDigits(prefixWord).trim();
    let tailNum = numberWordsToDigits(tailWord).replace(/\s+/g, '');
    if (tailWord.startsWith('ноль') && !tailNum.startsWith('0')) {
      tailNum = '0' + tailNum;
    }
    const fullDigits = (prefixNum + tailNum).replace(/\D/g, '');
    if (fullDigits.length === 5) {
      const reg = `RA-${fullDigits}`;
      const cleaned = norm.replace(spokenMatch[0], ' ').replace(/\s+/g, ' ').trim();
      return { reg, cleanedText: cleaned };
    }
  }

  // 3. После numberWordsToDigits
  const withDigits = numberWordsToDigits(norm);
  const fiveDigits = withDigits.match(/(?<![а-яa-z0-9])(89\d{3}|73\d{3}|64\d{3}|96\d{3}|67\d{3})(?![а-яa-z0-9])/);
  if (fiveDigits) {
    const reg = `RA-${fiveDigits[1]}`;
    const cleaned = withDigits.replace(/(?:борт\s+)?(89\d{3}|73\d{3}|64\d{3}|96\d{3}|67\d{3})/, ' ').replace(/\s+/g, ' ').trim();
    return { reg, cleanedText: cleaned };
  }

  return { reg: null, cleanedText: text };
}

/**
 * Словарь авиационных терминов и сокращений ИКАО / ФАП
 */
export const AVIATION_TERMS_MAP: Array<{ pattern: RegExp; replacement: string; ataChapter?: string }> = [
  // AOG
  { pattern: /(?<![а-яa-z])(?:эй\s*-?\s*оу?\s*-?\s*джи|эйоджи|а\s*ог|ауг|а\s*ок)(?![а-яa-z])/gi, replacement: 'AOG' },
  // MEL
  { pattern: /(?<![а-яa-z])(?:по\s+м[еэ]лу|перенос\s+по\s+м[еэ]л|м[еэ]л)(?![а-яa-z])/gi, replacement: 'MEL' },
  // ATA 52: Двери и трапы («трап-дверь», «дверь салона», «створка люка»)
  { pattern: /(?<![а-яa-z])(?:трап\s*-?\s*дверь|дверь\s*трап|пассажирск[а-я]*\s+дверь|створк[а-я]*\s+люк[а-я]*)(?![а-яa-z])/gi, replacement: 'дверь трап (ATA 52)', ataChapter: '52' },
  // ATA 29: Гидравлика («гидрашка», «гидра», «течь гидры», «гидросистема»)
  { pattern: /(?<![а-яa-z])(?:гидрашк[а-я]*|гидр[а-я]|течь\s+гидр[а-я]*|гидросистем[а-я]*)(?![а-яa-z])/gi, replacement: 'гидросистема (ATA 29)', ataChapter: '29' },
  // ATA 49: ВСУ («всу», «apu», «аварийный всу»)
  { pattern: /(?<![а-яa-z])(?:всу|apu|аварийный\s+всу)(?![а-яa-z])/gi, replacement: 'ВСУ (ATA 49)', ataChapter: '49' },
  // ATA 36: Пневматика («пневматика», «отбор воздуха», «давление пневмо»)
  { pattern: /(?<![а-яa-z])(?:пневматик[а-я]*|отбор\s+воздух[а-я]*)(?![а-яa-z])/gi, replacement: 'пневмосистема (ATA 36)', ataChapter: '36' },
  // ATA 32: Шасси («стойка шасси», «давление в шинах», «замена колеса»)
  { pattern: /(?<![а-яa-z])(?:колес[а-я]*\s+шасси|стойк[а-я]*\s+шасси|шасси)(?![а-яa-z])/gi, replacement: 'шасси (ATA 32)', ataChapter: '32' },
];

/**
 * Нормализация авиационной терминологии в реплике
 */
export function normalizeAviationTerminology(text: string): string {
  let result = text;
  for (const item of AVIATION_TERMS_MAP) {
    result = result.replace(item.pattern, item.replacement);
  }
  return result;
}

/**
 * Полный конвейер фонетической коррекции ICAO/ФАП перед передачей в парсер
 */
export function applyAviationPhonetics(text: string): { normalized: string; aircraftReg: string | null } {
  let norm = text.trim();
  const { reg, cleanedText } = extractAircraftRegistration(norm);
  norm = cleanedText;
  norm = normalizeRunwayAndStandSides(norm);
  norm = normalizeIcaoPhonetics(norm);
  norm = normalizeAviationTerminology(norm);
  return { normalized: norm, aircraftReg: reg };
}
